//! 编辑命令：插入（图形 / 文本 / 连接线）、选择、框选、删除、手势（移动 / 缩放 / 旋转 /
//! 框选 / 连接线）、撤销 / 重做。全部返回场景快照；有落库点的命令随后自动保存草稿。
//!
//! 手势实现约定：`gesture_begin` 把参与元素的原始状态快照进状态（并让历史栈快照整页），
//! `gesture_update` 每帧按「原始值 + 当前指针」整体重算（不是累加增量，指针乱序到达不漂移），
//! `gesture_end` 落位并把整页 diff 落成一条撤销记录。
//!
//! 位置 / 尺寸类判定一律用「呈现几何」（[`render::presented_base`]）：连接线的 base 只是占位，
//! 真实几何是路线包围盒。

use tauri::State;

use crate::commands::{
    active_page, active_page_mut, commit_autosave, commit_change, editor_of_mut, expand_groups,
    scene_snapshot,
};
use crate::engine::dto::{
    BucketFillRequest, DeleteRequest, ElementIdRequest, EraserHitsRequest, GestureBeginRequest,
    GestureFrame, GestureFrameRequest, GestureKind, GesturePoint, InsertShapeRequest,
    InteractionAction, MarqueeRequest, PickRequest, SceneDto, SceneInteraction, SceneRequest,
    SelectionNeighborRequest, SelectionSetRequest, TextInsertRequest,
};
use crate::engine::geom::handles::{selection_geometry, Handle};
use crate::engine::geom::hit::{
    closest_point_on_polyline, edge_band, hit_polyline, hit_rect, hit_rect_interior, hit_shape,
    hit_shape_interior, pick_tolerance, selection_contains, selection_touches,
};
use crate::engine::geom::resize::{
    group_scale_with_limits, resize_element_with_limits, ResizeLimits,
};
use crate::engine::geom::{
    element_bounds, element_center, rad_to_deg, rotate_point, union_bounds, Bounds, Point,
};
use crate::engine::history_kind::HistoryKind;
use crate::engine::layers;
use crate::engine::model::{
    Arrowhead, ConnectorElement, ConnectorKind, CropRect, Element, ElementBase, Endpoint, Fill,
    FillKind, Page, PortRef, ShapeElement, ShapeKind, TextElement, TextProps,
};
use crate::engine::ops;
use crate::engine::ports::{self, PortTable};
use crate::engine::protection::{locked_ends, ProtectionAspect};
use crate::engine::shapes::Geometry;
use crate::engine::snap;
use crate::engine::{freehand, render, routing};
use crate::error::{AppError, AppResult};
use crate::store::{Editor, EngineState, Gesture, SharedState};

/// 拖动 / 框选时的吸附容差（屏幕 px，按缩放换算成文档单位）。
const SNAP_TOLERANCE_SCREEN: f64 = 8.0;
/// 旋转手柄按住 Shift 时的步进（度）。
const ROTATE_STEP: f64 = 15.0;
/// 连接线命中判定的贝塞尔采样密度（每段采样点数）。
const CONNECTOR_HIT_SAMPLES: usize = 12;
/// 拉连接线时端点吸到胶点的容差（屏幕 px）。
const CONNECT_SNAP_SCREEN: f64 = 10.0;
/// 新拉的连接线短于这个长度（pt）视为误操作，抬手即丢弃。
const MIN_CONNECTOR_LENGTH: f64 = 4.0;
/// 拖拐点时与两端 / 别的拐点对齐的容差（屏幕像素）。
const WAYPOINT_SNAP_SCREEN: f64 = 6.0;
/// 斜参考线两头各留出的长度（屏幕像素）：与横竖参考线的端部留白一致。
const GUIDE_MARGIN_SCREEN: f64 = 12.0;
/// 拐点离去掉它之后的路线不到这么远（pt）就算「拖回了线上」，收掉它。
const WAYPOINT_MERGE: f64 = 3.0;

/// 落线插入的目标：请求要接进线里（`onto`），且松开处（给定矩形的中心）落在一条能断开的连接线上。
/// 图库拖放的预览与落图共用；预览拿它在拖经时高亮那条线。
pub(super) fn split_target(page: &Page, req: &InsertShapeRequest) -> Option<String> {
    if !req.onto.unwrap_or(false) {
        return None;
    }
    let wanted = Bounds::from_rect(req.x, req.y, req.width, req.height);
    crate::engine::splice::line_at(page, wanted.center(), req.zoom)
        .map(|line| line.base().id.clone())
}

/// 预览与落图共用查找空位、绘图归一和符号包解析，不写选区、历史和数据库。
pub(super) fn shape_at_insert_position(
    page: &Page,
    req: &InsertShapeRequest,
) -> AppResult<(ShapeElement, Option<Bounds>)> {
    let (rect, target, owner) = if split_target(page, req).is_some() {
        // 落线插入：就落在松开处，不找空位、不当容器的成员；固定页只把越界的部分挪回纸内
        let wanted = Bounds::from_rect(req.x, req.y, req.width, req.height);
        let paper = (!page.auto_expand)
            .then(|| Bounds::from_rect(0., 0., page.size.width, page.size.height));
        (
            crate::engine::placement::drawn_shape(page, wanted, paper),
            None,
            None,
        )
    } else if req.exact.unwrap_or(false) {
        let wanted = if req.width == 0.
            && req.height == 0.
            && req.stencil.is_none()
            && !req.square.unwrap_or(false)
            && req.x.is_finite()
            && req.y.is_finite()
        {
            crate::engine::placement::drawing_click(req.shape, Point::new(req.x, req.y))
        } else {
            drawn_rect(
                req.x,
                req.y,
                req.width,
                req.height,
                req.square.unwrap_or(false),
            )
        };
        (
            crate::engine::placement::drawn_shape(page, wanted, req.within),
            None,
            None,
        )
    } else {
        crate::engine::placement::place(
            page,
            Bounds::from_rect(req.x, req.y, req.width, req.height),
            req.within,
        )
    };
    // 符号包里的符号：先确认装载着，再按符号自己的声明建图形
    let mut shape = match &req.stencil {
        Some(key) => {
            let stencil = crate::engine::stencil::lookup(key)
                .ok_or_else(|| AppError::NotFound(format!("符号 {key} 没有装载")))?;
            ShapeElement::from_stencil(
                rect.min_x,
                rect.min_y,
                rect.width(),
                rect.height(),
                key,
                stencil.filled,
            )
        }
        None => ShapeElement::new(
            rect.min_x,
            rect.min_y,
            rect.width(),
            rect.height(),
            req.shape,
        ),
    };
    shape.base.container_id = owner;
    Ok((shape, target))
}

/// 插入图形。落点与页面上已有元素挨着就自动挪到附近的空位（级联偏移）：从符号库连续点同一个符号，
/// 新图形在落点周围一格一格排开，不会摞在一起。请求里带了可视区（`within`）就只在可视区里找空位。
///
/// `exact`（绘图工具拖出来的图形）就按给定矩形落、不找空位：`x`、`y` 是按下点，`width`、`height`
/// 是到当前指针的有向距离，`square` 时先归一成正方形 / 圆（见 [`drawn_rect`]）。
/// 内置工具的非等比零位移表示单击，在按下点按默认尺寸居中。
///
/// `onto`（从图库拖到连接线上松开）：落点在线身上时图形就落在松开处，那条线从图形这里断开、
/// 图形接在中间（[`crate::engine::splice::into_line`]），与插入同一步撤销；没落在线上照常插入。
pub fn handle_element_insert(
    state: &mut EngineState,
    req: InsertShapeRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    // 新图形的初始样式取应用设置的「默认形状」
    let shape_defaults = state.settings.shape.clone();
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        let (shape, _) = shape_at_insert_position(page, &req)?;
        // 填充色与线条色换成「默认形状」的；线形符号（括号这类）照旧不填充
        let mut shape = shape;
        shape.auto_members =
            crate::engine::containers::default_auto_members(&shape, editor.doc.template.as_deref());
        if shape.style.fill.kind != FillKind::None {
            shape.style.fill.color = Some(shape_defaults.fill_color);
        }
        shape.style.stroke.color = shape_defaults.stroke_color;
        let mut element = Element::Shape(shape);
        // 新图形进当前层
        layers::assign_target(page, &mut element);
        let id = element.base().id.clone();
        // 落在连接线上：那条线从图形这里断开。后半段与新图形同一批插入（下标连续，先后不乱），
        // 改原线的那份再并进来——与插入同一步撤销
        let mut inserted = vec![element.clone()];
        let mut head = None;
        if let Some(line) = split_target(page, &req).and_then(|id| ports::find_element(page, &id)) {
            let wanted = Bounds::from_rect(req.x, req.y, req.width, req.height);
            let Element::Shape(shape) = &element else {
                unreachable!()
            };
            if let Some((updated, tail)) =
                crate::engine::splice::into_line(page, line, shape, wanted.center())
            {
                let mut tail = Element::Connector(tail);
                layers::assign_target(page, &mut tail);
                inserted.push(tail);
                head = Some(ops::update_elements(page, &[Element::Connector(updated)])?);
            }
        }
        let mut change = ops::insert_elements(page, &inserted);
        if let Some(head) = head {
            change.merge(head).ok();
        }
        commit_change(editor, change, None)?;
        editor.selection = vec![id];
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 绘图工具拖出来的矩形：`x`、`y` 是按下点，`width`、`height` 是到当前指针的有向距离（可以带负号）。
/// 等比时归一成正方形 / 圆——两条边取长的那条，朝指针所在的方向伸出（指针离按下点更远的那一维
/// 跟手）；最后归一成左上角 + 正的宽高，至少 1×1（刚拖过阈值的一两像素也算一个图形）。
pub(crate) fn drawn_rect(x: f64, y: f64, width: f64, height: f64, square: bool) -> Bounds {
    let finite = |value: f64| {
        if value.is_finite() {
            value
        } else {
            0.0
        }
    };
    let (width, height) = (finite(width), finite(height));
    let (width, height) = if square {
        let side = width.abs().max(height.abs());
        (side * width.signum(), side * height.signum())
    } else {
        (width, height)
    };
    let bounds = Bounds::from_rect(finite(x), finite(y), width, height);
    Bounds::from_rect(
        bounds.min_x,
        bounds.min_y,
        bounds.width().max(1.0),
        bounds.height().max(1.0),
    )
}

/// 插入文本框：默认尺寸、空内容，插入后即处于选中态（双击开始输入），高度跟着内容走。请求里带了预置样式
/// （左栏「文字」面板）就在插入时带上：与插入同一步撤销，不用插入后再改一次；没带时文字样式
/// 取应用设置的「默认文字」。
pub fn handle_text_insert(state: &mut EngineState, req: TextInsertRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let text_defaults = state.settings.text.text_style();
    {
        let mut style = text_defaults;
        if let Some(patch) = &req.style {
            super::style::patch_text_style(&mut style, patch);
        }
        let (editor, fonts) = super::editor_with_fonts(state)?;
        let page = active_page(editor)?;
        let mut base = ElementBase::new(req.x, req.y, req.width, req.height);
        crate::engine::placement::place_text(page, &mut base);
        let mut element = Element::Text(TextElement {
            base,
            text: {
                let mut text = TextProps::for_text_box(req.content.unwrap_or_default(), style);
                if let Some(value) = req.wrap {
                    text.wrap = value;
                }
                if let Some(value) = req.auto_fit {
                    text.auto_fit = value;
                }
                text
            },
            // 新文本框没有底也没有边框
            style: Default::default(),
        });
        super::style::fit_to_text(fonts, page, std::slice::from_mut(&mut element));
        layers::assign_target(page, &mut element);
        let id = element.base().id.clone();
        let change = ops::insert_elements(page, &[element]);
        commit_change(editor, change, None)?;
        editor.selection = vec![id];
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

pub fn handle_selection_set(
    state: &mut EngineState,
    req: SelectionSetRequest,
) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        let requested: std::collections::HashSet<_> = req.ids.iter().collect();
        let found: std::collections::HashMap<_, _> = page
            .elements
            .iter()
            .filter(|e| requested.contains(&e.base().id))
            .map(|e| (&e.base().id, e))
            .collect();
        for id in &req.ids {
            match found.get(id) {
                // 藏着的层里的元素点不到，也选不中
                Some(element) if layers::is_hidden(page, element) => {
                    return Err(AppError::NotFound(format!(
                        "元素 {id} 在隐藏的图层里，选不中；先把图层显示出来"
                    )));
                }
                Some(_) => {}
                None => return Err(AppError::NotFound(format!("元素 {id} 不存在"))),
            }
        }
        editor.selection = if req.nested.unwrap_or(false) {
            page.elements
                .iter()
                .filter(|e| requested.contains(&e.base().id) && !e.base().protection.select)
                .map(|e| e.base().id.clone())
                .collect()
        } else {
            // 显式指定的对象可以用于解除保护，但不连带选入受保护的同组成员。
            super::expand_groups_where(page, &req.ids, |e| {
                !layers::is_hidden(page, e)
                    && (!e.base().protection.select || requested.contains(&e.base().id))
            })
        };
    }
    scene_snapshot(state, req.zoom)
}

/// 方向键选邻近（键盘在画布上「走」）：朝那个方向挑最近的可选元素，成组的按整组选；那个方向
/// 没有可选的选择集不动。选择集为空时取那个方向最靠边的一个。
pub fn handle_selection_neighbor(
    state: &mut EngineState,
    req: SelectionNeighborRequest,
) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        abandon_gesture(editor);
        let next = {
            let page = active_page(editor)?;
            crate::engine::navigation::neighbor(page, &editor.selection, req.direction)
        };
        if let Some(id) = next {
            editor.selection = vec![id];
            let expanded = super::arrange::expanded_selection(active_page(editor)?, editor);
            editor.selection = expanded;
        }
    }
    scene_snapshot(state, req.zoom)
}

pub fn handle_selection_pick(state: &mut EngineState, req: PickRequest) -> AppResult<SceneDto> {
    pick_selection(editor_of_mut(state)?, &req)?;
    scene_snapshot(state, req.zoom)
}

fn hit_at(
    editor: &Editor,
    page: &Page,
    point: Point,
    zoom: f64,
    interior: bool,
    after: Option<&str>,
) -> Option<String> {
    let graph = editor.graph.borrow();
    let test = |el: &Element| {
        if !crate::engine::groups::visible(page, el) {
            return false;
        }
        if let Some(box_) = crate::engine::groups::placeholder_box(page, el) {
            return !el.base().protection.select && box_.contains_point(point);
        }
        if interior && !el.base().protection.select && editor.selection.contains(&el.base().id) {
            if let Element::Shape(shape) = el {
                if shape.style.fill.kind == FillKind::None
                    && hit_shape(el.base(), Geometry::of(shape), 0., point, true, 0.)
                {
                    return true;
                }
            }
        }
        if hit_element(page, el, point, zoom) {
            return true;
        }
        // 拾取与悬停复用上一次真正呈现的行，不为指针移动重新排版或布线。
        let protection = &el.base().protection;
        !protection.select
            && !protection.edge_pick
            && graph.matches(page)
            && graph
                .get(&el.base().id)
                .is_some_and(|(_, item)| item.hits_text(point))
    };
    // 两条检索路径都从顶向下，越过刚才选中的对象再返回第一个有效命中。
    let mut skipping = after.is_some();
    let mut next_hit = |el: &Element| {
        if skipping {
            if Some(el.base().id.as_str()) == after {
                skipping = false;
            }
            return false;
        }
        test(el)
    };
    if page.elements.len() > 32 && graph.matches(page) {
        let b = Bounds::from_rect(point.x, point.y, 0., 0.)
            .expand(6. / if zoom > 0. { zoom } else { 1. } + 1.);
        return graph
            .query(b)
            .into_iter()
            .rev()
            .map(|(i, _)| &page.elements[*i])
            .find(|e| next_hit(e))
            .map(|e| e.base().id.clone());
    }
    page.elements
        .iter()
        .rev()
        .find(|e| next_hit(e))
        .map(|e| e.base().id.clone())
}

pub fn handle_hover_guides(
    state: &mut EngineState,
    req: ElementIdRequest,
) -> AppResult<Vec<[Point; 2]>> {
    let editor = editor_of_mut(state)?;
    let page = active_page(editor)?;
    let graph = editor.graph.borrow();
    Ok(if graph.matches(page) {
        graph.hover_guides(&req.id)
    } else {
        vec![]
    })
}

#[tauri::command]
pub fn hover_guides(
    state: State<'_, SharedState>,
    req: ElementIdRequest,
) -> AppResult<Vec<[Point; 2]>> {
    handle_hover_guides(&mut *state.lock().map_err(|_| AppError::StateLock)?, req)
}

pub fn handle_scene_hit(state: &mut EngineState, req: PickRequest) -> AppResult<Option<String>> {
    let editor = editor_of_mut(state)?;
    Ok(hit_at(
        editor,
        active_page(editor)?,
        Point::new(req.x, req.y),
        req.zoom,
        true,
        None,
    ))
}

#[tauri::command]
pub fn scene_hit(
    state: tauri::State<'_, crate::store::SharedState>,
    req: PickRequest,
) -> AppResult<Option<String>> {
    handle_scene_hit(&mut *state.lock().map_err(|_| AppError::StateLock)?, req)
}

/// 橡皮擦的预览：一笔（文档坐标折线）划过哪些元素——只读，不改选择、不入历史、不落库。
pub fn handle_eraser_hits(
    state: &mut EngineState,
    req: EraserHitsRequest,
) -> AppResult<Vec<String>> {
    let editor = editor_of_mut(state)?;
    let page = active_page(editor)?;
    Ok(crate::engine::eraser::hits(page, &req.path))
}

#[tauri::command]
pub fn eraser_hits(
    state: State<'_, SharedState>,
    req: EraserHitsRequest,
) -> AppResult<Vec<String>> {
    handle_eraser_hits(&mut *state.lock().map_err(|_| AppError::StateLock)?, req)
}

/// 油漆桶：从点击处找封闭面（轮廓与连接线当墙），落一块同形的多边形图形（当前填充色、无描边），
/// 一步撤销；找不到封闭面就静默返回（不动文档、不入历史）。
pub fn handle_bucket_fill(state: &mut EngineState, req: BucketFillRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let color = crate::engine::theme::validate_color(&req.fill, "填充颜色")?.to_string();
    let landed = {
        let editor = editor_of_mut(state)?;
        // 只读查看模式：不动文档、连选择集也不换
        if editor.read_only {
            false
        } else {
            let page = active_page(editor)?;
            let shape = crate::engine::bucket::find_face(page, Point::new(req.x, req.y))
                .and_then(|face| crate::engine::bucket::shape_from_face(&face, &color));
            match shape {
                Some(mut shape) => {
                    shape.auto_members = crate::engine::containers::default_auto_members(
                        &shape,
                        editor.doc.template.as_deref(),
                    );
                    let mut element = Element::Shape(shape);
                    layers::assign_target(page, &mut element);
                    let id = element.base().id.clone();
                    let change = ops::insert_elements(page, &[element]);
                    commit_change(editor, change, None)?;
                    editor.selection = vec![id];
                    true
                }
                None => false,
            }
        }
    };
    if landed {
        commit_autosave(state)?;
    }
    scene_snapshot(state, zoom)
}

#[tauri::command]
pub fn bucket_fill(state: State<'_, SharedState>, req: BucketFillRequest) -> AppResult<SceneDto> {
    handle_bucket_fill(&mut *state.lock().map_err(|_| AppError::StateLock)?, req)
}

fn pick_selection(editor: &mut Editor, req: &PickRequest) -> AppResult<()> {
    {
        let page = active_page(editor)?;
        let point = Point::new(req.x, req.y);
        let after = req.cycle_after.as_deref().filter(|_| !req.additive);
        if let Some(id) = after {
            if editor.selection.as_slice() != [id] {
                return Ok(());
            }
        }
        let hit_id = hit_at(editor, page, point, req.zoom, false, after);
        // 单独命中的图形再次点按时保留焦点，供连接点、分支操作使用。
        // 从叠放对象轮选到底时仍按原顺序退出。
        if let (None, Some(id)) = (&hit_id, after) {
            if hit_at(editor, page, point, req.zoom, true, None).as_deref() == Some(id)
                && editor.graph.borrow().get(id).is_some_and(|(index, _)| {
                    matches!(page.elements.get(*index), Some(Element::Shape(_)))
                })
            {
                return Ok(());
            }
        }
        match hit_id {
            Some(id) => {
                let placeholder = page
                    .elements
                    .iter()
                    .find(|el| el.base().id == id)
                    .is_some_and(|el| crate::engine::groups::is_placeholder(page, el));
                let members = if placeholder {
                    // 折叠组的占位代表：点一下选中整组，不进入组内。藏在层里的成员也选上，
                    // 整组一起动（与折叠后 / 框选的结果一致）
                    crate::engine::groups::expand_collapsed(page, std::slice::from_ref(&id))
                } else if editor.graph.borrow().independent(page) || req.nested.unwrap_or(false) {
                    vec![id.clone()]
                } else {
                    let group = expand_groups(page, std::slice::from_ref(&id));
                    // 已选整组时，普通点击进入组内，加选键一次移除整组。
                    // 组内部分选中时仍可逐个增减。
                    let selected: std::collections::HashSet<_> = editor.selection.iter().collect();
                    let inside = !selected.is_empty()
                        && selected.len() <= group.len()
                        && group.iter().filter(|m| selected.contains(m)).count() == selected.len();
                    if inside && (!req.additive || selected.len() < group.len()) {
                        vec![id.clone()]
                    } else {
                        group
                    }
                };
                if req.additive {
                    if editor.selection.contains(&id) {
                        let remove: std::collections::HashSet<_> = members.into_iter().collect();
                        editor
                            .selection
                            .retain(|selected| !remove.contains(selected));
                    } else {
                        let selected: std::collections::HashSet<_> =
                            editor.selection.iter().collect();
                        let mut added = members;
                        added.retain(|member| !selected.contains(member));
                        // 末位是排列参照。加选保留原参照，移除它时依次回到较早选中的对象。
                        added.append(&mut editor.selection);
                        editor.selection = added;
                    }
                } else {
                    editor.selection = members;
                }
            }
            None => {
                if !req.additive {
                    editor.selection.clear();
                }
            }
        }
    }
    Ok(())
}

pub fn handle_selection_marquee(
    state: &mut EngineState,
    req: MarqueeRequest,
) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        editor.selection = marquee_selection(
            &page,
            Bounds::from_rect(req.x, req.y, req.width, req.height),
            req.contains,
            req.nested.unwrap_or(false),
        );
    }
    scene_snapshot(state, req.zoom)
}

/// 框选结果：碰到 / 包住选区的未锁定元素，再扩展成整组（按页面顺序）；嵌套选择模式下不扩组。
/// 把框选矩形整个包住的元素（容器、大底板）不算——在它里面框选是在选里面的东西，不是选它自己。
/// 保护清单里「阻止选中」的元素框不进（对拾取而言等同于隐藏）。
fn lasso_selection(page: &Page, points: &[Point], nested: bool) -> Vec<String> {
    use crate::engine::{
        geom::{element_corners, hit::lasso_touches},
        routing,
    };
    let Some(bounds) = Bounds::from_points(points.iter().copied()) else {
        return Vec::new();
    };
    let hits = page
        .elements
        .iter()
        .filter(|item| {
            if !crate::engine::groups::visible(page, item)
                || crate::engine::groups::hidden_by_collapse(page, item)
                || layers::is_locked(page, item)
                || item.base().protection.select
            {
                return false;
            }
            if let Some(box_) = crate::engine::groups::placeholder_box(page, item) {
                let corners = [
                    Point::new(box_.min_x, box_.min_y),
                    Point::new(box_.max_x, box_.min_y),
                    Point::new(box_.max_x, box_.max_y),
                    Point::new(box_.min_x, box_.max_y),
                ];
                return lasso_touches(points, &corners, true);
            }
            if let Element::Connector(line) = item {
                let path = routing::flatten(&render::route_of(page, line), 24);
                return lasso_touches(points, &path, false);
            }
            let base = render::presented_base(page, item);
            bounds.intersects(element_bounds(&base))
                && lasso_touches(points, &element_corners(&base), true)
        })
        .map(|item| item.base().id.clone())
        .collect::<Vec<_>>();
    // 先按整组扩开，再把命中的占位代表展开成折叠组的全部成员（藏在层里的也算）
    let expanded = if nested {
        hits
    } else {
        super::expand_bulk_selection(page, &hits)
    };
    crate::engine::groups::expand_collapsed(page, &expanded)
}

fn marquee_selection(page: &Page, rect: Bounds, contains: bool, nested: bool) -> Vec<String> {
    let test = if contains {
        selection_contains
    } else {
        selection_touches
    };
    let hit: Vec<String> = page
        .elements
        .iter()
        .filter(|element| {
            // 藏着的、折叠组里不占位代表的成员、锁定的（自己锁了，或在锁定的层里）、「阻止选中」的框不到
            if layers::is_locked(page, element)
                || !crate::engine::groups::visible(page, element)
                || crate::engine::groups::hidden_by_collapse(page, element)
                || element.base().protection.select
            {
                return false;
            }
            if let Some(bounds) = crate::engine::groups::placeholder_box(page, element) {
                let picked = if contains {
                    rect.contains(bounds)
                } else {
                    bounds.intersects(rect)
                };
                return picked && !bounds.contains(rect);
            }
            let base = render::presented_base(page, element);
            test(&base, rect) && !element_bounds(&base).contains(rect)
        })
        .map(|element| element.base().id.clone())
        .collect();
    // 先按整组扩开，再把命中的占位代表展开成折叠组的全部成员（藏在层里的也算）
    let expanded = if nested {
        hit
    } else {
        super::expand_bulk_selection(page, &hit)
    };
    crate::engine::groups::expand_collapsed(page, &expanded)
}

pub fn handle_element_delete(state: &mut EngineState, req: DeleteRequest) -> AppResult<SceneDto> {
    let editor = editor_of_mut(state)?;
    let page = active_page(editor)?.clone();
    delete_selection(editor, &page, false)?;
    commit_autosave(state)?;
    scene_snapshot(state, req.zoom)
}

/// 剪切与删除共用目标。保留局部表格的边线、样式、连接和地址。
pub(crate) fn delete_selection(editor: &mut Editor, page: &Page, cut: bool) -> AppResult<bool> {
    use crate::engine::{history_kind::HistoryKind, table};
    // 只读查看模式：删不了，选择集也不动
    if editor.read_only {
        return Ok(false);
    }
    let (remove, clear) = table::removal_targets(page, &editor.selection);
    let ids = ops::with_attached_connectors(page, &remove);
    let refs: Vec<_> = ids.iter().map(String::as_str).collect();
    if cut && ids.is_empty() && clear.is_empty() {
        return Ok(false);
    }
    let change = ops::delete_and_clear_cells(page, &refs, &clear)?;
    let modified = !change.is_empty();
    // 一个元素都没删、只清了格子：按「清空单元格」记，撤销提示条才不会说「已剪切 / 删除 N 个元素」；
    // 混选（既有删除又有清空）仍是删除 / 剪切
    let kind = if ids.is_empty() {
        HistoryKind::TableClear
    } else if cut {
        HistoryKind::Cut
    } else {
        HistoryKind::Delete
    };
    if cut {
        let removed: std::collections::HashSet<_> = ids.iter().collect();
        let mut copied: Vec<_> = page
            .elements
            .iter()
            .filter(|e| removed.contains(&e.base().id) || clear.contains(&e.base().id))
            .cloned()
            .collect();
        prepare_clipboard(page, &mut copied);
        super::commit_change_as(editor, change, None, kind)?;
        editor.clipboard = copied;
        editor.paste_count = 0;
    } else {
        super::commit_change_as(editor, change, None, kind)?;
    }
    editor.selection.retain(|id| clear.contains(id));
    Ok(modified)
}

pub fn handle_gesture_begin(
    state: &mut EngineState,
    req: GestureBeginRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    start_gesture(state, req)?;
    let scene = scene_snapshot(state, zoom)?;
    prepare_plan(
        editor_of_mut(state)?,
        scene.items.iter().map(|i| i.within_content(None)),
    )?;
    Ok(scene)
}

