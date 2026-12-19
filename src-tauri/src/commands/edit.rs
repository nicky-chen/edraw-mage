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
    DeleteRequest, ElementIdRequest, GestureBeginRequest, GestureKind, GesturePoint,
    InsertShapeRequest, MarqueeRequest, PickRequest, SceneDto, SceneRequest, SelectionSetRequest,
    TextInsertRequest,
};
use crate::engine::geom::handles::selection_geometry;
use crate::engine::geom::hit::{
    hit_polyline, hit_rect, hit_shape, pick_tolerance, selection_contains, selection_touches,
};
use crate::engine::geom::resize::{resize_element, resize_group};
use crate::engine::geom::{
    cascade_offset, element_bounds, rad_to_deg, union_bounds, Bounds, Point,
};
use crate::engine::model::{
    ConnectorElement, ConnectorKind, Element, ElementBase, Endpoint, FillKind, LineStyle, Page,
    PortRef, ShapeElement, ShapeKind, TextElement, TextProps,
};
use crate::engine::ops;
use crate::engine::ports;
use crate::engine::render;
use crate::engine::routing;
use crate::engine::shapes::{Geometry, DEFAULT_CORNER_RADIUS};
use crate::engine::snap;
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
/// 级联偏移：落点与已有元素挨着时在周围找空位的网格步长（pt）、最多往外找的圈数、与已有元素留的间距。
const CASCADE_STEP: f64 = 20.0;
const CASCADE_RINGS: usize = 60;
const CASCADE_GAP: f64 = 8.0;

/// 插入图形。落点与页面上已有元素挨着就自动挪到附近的空位（级联偏移）：从符号库连续点同一个符号，
/// 新图形在落点周围一格一格排开，不会摞在一起。请求里带了可视区（`within`）就只在可视区里找空位。
pub fn handle_element_insert(
    state: &mut EngineState,
    req: InsertShapeRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        let obstacles: Vec<Bounds> = page
            .elements
            .iter()
            .map(|element| element_bounds(&render::presented_base(page, element)))
            .collect();
        let offset = cascade_offset(
            Bounds::from_rect(req.x, req.y, req.width, req.height),
            &obstacles,
            CASCADE_STEP,
            CASCADE_GAP,
            CASCADE_RINGS,
            req.within,
        );
        // 符号包里的符号：先确认装载着，再按符号自己的声明建图形
        let shape = match &req.stencil {
            Some(key) => {
                let stencil = crate::engine::stencil::lookup(key)
                    .ok_or_else(|| AppError::NotFound(format!("符号 {key} 没有装载")))?;
                ShapeElement::from_stencil(
                    req.x + offset.x,
                    req.y + offset.y,
                    req.width,
                    req.height,
                    key,
                    stencil.filled,
                )
            }
            None => ShapeElement::new(
                req.x + offset.x,
                req.y + offset.y,
                req.width,
                req.height,
                req.shape,
            ),
        };
        let element = Element::Shape(shape);
        let id = element.base().id.clone();
        let change = ops::insert_elements(active_page(editor)?, &[element]);
        commit_change(editor, change, None)?;
        editor.selection = vec![id];
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 插入文本框：默认尺寸、空内容，插入后即处于选中态（双击开始输入）。
pub fn handle_text_insert(state: &mut EngineState, req: TextInsertRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let element = Element::Text(TextElement {
            base: ElementBase::new(req.x, req.y, req.width, req.height),
            text: TextProps {
                content: String::new(),
                style: Default::default(),
            },
        });
        let id = element.base().id.clone();
        let change = ops::insert_elements(active_page(editor)?, &[element]);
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
        for id in &req.ids {
            if !page.elements.iter().any(|element| element.base().id == *id) {
                return Err(AppError::NotFound(format!("元素 {id} 不存在")));
            }
        }
        editor.selection = expand_groups(page, &req.ids);
    }
    scene_snapshot(state, req.zoom)
}

