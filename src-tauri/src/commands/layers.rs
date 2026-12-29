//! 图层命令：`layer_add` / `layer_remove` / `layer_rename` / `layer_reorder` / `layer_set` /
//! `layer_move_elements`。每个操作是一步撤销；全部返回场景快照，改到文档随后自动保存草稿。
//! 图层的规则（元素按层分段、隐藏 / 锁定的含义、当前层）在引擎的 `engine::layers` 里，
//! 这里只负责取当前页、提交修改、收拢选择集。

use tauri::State;

use crate::commands::{
    active_page, commit_autosave, commit_change_as, editor_of_mut, scene_snapshot, sync_view_hidden,
};
use crate::engine::dto::{
    LayerAddRequest, LayerIdRequest, LayerMoveElementsRequest, LayerRenameRequest,
    LayerReorderRequest, LayerSetRequest, SceneDto,
};
use crate::engine::history_kind::HistoryKind;
use crate::engine::layers;
use crate::error::{AppError, AppResult};
use crate::store::{Editor, EngineState, SharedState};

/// 藏起来的元素不再留在选择集里：选中框不该围着一个看不见的东西。
fn drop_hidden_from_selection(editor: &mut Editor) {
    let Some(page) = editor.doc.pages.get(editor.doc.active_page) else {
        return;
    };
    if editor.selection.is_empty() {
        return;
    }
    let visible: std::collections::HashSet<_> = page
        .elements
        .iter()
        .filter(|element| !layers::is_hidden(page, element))
        .map(|element| element.base().id.as_str())
        .collect();
    editor.selection.retain(|id| visible.contains(id.as_str()));
}

/// 图层操作会保存整页快照。先结清上一手势，避免把应丢弃的短线或扩页前的尺寸写回。
/// 有效的拖动独立保存，即使随后收到过期的图层请求也能在重开时恢复。
fn layer_editor(state: &mut EngineState) -> AppResult<&mut Editor> {
    let editor = editor_of_mut(state)?;
    if editor.gesture.is_some() {
        crate::commands::edit::abandon_gesture(editor);
        if editor.dirty {
            commit_autosave(state)?;
        }
    }
    editor_of_mut(state)
}