fn start_gesture(state: &mut EngineState, req: GestureBeginRequest) -> AppResult<()> {
    // 新拉的连接线取应用设置的「默认连接线」（线型、终点箭头、线宽、虚线）
    let connector_defaults = state.settings.connector.clone();
    // 自由曲线收尾时按「手绘笔迹平滑」开关决定做不做高斯平滑
    let smoothing = state.settings.freehand_smoothing;
    // 历史栈给这一步记下种类：手势 diff 出来只是「元素变了 / 多了几个」，是拖动还是拖动复制
    // 只有这里知道（见 `commands::history::gesture_history_kind`）。下面按种类分支时 `req`
    // 会被拆开，所以先算好。
    let history_kind = super::history::gesture_history_kind(&req);
    {
        let editor = editor_of_mut(state)?;
        // 只读查看模式：只放行不改图的框选 / 套索（别的都起不了手势——移动、缩放、旋转、拉线、
        // 拖端点、拖拐点、文字框、连接点、裁剪）
        if editor.read_only
            && !matches!(
                req.kind,
                GestureKind::Marquee { .. } | GestureKind::Lasso { .. }
            )
        {
            editor.gesture = None;
            editor.render_plan = None;
            return Ok(());
        }
        let point = Point::new(req.x, req.y);
        let recognize = req.recognize.unwrap_or(false);
        let spring = req.spring.unwrap_or(false);
        let gesture = match req.kind {
            GestureKind::Move { target } => {
                let page = active_page(editor)?;
                let frame =
                    super::arrange::arrangement_page_bounds(page, target.unwrap_or_default())?;
                let copy = req.copy.unwrap_or(false);
                // 只选线时独立平移，图线混选时保留绑定。
                let (originals, axes, wires_only) = movable_for_a_drag(page, editor, copy);
                let mut containers = if copy {
                    None
                } else {
                    crate::engine::containers::DropPlan::build(page, &originals, false)
                };
                if originals.is_empty() && !copy {
                    None
                } else {
                    let copy_page = copy.then(|| page.clone());
                    if let [original] = originals.as_slice() {
                        let index = editor.graph.borrow().get(&original.base().id).map(|e| e.0);
                        // 推挤开着时被推的元素也在这一笔里改：单元素快路径只记被拖的那一个，
                        // 撤销 / 取消都还不原被推的，所以走整页快照
                        if let Some(index) = index.filter(|_| {
                            !copy
                                && !spring
                                && containers.is_none()
                                && editor.gesture.is_none()
                                && editor.graph.borrow().independent(page)
                        }) {
                            editor
                                .history
                                .begin_move(&editor.doc.pages[editor.doc.active_page], index);
                            editor.gesture_before = Some((editor.selection.clone(), editor.dirty));
                        } else {
                            begin_history_gesture(editor)?;
                        }
                    } else {
                        begin_history_gesture(editor)?;
                    }
                    // 拖动复制：选中的原地留一份副本（钉在元素上的连接线也复制，并改钉到
                    // 副本上），之后拖的是副本
                    let (mut originals, mut axes) = if let Some(page) = copy_page {
                        let copies =
                            duplicate_in_place(editor, &page, &moving_selection(&page, editor))?;
                        let axes = ops::translation_axes(&copies);
                        (copies, axes)
                    } else {
                        (originals, axes)
                    };
                    let page = active_page(editor)?;
                    if copy {
                        containers =
                            crate::engine::containers::DropPlan::build(page, &originals, true);
                    }
                    let bounds = ops::move_snap_bounds(&presented(page, &originals), &axes);
                    if !copy
                        && !editor.graph.borrow().independent(page)
                        && ops::include_manual_routes(page, &mut originals)
                    {
                        axes = ops::translation_axes(&originals);
                    }
                    let limits =
                        frame.and_then(|area| ops::page_movement_limits(page, &originals, area));
                    let preview_pointer = match &limits {
                        Some(range) => range.preview(point, &axes),
                        None => ops::preview_pointer(point, None, &axes),
                    };
                    bounds.map(|bounds| Gesture::Move {
                        wires_only,
                        preview_pointer,
                        limits,
                        containers,
                        anchor: point,
                        originals,
                        axes,
                        bounds,
                        spring,
                        pushed: Vec::new(),
                    })
                }
            }
            GestureKind::Resize { handle, target } => {
                let page = active_page(editor)?;
                let area = super::arrange::transform_area(page, target)?;
                // 选了多个时整组缩放：形状与文本改几何，连接线的自由端点与拐点跟着映射走；
                // 只选了连接线（没有形状 / 文本）就没有可拖的缩放手柄
                let mut originals = movable_selected(page, editor);
                let follows = ops::route_filter(&originals, &|_| true);
                originals.retain(follows);
                let frame = selected_bases(page, editor);
                let limits = if crate::engine::table::partial_grid(page, originals.iter()) {
                    None
                } else {
                    ResizeLimits::for_selection(
                        &originals,
                        frame.len() > 1,
                        crate::engine::table::minimum_scale(originals.iter()),
                    )
                };
                if let Some(mut limits) = limits {
                    limits.limit_guides(&frame, &originals, handle);
                    ops::include_manual_routes(page, &mut originals);
                    // 记下指针相对「手柄对应的选区角 / 边中点」的偏移，
                    // 缩放时扣掉——按住手柄不动就不会把角贴到指针而改动尺寸
                    let grab_offset = selection_geometry(&frame, req.zoom)
                        .map(|geometry| point.sub(geometry.anchor_of(handle)))
                        .unwrap_or(Point::ZERO);
                    begin_history_gesture(editor)?;
                    Some(Gesture::Resize {
                        area,
                        handle,
                        limits,
                        originals,
                        frame,
                        grab_offset,
                    })
                } else {
                    None
                }
            }
            GestureKind::Rotate { target } => {
                let page = active_page(editor)?;
                let area = super::arrange::transform_area(page, target)?;
                let mut movable = movable_selected(page, editor);
                // 保护清单：旋转被锁的单元不跟着转（整组操作的口径），一个都转不了就没有手势；
                // 旋转中心照旧按全部可动元素的包围盒算
                let selected = editor.selection.iter().map(String::as_str).collect();
                let has_boxes = ops::selection_has_boxes(page, &selected);
                let center = union_bounds(&presented(page, &movable)).map(|bounds| bounds.center());
                ops::include_manual_routes(page, &mut movable);
                let originals: Vec<Element> = ops::rotation_members(&movable, has_boxes)
                    .cloned()
                    .collect();
                match center {
                    Some(center)
                        if !originals.is_empty()
                            && !crate::engine::table::partial_grid(page, originals.iter()) =>
                    {
                        begin_history_gesture(editor)?;
                        Some(Gesture::Rotate {
                            area,
                            center,
                            originals,
                            start_angle: angle_of(point, center),
                        })
                    }
                    _ => None,
                }
            }
            GestureKind::Marquee { nested, .. } | GestureKind::Lasso { nested } => {
                // 框选不入历史，但取消时同样回到开始前的选择集
                editor.gesture_before = Some((editor.selection.clone(), editor.dirty));
                Some(Gesture::Marquee {
                    start: point,
                    current: point,
                    lasso: matches!(req.kind, GestureKind::Lasso { .. }).then(|| vec![point]),
                    contains: matches!(
                        req.kind,
                        GestureKind::Marquee {
                            contains: Some(true),
                            ..
                        }
                    ),
                    nested: nested.unwrap_or(false),
                })
            }
            GestureKind::Connect {
                start,
                connector,
                plain,
                avoid,
                freehand,
            } => {
                let page = active_page(editor)?;
                super::ensure_insert_layer(page)?;
                if let Endpoint::Port { element_id, .. } = &start {
                    match ports::find_element(page, element_id) {
                        None => {
                            return Err(AppError::NotFound(format!("元素 {element_id} 不存在")));
                        }
                        // 保护清单的「阻止连接」：不能从它身上拉出新连接线——没有手势
                        // （它的胶点本来就不显示）
                        Some(source) if !super::accepts_new_connection(page, source) => {
                            editor.gesture = None;
                            return Ok(());
                        }
                        Some(_) => {}
                    }
                }
                // 线条工具：两端不带箭头的直线
                let plain = plain.unwrap_or(false);
                // 线型：工具里选的就按它；「自由曲线」开关（或默认连接线是它）时画自由曲线
                let mut style = connector_defaults.line_style();
                if plain {
                    style.begin_arrow = Arrowhead::None;
                    style.end_arrow = Arrowhead::None;
                }
                let kind = if freehand.unwrap_or(false) {
                    ConnectorKind::Freehand
                } else {
                    connector.unwrap_or(connector_defaults.kind)
                };
                let target = layers::target_layer(page);
                let mut element = Element::Connector(ConnectorElement {
                    base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
                    connector: kind,
                    start: start.clone(),
                    end: Endpoint::Free { point },
                    waypoints: Vec::new(),
                    style,
                    text: None,
                    avoid: avoid.unwrap_or(true),
                    added: Some(ops::next_connector_order(page)),
                    lane_divider: None,
                    topic_relation: None,
                    detached_dirs: None,
                    parallel: None,
                    flow_animation: None,
                    samples: Vec::new(),
                });
                // 新连接线进当前层
                layers::set_layer(&mut element, target);
                let id = element.base().id.clone();
                // 先让历史栈快照整页，再把临时连接线放进页面：撤销一次就回到拉线之前
                begin_history_gesture(editor)?;
                layers::push_element(active_page_mut(editor)?, element);
                editor.selection = vec![id.clone()];
                Some(Gesture::Connect {
                    id,
                    plain,
                    smooth: smoothing,
                    recognize,
                })
            }
            GestureKind::Endpoint {
                connector,
                start_side,
            } => {
                let page = active_page(editor)?;
                let element = connector_element(page, &connector)?;
                if element.base.locked
                    || layers::layer_locked(page, element.base.layer_id.as_deref())
                {
                    return Err(AppError::InvalidInput("连接线已锁定".to_string()));
                }
                // 保护清单：「锁定起点 / 终点」的那一端不能拖走、不能重新接——没有手势
                // （`locked_ends` 是 [起点, 终点]）
                if locked_ends(element)[usize::from(!start_side)] {
                    None
                } else {
                    begin_history_gesture(editor)?;
                    editor.selection = vec![connector.clone()];
                    Some(Gesture::Endpoint {
                        id: connector,
                        start_side,
                    })
                }
            }
            GestureKind::RouteEdit {
                connector,
                index,
                corner,
            } => {
                let page = active_page(editor)?;
                let line = connector_element(page, &connector)?;
                if line.base.locked
                    || layers::layer_locked(page, line.base.layer_id.as_deref())
                    || line.connector != ConnectorKind::Orthogonal
                    || editor.selection != [connector.as_str()]
                {
                    return Err(AppError::InvalidInput("请选择可编辑的直角线".into()));
                }
                let routing::Route::Polyline(points) = render::route_of(page, line) else {
                    return Err(AppError::InvalidInput("需要折线路径".into()));
                };
                let drag =
                    routing::edit::RouteDrag::new(points, &line.waypoints, point, index, corner)
                        .ok_or_else(|| AppError::InvalidInput("无效的折线手柄".into()))?;
                begin_history_gesture(editor)?;
                Some(Gesture::RouteEdit {
                    id: connector,
                    drag,
                })
            }
            GestureKind::Bend { connector, index } => {
                let page = active_page(editor)?.clone();
                let element = connector_element(&page, &connector)?.clone();
                if element.base.locked
                    || layers::layer_locked(&page, element.base.layer_id.as_deref())
                {
                    return Err(AppError::InvalidInput("连接线已锁定".to_string()));
                }
                let (index, fresh, grab_offset) = match index {
                    Some(index) => {
                        let index = index as usize;
                        // 自由曲线作用在采样点上，其余线型作用在拐点上
                        let Some(target) = bend_points(&element).get(index).copied() else {
                            return Err(AppError::NotFound(format!("拐点 {index} 不存在")));
                        };
                        (index, false, point.sub(target))
                    }
                    None if element.connector == ConnectorKind::Bezier => {
                        return Err(AppError::InvalidInput("请拖动曲线控制点".into()));
                    }
                    None => {
                        // 按在线段上：新拐点落在按下点到路线的最近点上（拾取容差内按下难免偏离
                        // 线条，照按下点插会让路线凭空多一个小折角），落在已有拐点之间时插在它们中间
                        let flat = routing::flatten(
                            &render::route_of(&page, &element),
                            CONNECTOR_HIT_SAMPLES,
                        );
                        let on_route = closest_point_on_polyline(point, &flat).unwrap_or(point);
                        let index = waypoint_insert_position(&element, &flat, on_route);
                        (index, true, point.sub(on_route))
                    }
                };
                begin_history_gesture(editor)?;
                // 按在已有的拐点上：直接拽它，不再多插一个
                if fresh {
                    bend_points_mut(connector_of_mut(editor, &connector).expect("上面已确认存在"))
                        .insert(index, point.sub(grab_offset));
                }
                editor.selection = vec![connector.clone()];
                Some(Gesture::Bend {
                    id: connector,
                    index,
                    grab_offset,
                })
            }
            GestureKind::TextBlock {
                element,
                create,
                handle,
            } => {
                let page = active_page(editor)?;
                let target = ports::find_element(page, &element)
                    .ok_or_else(|| AppError::NotFound(element.clone()))?;
                if let Element::Shape(shape) = target {
                    if layers::is_locked(page, target)
                        || layers::is_hidden(page, target)
                        || shape.base.protects(ProtectionAspect::Text)
                        || shape.base.protects(ProtectionAspect::Select)
                        || handle == Some(Handle::Rotate)
                        || shape.base.width <= 0.0
                        || shape.base.height <= 0.0
                    {
                        None
                    } else {
                        let frame = crate::engine::shapes::shape_text_box(shape);
                        let original = shape.text_frame.as_deref().copied();
                        let anchor = crate::engine::geom::to_local(&shape.base, point);
                        begin_history_gesture(editor)?;
                        editor.selection = vec![element.clone()];
                        Some(Gesture::TextBlock {
                            id: element,
                            original,
                            frame,
                            anchor,
                            create,
                            handle,
                        })
                    }
                } else {
                    None
                }
            }
            GestureKind::Port { element, index } => {
                // 连接点工具：拖动图形上的一个自定义连接点
                let page = active_page(editor)?;
                let shape = super::ports::editable_shape(page, &element)?;
                let index = index as usize;
                let Some(port) = shape.ports.get(index) else {
                    return Err(AppError::NotFound(format!("连接点 {index} 不存在")));
                };
                let at = ports::custom_port_points(&shape.base, std::slice::from_ref(port))
                    .into_iter()
                    .next()
                    .unwrap_or(point);
                begin_history_gesture(editor)?;
                Some(Gesture::Port {
                    id: element,
                    index,
                    grab_offset: point.sub(at),
                })
            }
            GestureKind::Crop { element, handle } => {
                // 拖图片的裁剪手柄：只改 crop。锁定或所在层不可编辑就不起手势
                let target = {
                    let page = active_page(editor)?;
                    page.elements
                        .iter()
                        .find(|e| e.base().id == element)
                        .filter(|e| {
                            matches!(e, Element::Image(_))
                                && crate::engine::layers::allows_edit(page, e)
                                && !e.base().locked
                        })
                        .map(|e| match e {
                            Element::Image(image) => (
                                image.base.clone(),
                                // 屏幕上画的是收口后的裁剪区：起手也从它出发
                                image
                                    .crop
                                    .and_then(CropRect::sanitized)
                                    .unwrap_or(CropRect::FULL),
                            ),
                            _ => unreachable!("上面筛过是图片"),
                        })
                };
                match target {
                    None => None,
                    Some((base, from)) => {
                        // 第一次拖手柄开一段裁剪会话（历史快照从现在起，整段是一步）；
                        // 同一会话里换手柄拖时沿用起手那份快照
                        if editor.crop_session.as_deref() != Some(element.as_str()) {
                            begin_history_gesture(editor)?;
                            editor.crop_session = Some(element.clone());
                        }
                        let local = crop_local(&base, point);
                        let anchor = Point::new(
                            if base.width > 0.0 {
                                local.x / base.width
                            } else {
                                0.5
                            },
                            if base.height > 0.0 {
                                local.y / base.height
                            } else {
                                0.5
                            },
                        );
                        Some(Gesture::Crop {
                            id: element,
                            handle,
                            from,
                            anchor,
                        })
                    }
                }
            }
        };
        editor.gesture = gesture;
        editor.gesture_token = crate::engine::model::new_id();
        editor.render_plan = None;
        editor.history.set_gesture_kind(history_kind);
    }
    Ok(())
}

fn prepare_plan(editor: &mut Editor, bounds: impl Iterator<Item = Bounds>) -> AppResult<()> {
    if let Some(gesture) = &editor.gesture {
        if let Gesture::Move { originals, .. } = gesture {
            let graph = editor.graph.borrow();
            if graph.independent(active_page(editor)?) && originals.len() == 1 {
                let id = &originals[0].base().id;
                if let Some((index, _)) = graph.get(id) {
                    editor.render_plan = Some(render::GestureRenderPlan::single_move(
                        *index,
                        graph.fixed(id),
                    ));
                    return Ok(());
                }
            }
        }
        let moving = match gesture {
            Gesture::Move { originals, .. }
            | Gesture::Rotate { originals, .. }
            | Gesture::Resize { originals, .. } => {
                originals.iter().map(|e| e.base().id.as_str()).collect()
            }
            Gesture::Marquee { .. } => std::collections::HashSet::new(),
            Gesture::Connect { id, .. }
            | Gesture::Endpoint { id, .. }
            | Gesture::RouteEdit { id, .. }
            | Gesture::Bend { id, .. }
            | Gesture::TextBlock { id, .. }
            | Gesture::Port { id, .. }
            | Gesture::Crop { id, .. } => [id.as_str()].into_iter().collect(),
        };
        editor.render_plan = Some(render::GestureRenderPlan::new(
            active_page(editor)?,
            bounds,
            &moving,
        ));
    }
    Ok(())
}

/// 起手和拾取返回 None 时可改走全量命令。收尾返回 None 时只重读场景，不能重复落位。
pub fn handle_scene_interaction(
    state: &mut EngineState,
    req: SceneInteraction,
) -> AppResult<Option<GestureFrame>> {
    let editor = editor_of_mut(state)?;
    let page = active_page(editor)?;
    if editor.doc.id != req.doc_id || page.id != req.page_id {
        return Err(AppError::InvalidInput("当前页面已切换".into()));
    }
    if let InteractionAction::End(_) | InteractionAction::Cancel(_) = &req.action {
        if editor.gesture.is_none() || req.key != editor.gesture_token {
            return Ok(None);
        }
        let old_size = page.size;
        let Some(mut base) = editor
            .render_plan
            .as_mut()
            .and_then(|plan| plan.source.take())
        else {
            return Ok(None);
        };
        let cancelled = matches!(&req.action, InteractionAction::Cancel(_));
        let (zoom, plan) = match req.action {
            InteractionAction::End(r) => (r.zoom, complete_gesture(state, r)?),
            InteractionAction::Cancel(r) => {
                let plan = editor.render_plan.take();
                restore_gesture(editor);
                (r.zoom, plan)
            }
            _ => unreachable!(),
        };
        let editor = state.editor.as_ref().expect("收尾不切换编辑器");
        let page = active_page(editor)?;
        // 扩展可能整体平移所有元素，原增量基准和空间索引均已失效。
        if page.size != old_size || plan.is_none() {
            return Ok(None);
        }
        // 取消时前端直接恢复起手的数组。落位后只更新变过的呈现框。
        let env = page_env(page, editor);
        let (mut items, content) = match &plan {
            Some(plan) => plan.frame(page, &state.fonts, &env),
            None => (Vec::new(), base.content),
        };
        editor.graph.borrow_mut().patch(&items);
        if let Some(index) = plan.as_ref().and_then(|p| p.indexed_move) {
            base.bounds[index] = items[0].within_content(None);
            base.key = crate::engine::model::new_id();
            base.content = content;
        } else {
            base.advance(page, &items, content);
        }
        if cancelled {
            items.clear();
        }
        let mut frame = super::scene_frame(editor, page, zoom, items, content)?;
        frame.token = req.key;
        frame.history = Some(editor.history.summary());
        frame.scene_key = Some(base.key.clone());
        editor.scene_base.replace(Some(base));
        return Ok(Some(frame));
    }
    let Some(base) = editor
        .scene_base
        .get_mut()
        .as_ref()
        .filter(|b| b.key == req.key)
    else {
        return Ok(None);
    };
    let content = base.content;
    let zoom = match req.action {
        InteractionAction::Undo(ref r) | InteractionAction::Redo(ref r) => {
            let redo = matches!(&req.action, InteractionAction::Redo(_));
            let page = active_page(editor)?;
            // 只读查看：增量通道的撤销 / 重做不经过 handle_undo 的守卫，这里自己拦
            if editor.read_only
                || editor.gesture.is_some()
                || !editor.graph.borrow().independent(page)
            {
                return Ok(None);
            }
            let Some(index) = editor.history.single_translation(page, redo) else {
                return Ok(None);
            };
            let id = page.elements[index].base().id.clone();
            let fixed = editor.graph.borrow().fixed(&id);
            let mut base = editor.scene_base.get_mut().take().expect("已核对基准");
            if redo {
                editor.history.redo(&mut editor.doc)?;
            } else {
                editor.history.undo(&mut editor.doc)?;
            }
            editor.selection = vec![id];
            editor.guides.clear();
            editor.snap_glue.clear();
            commit_autosave(state)?;
            let editor = state.editor.as_ref().expect("同页历史不切换编辑器");
            let page = active_page(editor)?;
            let env = page_env(page, editor);
            let (items, content) = render::GestureRenderPlan::single_move(index, fixed).frame(
                page,
                &state.fonts,
                &env,
            );
            editor.graph.borrow_mut().patch(&items);
            base.bounds[index] = items[0].within_content(None);
            base.key = crate::engine::model::new_id();
            base.content = content;
            let mut frame = super::scene_frame(editor, page, r.zoom, items, content)?;
            frame.history = Some(editor.history.summary());
            frame.scene_key = Some(base.key.clone());
            editor.scene_base.replace(Some(base));
            return Ok(Some(frame));
        }
        InteractionAction::Zoom(r) => r.zoom,
        InteractionAction::Pick(r) => {
            pick_selection(editor, &r)?;
            r.zoom
        }
        InteractionAction::Begin(r) => {
            // 只读查看模式：改图的手势不走进路（退回全量路径，那边同样拒绝）
            if editor.read_only
                && !matches!(
                    r.kind,
                    GestureKind::Marquee { .. } | GestureKind::Lasso { .. }
                )
            {
                return Ok(None);
            }
            // 复制、新线、编辑拐点等可能改变起手快照的内容，必须走完整建场。
            if r.copy.unwrap_or(false)
                || !matches!(
                    r.kind,
                    GestureKind::Move { .. }
                        | GestureKind::Rotate { .. }
                        | GestureKind::Resize { .. }
                        | GestureKind::Marquee { .. }
                        | GestureKind::Lasso { .. }
                )
            {
                return Ok(None);
            }
            let zoom = r.zoom;
            let base = editor.scene_base.get_mut().take().expect("已核对静止快照");
            start_gesture(state, r)?;
            let editor = editor_of_mut(state)?;
            prepare_plan(editor, base.bounds.iter().copied())?;
            if let Some(mut plan) = editor.render_plan.take() {
                if let Some(Gesture::Move { originals, .. }) = &editor.gesture {
                    if let [one] = originals.as_slice() {
                        plan.track_edges(
                            active_page(editor)?,
                            &editor.graph.borrow(),
                            &one.base().id,
                            &base,
                        );
                    }
                }
                plan.source = Some(base);
                editor.render_plan = Some(plan);
            }
            zoom
        }
        InteractionAction::End(_) | InteractionAction::Cancel(_) => unreachable!(),
    };
    let editor = editor_of_mut(state)?;
    super::scene_frame(editor, active_page(editor)?, zoom, Vec::new(), content).map(Some)
}

/// 先核对手势，再改文档。旧请求即使迟于下一次按下到达也不会移动新选区。
pub fn handle_gesture_frame(
    state: &mut EngineState,
    req: GestureFrameRequest,
) -> AppResult<Option<GestureFrame>> {
    let Some(editor) = state.editor.as_mut() else {
        return Ok(None);
    };
    if editor.gesture.is_none() || editor.gesture_token != req.token {
        return Ok(None);
    }
    let p = req.point;
    apply_gesture_point(editor, Point::new(p.x, p.y), p.zoom, Modifiers::of(&p));
    let page = active_page(editor)?;
    let plan = editor
        .render_plan
        .as_ref()
        .expect("手势开始时已生成渲染计划");
    let env = page_env(page, editor);
    let (items, bounds) =
        plan.preview_frame(page, &state.fonts, editor.history.gesture_snapshot(), &env);
    editor.graph.borrow_mut().patch(&items);
    super::scene_frame(editor, page, p.zoom, items, bounds).map(Some)
}

pub fn handle_gesture_update(state: &mut EngineState, req: GesturePoint) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        apply_gesture_point(
            editor,
            Point::new(req.x, req.y),
            req.zoom,
            Modifiers::of(&req),
        );
    }
    scene_snapshot(state, req.zoom)
}

pub fn handle_gesture_end(state: &mut EngineState, req: GesturePoint) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    complete_gesture(state, req)?;
    scene_snapshot(state, zoom)
}

fn complete_gesture(
    state: &mut EngineState,
    req: GesturePoint,
) -> AppResult<Option<render::GestureRenderPlan>> {
    let mut plan;
    let modified = {
        let editor = editor_of_mut(state)?;
        apply_gesture_point(
            editor,
            Point::new(req.x, req.y),
            req.zoom,
            Modifiers::of(&req),
        );
        plan = editor.render_plan.take();
        let zoom = req.zoom;
        let gesture = editor.gesture.take();
        editor.guides.clear();
        editor.snap_glue.clear();
        match gesture {
            // 框选：选择即结果，不入历史；没起手势更是无事发生
            Some(Gesture::Marquee { .. }) | None => false,
            Some(Gesture::Connect {
                ref id,
                smooth,
                recognize,
                ..
            }) => {
                // 手绘识别落成了图形 / 直线：整份场景重算，别拿连接线形状的旧渲染计划
                if settle_new_connector(editor, id, smooth, recognize, zoom) {
                    plan = None;
                }
                finish_gesture(editor)
            }
            Some(Gesture::Endpoint { ref id, .. }) => {
                // 把端点拖到和另一端重合（比如吸回同一个胶点）：这条线没了意义，收掉
                drop_degenerate_connector(editor, id);
                finish_gesture(editor)
            }
            Some(Gesture::Bend { ref id, index, .. }) => {
                drop_redundant_waypoint(editor, id, index);
                finish_gesture(editor)
            }
            Some(Gesture::Move {
                ref originals,
                containers,
                ..
            }) => {
                if containers.is_some_and(|drop| {
                    drop.settle(&mut editor.doc.pages[editor.doc.active_page], originals)
                }) {
                    plan = None;
                    *editor.graph.get_mut() = Default::default();
                }
                if crate::engine::structure::settle_device(
                    &mut editor.doc.pages[editor.doc.active_page],
                    originals,
                ) {
                    plan = None;
                    *editor.graph.get_mut() = Default::default();
                }
                if originals.len() == 2
                    && editor
                        .history
                        .gesture_snapshot()
                        .is_some_and(|before| before.len() > 1)
                    && crate::engine::diagram_parts::settle_board(
                        &mut editor.doc.pages[editor.doc.active_page],
                        &editor.selection,
                    )
                {
                    plan = None;
                    *editor.graph.get_mut() = Default::default();
                }
                finish_gesture(editor)
            }
            // 裁剪：松手不落定——整段裁剪模式是一步撤销，等 `image_crop` 应用或还原
            Some(Gesture::Crop { .. }) => false,
            // 连接点跟着指针落位：整页 diff 就是一步撤销
            Some(_) => finish_gesture(editor),
        }
    };
    if modified {
        commit_autosave(state)?;
    }
    Ok(plan)
}

/// 新拉的连接线收尾：两头几乎重合、又没画出采样点的丢掉（误操作）；自由曲线去掉紧挨终点的
/// 尾部采样点（终点吸附到了胶点上时指针多半差着几pt，留着会折出一个小钩），按设置做一遍
/// 笔迹平滑；开了「手绘识别」再试识别——命中就换成对应的图形（或直线 / 箭头），没命中照旧
/// 留曲线。返回是不是换成了别的东西（调用方要丢掉缓存的渲染计划）。`zoom` 只给识别出来的
/// 直线钉连接点用（吸附容差是屏幕像素）。
fn settle_new_connector(
    editor: &mut Editor,
    id: &str,
    smooth: bool,
    recognize: bool,
    zoom: f64,
) -> bool {
    drop_degenerate_connector(editor, id);
    let (start, end) = {
        let Some(page) = editor.doc.pages.get(editor.doc.active_page) else {
            return false;
        };
        let Some(Element::Connector(connector)) =
            page.elements.iter().find(|element| element.base().id == id)
        else {
            return false;
        };
        if connector.connector != ConnectorKind::Freehand || connector.samples.is_empty() {
            return false;
        }
        let (start, end, _, _) = render::connector_ends(&page.elements, connector);
        (start, end)
    };
    let Some(connector) = connector_of_mut(editor, id) else {
        return false;
    };
    freehand::trim_tail(&mut connector.samples, end);
    if smooth {
        connector.samples = freehand::smooth(start, end, &connector.samples);
    }
    if !recognize {
        return false;
    }
    recognize_stroke(editor, id, start, end, zoom)
}

/// 手绘识别：把刚画完的自由曲线（起点 → 采样点 → 终点）交给 [`sketch_recognize::recognize`]，
/// 认出直线 / 箭头就把它拉直成对应线型，认出矩形 / 椭圆 / 菱形 / 三角形就换成对应图形
/// （线型带过去、不填充）；认不出来保持曲线不动。返回是不是改成了别的东西。
fn recognize_stroke(editor: &mut Editor, id: &str, start: Point, end: Point, zoom: f64) -> bool {
    use crate::engine::sketch_recognize::SketchKind;
    let index = editor.doc.active_page;
    let Some(page) = editor.doc.pages.get(index) else {
        return false;
    };
    let Some(Element::Connector(connector)) =
        page.elements.iter().find(|element| element.base().id == id)
    else {
        return false;
    };
    let mut points = Vec::with_capacity(connector.samples.len() + 2);
    points.push(start);
    points.extend_from_slice(&connector.samples);
    points.push(end);
    let Some(found) = crate::engine::sketch_recognize::recognize(&points) else {
        return false;
    };
    let Some(page) = editor.doc.pages.get(index) else {
        return false;
    };
    // 认成直线 / 箭头：两头落在图形上就钉到它的连接点上——用户从 A 画到 B，期望线是连着的；
    // 落在空白处的照旧是自由端点。「阻止连接」的图形照旧不接（`connection_target` 自己判）
    let pinned = matches!(found.kind, SketchKind::Line | SketchKind::Arrow).then(|| {
        (
            connection_target(page, id, found.from, zoom).0,
            connection_target(page, id, found.to, zoom).0,
        )
    });
    let Some(page) = editor.doc.pages.get_mut(index) else {
        return false;
    };
    match found.kind {
        SketchKind::Line | SketchKind::Arrow => {
            let Some(Element::Connector(connector)) = page
                .elements
                .iter_mut()
                .find(|element| element.base().id == id)
            else {
                return false;
            };
            connector.connector = ConnectorKind::Straight;
            connector.samples.clear();
            connector.waypoints.clear();
            let (pinned_start, pinned_end) = pinned.unwrap_or((
                Endpoint::Free { point: found.from },
                Endpoint::Free { point: found.to },
            ));
            connector.start = pinned_start;
            connector.end = pinned_end;
            connector.style.begin_arrow = Arrowhead::None;
            connector.style.end_arrow = if found.kind == SketchKind::Arrow {
                match connector.style.end_arrow {
                    Arrowhead::None => Arrowhead::Triangle,
                    kept => kept,
                }
            } else {
                Arrowhead::None
            };
        }
        kind => {
            let shape_kind = match kind {
                SketchKind::Rectangle => ShapeKind::Rectangle,
                SketchKind::Ellipse => ShapeKind::Ellipse,
                SketchKind::Diamond => ShapeKind::Diamond,
                SketchKind::Triangle => ShapeKind::Triangle,
                SketchKind::Line | SketchKind::Arrow => return false,
            };
            let Some(Element::Connector(source)) = page
                .elements
                .iter()
                .find(|element| element.base().id == id)
                .cloned()
            else {
                return false;
            };
            let bounds = found.bounds;
            // 旋转 90° / 270° 的三角形：画出来的框是长宽对调的，元素框按转之前的放
            let quarter_turn =
                (found.rotation - 90.0).abs() < 1.0 || (found.rotation - 270.0).abs() < 1.0;
            let (width, height) = if shape_kind == ShapeKind::Triangle && quarter_turn {
                (bounds.height(), bounds.width())
            } else {
                (bounds.width(), bounds.height())
            };
            let width = width.max(1.0);
            let height = height.max(1.0);
            let center = bounds.center();
            let mut shape = ShapeElement::new(
                center.x - width / 2.0,
                center.y - height / 2.0,
                width,
                height,
                shape_kind,
            );
            shape.base.rotation = found.rotation;
            shape.base.layer_id = source.base.layer_id.clone();
            // 线型带过去：颜色、线宽、虚线、不透明度、线帽照原曲线
            shape.style.fill = Fill::none();
            shape.style.stroke.color = source.style.color.clone();
            shape.style.stroke.width = source.style.width;
            shape.style.stroke.dash = source.style.dash;
            shape.style.stroke.opacity = source.style.opacity;
            shape.style.stroke.line_cap = source.style.line_cap;
            let new_id = shape.base.id.clone();
            page.elements.retain(|element| element.base().id != id);
            layers::push_element(page, Element::Shape(shape));
            editor.selection = vec![new_id];
            editor.history.set_gesture_kind(HistoryKind::Insert);
        }
    }
    *editor.graph.get_mut() = Default::default();
    true
}

/// 手势收尾：整页 diff 落成一步撤销；返回文档是否真的变了。
pub(crate) fn finish_gesture(editor: &mut Editor) -> bool {
    let index = editor.doc.active_page;
    let Some(page) = editor.doc.pages.get_mut(index) else {
        return false;
    };
    let old_size = page.size;
    let recorded = editor
        .history
        .end_gesture_with_selection(page, index, &editor.selection);
    if old_size != page.size {
        *editor.graph.get_mut() = Default::default();
    }
    if recorded {
        crate::engine::tree::refresh_folds(&mut editor.doc.pages[editor.doc.active_page]);
    }
    // 原地按下不动、或拖回起点：文档没变，不脏也不必落库
    editor.dirty = recorded;
    editor.gesture_before = None;
    recorded
}

/// 取消进行中的手势（拖动中按 Esc）：文档回到手势开始时的样子，选择集与脏标记一并还原，
/// 这一步不入撤销栈。没有手势在进行时什么都不做。
pub fn handle_gesture_cancel(state: &mut EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    restore_gesture(editor_of_mut(state)?);
    scene_snapshot(state, req.zoom)
}

/// 应用整段裁剪会话：把历史快照与现在的差异落成一步（种类 Crop 在起手时记好了）。
/// 没有裁剪会话时什么都不做；返回文档是否真的变了。
pub(crate) fn apply_crop_session(editor: &mut Editor) -> bool {
    if editor.crop_session.take().is_none() {
        return false;
    }
    // 与手势收尾（[`complete_gesture`]）一样把手势期的临时状态清干净：没等到 `gesture_end` 的那一下
    // 拖动（松手早到、窗口失焦）会把渲染计划、参考线与吸附胶点留在这里，不清就一直画着
    editor.gesture = None;
    editor.render_plan = None;
    editor.guides.clear();
    editor.snap_glue.clear();
    finish_gesture(editor)
}

/// 还原整段裁剪会话（Esc 取消）：页面回到进入裁剪模式前，不入撤销栈。
pub(crate) fn cancel_crop_session(editor: &mut Editor) {
    restore_gesture(editor);
}

fn restore_gesture(editor: &mut Editor) {
    editor.render_plan = None;
    // 正在拖的手势与开着的裁剪会话（两次拖动之间没有手势，但历史里的快照还开着）一起作废
    let dragging = editor.gesture.take().is_some();
    let session = editor.crop_session.take().is_some();
    if dragging || session {
        editor.history.restore_gesture(&mut editor.doc);
        if let Some((selection, dirty)) = editor.gesture_before.take() {
            editor.selection = selection;
            editor.dirty = dirty;
        }
    }
    editor.guides.clear();
    editor.snap_glue.clear();
}

/// 放弃悬着的手势。前端没送来 `gesture_end`（松开早到、窗口失焦、中途出错）时，手势会带着
/// 开拖时的旧快照留在引擎里，之后任何一次收尾都会拿旧快照把其间的修改盖掉。所以会改文档的
/// 非手势命令、撤销 / 重做、页面操作、以及新手势开始之前都先走到这里：手势到此刻为止的
/// 结果保留并落成一步历史，迟到的收尾请求就无事可做。
pub(crate) fn abandon_gesture(editor: &mut Editor) {
    editor.render_plan = None;
    if editor.gesture.is_none() {
        // 裁剪会话在两次拖动之间没有进行中的手势，但历史里的快照还开着：别的修改先来，
        // 就先把裁剪落成一步，免得它跟后面的修改粘在同一个快照里
        if editor.crop_session.take().is_some() {
            finish_gesture(editor);
        }
        return;
    }
    let Some(gesture) = editor.gesture.take() else {
        return;
    };
    editor.guides.clear();
    editor.snap_glue.clear();
    if let Gesture::Connect {
        ref id,
        smooth,
        recognize,
        ..
    } = gesture
    {
        // 放弃时没有缩放可参考：识别出来的直线按 100% 的吸附容差钉连接点
        settle_new_connector(editor, id, smooth, recognize, 1.0);
    }
    // 拖裁剪手柄时来了别的命令：整个裁剪会话就此落定（不再等 Enter）
    editor.crop_session = None;
    finish_gesture(editor);
}

