//! 文档命令：`doc_new` / `scene_get`。
//!
//! `handle_*` 是与传输层无关的处理函数（只拿 `EngineState`）；`#[tauri::command]`
//! 只负责取状态锁后转调，浏览器联调桥调用的是同一批 `handle_*`。

use tauri::State;

use crate::engine::dto::{DocSummary, NewDocRequest, PageSummary, SceneDto};
use crate::engine::model::{Document, PageSize};
use crate::engine::render::render_page;
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

pub fn handle_doc_new(state: &mut EngineState, req: NewDocRequest) -> AppResult<DocSummary> {
    let template = req.template.as_deref().unwrap_or("blank");
    if template != "blank" {
        return Err(AppError::InvalidInput(format!(
            "暂不支持的模板: {template}"
        )));
    }
    let title = req.title.unwrap_or_else(|| "未命名文档".to_string());
    let doc = Document::new(title, PageSize::A4_LANDSCAPE);
    // 先落库再切换内存状态：写库失败时内存里不留半成品。
    state.db.insert_document(&doc)?;
    let summary = summarize(&doc);
    state.doc = Some(doc);
    Ok(summary)
}

pub fn handle_scene_get(state: &EngineState) -> AppResult<SceneDto> {
    let doc = state
        .doc
        .as_ref()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".to_string()))?;
    let page = doc
        .active_page()
        .ok_or_else(|| AppError::NotFound("当前页不存在".to_string()))?;
    Ok(SceneDto {
        doc: summarize(doc),
        page: PageSummary {
            id: page.id.clone(),
            name: page.name.clone(),
            index: doc.active_page as u32,
            width: page.size.width,
            height: page.size.height,
        },
        items: render_page(page, &state.fonts),
    })
}

fn summarize(doc: &Document) -> DocSummary {
    DocSummary {
        id: doc.id.clone(),
        title: doc.title.clone(),
        page_count: doc.pages.len() as u32,
        active_page: doc.active_page as u32,
        // 历史在引擎核心阶段接入；现在没有可撤销的操作。
        can_undo: false,
        can_redo: false,
        dirty: false,
    }
}

#[tauri::command]
pub fn doc_new(state: State<'_, SharedState>, req: NewDocRequest) -> AppResult<DocSummary> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_new(&mut guard, req)
}

#[tauri::command]
pub fn scene_get(state: State<'_, SharedState>) -> AppResult<SceneDto> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_scene_get(&guard)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Element, ShapeElement, ShapeKind};
    use crate::engine::render::RenderItemKind;

    #[test]
    fn new_document_creates_one_blank_page() {
        let mut state = EngineState::in_memory();
        let summary = handle_doc_new(&mut state, NewDocRequest::default()).expect("new doc");
        assert_eq!(summary.title, "未命名文档");
        assert_eq!(summary.page_count, 1);
        assert_eq!(summary.active_page, 0);
        assert!(!summary.dirty);
        assert_eq!(
            state.doc.as_ref().map(|d| d.title.as_str()),
            Some("未命名文档")
        );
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
        assert!(state.doc.is_none(), "失败时不得留下半成品文档");
    }

    #[test]
    fn scene_requires_an_open_document() {
        let state = EngineState::in_memory();
        let err = handle_scene_get(&state).expect_err("no doc yet");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn scene_returns_page_size_and_render_items() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("new doc");
        {
            let page = &mut state.doc.as_mut().expect("doc").pages[0];
            page.elements.push(Element::Shape(ShapeElement::new(
                40.0,
                30.0,
                120.0,
                60.0,
                ShapeKind::RoundedRectangle,
            )));
        }
        let scene = handle_scene_get(&state).expect("scene");
        assert_eq!((scene.page.width, scene.page.height), (842.0, 595.0));
        assert_eq!(scene.page.name, "页面-1");
        assert_eq!(scene.items.len(), 1);
        assert_eq!(scene.items[0].kind, RenderItemKind::Shape);
        assert_eq!((scene.items[0].x, scene.items[0].y), (40.0, 30.0));
        assert_eq!(scene.doc.page_count, 1);
    }

    #[test]
    fn new_document_is_persisted_to_the_database() {
        let mut state = EngineState::in_memory();
        let summary = handle_doc_new(&mut state, NewDocRequest::default()).expect("new doc");

        let stored = state
            .db
            .load_document(&summary.id)
            .expect("load")
            .expect("新建文档应已落库");
        assert_eq!(stored, state.doc.expect("doc"));
        assert_eq!(stored.title, "未命名文档");
    }

    #[test]
    fn failed_persist_leaves_no_document_in_memory() {
        let mut state = EngineState::in_memory();
        // 拆掉表，逼落库失败。
        state
            .db
            .conn()
            .execute_batch("DROP TABLE pages; DROP TABLE documents;")
            .expect("drop tables");

        let err = handle_doc_new(&mut state, NewDocRequest::default()).expect_err("写库失败应报错");
        assert_eq!(err.code(), "database");
        assert!(state.doc.is_none(), "写库失败时内存里不得留下文档");
    }
}