pub fn handle_selection_pick(state: &mut EngineState, req: PickRequest) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let point = Point::new(req.x, req.y);
        let hit_id = page
            .elements
            .iter()
            .rev()
            .find(|element| hit_element(&page, element, point, req.zoom))
            .map(|element| element.base().id.clone());
        match hit_id {
            Some(id) => {
                // 组里的成员等于整组：点一个成员就是选整组
                let members = expand_groups(&page, std::slice::from_ref(&id));
                if req.additive {
                    if editor.selection.contains(&id) {
                        editor
                            .selection
                            .retain(|selected| !members.contains(selected));
                    } else {
                        for member in members {
                            if !editor.selection.contains(&member) {
                                editor.selection.push(member);
                            }
                        }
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
    scene_snapshot(state, req.zoom)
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
        );
    }
    scene_snapshot(state, req.zoom)
}

/// 框选结果：碰到 / 包住选区的未锁定元素，再扩展成整组（按页面顺序）。
fn marquee_selection(page: &Page, rect: Bounds, contains: bool) -> Vec<String> {
    let test = if contains {
        selection_contains
    } else {
        selection_touches
    };
    let hit: Vec<String> = page
        .elements
        .iter()
        .filter(|element| {
            !element.base().locked && test(&render::presented_base(page, element), rect)
        })
        .map(|element| element.base().id.clone())
        .collect();
    expand_groups(page, &hit)
}

pub fn handle_element_delete(state: &mut EngineState, req: DeleteRequest) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        // 锁定的元素删不掉（防误删），先解锁
        let ids: Vec<String> = page
            .elements
            .iter()
            .filter(|element| {
                editor.selection.contains(&element.base().id) && !element.base().locked
            })
            .map(|element| element.base().id.clone())
            .collect();
        if !ids.is_empty() {
            // 钉在它们上面的连接线跟着删（图形没了，连接线留着就是一条悬空的线）
            let ids = with_attached_connectors(&page, &ids);
            let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
            commit_change(editor, ops::delete_elements(&page, &refs)?, None)?;
        }
        editor.selection.clear();
    }
    commit_autosave(state)?;
    scene_snapshot(state, req.zoom)
}