pub fn handle_undo(state: &mut EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    // 只读查看模式：撤销 / 重做同样不动文档
    if editor_of_mut(state)?.read_only {
        return scene_snapshot(state, req.zoom);
    }
    let modified = {
        let editor = editor_of_mut(state)?;
        abandon_gesture(editor);
        let applied = editor.history.undo(&mut editor.doc)?;
        let modified = applied.is_some();
        after_history_step(editor, applied, false);
        modified
    };
    // 没有可撤销的那一步：文档没变，不必落库
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, req.zoom)
}

pub fn handle_redo(state: &mut EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    if editor_of_mut(state)?.read_only {
        return scene_snapshot(state, req.zoom);
    }
    let modified = {
        let editor = editor_of_mut(state)?;
        abandon_gesture(editor);
        let applied = editor.history.redo(&mut editor.doc)?;
        let modified = applied.is_some();
        after_history_step(editor, applied, true);
        modified
    };
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, req.zoom)
}

/// 历史已定位到对应页，撤销 / 重做之后将选择集换成
/// 这次改动之后还在页上的那些元素——用户看得出这一步撤销了什么。无可撤销时只收敛现场。
/// 一次跳过多步（`commands::history`）收尾时同样走这里。
pub(crate) fn after_history_step(editor: &mut Editor, applied: Option<ops::ChangeSet>, redo: bool) {
    // 撤销 / 重做换回来的页面快照带着记下时的视图隐藏集合：先按当前会话重新同步
    crate::commands::sync_view_hidden(editor);
    after_structural_change(editor);
    let Some(change) = applied else {
        return;
    };
    let arrangement = editor.history.restored_arrangement(redo);
    let Some(page) = editor.doc.pages.get(editor.doc.active_page) else {
        return;
    };
    if let Some(ids) = arrangement {
        let visible: std::collections::HashSet<_> = page
            .elements
            .iter()
            .filter(|e| !layers::is_hidden(page, e))
            .map(|e| &e.base().id)
            .collect();
        editor.selection = ids
            .iter()
            .filter(|id| visible.contains(*id))
            .cloned()
            .collect();
    } else if change.page_id.is_some() {
        // 只恢复本步实际改动的可见成员，避免下一次微调误动整组。
        let changed: std::collections::HashSet<_> = change
            .elements
            .iter()
            .filter(|element| element.after.is_some())
            .map(|element| &element.id)
            .collect();
        editor.selection = page
            .elements
            .iter()
            .filter(|e| changed.contains(&e.base().id) && !layers::is_hidden(page, e))
            .map(|e| e.base().id.clone())
            .collect();
    }
    // 整页操作沿用 after_structural_change 留下的可见选区，移动页签也不丢选中项。
}

/// 撤销 / 重做 / 页面操作之后：活动页下标收回有效范围，选择集收敛到当前页仍存在的元素。
pub(crate) fn after_structural_change(editor: &mut Editor) {
    editor.doc.active_page = editor
        .doc
        .active_page
        .min(editor.doc.pages.len().saturating_sub(1));
    let existing: std::collections::HashSet<String> = active_page(editor)
        .map(|page| {
            page.elements
                .iter()
                .filter(|element| !layers::is_hidden(page, element))
                .map(|element| element.base().id.clone())
                .collect()
        })
        .unwrap_or_default();
    editor.selection.retain(|id| existing.contains(id));
    editor.guides.clear();
    editor.snap_glue.clear();
    editor.render_plan = None;
    editor.gesture = None;
    editor.gesture_before = None;
}

// ---------------------------------------------------------------------------
// 手势与命中的内部实现
// ---------------------------------------------------------------------------

/// 让历史栈开始记录手势（快照当前页）。上一个手势没收尾就先放弃它。
fn begin_history_gesture(editor: &mut Editor) -> AppResult<()> {
    abandon_gesture(editor);
    let page = editor
        .doc
        .pages
        .get(editor.doc.active_page)
        .ok_or_else(|| AppError::NotFound("当前页不存在".to_string()))?;
    editor.history.begin_gesture(page);
    // Esc 取消时要还原的现场
    editor.gesture_before = Some((editor.selection.clone(), editor.dirty));
    Ok(())
}

/// 全部选中元素的呈现几何（含锁定的）：选中框的手柄就是按它们画的。
fn selected_bases(page: &Page, editor: &Editor) -> Vec<ElementBase> {
    page.elements
        .iter()
        .filter(|element| editor.selection.contains(&element.base().id))
        .map(|element| render::presented_base(page, element))
        .collect()
}

/// 选中的、可动的元素（手势与排列操作的参与者），按页面顺序：自己没锁定、也不在锁定的层里；
/// 藏着的层里的元素不算（选不中，就算选择集里留着它的 id 也不动它）。折叠组的成员例外：
/// 组折叠着时整组一起动，藏在层里的成员也跟着走（选区是按占位框整组选上的）。
pub(crate) fn movable_selected(page: &Page, editor: &Editor) -> Vec<Element> {
    let graph = editor.graph.borrow();
    if let [id] = editor.selection.as_slice() {
        if graph.independent(page) {
            if let Some((i, _)) = graph.get(id) {
                if page.elements[*i].base().id == *id {
                    return vec![page.elements[*i].clone()];
                }
            }
        }
    }
    let selected: std::collections::HashSet<_> = editor.selection.iter().collect();
    page.elements
        .iter()
        .filter(|element| {
            selected.contains(&element.base().id)
                && !layers::is_locked(page, element)
                && (!layers::is_hidden(page, element)
                    || crate::engine::groups::collapsed_member(page, element))
        })
        .cloned()
        .collect()
}

/// 独立平移从起手解出的端点和折角计算，整线移动不触发连接点吸附。
pub(crate) fn translate_wire(page: &Page, original: &Element, delta: Point) -> Element {
    let Element::Connector(line) = original else {
        return ops::move_element(original, delta.x, delta.y);
    };
    let locked = locked_ends(line);
    if delta == Point::ZERO || locked == [true, true] {
        return original.clone();
    }
    let (start, end, first, last) = render::connector_ends(&page.elements, line);
    let mut moved = ops::move_element(original, delta.x, delta.y);
    let Element::Connector(wire) = &mut moved else {
        unreachable!()
    };
    if !locked[0] {
        wire.start = Endpoint::Free {
            point: start.add(delta),
        };
    }
    if !locked[1] {
        wire.end = Endpoint::Free {
            point: end.add(delta),
        };
    }
    if locked == [false, false] {
        ops::retain_detached_route(page, line, wire, delta, [first, last]);
    }
    moved
}

/// 剪贴板必须独立于源页。只在复制时解析外部端点，内部端点保留到粘贴时重连。
pub(super) fn prepare_clipboard(page: &Page, items: &mut [Element]) {
    crate::engine::table::normalize_clipboard(items);
    if !items.iter().any(|e| matches!(e, Element::Connector(_))) {
        return;
    }
    let ids: std::collections::HashSet<_> = items.iter().map(|e| e.base().id.clone()).collect();
    let external = |end: &Endpoint| matches!(end, Endpoint::Port { element_id, .. } if !ids.contains(element_id));
    for item in items {
        let Element::Connector(wire) = item else {
            continue;
        };
        let detach = [external(&wire.start), external(&wire.end)];
        ops::detach_wire_ends(page, wire, detach);
    }
}

pub(crate) fn moving_selection(page: &Page, editor: &Editor) -> Vec<Element> {
    let movable = crate::engine::containers::with_contents(page, movable_selected(page, editor));
    crate::engine::table::movement(page, movable)
}

fn movable_for_a_drag(
    page: &Page,
    editor: &Editor,
    copy: bool,
) -> (Vec<Element>, Vec<[bool; 2]>, bool) {
    let mut movable = moving_selection(page, editor);
    if movable.iter().all(|e| matches!(e, Element::Connector(_))) {
        // 拖动复制只移动新副本。普通拖动要保留混选中被锁定图形的约束。
        let wires_only = copy
            || !ops::selection_has_boxes(
                page,
                &editor.selection.iter().map(String::as_str).collect(),
            );
        if !wires_only {
            movable.retain(|e| ops::bound_nodes(e).is_none());
        }
        let axes = ops::translation_axes(&movable);
        return (movable, axes, wires_only);
    }
    let axes = ops::translation_axes(&movable);
    // 不把静止的连线计进拖动吸附框。成组成员仍参与组内保护判断。
    let (movable, axes) = movable
        .into_iter()
        .zip(axes)
        .filter(|(e, allowed)| {
            *allowed != [false; 2]
                || !matches!(e, Element::Connector(c) if c.base.group_id.is_none())
        })
        .unzip();
    (movable, axes, false)
}

/// 连接线上「拖拐点」手势作用的那一列点：自由曲线是采样点，其余线型是拐点。
fn bend_points(connector: &ConnectorElement) -> &[Point] {
    if connector.connector == ConnectorKind::Freehand {
        &connector.samples
    } else {
        &connector.waypoints
    }
}

/// [`bend_points`] 的可变版本。
fn bend_points_mut(connector: &mut ConnectorElement) -> &mut Vec<Point> {
    if connector.connector == ConnectorKind::Freehand {
        &mut connector.samples
    } else {
        &mut connector.waypoints
    }
}

/// 拖动复制的起点：把 `originals` 原地复制一份放进页面、改成选中这些副本，返回副本。
/// 要先让历史栈快照过复制前的页面，撤销一次才回到复制之前。
fn duplicate_in_place(
    editor: &mut Editor,
    page: &Page,
    originals: &[Element],
) -> AppResult<Vec<Element>> {
    let mut copies = ops::clone_elements(page, originals, 0.0, 0.0);
    let first = ops::next_connector_order(page);
    for (offset, item) in copies.iter_mut().enumerate() {
        if let Element::Connector(c) = item {
            c.added = Some(first.saturating_add(offset as u32));
        }
    }
    editor.selection = copies
        .iter()
        .map(|element| element.base().id.clone())
        .collect();
    // 副本沿用原件的图层：各自放回那一层的最上面
    let page = active_page_mut(editor)?;
    for copy in &copies {
        layers::push_element(page, copy.clone());
    }
    editor.dirty = true;
    Ok(copies)
}

/// 一组元素在给定页面上的呈现几何。
fn presented(page: &Page, elements: &[Element]) -> Vec<ElementBase> {
    elements
        .iter()
        .map(|element| render::presented_base(page, element))
        .collect()
}

/// 把元素整体写回当前页（按 id 替换）。
fn store_element(editor: &mut Editor, element: Element) {
    let id = element.base().id.clone();
    // 多选时复用场景索引，结构改变后仍须核对 id，失配再回退扫描。
    let index = editor
        .render_plan
        .as_ref()
        .and_then(|p| p.indexed_move)
        .or_else(|| editor.graph.borrow().get(&id).map(|entry| entry.0));
    if let Some(index) = index {
        if let Some(slot) = active_page_mut(editor)
            .ok()
            .and_then(|p| p.elements.get_mut(index))
            .filter(|e| e.base().id == id)
        {
            *slot = element;
            return;
        }
    }
    if let Some(slot) = active_page_mut(editor)
        .ok()
        .and_then(|page| page.elements.iter_mut().find(|e| e.base().id == id))
    {
        *slot = element;
    }
}

/// 当前页上的连接线（不存在或不是连接线都报错）。
fn connector_element<'a>(page: &'a Page, id: &str) -> AppResult<&'a ConnectorElement> {
    match ports::find_element(page, id) {
        Some(Element::Connector(connector)) => Ok(connector),
        Some(_) => Err(AppError::InvalidInput(format!("元素 {id} 不是连接线"))),
        None => Err(AppError::NotFound(format!("连接线 {id} 不存在"))),
    }
}

fn connector_of_mut<'a>(editor: &'a mut Editor, id: &str) -> Option<&'a mut ConnectorElement> {
    let page = editor.doc.pages.get_mut(editor.doc.active_page)?;
    let Element::Connector(connector) = page
        .elements
        .iter_mut()
        .find(|element| element.base().id == id)?
    else {
        return None;
    };
    Some(connector)
}

/// 在连接线上按下处新增拐点时它该排在第几位：按 `point`（已落在路线上）沿摊平路线 `flat`
/// 的弧长位置，数出排在它前面的拐点。
fn waypoint_insert_position(connector: &ConnectorElement, flat: &[Point], point: Point) -> usize {
    let Some(at) = routing::polyline_arc_position(flat, point) else {
        return 0;
    };
    bend_points(connector)
        .iter()
        .filter(|waypoint| {
            routing::polyline_arc_position(flat, **waypoint).is_some_and(|position| position < at)
        })
        .count()
}

/// 拖连接线端点时的落点：指针下的形状 / 文本优先钉到最近的胶点（容差内），否则钉到该
/// 元素的自动端口（最近周界点）；什么都没压到就是自由点。同时返回目标元素的胶点。
/// 胶点取自元素的固定端口表：自定义连接点也在里面，同样能吸。
/// 手势帧的占位符环境：页码、页数与标题来自编辑器，日期类取当下时刻
/// （`%today%` 的语义就是「今天」，不需要库里的创建 / 修改时间）。
fn page_env<'p>(page: &'p Page, editor: &Editor) -> crate::engine::placeholders::TextEnv<'p> {
    let context = crate::engine::page_fields::FieldContext {
        count: editor.doc.pages.len(),
        index: editor.doc.active_page,
        title: editor.doc.title.clone(),
        ..Default::default()
    };
    crate::engine::placeholders::TextEnv::of(page, &context)
}

pub(crate) fn connection_target(
    page: &Page,
    dragging: &str,
    point: Point,
    zoom: f64,
) -> (Endpoint, Vec<Point>) {
    let target = page.elements.iter().rev().find(|element| {
        // 「阻止连接」的元素不接新线：端点拖过去不吸它（已有的连接线照常）。这里只看几何，
        // 不看「阻止选中 / 边缘拾取」——那两项管的是选中，不是连线
        element.base().id != dragging
            && super::accepts_new_connection(page, element)
            && hit_element_geometry(page, element, point, zoom)
    });
    let Some(element) = target else {
        return (Endpoint::Free { point }, Vec::new());
    };
    let base = element.base();
    let table = match element {
        Element::Shape(shape) => PortTable::of(shape),
        _ => PortTable::from(ShapeKind::Rectangle),
    };
    let glue = ports::glue_points(base, table);
    let tolerance = CONNECT_SNAP_SCREEN / zoom.max(f64::MIN_POSITIVE);
    let nearest = glue
        .iter()
        .enumerate()
        .filter(|(_, glue)| glue.dist(point) <= tolerance)
        .min_by(|(_, a), (_, b)| {
            a.dist(point)
                .partial_cmp(&b.dist(point))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(index, _)| index as u32);
    let port = match nearest {
        Some(index) => PortRef::Index { index },
        None => PortRef::Auto,
    };
    (
        Endpoint::Port {
            element_id: base.id.clone(),
            port,
        },
        glue,
    )
}

/// 新拉直角线和重拖端点共用。自动周界点随指针变化，不能拿上一帧的位置作基准。
fn snap_free_end(
    page: &Page,
    id: &str,
    start_side: bool,
    point: Point,
    zoom: f64,
) -> Option<Point> {
    let line = connector_element(page, id).ok()?;
    if line.connector != ConnectorKind::Orthogonal || !line.waypoints.is_empty() {
        return None;
    }
    let fixed = if start_side { &line.end } else { &line.start };
    if !matches!(
        fixed,
        Endpoint::Port {
            port: PortRef::Index { .. } | PortRef::Ratio { .. } | PortRef::Flow { .. },
            ..
        }
    ) {
        return None;
    }
    let port = ports::resolve_endpoint(&page.elements, fixed, point)?;
    let dir = ports::endpoint_direction(&page.elements, fixed, point)?;
    routing::on_exit_axis(port, dir, point, SNAP_TOLERANCE_SCREEN / zoom.max(0.01))
}

/// 拖拐点时的吸附：先和两端、别的拐点对齐（横平竖直的线才好看），再吸到相邻两点给出的
/// 45° 对角线上；容差按屏幕像素给。`snap` 为假（参考线显示关着、或按住 Alt 临时关掉）就都不吸。
/// 返回吸附后的点与要画的参考线。
/// 自由曲线的采样点不吸附：手绘的点排得很密，吸到相邻点的横竖上会把线拧歪。
fn snap_waypoint(
    editor: &Editor,
    id: &str,
    index: usize,
    point: Point,
    zoom: f64,
    snap: bool,
) -> (Point, Vec<snap::GuideLine>) {
    let Some(page) = editor.doc.pages.get(editor.doc.active_page) else {
        return (point, Vec::new());
    };
    let Ok(connector) = connector_element(page, id) else {
        return (point, Vec::new());
    };
    if connector.connector == ConnectorKind::Freehand || !snap {
        return (point, Vec::new());
    }
    let (start, end, _, _) = render::connector_ends(&page.elements, connector);
    let tolerance = WAYPOINT_SNAP_SCREEN / zoom.max(f64::MIN_POSITIVE);
    let others: Vec<Point> = [start, end]
        .into_iter()
        .chain(
            connector
                .waypoints
                .iter()
                .enumerate()
                .filter(|(other, _)| *other != index)
                .map(|(_, waypoint)| *waypoint),
        )
        .collect();
    let align = |value: f64, pick: fn(Point) -> f64| {
        others
            .iter()
            .map(|other| pick(*other))
            .filter(|candidate| (candidate - value).abs() <= tolerance)
            .min_by(|a, b| {
                (a - value)
                    .abs()
                    .partial_cmp(&(b - value).abs())
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    };
    let aligned = Point::new(
        align(point.x, |p| p.x).unwrap_or(point.x),
        align(point.y, |p| p.y).unwrap_or(point.y),
    );
    // 角度吸附的锚点：路线上与它相邻的两点（前一个拐点，没有就是起点；后一个拐点，没有就是终点）
    let route: Vec<Point> = std::iter::once(start)
        .chain(connector.waypoints.iter().copied())
        .chain(std::iter::once(end))
        .collect();
    let neighbours: Vec<Point> = [route.get(index), route.get(index + 2)]
        .into_iter()
        .flatten()
        .copied()
        .collect();
    match snap::snap_to_angles(
        aligned,
        (aligned.x != point.x, aligned.y != point.y),
        &neighbours,
        tolerance,
        GUIDE_MARGIN_SCREEN / zoom.max(f64::MIN_POSITIVE),
    ) {
        Some(result) => (result.point, result.guide.into_iter().collect()),
        None => (aligned, Vec::new()),
    }
}

/// 拖连接线的自由端时吸到相邻那一点给出的 45° 对角线上（直线、曲线、带拐点的折线）：
/// 新拉的直角线走 `snap_free_end` 的出线轴，不在这里。
fn snap_free_angle(
    page: &Page,
    id: &str,
    start_side: bool,
    point: Point,
    zoom: f64,
) -> Option<snap::AngleSnap> {
    let line = connector_element(page, id).ok()?;
    if matches!(
        line.connector,
        ConnectorKind::Orthogonal | ConnectorKind::Freehand
    ) {
        return None;
    }
    let (start, end, _, _) = render::connector_ends(&page.elements, line);
    let neighbour = match (line.waypoints.first(), line.waypoints.last()) {
        // 拖起点：相邻的是第一个拐点，没有就是终点
        _ if start_side => line.waypoints.first().copied().unwrap_or(end),
        (_, Some(last)) => *last,
        _ => start,
    };
    snap::snap_to_angles(
        point,
        (false, false),
        &[neighbour],
        WAYPOINT_SNAP_SCREEN / zoom.max(f64::MIN_POSITIVE),
        GUIDE_MARGIN_SCREEN / zoom.max(f64::MIN_POSITIVE),
    )
}

/// 拐点被拖回线上（去掉它之后路线照样从它旁边过）：把它收掉——线形没变，不多留一个手柄。
///
/// 自由曲线的采样点排得密，去掉一个曲线只差一点点，不能照这个规矩收（手柄点一下就没了）：
/// 只有这次手势新加、松手时还留在原路线上的那个采样点才收掉（按在线上没拖开，线形不用变）。
fn drop_redundant_waypoint(editor: &mut Editor, id: &str, index: usize) -> bool {
    let Some(page) = editor.doc.pages.get(editor.doc.active_page) else {
        return false;
    };
    let Some(Element::Connector(connector)) =
        page.elements.iter().find(|element| element.base().id == id)
    else {
        return false;
    };
    if connector.connector == ConnectorKind::Bezier {
        return false;
    }
    let redundant = if connector.connector == ConnectorKind::Freehand {
        fresh_sample_left_on_the_curve(editor.history.gesture_snapshot(), connector, index)
    } else {
        let Some(waypoint) = connector.waypoints.get(index).copied() else {
            return false;
        };
        let mut without = connector.clone();
        without.waypoints.remove(index);
        let flat = routing::flatten(&render::route_of(page, &without), CONNECTOR_HIT_SAMPLES);
        crate::engine::geom::hit::distance_to_polyline(waypoint, &flat) <= WAYPOINT_MERGE
    };
    if !redundant {
        return false;
    }
    let Some(connector) = connector_of_mut(editor, id) else {
        return false;
    };
    bend_points_mut(connector).remove(index);
    editor.dirty = true;
    true
}

/// 自由曲线上第 `index` 个采样点是不是「这次手势新加的、还留在原路线上」：手势开始前的快照
/// 里它不存在（快照比现在少一个采样点），当前位置离原来的路线不到 1pt。
fn fresh_sample_left_on_the_curve(
    before: Option<&[Element]>,
    connector: &ConnectorElement,
    index: usize,
) -> bool {
    let Some(before) = before else {
        return false;
    };
    let Some(Element::Connector(original)) = before
        .iter()
        .find(|element| element.base().id == connector.base.id)
    else {
        return false;
    };
    if original.connector != ConnectorKind::Freehand
        || original.samples.len() + 1 != connector.samples.len()
    {
        return false;
    }
    let Some(sample) = connector.samples.get(index).copied() else {
        return false;
    };
    let (start, end, _, _) = render::connector_ends(before, original);
    let route = routing::Route::Cubic(freehand::segments(start, end, &original.samples));
    let flat = routing::flatten(&route, CONNECTOR_HIT_SAMPLES);
    crate::engine::geom::hit::distance_to_polyline(sample, &flat) <= 1.0
}

/// 新拉的连接线两端几乎重合（原地按抬起、或从胶点拉出去又吸回同一个胶点）：
/// 当作误操作，直接从页面上拿掉。自由曲线画出了采样点就是一笔（可能绕了一圈回到
/// 起点旁），只看两头会把它当成误操作：没有采样点才丢。
fn drop_degenerate_connector(editor: &mut Editor, id: &str) {
    let Some(page) = editor.doc.pages.get_mut(editor.doc.active_page) else {
        return;
    };
    let degenerate = page
        .elements
        .iter()
        .position(|element| element.base().id == id)
        .is_some_and(|index| match &page.elements[index] {
            // 「阻止删除」的连接线不收走（新拉的临时连接线没有保护，照旧收）
            Element::Connector(connector) => {
                !connector.base.protects(ProtectionAspect::Delete) && {
                    let (start, end, _, _) = render::connector_ends(&page.elements, connector);
                    connector.samples.is_empty() && start.dist(end) < MIN_CONNECTOR_LENGTH
                }
            }
            _ => false,
        });
    if degenerate {
        page.elements.retain(|element| element.base().id != id);
        editor.selection.clear();
    }
}

/// 手势帧带的状态：Shift（锁轴 / 等比 / 加选 / 15° 步进）、Alt（中心缩放；临时不吸附）、
/// 吸附开关（关着就不吸）。
#[derive(Debug, Clone, Copy)]
struct Modifiers {
    shift: bool,
    alt: bool,
    snapping: bool,
    hide_ruler_guides: bool,
}

impl Modifiers {
    fn of(req: &GesturePoint) -> Self {
        Self {
            shift: req.shift,
            alt: req.alt.unwrap_or(false),
            snapping: req.snap.unwrap_or(true),
            hide_ruler_guides: req.hide_ruler_guides.unwrap_or(false),
        }
    }

    fn ruler_guides(self, editor: &Editor) -> std::borrow::Cow<'_, [snap::GuideLine]> {
        if self.hide_ruler_guides || !self.snap_allowed() {
            return Default::default();
        }
        snap::visible_guides(&editor.doc.pages[editor.doc.active_page])
    }
    /// 这一帧做不做吸附：开关开着、也没按 Alt 才吸。
    fn snap_allowed(&self) -> bool {
        self.snapping && !self.alt
    }
}

/// 按指针位置重算手势的当前帧（update / end 共用）。
fn apply_gesture_point(editor: &mut Editor, point: Point, zoom: f64, modifiers: Modifiers) {
    let Some(gesture) = editor.gesture.clone() else {
        return;
    };
    let linked = matches!(
        gesture,
        Gesture::Move { .. }
            | Gesture::Resize { .. }
            | Gesture::Rotate { .. }
            | Gesture::Port { .. }
    ) && editor
        .render_plan
        .as_ref()
        .is_some_and(|p| !p.linked.is_empty());
    if !linked {
        apply_gesture_geometry(editor, gesture, point, zoom, modifiers);
        return;
    }
    // 公式可能在缩放后把未拖动的另一条边推过纸边。按联动后的外接框
    // 缩短手柄行程，重新求值，不能直接改写公式格。普通线性联动只需校正一次。
    let mut pointer = point;
    let mut input = modifiers;
    for attempt in 0..=6 {
        let page = &mut editor.doc.pages[editor.doc.active_page];
        for (i, original) in &editor.render_plan.as_ref().unwrap().linked {
            page.elements[*i].clone_from(original);
        }
        apply_gesture_geometry(editor, gesture.clone(), pointer, zoom, input);
        let Some(before) = editor.history.gesture_snapshot() else {
            return;
        };
        let page = &mut editor.doc.pages[editor.doc.active_page];
        crate::engine::symbol_sheet::sync_frame(page, before);
        let Gesture::Resize {
            area: Some(area),
            handle,
            frame,
            grab_offset,
            originals,
            ..
        } = &gesture
        else {
            return;
        };
        let linked = &editor.render_plan.as_ref().unwrap().linked;
        let fraction = linked
            .iter()
            .map(|(i, old)| {
                crate::engine::geom::resize::resize_fraction(
                    element_bounds(old.base()),
                    element_bounds(page.elements[*i].base()),
                    *area,
                    true,
                )
                .x
            })
            .fold(1., f64::min);
        if fraction >= 1. {
            return;
        }
        editor.guides.clear();
        let start = selection_geometry(frame, zoom).map(|g| g.anchor_of(*handle).add(*grab_offset));
        if let Some(start) = start.filter(|_| attempt < 6 && fraction > 0.) {
            pointer = start.lerp(pointer, fraction);
            input.snapping = false;
        } else {
            // 非线性公式无法在有限次校正内收回时，只撤回这一帧，仍能反向拖动。
            for (i, original) in linked {
                page.elements[*i].clone_from(original);
            }
            for original in originals {
                store_element(editor, original.clone());
            }
            return;
        }
    }
}

fn apply_gesture_geometry(
    editor: &mut Editor,
    gesture: Gesture,
    point: Point,
    zoom: f64,
    modifiers: Modifiers,
) {
    match gesture {
        Gesture::Move {
            anchor,
            originals,
            wires_only,
            axes,
            bounds,
            limits,
            spring,
            pushed,
            ..
        } => {
            // 上一帧推开的元素先回原位，再按这一帧的落点重算；指针移开时它们自然恢复。
            if !pushed.is_empty() {
                let page = &mut editor.doc.pages[editor.doc.active_page];
                for (id, original) in &pushed {
                    if let Some(slot) = page
                        .elements
                        .iter_mut()
                        .find(|element| element.base().id == *id)
                    {
                        *slot = original.clone();
                    }
                }
                if let Some(Gesture::Move { pushed: slot, .. }) = editor.gesture.as_mut() {
                    slot.clear();
                }
            }
            let mut delta = point.sub(anchor);
            // Shift 锁轴：只走分量大的那个方向
            if modifiers.shift {
                delta = if delta.x.abs() >= delta.y.abs() {
                    Point::new(delta.x, 0.0)
                } else {
                    Point::new(0.0, delta.y)
                };
            }
            // 保护清单：水平 / 垂直位置被锁的单元（自己锁了，或同组任一成员锁了）在那一维不动。
            // 参与的元素全都两维都锁着：怎么拖都不会动，不吸附、不出参考线
            let free_x = axes.iter().any(|allowed| allowed[0]);
            let free_y = axes.iter().any(|allowed| allowed[1]);
            if !free_x && !free_y {
                editor.guides.clear();
                return;
            }
            delta = Point::new(
                if free_x { delta.x } else { 0.0 },
                if free_y { delta.y } else { 0.0 },
            );
            // 整线平移不吸附。混合选择继续让端口跟随图形。
            if wires_only {
                editor.guides.clear();
                editor.snap_glue.clear();
                for (original, [x, y]) in originals.iter().zip(axes) {
                    let step =
                        Point::new(if x { delta.x } else { 0. }, if y { delta.y } else { 0. });
                    let moved =
                        translate_wire(&editor.doc.pages[editor.doc.active_page], original, step);
                    store_element(editor, moved);
                }
                editor.dirty = true;
                return;
            }
            // 吸附关着（参考线开关关了或按着 Alt）：指针在哪元素就在哪，不出参考线
            let tolerance = SNAP_TOLERANCE_SCREEN / zoom.max(f64::MIN_POSITIVE);
            let stationary = if modifiers.snap_allowed() {
                if let Some(index) = editor.render_plan.as_ref().and_then(|p| p.indexed_move) {
                    std::borrow::Cow::Owned(editor.graph.borrow().snap_candidates(
                        index,
                        bounds.translate(delta),
                        tolerance,
                    ))
                } else {
                    stationary_bounds(editor, &originals)
                }
            } else {
                Default::default()
            };
            let snap_result = snap::snap_move_if(
                Some(modifiers.snap_allowed()),
                bounds.translate(delta),
                &stationary,
                tolerance,
                &modifiers.ruler_guides(editor),
            );
            let snap_result = snap::constrain_move(
                snap_result,
                bounds.translate(delta),
                &stationary,
                [
                    free_x && (!modifiers.shift || delta.x != 0.),
                    free_y && (!modifiers.shift || delta.y != 0.),
                ],
            );
            let requested = delta.add(snap_result.delta);
            let final_delta = ops::MovementLimits::constrain(requested, limits.as_ref());
            for (original, [x, y]) in originals.iter().zip(axes) {
                // 吸附修正按整个选区算，各单元只吃自己没被锁的那一分量
                let step = Point::new(
                    if x { final_delta.x } else { 0.0 },
                    if y { final_delta.y } else { 0.0 },
                );
                store_element(editor, ops::move_element(original, step.x, step.y));
            }
            if spring && !wires_only {
                let moving_ids: std::collections::HashSet<&str> = originals
                    .iter()
                    .map(|element| element.base().id.as_str())
                    .collect();
                let targets: Vec<(String, Element, Point)> = {
                    let page = &editor.doc.pages[editor.doc.active_page];
                    crate::engine::spring::pushes(page, bounds.translate(final_delta), &moving_ids)
                        .into_iter()
                        .filter_map(|(id, step)| {
                            let original = pushed
                                .iter()
                                .find(|(pushed_id, _)| *pushed_id == id)
                                .map(|(_, element)| element.clone())
                                .or_else(|| {
                                    page.elements
                                        .iter()
                                        .find(|element| element.base().id == id)
                                        .cloned()
                                })?;
                            Some((id, original, step))
                        })
                        .collect()
                };
                let mut next = Vec::with_capacity(targets.len());
                for (id, original, step) in targets {
                    store_element(editor, ops::move_element(&original, step.x, step.y));
                    next.push((id, original));
                }
                if let Some(Gesture::Move { pushed: slot, .. }) = editor.gesture.as_mut() {
                    *slot = next;
                }
            }
            // 边界优先于磁吸，不能保留已经不在落点上的对齐提示。
            editor.guides = if requested == final_delta {
                snap_result.guides
            } else {
                Vec::new()
            };
            editor.dirty = true;
        }
        Gesture::Resize {
            area,
            handle,
            limits,
            originals,
            ref frame,
            grab_offset,
        } => {
            let corner = point.sub(grab_offset);
            // 缩放吸附：只吸被拖的边 / 角，让它落到其他元素的边、中线或页面参考线上。单个元素按
            // 它自己的矩形吸（随旋转），多个按选区框吸；吸附关着、按着 Alt 或等比缩放时不吸
            let snap_result = {
                let page_bounds = editor
                    .doc
                    .pages
                    .get(editor.doc.active_page)
                    .map(|page| Bounds::from_rect(0.0, 0.0, page.size.width, page.size.height));
                let stationary = if modifiers.snap_allowed() && !modifiers.shift && !limits.aspect {
                    stationary_bounds(editor, &originals)
                } else {
                    Default::default()
                };
                snap::snap_resize(
                    Some(modifiers.snap_allowed()),
                    snap::ResizeSnapInput {
                        originals: frame,
                        limits,
                        handle,
                        pointer: corner,
                        keep_aspect: modifiers.shift,
                        stationary: &stationary,
                        page: page_bounds,
                        threshold: SNAP_TOLERANCE_SCREEN / zoom.max(f64::MIN_POSITIVE),
                        ruler: &modifiers.ruler_guides(editor),
                    },
                )
            };
            let corner = corner.add(snap_result.delta);
            let uniform = modifiers.shift || limits.aspect;
            let mut fraction = Point::new(1., 1.);
            match originals.as_slice() {
                // 单个形状 / 文本：在它自己的坐标系里伸缩（旋转过的也沿自身的边）
                [single, loops @ ..] if frame.len() == 1 => {
                    let before = single.base().clone();
                    let corner = if modifiers.alt {
                        centred_corner(
                            opposite_corner(&before, handle),
                            element_center(&before),
                            corner,
                        )
                    } else {
                        corner
                    };
                    let mut updated = resize_element_with_limits(
                        &before,
                        handle,
                        corner,
                        modifiers.shift,
                        limits,
                    );
                    if modifiers.alt {
                        // 中心缩放：不动的点从对角换成中心
                        let back = element_center(&before).sub(element_center(&updated));
                        updated.x += back.x;
                        updated.y += back.y;
                    }
                    if let Some(area) = area {
                        fraction = crate::engine::geom::resize::limit_resize(
                            &before,
                            &mut updated,
                            area,
                            uniform,
                        );
                    }
                    // 自环不参与选框。按节点自身的轴映射原始点，旋转过的节点也一样。
                    for route in loops {
                        let Element::Connector(mut line) = route.clone() else {
                            continue;
                        };
                        ops::map_loop_points(&mut line, &before, &updated);
                        store_element(editor, Element::Connector(line));
                    }
                    store_resized(editor, single, updated);
                }
                _ => {
                    let frame_bounds = union_bounds(frame);
                    // 中心缩放：以选区框的中心为固定点，被拖的边跟住指针、对边镜像
                    let corner = match (modifiers.alt, frame_bounds) {
                        (true, Some(bounds)) => {
                            let fixed = handle.opposite().anchor();
                            centred_corner(
                                Point::new(
                                    bounds.min_x + fixed.x * bounds.width(),
                                    bounds.min_y + fixed.y * bounds.height(),
                                ),
                                bounds.center(),
                                corner,
                            )
                        }
                        _ => corner,
                    };
                    let Some(mut scale) =
                        group_scale_with_limits(frame, handle, corner, modifiers.shift, limits)
                    else {
                        return;
                    };
                    if modifiers.alt {
                        if let Some(center) = frame_bounds.map(|bounds| bounds.center()) {
                            scale = scale.about_center(center);
                        }
                    }
                    if let Some(area) = area {
                        if let Some(old) = transform_bounds(&originals) {
                            fraction = scale.limit_to(old, area, uniform);
                        }
                    }
                    // 每帧（包括松手）只变换起拖快照。若从页面取回上一帧的线再缩放，
                    // 自由端、拐点与采样点会反复乘以同一个倍率，越拖越远。
                    for mut element in originals {
                        if let Element::Connector(line) = &mut element {
                            ops::map_connector_points(line, true, |p| scale.apply(p));
                        } else {
                            let base = crate::engine::protection::base_mut(&mut element);
                            *base = scale.apply_base(base);
                        }
                        store_element(editor, element);
                    }
                }
            }
            editor.guides = snap_result
                .guides
                .into_iter()
                .filter(|g| match g.axis {
                    snap::Axis::X => fraction.x == 1.,
                    snap::Axis::Y => fraction.y == 1.,
                })
                .collect();
            editor.dirty = true;
        }
        Gesture::Rotate {
            area,
            center,
            originals,
            start_angle,
        } => {
            let mut angle = angle_of(point, center) - start_angle;
            if modifiers.shift {
                angle = (angle / ROTATE_STEP).round() * ROTATE_STEP;
            }
            let rotated: Vec<_> = originals
                .iter()
                .map(|e| ops::rotate_element(e, center, angle))
                .collect();
            let correction = match area {
                Some(area) => match (transform_bounds(&originals), transform_bounds(&rotated)) {
                    (Some(old), Some(new)) => {
                        ops::transform_shift(old, new, area, originals.iter())
                    }
                    _ => Some(Point::ZERO),
                },
                None => Some(Point::ZERO),
            };
            for (before, after) in originals.into_iter().zip(rotated) {
                let updated = match correction {
                    None => before,
                    Some(p) if p != Point::ZERO => ops::move_element(&after, p.x, p.y),
                    _ => after,
                };
                store_element(editor, updated);
            }
            editor.guides.clear();
            editor.dirty = true;
        }
        Gesture::Marquee {
            start,
            nested,
            contains,
            mut lasso,
            ..
        } => {
            if let Some(points) = lasso.as_mut() {
                // 控制单帧代价，长轨迹抽稀后仍可继续延伸。
                if points.len() >= 1024 {
                    *points = points.iter().copied().step_by(2).collect();
                }
                if points
                    .last()
                    .is_some_and(|last| last.dist(point) * zoom >= 2.0)
                {
                    points.push(point);
                }
            }
            if let Some(page) = editor.doc.pages.get(editor.doc.active_page) {
                let mut selection = if let Some(points) = &lasso {
                    lasso_selection(page, points, nested)
                } else {
                    let rect = Bounds::from_points([start, point]).unwrap();
                    marquee_selection(page, rect, contains, nested)
                };
                // 按住 Shift 框选是加选：手势开始前选中的留着，框到的添上去
                if modifiers.shift {
                    if let Some((before, _)) = &editor.gesture_before {
                        let existing: std::collections::HashSet<_> = before.iter().collect();
                        selection.retain(|id| !existing.contains(id));
                        selection.extend_from_slice(before);
                    }
                }
                editor.selection = selection;
            }
            if let Some(Gesture::Marquee {
                current,
                lasso: samples,
                ..
            }) = &mut editor.gesture
            {
                *current = point;
                *samples = lasso;
            }
        }
        Gesture::Connect { ref id, .. } | Gesture::Endpoint { ref id, .. } => {
            let start_side = matches!(
                gesture,
                Gesture::Endpoint {
                    start_side: true,
                    ..
                }
            );
            let plain_line = matches!(gesture, Gesture::Connect { plain: true, .. });
            // 角度吸附的斜参考线：自由端吸到相邻那一点的 45° 对角线上时画
            let mut angle_guides = Vec::new();
            let (endpoint, glue) = match editor.doc.pages.get(editor.doc.active_page) {
                // 线条工具的直线：终点就是指针所在的位置，不钉到图形上
                Some(page) if plain_line => {
                    let point = if modifiers.snap_allowed() {
                        snap_free_angle(page, id, start_side, point, zoom)
                            .inspect(|result| angle_guides.extend(result.guide))
                            .map(|result| result.point)
                            .unwrap_or(point)
                    } else {
                        point
                    };
                    (Endpoint::Free { point }, Vec::new())
                }
                Some(page) => {
                    let (mut end, glue) = connection_target(page, id, point, zoom);
                    if modifiers.snap_allowed() && matches!(end, Endpoint::Free { .. }) {
                        if let Some(point) = snap_free_end(page, id, start_side, point, zoom) {
                            end = Endpoint::Free { point };
                        } else if let Some(result) =
                            snap_free_angle(page, id, start_side, point, zoom)
                        {
                            end = Endpoint::Free {
                                point: result.point,
                            };
                            angle_guides.extend(result.guide);
                        }
                    }
                    (end, glue)
                }
                None => return,
            };
            editor.guides = angle_guides;
            let freehand_stroke = matches!(gesture, Gesture::Connect { .. })
                .then(|| freehand_anchor(editor, id))
                .flatten();
            let creating = matches!(gesture, Gesture::Connect { .. });
            if let Some(connector) = connector_of_mut(editor, id) {
                connector.detached_dirs = None;
                if creating && connector.connector == ConnectorKind::Bezier {
                    if let Endpoint::Free { point: start } = connector.start {
                        connector.waypoints = routing::bezier_controls(start, point).to_vec();
                    }
                }
                if start_side {
                    connector.start = endpoint;
                } else {
                    connector.end = endpoint;
                }
                // 自由曲线：指针经过的位置按最小间距记成采样点（记的是指针，不是吸附后的终点）
                if let Some(from) = freehand_stroke {
                    freehand::push_sample(&mut connector.samples, from, point);
                }
            }
            editor.snap_glue = glue;
            editor.dirty = true;
        }
        Gesture::RouteEdit { id, drag } => {
            let tolerance = if modifiers.snap_allowed() {
                SNAP_TOLERANCE_SCREEN / zoom.max(0.01)
            } else {
                0.
            };
            if let Some(line) = connector_of_mut(editor, &id) {
                line.detached_dirs = None;
                line.waypoints = drag.waypoints(point, tolerance);
                editor.dirty = true;
            }
        }
        Gesture::Bend {
            id,
            index,
            grab_offset,
        } => {
            // 吸附关着（或按住 Alt）就什么都不吸、不画参考线
            let (snapped, guides) = snap_waypoint(
                editor,
                &id,
                index,
                point.sub(grab_offset),
                zoom,
                modifiers.snap_allowed(),
            );
            if let Some(target) = connector_of_mut(editor, &id)
                .and_then(|connector| bend_points_mut(connector).get_mut(index))
            {
                *target = snapped;
            }
            editor.guides = guides;
            editor.dirty = true;
        }
        Gesture::TextBlock {
            id,
            original,
            anchor,
            frame,
            create,
            handle,
        } => {
            if let Some(Element::Shape(shape)) =
                page_mut_of(editor).and_then(|p| p.elements.iter_mut().find(|e| e.base().id == id))
            {
                let next = crate::engine::geom::resize::text_frame(
                    &shape.base,
                    frame,
                    anchor,
                    point,
                    create,
                    handle,
                );
                shape.text_frame = (if next == frame {
                    original
                } else {
                    Some(crate::engine::shapes::relative_frame(
                        next,
                        &shape.base,
                        true,
                    ))
                })
                .map(Box::new);
                editor.dirty = true;
            }
        }
        Gesture::Port {
            id,
            index,
            grab_offset,
        } => {
            // 连接点按「指针 − 抓取偏移」走，夹在图形的框里
            let page = editor.doc.pages.get(editor.doc.active_page);
            let ratio = page
                .and_then(|page| ports::find_element(page, &id))
                .map(|element| element.base())
                .map(|base| ports::ratio_of(base, point.sub(grab_offset)));
            if let (Some(ratio), Some(Element::Shape(shape))) = (
                ratio,
                page_mut_of(editor).and_then(|page| {
                    page.elements
                        .iter_mut()
                        .find(|element| element.base().id == id)
                }),
            ) {
                if let Some(port) = shape.ports.get_mut(index) {
                    port.x = ratio.x;
                    port.y = ratio.y;
                }
            }
            editor.dirty = true;
        }
        Gesture::Crop {
            id,
            handle,
            from,
            anchor,
        } => {
            // 指针在图片里的位移（比例坐标）推着裁剪区的边；夹回 0–1、整张图就是没有裁剪
            let index = editor.doc.active_page;
            let Some(page) = editor.doc.pages.get_mut(index) else {
                return;
            };
            let Some(Element::Image(image)) = page.elements.iter_mut().find(|e| e.base().id == *id)
            else {
                return;
            };
            let local = crop_local(&image.base, point);
            let delta = Point::new(
                if image.base.width > 0.0 {
                    local.x / image.base.width - anchor.x
                } else {
                    0.0
                },
                if image.base.height > 0.0 {
                    local.y / image.base.height - anchor.y
                } else {
                    0.0
                },
            );
            image.crop = crate::engine::geom::handles::drag_crop(
                from,
                handle,
                delta,
                modifiers.shift,
                modifiers.alt,
            )
            .sanitized();
            editor.dirty = true;
        }
    }
}

/// 指针在图片框里的位置，按镜像后的坐标算：裁剪覆盖层与八个手柄画在镜像过的组里，
/// 位移要和手柄在同一个框里比，否则翻转过的图片上手柄往反方向跑。
fn crop_local(base: &crate::engine::model::ElementBase, point: Point) -> Point {
    let local = crate::engine::geom::to_local(base, point);
    Point::new(
        if base.flip_h {
            base.width - local.x
        } else {
            local.x
        },
        if base.flip_v {
            base.height - local.y
        } else {
            local.y
        },
    )
}

/// 当前页的可变引用（手势帧里按 id 改元素用）。
fn page_mut_of(editor: &mut Editor) -> Option<&mut Page> {
    editor.doc.pages.get_mut(editor.doc.active_page)
}

/// 自由曲线的手势该从哪里量采样间距：上一个采样点；还没有就是起点此刻解析出来的位置。
/// 不是自由曲线的连接线返回 `None`（不采样）。
fn freehand_anchor(editor: &Editor, id: &str) -> Option<Point> {
    let page = editor.doc.pages.get(editor.doc.active_page)?;
    let Some(Element::Connector(connector)) = ports::find_element(page, id) else {
        return None;
    };
    (connector.connector == ConnectorKind::Freehand).then(|| {
        connector
            .samples
            .last()
            .copied()
            .unwrap_or_else(|| render::connector_ends(&page.elements, connector).0)
    })
}

/// 未选中、未锁定元素的呈现包围盒（吸附的静止参照）。
fn stationary_bounds<'a>(editor: &'a Editor, moving: &[Element]) -> std::borrow::Cow<'a, [Bounds]> {
    let Some(page) = editor.doc.pages.get(editor.doc.active_page) else {
        return Default::default();
    };
    if let Some(plan) = &editor.render_plan {
        return plan.snap_bounds(page);
    }
    let ids: std::collections::HashSet<_> = moving.iter().map(|e| e.base().id.as_str()).collect();
    page.elements
        .iter()
        .filter(|element| {
            // 锁定的、藏着的层里的元素不当吸附参照
            !layers::is_locked(page, element)
                && !layers::is_hidden(page, element)
                && !ids.contains(element.base().id.as_str())
                && !render::follows_selection(element, &ids)
        })
        .map(|element| match element {
            Element::Connector(_) => element_bounds(&render::presented_base(page, element)),
            _ => element_bounds(element.base()),
        })
        .collect::<Vec<_>>()
        .into()
}

