//! 排列类命令：全选、排列（微调 / 层级 / 翻转 / 锁定 / 组合 / 对齐分布）、剪贴板、页面操作、
//! 连接线插入。全部返回场景快照；改到文档的命令随后自动保存草稿。
//!
//! 操作对象一律是「当前选择集里未锁定的元素」；选中集在命令层已经扩展成整组，
//! 所以对组内任何一个成员的操作都作用到整组（`plan_arrange` 自己还会再扩一次，兜底程序设的选择集）。
//! 对齐、分布、层级调整把组合当一个单元：外接框取全体成员的，整组一起动。

use tauri::State;

use crate::commands::edit::{
    abandon_gesture, after_structural_change, connection_target, movable_selected,
    pinned_on_both_ends, with_attached_connectors,
};
use crate::commands::{
    active_page, commit_autosave, commit_change, editor_of_mut, expand_groups, scene_snapshot,
};
use crate::engine::dto::{
    ArrangeAction, ArrangeRequest, ClipboardAction, ClipboardRequest, ConnectedInsertRequest,
    ConnectorInsertRequest, PageAction, PageRequest, SceneDto, SceneRequest,
};
use crate::engine::geom::{element_center, rotate_vector, union_bounds, Point};
use crate::engine::model::{
    new_id, ConnectorElement, ConnectorKind, Element, ElementBase, Endpoint, LineStyle, Page,
    PageSize, PortRef, ShapeElement,
};
use crate::engine::ops;
use crate::engine::ports;
use crate::engine::shapes::Geometry;
use crate::engine::stencil;
use crate::error::{AppError, AppResult};
use crate::store::{Editor, EngineState, SharedState};

/// 粘贴 / 再制时副本相对原件的错位（pt）：连续粘贴每次再错开一格。
const PASTE_OFFSET: f64 = 20.0;
/// 「+」快速添加时新图形与来源之间留的间距（pt）。
const QUICK_ADD_GAP: f64 = 40.0;
/// 新图形离来源至少这么多个屏幕像素：「+」画在离图形边缘 18 屏幕像素处，缩得很小时
/// 40pt 撑不到一个按钮，新图形要再让开，才不会正好压在「+」上。
const QUICK_ADD_CLEAR_SCREEN: f64 = 40.0;

/// 全选当前页的未锁定元素（成组的按整组选）。
pub fn handle_selection_all(state: &mut EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        let ids: Vec<String> = page
            .elements
            .iter()
            .filter(|element| !element.base().locked)
            .map(|element| element.base().id.clone())
            .collect();
        let selection = expand_groups(page, &ids);
        editor.selection = selection;
    }
    scene_snapshot(state, req.zoom)
}

pub fn handle_arrange(state: &mut EngineState, req: ArrangeRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let locking = matches!(req.action, ArrangeAction::Lock);
        let (change, merge_key) = plan_arrange(editor, &page, req.action)?;
        commit_change(editor, change, merge_key)?;
        // 锁定之后选择集收起：锁定的东西不再参与拖动 / 排列，点一下它才重新选中（用来解锁）
        if locking {
            editor.selection.clear();
        }
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 算出排列操作的变更；第二个返回值是撤销合并键（连续微调并成一步）。
fn plan_arrange(
    editor: &Editor,
    page: &Page,
    action: ArrangeAction,
) -> AppResult<(ops::ChangeSet, Option<String>)> {
    // 选择集先扩成整组：拾取时已经扩过，这里是兜底——程序设的、只含某个成员的选择集
    // 也要让排列作用到整组
    let selected = expanded_selection(page, editor);
    let all_ids: Vec<&str> = selected.iter().map(String::as_str).collect();
    let movable: Vec<Element> = page
        .elements
        .iter()
        .filter(|element| {
            let base = element.base();
            all_ids.contains(&base.id.as_str()) && !base.locked
        })
        .cloned()
        .collect();
    let movable_ids: Vec<&str> = movable
        .iter()
        .map(|element| element.base().id.as_str())
        .collect();
    let change = match action {
        ArrangeAction::Nudge { dx, dy } => {
            // 没有可动元素时静默忽略：方向键在空选区上不该弹错误。两头都钉在元素上的
            // 连接线不算可动（走向由两端的元素决定）：只选了它时微调什么都不发生
            let nudged: Vec<Element> = movable
                .iter()
                .filter(|element| match element {
                    Element::Connector(connector) => !pinned_on_both_ends(connector),
                    _ => true,
                })
                .map(|element| ops::translate_element(element, dx, dy))
                .collect();
            ops::update_elements(page, &nudged)?
        }
        ArrangeAction::Reorder { order } => ops::reorder_elements(page, &all_ids, order)?,
        ArrangeAction::Flip { horizontal } => {
            let flipped: Vec<Element> = movable
                .iter()
                .map(|element| {
                    let mut element = element.clone();
                    match &mut element {
                        Element::Shape(shape) => {
                            if horizontal {
                                shape.base.flip_h = !shape.base.flip_h;
                            } else {
                                shape.base.flip_v = !shape.base.flip_v;
                            }
                        }
                        Element::Text(text) => {
                            if horizontal {
                                text.base.flip_h = !text.base.flip_h;
                            } else {
                                text.base.flip_v = !text.base.flip_v;
                            }
                        }
                        Element::Connector(_) => {}
                    }
                    element
                })
                .collect();
            ops::update_elements(page, &flipped)?
        }
        ArrangeAction::Rotate { degrees } => {
            let center = union_bounds(
                &movable
                    .iter()
                    .map(|element| crate::engine::render::presented_base(page, element))
                    .collect::<Vec<_>>(),
            )
            .map(|bounds| bounds.center());
            let rotated: Vec<Element> = match center {
                Some(center) => movable
                    .iter()
                    .map(|element| ops::rotate_element(element, center, degrees))
                    .collect(),
                None => Vec::new(),
            };
            ops::update_elements(page, &rotated)?
        }
        ArrangeAction::Lock | ArrangeAction::Unlock => {
            let locked = matches!(action, ArrangeAction::Lock);
            let updated: Vec<Element> = page
                .elements
                .iter()
                .filter(|element| all_ids.contains(&element.base().id.as_str()))
                .cloned()
                .map(|element| {
                    let mut element = element;
                    match &mut element {
                        Element::Shape(shape) => shape.base.locked = locked,
                        Element::Connector(connector) => connector.base.locked = locked,
                        Element::Text(text) => text.base.locked = locked,
                    }
                    element
                })
                .collect();
            ops::update_elements(page, &updated)?
        }
        // 组合 / 解组对不上当前选择集（不足两个可组的元素、选中的都没成组）就什么都不做：
        // 这是按钮可点但无事发生的情形，不该弹错误
        ArrangeAction::Group => {
            // 锁定的元素不进组
            if movable_ids.len() < 2 {
                ops::ChangeSet::default()
            } else {
                ops::group_elements(page, &movable_ids, &new_id())?
            }
        }
        ArrangeAction::Ungroup => {
            let grouped = all_ids.iter().any(|id| {
                page.elements
                    .iter()
                    .any(|element| element.base().id == *id && element.base().group_id.is_some())
            });
            if grouped {
                ops::ungroup_elements(page, &all_ids)?
            } else {
                ops::ChangeSet::default()
            }
        }
        ArrangeAction::Align { alignment } => {
            // 对齐到整份选择集的包围盒（锁定的元素参与「对齐到哪」，但不移动）；
            // 组合按整组算一个单元，成员一起平移
            let targets: Vec<ElementBase> = page
                .elements
                .iter()
                .filter(|element| all_ids.contains(&element.base().id.as_str()))
                .map(|element| crate::engine::render::presented_base(page, element))
                .collect();
            let bounds = union_bounds(&targets)
                .ok_or_else(|| AppError::InvalidInput("对齐需要至少选中一个元素".to_string()))?;
            ops::align_to_bounds(page, &movable_ids, alignment, bounds)?
        }
        ArrangeAction::Distribute { axis } => {
            // 不足三个单元（组合算一个）就没有「中间」可言：按钮可点但无事发生，不弹错误、不入撤销栈
            if ops::arrange_units(page, &movable_ids)?.len() < 3 {
                ops::ChangeSet::default()
            } else {
                ops::distribute_elements(page, &movable_ids, axis)?
            }
        }
        ArrangeAction::ReplaceShape {
            ref shape,
            ref stencil,
        } => {
            // 换成符号包里的符号：先确认它装载着，免得换出一个画不出来的图形
            if let Some(key) = stencil {
                if stencil::lookup(key).is_none() {
                    return Err(AppError::NotFound(format!("符号 {key} 没有装载")));
                }
            }
            let replaced: Vec<Element> = movable
                .iter()
                .map(|element| {
                    let mut element = element.clone();
                    if let Element::Shape(target) = &mut element {
                        target.shape = *shape;
                        target.stencil = stencil.clone();
                    }
                    element
                })
                .collect();
            ops::update_elements(page, &replaced)?
        }
        ArrangeAction::SetSize { width, height } => {
            let (width, height) = (width.max(1.0), height.max(1.0));
            let resized: Vec<Element> = movable
                .iter()
                .map(|element| {
                    let mut element = element.clone();
                    let base = match &mut element {
                        Element::Shape(shape) => Some(&mut shape.base),
                        Element::Text(text) => Some(&mut text.base),
                        Element::Connector(_) => None,
                    };
                    if let Some(base) = base {
                        // 没旋转的保持左上角不动；旋转过的保持中心不动（左上角会跳）
                        if base.rotation % 360.0 != 0.0 {
                            let center = element_center(base);
                            base.x = center.x - width / 2.0;
                            base.y = center.y - height / 2.0;
                        }
                        base.width = width;
                        base.height = height;
                    }
                    element
                })
                .collect();
            ops::update_elements(page, &resized)?
        }
    };
    // 连续微调并成一步撤销：合并键带上页面与选择集——换页或换选择集之后的微调是另一步，
    // 不能并到不相关的那一步里（并不进去还会把修改丢掉）
    let merge_key = match (&action, &change.page_id) {
        (ArrangeAction::Nudge { .. }, Some(page_id)) => {
            let mut ids: Vec<&str> = movable_ids.clone();
            ids.sort_unstable();
            Some(format!("nudge:{page_id}:{}", ids.join(",")))
        }
        _ => None,
    };
    Ok((change, merge_key))
}

/// 选择集扩成整组之后、当前页上还有的元素 id（页面顺序）。排列一律以它为准。
fn expanded_selection(page: &Page, editor: &Editor) -> Vec<String> {
    expand_groups(page, &editor.selection)
        .into_iter()
        .filter(|id| page.elements.iter().any(|element| element.base().id == *id))
        .collect()
}

pub fn handle_clipboard(state: &mut EngineState, req: ClipboardRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let modified = {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        match req.action {
            ClipboardAction::Copy => {
                // 锁定的元素不复制：锁定的意思是「别动它」，多选里带着它复制时只带走没锁的
                let copied = movable_selected(&page, editor);
                if !copied.is_empty() {
                    editor.clipboard = copied;
                    editor.paste_count = 0;
                }
                false
            }
            ClipboardAction::Cut => {
                let movable = movable_selected(&page, editor);
                let ids: Vec<String> = movable
                    .iter()
                    .map(|element| element.base().id.clone())
                    .collect();
                if ids.is_empty() {
                    false
                } else {
                    // 钉在它们上面的连接线一起剪走（留着就是悬空的线）
                    let ids = with_attached_connectors(&page, &ids);
                    let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
                    let cut: Vec<Element> = page
                        .elements
                        .iter()
                        .filter(|element| refs.contains(&element.base().id.as_str()))
                        .cloned()
                        .collect();
                    editor.clipboard = cut;
                    editor.paste_count = 0;
                    commit_change(editor, ops::delete_elements(&page, &refs)?, None)?;
                    editor.selection.clear();
                    true
                }
            }
            ClipboardAction::Paste => {
                if editor.clipboard.is_empty() {
                    false
                } else {
                    editor.paste_count += 1;
                    let offset = PASTE_OFFSET * editor.paste_count as f64;
                    let copies = ops::clone_elements(&page, &editor.clipboard, offset, offset);
                    let ids: Vec<String> = copies
                        .iter()
                        .map(|element| element.base().id.clone())
                        .collect();
                    commit_change(editor, ops::insert_elements(&page, &copies), None)?;
                    editor.selection = ids;
                    true
                }
            }
            ClipboardAction::Duplicate => {
                let originals: Vec<Element> = movable_selected(&page, editor);
                if originals.is_empty() {
                    false
                } else {
                    let copies = ops::clone_elements(&page, &originals, PASTE_OFFSET, PASTE_OFFSET);
                    let ids: Vec<String> = copies
                        .iter()
                        .map(|element| element.base().id.clone())
                        .collect();
                    // 再制的内容同时进剪贴板：随后的「粘贴」接着往下错开
                    editor.clipboard = originals;
                    editor.paste_count = 1;
                    commit_change(editor, ops::insert_elements(&page, &copies), None)?;
                    editor.selection = ids;
                    true
                }
            }
        }
    };
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, zoom)
}

