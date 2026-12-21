//! 钢笔和锚点工具共用无副作用的预览，只在落笔或结束拖动时提交。
use crate::commands::{active_page, commit_autosave, commit_change, editor_of_mut};
use crate::engine::{
    layers,
    model::{Element, FillKind},
    ops,
    path_edit::{self, PathOp, PathPreview},
    ports,
    shapes::{self, Geometry},
};
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};
use tauri::State;

#[derive(serde::Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PathEditRequest.ts")]
pub struct PathEditRequest {
    pub page_id: String,
    pub id: Option<String>,
    pub op: PathOp,
    pub commit: bool,
}

pub fn handle_path_edit(state: &mut EngineState, req: PathEditRequest) -> AppResult<PathPreview> {
    let defaults = state.settings.shape.clone();
    let editor = editor_of_mut(state)?;
    let page = active_page(editor)?;
    if page.id != req.page_id {
        return Err(AppError::InvalidInput("页面已切换".into()));
    }
    let shape = if let Some(id) = req.id.as_deref() {
        match ports::find_element(page, id) {
            Some(el @ Element::Shape(s))
                if !layers::is_locked(page, el)
                    && !layers::is_hidden(page, el)
                    && s.base.protection.is_empty()
                    && s.base.group_id.is_none()
                    && s.stencil.is_none()
                    && shapes::shape_details(Geometry::of(s), s.base.width, s.base.height)
                        .is_empty() =>
            {
                Some(s)
            }
            _ => return Err(AppError::InvalidInput("此图形不支持锚点编辑".into())),
        }
    } else {
        None
    };
    let (preview, result) = path_edit::plan(shape, &req.op, req.commit)?;
    if let Some(mut next) = result {
        let id = next.base.id.clone();
        let change = if shape.is_none() {
            if next.style.fill.kind != FillKind::None {
                next.style.fill.color = Some(defaults.fill_color);
            }
            next.style.stroke.color = defaults.stroke_color;
            let mut item = Element::Shape(next);
            layers::assign_target(page, &mut item);
            ops::insert_elements(page, &[item])
        } else {
            ops::update_elements(page, &[Element::Shape(next)])?
        };
        commit_change(editor, change, None)?;
        editor.selection = vec![id];
        commit_autosave(state)?;
    }
    Ok(preview)
}

#[tauri::command]
pub fn path_edit(state: State<'_, SharedState>, req: PathEditRequest) -> AppResult<PathPreview> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_path_edit(&mut guard, req)
}
