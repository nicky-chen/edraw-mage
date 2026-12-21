use crate::{
    engine::comments::{CommentsRequest, DocComment},
    error::{AppError, AppResult},
    store::{EngineState, SharedState},
};

pub fn handle_doc_comments(
    state: &mut EngineState,
    req: CommentsRequest,
) -> AppResult<Vec<DocComment>> {
    if state
        .editor
        .as_ref()
        .is_none_or(|e| e.doc.id != req.document)
    {
        return Err(AppError::NotFound("文档已切换".into()));
    }
    state.db.comments(&req.document, req.action)
}
#[tauri::command]
pub fn doc_comments(
    state: tauri::State<'_, SharedState>,
    req: CommentsRequest,
) -> AppResult<Vec<DocComment>> {
    let mut state = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_comments(&mut state, req)
}
