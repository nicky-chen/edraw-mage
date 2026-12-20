//! 文档命令：`doc_new`（新建并落库）/ `scene_get`（场景快照）。
//!
//! `handle_*` 是与传输层无关的处理函数（只拿 `EngineState`）；`#[tauri::command]`
//! 只负责取状态锁后转调，浏览器联调桥调用的是同一批 `handle_*`。

use tauri::State;

use crate::commands::scene_snapshot;
use crate::engine::dto::{NewDocRequest, PagePreview, SceneDto, SceneRequest};
use crate::engine::model::Document;
use crate::engine::render::render_page;
use crate::error::{AppError, AppResult};
use crate::store::{Editor, EngineState, SharedState};

pub fn handle_doc_new(state: &mut EngineState, req: NewDocRequest) -> AppResult<SceneDto> {
    let template = req.template.as_deref().unwrap_or("blank");
    if template != "blank" {
        return Err(AppError::InvalidInput(format!(
            "暂不支持的模板: {template}"
        )));
    }
    let title = req.title.unwrap_or_else(|| "未命名文档".to_string());
    // 首页的尺寸取「选项」里的默认页面
    let doc = Document::new(title, state.settings.page.page_size());
    // 新建即落库（草稿语义）；写库失败时内存里不留半成品
    state.db.insert_document(&doc)?;
    state.editor = Some(Editor::new(doc).with_history_limit(state.settings.history_limit as usize));
    scene_snapshot(state, 1.0)
}

pub fn handle_scene_get(state: &EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    scene_snapshot(state, req.zoom)
}

/// 全部页面的渲染项（幻灯片演示 / 页面预览用）：不切页、不进历史。
pub fn handle_pages_render(state: &EngineState) -> AppResult<Vec<PagePreview>> {
    let editor = state
        .editor
        .as_ref()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".to_string()))?;
    Ok(editor
        .doc
        .pages
        .iter()
        .enumerate()
        .map(|(index, page)| PagePreview {
            index: index as u32,
            id: page.id.clone(),
            name: page.name.clone(),
            width: page.size.width,
            height: page.size.height,
            background: page.background.clone(),
            items: render_page(page, &state.fonts),
        })
        .collect())
}

#[tauri::command]
pub fn pages_render(state: State<'_, SharedState>) -> AppResult<Vec<PagePreview>> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_pages_render(&guard)
}
/// 草稿恢复：启动时读回最近自动保存的文档并打开它。没有草稿返回 `None`；
/// 恢复失败不该挡住启动，前端照常进首页。
pub fn handle_doc_restore(state: &mut EngineState) -> AppResult<Option<SceneDto>> {
    // 已经开着文档就原样返回：前端只该在启动时调一次，重复调用不能把现场换掉
    if state.editor.is_some() {
        return Ok(Some(scene_snapshot(state, 1.0)?));
    }
    let Some(doc) = state.db.load_latest_document()? else {
        return Ok(None);
    };
    state.editor = Some(Editor::new(doc).with_history_limit(state.settings.history_limit as usize));
    Ok(Some(scene_snapshot(state, 1.0)?))
}

#[tauri::command]
pub fn doc_new(state: State<'_, SharedState>, req: NewDocRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_new(&mut guard, req)
}

#[tauri::command]
pub fn scene_get(state: State<'_, SharedState>, req: SceneRequest) -> AppResult<SceneDto> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_scene_get(&guard, req)
}

#[tauri::command]
pub fn doc_restore(state: State<'_, SharedState>) -> AppResult<Option<SceneDto>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_restore(&mut guard)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::dto::{InsertShapeRequest, PageAction, PageRequest};
    use crate::engine::model::ShapeKind;

    #[test]
    fn pages_render_previews_every_page_without_switching() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("new doc");
        crate::commands::edit::handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 10.0,
                y: 10.0,
                width: 40.0,
                height: 30.0,
                zoom: 1.0,
                stencil: None,
                within: None,
            },
        )
        .expect("insert");
        crate::commands::arrange::handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Add,
                zoom: 1.0,
            },
        )
        .expect("add page");
        let previews = handle_pages_render(&state).expect("render pages");
        assert_eq!(previews.len(), 2);
        assert_eq!((previews[0].index, previews[0].items.len()), (0, 1));
        assert_eq!(
            previews[0].items[0].kind,
            crate::engine::render::RenderItemKind::Shape
        );
        assert_eq!(
            (
                previews[1].index,
                previews[1].items.len(),
                previews[1].name.as_str()
            ),
            (1, 0, "页面-2")
        );
        // 只读：当前页与历史都不动
        let editor = state.editor.as_ref().expect("editor");
        assert_eq!(editor.doc.active_page, 1);
    }

    #[test]
    fn new_document_creates_one_blank_page() {
        let mut state = EngineState::in_memory();
        let scene = handle_doc_new(&mut state, NewDocRequest::default()).expect("new doc");
        assert_eq!(scene.doc.title, "未命名文档");
        assert_eq!(scene.doc.page_count, 1);
        assert!(!scene.doc.dirty);
        assert!(scene.items.is_empty());
        assert!(scene.selection.is_none());
    }

    #[test]
    fn new_document_rejects_unknown_template() {
        let mut state = EngineState::in_memory();
        let req = NewDocRequest {
            template: Some("mindmap".to_string()),
            title: None,
        };
        let err = handle_doc_new(&mut state, req).expect_err("should reject");
        assert_eq!(err.code(), "invalid_input");
        assert!(state.editor.is_none(), "失败时不得留下半成品文档");
    }

    #[test]
    fn scene_requires_an_open_document() {
        let state = EngineState::in_memory();
        let err = handle_scene_get(&state, SceneRequest { zoom: 1.0 }).expect_err("no doc yet");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn new_document_is_persisted_to_the_database() {
        let mut state = EngineState::in_memory();
        let scene = handle_doc_new(&mut state, NewDocRequest::default()).expect("new doc");
        let stored = state
            .db
            .load_document(&scene.doc.id)
            .expect("load")
            .expect("已落库");
        assert_eq!(stored.title, "未命名文档");

        // 插入一个元素后场景能带出渲染项与选中框
        let insert = InsertShapeRequest {
            shape: ShapeKind::Rectangle,
            x: 10.0,
            y: 10.0,
            width: 100.0,
            height: 50.0,
            zoom: 1.0,
            stencil: None,
            within: None,
        };
        let scene =
            crate::commands::edit::handle_element_insert(&mut state, insert).expect("insert");
        assert_eq!(scene.items.len(), 1);
        assert!(scene.selection.is_some());
        assert_eq!(scene.selection.unwrap().ids.len(), 1);
    }
}