pub fn handle_gesture_begin(
    state: &mut EngineState,
    req: GestureBeginRequest,
) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        let point = Point::new(req.x, req.y);
        let gesture = match req.kind {
            GestureKind::Move => {
                let page = active_page(editor)?.clone();
                let originals = movable_selected(&page, editor);
                let bounds = union_bounds(&presented(&page, &originals));
                match bounds {
                    Some(bounds) if !originals.is_empty() => {
                        begin_history_gesture(editor)?;
                        Some(Gesture::Move {
                            anchor: point,
                            originals,
                            bounds,
                        })
                    }
                    _ => None,
                }
            }
            GestureKind::Resize { handle } => {
                let page = active_page(editor)?.clone();
                // 连接线不按手柄缩放（拖端点改长短），只取形状与文本
                let originals: Vec<ElementBase> = movable_selected(&page, editor)
                    .into_iter()
                    .filter_map(|element| match element {
                        Element::Shape(shape) => Some(shape.base),
                        Element::Text(text) => Some(text.base),
                        Element::Connector(_) => None,
                    })
                    .collect();
                if originals.is_empty() {
                    None
                } else {
                    // 手柄画在选区外侧：记下指针相对「手柄对应的选区角 / 边中点」的偏移，
                    // 缩放时扣掉——按住手柄不动就不会把角贴到指针而改动尺寸
                    let grab_offset = selection_geometry(&selected_bases(&page, editor), req.zoom)
                        .map(|geometry| point.sub(geometry.anchor_of(handle)))
                        .unwrap_or(Point::ZERO);
                    begin_history_gesture(editor)?;
                    Some(Gesture::Resize {
                        handle,
                        originals,
                        grab_offset,
                    })
                }
            }
            GestureKind::Rotate => {
                let page = active_page(editor)?.clone();
                let originals = movable_selected(&page, editor);
                let center =
                    union_bounds(&presented(&page, &originals)).map(|bounds| bounds.center());
                match center {
                    Some(center) if !originals.is_empty() => {
                        begin_history_gesture(editor)?;
                        Some(Gesture::Rotate {
                            center,
                            originals,
                            start_angle: angle_of(point, center),
                        })
                    }
                    _ => None,
                }
            }
            GestureKind::Marquee => {
                // 框选不入历史，但取消时同样回到开始前的选择集
                editor.gesture_before = Some((editor.selection.clone(), editor.dirty));
                Some(Gesture::Marquee {
                    start: point,
                    current: point,
                })
            }
            GestureKind::Connect { start } => {
                let page = active_page(editor)?;
                if let Endpoint::Port { element_id, .. } = &start {
                    if ports::find_element(page, element_id).is_none() {
                        return Err(AppError::NotFound(format!("元素 {element_id} 不存在")));
                    }
                }
                let connector = ConnectorElement {
                    base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
                    connector: ConnectorKind::Orthogonal,
                    start: start.clone(),
                    end: Endpoint::Free { point },
                    waypoints: Vec::new(),
                    style: LineStyle::default(),
                    text: None,
                };
                let id = connector.base.id.clone();
                // 先让历史栈快照整页，再把临时连接线放进页面：撤销一次就回到拉线之前
                begin_history_gesture(editor)?;
                active_page_mut(editor)?
                    .elements
                    .push(Element::Connector(connector));
                editor.selection = vec![id.clone()];
                Some(Gesture::Connect { id })
            }
            GestureKind::Endpoint {
                connector,
                start_side,
            } => {
                let element = connector_element(active_page(editor)?, &connector)?;
                if element.base.locked {
                    return Err(AppError::InvalidInput("连接线已锁定".to_string()));
                }
                begin_history_gesture(editor)?;
                editor.selection = vec![connector.clone()];
                Some(Gesture::Endpoint {
                    id: connector,
                    start_side,
                })
            }
            GestureKind::Bend { connector, index } => {
                let element = connector_element(active_page(editor)?, &connector)?.clone();
                let page = active_page(editor)?.clone();
                if element.base.locked {
                    return Err(AppError::InvalidInput("连接线已锁定".to_string()));
                }
                let index = match index {
                    Some(index) => {
                        let index = index as usize;
                        if index >= element.waypoints.len() {
                            return Err(AppError::NotFound(format!("拐点 {index} 不存在")));
                        }
                        index
                    }
                    None => waypoint_insert_position(&page, &element, point),
                };
                begin_history_gesture(editor)?;
                let element = connector_of_mut(editor, &connector).expect("上面已确认存在");
                if index >= element.waypoints.len() {
                    element.waypoints.insert(index, point);
                }
                editor.selection = vec![connector.clone()];
                Some(Gesture::Bend {
                    id: connector,
                    index,
                })
            }
        };
        editor.gesture = gesture;
    }
    scene_snapshot(state, req.zoom)
}

pub fn handle_gesture_update(state: &mut EngineState, req: GesturePoint) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        apply_gesture_point(editor, Point::new(req.x, req.y), req.zoom, req.shift);
    }
    scene_snapshot(state, req.zoom)
}

pub fn handle_gesture_end(state: &mut EngineState, req: GesturePoint) -> AppResult<SceneDto> {
    let modified = {
        let editor = editor_of_mut(state)?;
        apply_gesture_point(editor, Point::new(req.x, req.y), req.zoom, req.shift);
        let gesture = editor.gesture.take();
        editor.guides.clear();
        editor.snap_glue.clear();
        match gesture {
            // 框选：选择即结果，不入历史；没起手势更是无事发生
            Some(Gesture::Marquee { .. }) | None => false,
            Some(Gesture::Connect { ref id, .. }) => {
                drop_degenerate_connector(editor, id);
                finish_gesture(editor)
            }
            Some(_) => finish_gesture(editor),
        }
    };
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, req.zoom)
}