/// 新建图层（放在最上面，并设为当前层）。
pub fn handle_layer_add(state: &mut EngineState, req: LayerAddRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = layer_editor(state)?;
        let page_id = active_page(editor)?.id.clone();
        let change = layers::add(&editor.doc, &page_id, req.name.as_deref())?;
        commit_change_as(editor, change, None, HistoryKind::LayerAdd)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 删除图层，内容的转移或移除与删层同一步。
pub fn handle_layer_remove(state: &mut EngineState, req: LayerIdRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = layer_editor(state)?;
        let page_id = active_page(editor)?.id.clone();
        let change = layers::remove(
            &editor.doc,
            &page_id,
            req.id.as_deref(),
            req.destination.as_deref(),
            req.delete_count,
        )?;
        commit_change_as(
            editor,
            change,
            None,
            if req.delete_count.is_some() {
                HistoryKind::LayerDiscard
            } else {
                HistoryKind::LayerRemove
            },
        )?;
        drop_hidden_from_selection(editor);
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 图层改名。
pub fn handle_layer_rename(
    state: &mut EngineState,
    req: LayerRenameRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = layer_editor(state)?;
        let page_id = active_page(editor)?.id.clone();
        let change = layers::rename(&editor.doc, &page_id, req.id.as_deref(), &req.name)?;
        commit_change_as(editor, change, None, HistoryKind::LayerRename)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 挪动图层（上移 / 下移 / 移到某个位置）。
pub fn handle_layer_reorder(
    state: &mut EngineState,
    req: LayerReorderRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = layer_editor(state)?;
        let page_id = active_page(editor)?.id.clone();
        let change = layers::reorder(&editor.doc, &page_id, req.id.as_deref(), req.order)?;
        commit_change_as(editor, change, None, HistoryKind::LayerReorder)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 改某一层的可见 / 锁定，或把它设为当前层；`view_only` 只在本视图隐藏 / 恢复这一层
/// （会话级，不改文档、不入撤销、不落库）。
pub fn handle_layer_set(state: &mut EngineState, req: LayerSetRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    if req.visible.is_none()
        && req.locked.is_none()
        && req.active.is_none()
        && req.printable.is_none()
        && req.view_only.is_none()
    {
        return Err(AppError::InvalidInput(
            "没有指定要修改的图层属性".to_string(),
        ));
    }
    // 「仅本视图隐藏」是会话级状态、不进文档：只改了它就不落库（落库会整份重写文档、刷新修改时间）
    let touches_document = req.visible.is_some()
        || req.locked.is_some()
        || req.active.is_some()
        || req.printable.is_some();
    {
        let editor = layer_editor(state)?;
        if let Some(view_only) = req.view_only {
            if let Some(id) = &req.id {
                let page = active_page(editor)?;
                if !page.layers.iter().any(|layer| &layer.id == id) {
                    return Err(AppError::NotFound(format!("图层 {id} 不存在")));
                }
            }
            if view_only {
                if !editor.view_hidden_layers.contains(&req.id) {
                    editor.view_hidden_layers.push(req.id.clone());
                }
            } else {
                editor.view_hidden_layers.retain(|hidden| hidden != &req.id);
            }
            sync_view_hidden(editor);
            drop_hidden_from_selection(editor);
        }
        if touches_document {
            let page_id = active_page(editor)?.id.clone();
            let change = layers::set(
                &editor.doc,
                &page_id,
                req.id.as_deref(),
                req.visible,
                req.locked,
                req.active,
                req.printable,
            )?;
            let kind = match (
                req.visible,
                req.locked,
                req.active == Some(true),
                req.printable,
            ) {
                (Some(_), None, false, None) => HistoryKind::LayerVisibility,
                (None, Some(_), false, None) => HistoryKind::LayerLock,
                (None, None, true, None) => HistoryKind::LayerActivate,
                (None, None, false, Some(_)) => HistoryKind::LayerPrint,
                _ => HistoryKind::LayerSettings,
            };
            commit_change_as(editor, change, None, kind)?;
            drop_hidden_from_selection(editor);
        }
    }
    if touches_document {
        commit_autosave(state)?;
    }
    scene_snapshot(state, zoom)
}

/// 把元素移到某一层：`ids` 不给就是当前选择集；成组的整组一起走，藏着的、锁定的元素不动。
pub fn handle_layer_move_elements(
    state: &mut EngineState,
    req: LayerMoveElementsRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = layer_editor(state)?;
        let page_id = active_page(editor)?.id.clone();
        let ids = req.ids.unwrap_or_else(|| editor.selection.clone());
        let change = layers::move_elements(
            &editor.doc,
            &page_id,
            &ids,
            req.layer.as_deref(),
            req.require_visible.unwrap_or(false),
        )?;
        commit_change_as(editor, change, None, HistoryKind::LayerMove)?;
        // 移进隐藏层的元素从选择集里出去；选择集里本来就有、但没动的照旧
        drop_hidden_from_selection(editor);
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
            let mut guard = state
                .lock()
                .map_err(|_| crate::error::AppError::StateLock)?;
            $handler(&mut guard, req)
        }
    };
}

scene_command!(layer_add, handle_layer_add, LayerAddRequest);
scene_command!(layer_remove, handle_layer_remove, LayerIdRequest);
scene_command!(layer_rename, handle_layer_rename, LayerRenameRequest);
scene_command!(layer_reorder, handle_layer_reorder, LayerReorderRequest);
scene_command!(layer_set, handle_layer_set, LayerSetRequest);
scene_command!(
    layer_move_elements,
    handle_layer_move_elements,
    LayerMoveElementsRequest
);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::arrange::{
        handle_arrange, handle_clipboard, handle_connector_insert, handle_page,
        handle_selection_all,
    };
    use crate::commands::doc::{handle_doc_new, handle_doc_restore, handle_pages_render};
    use crate::commands::edit::{
        handle_element_delete, handle_element_insert, handle_gesture_begin, handle_gesture_end,
        handle_redo, handle_selection_marquee, handle_selection_pick, handle_selection_set,
        handle_text_insert, handle_undo,
    };
    use crate::commands::style::handle_text_commit;
    use crate::commands::text_find::{handle_text_find, handle_text_replace};
    use crate::engine::dto::{
        ArrangeAction, ArrangeRequest, ClipboardAction, ClipboardRequest, ConnectorInsertRequest,
        DeleteRequest, GestureBeginRequest, GestureKind, GesturePoint, InsertShapeRequest,
        LayerSummary, MarqueeRequest, NewDocRequest, PageAction, PageRequest, PickRequest,
        ReplaceScope, SceneRequest, SelectionSetRequest, TextCommitRequest, TextFindRequest,
        TextInsertRequest, TextReplaceRequest,
    };
    use crate::engine::geom::{Bounds, Point};
    use crate::engine::model::{ConnectorKind, Element, PageSize, ShapeKind};
    use crate::engine::ops::Reorder;
    use crate::error::AppError;

    const ZOOM: f64 = 1.0;
    /// 测试里元素的边长。
    const SIZE: f64 = 40.0;

    /// 第 n 个空位的左上角：五列、列距 150、行距 100——元素之间挨不着，插入时不会级联错开。
    fn spot(n: usize) -> Point {
        Point::new(10.0 + 150.0 * (n % 5) as f64, 10.0 + 100.0 * (n / 5) as f64)
    }

    fn scene_req() -> SceneRequest {
        SceneRequest { zoom: ZOOM }
    }

    fn at(x: f64, y: f64) -> GesturePoint {
        GesturePoint {
            x,
            y,
            zoom: ZOOM,
            shift: false,
            alt: None,
            snap: None,
            hide_ruler_guides: None,
        }
    }

    /// 新建文档，返回状态。
    fn state() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        state
    }

    /// 在页面坐标 (x, y) 放一个 40×40 的矩形，返回它的 id。
    fn rect_at(state: &mut EngineState, x: f64, y: f64) -> String {
        let scene = handle_element_insert(
            state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x,
                y,
                width: SIZE,
                height: SIZE,
                zoom: ZOOM,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入");
        scene.selection.expect("插入后选中").ids[0].clone()
    }

    fn rect(state: &mut EngineState, n: usize) -> String {
        rect_at(state, spot(n).x, spot(n).y)
    }

    /// 在第 n 个空位放一个 120×40 的文本框。
    fn text(state: &mut EngineState, n: usize) -> String {
        let scene = handle_text_insert(
            state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: spot(n).x,
                y: spot(n).y,
                width: 120.0,
                height: 40.0,
                zoom: ZOOM,
                style: None,
            },
        )
        .expect("插入文本");
        scene.selection.expect("插入后选中").ids[0].clone()
    }

    /// 从第 n 个空位往右下拉一条 30×20 的直线连接线（两端都是自由端）。
    fn connector(state: &mut EngineState, n: usize) -> String {
        let scene = handle_connector_insert(
            state,
            ConnectorInsertRequest {
                start: spot(n),
                end: spot(n).add(Point::new(30.0, 20.0)),
                connector: ConnectorKind::Straight,
                zoom: ZOOM,
            },
        )
        .expect("连接线");
        scene.selection.expect("插入后选中").ids[0].clone()
    }

    /// 新建一个图层，返回它的 id（新图层成为当前层）。
    fn layer(state: &mut EngineState, name: &str) -> String {
        let scene = handle_layer_add(
            state,
            LayerAddRequest {
                name: Some(name.to_string()),
                zoom: ZOOM,
            },
        )
        .expect("新建图层");
        scene.page.active_layer.expect("新图层是当前层")
    }

    fn layer_request(id: Option<&str>) -> LayerIdRequest {
        LayerIdRequest {
            destination: None,
            delete_count: None,
            id: id.map(str::to_string),
            zoom: ZOOM,
        }
    }

    fn set(
        state: &mut EngineState,
        id: Option<&str>,
        visible: Option<bool>,
        locked: Option<bool>,
        active: Option<bool>,
    ) {
        handle_layer_set(
            state,
            LayerSetRequest {
                id: id.map(str::to_string),
                visible,
                locked,
                active,
                zoom: ZOOM,
                printable: None,
                view_only: None,
            },
        )
        .expect("设置图层");
    }

    fn set_err(
        state: &mut EngineState,
        id: Option<&str>,
        visible: Option<bool>,
        locked: Option<bool>,
        active: Option<bool>,
    ) -> AppError {
        handle_layer_set(
            state,
            LayerSetRequest {
                id: id.map(str::to_string),
                visible,
                locked,
                active,
                zoom: ZOOM,
                printable: None,
                view_only: None,
            },
        )
        .expect_err("应当报错")
    }

    fn rename(state: &mut EngineState, id: Option<&str>, name: &str) -> AppResult<SceneDto> {
        handle_layer_rename(
            state,
            LayerRenameRequest {
                id: id.map(str::to_string),
                name: name.to_string(),
                zoom: ZOOM,
            },
        )
    }

    fn reorder(
        state: &mut EngineState,
        id: Option<&str>,
        order: layers::LayerOrder,
    ) -> AppResult<SceneDto> {
        handle_layer_reorder(
            state,
            LayerReorderRequest {
                id: id.map(str::to_string),
                order,
                zoom: ZOOM,
            },
        )
    }

    fn move_to(state: &mut EngineState, ids: &[&str], layer: Option<&str>) {
        handle_layer_move_elements(
            state,
            LayerMoveElementsRequest {
                require_visible: None,
                layer: layer.map(str::to_string),
                ids: Some(ids.iter().map(|id| id.to_string()).collect()),
                zoom: ZOOM,
            },
        )
        .expect("移动元素");
    }

    fn select(state: &mut EngineState, ids: &[&str]) {
        handle_selection_set(
            state,
            SelectionSetRequest {
                nested: None,
                ids: ids.iter().map(|id| id.to_string()).collect(),
                zoom: ZOOM,
            },
        )
        .expect("选中");
    }

    fn select_err(state: &mut EngineState, ids: &[&str]) -> AppError {
        handle_selection_set(
            state,
            SelectionSetRequest {
                nested: None,
                ids: ids.iter().map(|id| id.to_string()).collect(),
                zoom: ZOOM,
            },
        )
        .expect_err("应当选不中")
    }

    fn arrange(state: &mut EngineState, action: ArrangeAction) {
        handle_arrange(
            state,
            ArrangeRequest {
                transform_target: None,
                action,
                zoom: ZOOM,
            },
        )
        .expect("排列");
    }

    fn clipboard(state: &mut EngineState, action: ClipboardAction) {
        handle_clipboard(
            state,
            ClipboardRequest {
                target: None,
                action,
                at: None,
                zoom: ZOOM,
            },
        )
        .expect("剪贴板");
    }

    /// 从 `from` 拖到 `to`（当前选择集）。
    fn drag(state: &mut EngineState, from: Point, to: Point) {
        handle_gesture_begin(
            state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: from.x,
                y: from.y,
                zoom: ZOOM,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开拖");
        handle_gesture_end(state, at(to.x, to.y)).expect("落位");
    }

    fn page(state: &EngineState) -> &crate::engine::model::Page {
        &state.editor.as_ref().expect("编辑器").doc.pages[0]
    }

    /// 当前页上元素 id 的顺序。
    fn order(state: &EngineState) -> Vec<String> {
        page(state)
            .elements
            .iter()
            .map(|element| element.base().id.clone())
            .collect()
    }

    fn strings(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|id| id.to_string()).collect()
    }

    /// 元素所在的图层 id（默认层为 `None`）。
    fn layer_of(state: &EngineState, id: &str) -> Option<String> {
        page(state)
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素")
            .base()
            .layer_id
            .clone()
    }

    /// 图层 id 的列表顺序。
    fn layer_ids(state: &EngineState) -> Vec<String> {
        page(state)
            .layers
            .iter()
            .map(|layer| layer.id.clone())
            .collect()
    }

    fn x_of(state: &EngineState, id: &str) -> f64 {
        page(state)
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素")
            .base()
            .x
    }

    fn item_ids(state: &EngineState) -> Vec<String> {
        scene_snapshot(state, ZOOM)
            .expect("场景")
            .items
            .into_iter()
            .map(|item| item.id)
            .collect()
    }

    fn selection(state: &EngineState) -> Vec<String> {
        state.editor.as_ref().expect("编辑器").selection.clone()
    }

    fn depth(state: &EngineState) -> usize {
        state.editor.as_ref().expect("编辑器").history.depth()
    }

    #[test]
    fn new_elements_go_into_the_active_layer_and_land_on_top_of_it() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        assert_eq!(layer_of(&state, &d1), None, "没有图层时元素在默认层");

        // 建层后当前层是它：新图形落在这一层的最上面
        let a = layer(&mut state, "A");
        let a1 = rect(&mut state, 1);
        let b = layer(&mut state, "B");
        let b1 = rect(&mut state, 2);
        // 把 A 设回当前层：之后新画的图形、文本框、连接线都落在 A 的最上面（B 之下）
        set(&mut state, Some(&a), None, None, Some(true));
        let a2 = rect(&mut state, 3);
        let t1 = text(&mut state, 4);
        let c1 = connector(&mut state, 5);
        assert_eq!(order(&state), strings(&[&d1, &a1, &a2, &t1, &c1, &b1]));
        for id in [&a1, &a2, &t1, &c1] {
            assert_eq!(layer_of(&state, id).as_deref(), Some(a.as_str()));
        }
        assert_eq!(layer_of(&state, &b1).as_deref(), Some(b.as_str()));
        // 默认层也能当当前层
        set(&mut state, None, None, None, Some(true));
        let d2 = rect(&mut state, 6);
        assert_eq!(layer_of(&state, &d2), None);
        assert_eq!(order(&state), strings(&[&d1, &d2, &a1, &a2, &t1, &c1, &b1]));
    }

    #[test]
    fn hidden_layers_are_not_rendered_and_cannot_be_picked_or_selected() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        let h = layer(&mut state, "H");
        let h1 = rect(&mut state, 1);
        let h2 = text(&mut state, 2);
        assert_eq!(item_ids(&state).len(), 3);
        set(&mut state, Some(&h), Some(false), None, None);
        assert_eq!(
            item_ids(&state),
            std::slice::from_ref(&d1),
            "隐藏的层不渲染"
        );
        assert_eq!(
            scene_snapshot(&state, ZOOM).unwrap().page.active_layer,
            None,
            "藏起来的当前层顺延到默认层"
        );
        // 点不到
        let hidden = spot(1).add(Point::new(20.0, 20.0));
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                nested: None,
                cycle_after: None,
                x: hidden.x,
                y: hidden.y,
                zoom: ZOOM,
                additive: false,
            },
        )
        .unwrap();
        assert!(scene.selection.is_none());
        // 框不到、不进全选
        handle_selection_marquee(
            &mut state,
            MarqueeRequest {
                nested: None,
                x: 0.0,
                y: 0.0,
                width: 900.0,
                height: 700.0,
                contains: true,
                zoom: ZOOM,
            },
        )
        .unwrap();
        assert_eq!(selection(&state), std::slice::from_ref(&d1));
        handle_selection_all(&mut state, scene_req()).unwrap();
        assert_eq!(selection(&state), std::slice::from_ref(&d1));
        // 选不中
        assert_eq!(select_err(&mut state, &[&h1]).code(), "not_found");
        assert_eq!(select_err(&mut state, &[&h2]).code(), "not_found");
        // 幻灯片预览里同样不画
        let previews = handle_pages_render(&state, false).unwrap();
        assert_eq!(previews[0].items.len(), 1);
        // 显示回来：都在了
        set(&mut state, Some(&h), Some(true), None, None);
        assert_eq!(item_ids(&state).len(), 3);
    }

    #[test]
    fn hiding_a_layer_or_moving_into_one_drops_those_elements_from_the_selection() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        let h = layer(&mut state, "H");
        let h1 = rect(&mut state, 1);
        select(&mut state, &[&d1, &h1]);
        set(&mut state, Some(&h), Some(false), None, None);
        assert_eq!(
            selection(&state),
            std::slice::from_ref(&d1),
            "藏起来的从选择集里出去，别的留着"
        );
        // 移进隐藏层也一样；没动的照旧选中
        let h2 = rect(&mut state, 2);
        select(&mut state, &[&d1, &h2]);
        move_to(&mut state, &[&d1, &h2], Some(&h));
        assert_eq!(selection(&state), Vec::<String>::new());
        assert!(scene_snapshot(&state, ZOOM).unwrap().selection.is_none());
    }

    #[test]
    fn layer_snapshots_do_not_revive_unfinished_lines() {
        let mut state = state();
        let id = layer(&mut state, "草稿");
        let before = depth(&state);
        let start = spot(0);
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Connect {
                    start: crate::engine::model::Endpoint::Free { point: start },
                    connector: None,
                    plain: Some(true),
                    avoid: None,
                    freehand: None,
                },
                x: start.x,
                y: start.y,
                zoom: ZOOM,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .unwrap();
        assert_eq!(page(&state).elements.len(), 1);
        set(&mut state, Some(&id), None, Some(true), None);
        handle_gesture_end(&mut state, at(160.0, 160.0)).unwrap();
        assert_eq!(depth(&state), before + 1);
        assert!(page(&state).elements.is_empty());
        handle_undo(&mut state, scene_req()).unwrap();
        assert!(!page(&state).layers[0].locked);
        assert!(page(&state).elements.is_empty());
        handle_redo(&mut state, scene_req()).unwrap();
        assert!(page(&state).layers[0].locked);
        assert!(page(&state).elements.is_empty());
        let mut reopened = EngineState::new(state.db);
        let scene = handle_doc_restore(&mut reopened).unwrap().unwrap();
        assert_eq!(scene.page.layers[1].count, Some(0));
        assert!(page(&reopened).elements.is_empty());
    }

    #[test]
    fn rejected_layer_command_still_saves_completed_drag() {
        let mut state = state();
        rect(&mut state, 0);
        let before = depth(&state);
        let start = spot(0).add(Point::new(20.0, 20.0));
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: start.x,
                y: start.y,
                zoom: ZOOM,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .unwrap();
        crate::commands::edit::handle_gesture_update(&mut state, at(start.x + 150.0, start.y))
            .unwrap();
        assert_eq!(
            rename(&mut state, Some("gone"), "新名").unwrap_err().code(),
            "not_found"
        );
        let scene = handle_gesture_end(&mut state, at(start.x, start.y)).unwrap();
        assert_eq!(depth(&state), before + 1);
        assert_eq!(scene.items[0].x, spot(1).x);
        let mut reopened = EngineState::new(state.db);
        let restored = handle_doc_restore(&mut reopened).unwrap().unwrap();
        assert_eq!(restored.items[0].x, spot(1).x);
    }

    #[test]
    fn mixed_layer_move_preserves_stacking_and_history_reselects_only_transferred_items() {
        let mut state = state();
        let moving = rect(&mut state, 0);
        let target = layer(&mut state, "目标");
        let staying = rect(&mut state, 1);
        let cover = rect(&mut state, 2);
        let before = order(&state);
        select(&mut state, &[&moving, &staying]);
        move_to(&mut state, &[&moving, &staying], Some(&target));
        let after = order(&state);
        assert_eq!(after, [staying.clone(), cover.clone(), moving.clone()]);
        let scene = scene_snapshot(&state, ZOOM).unwrap();
        assert_eq!(scene.history.unwrap().undo[0].count, 1);
        select(&mut state, &[&cover]);
        handle_undo(&mut state, scene_req()).unwrap();
        assert_eq!(order(&state), before);
        assert_eq!(selection(&state), std::slice::from_ref(&moving));
        select(&mut state, &[]);
        handle_redo(&mut state, scene_req()).unwrap();
        assert_eq!(order(&state), after);
        assert_eq!(selection(&state), [moving]);
        let mut reopened = EngineState::new(state.db);
        handle_doc_restore(&mut reopened).unwrap().unwrap();
        assert_eq!(order(&reopened), after);
    }

    #[test]
    fn mixed_layer_move_to_hidden_layer_reselects_only_on_undo() {
        let mut state = state();
        let id = rect(&mut state, 0);
        let target = layer(&mut state, "隐藏");
        set(&mut state, Some(&target), Some(false), None, None);
        move_to(&mut state, &[&id], Some(&target));
        assert!(selection(&state).is_empty());
        handle_undo(&mut state, scene_req()).unwrap();
        assert_eq!(selection(&state), [id]);
        handle_redo(&mut state, scene_req()).unwrap();
        assert!(selection(&state).is_empty());
    }

    #[test]
    fn stale_layer_move_keeps_selection_and_history() {
        for (visible, locked) in [(true, true), (false, false)] {
            let mut state = state();
            let target = layer(&mut state, "目标");
            let source = layer(&mut state, "源");
            let id = rect(&mut state, 0);
            set(&mut state, Some(&target), Some(visible), Some(locked), None);
            let before = scene_snapshot(&state, ZOOM).unwrap();
            let after = handle_layer_move_elements(
                &mut state,
                LayerMoveElementsRequest {
                    layer: Some(target),
                    ids: None,
                    zoom: ZOOM,
                    require_visible: Some(true),
                },
            )
            .unwrap();
            assert_eq!(after.history, before.history);
            assert_eq!(after.selection, before.selection);
            assert_eq!(layer_of(&state, &id), Some(source));
        }
    }

    #[test]
    fn hidden_layers_stay_out_of_content_bounds_and_page_growth() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        let f = layer(&mut state, "F");
        rect_at(&mut state, 2000.0, 10.0);
        assert!(page(&state).size.width > 2000.0, "看得见的内容把页面撑大");
        set(&mut state, Some(&f), Some(false), None, None);
        let bounds = scene_snapshot(&state, ZOOM)
            .unwrap()
            .content_bounds
            .expect("内容范围");
        assert_eq!(
            bounds,
            Bounds::from_rect(10.0, 10.0, SIZE, SIZE),
            "只算看得见的"
        );
        // 适应到绘图：页面缩到可见内容（藏着的元素跟着挪位，但不占地方）
        let fit = PageRequest {
            action: PageAction::FitToDrawing,
            zoom: ZOOM,
        };
        handle_page(&mut state, fit.clone()).unwrap();
        assert_eq!(
            page(&state).size,
            PageSize {
                width: 100.0,
                height: 100.0
            }
        );
        // 显出来不会把页面撑大（显隐不是内容修改）；动一下可见元素才会
        set(&mut state, Some(&f), Some(true), None, None);
        assert_eq!(page(&state).size.width, 100.0);
        select(&mut state, &[&d1]);
        arrange(&mut state, ArrangeAction::nudge(1.0, 0.0));
        assert!(page(&state).size.width > 2000.0, "看得见了就把页面撑大");
        // 再藏起来、缩回去：之后的内容修改不计藏着的，页面不再长
        set(&mut state, Some(&f), Some(false), None, None);
        handle_page(&mut state, fit).unwrap();
        assert_eq!(page(&state).size.width, 100.0);
        select(&mut state, &[&d1]);
        arrange(&mut state, ArrangeAction::nudge(1.0, 0.0));
        assert_eq!(page(&state).size.width, 100.0, "藏着的元素不参与自动扩展");
    }

    #[test]
    fn hidden_elements_are_not_snap_references() {
        let mut state = state();
        let h = layer(&mut state, "H");
        rect(&mut state, 0); // (10, 10)：右边在 50
        set(&mut state, Some(&h), Some(false), None, None);
        let m = rect(&mut state, 1); // (160, 10)
        select(&mut state, &[&m]);
        // 往左拖 114：左边落到 46——离藏着的那个元素的右边（50）只差 4pt，在吸附容差之内
        drag(&mut state, Point::new(180.0, 30.0), Point::new(66.0, 30.0));
        assert_eq!(x_of(&state, &m), 46.0, "藏着的元素不当吸附参照");
        // 显出来后原地再「拖」一下：吸到它的右边
        set(&mut state, Some(&h), Some(true), None, None);
        select(&mut state, &[&m]);
        drag(&mut state, Point::new(66.0, 30.0), Point::new(66.0, 30.0));
        assert_eq!(x_of(&state, &m), 50.0, "看得见的元素照常吸附");
    }

    #[test]
    fn locked_layer_elements_behave_like_locked_ones_and_only_the_layer_can_unlock_them() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        let l = layer(&mut state, "L");
        let l1 = rect(&mut state, 1);
        set(&mut state, Some(&l), None, Some(true), None);
        assert_eq!(
            page(&state).active_layer,
            None,
            "锁起来的当前层顺延到默认层"
        );
        let x = x_of(&state, &l1);
        // 点得到（像锁定的元素：点一下能选中看它的属性），但没有缩放手柄
        let centre = spot(1).add(Point::new(20.0, 20.0));
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                nested: None,
                cycle_after: None,
                x: centre.x,
                y: centre.y,
                zoom: ZOOM,
                additive: false,
            },
        )
        .unwrap();
        let selection_box = scene.selection.expect("点得到");
        assert_eq!(selection_box.ids, std::slice::from_ref(&l1));
        assert!(!selection_box.resizable && !selection_box.rotatable && selection_box.all_locked);
        let item = scene.items.iter().find(|item| item.id == l1).unwrap();
        assert!(item.locked && item.layer_locked == Some(true));
        assert!(scene.glue_points.is_empty() && selection_box.link_handles.is_none());
        assert!(matches!(
            super::super::edit::connection_target(page(&state), "", centre, ZOOM).0,
            crate::engine::model::Endpoint::Free { .. }
        ));
        // 微调、删除都不动它
        arrange(&mut state, ArrangeAction::nudge(10.0, 0.0));
        assert_eq!(x_of(&state, &l1), x);
        handle_element_delete(&mut state, DeleteRequest { zoom: ZOOM }).unwrap();
        assert_eq!(order(&state).len(), 2);
        // 加 / 解锁定落不到它身上：元素自己的锁定开关不变，图层锁着它就还是锁定的
        select(&mut state, &[&l1]);
        let before = depth(&state);
        arrange(&mut state, ArrangeAction::Unlock);
        assert_eq!(depth(&state), before, "解锁对它什么都不做");
        arrange(
            &mut state,
            ArrangeAction::SetProtection {
                aspect: crate::engine::protection::ProtectionAspect::Text,
                on: Some(true),
            },
        );
        assert_eq!(depth(&state), before, "不能修改锁定层里的对象保护");
        arrange(&mut state, ArrangeAction::Lock);
        assert_eq!(depth(&state), before);
        let element = page(&state).elements[1].clone();
        assert!(!element.base().locked, "自己的锁定开关没被碰");
        assert!(layers::is_locked(page(&state), &element));
        // 框选、全选不带它；只选它时拖不动；复制不带上它
        handle_selection_all(&mut state, scene_req()).unwrap();
        assert_eq!(selection(&state), std::slice::from_ref(&d1));
        handle_selection_marquee(
            &mut state,
            MarqueeRequest {
                nested: None,
                x: 0.0,
                y: 0.0,
                width: 900.0,
                height: 700.0,
                contains: true,
                zoom: ZOOM,
            },
        )
        .unwrap();
        assert_eq!(selection(&state), std::slice::from_ref(&d1));
        select(&mut state, &[&l1]);
        drag(&mut state, centre, centre.add(Point::new(30.0, 30.0)));
        assert_eq!(x_of(&state, &l1), x, "拖不动");
        clipboard(&mut state, ClipboardAction::Copy);
        assert!(state.editor.as_ref().expect("编辑器").clipboard.is_empty());
        // 解锁图层：立刻能动了
        set(&mut state, Some(&l), None, Some(false), None);
        select(&mut state, &[&l1]);
        arrange(&mut state, ArrangeAction::nudge(10.0, 0.0));
        assert_eq!(x_of(&state, &l1), x + 10.0);
    }

    #[test]
    fn z_order_operations_only_work_within_a_layer() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        layer(&mut state, "A");
        let a1 = rect(&mut state, 1);
        let a2 = rect(&mut state, 2);
        layer(&mut state, "B");
        let b1 = rect(&mut state, 3);
        let original = strings(&[&d1, &a1, &a2, &b1]);
        select(&mut state, &[&b1]);
        let only = crate::commands::scene_snapshot(&state, 1.0)
            .unwrap()
            .selection
            .unwrap();
        assert_eq!((only.can_raise, only.can_lower), (Some(false), Some(false)));
        select(&mut state, &[&a1]);
        let bottom = crate::commands::scene_snapshot(&state, 1.0)
            .unwrap()
            .selection
            .unwrap();
        assert_eq!(
            (bottom.can_raise, bottom.can_lower),
            (Some(true), Some(false))
        );
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToFront,
            },
        );
        assert_eq!(
            order(&state),
            strings(&[&d1, &a2, &a1, &b1]),
            "置顶只到本层的最上面，盖不住上层的 b1"
        );
        handle_undo(&mut state, scene_req()).unwrap();
        assert_eq!(order(&state), original);
        handle_redo(&mut state, scene_req()).unwrap();
        assert_eq!(order(&state), strings(&[&d1, &a2, &a1, &b1]));
        select(&mut state, &[&a1]);
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToBack,
            },
        );
        assert_eq!(order(&state), original);
        select(&mut state, &[&b1]);
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToBack,
            },
        );
        assert_eq!(order(&state), original, "上层的元素沉不到下层去");
        select(&mut state, &[&d1]);
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToFront,
            },
        );
        assert_eq!(order(&state), original, "下层的元素浮不上来");
        // 选了两层的元素一起置顶：各回各层的顶
        select(&mut state, &[&d1, &a1, &b1]);
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToFront,
            },
        );
        assert_eq!(order(&state), strings(&[&d1, &a2, &a1, &b1]));
    }

    #[test]
    fn grouping_across_layers_puts_the_whole_group_in_the_top_layer() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        layer(&mut state, "A");
        let a1 = rect(&mut state, 1);
        let b = layer(&mut state, "B");
        let b1 = rect(&mut state, 2);
        select(&mut state, &[&d1, &a1, &b1]);
        arrange(&mut state, ArrangeAction::Group);
        assert!(page(&state).elements[0].base().group_id.is_some());
        for id in [&d1, &a1, &b1] {
            assert_eq!(
                layer_of(&state, id).as_deref(),
                Some(b.as_str()),
                "整组落到最高成员所在的层"
            );
        }
        assert_eq!(order(&state), strings(&[&d1, &a1, &b1]));
        // 解组后它们还都在那一层
        arrange(&mut state, ArrangeAction::Ungroup);
        assert!(page(&state)
            .elements
            .iter()
            .all(|element| element.base().group_id.is_none()));
        assert_eq!(layer_of(&state, &d1).as_deref(), Some(b.as_str()));
    }

    #[test]
    fn paste_skips_unwritable_layers_without_moving_other_copies() {
        for named in [false, true] {
            for (visible, locked) in [(false, false), (true, true)] {
                let mut state = state();
                let source = named.then(|| layer(&mut state, "原层"));
                let first = rect(&mut state, 0);
                let writable = layer(&mut state, "可写");
                let second = rect(&mut state, 1);
                select(&mut state, &[&first, &second]);
                clipboard(&mut state, ClipboardAction::Copy);
                let current = layer(&mut state, "当前");
                set(
                    &mut state,
                    source.as_deref(),
                    Some(visible),
                    Some(locked),
                    None,
                );
                let before = page(&state).clone();
                clipboard(&mut state, ClipboardAction::Paste);
                let ids = selection(&state);
                assert_eq!(ids.len(), 2);
                assert_eq!(layer_of(&state, &ids[0]), Some(current));
                assert_eq!(layer_of(&state, &ids[1]), Some(writable));
                assert_eq!(layer_of(&state, &first), source);
                let pasted = page(&state).clone();
                handle_undo(&mut state, scene_req()).unwrap();
                assert_eq!(page(&state), &before);
                handle_redo(&mut state, scene_req()).unwrap();
                assert_eq!(page(&state), &pasted);
            }
        }
    }

    #[test]
    fn paste_keeps_the_layer_and_falls_back_to_the_active_layer() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        let a = layer(&mut state, "A");
        let a1 = rect(&mut state, 1);
        select(&mut state, &[&a1]);
        // 图层还在：粘贴的副本进同一层，落在那一层最上面
        clipboard(&mut state, ClipboardAction::Copy);
        clipboard(&mut state, ClipboardAction::Paste);
        let copy1 = selection(&state)[0].clone();
        assert_eq!(layer_of(&state, &copy1).as_deref(), Some(a.as_str()));
        assert_eq!(order(&state), strings(&[&d1, &a1, &copy1]));
        // 再制、按住修饰键拖出来的副本都沿用原件的图层
        select(&mut state, &[&a1]);
        clipboard(&mut state, ClipboardAction::Duplicate);
        let duplicate = selection(&state)[0].clone();
        assert_eq!(layer_of(&state, &duplicate).as_deref(), Some(a.as_str()));
        let inside = spot(1).add(Point::new(10.0, 10.0));
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: inside.x,
                y: inside.y,
                zoom: ZOOM,
                copy: Some(true),
                recognize: None,
                spring: None,
            },
        )
        .unwrap();
        handle_gesture_end(&mut state, at(inside.x + 60.0, inside.y)).unwrap();
        let dragged = selection(&state)[0].clone();
        assert_eq!(layer_of(&state, &dragged).as_deref(), Some(a.as_str()));
        assert_eq!(order(&state).last().unwrap(), &dragged, "副本在 A 的最上面");
        // 删掉那一层：剪贴板里的元素还指着它，再粘贴就进当前层（默认层）
        handle_layer_remove(&mut state, layer_request(Some(&a))).unwrap();
        assert!(page(&state).layers.is_empty());
        assert_eq!(layer_of(&state, &a1), None);
        clipboard(&mut state, ClipboardAction::Paste);
        let copy2 = selection(&state)[0].clone();
        assert_eq!(layer_of(&state, &copy2), None);
        // 当前层是 B 就进 B
        let b = layer(&mut state, "B");
        clipboard(&mut state, ClipboardAction::Paste);
        let copy3 = selection(&state)[0].clone();
        assert_eq!(layer_of(&state, &copy3).as_deref(), Some(b.as_str()));
        assert_eq!(order(&state).last().unwrap(), &copy3);
        // 跨页：新一页没有图层，进它的当前层（默认层）
        handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Add,
                zoom: ZOOM,
            },
        )
        .unwrap();
        clipboard(&mut state, ClipboardAction::Paste);
        let editor = state.editor.as_ref().expect("编辑器");
        let second = &editor.doc.pages[1];
        assert_eq!(second.elements.len(), 1);
        assert_eq!(second.elements[0].base().layer_id, None);
    }

    #[test]
    fn removal_transfers_above_target_without_reordering_items() {
        let mut state = state();
        let a = layer(&mut state, "源");
        let first = rect(&mut state, 0);
        let second = text(&mut state, 1);
        let b = layer(&mut state, "目标");
        let existing = rect(&mut state, 2);
        let before = page(&state).clone();
        for target in [&a, &"missing".to_string()] {
            let mut request = layer_request(Some(&a));
            request.destination = Some(target.clone());
            assert!(handle_layer_remove(&mut state, request).is_err());
        }
        let mut request = layer_request(Some(&a));
        request.destination = Some(b.clone());
        set(&mut state, Some(&b), None, Some(true), None);
        assert!(handle_layer_remove(&mut state, request.clone()).is_err());
        handle_undo(&mut state, scene_req()).unwrap();
        handle_layer_remove(&mut state, request).unwrap();
        assert_eq!(order(&state), [existing, first, second]);
        assert!(page(&state)
            .elements
            .iter()
            .all(|e| e.base().layer_id.as_ref() == Some(&b)));
        handle_undo(&mut state, scene_req()).unwrap();
        assert_eq!(page(&state), &before);
    }

    #[test]
    fn delete_and_cut_preserve_surviving_wires_and_only_restore_deleted_nodes() {
        use crate::engine::model::{Endpoint, PortRef};
        use crate::engine::render::route_of;

        for cut in [false, true] {
            for (kind, both) in [
                (ConnectorKind::Straight, false),
                (ConnectorKind::Curved, true),
                (ConnectorKind::Orthogonal, true),
            ] {
                let mut state = state();
                let a = rect(&mut state, 0);
                let b = rect(&mut state, 7);
                let wires = layer(&mut state, "连线");
                let id = connector(&mut state, 3);
                let Element::Connector(line) =
                    &mut state.editor.as_mut().unwrap().doc.pages[0].elements[2]
                else {
                    panic!()
                };
                line.connector = kind;
                line.start = Endpoint::Port {
                    element_id: a.clone(),
                    port: PortRef::Index { index: 1 },
                };
                line.end = Endpoint::Port {
                    element_id: b.clone(),
                    port: PortRef::Index { index: 0 },
                };
                match kind {
                    ConnectorKind::Straight => line.base.locked = true,
                    ConnectorKind::Curved => line.base.protection.delete = true,
                    _ => set(&mut state, Some(&wires), Some(false), None, None),
                }
                let nodes = if both { vec![a, b.clone()] } else { vec![a] };
                select(
                    &mut state,
                    &nodes.iter().map(String::as_str).collect::<Vec<_>>(),
                );
                let before = page(&state).clone();
                let start = depth(&state);
                if cut {
                    clipboard(&mut state, ClipboardAction::Cut);
                    let copied = &state.editor.as_ref().unwrap().clipboard;
                    assert_eq!(
                        copied.iter().map(|e| &e.base().id).collect::<Vec<_>>(),
                        nodes.iter().collect::<Vec<_>>()
                    );
                } else {
                    handle_element_delete(&mut state, DeleteRequest { zoom: ZOOM }).unwrap();
                }
                let after = page(&state).clone();
                assert_eq!(depth(&state), start + 1);
                assert_eq!(after.elements.len(), 3 - nodes.len());
                let Element::Connector(line) = after.elements.last().unwrap() else {
                    panic!()
                };
                assert_eq!(line.base.id, id);
                assert_eq!(
                    line.start,
                    Endpoint::Free {
                        point: spot(0).add(Point::new(SIZE, SIZE / 2.0))
                    }
                );
                if both {
                    assert_eq!(
                        line.end,
                        Endpoint::Free {
                            point: spot(7).add(Point::new(SIZE / 2.0, 0.0))
                        }
                    );
                } else {
                    assert!(matches!(&line.end,Endpoint::Port{element_id,..} if element_id==&b));
                }
                let Element::Connector(old) = &before.elements[2] else {
                    panic!()
                };
                assert_eq!(route_of(&after, line), route_of(&before, old));
                handle_undo(&mut state, scene_req()).unwrap();
                assert_eq!(page(&state), &before);
                assert_eq!(selection(&state), nodes);
                handle_redo(&mut state, scene_req()).unwrap();
                assert_eq!(page(&state), &after);
                assert!(selection(&state).is_empty());
                state.editor = None;
                handle_doc_restore(&mut state).unwrap();
                assert_eq!(page(&state), &after);
            }
        }
    }

    #[test]
    fn deleting_layer_contents_is_atomic_and_detaches_other_layers_in_place() {
        use crate::engine::model::{Endpoint, PortRef};
        let mut state = state();
        let other = rect(&mut state, 1);
        connector(&mut state, 2);
        let a = layer(&mut state, "源");
        let shape = rect(&mut state, 0);
        fn current(s: &mut EngineState) -> &mut crate::engine::model::Page {
            &mut s.editor.as_mut().unwrap().doc.pages[0]
        }
        let Element::Connector(line) = &mut current(&mut state).elements[1] else {
            panic!()
        };
        line.start = Endpoint::Port {
            element_id: shape.clone(),
            port: PortRef::Index { index: 1 },
        };
        line.end = Endpoint::Port {
            element_id: other.clone(),
            port: PortRef::Index { index: 3 },
        };
        line.base.protection.start = true;
        let mut request = layer_request(Some(&a));
        request.delete_count = Some(1);
        let start = depth(&state);
        assert!(handle_layer_remove(&mut state, request.clone()).is_err());
        let Element::Connector(line) = &mut current(&mut state).elements[1] else {
            panic!()
        };
        line.base.protection.start = false;
        let Element::Shape(s) = &mut current(&mut state).elements[2] else {
            panic!()
        };
        s.base.protection.delete = true;
        assert!(handle_layer_remove(&mut state, request.clone()).is_err());
        let Element::Shape(s) = &mut current(&mut state).elements[2] else {
            panic!()
        };
        s.base.protection.delete = false;
        request.delete_count = Some(2);
        assert!(handle_layer_remove(&mut state, request.clone()).is_err());
        assert_eq!(depth(&state), start);
        request.delete_count = Some(1);
        let before = page(&state).clone();
        handle_layer_remove(&mut state, request).unwrap();
        assert_eq!(depth(&state), start + 1);
        assert!(selection(&state).is_empty());
        let after = page(&state).clone();
        assert_eq!(after.elements.len(), 2);
        let Element::Connector(line) = &after.elements[1] else {
            panic!()
        };
        assert_eq!(
            line.start,
            Endpoint::Free {
                point: spot(0).add(Point::new(SIZE, SIZE / 2.0))
            }
        );
        assert!(matches!(&line.end,Endpoint::Port{element_id,..} if element_id==&other));
        handle_undo(&mut state, scene_req()).unwrap();
        assert_eq!(page(&state), &before);
        handle_redo(&mut state, scene_req()).unwrap();
        assert_eq!(page(&state), &after);
        state.editor = None;
        handle_doc_restore(&mut state).unwrap();
        assert_eq!(page(&state), &after);
    }

    #[test]
    fn every_layer_operation_is_one_undo_step() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        let start = depth(&state);
        // 新建：一步；撤销回去图层没了
        let a = layer(&mut state, "A");
        assert_eq!(depth(&state), start + 1);
        handle_undo(&mut state, scene_req()).unwrap();
        assert!(page(&state).layers.is_empty());
        handle_redo(&mut state, scene_req()).unwrap();
        assert_eq!(layer_ids(&state), std::slice::from_ref(&a));
        // 藏起来：一步（当前层顺延在同一步里）；撤销后当前层也回来
        set(&mut state, Some(&a), Some(false), None, None);
        assert_eq!(depth(&state), start + 2);
        handle_undo(&mut state, scene_req()).unwrap();
        assert!(page(&state).layers[0].visible);
        assert_eq!(page(&state).active_layer.as_deref(), Some(a.as_str()));
        // 什么都没变的设置不入栈
        set(&mut state, Some(&a), Some(true), None, None);
        assert_eq!(depth(&state), start + 1);
        handle_redo(&mut state, scene_req()).unwrap();
        assert_eq!(depth(&state), start + 2);
        assert!(!page(&state).layers[0].visible);
        // 改名、再建一层、重排、移动元素、删层各一步
        set(&mut state, Some(&a), Some(true), None, None);
        rename(&mut state, Some(&a), "改名").unwrap();
        let b = layer(&mut state, "B");
        reorder(&mut state, Some(&a), layers::LayerOrder::Up).unwrap();
        assert_eq!(layer_ids(&state), [b.clone(), a.clone()]);
        select(&mut state, &[&d1]);
        move_to(&mut state, &[&d1], Some(&a));
        assert_eq!(layer_of(&state, &d1).as_deref(), Some(a.as_str()));
        assert_eq!(depth(&state), start + 7);
        // 撤销移动：元素回到默认层，选中过的元素还选中着
        handle_undo(&mut state, scene_req()).unwrap();
        assert_eq!(layer_of(&state, &d1), None);
        assert_eq!(selection(&state), std::slice::from_ref(&d1));
        handle_redo(&mut state, scene_req()).unwrap();
        assert_eq!(layer_of(&state, &d1).as_deref(), Some(a.as_str()));
        handle_layer_remove(&mut state, layer_request(Some(&b))).unwrap();
        assert_eq!(layer_ids(&state), std::slice::from_ref(&a));
        assert_eq!(depth(&state), start + 8);
        // 一路撤销到底：回到只有 d1、没有图层的初始状态
        while depth(&state) > start {
            handle_undo(&mut state, scene_req()).unwrap();
        }
        assert!(page(&state).layers.is_empty());
        assert_eq!(page(&state).active_layer, None);
        assert_eq!(order(&state), [d1]);
    }

    #[test]
    fn printing_uses_saved_layer_flags_without_changing_the_canvas() {
        let mut state = state();
        let base = rect(&mut state, 0);
        let id = layer(&mut state, "标注");
        let line = connector(&mut state, 1);
        let change = |state: &mut EngineState, id: Option<String>, printable| {
            handle_layer_set(
                state,
                LayerSetRequest {
                    id,
                    visible: None,
                    locked: None,
                    active: None,
                    zoom: ZOOM,
                    printable: Some(printable),
                    view_only: None,
                },
            )
            .unwrap()
        };
        let printed = |state: &EngineState| {
            handle_pages_render(state, true).unwrap()[0]
                .items
                .iter()
                .map(|item| item.id.clone())
                .collect::<Vec<_>>()
        };
        let scene = change(&mut state, Some(id.clone()), false);
        assert_eq!(scene.page.layers[0].count, Some(1));
        assert_eq!(scene.page.layers[1].count, Some(1));
        assert_eq!(scene.items.len(), 2);
        assert_eq!(printed(&state), std::slice::from_ref(&base));
        change(&mut state, Some(id.clone()), false);
        handle_undo(&mut state, scene_req()).unwrap();
        assert_eq!(printed(&state), [base.clone(), line.clone()]);
        handle_redo(&mut state, scene_req()).unwrap();
        assert_eq!(printed(&state), [base]);
        change(&mut state, None, false);
        assert!(printed(&state).is_empty());
        let mut reopened = EngineState::new(state.db);
        let scene = handle_doc_restore(&mut reopened).unwrap().unwrap();
        assert_eq!(scene.items.len(), 2);
        assert!(printed(&reopened).is_empty());
        change(&mut reopened, Some(id.clone()), true);
        assert_eq!(printed(&reopened), [line]);
        set(&mut reopened, Some(&id), Some(false), None, None);
        assert!(printed(&reopened).is_empty());
        let scene = scene_snapshot(&reopened, ZOOM).unwrap();
        assert_eq!(scene.page.layers[1].count, Some(1));
        assert_eq!(
            handle_pages_render(&reopened, false).unwrap()[0]
                .items
                .len(),
            1
        );
    }

    #[test]
    fn the_scene_carries_the_layers_and_the_active_one() {
        let mut state = state();
        let scene = scene_snapshot(&state, ZOOM).unwrap();
        assert_eq!(scene.page.layers.len(), 1, "没有图层时只有默认层");
        assert_eq!(
            scene.page.layers[0],
            LayerSummary {
                id: None,
                name: String::new(),
                visible: true,
                locked: false,
                active: true,
                printable: None,
                count: Some(0),
                view_hidden: false,
            }
        );
        assert_eq!(scene.page.active_layer, None);
        assert_eq!(scene.pages[0].layers, scene.page.layers);
        let a = layer(&mut state, "A");
        let b = layer(&mut state, "B");
        set(&mut state, Some(&a), Some(false), Some(true), None);
        let scene = scene_snapshot(&state, ZOOM).unwrap();
        let ids: Vec<Option<&str>> = scene
            .page
            .layers
            .iter()
            .map(|layer| layer.id.as_deref())
            .collect();
        assert_eq!(
            ids,
            [None, Some(a.as_str()), Some(b.as_str())],
            "自下而上：默认层在最下面"
        );
        let hidden = &scene.page.layers[1];
        assert_eq!(hidden.name, "A");
        assert!(!hidden.visible && hidden.locked && !hidden.active);
        assert!(scene.page.layers[2].active, "新建的 B 是当前层");
        assert_eq!(scene.page.active_layer, Some(b));
        assert_eq!(scene.pages[0].active_layer, scene.page.active_layer);
    }

    #[test]
    fn invalid_layer_requests_are_rejected() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        let locked = rect(&mut state, 1);
        select(&mut state, &[&locked]);
        arrange(&mut state, ArrangeAction::Lock);
        let h = layer(&mut state, "H");
        let hidden = rect(&mut state, 2);
        set(&mut state, Some(&h), Some(false), None, None);
        let a = layer(&mut state, "A");
        // 锁定的、藏着的元素移不动
        select(&mut state, &[&d1]);
        move_to(&mut state, &[&d1, &locked, &hidden], Some(&a));
        assert_eq!(layer_of(&state, &d1).as_deref(), Some(a.as_str()));
        assert_eq!(layer_of(&state, &locked), None);
        assert_eq!(layer_of(&state, &hidden).as_deref(), Some(h.as_str()));
        // `ids` 不给就是当前选择集
        select(&mut state, &[&locked]);
        handle_layer_move_elements(
            &mut state,
            LayerMoveElementsRequest {
                require_visible: None,
                layer: None,
                ids: None,
                zoom: ZOOM,
            },
        )
        .unwrap();
        assert_eq!(layer_of(&state, &locked), None);
        // 目标图层不存在
        let err = handle_layer_move_elements(
            &mut state,
            LayerMoveElementsRequest {
                require_visible: None,
                layer: Some("nope".to_string()),
                ids: None,
                zoom: ZOOM,
            },
        )
        .unwrap_err();
        assert_eq!(err.code(), "not_found");
        // 默认层不能删、不能改名、不能挪
        assert_eq!(
            handle_layer_remove(&mut state, layer_request(None))
                .unwrap_err()
                .code(),
            "invalid_input"
        );
        assert_eq!(
            rename(&mut state, None, "x").unwrap_err().code(),
            "invalid_input"
        );
        assert_eq!(
            reorder(&mut state, None, layers::LayerOrder::Up)
                .unwrap_err()
                .code(),
            "invalid_input"
        );
        // 不存在的图层
        assert_eq!(
            handle_layer_remove(&mut state, layer_request(Some("nope")))
                .unwrap_err()
                .code(),
            "not_found"
        );
        assert_eq!(
            rename(&mut state, Some(&a), "  ").unwrap_err().code(),
            "invalid_input",
            "空名字"
        );
        // 藏着的层不能设为当前层；什么属性都不给是错的
        assert_eq!(
            set_err(&mut state, Some(&h), None, None, Some(true)).code(),
            "invalid_input"
        );
        assert_eq!(
            set_err(&mut state, Some(&a), None, None, None).code(),
            "invalid_input"
        );
        // 名字没改、位置没动：什么都不发生
        rename(&mut state, Some(&a), "A").unwrap();
        assert_eq!(layer_ids(&state), [h, a.clone()]);
    }

    #[test]
    fn hidden_text_is_not_found_or_replaced() {
        let mut state = state();
        let h = layer(&mut state, "H");
        let hidden = text(&mut state, 0);
        handle_text_commit(
            &mut state,
            TextCommitRequest {
                id: hidden.clone(),
                content: "alpha".to_string(),
                zoom: ZOOM,
            },
        )
        .unwrap();
        set(&mut state, Some(&h), Some(false), None, None);
        let shown = text(&mut state, 1);
        handle_text_commit(
            &mut state,
            TextCommitRequest {
                id: shown.clone(),
                content: "alpha".to_string(),
                zoom: ZOOM,
            },
        )
        .unwrap();
        let find = TextFindRequest {
            query: "alpha".to_string(),
            case_sensitive: false,
            whole_word: false,
        };
        let hits = handle_text_find(&state, find).unwrap();
        assert_eq!(
            hits.iter()
                .map(|hit| hit.element_id.as_str())
                .collect::<Vec<_>>(),
            [shown.as_str()]
        );
        handle_text_replace(
            &mut state,
            TextReplaceRequest {
                query: "alpha".to_string(),
                replacement: "beta".to_string(),
                case_sensitive: false,
                whole_word: false,
                scope: ReplaceScope::All,
                element_id: None,
                start: None,
                zoom: ZOOM,
            },
        )
        .unwrap();
        let content = |id: &str| match page(&state).elements.iter().find(|e| e.base().id == id) {
            Some(Element::Text(text)) => text.text.content.clone(),
            _ => panic!("应是文本框"),
        };
        assert_eq!(content(&hidden), "alpha", "藏着的文字不被替换");
        assert_eq!(content(&shown), "beta");
    }

    #[test]
    fn no_writable_layer_blocks_insert_and_wire_gestures_without_creating_history() {
        for (visible, locked) in [(true, true), (false, false)] {
            let mut state = state();
            let other = layer(&mut state, "备用");
            set(&mut state, Some(&other), None, Some(true), None);
            set(&mut state, None, Some(visible), Some(locked), None);
            let before = depth(&state);
            let result = handle_connector_insert(
                &mut state,
                ConnectorInsertRequest {
                    start: spot(0),
                    end: spot(1),
                    connector: ConnectorKind::Straight,
                    zoom: ZOOM,
                },
            );
            assert!(matches!(result, Err(AppError::InvalidInput(_))));
            let result = handle_gesture_begin(
                &mut state,
                GestureBeginRequest {
                    kind: GestureKind::Connect {
                        start: crate::engine::model::Endpoint::Free { point: spot(0) },
                        connector: None,
                        plain: Some(true),
                        avoid: None,
                        freehand: None,
                    },
                    x: spot(0).x,
                    y: spot(0).y,
                    zoom: ZOOM,
                    copy: None,
                    recognize: None,
                    spring: None,
                },
            );
            assert!(matches!(result, Err(AppError::InvalidInput(_))));
            assert!(state.editor.as_ref().unwrap().gesture.is_none());
            assert_eq!(depth(&state), before);
            assert!(page(&state).elements.is_empty());
            set(&mut state, Some(&other), None, Some(false), None);
            let id = rect(&mut state, 0);
            assert_eq!(layer_of(&state, &id), Some(other));
            handle_undo(&mut state, scene_req()).unwrap();
            assert!(page(&state).elements.is_empty());
        }
    }

    #[test]
    fn layer_history_follows_the_changed_page_and_reopens_on_it() {
        let mut state = state();
        let turn = |state: &mut EngineState, action| {
            handle_page(state, PageRequest { action, zoom: ZOOM }).unwrap()
        };
        rect(&mut state, 0);
        let second = turn(&mut state, PageAction::Add).page.id;
        let id = rect(&mut state, 1);
        set(&mut state, None, None, Some(true), None);
        turn(&mut state, PageAction::Switch { index: 0 });
        let back = handle_undo(&mut state, scene_req()).unwrap();
        assert_eq!(back.page.id, second);
        assert!(!back.page.layers[0].locked);
        assert_eq!(item_ids(&state), std::slice::from_ref(&id));
        turn(&mut state, PageAction::Switch { index: 0 });
        let forward = handle_redo(&mut state, scene_req()).unwrap();
        assert_eq!(forward.page.id, second);
        assert!(forward.page.layers[0].locked);
        let mut reopened = EngineState::new(state.db);
        let restored = handle_doc_restore(&mut reopened).unwrap().unwrap();
        assert_eq!(restored.page.id, second);
        assert!(restored.page.layers[0].locked);
        assert_eq!(item_ids(&reopened), [id]);
    }

    #[test]
    fn layers_survive_the_database_and_reopening() {
        let mut state = state();
        let d1 = rect(&mut state, 0);
        let a = layer(&mut state, "A");
        let a1 = rect(&mut state, 1);
        rename(&mut state, Some(&a), "注释").unwrap();
        move_to(&mut state, &[&d1], Some(&a));
        set(&mut state, None, Some(false), None, None);
        let editor = state.editor.as_ref().expect("编辑器");
        let doc_id = editor.doc.id.clone();
        // 每次图层操作后都落了库，库里的与内存里的一致
        let stored = state.db.load_document(&doc_id).unwrap().expect("已落库");
        assert_eq!(stored, editor.doc);
        let stored_page = &stored.pages[0];
        assert_eq!(stored_page.layers.len(), 1);
        assert_eq!(stored_page.layers[0].name, "注释");
        assert!(!stored_page.default_layer.visible);
        assert_eq!(stored_page.active_layer, Some(a.clone()));
        // 挪进 A 的 d1 落在那一层的最上面
        assert_eq!(
            stored_page
                .elements
                .iter()
                .map(|element| (element.base().id.clone(), element.base().layer_id.clone()))
                .collect::<Vec<_>>(),
            [(a1.clone(), Some(a.clone())), (d1.clone(), Some(a.clone()))]
        );
        // 重新打开：图层、当前层、元素的归属都在（默认层藏着，只画得出 A 里的两个）
        let mut reopened = EngineState::new(state.db);
        let scene = handle_doc_restore(&mut reopened).unwrap().expect("有草稿");
        assert_eq!(scene.page.layers.len(), 2);
        assert_eq!(scene.page.active_layer, Some(a));
        assert!(!scene.page.layers[0].visible);
        assert_eq!(scene.page.layers[1].name, "注释");
        assert_eq!(item_ids(&reopened), [a1, d1]);
    }
}