fn transform_bounds(elements: &[Element]) -> Option<Bounds> {
    elements
        .iter()
        .filter(|e| !matches!(e, Element::Connector(_)))
        .map(|e| element_bounds(e.base()))
        .reduce(Bounds::union)
}

fn store_resized(editor: &mut Editor, original: &Element, updated: ElementBase) {
    if let Element::Shape(s) = original {
        if s.sheet_formulas.is_some() {
            let mut next = s.clone();
            next.base = updated;
            store_element(editor, Element::Shape(next));
            return;
        }
    }
    if let Some(base) = base_of_mut(editor, &original.base().id) {
        *base = updated;
    }
}

/// 按 id 找到页内元素的可变几何。
fn base_of_mut<'a>(editor: &'a mut Editor, id: &str) -> Option<&'a mut ElementBase> {
    let page = editor.doc.pages.get_mut(editor.doc.active_page)?;
    page.elements
        .iter_mut()
        .find(|element| element.base().id == id)
        .map(|element| match element {
            Element::Shape(shape) => &mut shape.base,
            Element::Connector(connector) => &mut connector.base,
            Element::Text(text) => &mut text.base,
            Element::Image(image) => &mut image.base,
        })
}

/// 中心缩放（按住 Alt）的等效指针位置：以固定点 `fixed`（对角 / 对边）为基准，把指针离原中心
/// `center` 的位移翻倍——被拖的边 / 角跟住指针、对边照着镜像，尺寸的变化是指针位移的两倍。
/// `resize_element` / `group_scale` 拿它当指针去算尺寸，调用方再把结果挪回原中心。
fn centred_corner(fixed: Point, center: Point, corner: Point) -> Point {
    fixed.add(corner.sub(center).scale(2.0))
}

/// 手柄的对角 / 对边在文档坐标里的位置（随元素旋转）。
fn opposite_corner(base: &ElementBase, handle: Handle) -> Point {
    let fixed = handle.opposite().anchor();
    rotate_point(
        Point::new(
            base.x + fixed.x * base.width,
            base.y + fixed.y * base.height,
        ),
        element_center(base),
        base.rotation,
    )
}

/// 指针相对中心的角度（度；屏幕坐标顺时针为正）。
fn angle_of(point: Point, center: Point) -> f64 {
    let vector = point.sub(center);
    rad_to_deg(vector.y.atan2(vector.x))
}

/// 元素命中（只看几何，不看保护清单）：按元素类型分流；连接线摊平成折线后按容差判定。
/// 找连接线的落点这类「不是在选它」的场合用；画布点选走 [`hit_element`]。
fn hit_element_geometry(page: &Page, element: &Element, point: Point, zoom: f64) -> bool {
    let base = element.base();
    match element {
        Element::Shape(shape) => {
            let filled = shape.table_cell.is_some()
                || (shape.style.fill.flat_color().is_some()
                    && !matches!(shape.style.fill.kind, FillKind::None));
            // 圆角半径以几何为准（`Geometry::corner_radius`），这个实参不再参与判定
            hit_shape(
                base,
                Geometry::of(shape),
                0.0,
                point,
                filled,
                pick_tolerance(shape.style.stroke.width, zoom),
            )
        }
        Element::Text(_) => hit_rect(base, point, pick_tolerance(1.0, zoom)),
        // 图片整个矩形都算命中（透明处也一样）；边框粗了容差跟着宽
        Element::Image(image) => {
            hit_rect(base, point, pick_tolerance(image.style.stroke.width, zoom))
        }
        Element::Connector(connector) => hit_connector(page, connector, point, zoom),
    }
}

/// 连接线的命中：摊平成折线后按容差判定。
fn hit_connector(page: &Page, connector: &ConnectorElement, point: Point, zoom: f64) -> bool {
    let route = render::route_of(page, connector);
    // 连接线比图形难点中：容差多给两个屏幕像素（随缩放换算成文档单位）
    let screen = if zoom > 0.0 { zoom } else { 1.0 };
    let tolerance = pick_tolerance(connector.style.width, zoom) + 2.0 / screen;
    // 跨线记号（弧 / 断口）也参与命中：按画出来的那条线判；页面没开跳线样式就是路线本身
    if let Some(hit) =
        crate::engine::line_jump::hit_drawn(page, connector, &route, point, tolerance)
    {
        return hit;
    }
    let points = routing::flatten(&route, CONNECTOR_HIT_SAMPLES);
    hit_polyline(point, &points, tolerance)
}

/// 元素命中（画布点选用）：在 [`hit_element_geometry`] 之上再看保护清单——
/// - 「阻止选中」的元素点不到（对拾取而言等同于隐藏；锁定不算，锁定的元素照旧点得到，
///   才能选中它去解除锁定）；
/// - 「阻止边缘拾取」的实心图形与文本框只有点在内部才选得中：贴着描边、宽 [`edge_band`] 的
///   边缘带不算。空心图形与连接线本来就只能点线，照旧。
pub(crate) fn hit_element(page: &Page, element: &Element, point: Point, zoom: f64) -> bool {
    if element.base().protection.select {
        return false;
    }
    if !element.base().protection.edge_pick {
        return hit_element_geometry(page, element, point, zoom);
    }
    let base = element.base();
    match element {
        Element::Shape(shape) => {
            let filled = shape.table_cell.is_some()
                || (shape.style.fill.flat_color().is_some()
                    && !matches!(shape.style.fill.kind, FillKind::None));
            // 空心图形只能点线，没有「内部」可收：照旧
            if filled {
                hit_shape_interior(
                    base,
                    Geometry::of(shape),
                    point,
                    edge_band(shape.style.stroke.width, zoom),
                )
            } else {
                hit_shape(
                    base,
                    Geometry::of(shape),
                    0.0,
                    point,
                    filled,
                    pick_tolerance(shape.style.stroke.width, zoom),
                )
            }
        }
        Element::Text(_) => hit_rect_interior(base, point, edge_band(1.0, zoom)),
        Element::Connector(connector) => hit_connector(page, connector, point, zoom),
        // 图片没有「描边内侧」可言：整个矩形都算命中，照几何判定
        Element::Image(_) => hit_element_geometry(page, element, point, zoom),
    }
}

// ---------------------------------------------------------------------------
// Tauri 命令薄封装
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn element_insert(
    state: State<'_, SharedState>,
    req: InsertShapeRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_element_insert(&mut guard, req)
}

#[tauri::command]
pub fn text_insert(state: State<'_, SharedState>, req: TextInsertRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_text_insert(&mut guard, req)
}

#[tauri::command]
pub fn selection_set(
    state: State<'_, SharedState>,
    req: SelectionSetRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_selection_set(&mut guard, req)
}

#[tauri::command]
pub fn selection_neighbor(
    state: State<'_, SharedState>,
    req: SelectionNeighborRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_selection_neighbor(&mut guard, req)
}

/// 某个元素的胶点（文档坐标）：形状是它的固定端口表（四边中点 / 符号包声明点，加自定义连接点），
/// 文本框是四边中点；连接线没有胶点。第 i 个就是 `PortRef::Index { index: i }`。
/// 元素不在当前页时报 `not_found`；保护清单里「阻止连接」的元素返回空表。
pub fn handle_glue_points(state: &mut EngineState, req: ElementIdRequest) -> AppResult<Vec<Point>> {
    let editor = state
        .editor
        .as_ref()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".to_string()))?;
    let page = active_page(editor)?;
    let element = page
        .elements
        .iter()
        .find(|element| element.base().id == req.id)
        .ok_or_else(|| AppError::NotFound(format!("元素 {} 不存在", req.id)))?;
    Ok(super::connection_points(page, element))
}

#[tauri::command]
pub fn glue_points_get(
    state: State<'_, SharedState>,
    req: ElementIdRequest,
) -> AppResult<Vec<Point>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_glue_points(&mut guard, req)
}

#[tauri::command]
pub fn selection_pick(state: State<'_, SharedState>, req: PickRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_selection_pick(&mut guard, req)
}

#[tauri::command]
pub fn selection_marquee(
    state: State<'_, SharedState>,
    req: MarqueeRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_selection_marquee(&mut guard, req)
}

#[tauri::command]
pub fn element_delete(state: State<'_, SharedState>, req: DeleteRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_element_delete(&mut guard, req)
}

#[tauri::command]
pub fn gesture_begin(
    state: State<'_, SharedState>,
    req: GestureBeginRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_gesture_begin(&mut guard, req)
}

#[tauri::command]
pub fn scene_interaction(
    state: State<'_, SharedState>,
    req: SceneInteraction,
) -> AppResult<Option<GestureFrame>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_scene_interaction(&mut guard, req)
}

#[tauri::command]
pub fn gesture_frame(
    state: State<'_, SharedState>,
    req: GestureFrameRequest,
) -> AppResult<Option<GestureFrame>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_gesture_frame(&mut guard, req)
}

#[tauri::command]
pub fn gesture_update(state: State<'_, SharedState>, req: GesturePoint) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_gesture_update(&mut guard, req)
}

#[tauri::command]
pub fn gesture_end(state: State<'_, SharedState>, req: GesturePoint) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_gesture_end(&mut guard, req)
}

#[tauri::command]
pub fn gesture_cancel(state: State<'_, SharedState>, req: SceneRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_gesture_cancel(&mut guard, req)
}

#[tauri::command]
pub fn undo(state: State<'_, SharedState>, req: SceneRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_undo(&mut guard, req)
}