/// 手势收尾：整页 diff 落成一步撤销；返回文档是否真的变了。
pub(crate) fn finish_gesture(editor: &mut Editor) -> bool {
    let Some(page) = editor.doc.pages.get(editor.doc.active_page) else {
        return false;
    };
    let recorded = editor.history.end_gesture(page);
    // 原地按下不动、或拖回起点：文档没变，不脏也不必落库
    editor.dirty = recorded;
    editor.gesture_before = None;
    recorded
}

/// 删除这一组元素时要一起带走的连接线：任一端钉在它们上面的、没锁定的连接线。
/// 返回的列表包含原来那组 id，后面跟着这些连接线（按页面顺序）。
pub(crate) fn with_attached_connectors(page: &Page, ids: &[String]) -> Vec<String> {
    let attached = |element: &Element| {
        match element {
        Element::Connector(connector) => {
            !connector.base.locked
                && !ids.contains(&connector.base.id)
                && [&connector.start, &connector.end].iter().any(|endpoint| {
                    matches!(endpoint, Endpoint::Port { element_id, .. } if ids.contains(element_id))
                })
        }
        _ => false,
    }
    };
    let mut all: Vec<String> = ids.to_vec();
    all.extend(
        page.elements
            .iter()
            .filter(|element| attached(element))
            .map(|element| element.base().id.clone()),
    );
    all
}

/// 取消进行中的手势（拖动中按 Esc）：文档回到手势开始时的样子，选择集与脏标记一并还原，
/// 这一步不入撤销栈。没有手势在进行时什么都不做。
pub fn handle_gesture_cancel(state: &mut EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        if editor.gesture.take().is_some() {
            editor.history.restore_gesture(&mut editor.doc);
            if let Some((selection, dirty)) = editor.gesture_before.take() {
                editor.selection = selection;
                editor.dirty = dirty;
            }
        }
        editor.guides.clear();
        editor.snap_glue.clear();
    }
    scene_snapshot(state, req.zoom)
}

/// 放弃悬着的手势。前端没送来 `gesture_end`（松开早到、窗口失焦、中途出错）时，手势会带着
/// 开拖时的旧快照留在引擎里，之后任何一次收尾都会拿旧快照把其间的修改盖掉。所以会改文档的
/// 非手势命令、撤销 / 重做、页面操作、以及新手势开始之前都先走到这里：手势到此刻为止的
/// 结果保留并落成一步历史，迟到的收尾请求就无事可做。
pub(crate) fn abandon_gesture(editor: &mut Editor) {
    let Some(gesture) = editor.gesture.take() else {
        return;
    };
    editor.guides.clear();
    editor.snap_glue.clear();
    if let Gesture::Connect { id, .. } = gesture {
        drop_degenerate_connector(editor, &id);
    }
    finish_gesture(editor);
}

pub fn handle_undo(state: &mut EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    let modified = {
        let editor = editor_of_mut(state)?;
        abandon_gesture(editor);
        let applied = editor.history.undo(&mut editor.doc)?;
        after_history_step(editor, applied);
        applied.is_some()
    };
    // 没有可撤销的那一步：文档没变，不必落库
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, req.zoom)
}

pub fn handle_redo(state: &mut EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    let modified = {
        let editor = editor_of_mut(state)?;
        abandon_gesture(editor);
        let applied = editor.history.redo(&mut editor.doc)?;
        after_history_step(editor, applied);
        applied.is_some()
    };
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, req.zoom)
}

/// 撤销 / 重做之后：回到发生修改的那一页（页内元素的修改，或页面本身的增删），选择集换成
/// 这次改动之后还在页上的那些元素——用户看得出这一步撤销了什么。无可撤销时只收敛现场。
fn after_history_step(editor: &mut Editor, applied: Option<ChangeSet>) {
    after_structural_change(editor);
    let Some(change) = applied else {
        return;
    };
    let structural = change
        .pages
        .iter()
        .any(|page| page.before.is_none() || page.after.is_none());
    let target = change.page_id.clone().or_else(|| {
        structural
            .then(|| change.pages.first().map(|page| page.id.clone()))
            .flatten()
    });
    if let Some(index) =
        target.and_then(|id| editor.doc.pages.iter().position(|page| page.id == id))
    {
        editor.doc.active_page = index;
    }
    let Some(page) = editor.doc.pages.get(editor.doc.active_page) else {
        return;
    };
    if change.page_id.is_some() {
        let existing: Vec<String> = change
            .elements
            .iter()
            .filter(|element| element.after.is_some())
            .filter(|element| page.elements.iter().any(|e| e.base().id == element.id))
            .map(|element| element.id.clone())
            .collect();
        editor.selection = crate::commands::expand_groups(page, &existing);
    } else {
        editor.selection.clear();
    }
}

