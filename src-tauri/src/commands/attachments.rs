use crate::{
    commands::{active_page, commit_autosave, commit_change, editor_of_mut, scene_snapshot},
    database::AssetRecord,
    engine::{
        attachment::{self, Attachment},
        dto::SceneDto,
        model::new_id,
        ops,
        protection::base_mut,
    },
    error::{AppError, AppResult},
    store::{EngineState, SharedState},
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use ts_rs::TS;

#[derive(Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/AttachmentInput.ts")]
pub struct AttachmentInput {
    name: String,
    file_name: String,
    #[ts(optional)]
    asset_id: Option<String>,
    #[ts(optional)]
    data: Option<String>,
}
#[derive(Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/AttachmentsRequest.ts"
)]
pub struct AttachmentsRequest {
    id: String,
    files: Vec<AttachmentInput>,
    zoom: f64,
}
pub fn handle_element_attachments_set(
    state: &mut EngineState,
    req: AttachmentsRequest,
) -> AppResult<SceneDto> {
    // 只读查看：附件字节在提交之前就写进资源表，这里得先挡——静默返回场景，文档与资源表都不动
    if state.editor.as_ref().is_some_and(|editor| editor.read_only) {
        return scene_snapshot(state, req.zoom);
    }
    let page = active_page(editor_of_mut(state)?)?.clone();
    let mut element = page
        .elements
        .iter()
        .find(|e| e.base().id == req.id)
        .cloned()
        .ok_or(AppError::NotFound(req.id))?;
    if !crate::engine::layers::allows_edit(&page, &element) {
        return scene_snapshot(state, req.zoom);
    }
    let old = element.base().attachments.as_deref().unwrap_or_default();
    let invalid = || AppError::InvalidInput("附件无效或超过容量限制".into());
    if req.files.len() > attachment::MAX_FILES {
        return Err(invalid());
    }
    let mut records = Vec::new();
    let mut files = Vec::new();
    let mut left = attachment::MAX_BYTES;
    for input in req.files {
        let (asset_id, size) = match (input.asset_id, input.data) {
            (Some(id), None) => {
                let known = old
                    .iter()
                    .find(|f| f.asset_id == id && f.file_name == input.file_name)
                    .ok_or_else(invalid)?;
                (id, known.size)
            }
            (None, Some(data)) if data.len() <= left.div_ceil(3) * 4 => {
                let data = STANDARD.decode(data).map_err(|_| invalid())?;
                let size = data.len() as u32;
                let id = new_id();
                records.push(AssetRecord {
                    id: id.clone(),
                    mime: attachment::MIME.into(),
                    data,
                    width: 0,
                    height: 0,
                });
                (id, size)
            }
            _ => return Err(invalid()),
        };
        left = left.checked_sub(size as usize).ok_or_else(invalid)?;
        files.push(Attachment {
            name: input.name.trim().to_owned(),
            file_name: input.file_name,
            asset_id,
            size,
        });
    }
    attachment::validate(&files)?;
    if old != files {
        base_mut(&mut element).attachments = (!files.is_empty()).then_some(files);
        let change = ops::update_elements(&page, &[element])?;
        state.db.insert_attachments(&records)?;
        commit_change(editor_of_mut(state)?, change, None)?;
        commit_autosave(state)?;
    }
    scene_snapshot(state, req.zoom)
}

#[tauri::command]
pub fn element_attachments_set(
    state: tauri::State<'_, SharedState>,
    req: AttachmentsRequest,
) -> AppResult<SceneDto> {
    let mut state = state.lock().map_err(|_| AppError::StateLock)?;
    handle_element_attachments_set(&mut state, req)
}