#[tauri::command]
pub fn redo(state: State<'_, SharedState>, req: SceneRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_redo(&mut guard, req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::engine::dto::NewDocRequest;
    use crate::engine::geom::handles::Handle;
    use crate::engine::model::ConnectorKind;

    /// 新建文档 + 插入一个 100×50 的矩形（返回场景）。
    fn doc_with_rect(state: &mut EngineState) -> SceneDto {
        handle_doc_new(state, NewDocRequest::default()).expect("新建");
        handle_element_insert(
            state,
            InsertShapeRequest {
                shape: crate::engine::model::ShapeKind::Rectangle,
                x: 100.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入")
    }

    fn only_element(state: &EngineState) -> Element {
        state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0].clone()
    }

    fn selection_ids(state: &EngineState) -> Vec<String> {
        state.editor.as_ref().expect("编辑器").selection.clone()
    }

    fn at(x: f64, y: f64) -> GesturePoint {
        GesturePoint {
            x,
            y,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: None,
            hide_ruler_guides: None,
        }
    }

    fn select_only(state: &mut EngineState, id: &str) {
        handle_selection_set(
            state,
            SelectionSetRequest {
                nested: None,
                ids: vec![id.to_string()],
                zoom: 1.0,
            },
        )
        .expect("选中");
    }

    /// 一页里横着排三个 80×40 的图形（x = 100 / 300 / 500，y = 200），返回它们的 id。
    fn doc_with_a_row(state: &mut EngineState) -> [String; 3] {
        handle_doc_new(state, NewDocRequest::default()).expect("新建");
        let mut ids = [String::new(), String::new(), String::new()];
        for (slot, x) in ids.iter_mut().zip([100.0, 300.0, 500.0]) {
            let scene = handle_element_insert(
                state,
                InsertShapeRequest {
                    shape: crate::engine::model::ShapeKind::Rectangle,
                    x,
                    y: 200.0,
                    width: 80.0,
                    height: 40.0,
                    zoom: 1.0,
                    stencil: None,
                    within: None,
                    exact: Some(true),
                    square: None,
                    onto: None,
                },
            )
            .expect("插入");
            *slot = scene.selection.expect("新图形处于选中态").ids[0].clone();
        }
        ids
    }

    fn neighbor(state: &mut EngineState, direction: u32) -> SceneDto {
        handle_selection_neighbor(
            state,
            SelectionNeighborRequest {
                direction,
                zoom: 1.0,
            },
        )
        .expect("选邻近")
    }

    #[test]
    fn arrow_navigation_walks_to_the_nearest_element_and_stops_at_the_edge() {
        let mut state = EngineState::in_memory();
        let [left, middle, right] = doc_with_a_row(&mut state);
        select_only(&mut state, &left);
        let walked = neighbor(&mut state, 1);
        assert_eq!(walked.selection.unwrap().ids, vec![middle.clone()]);
        let walked = neighbor(&mut state, 1);
        assert_eq!(walked.selection.unwrap().ids, vec![right.clone()]);
        // 到头了：选择集不动
        let stopped = neighbor(&mut state, 1);
        assert_eq!(stopped.selection.unwrap().ids, vec![right.clone()]);
        let back = neighbor(&mut state, 3);
        assert_eq!(back.selection.unwrap().ids, vec![middle.clone()]);
        // 上面 / 下面没有东西
        assert_eq!(
            neighbor(&mut state, 0).selection.unwrap().ids,
            vec![middle.clone()]
        );
        assert_eq!(
            neighbor(&mut state, 2).selection.unwrap().ids,
            vec![middle.clone()]
        );
        // 不进撤销栈：转了半天撤销层数不变
        let before = back.history.as_ref().expect("历史摘要").undo.len();
        assert_eq!(stopped.history.as_ref().unwrap().undo.len(), before);
    }

    fn select_none(state: &mut EngineState) {
        handle_selection_set(
            state,
            SelectionSetRequest {
                nested: None,
                ids: Vec::new(),
                zoom: 1.0,
            },
        )
        .expect("清空选择集");
    }

    #[test]
    fn arrow_navigation_without_a_selection_starts_from_the_edge() {
        let mut state = EngineState::in_memory();
        let [left, _middle, right] = doc_with_a_row(&mut state);
        select_none(&mut state);
        // 朝右：从最靠右的那个开始；朝左：从最靠左的那个开始
        assert_eq!(
            neighbor(&mut state, 1).selection.unwrap().ids,
            vec![right.clone()]
        );
        select_none(&mut state);
        assert_eq!(
            neighbor(&mut state, 3).selection.unwrap().ids,
            vec![left.clone()]
        );
        // 空页上什么都选不到
        let mut empty = EngineState::in_memory();
        handle_doc_new(&mut empty, NewDocRequest::default()).expect("新建");
        assert!(
            neighbor(&mut empty, 1).selection.is_none(),
            "还是什么都没选"
        );
    }

    #[test]
    fn arrow_navigation_selects_a_whole_group() {
        let mut state = EngineState::in_memory();
        let [left, middle, right] = doc_with_a_row(&mut state);
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![left.clone(), middle.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中两个");
        crate::commands::arrange::handle_arrange(
            &mut state,
            crate::engine::dto::ArrangeRequest {
                action: crate::engine::dto::ArrangeAction::Group,
                zoom: 1.0,
                transform_target: None,
            },
        )
        .expect("成组");
        // 从右边那个朝左一步：邻居是那个组，整组选中（页面顺序）
        select_only(&mut state, &right);
        assert_eq!(
            neighbor(&mut state, 3).selection.unwrap().ids,
            vec![left, middle]
        );
    }

    #[test]
    fn movement_limits_match_pointer_preview_cancel_and_copy() {
        let mut state = EngineState::in_memory();
        let initial = doc_with_rect(&mut state);
        let req = GestureBeginRequest {
            kind: GestureKind::Move {
                target: Some(crate::engine::dto::ArrangeTarget::Page),
            },
            x: 120.,
            y: 110.,
            zoom: 1.,
            copy: None,
            recognize: None,
            spring: None,
        };
        let started = handle_gesture_begin(&mut state, req.clone()).unwrap();
        let limits = started.selection.unwrap().move_pointer.unwrap();
        assert_eq!((limits.min_x, limits.min_y), (20., 10.));
        let outside = at(-400., -300.);
        let preview = handle_gesture_update(&mut state, outside.clone()).unwrap();
        assert_eq!((preview.items[0].x, preview.items[0].y), (0., 0.));
        let restored = handle_gesture_cancel(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(restored.items, initial.items);
        assert_eq!(restored.history, initial.history);
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                copy: Some(true),
                recognize: None,
                ..req
            },
        )
        .unwrap();
        let copied = handle_gesture_end(&mut state, outside).unwrap();
        assert_eq!(copied.items[0], initial.items[0]);
        assert_eq!((copied.items[1].x, copied.items[1].y), (0., 0.));
        assert_eq!(copied.page.width, initial.page.width);
        let undone = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undone.items, initial.items);
    }

    #[test]
    fn cancelling_a_move_gesture_restores_the_page_and_records_nothing() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let id = only_element(&state).base().id.clone();
        select_only(&mut state, &id);
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 120.0,
                y: 110.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开拖");
        handle_gesture_update(&mut state, at(170.0, 140.0)).expect("手势帧");
        assert_eq!(only_element(&state).base().x, 150.0, "手势帧已经挪了");
        let scene = handle_gesture_cancel(&mut state, SceneRequest { zoom: 1.0 }).expect("取消");
        assert_eq!(scene.items[0].x, 100.0, "回到手势开始前的位置");
        let editor = state.editor.as_ref().expect("编辑器");
        assert_eq!(editor.history.depth(), depth, "取消不入撤销栈");
        assert_eq!(editor.selection, vec![id.clone()], "选择集不变");
        assert!(!editor.dirty, "文档没变，不脏");
        // 取消之后迟到的收尾无事可做，不会把页面改回去
        handle_gesture_end(&mut state, at(170.0, 140.0)).expect("迟到的收尾");
        assert_eq!(only_element(&state).base().x, 100.0);
    }

    #[test]
    fn cancelling_a_new_connector_drops_it_and_restores_the_selection() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let id = only_element(&state).base().id.clone();
        select_only(&mut state, &id);
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Connect {
                    start: Endpoint::Port {
                        element_id: id.clone(),
                        port: crate::engine::model::PortRef::Auto,
                    },
                    connector: None,
                    plain: None,
                    avoid: None,
                    freehand: None,
                },
                x: 150.0,
                y: 100.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("拉线");
        let dragging = scene_snapshot(&state, 1.0).expect("场景");
        assert_eq!(dragging.items.len(), 2, "拉线时页面里有这条临时连接线");
        assert_eq!(selection_ids(&state).len(), 1);
        let scene = handle_gesture_cancel(&mut state, SceneRequest { zoom: 1.0 }).expect("取消");
        assert_eq!(scene.items.len(), 1, "取消后临时连接线没了");
        let editor = state.editor.as_ref().expect("编辑器");
        assert_eq!(editor.selection, vec![id.clone()], "选择集回到拉线之前");
        assert_eq!(editor.history.depth(), depth, "不入撤销栈");
    }

    /// 两个矩形（左上角在 (100,100) 与 (300,100)，各 100×50）中间一条直线连接线；返回连接线的 id。
    fn doc_with_a_line(state: &mut EngineState) -> String {
        handle_doc_new(state, NewDocRequest::default()).expect("新建");
        for x in [100.0, 300.0] {
            handle_element_insert(
                state,
                InsertShapeRequest {
                    shape: crate::engine::model::ShapeKind::Rectangle,
                    x,
                    y: 100.0,
                    width: 100.0,
                    height: 50.0,
                    zoom: 1.0,
                    stencil: None,
                    within: None,
                    exact: None,
                    square: None,
                    onto: None,
                },
            )
            .expect("插入");
        }
        crate::commands::arrange::handle_connector_insert(
            state,
            crate::engine::dto::ConnectorInsertRequest {
                start: Point::new(200.0, 125.0),
                end: Point::new(300.0, 125.0),
                connector: crate::engine::model::ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        state.editor.as_ref().expect("编辑器").doc.pages[0].elements[2]
            .base()
            .id
            .clone()
    }

    fn set_waypoints(state: &mut EngineState, id: &str, waypoints: &[(f64, f64)]) {
        let page = &mut state.editor.as_mut().expect("编辑器").doc.pages[0];
        let Some(Element::Connector(connector)) = page
            .elements
            .iter_mut()
            .find(|element| element.base().id == id)
        else {
            panic!("连接线 {id}");
        };
        connector.waypoints = waypoints.iter().map(|(x, y)| Point::new(*x, *y)).collect();
    }

    fn waypoints_of(state: &EngineState, id: &str) -> Vec<(f64, f64)> {
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Some(Element::Connector(connector)) =
            page.elements.iter().find(|element| element.base().id == id)
        else {
            panic!("连接线 {id}");
        };
        connector.waypoints.iter().map(|p| (p.x, p.y)).collect()
    }

    fn begin(state: &mut EngineState, kind: GestureKind, x: f64, y: f64) {
        handle_gesture_begin(
            state,
            GestureBeginRequest {
                kind,
                x,
                y,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开手势");
    }

    fn verify_frame(state: &mut EngineState, base: &SceneDto, x: f64, y: f64) -> GestureFrame {
        let frame = handle_gesture_frame(
            state,
            GestureFrameRequest {
                token: base.gesture_token.clone().unwrap(),
                point: at(x, y),
            },
        )
        .unwrap()
        .unwrap();
        let full = scene_snapshot(state, 1.0).unwrap();
        let mut merged = base.items.clone();
        for item in &frame.items {
            *merged.iter_mut().find(|e| e.id == item.id).unwrap() = item.clone();
        }
        assert_eq!(merged, full.items);
        assert_eq!(frame.selection, full.selection);
        assert_eq!(frame.marquee, full.marquee);
        assert_eq!(frame.guides, full.guides);
        assert_eq!(frame.glue_points, full.glue_points);
        assert_eq!(frame.waypoints, full.waypoints);
        assert_eq!(frame.lasso, full.lasso);
        assert_eq!(frame.custom_ports, full.custom_ports);
        assert_eq!(frame.content_bounds, ops::content_bounds(page(state)));
        assert_eq!(frame.dirty, full.doc.dirty);
        frame
    }

    #[test]
    fn expanded_indexed_move_invalidates_old_frame_and_restores_all_items() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let p = page_mut(&mut state);
        for i in 0..210 {
            let mut e = ShapeElement::new(
                250. + (i % 15) as f64 * 12.,
                20. + (i / 15) as f64 * 12.,
                10.,
                10.,
                crate::engine::model::ShapeKind::Rectangle,
            );
            e.base.id = format!("fixed{i}");
            p.elements.push(Element::Shape(e));
        }
        let scene = scene_snapshot(&state, 1.).unwrap();
        let request = |key: String, action| SceneInteraction {
            key,
            doc_id: scene.doc.id.clone(),
            page_id: scene.page.id.clone(),
            action,
        };
        let start = handle_scene_interaction(
            &mut state,
            request(
                scene.scene_key.clone().unwrap(),
                InteractionAction::Begin(GestureBeginRequest {
                    kind: GestureKind::Move { target: None },
                    x: 150.,
                    y: 125.,
                    zoom: 1.,
                    copy: None,
                    recognize: None,
                    spring: None,
                }),
            ),
        )
        .unwrap()
        .unwrap();
        let end = request(start.token, InteractionAction::End(at(20., 125.)));
        assert!(handle_scene_interaction(&mut state, end.clone())
            .unwrap()
            .is_none());
        let full = scene_snapshot(&state, 1.).unwrap();
        assert_ne!(full.scene_key, scene.scene_key);
        assert_eq!(full.page.width, scene.page.width + 50.);
        assert_eq!(full.items[0].x, 20.);
        assert_eq!(full.items[1].x, 300.);
        assert!(handle_scene_interaction(&mut state, end).unwrap().is_none());
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.page.width, scene.page.width);
        assert_eq!(undo.items[0].x, 100.);
        assert_eq!(undo.items[1].x, 250.);
    }

    #[test]
    fn reusable_scene_pick_zoom_and_begin_share_only_the_same_idle_page() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let p = &mut state.editor.as_mut().unwrap().doc.pages[0];
        for i in 1..=220 {
            let mut e = p.elements[0].clone();
            if let Element::Shape(s) = &mut e {
                s.base.x += 150. * i as f64;
                s.base.id = format!("s{i}");
            }
            p.elements.push(e);
        }
        let mut scene = scene_snapshot(&state, 1.).unwrap();
        let key = scene.scene_key.clone().unwrap();
        let request = |action| SceneInteraction {
            key: key.clone(),
            doc_id: scene.doc.id.clone(),
            page_id: scene.page.id.clone(),
            action,
        };
        let pick = request(InteractionAction::Pick(PickRequest {
            x: 280.,
            y: 120.,
            zoom: 1.,
            additive: false,
            nested: None,
            cycle_after: None,
        }));
        let mut wrong = pick.clone();
        wrong.page_id = "other".into();
        assert!(handle_scene_interaction(&mut state, wrong).is_err());
        let selected = handle_scene_interaction(&mut state, pick.clone())
            .unwrap()
            .unwrap();
        assert!(selected.items.is_empty());
        assert_eq!(selected.selection.unwrap().ids, vec!["s1"]);
        let zoom = handle_scene_interaction(
            &mut state,
            request(InteractionAction::Zoom(SceneRequest { zoom: 2. })),
        )
        .unwrap()
        .unwrap();
        assert_eq!(zoom.content_bounds, scene.content_bounds);
        let start = |copy| {
            request(InteractionAction::Begin(GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 280.,
                y: 120.,
                zoom: 1.,
                copy: Some(copy),
                recognize: None,
                spring: None,
            }))
        };
        assert!(handle_scene_interaction(&mut state, start(true))
            .unwrap()
            .is_none());
        assert_eq!(page(&state).elements.len(), 221);
        let frame = handle_scene_interaction(&mut state, start(false))
            .unwrap()
            .unwrap();
        assert!(frame.items.is_empty());
        assert!(!frame.token.is_empty());
        assert!(handle_scene_interaction(&mut state, pick.clone())
            .unwrap()
            .is_none());
        scene.gesture_token = Some(frame.token);
        assert_eq!(verify_frame(&mut state, &scene, 375., 188.).items.len(), 1);
        let finish = SceneInteraction {
            key: scene.gesture_token.clone().unwrap(),
            action: InteractionAction::End(at(386., 195.)),
            ..pick.clone()
        };
        let done = handle_scene_interaction(&mut state, finish.clone())
            .unwrap()
            .unwrap();
        assert_eq!(done.items.len(), 1);
        assert_ne!(done.scene_key, scene.scene_key);
        assert!(handle_scene_interaction(&mut state, finish)
            .unwrap()
            .is_none());
        let next = SceneInteraction {
            key: done.scene_key.clone().unwrap(),
            ..start(false)
        };
        let restart = handle_scene_interaction(&mut state, next.clone())
            .unwrap()
            .unwrap();
        assert_eq!(restart.content_bounds, ops::content_bounds(page(&state)));
        let prev = page(&state).clone();
        handle_gesture_frame(
            &mut state,
            GestureFrameRequest {
                token: restart.token.clone(),
                point: at(700., 350.),
            },
        )
        .unwrap();
        let canceled = handle_scene_interaction(
            &mut state,
            SceneInteraction {
                key: restart.token,
                action: InteractionAction::Cancel(SceneRequest { zoom: 1. }),
                ..next
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(page(&state), &prev);
        assert_eq!(done.history, canceled.history);
        assert_eq!(done.content_bounds, canceled.content_bounds);
        let full = scene_snapshot(&state, 1.).unwrap();
        assert_eq!(done.history, full.history);
        assert_eq!(done.items[0], full.items[1]);
        assert!(handle_scene_interaction(&mut state, pick)
            .unwrap()
            .is_none());
    }

    #[test]
    fn sparse_frames_refresh_attached_edges_and_reject_obsolete_tokens() {
        let mut state = EngineState::in_memory();
        let line = doc_with_a_line(&mut state);
        let id = page(&state).elements[0].base().id.clone();
        select_only(&mut state, &id);
        begin(&mut state, GestureKind::Move { target: None }, 150., 125.);
        let base = scene_snapshot(&state, 1.).unwrap();
        for (x, y) in [(180., 180.), (30., 20.), (150., 125.)] {
            let frame = verify_frame(&mut state, &base, x, y);
            assert_eq!(frame.items.len(), 2);
            assert!(frame.items.iter().any(|i| i.id == line));
        }
        let old = GestureFrameRequest {
            token: base.gesture_token.unwrap(),
            point: at(500., 500.),
        };
        handle_gesture_cancel(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert!(handle_gesture_frame(&mut state, old.clone())
            .unwrap()
            .is_none());
        begin(&mut state, GestureKind::Move { target: None }, 150., 125.);
        let next = scene_snapshot(&state, 1.).unwrap();
        assert!(handle_gesture_frame(&mut state, old).unwrap().is_none());
        assert_eq!(next, scene_snapshot(&state, 1.).unwrap());
        handle_gesture_end(&mut state, at(170., 125.)).unwrap();
        assert!(scene_snapshot(&state, 1.).unwrap().gesture_token.is_none());
    }

    #[test]
    fn sparse_frames_use_post_insert_order_and_marquee_has_no_replacements() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let base = handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 110.,
                y: 125.,
                zoom: 1.,
                copy: Some(true),
                recognize: None,
                spring: None,
            },
        )
        .unwrap();
        assert_eq!(base.items.len(), 2);
        let copied = verify_frame(&mut state, &base, 280., 200.);
        assert_eq!(copied.items.len(), 1);
        assert_eq!(copied.items[0].id, base.items[1].id);
        handle_gesture_end(&mut state, at(280., 200.)).unwrap();
        begin_connect(
            &mut state,
            (65., 65.),
            Some(ConnectorKind::Straight),
            false,
            None,
        );
        let base = scene_snapshot(&state, 1.).unwrap();
        assert_eq!(verify_frame(&mut state, &base, 100., 125.).items.len(), 1);
        handle_gesture_end(&mut state, at(100., 125.)).unwrap();
        for kind in [
            GestureKind::Marquee {
                nested: None,
                contains: None,
            },
            GestureKind::Lasso { nested: None },
        ] {
            begin(&mut state, kind, 0., 0.);
            let base = scene_snapshot(&state, 1.).unwrap();
            assert!(verify_frame(&mut state, &base, 250., 250.).items.is_empty());
            handle_gesture_cancel(&mut state, SceneRequest { zoom: 1. }).unwrap();
        }
    }

    #[test]
    fn sparse_frames_include_nonlocal_avoidance_and_topic_dependencies() {
        let mut state = EngineState::in_memory();
        let line = doc_with_a_line(&mut state);
        let mut obstacle = page(&state).elements[0].clone();
        if let Element::Shape(shape) = &mut obstacle {
            shape.base.id = "obstacle".into();
            shape.base.y = 280.;
        }
        let p = &mut state.editor.as_mut().unwrap().doc.pages[0];
        p.elements.push(obstacle);
        if let Element::Connector(c) = &mut p.elements[2] {
            c.connector = ConnectorKind::Orthogonal;
            c.avoid = true;
        }
        select_only(&mut state, "obstacle");
        begin(&mut state, GestureKind::Move { target: None }, 150., 305.);
        let base = scene_snapshot(&state, 1.).unwrap();
        let frame = verify_frame(&mut state, &base, 250., 125.);
        assert!(frame.items.iter().any(|i| i.id == line));
        handle_gesture_cancel(&mut state, SceneRequest { zoom: 1. }).unwrap();
        if let Element::Shape(shape) = &mut state.editor.as_mut().unwrap().doc.pages[0].elements[0]
        {
            shape.numbering = Some(crate::engine::topic_numbers::TopicNumbering {
                format: crate::engine::topic_numbers::TopicFormat::Decimal,
                levels: 0,
            });
        }
        begin(
            &mut state,
            GestureKind::Endpoint {
                connector: line,
                start_side: false,
            },
            300.,
            125.,
        );
        let base = scene_snapshot(&state, 1.).unwrap();
        assert_eq!(verify_frame(&mut state, &base, 100., 305.).items.len(), 4);
    }

    #[test]
    fn dragging_an_existing_waypoint_moves_it_instead_of_adding_one() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        set_waypoints(&mut state, &id, &[(250.0, 175.0)]);
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: Some(0),
            },
            250.0,
            175.0,
        );
        // 按下那一刻线形不变：没有多出拐点
        assert_eq!(waypoints_of(&state, &id), vec![(250.0, 175.0)]);
        handle_gesture_update(&mut state, at(260.0, 195.0)).expect("手势帧");
        assert_eq!(waypoints_of(&state, &id), vec![(260.0, 195.0)]);
        handle_gesture_end(&mut state, at(260.0, 195.0)).expect("收尾");
        assert_eq!(waypoints_of(&state, &id), vec![(260.0, 195.0)]);
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(waypoints_of(&state, &id), vec![(250.0, 175.0)]);
    }

    #[test]
    fn dragging_a_waypoint_near_a_diagonal_snaps_onto_it_unless_alt_is_held() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        // 线从 (200,125) 到 (300,125)。在线上按下加一个拐点，再拖到 (260,180)：
        // 离起点 (200,125) 那条斜率 +1 的对角线不到容差，吸到线上的投影 (257.5,182.5)
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: None,
            },
            250.0,
            125.0,
        );
        handle_gesture_update(&mut state, at(260.0, 180.0)).expect("手势帧");
        assert_eq!(waypoints_of(&state, &id), vec![(257.5, 182.5)]);
        // 参考线是斜的：过吸附点、沿 (1,1)，两头各留 12
        let scene = scene_snapshot(&state, 1.0).unwrap();
        assert_eq!(scene.guides.len(), 1);
        assert_eq!(
            scene.guides[0].slant,
            Some([Point::new(245.5, 170.5), Point::new(269.5, 194.5)])
        );
        handle_gesture_end(&mut state, at(260.0, 180.0)).expect("收尾");
        assert_eq!(waypoints_of(&state, &id), vec![(257.5, 182.5)]);
        assert!(scene_snapshot(&state, 1.0).unwrap().guides.is_empty());
        // 按住 Alt：不吸、不画线
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: Some(0),
            },
            257.5,
            182.5,
        );
        let mut held = at(260.0, 186.0);
        held.alt = Some(true);
        handle_gesture_update(&mut state, held).expect("手势帧");
        assert_eq!(waypoints_of(&state, &id), vec![(260.0, 186.0)]);
        assert!(scene_snapshot(&state, 1.0).unwrap().guides.is_empty());
        handle_gesture_end(&mut state, at(260.0, 186.0)).expect("收尾");
    }

    #[test]
    fn dragging_a_free_end_near_a_diagonal_snaps_onto_it() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        // 把直线的终点拖离第二个图形：落点离起点 (200,125) 的对角线不到容差，吸到投影
        begin(
            &mut state,
            GestureKind::Endpoint {
                connector: id.clone(),
                start_side: false,
            },
            300.0,
            125.0,
        );
        handle_gesture_update(&mut state, at(350.0, 272.0)).expect("手势帧");
        let scene = scene_snapshot(&state, 1.0).unwrap();
        let line = scene.items.iter().find(|item| item.id == id).unwrap();
        assert_eq!(
            line.ends,
            vec![Point::new(200.0, 125.0), Point::new(348.5, 273.5)]
        );
        assert_eq!(scene.guides.len(), 1);
        assert_eq!(
            scene.guides[0].slant,
            Some([Point::new(336.5, 261.5), Point::new(360.5, 285.5)])
        );
        handle_gesture_end(&mut state, at(350.0, 272.0)).expect("收尾");
        let Some(Element::Connector(connector)) = state.editor.as_ref().unwrap().doc.pages[0]
            .elements
            .iter()
            .find(|element| element.base().id == id)
        else {
            unreachable!()
        };
        assert_eq!(
            connector.end,
            Endpoint::Free {
                point: Point::new(348.5, 273.5),
            }
        );
    }

    #[test]
    fn pressing_a_segment_adds_a_waypoint_that_follows_the_pointer() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: None,
            },
            250.0,
            125.0,
        );
        // 按下处在线上：拐点就写在按下处
        assert_eq!(waypoints_of(&state, &id), vec![(250.0, 125.0)]);
        handle_gesture_update(&mut state, at(250.0, 175.0)).expect("手势帧");
        assert_eq!(waypoints_of(&state, &id), vec![(250.0, 175.0)]);
        handle_gesture_end(&mut state, at(250.0, 175.0)).expect("收尾");
        assert_eq!(waypoints_of(&state, &id), vec![(250.0, 175.0)]);
    }

    #[test]
    fn pressing_next_to_the_line_starts_the_new_waypoint_on_the_line() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        // 线条下方 7pt 处按下（拾取容差 8 像素内、拐点吸附容差 6 像素外）：
        // 拐点落在线上的投影点，路线没有多出折角
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: None,
            },
            250.0,
            132.0,
        );
        assert_eq!(waypoints_of(&state, &id), vec![(250.0, 125.0)]);
        // 拐点按指针的位移走：挪 2pt 就从投影点挪 2pt，不跳到指针上
        handle_gesture_update(&mut state, at(252.0, 139.0)).expect("手势帧");
        assert_eq!(waypoints_of(&state, &id), vec![(252.0, 132.0)]);
        handle_gesture_end(&mut state, at(252.0, 139.0)).expect("收尾");
        assert_eq!(waypoints_of(&state, &id), vec![(252.0, 132.0)]);
    }

    #[test]
    fn a_new_waypoint_pressed_next_to_the_line_and_released_there_changes_nothing() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: None,
            },
            250.0,
            131.0,
        );
        handle_gesture_end(&mut state, at(250.0, 131.0)).expect("没拖开");
        assert!(
            waypoints_of(&state, &id).is_empty(),
            "拐点还在原线段上，收掉"
        );
        assert!(
            !state.editor.as_ref().expect("编辑器").dirty,
            "原地按下松开不算改动"
        );
    }

    #[test]
    fn pressing_between_two_waypoints_inserts_a_third_between_them() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        // 路线从两个矩形下方绕过去：起点 → (230,200) → (270,200) → 终点。
        // 按在中段的前半截上（离左边那个拐点的顶点更近）：也要插在两个拐点之间
        set_waypoints(&mut state, &id, &[(230.0, 200.0), (270.0, 200.0)]);
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: None,
            },
            240.0,
            200.0,
        );
        assert_eq!(
            waypoints_of(&state, &id),
            vec![(230.0, 200.0), (240.0, 200.0), (270.0, 200.0)]
        );
        handle_gesture_update(&mut state, at(250.0, 230.0)).expect("手势帧");
        assert_eq!(
            waypoints_of(&state, &id),
            vec![(230.0, 200.0), (250.0, 230.0), (270.0, 200.0)]
        );
    }

    #[test]
    fn a_waypoint_dragged_back_onto_the_line_is_removed() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        set_waypoints(&mut state, &id, &[(250.0, 175.0)]);
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: Some(0),
            },
            250.0,
            175.0,
        );
        handle_gesture_end(&mut state, at(250.0, 126.0)).expect("拖回线上");
        assert!(
            waypoints_of(&state, &id).is_empty(),
            "线形没变，不多留一个拐点"
        );
    }

    #[test]
    fn a_new_waypoint_left_on_the_line_is_removed_too() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: None,
            },
            250.0,
            125.0,
        );
        handle_gesture_end(&mut state, at(252.0, 125.0)).expect("没拖开");
        assert!(waypoints_of(&state, &id).is_empty());
    }

    #[test]
    fn waypoints_snap_to_the_ends_with_a_screen_pixel_tolerance() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: None,
            },
            250.0,
            125.0,
        );
        // 离起点 4pt（容差 6 屏幕像素）：吸到 x = 200
        handle_gesture_update(&mut state, at(204.0, 170.0)).expect("手势帧");
        assert_eq!(waypoints_of(&state, &id), vec![(200.0, 170.0)]);
        // 放大到 200%：同样的 4pt 是 8 屏幕像素，超出容差，不再吸
        handle_gesture_update(
            &mut state,
            GesturePoint {
                x: 204.0,
                y: 170.0,
                zoom: 2.0,
                ..at(0.0, 0.0)
            },
        )
        .expect("手势帧");
        assert_eq!(waypoints_of(&state, &id), vec![(204.0, 170.0)]);
    }

    #[test]
    fn dropping_an_endpoint_onto_the_other_end_removes_the_connector() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        begin(
            &mut state,
            GestureKind::Endpoint {
                connector: id.clone(),
                start_side: false,
            },
            300.0,
            125.0,
        );
        handle_gesture_end(&mut state, at(200.0, 125.0)).expect("落到另一端上");
        let editor = state.editor.as_ref().expect("编辑器");
        assert_eq!(
            editor.doc.pages[0].elements.len(),
            2,
            "两头重合的连接线被收掉，两个矩形还在"
        );
        assert!(editor.selection.is_empty());
    }

    #[test]
    fn an_endpoint_dropped_elsewhere_keeps_the_connector() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        begin(
            &mut state,
            GestureKind::Endpoint {
                connector: id.clone(),
                start_side: false,
            },
            300.0,
            125.0,
        );
        // 拖到空白处：成了自由端，线还在
        handle_gesture_end(&mut state, at(420.0, 160.0)).expect("松手");
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        assert_eq!(page.elements.len(), 3);
        assert!(page.elements.iter().any(|element| element.base().id == id));
    }

    #[test]
    fn deleting_a_shape_takes_its_connectors_along_and_undo_brings_them_back() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        for x in [100.0, 300.0] {
            handle_element_insert(
                &mut state,
                InsertShapeRequest {
                    shape: crate::engine::model::ShapeKind::Rectangle,
                    x,
                    y: 100.0,
                    width: 100.0,
                    height: 50.0,
                    zoom: 1.0,
                    stencil: None,
                    within: None,
                    exact: None,
                    square: None,
                    onto: None,
                },
            )
            .expect("插入");
        }
        crate::commands::arrange::handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: Point::new(200.0, 125.0),
                end: Point::new(300.0, 125.0),
                connector: crate::engine::model::ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let first_id = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0]
            .base()
            .id
            .clone();
        assert_eq!(
            state.editor.as_ref().expect("编辑器").doc.pages[0]
                .elements
                .len(),
            3
        );

        // 删第一个矩形：钉在它上面的连接线跟着删，另一个矩形留着
        select_only(&mut state, &first_id);
        handle_element_delete(&mut state, DeleteRequest { zoom: 1.0 }).expect("删除");
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        assert_eq!(page.elements.len(), 1);
        assert!(matches!(page.elements[0], Element::Shape(_)));

        // 一次撤销：矩形和连接线一起回来，连接线还钉在两个矩形上
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(scene.items.len(), 3);
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Connector(line) = &page.elements[2] else {
            panic!("第三个元素应是连接线")
        };
        assert!(matches!(line.start, Endpoint::Port { .. }));
        assert!(matches!(line.end, Endpoint::Port { .. }));
    }

    #[test]
    fn undo_restores_the_selection_and_redo_restores_it_too() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        doc_with_rect(&mut state);
        let id = only_element(&state).base().id.clone();
        select_only(&mut state, &id);
        // 删除会清空选择集；撤销之后选中的是恢复出来的那个元素
        handle_element_delete(&mut state, DeleteRequest { zoom: 1.0 }).expect("删除");
        assert!(selection_ids(&state).is_empty());
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(scene.selection.expect("选中").ids, vec![id.clone()]);
        let scene = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
        assert!(scene.selection.is_none(), "重做的是删除：没有留下来的元素");
    }

    #[test]
    fn undo_jumps_to_the_page_where_the_change_happened() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        doc_with_rect(&mut state);
        let id = only_element(&state).base().id.clone();
        crate::commands::arrange::handle_page(
            &mut state,
            crate::engine::dto::PageRequest {
                action: crate::engine::dto::PageAction::Add,
                zoom: 1.0,
            },
        )
        .expect("加页");
        assert_eq!(state.editor.as_ref().expect("编辑器").doc.active_page, 1);
        // 撤销「加页」：那一页没了，活动页收敛到剩下的页
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(scene.doc.page_count, 1);
        assert_eq!(scene.doc.active_page, 0);
        // 再撤销「插入矩形」
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert!(scene.items.is_empty());
        let scene = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
        assert_eq!(scene.selection.expect("选中").ids, vec![id]);
        // 重做「加页」：像刚加页时一样停在加出来的那一页
        let scene = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
        assert_eq!(scene.doc.page_count, 2);
        assert_eq!(scene.doc.active_page, 1);
    }

    #[test]
    fn cancelling_without_a_gesture_changes_nothing() {
        let mut state = EngineState::in_memory();
        let before = doc_with_rect(&mut state);
        let scene = handle_gesture_cancel(&mut state, SceneRequest { zoom: 1.0 }).expect("取消");
        assert_eq!(scene.items.len(), before.items.len());
        assert_eq!(only_element(&state).base().x, 100.0);
    }

    fn assert_base(element: &Element, x: f64, y: f64, w: f64, h: f64, rotation: f64) {
        let base = element.base();
        for (name, actual, expected) in [
            ("x", base.x, x),
            ("y", base.y, y),
            ("w", base.width, w),
            ("h", base.height, h),
            ("rot", base.rotation, rotation),
        ] {
            assert!(
                (actual - expected).abs() < 1e-9,
                "{name}: {actual} ≠ {expected}"
            );
        }
    }

    #[test]
    fn insert_selects_the_new_element_and_shows_its_box() {
        let mut state = EngineState::in_memory();
        let scene = doc_with_rect(&mut state);
        assert_eq!(scene.items.len(), 1);
        let selection = scene.selection.expect("选中框");
        assert_eq!(selection.ids.len(), 1);
        assert_eq!(
            selection.geometry.bounds,
            Bounds::from_rect(100.0, 100.0, 100.0, 50.0)
        );
        assert!(!scene.doc.dirty, "自动保存后不脏");
        assert!(scene.doc.can_undo);
    }

    #[test]
    fn inserting_on_top_of_existing_elements_cascades_to_a_free_spot() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let insert_at = |state: &mut EngineState, x: f64, y: f64| {
            let scene = handle_element_insert(
                state,
                InsertShapeRequest {
                    shape: ShapeKind::Rectangle,
                    x,
                    y,
                    width: 100.0,
                    height: 50.0,
                    zoom: 1.0,
                    stencil: None,
                    within: None,
                    exact: None,
                    square: None,
                    onto: None,
                },
            )
            .expect("插入");
            let selected = scene.selection.expect("插入后选中").ids[0].clone();
            scene
                .items
                .iter()
                .find(|item| item.id == selected)
                .cloned()
                .expect("渲染项")
        };
        // 同一个落点连着插三个：后面两个挪到附近最近的空位（先下、再上），彼此之间留着空隙
        let first = insert_at(&mut state, 200.0, 200.0);
        let second = insert_at(&mut state, 200.0, 200.0);
        let third = insert_at(&mut state, 200.0, 200.0);
        assert_eq!((first.x, first.y), (200.0, 200.0));
        assert_eq!((second.x, second.y), (200.0, 260.0));
        assert_eq!((third.x, third.y), (200.0, 140.0));
        // 落点离已有元素足够远：原样放下
        let apart = insert_at(&mut state, 500.0, 200.0);
        assert_eq!((apart.x, apart.y), (500.0, 200.0));
        // 只差一点点也算挨着（要留 8pt 间距）：往下挪一格就够
        let near = insert_at(&mut state, 500.0, 300.0 - 50.0 + 4.0);
        assert_eq!((near.x, near.y), (500.0, 274.0));
    }

    #[test]
    fn inserting_keeps_new_shapes_inside_the_visible_area() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 可视区 340×170：100×50 的图形正好排得下 3×3
        let view = Bounds::from_rect(0.0, 0.0, 340.0, 170.0);
        let mut placed = Vec::new();
        for _ in 0..10 {
            let scene = handle_element_insert(
                &mut state,
                InsertShapeRequest {
                    shape: ShapeKind::Rectangle,
                    x: 120.0,
                    y: 60.0,
                    width: 100.0,
                    height: 50.0,
                    zoom: 1.0,
                    stencil: None,
                    within: Some(view),
                    exact: None,
                    square: None,
                    onto: None,
                },
            )
            .expect("插入");
            let selected = scene.selection.expect("插入后选中").ids[0].clone();
            let item = scene
                .items
                .iter()
                .find(|item| item.id == selected)
                .cloned()
                .expect("渲染项");
            assert!(
                view.contains(Bounds::from_rect(item.x, item.y, item.width, item.height)),
                "新图形 {item:?} 跑出了可视区"
            );
            placed.push((item.x, item.y));
        }
        // 原位、下、上、右、左，再四个角；可视区塞满之后摞回原位
        assert_eq!(
            placed,
            vec![
                (120.0, 60.0),
                (120.0, 120.0),
                (120.0, 0.0),
                (240.0, 60.0),
                (0.0, 60.0),
                (240.0, 120.0),
                (240.0, 0.0),
                (0.0, 120.0),
                (0.0, 0.0),
                (120.0, 60.0)
            ]
        );
    }

    #[test]
    fn pick_takes_the_topmost_element() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 两个重叠矩形：下面的 (0,0,100,100)、上面的 (20,20,100,100)。
        // 直接放进页面——插入命令会自动把重叠的落点挪开（见 cascade 测试）
        let stacked: Vec<Element> = [(0.0, 0.0), (20.0, 20.0)]
            .into_iter()
            .map(|(x, y)| {
                Element::Shape(ShapeElement::new(
                    x,
                    y,
                    100.0,
                    100.0,
                    crate::engine::model::ShapeKind::Rectangle,
                ))
            })
            .collect();
        {
            let editor = editor_of_mut(&mut state).expect("编辑器");
            let change = ops::insert_elements(active_page(editor).expect("页面"), &stacked);
            commit_change(editor, change, None).expect("叠放");
        }
        let top_id = state.editor.as_ref().unwrap().doc.pages[0].elements[1]
            .base()
            .id
            .clone();

        // 点在两者重叠区：命中上层
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 50.0,
                y: 50.0,
                zoom: 1.0,
                additive: false,
                nested: None,
                cycle_after: None,
            },
        )
        .expect("拾取");
        assert_eq!(scene.selection.expect("选中框").ids, [top_id]);

        let again = |id: &str| PickRequest {
            x: 50.,
            y: 50.,
            zoom: 1.,
            additive: false,
            nested: None,
            cycle_after: Some(id.to_owned()),
        };
        let lower = handle_selection_pick(&mut state, again(&stacked[1].base().id)).unwrap();
        assert_eq!(lower.selection.unwrap().ids, [stacked[0].base().id.clone()]);
        let stale = handle_selection_pick(&mut state, again(&stacked[1].base().id)).unwrap();
        assert_eq!(stale.selection.unwrap().ids, [stacked[0].base().id.clone()]);
        let empty = handle_selection_pick(&mut state, again(&stacked[0].base().id)).unwrap();
        assert!(empty.selection.is_none());

        // 点空白处：清空选择
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 500.0,
                y: 500.0,
                zoom: 1.0,
                additive: false,
                nested: None,
                cycle_after: None,
            },
        )
        .expect("拾取");
        assert!(scene.selection.is_none());

        // Shift 加选 / 再点取消
        handle_selection_pick(
            &mut state,
            PickRequest {
                x: 5.0,
                y: 5.0,
                zoom: 1.0,
                additive: false,
                nested: None,
                cycle_after: None,
            },
        )
        .expect("选下面的");
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 50.0,
                y: 50.0,
                zoom: 1.0,
                additive: true,
                nested: None,
                cycle_after: None,
            },
        )
        .expect("加选");
        assert_eq!(scene.selection.expect("两个都选").ids.len(), 2);
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 50.0,
                y: 50.0,
                zoom: 1.0,
                additive: true,
                nested: None,
                cycle_after: None,
            },
        )
        .expect("再点取消");
        assert_eq!(scene.selection.expect("只剩一个").ids.len(), 1);
    }

    #[test]
    fn marquee_selects_by_touch_or_containment() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        for (x, y) in [(0.0, 0.0), (300.0, 300.0)] {
            handle_element_insert(
                &mut state,
                InsertShapeRequest {
                    shape: crate::engine::model::ShapeKind::Rectangle,
                    x,
                    y,
                    width: 100.0,
                    height: 100.0,
                    zoom: 1.0,
                    stencil: None,
                    within: None,
                    exact: None,
                    square: None,
                    onto: None,
                },
            )
            .expect("插入");
        }
        // 碰到即选：碰到第一个
        let scene = handle_selection_marquee(
            &mut state,
            MarqueeRequest {
                x: 50.0,
                y: 50.0,
                width: 100.0,
                height: 100.0,
                contains: false,
                zoom: 1.0,
                nested: None,
            },
        )
        .expect("框选");
        assert_eq!(scene.selection.expect("选中").ids.len(), 1);
        // 完全包含：矩形只有部分在框内，不算
        let scene = handle_selection_marquee(
            &mut state,
            MarqueeRequest {
                x: 50.0,
                y: 50.0,
                width: 100.0,
                height: 100.0,
                contains: true,
                zoom: 1.0,
                nested: None,
            },
        )
        .expect("框选");
        assert!(scene.selection.is_none());
    }

    #[test]
    fn move_gesture_then_undo_roundtrip() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let before = only_element(&state).base().x;

        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始");
        let scene = handle_gesture_update(
            &mut state,
            GesturePoint {
                x: 190.0,
                y: 125.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("移动");
        assert!((only_element(&state).base().x - before - 40.0).abs() < 1e-9);
        // 拖动中脏（还没保存）；历史步数还是插入那一步（手势没落成前不新增）
        assert!(scene.doc.dirty);
        assert_eq!(
            state.editor.as_ref().unwrap().history.depth(),
            1,
            "手势未落成前不增加历史步"
        );

        handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 190.0,
                y: 125.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("结束");
        assert!((only_element(&state).base().x - before - 40.0).abs() < 1e-9);
        assert!(!state.editor.as_ref().unwrap().dirty, "结束即自动保存");

        // 一步撤销回到原位
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert!((only_element(&state).base().x - before).abs() < 1e-9);
        // 落库的也是撤销后的位置
        let id = state.editor.as_ref().unwrap().doc.id.clone();
        let stored = state.db.load_document(&id).expect("读库").expect("在库");
        assert!((stored.pages[0].elements[0].base().x - before).abs() < 1e-9);
    }

    #[test]
    fn second_pick_of_a_single_shape_keeps_the_connection_controls() {
        let mut state = EngineState::in_memory();
        let first = doc_with_rect(&mut state);
        let next = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 150.,
                y: 125.,
                zoom: 1.,
                additive: false,
                nested: None,
                cycle_after: Some(first.items[0].id.clone()),
            },
        )
        .unwrap();
        assert_eq!(next.selection, first.selection);
        assert_eq!(next.glue_points.len(), 4);
        assert_eq!(next.history, first.history);
    }

    #[test]
    fn move_expands_paper_and_undo_restores_both_in_one_step() {
        for (x, y, enabled) in [
            (-15., -10., true),
            (1200., 1300., true),
            (-40., 1200., false),
        ] {
            let mut state = EngineState::in_memory();
            let initial = doc_with_rect(&mut state);
            page_mut(&mut state).auto_expand = enabled;
            let size = page(&state).size;
            handle_gesture_begin(
                &mut state,
                GestureBeginRequest {
                    kind: GestureKind::Move { target: None },
                    x: 150.,
                    y: 125.,
                    zoom: 1.,
                    copy: None,
                    recognize: None,
                    spring: None,
                },
            )
            .unwrap();
            let point = GesturePoint {
                x,
                y,
                zoom: 1.,
                shift: false,
                alt: None,
                snap: Some(false),
                hide_ruler_guides: None,
            };
            let preview = handle_gesture_update(&mut state, point.clone()).unwrap();
            assert_eq!(preview.paper_preview.is_some(), enabled);
            assert_eq!(page(&state).size, size);
            let done = handle_gesture_end(&mut state, point).unwrap();
            let grown = page(&state).size;
            assert_eq!(
                grown.width > size.width && grown.height > size.height,
                enabled
            );
            assert!(done.paper_preview.is_none());
            if let Some(bounds) = preview.paper_preview {
                assert_eq!(
                    (bounds.width(), bounds.height()),
                    (grown.width, grown.height)
                );
                assert_eq!(done.items[0].x, x - 50. - bounds.min_x);
                assert_eq!(done.items[0].y, y - 25. - bounds.min_y);
            }
            let stored = state.db.load_document(&initial.doc.id).unwrap().unwrap();
            assert_eq!(stored.pages[0].size, grown);
            assert_eq!(stored.pages[0].elements, page(&state).elements);
            let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(page(&state).size, size);
            assert_eq!(undo.items[0].x, 100.);
            let redo = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(page(&state).size, grown);
            assert_eq!(redo.items[0].x, done.items[0].x);
        }
    }

    #[test]
    fn move_snaps_to_a_stationary_edge() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 静止矩形 (0,0,100,50)；拖动矩形从 (150,0) 往左拖
        for x in [0.0, 150.0] {
            handle_element_insert(
                &mut state,
                InsertShapeRequest {
                    shape: crate::engine::model::ShapeKind::Rectangle,
                    x,
                    y: 0.0,
                    width: 100.0,
                    height: 50.0,
                    zoom: 1.0,
                    stencil: None,
                    within: None,
                    exact: None,
                    square: None,
                    onto: None,
                },
            )
            .expect("插入");
        }
        let moving_id = state.editor.as_ref().unwrap().doc.pages[0].elements[1]
            .base()
            .id
            .clone();
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![moving_id],
                zoom: 1.0,
            },
        )
        .expect("选中");

        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 200.0,
                y: 25.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始");
        // 拖到 x = 106（差 6 < 容差 8）：吸附对齐到 100
        let scene = handle_gesture_update(
            &mut state,
            GesturePoint {
                x: 156.0,
                y: 25.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("移动");
        let moved = state.editor.as_ref().unwrap().doc.pages[0].elements[1].clone();
        assert!(
            (moved.base().x - 100.0).abs() < 1e-9,
            "吸附到 100，实际 {}",
            moved.base().x
        );
        // 两元素 y 相同：x 吸附与 y 对齐各给一条参考线
        assert!(
            scene
                .guides
                .iter()
                .any(|g| g.axis == crate::engine::snap::Axis::X
                    && g.at == 100.
                    && g.span.is_some()),
            "{:?}",
            scene.guides
        );
    }

    #[test]
    fn dragging_height_previews_linked_width_and_undo_preserves_the_formula() {
        use crate::commands::symbol_sheet::{handle_symbol_sheet, SymbolSheetRequest};
        let mut state = EngineState::in_memory();
        let scene = doc_with_rect(&mut state);
        handle_symbol_sheet(
            &mut state,
            SymbolSheetRequest {
                id: scene.items[0].id.clone(),
                page_id: scene.page.id,
                edit: Some(("Width".into(), "=Height*2".into())),
            },
        )
        .unwrap();
        let linked = only_element(&state);
        let start = GestureBeginRequest {
            kind: GestureKind::Resize {
                handle: Handle::S,
                target: None,
            },
            x: 150.,
            y: 158.,
            zoom: 1.,
            copy: None,
            recognize: None,
            spring: None,
        };
        handle_gesture_begin(&mut state, start.clone()).unwrap();
        let updated = handle_gesture_update(&mut state, at(150., 178.)).unwrap();
        assert_eq!(
            (updated.items[0].height, updated.items[0].width),
            (70., 140.)
        );
        handle_gesture_cancel(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(only_element(&state), linked);
        handle_gesture_begin(&mut state, start).unwrap();
        let done = handle_gesture_end(&mut state, at(150., 188.)).unwrap();
        assert_eq!((done.items[0].height, done.items[0].width), (80., 160.));
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(only_element(&state), linked);
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        let Element::Shape(shape) = only_element(&state) else {
            panic!()
        };
        assert_eq!(shape.base.width, 160.);
        assert!(shape.sheet_formulas.is_some());
    }

    fn fixed_page_linked_rect() -> EngineState {
        use crate::commands::symbol_sheet::{handle_symbol_sheet, SymbolSheetRequest};
        let mut state = EngineState::in_memory();
        let scene = doc_with_rect(&mut state);
        state.editor.as_mut().unwrap().doc.pages[0].auto_expand = false;
        handle_symbol_sheet(
            &mut state,
            SymbolSheetRequest {
                id: scene.items[0].id.clone(),
                page_id: scene.page.id,
                edit: Some(("Width".into(), "=Height*2".into())),
            },
        )
        .unwrap();
        state
    }

    #[test]
    fn diagonal_move_limits_a_position_linked_to_both_axes() {
        use crate::commands::symbol_sheet::{handle_symbol_sheet, SymbolSheetRequest};
        use crate::engine::dto::ArrangeTarget;
        let mut state = EngineState::in_memory();
        let scene = doc_with_rect(&mut state);
        let source = scene.items[0].id.clone();
        let n = scene.items[0].shape_number.unwrap();
        let target = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 10.,
                y: 320.,
                width: 100.,
                height: 50.,
                zoom: 1.,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .unwrap();
        handle_symbol_sheet(
            &mut state,
            SymbolSheetRequest {
                id: target.items[1].id.clone(),
                page_id: scene.page.id,
                edit: Some((
                    "GPinX".into(),
                    format!("=Sheet.{n}!GPinX+Sheet.{n}!GPinY-215"),
                )),
            },
        )
        .unwrap();
        let before = handle_selection_set(
            &mut state,
            SelectionSetRequest {
                ids: vec![source],
                zoom: 1.,
                nested: None,
            },
        )
        .unwrap();
        begin(
            &mut state,
            GestureKind::Move {
                target: Some(ArrangeTarget::Page),
            },
            150.,
            125.,
        );
        let opposite = handle_gesture_update(
            &mut state,
            GesturePoint {
                snap: Some(false),
                ..at(100., 175.)
            },
        )
        .unwrap();
        assert_eq!((opposite.items[0].x, opposite.items[0].y), (50., 150.));
        assert_eq!(opposite.items[1].x, 10.);
        let drag = GesturePoint {
            snap: Some(false),
            ..at(50., 25.)
        };
        let preview = handle_gesture_update(&mut state, drag.clone()).unwrap();
        assert!(preview.items[1].x.abs() < 1e-6);
        assert!((preview.items[0].x - 95.).abs() < 1e-6);
        assert!((preview.items[0].y - 95.).abs() < 1e-6);
        let done = handle_gesture_end(&mut state, drag).unwrap();
        assert_eq!(done.items, preview.items);
        assert_eq!(
            handle_undo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            before.items
        );
        assert_eq!(
            handle_redo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            done.items
        );
    }

    #[test]
    fn fixed_page_linked_resize_limits_the_driving_dimension_and_can_return() {
        let mut state = fixed_page_linked_rect();
        let before = only_element(&state);
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::S,
                target: None,
            },
            150.,
            150.,
        );
        let update = |y| GesturePoint {
            snap: Some(false),
            ..at(150., y)
        };
        handle_gesture_update(&mut state, update(350.)).unwrap();
        let at_edge = only_element(&state);
        let b = at_edge.base();
        assert_eq!((b.x, b.y, b.width, b.height), (0., 100., 300., 150.));
        handle_gesture_update(&mut state, update(180.)).unwrap();
        assert_eq!(only_element(&state).base().width, 160.);
        handle_gesture_end(&mut state, update(350.)).unwrap();
        assert_eq!(only_element(&state), at_edge);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(only_element(&state), before);
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(only_element(&state), at_edge);
    }

    #[test]
    fn fixed_page_linked_size_uses_the_formula_result_before_shifting() {
        use crate::commands::arrange::handle_arrange;
        use crate::engine::dto::{ArrangeAction, ArrangeRequest};
        let mut state = fixed_page_linked_rect();
        let before = only_element(&state);
        let resize = |height| ArrangeRequest {
            action: ArrangeAction::SetSize {
                width: None,
                height: Some(height),
                keep_ratio: Some(false),
            },
            transform_target: None,
            zoom: 1.,
        };
        handle_arrange(&mut state, resize(220.)).unwrap();
        let after = only_element(&state);
        assert_eq!((after.base().x, after.base().width), (0., 440.));
        assert!(matches!(&after, Element::Shape(s) if s.sheet_formulas.is_some()));
        handle_arrange(&mut state, resize(500.)).unwrap();
        assert_eq!(only_element(&state), after);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(only_element(&state), before);
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(only_element(&state), after);
    }

    #[test]
    fn fixed_page_resize_preserves_the_anchor_and_returns_from_the_edge() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        state.editor.as_mut().unwrap().doc.pages[0].auto_expand = false;
        let before = only_element(&state);
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::W,
                target: None,
            },
            100.,
            125.,
        );
        let update = |x| GesturePoint {
            snap: Some(false),
            ..at(x, 125.)
        };
        handle_gesture_update(&mut state, update(-80.)).unwrap();
        let b = only_element(&state);
        assert_eq!((b.base().x, b.base().width), (0., 200.));
        handle_gesture_update(&mut state, update(40.)).unwrap();
        assert_eq!(only_element(&state).base().width, 160.);
        handle_gesture_end(&mut state, update(-120.)).unwrap();
        assert_eq!(only_element(&state), b);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(only_element(&state), before);
    }

    #[test]
    fn fixed_page_center_resize_preserves_ratio_and_honors_margins() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let target = crate::engine::dto::ArrangeTarget::PageMarginsMm {
            left: 25.4,
            right: 10.,
            top: 10.,
            bottom: 10.,
        };
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::E,
                target: Some(target),
            },
            200.,
            125.,
        );
        handle_gesture_end(
            &mut state,
            GesturePoint {
                shift: true,
                alt: Some(true),
                ..at(550., 125.)
            },
        )
        .unwrap();
        let element = only_element(&state);
        let b = element.base();
        assert!((b.x - 72.).abs() < 1e-6 && (b.width - 156.).abs() < 1e-6);
        assert!((b.height - 78.).abs() < 1e-6);
        assert_eq!(element_center(b), Point::new(150., 125.));
    }

    #[test]
    fn resize_gesture_grows_from_the_fixed_corner() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        // 东南角手柄画在角 (200,150) 外侧 8pt 处：按在手柄中心，向右下拖 50
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Resize {
                    handle: Handle::Se,
                    target: None,
                },
                x: 208.0,
                y: 158.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始");
        handle_gesture_update(
            &mut state,
            GesturePoint {
                x: 258.0,
                y: 208.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("缩放");
        handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 258.0,
                y: 208.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("结束");
        // 角跟着指针走了 50：不是贴到指针绝对位置（那样会多出 8）
        assert_base(&only_element(&state), 100.0, 100.0, 150.0, 100.0, 0.0);

        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_base(&only_element(&state), 100.0, 100.0, 100.0, 50.0, 0.0);
    }

    #[test]
    fn pressing_a_handle_without_moving_changes_nothing() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let press = GesturePoint {
            x: 208.0,
            y: 158.0,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: None,
            hide_ruler_guides: None,
        };
        let scene = handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Resize {
                    handle: Handle::Se,
                    target: None,
                },
                x: press.x,
                y: press.y,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始");
        assert!(scene.doc.can_undo, "插入那一步还在");
        let scene = handle_gesture_end(&mut state, press).expect("结束");

        assert_base(&only_element(&state), 100.0, 100.0, 100.0, 50.0, 0.0);
        assert!(!scene.doc.dirty, "没改动就不脏");
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(
            state.editor.as_ref().expect("编辑器").doc.pages[0]
                .elements
                .len(),
            0,
            "只撤销了插入：原地按手柄没有落历史"
        );
    }

    #[test]
    fn rotate_gesture_with_shift_steps_by_15_degrees() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        // 从元素中心正右方开始，拖到正下方（顺时针 90°）；Shift 步进到 90 的倍数没变化
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Rotate { target: None },
                x: 200.0,
                y: 125.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始");
        handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 150.0,
                y: 175.0,
                zoom: 1.0,
                shift: true,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("旋转");
        let element = only_element(&state);
        assert!((element.base().rotation - 90.0).abs() < 1e-9, "转了 90°");
        // 单元素旋转：中心不动
        assert!((element.base().x - 100.0).abs() < 1e-9);

        // 不按 Shift：17° 这种任意角保留原值
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Rotate { target: None },
                x: 200.0,
                y: 125.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始");
        handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 160.0,
                y: 135.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("旋转");
        let rotation = only_element(&state).base().rotation;
        assert!(
            (rotation - 45.0).abs() < 1e-6,
            "atan2(10,10) = 45°，实际 {rotation}"
        );
    }

    #[test]
    fn lasso_tracks_polygon_not_its_bounds_and_cancel_restores_selection() {
        let mut state = EngineState::in_memory();
        let before = doc_with_rect(&mut state);
        let at = |x, y| GesturePoint {
            x,
            y,
            zoom: 1.,
            shift: false,
            alt: None,
            snap: None,
            hide_ruler_guides: None,
        };
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Lasso { nested: None },
                x: 0.,
                y: 0.,
                zoom: 1.,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .unwrap();
        handle_gesture_update(&mut state, at(180., 0.)).unwrap();
        let triangle = handle_gesture_update(&mut state, at(0., 180.)).unwrap();
        assert!(triangle.selection.is_none());
        assert!(triangle.marquee.is_none());
        assert_eq!(triangle.lasso.unwrap().len(), 3);
        let restored = handle_gesture_cancel(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(restored.selection, before.selection);
        assert!(restored.lasso.is_none());
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Lasso { nested: None },
                x: 0.,
                y: 0.,
                zoom: 1.,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .unwrap();
        handle_gesture_update(&mut state, at(250., 0.)).unwrap();
        handle_gesture_update(&mut state, at(250., 200.)).unwrap();
        let selected = handle_gesture_end(&mut state, at(0., 200.)).unwrap();
        assert_eq!(selected.selection, before.selection);
        assert!(selected.lasso.is_none());
        assert_eq!(selected.history, before.history);
    }

    #[test]
    fn marquee_gesture_selects_live_and_leaves_no_history() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let undoable_before = 1; // 插入那一步

        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Marquee {
                    nested: None,
                    contains: None,
                },
                x: 50.0,
                y: 50.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始");
        let scene = handle_gesture_update(
            &mut state,
            GesturePoint {
                x: 300.0,
                y: 300.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("拉框");
        // 橡皮筋出现在场景里，元素被碰选
        assert_eq!(
            scene.marquee,
            Some(Bounds::from_rect(50.0, 50.0, 250.0, 250.0))
        );
        assert_eq!(selection_ids(&state).len(), 1);
        let scene = handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 300.0,
                y: 300.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("结束");
        assert!(scene.marquee.is_none(), "结束后橡皮筋消失");
        assert_eq!(selection_ids(&state).len(), 1);
        assert_eq!(
            state.editor.as_ref().unwrap().history.depth(),
            undoable_before,
            "框选不入历史"
        );
    }

    #[test]
    fn delete_then_undo_restores() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        handle_element_delete(&mut state, DeleteRequest { zoom: 1.0 }).expect("删除");
        assert!(state.editor.as_ref().unwrap().doc.pages[0]
            .elements
            .is_empty());
        assert!(selection_ids(&state).is_empty());

        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(
            state.editor.as_ref().unwrap().doc.pages[0].elements.len(),
            1
        );
    }

    #[test]
    fn locked_elements_do_not_move() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        {
            let editor = state.editor.as_mut().unwrap();
            if let Element::Shape(shape) = &mut editor.doc.pages[0].elements[0] {
                shape.base.locked = true;
            }
        }
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始");
        handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 250.0,
                y: 125.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("结束");
        // 锁定元素不动，也没有新的历史步
        assert!((only_element(&state).base().x - 100.0).abs() < 1e-9);
        assert_eq!(state.editor.as_ref().unwrap().history.depth(), 1);
    }

    #[test]
    fn a_dangling_gesture_cannot_overwrite_later_edits() {
        use crate::engine::dto::{ArrangeAction, ArrangeRequest};
        // 快速点击时前端漏发 gesture_end：手势带着开拖时的旧快照悬着。其间的修改（这里是旋转）
        // 必须保住——非手势命令到来时先放弃悬着的手势，迟到的收尾无事可做。
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始");
        crate::commands::arrange::handle_arrange(
            &mut state,
            ArrangeRequest {
                transform_target: None,
                action: ArrangeAction::Rotate { degrees: 90.0 },
                zoom: 1.0,
            },
        )
        .expect("旋转");
        let scene = handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("迟到的收尾");
        assert_eq!(
            only_element(&state).base().rotation,
            90.0,
            "旋转不能被旧快照盖掉"
        );
        assert_eq!(scene.items[0].rotation, 90.0);

        // 新手势开始时同样先放弃悬着的那个：两个手势不会叠在一起
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始");
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("再次开始");
        assert!(
            state.editor.as_ref().unwrap().history.depth() >= 1,
            "放弃悬着的手势后历史栈保持可用"
        );
    }

    #[test]
    fn updates_without_a_gesture_are_ignored() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        handle_gesture_update(
            &mut state,
            GesturePoint {
                x: 999.0,
                y: 999.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("忽略");
        assert!((only_element(&state).base().x - 100.0).abs() < 1e-9);
    }

    fn page(state: &EngineState) -> &Page {
        &state.editor.as_ref().expect("编辑器").doc.pages[0]
    }

    fn page_mut(state: &mut EngineState) -> &mut Page {
        &mut state.editor.as_mut().expect("编辑器").doc.pages[0]
    }

    /// 直接往页面上放一个矩形（不经插入命令，不会被级联偏移挪走）。
    fn put_rect(state: &mut EngineState, x: f64, y: f64, w: f64, h: f64) -> String {
        let element = Element::Shape(ShapeElement::new(
            x,
            y,
            w,
            h,
            crate::engine::model::ShapeKind::Rectangle,
        ));
        let id = element.base().id.clone();
        page_mut(state).elements.push(element);
        id
    }

    /// 两端都是自由点的直线。
    fn free_line(state: &mut EngineState, start: (f64, f64), end: (f64, f64)) -> String {
        crate::commands::arrange::handle_connector_insert(
            state,
            crate::engine::dto::ConnectorInsertRequest {
                start: Point::new(start.0, start.1),
                end: Point::new(end.0, end.1),
                connector: crate::engine::model::ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        page(state)
            .elements
            .last()
            .expect("连接线")
            .base()
            .id
            .clone()
    }

    fn geometry_of(state: &EngineState, id: &str) -> (f64, f64, f64, f64) {
        let base = page(state)
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素")
            .base();
        (base.x, base.y, base.width, base.height)
    }

    fn assert_geometry(state: &EngineState, id: &str, x: f64, y: f64, w: f64, h: f64) {
        let actual = geometry_of(state, id);
        assert!(
            (actual.0 - x).abs() < 1e-6
                && (actual.1 - y).abs() < 1e-6
                && (actual.2 - w).abs() < 1e-6
                && (actual.3 - h).abs() < 1e-6,
            "{actual:?} ≠ ({x}, {y}, {w}, {h})"
        );
    }

    fn with_modifiers(
        x: f64,
        y: f64,
        shift: bool,
        alt: Option<bool>,
        snap: Option<bool>,
    ) -> GesturePoint {
        GesturePoint {
            x,
            y,
            zoom: 1.0,
            shift,
            alt,
            snap,
            hide_ruler_guides: None,
        }
    }

    /// 自由端连接线的（起点, 终点, 拐点）。
    fn free_points_of(state: &EngineState, id: &str) -> (Point, Point, Vec<Point>) {
        let free = |endpoint: &Endpoint| match endpoint {
            Endpoint::Free { point } => *point,
            other => panic!("应是自由端：{other:?}"),
        };
        match page(state)
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素")
        {
            Element::Connector(connector) => (
                free(&connector.start),
                free(&connector.end),
                connector.waypoints.clone(),
            ),
            other => panic!("应是连接线：{other:?}"),
        }
    }

    fn sorted_selection(state: &EngineState) -> Vec<String> {
        let mut ids = selection_ids(state);
        ids.sort();
        ids
    }

    #[test]
    fn resizing_a_shape_with_a_connector_selected_does_not_jump_at_the_first_frame() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let shape = put_rect(&mut state, 100.0, 100.0, 100.0, 50.0);
        let line = free_line(&mut state, (100.0, 200.0), (200.0, 200.0));
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![shape.clone(), line.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中");
        // 选区框是 (100,100)..(200,201)：按在它的东南手柄上，还没拖
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::Se,
                target: None,
            },
            200.0,
            201.0,
        );
        handle_gesture_update(&mut state, at(200.0, 201.0)).expect("手势帧");
        assert_geometry(&state, &shape, 100.0, 100.0, 100.0, 50.0);
    }

    #[test]
    fn resizing_a_selection_takes_free_endpoints_and_waypoints_along() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let shape = put_rect(&mut state, 100.0, 100.0, 100.0, 50.0);
        let line = free_line(&mut state, (100.0, 200.0), (200.0, 200.0));
        set_waypoints(&mut state, &line, &[(150.0, 240.0)]);
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![shape.clone(), line.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中");
        // 选区框是 (100,100)..(200,240)：东南角拖到 (300,380)，整组放大一倍
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::Se,
                target: None,
            },
            200.0,
            240.0,
        );
        let original = page(&state).elements.clone();
        for (x, y) in [(260., 300.), (300., 380.), (300., 380.), (200., 240.)] {
            handle_gesture_update(&mut state, at(x, y)).unwrap();
        }
        assert_eq!(page(&state).elements, original, "拖回起点不能残留缩放");
        handle_gesture_update(&mut state, at(300., 380.)).unwrap();
        let preview = page(&state).elements.clone();
        handle_gesture_end(&mut state, at(300.0, 380.0)).expect("收尾");
        assert_geometry(&state, &shape, 100.0, 100.0, 200.0, 100.0);
        let (start, end, waypoints) = free_points_of(&state, &line);
        assert_eq!((start.x, start.y), (100.0, 300.0));
        assert_eq!((end.x, end.y), (300.0, 300.0));
        assert_eq!(waypoints, vec![Point::new(200.0, 380.0)]);
        assert_eq!(page(&state).elements, preview, "松手不能再次放大");
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(page(&state).elements, original);
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(page(&state).elements, preview);
    }

    #[test]
    fn locked_box_does_not_turn_a_mixed_selection_into_independent_wires() {
        let mut state = EngineState::in_memory();
        let line = doc_with_a_line(&mut state);
        set_waypoints(&mut state, &line, &[(240., 170.)]);
        let other = put_rect(&mut state, 220., 250., 100., 50.);
        crate::engine::protection::base_mut(page_mut(&mut state).elements.last_mut().unwrap())
            .locked = true;
        let scene = handle_selection_set(
            &mut state,
            SelectionSetRequest {
                ids: vec![line.clone(), other],
                nested: None,
                zoom: 1.,
            },
        )
        .unwrap();
        assert!(!scene.selection.unwrap().rotatable);
        let editor = state.editor.as_ref().unwrap();
        let before = editor.doc.pages[0].elements.clone();
        let depth = editor.history.depth();
        begin(&mut state, GestureKind::Move { target: None }, 240., 170.);
        handle_gesture_end(&mut state, at(290., 200.)).unwrap();
        let editor = state.editor.as_ref().unwrap();
        assert_eq!(editor.history.depth(), depth);
        assert_eq!(editor.doc.pages[0].elements, before);
        begin(&mut state, GestureKind::Rotate { target: None }, 320., 300.);
        handle_gesture_end(&mut state, at(350., 340.)).unwrap();
        assert_eq!(waypoints_of(&state, &line), [(240., 170.)]);
        select_only(&mut state, &line);
        assert!(
            scene_snapshot(&state, 1.)
                .unwrap()
                .selection
                .unwrap()
                .rotatable
        );
    }

    #[test]
    fn manual_self_loop_keeps_its_local_position_on_a_rotated_node() {
        let mut state = EngineState::in_memory();
        let line = doc_with_a_line(&mut state);
        let page = page_mut(&mut state);
        let base = crate::engine::protection::base_mut(&mut page.elements[0]);
        base.rotation = 90.;
        base.y = 200.;
        let id = base.id.clone();
        let Element::Connector(c) = &mut page.elements[2] else {
            unreachable!()
        };
        c.end = Endpoint::Port {
            element_id: id.clone(),
            port: PortRef::Index { index: 0 },
        };
        set_waypoints(&mut state, &line, &[(200., 305.)]);
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                ids: vec![id.clone()],
                zoom: 1.,
                nested: None,
            },
        )
        .unwrap();
        for (kind, from, to, expected) in [
            (
                GestureKind::Move { target: None },
                (150., 225.),
                (185., 250.),
                (235., 330.),
            ),
            // 本地东边向下拖 50，宽度放大 1.5 倍。折点距西边 130，变成 195。
            (
                GestureKind::Resize {
                    handle: Handle::E,
                    target: None,
                },
                (150., 275.),
                (150., 325.),
                (200., 370.),
            ),
        ] {
            begin(&mut state, kind, from.0, from.1);
            let end = GesturePoint {
                snap: Some(false),
                ..at(to.0, to.1)
            };
            handle_gesture_update(&mut state, end.clone()).unwrap();
            handle_gesture_end(&mut state, end).unwrap();
            let (x, y) = waypoints_of(&state, &line)[0];
            assert!(
                (x - expected.0).abs() < 1e-6 && (y - expected.1).abs() < 1e-6,
                "{x},{y}"
            );
            handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(selection_ids(&state), std::slice::from_ref(&id));
            assert_eq!(waypoints_of(&state, &line)[0], (200., 305.));
        }
    }

    #[test]
    fn unselected_manual_route_follows_both_nodes_without_changing_selection_or_pivot() {
        use crate::engine::dto::{ArrangeAction, ArrangeRequest};
        for protected in [false, true] {
            let mut state = EngineState::in_memory();
            let line = doc_with_a_line(&mut state);
            for node in &mut page_mut(&mut state).elements[..2] {
                crate::engine::protection::base_mut(node).y += 100.;
            }
            // 折点超出两图形选区，不能拉大选框或改动旋转中心 (250,225)。
            set_waypoints(&mut state, &line, &[(240., 285.)]);
            crate::engine::protection::base_mut(&mut page_mut(&mut state).elements[2]).locked =
                protected;
            let ids: Vec<_> = page(&state).elements[..2]
                .iter()
                .map(|e| e.base().id.clone())
                .collect();
            handle_selection_set(
                &mut state,
                SelectionSetRequest {
                    ids: ids.clone(),
                    zoom: 1.,
                    nested: None,
                },
            )
            .unwrap();
            let original = page(&state).elements.clone();
            for (kind, from, to, expected) in [
                (
                    GestureKind::Move { target: None },
                    (150., 225.),
                    (190., 250.),
                    (280., 310.),
                ),
                (
                    GestureKind::Resize {
                        handle: Handle::Se,
                        target: None,
                    },
                    (400., 250.),
                    (550., 300.),
                    (310., 370.),
                ),
                (
                    GestureKind::Rotate { target: None },
                    (250., 150.),
                    (325., 225.),
                    (190., 215.),
                ),
            ] {
                begin(&mut state, kind, from.0, from.1);
                let end = GesturePoint {
                    snap: Some(false),
                    ..at(to.0, to.1)
                };
                handle_gesture_update(&mut state, end.clone()).unwrap();
                let preview = page(&state).elements.clone();
                handle_gesture_end(&mut state, end).unwrap();
                assert_eq!(page(&state).elements, preview);
                let (x, y) = waypoints_of(&state, &line)[0];
                let (ex, ey) = if protected { (240., 285.) } else { expected };
                assert!(
                    (x - ex).abs() < 1e-6 && (y - ey).abs() < 1e-6,
                    "{x},{y} vs {ex},{ey}"
                );
                assert_eq!(selection_ids(&state), ids);
                handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
                assert_eq!(page(&state).elements, original);
                assert_eq!(selection_ids(&state), ids);
                handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
                assert_eq!(page(&state).elements, preview);
                assert_eq!(selection_ids(&state), ids);
                handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            }
            crate::commands::arrange::handle_arrange(
                &mut state,
                ArrangeRequest {
                    transform_target: None,
                    zoom: 1.,
                    action: ArrangeAction::Rotate { degrees: 90. },
                },
            )
            .unwrap();
            let (x, y) = waypoints_of(&state, &line)[0];
            let (ex, ey) = if protected {
                (240., 285.)
            } else {
                (190., 215.)
            };
            assert!((x - ex).abs() < 1e-6 && (y - ey).abs() < 1e-6);
        }
    }

    #[test]
    fn mixed_transforms_only_take_waypoints_when_both_bound_nodes_participate() {
        for selected_nodes in 0..=2 {
            let mut state = EngineState::in_memory();
            let line = doc_with_a_line(&mut state);
            set_waypoints(&mut state, &line, &[(240., 170.)]);
            let mut ids = vec![line.clone(), put_rect(&mut state, 220., 250., 100., 50.)];
            ids.extend(
                page(&state)
                    .elements
                    .iter()
                    .take(selected_nodes)
                    .map(|e| e.base().id.clone()),
            );
            handle_selection_set(
                &mut state,
                SelectionSetRequest {
                    ids,
                    zoom: 1.,
                    nested: None,
                },
            )
            .unwrap();
            let original = page(&state).elements.clone();
            for kind in [
                GestureKind::Resize {
                    handle: Handle::Se,
                    target: None,
                },
                GestureKind::Rotate { target: None },
            ] {
                begin(&mut state, kind, 320., 300.);
                handle_gesture_end(&mut state, at(350., 340.)).unwrap();
                assert_eq!(
                    waypoints_of(&state, &line) != [(240., 170.)],
                    selected_nodes == 2
                );
                handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
                assert_eq!(page(&state).elements, original);
            }
            if selected_nodes == 2 {
                crate::engine::protection::base_mut(&mut page_mut(&mut state).elements[0])
                    .protection
                    .rotation = true;
            }
            crate::commands::arrange::handle_arrange(
                &mut state,
                crate::engine::dto::ArrangeRequest {
                    transform_target: None,
                    action: crate::engine::dto::ArrangeAction::Rotate { degrees: 90. },
                    zoom: 1.,
                },
            )
            .unwrap();
            assert_eq!(
                waypoints_of(&state, &line),
                [(240., 170.)],
                "缺少一端或其中一端锁了旋转"
            );
        }
    }

    #[test]
    fn a_rotated_shape_in_a_multi_selection_makes_the_resize_uniform() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let tilted = put_rect(&mut state, 100.0, 100.0, 100.0, 50.0);
        let plain = put_rect(&mut state, 300.0, 100.0, 100.0, 100.0);
        if let Some(Element::Shape(shape)) = page_mut(&mut state)
            .elements
            .iter_mut()
            .find(|element| element.base().id == tilted)
        {
            shape.base.rotation = 45.0;
        }
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![tilted.clone(), plain.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中");
        // 选区框 x∈[96.97,400]、y∈[71.97,200]：东南角拖到一个「横 ×2、纵 ×1」的位置。
        // 有旋转过的元素就整组等比：正方形缩放后还是正方形，长条的宽高比也不变
        let left = 150.0 - 75.0 * std::f64::consts::SQRT_2 / 2.0;
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::Se,
                target: None,
            },
            400.0,
            200.0,
        );
        handle_gesture_end(&mut state, at(800.0 - left, 200.0)).expect("收尾");
        let (_, _, w, h) = geometry_of(&state, &plain);
        assert!((w - h).abs() < 1e-6, "正方形被拉成了 {w}×{h}");
        let (_, _, w, h) = geometry_of(&state, &tilted);
        assert!((w / h - 2.0).abs() < 1e-6, "长条的宽高比变了：{w}×{h}");
        let rotation = page(&state)
            .elements
            .iter()
            .find(|element| element.base().id == tilted)
            .expect("元素")
            .base()
            .rotation;
        assert!((rotation - 45.0).abs() < 1e-6);
    }

    #[test]
    fn alt_resizes_from_the_center_instead_of_the_opposite_corner() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let id = only_element(&state).base().id.clone();
        select_only(&mut state, &id);
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::Se,
                target: None,
            },
            200.0,
            150.0,
        );
        // 东南角拖到 (250,175)：按住 Alt，中心 (150,125) 不动，被拖的角跟住指针、对角镜像
        // （角挪了 (50,25)，两对边各挪这么多：宽 100 → 200、高 50 → 100）
        handle_gesture_update(
            &mut state,
            with_modifiers(250.0, 175.0, false, Some(true), None),
        )
        .expect("手势帧");
        assert_geometry(&state, &id, 50.0, 75.0, 200.0, 100.0);
        // 松开 Alt：回到对角固定
        handle_gesture_update(&mut state, with_modifiers(250.0, 175.0, false, None, None))
            .expect("手势帧");
        assert_geometry(&state, &id, 100.0, 100.0, 150.0, 75.0);
    }

    #[test]
    fn alt_resizing_a_side_handle_keeps_the_edge_under_the_pointer() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let id = only_element(&state).base().id.clone();
        select_only(&mut state, &id);
        // 右边的手柄在 (200,125)：向右拖 30，按住 Alt——右边到 230、左边镜像到 70
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::E,
                target: None,
            },
            200.0,
            125.0,
        );
        handle_gesture_update(
            &mut state,
            with_modifiers(230.0, 125.0, false, Some(true), None),
        )
        .expect("手势帧");
        assert_geometry(&state, &id, 70.0, 100.0, 160.0, 50.0);
    }

    #[test]
    fn alt_resizing_a_rotated_shape_grows_symmetrically() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let id = only_element(&state).base().id.clone();
        // 矩形 (100,100,100,50) 绕中心转 90°：屏幕上占 (125,75,50,100)
        match &mut page_mut(&mut state).elements[0] {
            Element::Shape(shape) => shape.base.rotation = 90.0,
            _ => unreachable!("doc_with_rect 放的是矩形"),
        }
        select_only(&mut state, &id);
        // 它自己的「右边」手柄转到了屏幕下方 (150,175)：按住 Alt 向下拖 20
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::E,
                target: None,
            },
            150.0,
            175.0,
        );
        handle_gesture_update(
            &mut state,
            with_modifiers(150.0, 195.0, false, Some(true), None),
        )
        .expect("手势帧");
        // 自身宽度 100 → 140（上下各长 20），高度与中心不变
        assert_geometry(&state, &id, 80.0, 100.0, 140.0, 50.0);
    }

    #[test]
    fn shift_locks_a_move_to_the_dominant_axis() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let id = only_element(&state).base().id.clone();
        select_only(&mut state, &id);
        begin(&mut state, GestureKind::Move { target: None }, 120.0, 110.0);
        // 位移 (50,30)：横着走
        handle_gesture_update(&mut state, with_modifiers(170.0, 140.0, true, None, None))
            .expect("手势帧");
        assert_geometry(&state, &id, 150.0, 100.0, 100.0, 50.0);
        // 位移 (30,50)：竖着走
        handle_gesture_update(&mut state, with_modifiers(130.0, 160.0, true, None, None))
            .expect("手势帧");
        assert_geometry(&state, &id, 100.0, 150.0, 100.0, 50.0);
        // 不按 Shift：自由拖
        handle_gesture_update(&mut state, with_modifiers(170.0, 140.0, false, None, None))
            .expect("手势帧");
        assert_geometry(&state, &id, 150.0, 130.0, 100.0, 50.0);
    }

    #[test]
    fn snapping_is_skipped_when_switched_off_or_alt_is_held() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 静止矩形 (0,0,100,50)；拖动的矩形 (150,0,100,50)
        put_rect(&mut state, 0.0, 0.0, 100.0, 50.0);
        let moving = put_rect(&mut state, 150.0, 0.0, 100.0, 50.0);
        select_only(&mut state, &moving);
        begin(&mut state, GestureKind::Move { target: None }, 200.0, 25.0);
        // 拖到 x = 106（差 6 < 容差 8）：默认吸附——中心线对到静止矩形的右边，矩形落在 x = 50
        handle_gesture_update(&mut state, at(106.0, 25.0)).expect("手势帧");
        assert_geometry(&state, &moving, 50.0, 0.0, 100.0, 50.0);
        // 按住 Alt：临时不吸——矩形停在指针带到的位置（150 − 94 = 56）
        handle_gesture_update(
            &mut state,
            with_modifiers(106.0, 25.0, false, Some(true), None),
        )
        .expect("手势帧");
        assert_geometry(&state, &moving, 56.0, 0.0, 100.0, 50.0);
        assert!(
            state.editor.as_ref().expect("编辑器").guides.is_empty(),
            "不吸附时也不出参考线"
        );
        // 吸附开关关着
        handle_gesture_update(
            &mut state,
            with_modifiers(106.0, 25.0, false, None, Some(false)),
        )
        .expect("手势帧");
        assert_geometry(&state, &moving, 56.0, 0.0, 100.0, 50.0);
        // 开关开着
        handle_gesture_update(
            &mut state,
            with_modifiers(106.0, 25.0, false, None, Some(true)),
        )
        .expect("手势帧");
        assert_geometry(&state, &moving, 50.0, 0.0, 100.0, 50.0);
    }

    #[test]
    fn marquee_preview_and_release_agree_on_partial_overlap() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let first = put_rect(&mut state, 10., 10., 30., 30.);
        put_rect(&mut state, 60., 10., 30., 30.);
        for contains in [false, true] {
            begin(
                &mut state,
                GestureKind::Marquee {
                    nested: None,
                    contains: Some(contains),
                },
                0.,
                0.,
            );
            let preview = handle_gesture_update(&mut state, at(70., 50.))
                .unwrap()
                .selection
                .unwrap()
                .ids;
            let final_ids = handle_gesture_end(&mut state, at(70., 50.))
                .unwrap()
                .selection
                .unwrap()
                .ids;
            assert_eq!(preview, final_ids);
            assert!(preview.contains(&first));
            assert_eq!(preview.len(), if contains { 1 } else { 2 });
        }
    }
    #[test]
    fn shift_marquee_adds_to_the_selection_instead_of_replacing_it() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let first = put_rect(&mut state, 0.0, 0.0, 100.0, 50.0);
        let second = put_rect(&mut state, 300.0, 0.0, 100.0, 50.0);
        put_rect(&mut state, 600.0, 0.0, 100.0, 50.0);
        select_only(&mut state, &first);
        // 按住 Shift 框住第二个：原来选中的第一个留着
        begin(
            &mut state,
            GestureKind::Marquee {
                nested: None,
                contains: None,
            },
            280.0,
            -20.0,
        );
        handle_gesture_update(&mut state, with_modifiers(420.0, 70.0, true, None, None))
            .expect("手势帧");
        let mut expected = vec![first.clone(), second.clone()];
        expected.sort();
        assert_eq!(sorted_selection(&state), expected);
        // 不按 Shift：换成框到的
        begin(
            &mut state,
            GestureKind::Marquee {
                nested: None,
                contains: None,
            },
            280.0,
            -20.0,
        );
        handle_gesture_update(&mut state, at(420.0, 70.0)).expect("手势帧");
        assert_eq!(sorted_selection(&state), vec![second]);
    }

    #[test]
    fn a_marquee_inside_a_container_selects_its_contents_not_the_container() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let container = put_rect(&mut state, 0.0, 0.0, 800.0, 600.0);
        let inner = put_rect(&mut state, 100.0, 100.0, 50.0, 50.0);
        let marquee = |state: &mut EngineState, x: f64, y: f64, w: f64, h: f64| {
            handle_selection_marquee(
                state,
                MarqueeRequest {
                    x,
                    y,
                    width: w,
                    height: h,
                    contains: false,
                    zoom: 1.0,
                    nested: None,
                },
            )
            .expect("框选");
            sorted_selection(state)
        };
        // 在容器里面框：只选到里面的小矩形，容器自己不算
        assert_eq!(
            marquee(&mut state, 90.0, 90.0, 70.0, 70.0),
            vec![inner.clone()]
        );
        // 框比容器还大：容器也选上
        assert_eq!(marquee(&mut state, -10.0, -10.0, 820.0, 620.0), {
            let mut both = vec![container, inner];
            both.sort();
            both
        });
    }

    #[test]
    fn connector_hit_tolerance_stays_constant_on_screen() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let line = free_line(&mut state, (100.0, 100.0), (300.0, 100.0));
        let page = page(&state).clone();
        let connector = page
            .elements
            .iter()
            .find(|element| element.base().id == line)
            .expect("连接线");
        let near = Point::new(200.0, 103.0);
        // 线下方 3pt：100% 时在容差内
        assert!(hit_element(&page, connector, near, 1.0));
        // 放大到 400%：同样的 3pt 是 12 屏幕像素，超出容差
        assert!(!hit_element(&page, connector, near, 4.0));
    }

    #[test]
    fn route_edit_keeps_pins_and_moves_manual_corners_with_the_selection() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        connector_of_mut(editor_of_mut(&mut state).unwrap(), &id)
            .unwrap()
            .connector = ConnectorKind::Orthogonal;
        select_only(&mut state, &id);
        let request = || SceneRequest { zoom: 1. };
        let edit = |index, corner| GestureKind::RouteEdit {
            connector: id.clone(),
            index,
            corner,
        };
        let depth = state.editor.as_ref().unwrap().history.depth();
        begin(&mut state, edit(None, false), 241., 126.);
        let preview = handle_gesture_update(&mut state, at(245., 176.)).unwrap();
        let line = &preview.items[2];
        assert_eq!(line.ends, [Point::new(200., 125.), Point::new(300., 125.)]);
        let segments = line.segments.as_ref().unwrap();
        assert_eq!(segments.len(), 5, "{segments:?}");
        assert_eq!(segments[2].midpoint, Point::new(250., 175.));
        handle_gesture_cancel(&mut state, request()).unwrap();
        assert!(waypoints_of(&state, &id).is_empty());
        begin(&mut state, edit(Some(0), false), 250., 125.);
        handle_gesture_end(&mut state, at(260., 175.)).unwrap();
        assert_eq!(state.editor.as_ref().unwrap().history.depth(), depth + 1);
        let bent = waypoints_of(&state, &id);
        assert_eq!(
            bent,
            [(212., 125.), (212., 175.), (288., 175.), (288., 125.)]
        );
        handle_undo(&mut state, request()).unwrap();
        assert!(waypoints_of(&state, &id).is_empty());
        handle_redo(&mut state, request()).unwrap();
        begin(&mut state, edit(Some(1), false), 212., 150.);
        let shifted = handle_gesture_end(&mut state, at(232., 187.)).unwrap();
        assert_eq!(
            shifted.items[2].segments.as_ref().unwrap()[1].midpoint,
            Point::new(232., 150.)
        );
        begin(&mut state, edit(Some(2), true), 232., 175.);
        let corner = handle_gesture_end(&mut state, at(242., 195.)).unwrap();
        assert_eq!(
            corner.items[2].segments.as_ref().unwrap()[2].start,
            Point::new(242., 195.)
        );
        assert_eq!(corner.items[2].ends, line.ends);
        let ids = corner.items.iter().map(|i| i.id.clone()).collect();
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                ids,
                zoom: 1.,
                nested: None,
            },
        )
        .unwrap();
        begin(&mut state, GestureKind::Move { target: None }, 260., 195.);
        let moved = handle_gesture_end(&mut state, at(280., 225.)).unwrap();
        assert_eq!(
            moved.items[2].segments.as_ref().unwrap()[2].start,
            Point::new(262., 225.)
        );
        assert_eq!(moved.items[2].ends[0], Point::new(220., 155.));
    }

    #[test]
    fn translating_a_curve_or_orthogonal_wire_preserves_the_drawn_route() {
        for kind in [ConnectorKind::Curved, ConnectorKind::Orthogonal] {
            let mut state = EngineState::in_memory();
            let id = doc_with_a_line(&mut state);
            let mut line = connector_element_of(&state, &id);
            line.connector = kind;
            if kind == ConnectorKind::Curved {
                line.waypoints = vec![Point::new(250., 105.)];
            }
            // 平移后新障碍正好落入原线段的中间。
            put_rect(&mut state, 235., 205., 30., 40.);
            let page = page(&state);
            let points = |c: &ConnectorElement| match render::route_of(page, c) {
                routing::Route::Polyline(points) => points,
                routing::Route::Cubic(parts) => parts.into_iter().flatten().collect(),
            };
            let expected = points(&line);
            let mut element = Element::Connector(line);
            for step in 1..=2 {
                element = translate_wire(page, &element, Point::new(0., 100.));
                let Element::Connector(moved) = &element else {
                    unreachable!()
                };
                assert_eq!(moved.connector, kind);
                let got = points(moved);
                assert_eq!(got.len(), expected.len());
                for (a, b) in got.iter().zip(&expected) {
                    assert!(a.dist(b.add(Point::new(0., 100. * step as f64))) < 1e-6);
                }
            }
        }
    }

    #[test]
    fn moving_wire_never_snaps_but_dragging_each_endpoint_reconnects() {
        let mut state = EngineState::in_memory();
        let id = doc_with_a_line(&mut state);
        let original = connector_element_of(&state, &id);
        let a = put_rect(&mut state, 100., 250., 100., 50.);
        let b = put_rect(&mut state, 300., 250., 100., 50.);
        select_only(&mut state, &id);
        begin(&mut state, GestureKind::Move { target: None }, 250., 125.);
        let moved = handle_gesture_end(&mut state, at(280., 185.)).unwrap();
        let item = moved.items.iter().find(|e| e.id == id).unwrap();
        assert_eq!(item.ends, [Point::new(230., 185.), Point::new(330., 185.)]);
        assert_eq!(moved.selection.unwrap().bound_ends.unwrap(), [false, false]);
        begin(&mut state, GestureKind::Move { target: None }, 280., 185.);
        handle_gesture_end(&mut state, at(252., 273.)).unwrap();
        let free = connector_element_of(&state, &id);
        assert_eq!(
            free.start,
            Endpoint::Free {
                point: Point::new(202., 273.)
            }
        );
        assert_eq!(
            free.end,
            Endpoint::Free {
                point: Point::new(302., 273.)
            }
        );
        begin(&mut state, GestureKind::Move { target: None }, 252., 273.);
        let exact = handle_gesture_end(&mut state, at(250., 275.)).unwrap();
        assert_eq!(exact.selection.unwrap().bound_ends.unwrap(), [false, false]);
        for (start_side, x) in [(true, 200.), (false, 300.)] {
            begin(
                &mut state,
                GestureKind::Endpoint {
                    connector: id.clone(),
                    start_side,
                },
                x,
                275.,
            );
            handle_gesture_end(&mut state, at(x + 2., 273.)).unwrap();
        }
        let line = connector_element_of(&state, &id);
        assert!(matches!(line.start,Endpoint::Port{element_id,..} if element_id==a));
        assert!(matches!(line.end,Endpoint::Port{element_id,..} if element_id==b));
        for _ in 0..5 {
            handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        }
        assert_eq!(connector_element_of(&state, &id), original);
    }

    #[test]
    fn dragging_with_copy_leaves_the_original_and_moves_the_duplicate() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let id = only_element(&state).base().id.clone();
        select_only(&mut state, &id);
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 120.0,
                y: 110.0,
                zoom: 1.0,
                copy: Some(true),
                recognize: None,
                spring: None,
            },
        )
        .expect("拖出副本");
        handle_gesture_end(&mut state, at(170.0, 150.0)).expect("收尾");
        // 原件留在原地，副本被拖走并成为选中项
        assert_eq!(page(&state).elements.len(), 2);
        assert_geometry(&state, &id, 100.0, 100.0, 100.0, 50.0);
        let copy_id = page(&state).elements[1].base().id.clone();
        assert_ne!(copy_id, id);
        assert_geometry(&state, &copy_id, 150.0, 140.0, 100.0, 50.0);
        assert_eq!(sorted_selection(&state), vec![copy_id.clone()]);
        // 撤销一次：副本消失，选择集里不留已经不存在的元素
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(page(&state).elements.len(), 1);
        assert!(!selection_ids(&state).contains(&copy_id));
    }

    #[test]
    fn copying_a_selection_reconnects_its_connectors_to_the_copies() {
        let mut state = EngineState::in_memory();
        let line = doc_with_a_line(&mut state);
        let all: Vec<String> = page(&state)
            .elements
            .iter()
            .map(|element| element.base().id.clone())
            .collect();
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: all.clone(),
                zoom: 1.0,
            },
        )
        .expect("选中");
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
                copy: Some(true),
                recognize: None,
                spring: None,
            },
        )
        .expect("拖出副本");
        handle_gesture_end(&mut state, at(250.0, 225.0)).expect("收尾");
        // 原件原地不动；副本按原来的顺序接在后面（两个图形、连接线），整体挪了 (100,100)，
        // 连接线的副本钉在图形的副本上
        let elements = &page(&state).elements;
        assert_eq!(elements.len(), 6);
        let ids: Vec<String> = elements
            .iter()
            .map(|element| element.base().id.clone())
            .collect();
        assert_eq!(ids[2], line, "原来的连接线还在");
        assert_geometry(&state, &ids[0], 100.0, 100.0, 100.0, 50.0);
        assert_geometry(&state, &ids[3], 200.0, 200.0, 100.0, 50.0);
        assert_geometry(&state, &ids[4], 400.0, 200.0, 100.0, 50.0);
        let mut copies = ids[3..6].to_vec();
        copies.sort();
        assert_eq!(sorted_selection(&state), copies, "选中的是副本");
        let Some(Element::Connector(copy_line)) = page(&state).elements.get(5) else {
            panic!("第六个元素应是连接线的副本");
        };
        match (&copy_line.start, &copy_line.end) {
            (
                Endpoint::Port {
                    element_id: start, ..
                },
                Endpoint::Port {
                    element_id: end, ..
                },
            ) => {
                assert_eq!(
                    (start.as_str(), end.as_str()),
                    (ids[3].as_str(), ids[4].as_str())
                );
            }
            other => panic!("副本的两端应钉在副本上：{other:?}"),
        }
    }

    #[test]
    fn a_second_click_on_a_group_member_goes_into_the_group() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let a = put_rect(&mut state, 100.0, 100.0, 100.0, 50.0);
        let b = put_rect(&mut state, 300.0, 100.0, 100.0, 50.0);
        let other = put_rect(&mut state, 600.0, 100.0, 100.0, 50.0);
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![a.clone(), b.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中");
        crate::commands::arrange::handle_arrange(
            &mut state,
            crate::engine::dto::ArrangeRequest {
                transform_target: None,
                action: crate::engine::dto::ArrangeAction::Group,
                zoom: 1.0,
            },
        )
        .expect("组合");
        let click = |state: &mut EngineState, x: f64, y: f64| {
            handle_selection_pick(
                state,
                PickRequest {
                    x,
                    y,
                    zoom: 1.0,
                    additive: false,
                    nested: None,
                    cycle_after: None,
                },
            )
            .expect("拾取");
            sorted_selection(state)
        };
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: Vec::new(),
                zoom: 1.0,
            },
        )
        .expect("清空选择");
        let mut whole = vec![a.clone(), b.clone()];
        whole.sort();
        // 选区为空时点到成员：选整组
        assert_eq!(click(&mut state, 150.0, 125.0), whole);
        // 已在组里再点一次成员：进到组里，只选点到的那个
        assert_eq!(click(&mut state, 150.0, 125.0), vec![a.clone()]);
        // 进到组里之后点另一个成员：还是只选点到的那个，不会被弹回整组
        assert_eq!(click(&mut state, 350.0, 125.0), vec![b]);
        // 选区落在组外时再点成员：回到选整组
        assert_eq!(click(&mut state, 650.0, 125.0), vec![other]);
        assert_eq!(click(&mut state, 150.0, 125.0), whole);
    }

    #[test]
    fn resizing_snaps_the_dragged_edge_and_can_be_switched_off() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        put_rect(&mut state, 300.0, 100.0, 100.0, 50.0);
        let id = put_rect(&mut state, 100.0, 100.0, 100.0, 50.0);
        select_only(&mut state, &id);
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::E,
                target: None,
            },
            200.0,
            125.0,
        );
        // 右边手柄拖到 x = 293（离静止矩形的左边 300 差 7 < 容差 8）：吸到 300，出参考线
        let scene = handle_gesture_update(&mut state, at(293.0, 125.0)).expect("手势帧");
        assert_geometry(&state, &id, 100.0, 100.0, 200.0, 50.0);
        assert!(!scene.guides.is_empty(), "吸附时出参考线");
        // 参考线开关关着：停在指针的位置，不出参考线
        let scene = handle_gesture_update(
            &mut state,
            with_modifiers(293.0, 125.0, false, None, Some(false)),
        )
        .expect("手势帧");
        assert_geometry(&state, &id, 100.0, 100.0, 193.0, 50.0);
        assert!(scene.guides.is_empty());
        // 等比缩放（Shift）不做对齐吸附：宽跟到指针（193），高按比例长到 96.5、上下对称
        handle_gesture_update(&mut state, with_modifiers(293.0, 125.0, true, None, None))
            .expect("手势帧");
        assert_geometry(&state, &id, 100.0, 76.75, 193.0, 96.5);
    }

    // ---- 绘图工具（exact / square 落点）、连接线线型与线条、嵌套选择 ----

    #[test]
    fn text_frame_respects_transform_protection_cancel_and_stencil_roundtrip() {
        use crate::engine::{geom::to_document, shapes::shape_text_box, stencil};
        let mut state = empty_doc();
        let id = put_rect(&mut state, 100.0, 100.0, 200.0, 100.0);
        let Element::Shape(shape) = &mut page_mut(&mut state).elements[0] else {
            panic!()
        };
        let base = &mut shape.base;
        base.rotation = 90.0;
        base.flip_h = true;
        let from = to_document(base, Point::new(110.0, 60.0));
        let to = to_document(base, Point::new(10.0, 20.0));
        let action = GestureKind::TextBlock {
            element: id,
            create: true,
            handle: None,
        };
        begin(&mut state, action.clone(), from.x, from.y);
        handle_gesture_update(&mut state, at(to.x, to.y)).unwrap();
        handle_gesture_cancel(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        let Element::Shape(target) = &page_mut(&mut state).elements[0] else {
            panic!()
        };
        assert_eq!(target.text_frame, None);
        begin(&mut state, action.clone(), from.x, from.y);
        let scene = handle_gesture_end(&mut state, at(to.x, to.y)).unwrap();
        let b = scene.items[0].text_box;
        assert!((b.min_x - 10.0).abs() < 1e-8 && (b.min_y - 20.0).abs() < 1e-8);
        assert!((b.width() - 100.0).abs() < 1e-8 && (b.height() - 40.0).abs() < 1e-8);
        let Element::Shape(target) = &mut page_mut(&mut state).elements[0] else {
            panic!()
        };
        let mut pack = stencil::my_library();
        pack.upsert(stencil::symbol_from_shape(target, "Example"));
        let saved = stencil::StencilPack::parse(&serde_json::to_string(&pack).unwrap()).unwrap();
        let geometry = Geometry::from(std::sync::Arc::new(saved.stencils[0].clone()));
        let (x, y, w, h) = crate::engine::shapes::text_rect(geometry, 400.0, 200.0);
        for (value, expected) in [(x, 20.0), (y, 40.0), (w, 200.0), (h, 80.0)] {
            assert!((value - expected).abs() < 1e-8);
        }
        target.base.flip_h = false;
        assert!((shape_text_box(target).min_x - 90.0).abs() < 1e-8);
        target.base.protection.text = true;
        begin(&mut state, action, from.x, from.y);
        assert!(state.editor.as_ref().unwrap().gesture.is_none());
    }

    /// 新建一个空文档。
    fn empty_doc() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        state
    }

    /// 像绘图工具那样落一个图形：`x`、`y` 是按下点，`width`、`height` 是到当前指针的有向距离。
    /// 返回新图形的 id。
    fn draw_shape(
        state: &mut EngineState,
        shape: ShapeKind,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        square: bool,
    ) -> String {
        let scene = handle_element_insert(
            state,
            InsertShapeRequest {
                shape,
                x,
                y,
                width,
                height,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: Some(true),
                square: Some(square),
                onto: None,
            },
        )
        .expect("落图形");
        assert_eq!(
            scene
                .selection
                .as_ref()
                .expect("落下的图形被选中")
                .ids
                .len(),
            1,
            "落完只选中新图形"
        );
        scene.selection.expect("选中").ids[0].clone()
    }

    #[test]
    fn exact_insert_lands_where_it_was_drawn_without_cascading() {
        let mut state = empty_doc();
        let first = draw_shape(
            &mut state,
            ShapeKind::Rectangle,
            100.0,
            100.0,
            100.0,
            50.0,
            false,
        );
        // 压在已有元素上再画一个：就落在拖出来的位置，不被挪去别处
        let second = draw_shape(
            &mut state,
            ShapeKind::Ellipse,
            150.0,
            120.0,
            80.0,
            40.0,
            false,
        );
        assert_geometry(&state, &first, 100.0, 100.0, 100.0, 50.0);
        assert_geometry(&state, &second, 150.0, 120.0, 80.0, 40.0);

        // 不带 exact 的插入（从符号库插入）照旧级联错开
        let cascaded = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 150.0,
                y: 120.0,
                width: 80.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入");
        let id = &cascaded.selection.expect("选中").ids[0];
        let (x, y, _, _) = geometry_of(&state, id);
        assert!(
            (x, y) != (150.0, 120.0),
            "级联偏移把新图形挪到附近的空位：({x}, {y})"
        );

        // 两个拖出来的图形各是一步撤销
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(page(&state).elements.len(), 1);
        assert_geometry(&state, &first, 100.0, 100.0, 100.0, 50.0);
    }

    #[test]
    fn drawing_click_uses_tool_defaults_and_centres_even_without_a_catalog() {
        let mut state = empty_doc();
        for (shape, w, h) in [
            (ShapeKind::Rectangle, 100., 22.),
            (ShapeKind::Ellipse, 160., 100.),
            (ShapeKind::Pentagon, 120., 120.),
            (ShapeKind::Star5, 120., 120.),
            (ShapeKind::RoundedRectangle, 160., 100.),
            (ShapeKind::QuarterArc, 120., 120.),
            (ShapeKind::Spiral, 120., 120.),
        ] {
            let id = draw_shape(&mut state, shape, 200., 210., 0., 0., false);
            assert_geometry(&state, &id, 200. - w / 2., 210. - h / 2., w, h);
        }
        let id = draw_shape(&mut state, ShapeKind::Star5, 200., 210., 0., 30., false);
        assert_geometry(&state, &id, 200., 210., 1., 30.);
    }

    #[test]
    fn drawing_click_fits_fixed_paper_without_cascade_or_changing_free_drags() {
        let mut state = empty_doc();
        state.editor.as_mut().unwrap().doc.pages[0].auto_expand = false;
        let size = page(&state).size;
        let mut request = InsertShapeRequest {
            shape: ShapeKind::Ellipse,
            x: size.width - 4.,
            y: -12.,
            width: 160.,
            height: 100.,
            zoom: 1.,
            within: Some(Bounds::from_rect(0., 0., size.width, size.height)),
            stencil: None,
            exact: Some(true),
            square: None,
            onto: None,
        };
        for _ in 0..2 {
            let scene = handle_element_insert(&mut state, request.clone()).unwrap();
            let id = &scene.selection.unwrap().ids[0];
            assert_geometry(&state, id, size.width - 160., 0., 160., 100.);
        }
        request.within = None;
        let scene = handle_element_insert(&mut state, request).unwrap();
        assert_geometry(
            &state,
            &scene.selection.unwrap().ids[0],
            size.width - 4.,
            -12.,
            160.,
            100.,
        );
    }

    #[test]
    fn square_insert_keeps_the_pressed_corner_and_takes_the_longer_side() {
        let mut state = empty_doc();
        // 往左上拖：按下点是右下角，边长取两条边里长的 80
        let id = draw_shape(
            &mut state,
            ShapeKind::Rectangle,
            100.0,
            100.0,
            30.0,
            -80.0,
            true,
        );
        assert_geometry(&state, &id, 100.0, 20.0, 80.0, 80.0);
        // 往右下拖：按下点是左上角
        let id = draw_shape(
            &mut state,
            ShapeKind::Ellipse,
            200.0,
            200.0,
            50.0,
            20.0,
            true,
        );
        assert_geometry(&state, &id, 200.0, 200.0, 50.0, 50.0);
        // 往左下拖：按下点是右上角
        let id = draw_shape(
            &mut state,
            ShapeKind::Rectangle,
            400.0,
            100.0,
            -10.0,
            40.0,
            true,
        );
        assert_geometry(&state, &id, 360.0, 100.0, 40.0, 40.0);
    }

    #[test]
    fn a_barely_dragged_shape_is_still_at_least_one_point() {
        // 刚拖过阈值的一两像素、甚至零尺寸：也落一个 1×1 的图形，不留零尺寸的东西
        assert_eq!(
            drawn_rect(10.0, 10.0, 0.4, -0.2, false),
            Bounds::from_rect(10.0, 9.8, 1.0, 1.0)
        );
        assert_eq!(
            drawn_rect(10.0, 10.0, 0.0, 0.0, true),
            Bounds::from_rect(10.0, 10.0, 1.0, 1.0)
        );
        // 不等比：宽高各是各的，负的照样归一
        assert_eq!(
            drawn_rect(300.0, 300.0, -40.0, -10.0, false),
            Bounds::from_rect(260.0, 290.0, 40.0, 10.0)
        );
        // 非数不会把图形带出页面
        assert_eq!(
            drawn_rect(f64::NAN, 5.0, f64::INFINITY, 3.0, false),
            Bounds::from_rect(0.0, 5.0, 1.0, 3.0)
        );
    }

    /// 开一个拉连接线的手势（起点是自由点），返回新连接线的 id。
    fn begin_connect(
        state: &mut EngineState,
        start: (f64, f64),
        connector: Option<ConnectorKind>,
        plain: bool,
        avoid: Option<bool>,
    ) -> String {
        let scene = handle_gesture_begin(
            state,
            GestureBeginRequest {
                kind: GestureKind::Connect {
                    start: Endpoint::Free {
                        point: Point::new(start.0, start.1),
                    },
                    connector,
                    plain: Some(plain),
                    avoid,
                    freehand: None,
                },
                x: start.0,
                y: start.1,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始拉线");
        scene.selection.expect("新连接线被选中").ids[0].clone()
    }

    fn connector_of(state: &EngineState, id: &str) -> ConnectorElement {
        match page(state)
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("连接线")
        {
            Element::Connector(connector) => connector.clone(),
            _ => panic!("应是连接线"),
        }
    }

    fn start_port_wire(state: &mut EngineState, index: u32, origin: Point, avoid: bool) {
        let element_id = put_rect(state, 300., 200., 100., 100.);
        begin(
            state,
            GestureKind::Connect {
                start: Endpoint::Port {
                    element_id,
                    port: PortRef::Index { index },
                },
                connector: Some(ConnectorKind::Orthogonal),
                plain: None,
                avoid: Some(avoid),
                freehand: None,
            },
            origin.x,
            origin.y,
        );
    }

    #[test]
    fn port_wire_tracks_all_four_axes_in_preview_commit_and_redo() {
        for (index, (dx, dy, marker)) in [
            (0., -1., "M0 0 L2.4 6 L-2.4 6 Z"),
            (1., 0., "M120 0 L114 2.4 L114 -2.4 Z"),
            (0., 1., "M0 120 L-2.4 114 L2.4 114 Z"),
            (-1., 0., "M0 0 L6 -2.4 L6 2.4 Z"),
        ]
        .into_iter()
        .enumerate()
        {
            let dir = Point::new(dx, dy);
            let start = Point::new(350., 250.).add(dir.scale(50.));
            let end = start.add(dir.scale(120.));
            for (zoom, offset, avoid) in [(0.5, -10., true), (1., -0.4, true), (2., 4., false)] {
                let mut state = empty_doc();
                start_port_wire(&mut state, index as u32, start, avoid);
                let pointer = end.add(Point::new(dy, -dx).scale(offset));
                let input = || GesturePoint {
                    zoom,
                    ..at(pointer.x, pointer.y)
                };
                let preview = handle_gesture_update(&mut state, input()).unwrap();
                let commit = handle_gesture_end(&mut state, input()).unwrap();
                assert_eq!(
                    handle_undo(&mut state, SceneRequest { zoom })
                        .unwrap()
                        .items
                        .len(),
                    1
                );
                let redo = handle_redo(&mut state, SceneRequest { zoom }).unwrap();
                for scene in [preview, commit, redo] {
                    let wire = scene.items.last().unwrap();
                    assert_eq!(wire.ends, [start, end]);
                    assert_eq!(wire.path.as_ref().unwrap().matches('L').count(), 1);
                    assert_eq!(wire.marker_path.as_ref().unwrap().trim(), marker);
                }
            }
        }
    }

    #[test]
    fn port_wire_keeps_exact_tips_elbows_and_target_ports() {
        for avoid in [false, true] {
            let mut state = empty_doc();
            start_port_wire(&mut state, 2, Point::new(350., 300.), avoid);
            let id = selection_ids(&state)[0].clone();
            for (alt, snap) in [(true, true), (false, false)] {
                let scene = handle_gesture_update(
                    &mut state,
                    GesturePoint {
                        alt: Some(alt),
                        snap: Some(snap),
                        ..at(349.6, 420.)
                    },
                )
                .unwrap();
                let item = scene.items.last().unwrap();
                assert_eq!(item.ends[1], Point::new(349.6, 420.));
                assert_eq!(
                    item.marker_path.as_ref().unwrap().trim(),
                    "M0 120 L-2.4 114 L2.4 114 Z"
                );
            }
            let elbow = handle_gesture_end(
                &mut state,
                GesturePoint {
                    zoom: 2.,
                    ..at(340., 420.)
                },
            )
            .unwrap();
            let wire = elbow.items.last().unwrap();
            assert_eq!(wire.path.as_deref(), Some("M10 0 L10 120 L0 120"));
            let drag = || GestureKind::Endpoint {
                connector: id.clone(),
                start_side: false,
            };
            begin(&mut state, drag(), 340., 420.);
            let aligned = handle_gesture_end(&mut state, at(353., 420.)).unwrap();
            assert_eq!(
                aligned.items.last().unwrap().ends[1],
                Point::new(350., 420.)
            );
            let target = put_rect(&mut state, 303., 450., 100., 50.);
            begin(&mut state, drag(), 350., 420.);
            handle_gesture_end(&mut state, at(353., 450.)).unwrap();
            assert_eq!(
                connector_of(&state, &id).end,
                Endpoint::Port {
                    element_id: target,
                    port: PortRef::Index { index: 0 }
                }
            );
        }
    }

    #[test]
    fn connect_with_a_kind_draws_that_kind_and_keeps_the_avoidance_flag() {
        let mut state = empty_doc();
        // 不给线型：直角、默认终点箭头、自动避障开着
        let default = begin_connect(&mut state, (10.0, 10.0), None, false, None);
        let connector = connector_of(&state, &default);
        assert_eq!(connector.connector, ConnectorKind::Orthogonal);
        assert_eq!(connector.style.end_arrow, Arrowhead::Triangle);
        assert!(connector.avoid);
        handle_gesture_update(&mut state, at(200.0, 10.0)).expect("手势帧");
        handle_gesture_end(&mut state, at(200.0, 10.0)).expect("松手");

        // 指定线型：直线；同时关掉这条线的自动避障
        let straight = begin_connect(
            &mut state,
            (10.0, 50.0),
            Some(ConnectorKind::Straight),
            false,
            Some(false),
        );
        let connector = connector_of(&state, &straight);
        assert_eq!(connector.connector, ConnectorKind::Straight);
        assert!(!connector.avoid);
        assert_eq!(
            connector.style.end_arrow,
            Arrowhead::Triangle,
            "连接线照样带箭头"
        );
        handle_gesture_update(&mut state, at(200.0, 50.0)).expect("手势帧");
        handle_gesture_end(&mut state, at(200.0, 50.0)).expect("松手");

        let curved = begin_connect(
            &mut state,
            (10.0, 90.0),
            Some(ConnectorKind::Curved),
            false,
            None,
        );
        assert_eq!(
            connector_of(&state, &curved).connector,
            ConnectorKind::Curved
        );

        // 松手：三条线都留在页面上，选中的是最后一条
        let scene = handle_gesture_end(&mut state, at(200.0, 120.0)).expect("松手");
        assert_eq!(page(&state).elements.len(), 3);
        assert_eq!(scene.selection.expect("选中").ids, vec![curved]);
        // 旧调用方式（不带这些字段）照样读得回来
        let kind: GestureKind = serde_json::from_str(
            r#"{"kind":"connect","start":{"kind":"free","point":{"x":1.0,"y":2.0}}}"#,
        )
        .expect("旧格式");
        let GestureKind::Connect {
            connector,
            plain,
            avoid,
            ..
        } = kind
        else {
            panic!("应是连接线手势");
        };
        assert!(connector.is_none() && plain.is_none() && avoid.is_none());
        let GestureKind::Marquee { nested, .. } =
            serde_json::from_str(r#"{"kind":"marquee"}"#).expect("旧格式的框选")
        else {
            panic!("应是框选");
        };
        assert!(nested.is_none());
    }

    #[test]
    fn bezier_handles_are_control_points_and_survive_a_collinear_drag() {
        let mut state = empty_doc();
        let id = begin_connect(
            &mut state,
            (100., 160.),
            Some(ConnectorKind::Bezier),
            true,
            None,
        );
        let scene = handle_gesture_end(&mut state, at(400., 160.)).unwrap();
        assert_eq!(
            scene.waypoints,
            vec![Point::new(200., 70.), Point::new(300., 70.)]
        );
        let line = connector_of(&state, &id);
        assert_eq!(line.style.end_arrow, Arrowhead::None);
        assert_eq!(
            render::route_of(page(&state), &line),
            routing::Route::Cubic(vec![[
                Point::new(100., 160.),
                scene.waypoints[0],
                scene.waypoints[1],
                Point::new(400., 160.)
            ]])
        );
        for (index, x) in [(0, 200.), (1, 300.)] {
            handle_gesture_begin(
                &mut state,
                GestureBeginRequest {
                    kind: GestureKind::Bend {
                        connector: id.clone(),
                        index: Some(index),
                    },
                    x,
                    y: 70.,
                    zoom: 1.,
                    copy: None,
                    recognize: None,
                    spring: None,
                },
            )
            .unwrap();
            handle_gesture_end(&mut state, at(x, 160.)).unwrap();
        }
        assert_eq!(waypoints_of(&state, &id), vec![(200., 160.), (300., 160.)]);
    }

    #[test]
    fn plain_line_has_no_arrowheads_and_does_not_attach_to_shapes() {
        let mut state = empty_doc();
        let rect = draw_shape(
            &mut state,
            ShapeKind::Rectangle,
            300.0,
            0.0,
            100.0,
            60.0,
            false,
        );
        // 线条工具：从空白处拖到矩形里再松手——终点就是松手的位置，不钉到矩形上
        let line = begin_connect(
            &mut state,
            (10.0, 30.0),
            Some(ConnectorKind::Straight),
            true,
            None,
        );
        handle_gesture_update(&mut state, at(350.0, 30.0)).expect("手势帧");
        let connector = connector_of(&state, &line);
        assert_eq!(
            connector.end,
            Endpoint::Free {
                point: Point::new(350.0, 30.0)
            }
        );
        assert_eq!(
            (connector.style.begin_arrow, connector.style.end_arrow),
            (Arrowhead::None, Arrowhead::None),
            "线条两头都没有箭头"
        );
        let scene = handle_gesture_end(&mut state, at(350.0, 30.0)).expect("松手");
        let item = scene
            .items
            .iter()
            .find(|item| item.id == line)
            .expect("线条渲染项");
        assert_eq!(
            (item.begin_arrow, item.end_arrow),
            (Some(Arrowhead::None), Some(Arrowhead::None))
        );

        // 对照：连接线工具拖到矩形里，终点钉到矩形上
        let connector = begin_connect(
            &mut state,
            (10.0, 80.0),
            Some(ConnectorKind::Straight),
            false,
            None,
        );
        handle_gesture_update(&mut state, at(350.0, 40.0)).expect("手势帧");
        assert!(matches!(
            connector_of(&state, &connector).end,
            Endpoint::Port { element_id, .. } if element_id == rect
        ));
    }

    #[test]
    fn nested_pick_selects_only_the_member_that_was_clicked() {
        let mut state = empty_doc();
        let a = put_rect(&mut state, 0.0, 0.0, 40.0, 40.0);
        let b = put_rect(&mut state, 100.0, 0.0, 40.0, 40.0);
        state.editor.as_mut().expect("编辑器").selection = vec![a.clone(), b.clone()];
        crate::commands::arrange::handle_arrange(
            &mut state,
            crate::engine::dto::ArrangeRequest {
                transform_target: None,
                action: crate::engine::dto::ArrangeAction::Group,
                zoom: 1.0,
            },
        )
        .expect("组合");
        let pick =
            |state: &mut EngineState, x: f64, y: f64, additive: bool, nested: Option<bool>| {
                let scene = handle_selection_pick(
                    state,
                    PickRequest {
                        x,
                        y,
                        zoom: 1.0,
                        additive,
                        nested,
                        cycle_after: None,
                    },
                )
                .expect("拾取");
                scene
                    .selection
                    .map(|selection| selection.ids)
                    .unwrap_or_default()
            };

        let clear =
            |state: &mut EngineState| state.editor.as_mut().expect("编辑器").selection.clear();

        // 默认（选区在组外）：点组成员等于选整组。组合之后选区还停在整组上，先清掉
        clear(&mut state);
        let ids = pick(&mut state, 20.0, 20.0, false, None);
        assert_eq!(sorted_ids(&ids), sorted_ids(&[a.clone(), b.clone()]));
        // 嵌套选择：只选点到的那个成员
        clear(&mut state);
        let ids = pick(&mut state, 20.0, 20.0, false, Some(true));
        assert_eq!(ids.len(), 1, "{ids:?}");
        assert_eq!(geometry_of(&state, &ids[0]).0, 0.0, "选中的是点到的那个");
        // 加选键 + 嵌套选择：两个成员都在选区里，仍然只是这两个
        let ids = pick(&mut state, 120.0, 20.0, true, Some(true));
        assert_eq!(sorted_ids(&ids), sorted_ids(&[a, b]));
        // 关掉嵌套选择再点：又是整组
        clear(&mut state);
        let ids = pick(&mut state, 20.0, 20.0, false, Some(false));
        assert_eq!(ids.len(), 2);
    }

    fn sorted_ids(ids: &[String]) -> Vec<String> {
        let mut ids = ids.to_vec();
        ids.sort();
        ids
    }

    #[test]
    fn nested_marquee_keeps_members_without_expanding_groups() {
        let mut state = empty_doc();
        let a = put_rect(&mut state, 0.0, 0.0, 40.0, 40.0);
        let b = put_rect(&mut state, 100.0, 0.0, 40.0, 40.0);
        let c = put_rect(&mut state, 0.0, 200.0, 40.0, 40.0);
        state.editor.as_mut().expect("编辑器").selection = vec![a.clone(), b.clone()];
        crate::commands::arrange::handle_arrange(
            &mut state,
            crate::engine::dto::ArrangeRequest {
                transform_target: None,
                action: crate::engine::dto::ArrangeAction::Group,
                zoom: 1.0,
            },
        )
        .expect("组合");

        // 直接框选请求：框只碰到 a。默认扩成整组（b 也选中）；嵌套选择只选框到的 a
        let marquee = |state: &mut EngineState, nested: Option<bool>| {
            let scene = handle_selection_marquee(
                state,
                MarqueeRequest {
                    x: -10.0,
                    y: -10.0,
                    width: 55.0,
                    height: 55.0,
                    contains: false,
                    zoom: 1.0,
                    nested,
                },
            )
            .expect("框选");
            scene
                .selection
                .map(|selection| selection.ids)
                .unwrap_or_default()
        };
        assert_eq!(marquee(&mut state, None).len(), 2, "默认：整组");
        assert_eq!(
            marquee(&mut state, Some(true)),
            vec![a.clone()],
            "嵌套：只选框到的"
        );

        // 框选手势带嵌套：拖动过程中选择集同样只有框到的成员；不带的照旧是整组
        let gesture_marquee = |state: &mut EngineState, nested: Option<bool>| {
            handle_gesture_begin(
                state,
                GestureBeginRequest {
                    kind: GestureKind::Marquee {
                        nested,
                        contains: None,
                    },
                    x: -10.0,
                    y: -10.0,
                    zoom: 1.0,
                    copy: None,
                    recognize: None,
                    spring: None,
                },
            )
            .expect("开始框选");
            let scene = handle_gesture_update(state, at(45.0, 45.0)).expect("手势帧");
            let ids = scene
                .selection
                .map(|selection| selection.ids)
                .unwrap_or_default();
            handle_gesture_end(state, at(45.0, 45.0)).expect("松手");
            ids
        };
        assert_eq!(gesture_marquee(&mut state, Some(true)), vec![a.clone()]);
        assert_eq!(gesture_marquee(&mut state, None).len(), 2);
        // c 没成组，框到它就是它自己（两种模式都一样）
        let scene = handle_selection_marquee(
            &mut state,
            MarqueeRequest {
                x: -10.0,
                y: 190.0,
                width: 55.0,
                height: 55.0,
                contains: false,
                zoom: 1.0,
                nested: Some(true),
            },
        )
        .expect("框选");
        assert_eq!(scene.selection.expect("选中").ids, vec![c]);
    }

    // ---- 自由曲线连接线 ----

    fn connector_element_of(state: &EngineState, id: &str) -> ConnectorElement {
        match page(state)
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("连接线")
        {
            Element::Connector(connector) => connector.clone(),
            _ => panic!("应是连接线"),
        }
    }

    fn samples_of(state: &EngineState, id: &str) -> Vec<(f64, f64)> {
        connector_element_of(state, id)
            .samples
            .iter()
            .map(|p| (p.x, p.y))
            .collect()
    }

    /// 采样点与期望的一一对应（允许 1e-6 的舍入：线上的投影点带浮点误差）。
    fn assert_samples(state: &EngineState, id: &str, expected: &[(f64, f64)]) {
        let actual = samples_of(state, id);
        let close = actual.len() == expected.len()
            && actual
                .iter()
                .zip(expected)
                .all(|(a, e)| (a.0 - e.0).abs() < 1e-6 && (a.1 - e.1).abs() < 1e-6);
        assert!(close, "{actual:?} ≠ {expected:?}");
    }

    fn xy(point: &Point) -> (f64, f64) {
        (point.x, point.y)
    }

    fn connect_freehand(x: f64, y: f64) -> GestureKind {
        GestureKind::Connect {
            start: Endpoint::Free {
                point: Point::new(x, y),
            },
            connector: None,
            plain: None,
            avoid: None,
            freehand: Some(true),
        }
    }

    /// 画一笔自由曲线：`path` 的第一点是起点，中间的点各是一帧，最后一点松手；返回连接线 id。
    fn freehand_stroke(state: &mut EngineState, path: &[(f64, f64)]) -> String {
        let (x, y) = path[0];
        begin(state, connect_freehand(x, y), x, y);
        for (x, y) in &path[1..path.len() - 1] {
            handle_gesture_update(state, at(*x, *y)).expect("手势帧");
        }
        let (x, y) = path[path.len() - 1];
        handle_gesture_end(state, at(x, y)).expect("收尾");
        page(state).elements.last().expect("新线").base().id.clone()
    }

    fn undo_step(state: &mut EngineState) {
        handle_undo(state, SceneRequest { zoom: 1.0 }).expect("撤销");
    }

    fn redo_step(state: &mut EngineState) {
        handle_redo(state, SceneRequest { zoom: 1.0 }).expect("重做");
    }

    #[test]
    fn a_freehand_stroke_records_samples_and_finishes_as_a_smooth_curve() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 这里看的是原始采样点（平滑另有用例）
        state.settings.freehand_smoothing = false;
        begin(&mut state, connect_freehand(100.0, 100.0), 100.0, 100.0);
        let id = page(&state)
            .elements
            .last()
            .expect("新线")
            .base()
            .id
            .clone();
        let line = connector_element_of(&state, &id);
        assert_eq!(line.connector, ConnectorKind::Freehand);
        assert!(line.samples.is_empty(), "一上手还没有采样点");
        for (x, y) in [
            (110.0, 100.0),
            (114.0, 100.0),
            (114.0, 108.0),
            (114.0, 110.0),
        ] {
            handle_gesture_update(&mut state, at(x, y)).expect("手势帧");
        }
        let scene = handle_gesture_end(&mut state, at(124.0, 120.0)).expect("收尾");
        // 指针离开上一个采样点满一个间距（4pt）才记一个；离终点不到一个间距的尾采样点去掉
        let drawn = vec![(110.0, 100.0), (114.0, 100.0), (114.0, 108.0)];
        assert_eq!(samples_of(&state, &id), drawn);
        assert_eq!(
            scene.selection.as_ref().expect("选中").ids,
            vec![id.clone()]
        );
        // 选中的自由曲线：场景里的手柄就是采样点
        let handles: Vec<(f64, f64)> = scene.waypoints.iter().map(xy).collect();
        assert_eq!(handles, drawn);
        // 渲染项是贝塞尔链，曲线经过每个采样点、到得了两头
        let item = scene
            .items
            .iter()
            .find(|item| item.id == id)
            .expect("渲染项");
        assert_eq!(item.connector_kind, Some(ConnectorKind::Freehand));
        assert!(item.path.as_deref().is_some_and(|path| path.contains(" C")));
        let line = connector_element_of(&state, &id);
        let routing::Route::Cubic(segments) = render::route_of(page(&state), &line) else {
            panic!("自由曲线是贝塞尔链")
        };
        assert_eq!(segments.len(), 4, "n 个采样点 n + 1 段");
        for (segment, sample) in segments.iter().zip(&line.samples) {
            assert_eq!(segment[3], *sample);
        }
        assert_eq!(xy(&segments[0][0]), (100.0, 100.0));
        assert_eq!(xy(&segments[3][3]), (124.0, 120.0));
        // 一笔是一步撤销
        undo_step(&mut state);
        assert!(page(&state).elements.is_empty(), "撤销收掉这一笔");
        redo_step(&mut state);
        assert_eq!(samples_of(&state, &id), drawn);
    }

    #[test]
    fn a_freehand_stroke_is_dropped_only_when_it_drew_nothing() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 原地按一下就松手：两头几乎重合、又没有采样点，当作误操作
        begin(&mut state, connect_freehand(100.0, 100.0), 100.0, 100.0);
        handle_gesture_end(&mut state, at(101.0, 101.0)).expect("收尾");
        assert!(page(&state).elements.is_empty());
        assert!(
            !state.editor.as_ref().expect("编辑器").dirty,
            "没画出线来不算改动"
        );
        // 画了一圈回到起点旁：两头几乎重合，但画出了采样点，是一条线
        let id = freehand_stroke(
            &mut state,
            &[
                (100.0, 100.0),
                (130.0, 100.0),
                (130.0, 130.0),
                (102.0, 102.0),
            ],
        );
        assert_eq!(page(&state).elements.len(), 1);
        assert_eq!(
            samples_of(&state, &id),
            vec![(130.0, 100.0), (130.0, 130.0)]
        );
    }

    /// 开着「手绘识别」画一笔自由曲线（`recognize` 随起手请求带上）。
    fn freehand_stroke_recognizing(state: &mut EngineState, path: &[(f64, f64)]) -> String {
        let (x, y) = path[0];
        handle_gesture_begin(
            state,
            GestureBeginRequest {
                kind: connect_freehand(x, y),
                x,
                y,
                zoom: 1.0,
                copy: None,
                recognize: Some(true),
                spring: None,
            },
        )
        .expect("起手");
        for (x, y) in &path[1..path.len() - 1] {
            handle_gesture_update(state, at(*x, *y)).expect("手势帧");
        }
        let (x, y) = path[path.len() - 1];
        handle_gesture_end(state, at(x, y)).expect("收尾");
        page(state).elements.last().expect("新线").base().id.clone()
    }

    #[test]
    fn a_recognized_line_connects_the_shapes_it_was_drawn_between() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let a = put_rect(&mut state, 100.0, 100.0, 80.0, 60.0);
        let b = put_rect(&mut state, 400.0, 100.0, 80.0, 60.0);
        // 从 A 画一条直线到 B：识别成直线后两头钉在两个矩形上（从 A 画到 B，期望线是连着的）
        let line = freehand_stroke_recognizing(
            &mut state,
            &[
                (150.0, 130.0),
                (250.0, 131.0),
                (350.0, 130.0),
                (430.0, 130.0),
            ],
        );
        let connector = connector_element_of(&state, &line);
        assert_eq!(connector.connector, ConnectorKind::Straight);
        let Endpoint::Port { element_id, .. } = &connector.start else {
            panic!("起点钉在图形上")
        };
        assert_eq!(element_id, &a);
        let Endpoint::Port { element_id, .. } = &connector.end else {
            panic!("终点钉在图形上")
        };
        assert_eq!(element_id, &b);
        // 画在空白处的直线两头仍是自由端点
        let free = freehand_stroke_recognizing(
            &mut state,
            &[
                (300.0, 400.0),
                (340.0, 401.0),
                (380.0, 400.0),
                (420.0, 400.0),
            ],
        );
        let connector = connector_element_of(&state, &free);
        assert_eq!(connector.connector, ConnectorKind::Straight);
        assert!(matches!(connector.start, Endpoint::Free { .. }));
        assert!(matches!(connector.end, Endpoint::Free { .. }));
    }

    #[test]
    fn samples_of_a_freehand_curve_drag_like_waypoints() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        state.settings.freehand_smoothing = false;
        let id = freehand_stroke(
            &mut state,
            &[
                (100.0, 100.0),
                (120.0, 100.0),
                (140.0, 100.0),
                (140.0, 120.0),
                (160.0, 120.0),
            ],
        );
        let drawn = vec![(120.0, 100.0), (140.0, 100.0), (140.0, 120.0)];
        assert_eq!(samples_of(&state, &id), drawn);
        // 拖已有的采样点：按在它旁边 1pt 处起拖不跳，按「指针 − 抓取偏移」走
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: Some(1),
            },
            141.0,
            101.0,
        );
        assert_eq!(samples_of(&state, &id), drawn, "按下那一刻不动");
        handle_gesture_end(&mut state, at(151.0, 111.0)).expect("收尾");
        assert_eq!(
            samples_of(&state, &id),
            vec![(120.0, 100.0), (150.0, 110.0), (140.0, 120.0)]
        );
        undo_step(&mut state);
        assert_eq!(samples_of(&state, &id), drawn);
        // 按在线身上没拖开：按下时先落一个采样点，松手时它还在原路线上——收掉，不算改动
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: None,
            },
            110.0,
            100.0,
        );
        // 新采样点落在按下处（线上的投影点，带浮点误差），按弧长位置排在最前面
        assert_samples(
            &state,
            &id,
            &[
                (110.0, 100.0),
                (120.0, 100.0),
                (140.0, 100.0),
                (140.0, 120.0),
            ],
        );
        handle_gesture_end(&mut state, at(110.0, 100.0)).expect("收尾");
        assert_eq!(samples_of(&state, &id), drawn);
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth,
            "没拖开不入撤销栈"
        );
        // 新采样点拖开又拖回线上：同样收掉
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: None,
            },
            110.0,
            100.0,
        );
        handle_gesture_update(&mut state, at(110.0, 60.0)).expect("手势帧");
        handle_gesture_end(&mut state, at(110.0, 100.0)).expect("收尾");
        assert_eq!(samples_of(&state, &id), drawn);
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth
        );
        // 拖开：线跟着手走，采样点留着（不吸附、不因为离曲线近就收掉）
        begin(
            &mut state,
            GestureKind::Bend {
                connector: id.clone(),
                index: None,
            },
            110.0,
            100.0,
        );
        handle_gesture_end(&mut state, at(110.0, 60.0)).expect("收尾");
        assert_samples(
            &state,
            &id,
            &[
                (110.0, 60.0),
                (120.0, 100.0),
                (140.0, 100.0),
                (140.0, 120.0),
            ],
        );
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth + 1
        );
    }

    #[test]
    fn moving_a_freehand_curve_takes_its_samples_and_ends_along() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = freehand_stroke(
            &mut state,
            &[
                (100.0, 100.0),
                (120.0, 100.0),
                (120.0, 120.0),
                (140.0, 120.0),
            ],
        );
        begin(&mut state, GestureKind::Move { target: None }, 110.0, 100.0);
        handle_gesture_end(
            &mut state,
            with_modifiers(150.0, 130.0, false, None, Some(false)),
        )
        .expect("收尾");
        let free = |endpoint: &Endpoint| match endpoint {
            Endpoint::Free { point } => xy(point),
            other => panic!("应是自由端：{other:?}"),
        };
        let line = connector_element_of(&state, &id);
        assert_eq!(free(&line.start), (140.0, 130.0));
        assert_eq!(free(&line.end), (180.0, 150.0));
        assert_eq!(
            samples_of(&state, &id),
            vec![(160.0, 130.0), (160.0, 150.0)]
        );
        undo_step(&mut state);
        let line = connector_element_of(&state, &id);
        assert_eq!(free(&line.start), (100.0, 100.0));
        assert_eq!(
            samples_of(&state, &id),
            vec![(120.0, 100.0), (120.0, 120.0)]
        );
    }

    #[test]
    fn dragging_a_freehand_curve_detaches_and_moves_its_samples() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let a = put_rect(&mut state, 100.0, 100.0, 100.0, 100.0);
        let b = put_rect(&mut state, 400.0, 100.0, 100.0, 100.0);
        let pinned = |element: &str, index: u32| Endpoint::Port {
            element_id: element.to_string(),
            port: PortRef::Index { index },
        };
        let connector = ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Freehand,
            start: pinned(&a, 1),
            end: pinned(&b, 3),
            waypoints: Vec::new(),
            style: Default::default(),
            text: None,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: vec![
                Point::new(250.0, 150.0),
                Point::new(300.0, 220.0),
                Point::new(350.0, 150.0),
            ],
            avoid: true,
        };
        let id = connector.base.id.clone();
        page_mut(&mut state)
            .elements
            .push(Element::Connector(connector));
        select_only(&mut state, &id);
        // 只选自由曲线时两端与采样点一起走。
        begin(&mut state, GestureKind::Move { target: None }, 300.0, 220.0);
        handle_gesture_end(
            &mut state,
            with_modifiers(310.0, 225.0, false, None, Some(false)),
        )
        .expect("收尾");
        let line = connector_element_of(&state, &id);
        assert!(matches!(line.start, Endpoint::Free { .. }));
        assert!(matches!(line.end, Endpoint::Free { .. }));
        assert_eq!(
            samples_of(&state, &id),
            vec![(260.0, 155.0), (310.0, 225.0), (360.0, 155.0)]
        );
        let (start, end, _, _) = render::connector_ends(&page(&state).elements, &line);
        assert_eq!(xy(&start), (210.0, 155.0));
        assert_eq!(xy(&end), (410.0, 155.0));
    }

    #[test]
    fn resizing_a_selection_takes_freehand_samples_along() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let shape = put_rect(&mut state, 100.0, 100.0, 100.0, 50.0);
        let line = freehand_stroke(
            &mut state,
            &[
                (100.0, 200.0),
                (130.0, 240.0),
                (160.0, 200.0),
                (200.0, 260.0),
            ],
        );
        assert_eq!(
            samples_of(&state, &line),
            vec![(130.0, 240.0), (160.0, 200.0)]
        );
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![shape.clone(), line.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中");
        // 选区框是 (100,100)..(200,260)：东南角拖到 (300,420)，整组放大一倍
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::Se,
                target: None,
            },
            200.0,
            260.0,
        );
        handle_gesture_end(&mut state, at(300.0, 420.0)).expect("收尾");
        assert_geometry(&state, &shape, 100.0, 100.0, 200.0, 100.0);
        let (start, end, waypoints) = free_points_of(&state, &line);
        assert_eq!(xy(&start), (100.0, 300.0));
        assert_eq!(xy(&end), (300.0, 420.0));
        assert!(waypoints.is_empty(), "自由曲线没有拐点");
        assert_eq!(
            samples_of(&state, &line),
            vec![(160.0, 380.0), (220.0, 300.0)]
        );
    }

    #[test]
    fn a_freehand_stroke_ending_on_a_shape_snaps_to_its_glue_point() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let rect = put_rect(&mut state, 100.0, 100.0, 200.0, 100.0);
        begin(&mut state, connect_freehand(200.0, 400.0), 200.0, 400.0);
        let id = page(&state)
            .elements
            .last()
            .expect("新线")
            .base()
            .id
            .clone();
        for (x, y) in [(200.0, 300.0), (201.0, 210.0)] {
            handle_gesture_update(&mut state, at(x, y)).expect("手势帧");
        }
        let scene = handle_gesture_update(&mut state, at(200.0, 202.0)).expect("手势帧");
        assert_eq!(scene.glue_points.len(), 4, "拖到矩形跟前：显示它的胶点");
        handle_gesture_end(&mut state, at(200.0, 202.0)).expect("收尾");
        let line = connector_element_of(&state, &id);
        assert_eq!(
            line.end,
            Endpoint::Port {
                element_id: rect.clone(),
                port: PortRef::Index { index: 2 },
            },
            "吸到下边中点"
        );
        // 紧挨终点的尾采样点去掉（指针停在胶点下方 2pt，留着会折出一个小钩）
        assert_eq!(
            samples_of(&state, &id),
            vec![(200.0, 300.0), (201.0, 210.0)]
        );
        let (start, end, _, _) = render::connector_ends(&page(&state).elements, &line);
        assert_eq!(xy(&start), (200.0, 400.0));
        assert_eq!(xy(&end), (200.0, 200.0));
    }

    #[test]
    fn dragging_an_end_of_a_freehand_curve_does_not_add_samples() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = freehand_stroke(
            &mut state,
            &[
                (100.0, 100.0),
                (120.0, 100.0),
                (120.0, 120.0),
                (140.0, 120.0),
            ],
        );
        begin(
            &mut state,
            GestureKind::Endpoint {
                connector: id.clone(),
                start_side: false,
            },
            140.0,
            120.0,
        );
        handle_gesture_end(&mut state, at(180.0, 160.0)).expect("收尾");
        let line = connector_element_of(&state, &id);
        let Endpoint::Free { point: end } = &line.end else {
            panic!("拖到空白处：仍是自由端：{:?}", line.end)
        };
        assert_eq!(xy(end), (180.0, 160.0));
        assert_eq!(
            samples_of(&state, &id),
            vec![(120.0, 100.0), (120.0, 120.0)],
            "拖端点不记采样点"
        );
    }
}