pub fn handle_page(state: &mut EngineState, req: PageRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let page_defaults = state.settings.page.clone();
    {
        let editor = editor_of_mut(state)?;
        abandon_gesture(editor);
        match req.action {
            PageAction::Resize { width, height } => {
                if !(50.0..=20_000.0).contains(&width) || !(50.0..=20_000.0).contains(&height) {
                    return Err(AppError::InvalidInput(
                        "页面尺寸需在 50–20000 pt 之间".to_string(),
                    ));
                }
                let page_id = active_page(editor)?.id.clone();
                let size = PageSize { width, height };
                commit_change(
                    editor,
                    ops::set_page_size(&editor.doc, &page_id, size)?,
                    None,
                )?;
            }
            PageAction::Background { color } => {
                let after = Page {
                    background: color,
                    ..active_page(editor)?.clone()
                };
                commit_change(editor, ops::update_page(&editor.doc, after)?, None)?;
            }
            PageAction::SetAutoExpand { enabled } => {
                let page_id = active_page(editor)?.id.clone();
                commit_change(
                    editor,
                    ops::set_page_auto_expand(&editor.doc, &page_id, enabled)?,
                    None,
                )?;
            }
            PageAction::FitToDrawing => {
                let after = ops::fit_page_to_content(active_page(editor)?).ok_or_else(|| {
                    AppError::InvalidInput("页面上还没有图形，没有可适应的内容".to_string())
                })?;
                commit_change(editor, ops::update_page(&editor.doc, after)?, None)?;
            }
            PageAction::Add => {
                // 新页面用「选项」里的默认页面尺寸（不跟着当前页走）
                let size = page_defaults.page_size();
                let index = editor.doc.active_page + 1;
                let page = Page::new(next_page_name(&editor.doc), size);
                commit_change(
                    editor,
                    ops::insert_page(&editor.doc, page, Some(index)),
                    None,
                )?;
                editor.doc.active_page = index;
                after_structural_change(editor);
            }
            PageAction::Switch { index } => {
                let index = page_index(editor.doc.pages.len(), index)?;
                editor.doc.active_page = index;
                after_structural_change(editor);
            }
            PageAction::Rename { index, name } => {
                let name = name.trim();
                if name.is_empty() {
                    return Err(AppError::InvalidInput("页面名不能为空".to_string()));
                }
                let index = page_index(editor.doc.pages.len(), index)?;
                let current = &editor.doc.pages[index];
                let (page_id, unchanged) = (current.id.clone(), current.name == name);
                if !unchanged {
                    commit_change(editor, ops::rename_page(&editor.doc, &page_id, name)?, None)?;
                }
            }
            PageAction::Delete { index } => {
                let index = page_index(editor.doc.pages.len(), index)?;
                if editor.doc.pages.len() == 1 {
                    return Err(AppError::InvalidInput(
                        "文档至少保留一页，不能删除最后一页".to_string(),
                    ));
                }
                let page_id = editor.doc.pages[index].id.clone();
                commit_change(editor, ops::delete_page(&editor.doc, &page_id)?, None)?;
                if editor.doc.active_page >= index {
                    editor.doc.active_page = editor.doc.active_page.saturating_sub(1);
                }
                after_structural_change(editor);
            }
        }
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 页面下标校验：越界报 `not_found`。
fn page_index(len: usize, index: u32) -> AppResult<usize> {
    let index = index as usize;
    if index >= len {
        return Err(AppError::NotFound(format!("页面 {index} 不存在")));
    }
    Ok(index)
}

/// 下一个不重名的默认页名（「页面-N」）。
fn next_page_name(doc: &crate::engine::model::Document) -> String {
    let mut n = 1;
    loop {
        let name = format!("页面-{n}");
        if doc.pages.iter().all(|page| page.name != name) {
            return name;
        }
        n += 1;
    }
}

/// 按两端坐标插入连接线：端点落在形状 / 文本上就钉到最近的胶点，否则是自由端。
pub fn handle_connector_insert(
    state: &mut EngineState,
    req: ConnectorInsertRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    // 线型照请求里给的走；终点箭头、线宽、虚线取应用设置的「默认连接线」
    let connector_defaults = state.settings.connector.line_style();
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let (start, _) = connection_target(&page, "", req.start, zoom);
        let (end, _) = connection_target(&page, "", req.end, zoom);
        let element = Element::Connector(ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: req.connector,
            start,
            end,
            waypoints: Vec::new(),
            style: connector_defaults,
            text: None,
        });
        let id = element.base().id.clone();
        commit_change(editor, ops::insert_elements(&page, &[element]), None)?;
        editor.selection = vec![id];
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 悬浮「+」快速添加：在来源图形第 `port` 边（0=上，1=右，2=下，3=左，按图形画出来的样子数）的
/// 外侧放一个同尺寸的新图形，并连上连接线。来源镜像过时按镜像之后的样子算：点右边那个「+」
/// 新图形就出现在右边，连接线落在朝右的那个端口上。
pub fn handle_connected_shape_insert(
    state: &mut EngineState,
    req: ConnectedInsertRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let Some(Element::Shape(source)) = ports::find_element(&page, &req.source) else {
            return Err(AppError::NotFound(format!(
                "元素 {} 不存在或不是图形",
                req.source
            )));
        };
        let geometry = Geometry::of(source);
        // 「+」所在的边是按图形画出来的样子数的：朝外方向就是这个方向随来源旋转
        let side = req.port % ports::DEFAULT_PORT_COUNT;
        let outward = match side {
            0 => Point::new(0.0, -1.0),
            1 => Point::new(1.0, 0.0),
            2 => Point::new(0.0, 1.0),
            _ => Point::new(-1.0, 0.0),
        };
        let normal = rotate_vector(outward, source.base.rotation);
        // 来源上的端口：朝这条边最对得上的那个固定端口（内置形状就是这条边自己的胶点；镜像过的
        // 元素按翻转之后的端口算，声明了连接点的符号包符号取最朝向这一侧的声明点）
        let port = ports::port_facing(&source.base, geometry.clone(), normal).unwrap_or(side);
        let glue = ports::glue_points(&source.base, geometry)
            .get(port as usize)
            .copied()
            .unwrap_or_else(|| element_center(&source.base));
        // 新图形不旋转、与来源同尺寸：中心在胶点外「间距 + 沿法向的半宽」处
        let (half_w, half_h) = (source.base.width / 2.0, source.base.height / 2.0);
        let reach = (half_w / normal.x.abs()).min(half_h / normal.y.abs());
        let gap = QUICK_ADD_GAP.max(QUICK_ADD_CLEAR_SCREEN / zoom.max(f64::MIN_POSITIVE));
        let center = glue.add(normal.scale(gap + reach));

        let mut shape = ShapeElement::new(
            center.x - half_w,
            center.y - half_h,
            source.base.width,
            source.base.height,
            req.shape,
        );
        // 样式跟来源一致，连出来的图颜色统一
        shape.style = source.style.clone();
        let shape_id = shape.base.id.clone();
        let connector = ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Orthogonal,
            start: Endpoint::Port {
                element_id: req.source.clone(),
                port: PortRef::Index { index: port },
            },
            // 新图形不旋转也不镜像：连回来的是它正对着来源的那条边
            end: Endpoint::Port {
                element_id: shape_id.clone(),
                port: PortRef::Index {
                    index: (side + 2) % ports::DEFAULT_PORT_COUNT,
                },
            },
            waypoints: Vec::new(),
            style: LineStyle::default(),
            text: None,
        };
        commit_change(
            editor,
            ops::insert_elements(
                &page,
                &[Element::Shape(shape), Element::Connector(connector)],
            ),
            None,
        )?;
        editor.selection = vec![shape_id];
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

// ---------------------------------------------------------------------------
// Tauri 命令薄封装
// ---------------------------------------------------------------------------

macro_rules! scene_command {
    ($command:ident, $handler:ident, $request:ty) => {
        #[tauri::command]
        pub fn $command(state: State<'_, SharedState>, req: $request) -> AppResult<SceneDto> {
            let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
            $handler(&mut guard, req)
        }
    };
}

scene_command!(selection_all, handle_selection_all, SceneRequest);
scene_command!(arrange, handle_arrange, ArrangeRequest);
scene_command!(clipboard, handle_clipboard, ClipboardRequest);
scene_command!(page, handle_page, PageRequest);
scene_command!(
    connector_insert,
    handle_connector_insert,
    ConnectorInsertRequest
);
scene_command!(
    connected_shape_insert,
    handle_connected_shape_insert,
    ConnectedInsertRequest
);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::{
        handle_element_insert, handle_gesture_begin, handle_selection_pick, handle_undo,
    };
    use crate::engine::dto::{
        GestureBeginRequest, GestureKind, GesturePoint, InsertShapeRequest, NewDocRequest,
        PickRequest,
    };
    use crate::engine::model::ShapeKind;
    use crate::engine::ops::Reorder;

    /// 新建文档并横排插入 `count` 个 40×40 矩形（页面上按下标 0.. 排列，间距 50）。
    fn state_with_rects(count: usize) -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        for index in 0..count {
            handle_element_insert(
                &mut state,
                InsertShapeRequest {
                    shape: ShapeKind::Rectangle,
                    x: 10.0 + index as f64 * 50.0,
                    y: 10.0,
                    width: 40.0,
                    height: 40.0,
                    zoom: 1.0,
                    stencil: None,
                    within: None,
                },
            )
            .expect("插入");
        }
        state
    }

    /// 当前页元素的几何快照（按页面顺序）。
    fn snapshot(state: &EngineState) -> Vec<ElementBase> {
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .map(|element| element.base().clone())
            .collect()
    }

    /// 按容差比较位置（旋转带浮点误差）。
    fn assert_xy(base: &ElementBase, x: f64, y: f64) {
        assert!(
            (base.x - x).abs() < 1e-9 && (base.y - y).abs() < 1e-9,
            "({}, {}) ≠ ({x}, {y})",
            base.x,
            base.y
        );
    }

    fn page_len(state: &EngineState) -> usize {
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .len()
    }

    /// 按页面下标选中元素。
    fn select(state: &mut EngineState, indexes: &[usize]) {
        let editor = state.editor.as_mut().expect("编辑器");
        let ids: Vec<String> = indexes
            .iter()
            .map(|&index| editor.doc.pages[0].elements[index].base().id.clone())
            .collect();
        editor.selection = ids;
    }

    fn arrange(state: &mut EngineState, action: ArrangeAction) -> SceneDto {
        handle_arrange(state, ArrangeRequest { action, zoom: 1.0 }).expect("排列")
    }

    fn clipboard(state: &mut EngineState, action: ClipboardAction) -> SceneDto {
        handle_clipboard(state, ClipboardRequest { action, zoom: 1.0 }).expect("剪贴板")
    }

    fn page(state: &mut EngineState, action: PageAction) -> SceneDto {
        handle_page(state, PageRequest { action, zoom: 1.0 }).expect("页面操作")
    }

    #[test]
    fn select_all_skips_locked_and_expands_groups() {
        let mut state = state_with_rects(3);
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        arrange(&mut state, ArrangeAction::Lock);
        let scene = handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        assert!(scene.selection.is_none(), "全部锁定时选不到东西");

        let mut state = state_with_rects(3);
        // e1 不成组：建组会把成员聚到最高成员的位置上，页面下标随之变化，所以先记下它的 id
        let lone = snapshot(&state)[1].id.clone();
        select(&mut state, &[0, 2]);
        arrange(&mut state, ArrangeAction::Group);
        state.editor.as_mut().expect("编辑器").selection = vec![lone];
        arrange(&mut state, ArrangeAction::Lock);
        let scene = handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        let ids = scene.selection.expect("有选中").ids;
        assert_eq!(ids.len(), 2, "锁定的不选，成组的两个整体选中");
    }

    #[test]
    fn nudge_moves_movable_elements_and_merges_into_one_undo_step() {
        let mut state = state_with_rects(2);
        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Lock);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Nudge { dx: 10.0, dy: 5.0 });
        arrange(&mut state, ArrangeAction::Nudge { dx: 10.0, dy: 5.0 });
        let items = snapshot(&state);
        assert_eq!((items[0].x, items[0].y), (10.0, 10.0), "锁定的不动");
        assert_eq!((items[1].x, items[1].y), (80.0, 20.0));
        // 两次微调并成一步：撤销一次回到原位
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(snapshot(&state)[1].x, 60.0);
        // 空选区上按方向键不报错
        select(&mut state, &[]);
        arrange(&mut state, ArrangeAction::Nudge { dx: 1.0, dy: 0.0 });
    }

    #[test]
    fn reorder_moves_the_selection_and_undo_restores_order() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0]);
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToFront,
            },
        );
        let xs: Vec<f64> = snapshot(&state).iter().map(|item| item.x).collect();
        assert_eq!(xs, [60.0, 110.0, 10.0], "e0 到了最上层");
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let xs: Vec<f64> = snapshot(&state).iter().map(|item| item.x).collect();
        assert_eq!(xs, [10.0, 60.0, 110.0]);
    }

    #[test]
    fn rotate_turns_the_selection_about_its_center() {
        let mut state = state_with_rects(2);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Rotate { degrees: 90.0 });
        let rotated = &snapshot(&state)[1];
        assert!(
            (rotated.rotation - 90.0).abs() < 1e-9,
            "绕自己的中心转：位置不变"
        );
        assert_xy(rotated, 60.0, 10.0);
        // 两个一起转：绕选区包围盒的中心 (85,30) 转半圈，左右互换
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Rotate { degrees: 180.0 });
        let items = snapshot(&state);
        assert_xy(&items[0], 60.0, 10.0);
        assert_xy(&items[1], 10.0, 10.0);
    }

    #[test]
    fn flip_lock_and_unlock_roundtrip() {
        let mut state = state_with_rects(2);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        assert!(snapshot(&state)[1].flip_h);
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        assert!(!snapshot(&state)[1].flip_h, "再翻一次翻回来");
        // 锁定后既不能翻转；锁定会收起选择集，重新点选它才能解锁
        arrange(&mut state, ArrangeAction::Lock);
        assert!(state.editor.as_ref().expect("编辑器").selection.is_empty());
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        assert!(!snapshot(&state)[1].flip_h);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Unlock);
        assert!(!snapshot(&state)[1].locked);
    }

    #[test]
    fn locked_elements_are_not_grouped_or_copied() {
        let mut state = state_with_rects(3);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Lock);
        // 一个锁定的 + 一个没锁定的：不足两个可组的元素，什么都不发生（也不报错）
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        assert!(snapshot(&state).iter().all(|item| item.group_id.is_none()));

        // 两个没锁定的 + 一个锁定的：只有没锁定的进组（按 id 看：建组会把成员聚到一起，下标会变）
        let ids: Vec<String> = (0..3)
            .map(|index| snapshot(&state)[index].id.clone())
            .collect();
        select(&mut state, &[0, 1, 2]);
        arrange(&mut state, ArrangeAction::Group);
        let groups = snapshot(&state);
        let group_of = |index: usize| {
            groups
                .iter()
                .find(|item| item.id == ids[index])
                .expect("元素还在")
                .group_id
                .clone()
        };
        assert!(group_of(0).is_some());
        assert_eq!(group_of(0), group_of(2));
        assert!(group_of(1).is_none(), "锁定的不进组");

        // 复制不带锁定的：剪贴板里只有没锁定的两个
        clipboard(&mut state, ClipboardAction::Copy);
        let editor = state.editor.as_ref().expect("编辑器");
        assert_eq!(editor.clipboard.len(), 2);
        assert!(editor
            .clipboard
            .iter()
            .all(|element| !element.base().locked));
    }

    #[test]
    fn picking_a_group_member_selects_the_whole_group_and_ungroup_dissolves_it() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        let group = snapshot(&state)[0].group_id.clone();
        assert!(group.is_some() && snapshot(&state)[1].group_id == group);

        // 选区在组外时点组成员：整组被选中
        select(&mut state, &[2]);
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 70.0,
                y: 20.0,
                zoom: 1.0,
                additive: false,
            },
        )
        .expect("拾取");
        assert_eq!(scene.selection.expect("选中").ids.len(), 2);

        // 整组选中的状态下再点一次成员：进到组里，只选中点到的那个（二次点击进组）
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 70.0,
                y: 20.0,
                zoom: 1.0,
                additive: false,
            },
        )
        .expect("拾取");
        let ids = scene.selection.expect("选中").ids;
        assert_eq!(ids.len(), 1, "{ids:?}");
        // 选中的就是点到的那个成员（(70,20) 落在第二个矩形上）
        assert_eq!(ids[0], snapshot(&state)[1].id);

        // 只选了一个元素组合、选中的元素没成组就解组：什么都不发生，也不报错
        select(&mut state, &[2]);
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        arrange(&mut state, ArrangeAction::Group);
        arrange(&mut state, ArrangeAction::Ungroup);
        assert!(snapshot(&state)[2].group_id.is_none());
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth
        );

        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Ungroup);
        assert!(snapshot(&state).iter().all(|item| item.group_id.is_none()));
    }

    #[test]
    fn align_and_distribute_touch_only_movable_elements() {
        let mut state = state_with_rects(3);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Nudge { dx: 15.0, dy: 20.0 });
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Top,
            },
        );
        assert_eq!(snapshot(&state)[1].y, 10.0, "顶对齐到共同包围盒的上边");
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
            },
        );
        assert_eq!(snapshot(&state)[1].x, 60.0, "等距分布回到均匀间隙");

        // 锁定 e0 后左对齐：只有未锁定的元素移动
        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Lock);
        select(&mut state, &[0, 1]);
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Left,
            },
        );
        assert_eq!(snapshot(&state)[1].x, 10.0);
    }

    /// 当前页各元素的 x（按页面顺序）。
    fn xs(state: &EngineState) -> Vec<f64> {
        snapshot(state).iter().map(|item| item.x).collect()
    }

    fn ys(state: &EngineState) -> Vec<f64> {
        snapshot(state).iter().map(|item| item.y).collect()
    }

    fn history_depth(state: &EngineState) -> usize {
        state.editor.as_ref().expect("编辑器").history.depth()
    }

    fn select_all(state: &mut EngineState) {
        handle_selection_all(state, SceneRequest { zoom: 1.0 }).expect("全选");
    }

    fn nudge(state: &mut EngineState, dx: f64, dy: f64) {
        arrange(state, ArrangeAction::Nudge { dx, dy });
    }

    #[test]
    fn align_treats_a_group_as_one_unit() {
        // e0、e2 成组（组占 x ∈ [10,150]），e1、e3 各自独立
        let mut state = state_with_rects(4);
        let ids: Vec<String> = (0..4)
            .map(|index| snapshot(&state)[index].id.clone())
            .collect();
        select(&mut state, &[0, 2]);
        arrange(&mut state, ArrangeAction::Group);
        // e3 挪到 200：选择集的右缘是 240（e3 在最上面，下标没变）
        select(&mut state, &[3]);
        nudge(&mut state, 40.0, 0.0);
        select_all(&mut state);
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Right,
            },
        );
        // 组整组右移 90（e0 → 100、e2 → 200），组内 100 的错位原样保留；e1、e3 贴到 200。
        // 建组会把成员聚到最高成员的位置上，页面下标和插入顺序不同：按 id 逐个看
        let mut expected = std::collections::HashMap::from([
            (&ids[0], 100.0),
            (&ids[1], 200.0),
            (&ids[2], 200.0),
            (&ids[3], 200.0),
        ]);
        for base in snapshot(&state) {
            let x = expected.remove(&base.id).expect("页面上的元素");
            assert_xy(&base, x, 10.0);
        }
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let mut expected = std::collections::HashMap::from([
            (&ids[0], 10.0),
            (&ids[1], 60.0),
            (&ids[2], 110.0),
            (&ids[3], 200.0),
        ]);
        for base in snapshot(&state) {
            let x = expected.remove(&base.id).expect("页面上的元素");
            assert_xy(&base, x, 10.0);
        }
    }

    #[test]
    fn aligning_a_lone_group_leaves_its_layout_alone() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        let depth = history_depth(&state);
        for alignment in [
            ops::Alignment::Left,
            ops::Alignment::Center,
            ops::Alignment::Right,
            ops::Alignment::Top,
            ops::Alignment::Middle,
            ops::Alignment::Bottom,
        ] {
            arrange(&mut state, ArrangeAction::Align { alignment });
            assert_eq!(xs(&state), [10.0, 60.0, 110.0], "{alignment:?}");
        }
        assert_eq!(history_depth(&state), depth, "整组原地不动，不入撤销栈");
    }

    #[test]
    fn locked_members_stay_put_while_the_rest_is_arranged() {
        // 组 {e0, e1} 里 e1 是锁定的（存量文档里可能有的状态）；e2 挪低 20
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        if let Some(Element::Shape(shape)) = state.editor.as_mut().expect("编辑器").doc.pages[0]
            .elements
            .get_mut(1)
        {
            shape.base.locked = true;
        }
        select(&mut state, &[2]);
        nudge(&mut state, 0.0, 20.0);
        select_all(&mut state);
        // 底对齐到 70：e0、e2 落到 30，锁定的 e1 原地不动
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Bottom,
            },
        );
        assert_eq!(ys(&state), [30.0, 10.0, 30.0]);
        nudge(&mut state, 10.0, 0.0);
        assert_eq!(xs(&state), [20.0, 60.0, 120.0]);
    }

    #[test]
    fn distribute_spaces_groups_as_single_units() {
        // e0、e1 成组（组占 x ∈ [10,100]），e2、e3 各自独立
        let mut state = state_with_rects(4);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        select(&mut state, &[3]);
        nudge(&mut state, 40.0, 0.0);
        select_all(&mut state);
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
            },
        );
        // 三个单元（组 10..100、e2 110..150、e3 200..240）：两个间隙各 30 → e2 挪到 130，组内布局不变
        assert_eq!(xs(&state), [10.0, 60.0, 130.0, 200.0]);
    }

    #[test]
    fn distribute_with_fewer_than_three_units_does_nothing() {
        // 只有两个元素：没有「中间」可言。按钮可点但无事发生——不弹错误、不入撤销栈
        let mut state = state_with_rects(3);
        select(&mut state, &[0]);
        nudge(&mut state, 5.0, 0.0);
        select(&mut state, &[1, 2]);
        let depth = history_depth(&state);
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
            },
        );
        assert_eq!(xs(&state), [15.0, 60.0, 110.0]);
        assert_eq!(history_depth(&state), depth);

        // 三个元素里两个成组：只有两个单元，同样什么都不发生（组合是一个单元，不会被拆开排）
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        select_all(&mut state);
        let depth = history_depth(&state);
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
            },
        );
        assert_eq!(xs(&state), [15.0, 60.0, 110.0]);
        assert_eq!(history_depth(&state), depth);
    }

    #[test]
    fn arrange_reaches_the_whole_group_even_if_the_selection_holds_one_member() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        // 选择集里只有一个成员（程序设的，没经过拾取时的整组扩展）：排列照样作用到整组
        select(&mut state, &[1]);
        nudge(&mut state, 10.0, 0.0);
        assert_eq!(xs(&state), [20.0, 70.0, 110.0]);
        // 层级：整组一起上移，越过 e2，成员保持相对顺序
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::Forward,
            },
        );
        assert_eq!(xs(&state), [110.0, 20.0, 70.0]);
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(xs(&state), [20.0, 70.0, 110.0]);
    }

    #[test]
    fn bringing_a_group_forward_steps_over_another_whole_group() {
        // e0 独立，e1 + e2 成组，e3 + e4 成组：最上面的组下移一层，要越过下面那个组整体
        let mut state = state_with_rects(5);
        select(&mut state, &[1, 2]);
        arrange(&mut state, ArrangeAction::Group);
        select(&mut state, &[3, 4]);
        arrange(&mut state, ArrangeAction::Group);
        // 只点了上面那个组的一个成员
        select(&mut state, &[4]);
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::Backward,
            },
        );
        assert_eq!(xs(&state), [10.0, 160.0, 210.0, 60.0, 110.0]);
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(xs(&state), [10.0, 60.0, 110.0, 160.0, 210.0]);
    }

    #[test]
    fn copy_paste_offsets_copies_and_rewires_internal_connectors() {
        let mut state = state_with_rects(2);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30.0, 30.0),
                end: Point::new(80.0, 30.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        assert_eq!(page_len(&state), 3);
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        clipboard(&mut state, ClipboardAction::Copy);

        let scene = clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(page_len(&state), 6);
        assert_eq!(scene.selection.expect("选中副本").ids.len(), 3);
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let copies = &page.elements[3..];
        assert_eq!(
            (copies[0].base().x, copies[0].base().y),
            (30.0, 30.0),
            "副本错开 20"
        );
        let Element::Connector(line) = &copies[2] else {
            panic!("第三个副本应是连接线")
        };
        // 副本连接线的两端钉在副本图形上，而不是原件
        assert!(matches!(
            &line.start,
            Endpoint::Port { element_id, .. } if *element_id == copies[0].base().id
        ));
        assert!(matches!(
            &line.end,
            Endpoint::Port { element_id, .. } if *element_id == copies[1].base().id
        ));
        // 再粘一次：再多错开一格
        clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(page_len(&state), 9);
        assert_eq!(snapshot(&state)[6].x, 50.0, "第二次粘贴再多错开 20");

        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(page_len(&state), 3);
    }

    #[test]
    fn pasting_a_connector_alone_does_not_reconnect_it_to_the_original_shapes() {
        let mut state = state_with_rects(2);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30.0, 30.0),
                end: Point::new(80.0, 30.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        // 只复制那条连接线：粘贴出来的副本两头都是自由端，落在原来的位置上（再错开），
        // 不会钉回原来那两个图形、叠在原件上
        select(&mut state, &[2]);
        clipboard(&mut state, ClipboardAction::Copy);
        clipboard(&mut state, ClipboardAction::Paste);
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Connector(copy) = &page.elements[3] else {
            panic!("第四个元素应是粘贴出来的连接线")
        };
        assert!(
            matches!(copy.start, Endpoint::Free { .. }),
            "{:?}",
            copy.start
        );
        assert!(matches!(copy.end, Endpoint::Free { .. }), "{:?}", copy.end);
        let Endpoint::Free { point: start } = copy.start else {
            unreachable!()
        };
        // 原线起点钉在第一个矩形的右边中点 (50, 30)，副本错开 20
        assert_xy(&ElementBase::new(start.x, start.y, 0.0, 0.0), 70.0, 50.0);
    }

    #[test]
    fn cutting_a_shape_takes_its_connectors_along() {
        let mut state = state_with_rects(2);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30.0, 30.0),
                end: Point::new(80.0, 30.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        select(&mut state, &[0]);
        clipboard(&mut state, ClipboardAction::Cut);
        assert_eq!(page_len(&state), 1, "图形和钉在它上面的连接线一起剪走");
        // 粘贴回来：连接线的一头钉在粘贴出来的图形上，另一头（原页面上的另一个图形）降级为自由端
        clipboard(&mut state, ClipboardAction::Paste);
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Connector(line) = &page.elements[2] else {
            panic!("第三个元素应是连接线")
        };
        assert!(matches!(
            line.start,
            Endpoint::Port { ref element_id, .. } if *element_id == page.elements[1].base().id
        ));
        assert!(matches!(line.end, Endpoint::Free { .. }));
    }

    #[test]
    fn duplicate_copies_in_place_offset_and_cut_removes() {
        let mut state = state_with_rects(2);
        select(&mut state, &[1]);
        let scene = clipboard(&mut state, ClipboardAction::Duplicate);
        assert_eq!(page_len(&state), 3);
        assert_eq!(scene.selection.expect("选中副本").ids.len(), 1);
        assert_eq!(snapshot(&state)[2].x, 80.0, "副本在原件右下 20");
        // 再制的内容在剪贴板里：随后的粘贴接着错开
        clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(snapshot(&state)[3].x, 100.0);

        select(&mut state, &[0]);
        clipboard(&mut state, ClipboardAction::Cut);
        assert_eq!(page_len(&state), 3);
        clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(page_len(&state), 4);
        assert_eq!(snapshot(&state)[3].x, 30.0, "剪切下来的原件粘贴时错开 20");
    }

    #[test]
    fn nudges_on_different_pages_are_separate_steps_and_undo_returns_to_each_page() {
        let mut state = state_with_rects(1);
        page(&mut state, PageAction::Add);
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 100.0,
                y: 100.0,
                width: 40.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
            },
        )
        .expect("插到第二页");
        // 第一页上微调，切到第二页接着微调：换页后的微调是另一步，不能并进上一步、更不能丢
        page(&mut state, PageAction::Switch { index: 0 });
        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Nudge { dx: 10.0, dy: 0.0 });
        page(&mut state, PageAction::Switch { index: 1 });
        state.editor.as_mut().expect("编辑器").selection =
            vec![
                state.editor.as_ref().expect("编辑器").doc.pages[1].elements[0]
                    .base()
                    .id
                    .clone(),
            ];
        arrange(&mut state, ArrangeAction::Nudge { dx: 5.0, dy: 0.0 });
        arrange(&mut state, ArrangeAction::Nudge { dx: 5.0, dy: 0.0 });

        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(
            scene.doc.active_page, 1,
            "撤销的是第二页的那一步，就停在第二页"
        );
        assert_eq!((scene.items[0].x, scene.items[0].y), (100.0, 100.0));
        assert_eq!(
            scene.selection.expect("选中").ids.len(),
            1,
            "选择集换成被撤销的那个元素"
        );
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(
            scene.doc.active_page, 0,
            "再撤销退到第一页的那一步，跟回第一页"
        );
        assert_eq!((scene.items[0].x, scene.items[0].y), (10.0, 10.0));
    }

    #[test]
    fn undoing_a_page_delete_brings_back_the_page_and_goes_to_it() {
        let mut state = state_with_rects(1);
        page(&mut state, PageAction::Add);
        let scene = page(&mut state, PageAction::Delete { index: 0 });
        assert_eq!(scene.doc.active_page, 0);
        assert_eq!(scene.page.name, "页面-2");
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(scene.doc.page_count, 2);
        assert_eq!(scene.doc.active_page, 0, "回到恢复出来的那一页");
        assert_eq!(scene.page.name, "页面-1");
        assert_eq!(scene.items.len(), 1, "页面连同它的元素一起回来");
    }

    #[test]
    fn clipboard_is_empty_operations_are_noops() {
        let mut state = state_with_rects(1);
        clipboard(&mut state, ClipboardAction::Paste);
        select(&mut state, &[]);
        clipboard(&mut state, ClipboardAction::Duplicate);
        clipboard(&mut state, ClipboardAction::Cut);
        assert_eq!(page_len(&state), 1);
        assert!(!state.editor.as_ref().expect("编辑器").history.can_redo());
    }

    #[test]
    fn pages_add_switch_rename_delete() {
        let mut state = state_with_rects(1);
        let scene = page(&mut state, PageAction::Add);
        assert_eq!(scene.doc.page_count, 2);
        assert_eq!(scene.doc.active_page, 1);
        assert_eq!(scene.page.name, "页面-2");
        assert_eq!(scene.pages.len(), 2);
        assert!(scene.items.is_empty(), "新页是空的");
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 100.0,
                y: 100.0,
                width: 40.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
            },
        )
        .expect("第二页插入");

        let scene = page(&mut state, PageAction::Switch { index: 0 });
        assert_eq!(scene.doc.active_page, 0);
        assert_eq!(scene.items.len(), 1);
        assert!(scene.selection.is_none(), "换页清空选择");

        let scene = page(
            &mut state,
            PageAction::Rename {
                index: 1,
                name: "  流程  ".to_string(),
            },
        );
        assert_eq!(scene.pages[1].name, "流程", "去掉首尾空白");
        let err = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Rename {
                    index: 1,
                    name: "   ".to_string(),
                },
                zoom: 1.0,
            },
        )
        .expect_err("空名");
        assert_eq!(err.code(), "invalid_input");
        let err = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Switch { index: 9 },
                zoom: 1.0,
            },
        )
        .expect_err("越界");
        assert_eq!(err.code(), "not_found");

        // 删掉第 1 页：原来在第 2 页的内容顶到下标 0
        let scene = page(&mut state, PageAction::Delete { index: 0 });
        assert_eq!(scene.doc.page_count, 1);
        assert_eq!(scene.doc.active_page, 0);
        assert_eq!(scene.page.name, "流程");
        assert_eq!(scene.items.len(), 1);
        let err = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Delete { index: 0 },
                zoom: 1.0,
            },
        )
        .expect_err("最后一页");
        assert_eq!(err.code(), "invalid_input");
        // 撤销删页：两页都回来，当前页仍有效
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let scene = crate::commands::scene_snapshot(&state, 1.0).expect("场景");
        assert_eq!(scene.doc.page_count, 2);
        assert_eq!(scene.doc.active_page, 0);
    }

    #[test]
    fn adding_pages_skips_taken_names() {
        let mut state = state_with_rects(0);
        page(&mut state, PageAction::Add);
        page(&mut state, PageAction::Delete { index: 1 });
        let scene = page(&mut state, PageAction::Add);
        assert_eq!(scene.page.name, "页面-2");
    }

    #[test]
    fn connector_insert_glues_to_shapes_or_stays_free() {
        let mut state = state_with_rects(2);
        let scene = handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30.0, 30.0),
                end: Point::new(200.0, 200.0),
                connector: ConnectorKind::Curved,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        assert_eq!(scene.selection.expect("选中").ids.len(), 1);
        let Element::Connector(line) =
            &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[2]
        else {
            panic!("应是连接线")
        };
        assert!(matches!(
            &line.start,
            Endpoint::Port { element_id, port: PortRef::Auto } if page_has(&state, element_id)
        ));
        assert!(matches!(line.end, Endpoint::Free { .. }));
        assert_eq!(line.connector, ConnectorKind::Curved);
    }

    fn page_has(state: &EngineState, id: &str) -> bool {
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .any(|element| element.base().id == id)
    }

    #[test]
    fn quick_add_places_a_connected_shape_outside_the_port() {
        let mut state = state_with_rects(1);
        let source = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0]
            .base()
            .id
            .clone();
        let scene = handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                source,
                port: 1,
                shape: ShapeKind::RoundedRectangle,
                zoom: 1.0,
            },
        )
        .expect("快速添加");
        assert_eq!(page_len(&state), 3, "新图形 + 连接线");
        let items = snapshot(&state);
        assert_eq!(
            (items[1].x, items[1].y, items[1].width, items[1].height),
            (90.0, 10.0, 40.0, 40.0),
            "贴在右胶点 (50,30) 外侧 40"
        );
        let Element::Connector(line) =
            &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[2]
        else {
            panic!("应是连接线")
        };
        assert!(matches!(
            (&line.start, &line.end),
            (
                Endpoint::Port {
                    port: PortRef::Index { index: 1 },
                    ..
                },
                Endpoint::Port {
                    port: PortRef::Index { index: 3 },
                    ..
                }
            )
        ));
        assert_eq!(scene.selection.expect("选中新图形").ids.len(), 1);
    }

    #[test]
    fn connect_gesture_snaps_to_glue_points_and_discards_tiny_lines() {
        let mut state = state_with_rects(2);
        let source = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0]
            .base()
            .id
            .clone();
        let begin = |state: &mut EngineState, x: f64, y: f64| {
            handle_gesture_begin(
                state,
                GestureBeginRequest {
                    kind: GestureKind::Connect {
                        start: Endpoint::Port {
                            element_id: source.clone(),
                            port: PortRef::Index { index: 1 },
                        },
                    },
                    x,
                    y,
                    zoom: 1.0,
                    copy: None,
                },
            )
            .expect("开始")
        };
        // 从 e0 右胶点拉到 e1 左胶点附近：吸附到胶点
        let scene = begin(&mut state, 50.0, 30.0);
        assert_eq!(scene.items.len(), 3, "手势里临时连接线已经在页面上");
        crate::commands::edit::handle_gesture_update(
            &mut state,
            GesturePoint {
                x: 61.0,
                y: 31.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
            },
        )
        .expect("移动");
        let scene = crate::commands::edit::handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 61.0,
                y: 31.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
            },
        )
        .expect("结束");
        assert!(scene.selection.is_some());
        assert!(scene.glue_points.is_empty(), "手势结束清掉吸附标记");
        let line = connector_at(&state, 2);
        assert_eq!(
            line.end,
            Endpoint::Port {
                element_id: snapshot_id(&state, 1),
                port: PortRef::Index { index: 3 }
            }
        );

        // 拉了一条太短的线（原地按抬起）：丢弃，不留历史
        let depth_before = state.editor.as_ref().expect("编辑器").history.depth();
        begin(&mut state, 50.0, 30.0);
        crate::commands::edit::handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 51.0,
                y: 30.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
            },
        )
        .expect("结束");
        assert_eq!(page_len(&state), 3, "太短的线被拿掉");
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth_before
        );
    }

    fn snapshot_id(state: &EngineState, index: usize) -> String {
        state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index]
            .base()
            .id
            .clone()
    }

    fn connector_at(state: &EngineState, index: usize) -> ConnectorElement {
        match &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index] {
            Element::Connector(connector) => connector.clone(),
            _ => panic!("下标 {index} 应是连接线"),
        }
    }

    #[test]
    fn replace_shape_and_set_size_follow_the_geometry_rules() {
        let mut state = state_with_rects(1);
        arrange(
            &mut state,
            ArrangeAction::ReplaceShape {
                shape: ShapeKind::Ellipse,
                stencil: None,
            },
        );
        assert!(matches!(
            &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0],
            Element::Shape(shape) if shape.shape == ShapeKind::Ellipse
        ));
        // 没旋转：左上角不动
        let before = snapshot(&state)[0].clone();
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: 200.0,
                height: 30.0,
            },
        );
        let after = snapshot(&state)[0].clone();
        assert_xy(&after, before.x, before.y);
        assert_eq!((after.width, after.height), (200.0, 30.0));

        // 旋转过的元素：中心不动、角度不变
        arrange(&mut state, ArrangeAction::Rotate { degrees: 90.0 });
        let center_of =
            |base: &ElementBase| (base.x + base.width / 2.0, base.y + base.height / 2.0);
        let rotated = snapshot(&state)[0].clone();
        let center = center_of(&rotated);
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: 80.0,
                height: 50.0,
            },
        );
        let resized = snapshot(&state)[0].clone();
        let resized_center = center_of(&resized);
        assert!(
            (resized_center.0 - center.0).abs() < 1e-9
                && (resized_center.1 - center.1).abs() < 1e-9
        );
        assert_eq!(resized.rotation, rotated.rotation);
        assert_eq!((resized.width, resized.height), (80.0, 50.0));
    }

    /// 插入一个矩形到给定位置（直接走引擎的插入命令）。
    fn insert_rect(state: &mut EngineState, x: f64, y: f64, width: f64, height: f64) {
        handle_element_insert(
            state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x,
                y,
                width,
                height,
                zoom: 1.0,
                stencil: None,
                within: None,
            },
        )
        .expect("插入");
    }

    #[test]
    fn fit_to_drawing_resizes_the_page_around_the_content() {
        let mut state = state_with_rects(0);
        insert_rect(&mut state, 300.0, 200.0, 100.0, 50.0);
        insert_rect(&mut state, 500.0, 400.0, 80.0, 60.0);
        // 内容 (300,200)-(580,460)：页面缩到 320×300，内容挪到左上角（留边距 20）
        let scene = page(&mut state, PageAction::FitToDrawing);
        assert_eq!((scene.page.width, scene.page.height), (320.0, 300.0));
        let first = &scene.items[0];
        let second = &scene.items[1];
        assert_eq!((first.x, first.y), (20.0, 20.0));
        assert_eq!((second.x, second.y), (220.0, 220.0));
        // 撤销：页面与内容一起回去
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!((scene.page.width, scene.page.height), (842.0, 595.0));
        assert_eq!((scene.items[0].x, scene.items[0].y), (300.0, 200.0));

        // 空页没有可适应的内容
        let mut empty = state_with_rects(0);
        let err = handle_page(
            &mut empty,
            PageRequest {
                action: PageAction::FitToDrawing,
                zoom: 1.0,
            },
        )
        .expect_err("空页");
        assert!(matches!(err, AppError::InvalidInput(_)));
    }

    #[test]
    fn auto_expand_grows_the_page_only_when_it_is_on() {
        // 新页面默认开启：内容一伸出页面，页面就跟着长大（内容外留 20pt）
        let mut fresh = state_with_rects(0);
        insert_rect(&mut fresh, 800.0, 560.0, 100.0, 60.0);
        let doc = &fresh.editor.as_ref().expect("编辑器").doc;
        assert!(doc.pages[0].auto_expand);
        assert_eq!(
            (doc.pages[0].size.width, doc.pages[0].size.height),
            (920.0, 640.0)
        );

        // 关掉时：内容伸出页面，页面不变
        let mut state = state_with_rects(0);
        page(&mut state, PageAction::SetAutoExpand { enabled: false });
        insert_rect(&mut state, 800.0, 560.0, 100.0, 60.0);
        let size = state.editor.as_ref().expect("编辑器").doc.pages[0].size;
        assert_eq!((size.width, size.height), (842.0, 595.0));

        page(&mut state, PageAction::SetAutoExpand { enabled: true });
        assert!(
            page(&mut state, PageAction::Switch { index: 0 })
                .page
                .auto_expand
        );
        // 再往右下伸出：页面撑到内容外 20pt，内容不动
        insert_rect(&mut state, 900.0, 700.0, 100.0, 60.0);
        let doc = &state.editor.as_ref().expect("编辑器").doc;
        assert_eq!(
            (doc.pages[0].size.width, doc.pages[0].size.height),
            (1020.0, 780.0)
        );
        assert_eq!(doc.pages[0].elements[0].base().x, 800.0, "内容不挪位");
        // 往左上伸出：页面原点固定，只能把内容整体挪回页面里
        insert_rect(&mut state, -50.0, 10.0, 40.0, 40.0);
        let doc = &state.editor.as_ref().expect("编辑器").doc;
        assert_eq!(doc.pages[0].elements[2].base().x, 20.0);
        assert_eq!(
            doc.pages[0].elements[0].base().x,
            870.0,
            "原有内容跟着右移 70"
        );
        assert_eq!(doc.pages[0].size.width, 1090.0);
        // 撤销这一步：内容位置与页面尺寸一起回去
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!((scene.page.width, scene.page.height), (1020.0, 780.0));
        assert_eq!(scene.items.len(), 2);
        assert_eq!(scene.items[0].x, 800.0);
        // 关掉以后不再扩展
        page(&mut state, PageAction::SetAutoExpand { enabled: false });
        insert_rect(&mut state, 5000.0, 5000.0, 40.0, 40.0);
        let doc = &state.editor.as_ref().expect("编辑器").doc;
        assert_eq!(doc.pages[0].size.width, 1020.0);
    }

    #[test]
    fn auto_expand_leaves_content_inside_the_page_where_it_is() {
        // 默认开启时的回归：内容还在页面里、只是离左 / 上边不到 20pt，不是「伸出页面」——
        // 页面不长大，内容也不能被推着走（以前每次非手势的修改都会把它推到离边 20pt 处）
        let mut state = state_with_rects(0);
        insert_rect(&mut state, 5.0, 8.0, 40.0, 40.0);
        assert_xy(&snapshot(&state)[0], 5.0, 8.0);
        let size = state.editor.as_ref().expect("编辑器").doc.pages[0].size;
        assert_eq!(
            (size.width, size.height),
            (842.0, 595.0),
            "页内的内容不撑大页面"
        );
        // 再做一次非手势的修改：位置照旧不动
        arrange(&mut state, ArrangeAction::Lock);
        assert_xy(&snapshot(&state)[0], 5.0, 8.0);
        // 伸到页面右 / 下边之外：只把页面往右下撑大（留 20pt），内容不动
        insert_rect(&mut state, 830.0, 580.0, 60.0, 60.0);
        let doc = &state.editor.as_ref().expect("编辑器").doc;
        assert_eq!(
            (doc.pages[0].size.width, doc.pages[0].size.height),
            (910.0, 660.0)
        );
        assert_xy(&snapshot(&state)[0], 5.0, 8.0);
    }

    #[test]
    fn page_resize_and_background_persist_through_the_database() {
        let mut state = state_with_rects(1);
        let scene = page(
            &mut state,
            PageAction::Resize {
                width: 1000.0,
                height: 700.0,
            },
        );
        assert_eq!((scene.page.width, scene.page.height), (1000.0, 700.0));
        let scene = page(
            &mut state,
            PageAction::Background {
                color: Some("#fff8ef".to_string()),
            },
        );
        assert_eq!(scene.page.background.as_deref(), Some("#fff8ef"));

        // 尺寸不合理被拒绝
        let err = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Resize {
                    width: 1.0,
                    height: 1.0,
                },
                zoom: 1.0,
            },
        )
        .expect_err("尺寸过小");
        assert!(matches!(err, AppError::InvalidInput(_)));

        // 落库再读回：尺寸与背景都在
        let id = state.editor.as_ref().expect("编辑器").doc.id.clone();
        crate::commands::commit_autosave(&mut state).expect("落库");
        let stored = state.db.load_document(&id).expect("读库").expect("在库");
        assert_eq!(stored.pages[0].size.width, 1000.0);
        assert_eq!(stored.pages[0].background.as_deref(), Some("#fff8ef"));

        let scene = page(&mut state, PageAction::Background { color: None });
        assert!(scene.page.background.is_none(), "None 回到纸面白");
    }

    #[test]
    fn grouping_gathers_the_members_next_to_the_topmost_one() {
        // e0、e2 成组：成员整块落到最高成员（e2）原来的位置上，e1 被挤到下面；撤销后顺序还原
        let mut state = state_with_rects(4);
        let order = |state: &EngineState| -> Vec<String> {
            snapshot(state).iter().map(|base| base.id.clone()).collect()
        };
        let before = order(&state);
        select(&mut state, &[0, 2]);
        arrange(&mut state, ArrangeAction::Group);
        assert_eq!(
            order(&state),
            vec![
                before[1].clone(),
                before[0].clone(),
                before[2].clone(),
                before[3].clone()
            ]
        );
        let groups = snapshot(&state);
        assert!(groups[1].group_id.is_some() && groups[2].group_id == groups[1].group_id);
        assert!(groups[0].group_id.is_none() && groups[3].group_id.is_none());
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(order(&state), before);
        assert!(snapshot(&state).iter().all(|base| base.group_id.is_none()));
    }

    #[test]
    fn nudging_a_connector_pinned_on_both_ends_does_nothing() {
        let mut state = state_with_rects(2);
        // 两个矩形 (10..50) 与 (60..100)：连接线两头钉在它们的边上
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(50.0, 30.0),
                end: Point::new(60.0, 30.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let connector = snapshot(&state)[2].id.clone();
        state.editor.as_mut().expect("编辑器").selection = vec![connector];
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        arrange(&mut state, ArrangeAction::Nudge { dx: 10.0, dy: 5.0 });
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth,
            "钉住的连接线微调不留撤销记录"
        );
    }

    #[test]
    fn quick_add_keeps_the_new_shape_clear_of_the_button_when_zoomed_out() {
        let mut state = state_with_rects(1);
        let source = snapshot(&state)[0].id.clone();
        // 25%：右胶点在 x = 50，间距至少 40 屏幕像素 ÷ 0.25 = 160pt，新图形不会压在「+」上
        handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                source,
                port: 1,
                shape: ShapeKind::RoundedRectangle,
                zoom: 0.25,
            },
        )
        .expect("快速添加");
        assert!(
            snapshot(&state)[1].x >= 50.0 + 160.0 - 1e-9,
            "{}",
            snapshot(&state)[1].x
        );
    }

    /// 把页面上的第一个矩形换成 `shape`（可带镜像标记），返回它的 id。
    fn turn_first_into(
        state: &mut EngineState,
        shape: ShapeKind,
        flip_h: bool,
        flip_v: bool,
    ) -> String {
        let page = &mut state.editor.as_mut().expect("编辑器").doc.pages[0];
        let Element::Shape(element) = &mut page.elements[0] else {
            panic!("应是图形");
        };
        element.shape = shape;
        element.base.flip_h = flip_h;
        element.base.flip_v = flip_v;
        element.base.id.clone()
    }

    /// 快速添加后页面上那条连接线的（起点, 终点）与解析出来的起点坐标。
    fn quick_add_line(state: &EngineState, toward: Point) -> (Endpoint, Endpoint, Point) {
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Connector(line) = &page.elements[2] else {
            panic!("应是连接线");
        };
        let start =
            ports::resolve_endpoint(&page.elements, &line.start, toward).expect("起点钉在来源上");
        (line.start.clone(), line.end.clone(), start)
    }

    #[test]
    fn quick_add_on_a_flipped_shape_follows_the_side_that_was_clicked() {
        let mut state = state_with_rects(1);
        // 右箭头水平翻转：尖角朝左，箭杆尾部在右边。点右边那个「+」
        let source = turn_first_into(&mut state, ShapeKind::ArrowRight, true, false);
        handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                source,
                port: 1,
                shape: ShapeKind::Rectangle,
                zoom: 1.0,
            },
        )
        .expect("快速添加");
        let items = snapshot(&state);
        // 新图形贴在翻转之后右边（箭杆尾部）的外侧
        assert_eq!(
            (items[1].x, items[1].y, items[1].width, items[1].height),
            (90.0, 10.0, 40.0, 40.0)
        );
        // 连接线从朝右的那个端口出来——没翻转时的左胶点（3 号）翻到了右边，
        // 不是镜像之前右边的尖角（旧实现不认镜像，线从左边的尖角横穿箭头过去）
        let (start, end, glue) = quick_add_line(&state, Point::new(200.0, 30.0));
        assert!(matches!(
            (&start, &end),
            (
                Endpoint::Port {
                    port: PortRef::Index { index: 3 },
                    ..
                },
                Endpoint::Port {
                    port: PortRef::Index { index: 3 },
                    ..
                }
            )
        ));
        assert!(
            (glue.x - 50.0).abs() < 1e-6 && (glue.y - 30.0).abs() < 1e-6,
            "{glue:?}"
        );
    }

    #[test]
    fn quick_add_below_a_vertically_flipped_arrow_starts_at_its_tail() {
        let mut state = state_with_rects(1);
        // 下箭头上下翻转：尖角朝上，箭杆尾部在下面。点下面那个「+」
        let source = turn_first_into(&mut state, ShapeKind::ArrowDown, false, true);
        handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                source,
                port: 2,
                shape: ShapeKind::Rectangle,
                zoom: 1.0,
            },
        )
        .expect("快速添加");
        let items = snapshot(&state);
        assert_eq!(
            (items[1].x, items[1].y, items[1].width, items[1].height),
            (10.0, 90.0, 40.0, 40.0)
        );
        // 朝下的是没翻转时的上胶点（0 号）；新图形用它自己的上边接回来
        let (start, end, glue) = quick_add_line(&state, Point::new(30.0, 200.0));
        assert!(matches!(
            (&start, &end),
            (
                Endpoint::Port {
                    port: PortRef::Index { index: 0 },
                    ..
                },
                Endpoint::Port {
                    port: PortRef::Index { index: 0 },
                    ..
                }
            )
        ));
        assert!(
            (glue.x - 30.0).abs() < 1e-6 && (glue.y - 50.0).abs() < 1e-6,
            "{glue:?}"
        );
    }

    #[test]
    fn quick_add_on_a_symbol_with_declared_ports_uses_the_declared_port() {
        // 声明顺序是 E、S、W、N 的卡片：朝右的是 0 号声明点。按「四边中点」的 1 号去找就落到了下边
        const PACK: &str = r#"{"schema":2,"source":{"id":"quick_add_ports","name":"q.xml","license":"Apache-2.0"},
            "stencils":[{"id":"card","name":"Card","width":40,"height":40,"aspect":"variable",
                         "outline":"M0 0 H1 V1 H0 Z","details":"","filled":true,
                         "connections":[{"x":1,"y":0.5,"perimeter":false,"name":"E"},
                                        {"x":0.5,"y":1,"perimeter":false,"name":"S"},
                                        {"x":0,"y":0.5,"perimeter":false,"name":"W"},
                                        {"x":0.5,"y":0,"perimeter":false,"name":"N"}]}]}"#;
        stencil::register(stencil::StencilPack::parse(PACK).expect("合法的包")).expect("装载");
        let mut state = state_with_rects(1);
        let source = turn_first_into(&mut state, ShapeKind::Rectangle, false, false);
        let page = &mut state.editor.as_mut().expect("编辑器").doc.pages[0];
        if let Element::Shape(shape) = &mut page.elements[0] {
            shape.stencil = Some("quick_add_ports/card".to_string());
        }
        handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                source,
                port: 1,
                shape: ShapeKind::Rectangle,
                zoom: 1.0,
            },
        )
        .expect("快速添加");
        let items = snapshot(&state);
        assert_eq!(
            (items[1].x, items[1].y, items[1].width, items[1].height),
            (90.0, 10.0, 40.0, 40.0)
        );
        // 来源用 0 号声明点（右边），新图形是内置矩形、用左边的 3 号接回来
        let (start, end, glue) = quick_add_line(&state, Point::new(200.0, 30.0));
        assert!(matches!(
            (&start, &end),
            (
                Endpoint::Port {
                    port: PortRef::Index { index: 0 },
                    ..
                },
                Endpoint::Port {
                    port: PortRef::Index { index: 3 },
                    ..
                }
            )
        ));
        assert!(
            (glue.x - 50.0).abs() < 1e-6 && (glue.y - 30.0).abs() < 1e-6,
            "{glue:?}"
        );
    }
}
