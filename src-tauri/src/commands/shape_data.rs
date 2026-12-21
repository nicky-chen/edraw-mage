use super::{
    active_page, commit_autosave, commit_change_as, edit::abandon_gesture, editor_of_mut,
    scene_snapshot,
};
use crate::{
    engine::{
        dto::SceneDto,
        history_kind::HistoryKind,
        layers, ops,
        protection::base_mut,
        shape_data::{self, ShapeProperty},
    },
    error::{AppError, AppResult},
    store::{EngineState, SharedState},
};
use serde::Deserialize;
use ts_rs::TS;

#[derive(Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ShapeDataRequest.ts")]
pub struct ShapeDataRequest {
    id: String,
    fields: Vec<ShapeProperty>,
    zoom: f64,
}

pub fn handle_shape_data_set(
    state: &mut EngineState,
    req: ShapeDataRequest,
) -> AppResult<SceneDto> {
    shape_data::validate(&req.fields)?;
    let editor = editor_of_mut(state)?;
    abandon_gesture(editor);
    let page = active_page(editor)?;
    let item = page
        .elements
        .iter()
        .find(|e| e.base().id == req.id)
        .ok_or(AppError::NotFound(req.id))?;
    if !layers::is_hidden(page, item)
        && !layers::is_locked(page, item)
        && item.base().properties.as_deref().unwrap_or_default() != req.fields
    {
        let mut edited = item.clone();
        base_mut(&mut edited).properties = (!req.fields.is_empty()).then_some(req.fields);
        let change = ops::update_elements(page, &[edited])?;
        commit_change_as(editor, change, None, HistoryKind::ShapeData)?;
        commit_autosave(state)?;
    }
    scene_snapshot(state, req.zoom)
}

#[tauri::command]
pub fn shape_data_set(
    state: tauri::State<'_, SharedState>,
    req: ShapeDataRequest,
) -> AppResult<SceneDto> {
    let mut state = state.lock().map_err(|_| AppError::StateLock)?;
    handle_shape_data_set(&mut state, req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{
        doc::{handle_doc_new, handle_doc_restore},
        edit::{handle_element_insert, handle_redo, handle_undo},
    };
    use crate::engine::dto::{NewDocRequest, SceneRequest};
    use serde_json::json;
    #[test]
    fn one_step_undo_and_autosave() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let scene=handle_element_insert(&mut state,serde_json::from_value(json!({"shape":"rectangle","x":50.0,"y":60.0,"width":50.0,"height":50.0,"zoom":1.0})).unwrap()).unwrap();
        let id = &scene.items[0].id;
        let thumbnail = |id: &str| {
            crate::commands::export::handle_export_svg(
                &state,
                crate::engine::dto::ExportSvgRequest {
                    thumbnail: Some(id.into()),
                    ..Default::default()
                },
            )
        };
        let svg = String::from_utf8(thumbnail(id).unwrap()).unwrap();
        assert!(svg.contains(r#"width="128" height="80""#) && svg.contains("<path"));
        assert!(thumbnail("missing").is_err());
        assert!(scene.items[0].properties.is_none());
        let req = || {
            serde_json::from_value(json!({"id":id,"fields":[{"name":"cost","value":"12.25","kind":"number","unit":"USD","decimals":2,"choices":[],"grouping":false,"format":"currency","prompt":""}],"zoom":1.0})).unwrap()
        };
        let edit = handle_shape_data_set(&mut state, req()).unwrap();
        let fields = edit.items[0].properties.as_ref().unwrap();
        assert_eq!(fields[0].value, "12.25");
        handle_shape_data_set(&mut state, req()).unwrap();
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert!(undo.items[0].properties.is_none());
        let redo = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(redo.items[0].properties.as_ref(), Some(fields));
        let mut invalid: ShapeDataRequest = req();
        invalid.fields[0].value = "NaN".into();
        assert!(handle_shape_data_set(&mut state, invalid).is_err());
        let reopened = handle_doc_restore(&mut state).unwrap().unwrap();
        assert_eq!(reopened.items[0].properties.as_ref(), Some(fields));
        let mut clear: ShapeDataRequest = req();
        clear.fields.clear();
        let empty = handle_shape_data_set(&mut state, clear).unwrap();
        assert!(serde_json::to_value(&empty.items[0])
            .unwrap()
            .get("properties")
            .is_none());
    }
}