/// 撤销 / 重做 / 页面操作之后：活动页下标收回有效范围，选择集收敛到当前页仍存在的元素。
pub(crate) fn after_structural_change(editor: &mut Editor) {
    editor.doc.active_page = editor
        .doc
        .active_page
        .min(editor.doc.pages.len().saturating_sub(1));
    let existing: Vec<String> = active_page(editor)
        .map(|page| {
            page.elements
                .iter()
                .map(|element| element.base().id.clone())
                .collect()
        })
        .unwrap_or_default();
    editor.selection.retain(|id| existing.contains(id));
    editor.guides.clear();
    editor.snap_glue.clear();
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

/// 选中的、未锁定的元素（手势与排列操作的参与者），按页面顺序。
pub(crate) fn movable_selected(page: &Page, editor: &Editor) -> Vec<Element> {
    page.elements
        .iter()
        .filter(|element| editor.selection.contains(&element.base().id) && !element.base().locked)
        .cloned()
        .collect()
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

/// 在按下处新增拐点时应插进拐点数组的位置：按它沿路线的先后，落在已有拐点之间。
fn waypoint_insert_position(page: &Page, connector: &ConnectorElement, point: Point) -> usize {
    let route = render::route_of(page, connector);
    let flat = routing::flatten(&route, CONNECTOR_HIT_SAMPLES);
    let nearest = |to: Point| {
        flat.iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| {
                a.dist(to)
                    .partial_cmp(&b.dist(to))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .map_or(0, |(index, _)| index)
    };
    let at = nearest(point);
    connector
        .waypoints
        .iter()
        .filter(|waypoint| nearest(**waypoint) < at)
        .count()
}

/// 拖连接线端点时的落点：指针下的形状 / 文本优先钉到最近的胶点（容差内），否则钉到该
/// 元素的自动端口（最近周界点）；什么都没压到就是自由点。同时返回目标元素的胶点。
pub(crate) fn connection_target(
    page: &Page,
    dragging: &str,
    point: Point,
    zoom: f64,
) -> (Endpoint, Vec<Point>) {
    let target = page.elements.iter().rev().find(|element| {
        element.base().id != dragging
            && matches!(element, Element::Shape(_) | Element::Text(_))
            && hit_element(page, element, point, zoom)
    });
    let Some(element) = target else {
        return (Endpoint::Free { point }, Vec::new());
    };
    let base = element.base();
    let shape = match element {
        Element::Shape(shape) => Geometry::of(shape),
        _ => Geometry::Builtin(ShapeKind::Rectangle),
    };
    let glue = ports::glue_points(base, shape);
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

/// 新拉的连接线两端几乎重合（原地按抬起、或从胶点拉出去又吸回同一个胶点）：
/// 当作误操作，直接从页面上拿掉。
fn drop_degenerate_connector(editor: &mut Editor, id: &str) {
    let Some(page) = editor.doc.pages.get_mut(editor.doc.active_page) else {
        return;
    };
    let degenerate = page
        .elements
        .iter()
        .position(|element| element.base().id == id)
        .is_some_and(|index| match &page.elements[index] {
            Element::Connector(connector) => {
                let (start, end, _, _) = render::connector_ends(&page.elements, connector);
                start.dist(end) < MIN_CONNECTOR_LENGTH
            }
            _ => false,
        });
    if degenerate {
        page.elements.retain(|element| element.base().id != id);
        editor.selection.clear();
    }
}

/// 按指针位置重算手势的当前帧（update / end 共用）。
fn apply_gesture_point(editor: &mut Editor, point: Point, zoom: f64, shift: bool) {
    let Some(gesture) = editor.gesture.clone() else {
        return;
    };
    match gesture {
        Gesture::Move {
            anchor,
            originals,
            bounds,
        } => {
            let delta = point.sub(anchor);
            let tolerance = SNAP_TOLERANCE_SCREEN / zoom.max(f64::MIN_POSITIVE);
            let stationary = stationary_bounds(editor, &originals);
            let snap_result = snap::snap_move(bounds.translate(delta), &stationary, tolerance);
            let final_delta = delta.add(snap_result.delta);
            for original in &originals {
                store_element(
                    editor,
                    ops::translate_element(original, final_delta.x, final_delta.y),
                );
            }
            editor.guides = snap_result.guides;
            editor.dirty = true;
        }
        Gesture::Resize {
            handle,
            originals,
            grab_offset,
        } => {
            let corner = point.sub(grab_offset);
            let resized = match &originals[..] {
                [single] => {
                    let mut updated = resize_element(single, handle, corner, shift);
                    updated.id = single.id.clone();
                    vec![updated]
                }
                many => resize_group(many, handle, corner, shift).unwrap_or_default(),
            };
            for (original, updated) in originals.iter().zip(resized) {
                if let Some(base) = base_of_mut(editor, &original.id) {
                    base.x = updated.x;
                    base.y = updated.y;
                    base.width = updated.width;
                    base.height = updated.height;
                }
            }
            editor.guides.clear();
            editor.dirty = true;
        }
        Gesture::Rotate {
            center,
            originals,
            start_angle,
        } => {
            let mut angle = angle_of(point, center) - start_angle;
            if shift {
                angle = (angle / ROTATE_STEP).round() * ROTATE_STEP;
            }
            for original in &originals {
                store_element(editor, ops::rotate_element(original, center, angle));
            }
            editor.guides.clear();
            editor.dirty = true;
        }
        Gesture::Marquee { start, .. } => {
            let rect = Bounds::from_points([start, point]).expect("两个点总能构成包围盒");
            if let Some(page) = editor.doc.pages.get(editor.doc.active_page) {
                let selection = marquee_selection(page, rect, false);
                editor.selection = selection;
            }
            if let Some(Gesture::Marquee { current, .. }) = &mut editor.gesture {
                *current = point;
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
            let (endpoint, glue) = match editor.doc.pages.get(editor.doc.active_page) {
                Some(page) => connection_target(page, id, point, zoom),
                None => return,
            };
            if let Some(connector) = connector_of_mut(editor, id) {
                if start_side {
                    connector.start = endpoint;
                } else {
                    connector.end = endpoint;
                }
            }
            editor.snap_glue = glue;
            editor.dirty = true;
        }
        Gesture::Bend { id, index } => {
            if let Some(waypoint) = connector_of_mut(editor, &id)
                .and_then(|connector| connector.waypoints.get_mut(index))
            {
                *waypoint = point;
            }
            editor.dirty = true;
        }
    }
}

/// 未选中、未锁定元素的呈现包围盒（吸附的静止参照）。
fn stationary_bounds(editor: &Editor, moving: &[Element]) -> Vec<Bounds> {
    let Some(page) = editor.doc.pages.get(editor.doc.active_page) else {
        return Vec::new();
    };
    page.elements
        .iter()
        .filter(|element| {
            !element.base().locked && !moving.iter().any(|m| m.base().id == element.base().id)
        })
        .map(|element| element_bounds(&render::presented_base(page, element)))
        .collect()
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
        })
}

/// 指针相对中心的角度（度；屏幕坐标顺时针为正）。
fn angle_of(point: Point, center: Point) -> f64 {
    let vector = point.sub(center);
    rad_to_deg(vector.y.atan2(vector.x))
}

/// 元素命中（拾取用）：按元素类型分流；连接线摊平成折线后按容差判定。
pub(crate) fn hit_element(page: &Page, element: &Element, point: Point, zoom: f64) -> bool {
    let base = element.base();
    match element {
        Element::Shape(shape) => {
            let filled = shape.style.fill.color.is_some()
                && matches!(shape.style.fill.kind, FillKind::Solid);
            hit_shape(
                base,
                Geometry::of(shape),
                DEFAULT_CORNER_RADIUS,
                point,
                filled,
                pick_tolerance(shape.style.stroke.width, zoom),
            )
        }
        Element::Text(_) => hit_rect(base, point, pick_tolerance(1.0, zoom)),
        Element::Connector(connector) => {
            let route = render::route_of(page, connector);
            let points = routing::flatten(&route, CONNECTOR_HIT_SAMPLES);
            // 连接线比图形难点中：容差多给两个点
            hit_polyline(
                point,
                &points,
                pick_tolerance(connector.style.width, zoom) + 2.0,
            )
        }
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

/// 某个元素的胶点（文档坐标）：形状四边中点 / 文本框四边中点；连接线没有胶点。
/// 元素不在当前页时报 `not_found`。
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
    Ok(match element {
        Element::Shape(shape) => ports::glue_points(element.base(), Geometry::of(shape)),
        Element::Text(_) => ports::glue_points(element.base(), ShapeKind::Rectangle),
        Element::Connector(_) => Vec::new(),
    })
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
        }
    }

    fn select_only(state: &mut EngineState, id: &str) {
        handle_selection_set(
            state,
            SelectionSetRequest {
                ids: vec![id.to_string()],
                zoom: 1.0,
            },
        )
        .expect("选中");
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
                kind: GestureKind::Move,
                x: 120.0,
                y: 110.0,
                zoom: 1.0,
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
                },
                x: 150.0,
                y: 100.0,
                zoom: 1.0,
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
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        assert_eq!(page.elements.len(), 3);

        // 删第一个矩形：钉在它上面的连接线跟着删，另一个矩形留着
        select_only(&mut state, &page.elements[0].base().id.clone());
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
            },
        )
        .expect("拾取");
        assert_eq!(scene.selection.expect("选中框").ids, [top_id]);

        // 点空白处：清空选择
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 500.0,
                y: 500.0,
                zoom: 1.0,
                additive: false,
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
                kind: GestureKind::Move,
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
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
                ids: vec![moving_id],
                zoom: 1.0,
            },
        )
        .expect("选中");

        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move,
                x: 200.0,
                y: 25.0,
                zoom: 1.0,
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
            scene.guides.contains(&crate::engine::snap::GuideLine {
                axis: crate::engine::snap::Axis::X,
                at: 100.0
            }),
            "{:?}",
            scene.guides
        );
    }

    #[test]
    fn resize_gesture_grows_from_the_fixed_corner() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        // 东南角手柄画在角 (200,150) 外侧 8pt 处：按在手柄中心，向右下拖 50
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Resize { handle: Handle::Se },
                x: 208.0,
                y: 158.0,
                zoom: 1.0,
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
        };
        let scene = handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Resize { handle: Handle::Se },
                x: press.x,
                y: press.y,
                zoom: 1.0,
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
                kind: GestureKind::Rotate,
                x: 200.0,
                y: 125.0,
                zoom: 1.0,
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
                kind: GestureKind::Rotate,
                x: 200.0,
                y: 125.0,
                zoom: 1.0,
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
    fn marquee_gesture_selects_live_and_leaves_no_history() {
        let mut state = EngineState::in_memory();
        doc_with_rect(&mut state);
        let undoable_before = 1; // 插入那一步

        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Marquee,
                x: 50.0,
                y: 50.0,
                zoom: 1.0,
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
                kind: GestureKind::Move,
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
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
                kind: GestureKind::Move,
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
            },
        )
        .expect("开始");
        crate::commands::arrange::handle_arrange(
            &mut state,
            ArrangeRequest {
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
                kind: GestureKind::Move,
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
            },
        )
        .expect("开始");
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move,
                x: 150.0,
                y: 125.0,
                zoom: 1.0,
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
            },
        )
        .expect("忽略");
        assert!((only_element(&state).base().x - 100.0).abs() < 1e-9);
    }
}
