use crate::commands::{active_page, commit_autosave, commit_change, editor_of_mut};
use crate::engine::{
    layers,
    model::Element,
    ops, ports,
    symbol_sheet::{self, SymbolSheet},
};
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};
use tauri::State;
#[derive(serde::Deserialize, ts_rs::TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SymbolSheetRequest.ts"
)]
pub struct SymbolSheetRequest {
    pub page_id: String,
    pub id: String,
    pub edit: Option<(String, String)>,
}

pub fn handle_symbol_sheet(
    state: &mut EngineState,
    req: SymbolSheetRequest,
) -> AppResult<SymbolSheet> {
    let editor = editor_of_mut(state)?;
    let page = active_page(editor)?;
    let invalid = || AppError::InvalidInput("请选择单个图形".into());
    if page.id != req.page_id {
        return Err(invalid());
    }
    let Some(el @ Element::Shape(shape)) = ports::find_element(page, &req.id) else {
        return Err(invalid());
    };
    if layers::is_hidden(page, el) {
        return Err(invalid());
    }
    let editable = !layers::is_locked(page, el)
        && shape.base.protection.is_empty()
        && shape.base.group_id.is_none();
    let Some((key, raw)) = req.edit else {
        return Ok(symbol_sheet::read_page(page, shape, editable));
    };
    if !editable || editor.selection.as_slice() != [req.id] {
        return Err(invalid());
    }
    let next = symbol_sheet::edit(page, &shape.base.id, &key, &raw)?;
    let Some(Element::Shape(updated)) = ports::find_element(&next, &shape.base.id) else {
        return Err(invalid());
    };
    let result = symbol_sheet::read_page(&next, updated, true);
    let changes = ops::diff_elements(&page.id, &page.elements, &next.elements);
    if !changes.is_empty() {
        commit_change(editor, changes, None)?;
        commit_autosave(state)?;
    }
    Ok(result)
}
#[tauri::command]
pub fn symbol_sheet(
    state: State<'_, SharedState>,
    req: SymbolSheetRequest,
) -> AppResult<SymbolSheet> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_symbol_sheet(&mut guard, req)
}
