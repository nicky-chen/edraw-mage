//! 排列类命令：全选、排列（微调 / 层级 / 翻转 / 锁定 / 组合 / 对齐分布）、剪贴板、页面操作、
//! 连接线插入。全部返回场景快照；改到文档的命令随后自动保存草稿。
//!
//! 操作对象一律是「当前选择集里未锁定的元素」；选中集在命令层已经扩展成整组，
//! 所以对组内任何一个成员的操作都作用到整组。

use tauri::State;

use crate::commands::edit::{
    abandon_gesture, after_structural_change, connection_target, movable_selected,
    with_attached_connectors,
};
use crate::commands::{
    active_page, commit_autosave, commit_change, editor_of_mut, expand_groups, scene_snapshot,
};
use crate::engine::dto::{
    ArrangeAction, ArrangeRequest, ClipboardAction, ClipboardRequest, ConnectedInsertRequest,
    ConnectorInsertRequest, PageAction, PageRequest, SceneDto, SceneRequest,
};
use crate::engine::geom::{element_center, rotate_vector, to_document, union_bounds, Point};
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
    let movable = movable_selected(page, editor);
    let movable_ids: Vec<&str> = movable
        .iter()
        .map(|element| element.base().id.as_str())
        .collect();
    let all_ids: Vec<&str> = editor
        .selection
        .iter()
        .filter(|id| {
            page.elements
                .iter()
                .any(|element| &element.base().id == *id)
        })
        .map(String::as_str)
        .collect();
    let change = match action {
        ArrangeAction::Nudge { dx, dy } => {
            // 没有可动元素时静默忽略：方向键在空选区上不该弹错误
            let nudged: Vec<Element> = movable
                .iter()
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
            // 对齐到整份选择集的包围盒（锁定的元素参与「对齐到哪」，但不移动）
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
        ArrangeAction::Distribute { axis } => ops::distribute_elements(page, &movable_ids, axis)?,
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
                let size = active_page(editor)?.size;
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
            style: LineStyle::default(),
            text: None,
        });
        let id = element.base().id.clone();
        commit_change(editor, ops::insert_elements(&page, &[element]), None)?;
        editor.selection = vec![id];
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 悬浮「+」快速添加：在来源图形第 `port` 个胶点的外侧放一个同尺寸的新图形，并连上连接线。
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
        let port = req.port % ports::DEFAULT_PORT_COUNT;
        let glue = to_document(
            &source.base,
            ports::fixed_port(
                Geometry::of(source),
                source.base.width,
                source.base.height,
                port,
            )
            .expect("内置形状的四个胶点总在"),
        );
        // 胶点朝外的法向（随来源旋转）
        let outward = match port {
            0 => Point::new(0.0, -1.0),
            1 => Point::new(1.0, 0.0),
            2 => Point::new(0.0, 1.0),
            _ => Point::new(-1.0, 0.0),
        };
        let normal = rotate_vector(outward, source.base.rotation);
        // 新图形不旋转、与来源同尺寸：中心在胶点外「间距 + 沿法向的半宽」处
        let (half_w, half_h) = (source.base.width / 2.0, source.base.height / 2.0);
        let reach = (half_w / normal.x.abs()).min(half_h / normal.y.abs());
        let center = glue.add(normal.scale(QUICK_ADD_GAP + reach));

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
            end: Endpoint::Port {
                element_id: shape_id.clone(),
                port: PortRef::Index {
                    index: (port + 2) % ports::DEFAULT_PORT_COUNT,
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
        select(&mut state, &[0, 2]);
        arrange(&mut state, ArrangeAction::Group);
        select(&mut state, &[1]);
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

        // 两个没锁定的 + 一个锁定的：只有没锁定的进组
        select(&mut state, &[0, 1, 2]);
        arrange(&mut state, ArrangeAction::Group);
        let groups = snapshot(&state);
        assert_eq!(groups[0].group_id, groups[2].group_id);
        assert!(groups[1].group_id.is_none(), "锁定的不进组");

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

        // 点组成员 e1：整组被选中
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
        // 默认关闭：内容伸出页面，页面不变
        let mut state = state_with_rects(0);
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
}
