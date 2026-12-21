//! 视口请求只含页面标识、可见集与屏幕变换。文档内容始终取自当前引擎。
use crate::{
    canvas::{self, CanvasRequest},
    engine::{
        layers,
        render::{self, RenderItem},
    },
    error::{AppError, AppResult},
    store::{EngineState, SharedState},
};
use std::collections::HashSet;

pub fn handle_native_canvas(
    state: &EngineState,
    req: &CanvasRequest,
) -> AppResult<Vec<RenderItem>> {
    if !(1..=4096).contains(&req.width)
        || !(1..=4096).contains(&req.height)
        || req.width * req.height > 8_388_608
        || !(0.001..=128.).contains(&req.scale)
        || !(-1e8..=1e8).contains(&req.left)
        || !(-1e8..=1e8).contains(&req.top)
        || req.ids.len() > 20000
    {
        return Err(AppError::InvalidInput("画布视口超出范围".into()));
    }
    let editor = state
        .editor
        .as_ref()
        .ok_or_else(|| AppError::NotFound(req.doc_id.clone()))?;
    let page = super::active_page(editor)?;
    if editor.doc.id != req.doc_id || page.id != req.page_id || editor.gesture.is_some() {
        return Err(AppError::InvalidInput("画布已变化".into()));
    }
    let ids: HashSet<_> = req.ids.iter().map(String::as_str).collect();
    let visible = page
        .elements
        .iter()
        .filter(|e| ids.contains(e.base().id.as_str()) && !layers::is_hidden(page, e));
    let items = render::render_elements(page, &state.fonts, visible);
    if items.len() != req.ids.len()
        || items
            .iter()
            .any(|item| item.href.is_some() || item.shadow.is_some() || item.pattern.is_some())
    {
        return Err(AppError::InvalidInput("当前内容需要 SVG 绘制".into()));
    }
    Ok(items)
}

pub fn prepare(state: &SharedState, req: &CanvasRequest) -> AppResult<Vec<RenderItem>> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_native_canvas(&guard, req)
}

#[tauri::command]
pub async fn native_canvas(
    state: tauri::State<'_, SharedState>,
    req: CanvasRequest,
) -> AppResult<tauri::ipc::Response> {
    let items = prepare(&state, &req)?;
    tauri::async_runtime::spawn_blocking(move || canvas::draw(req, items))
        .await
        .map_err(|e| AppError::Io(e.to_string()))?
        .map(tauri::ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{doc::handle_doc_new, edit::handle_element_insert};
    use serde_json::{from_value, json};

    fn example() -> (EngineState, CanvasRequest) {
        let mut state = EngineState::in_memory();
        let scene = handle_doc_new(&mut state, from_value(json!({})).unwrap()).unwrap();
        let mut ids = vec![];
        for x in [4, 20] {
            let inserted = handle_element_insert(
                &mut state,
                from_value(json!({
                    "shape":"rectangle","x":x,"y":4,"width":30,"height":24,"zoom":1,"exact":true
                }))
                .unwrap(),
            )
            .unwrap();
            ids.push(inserted.selection.unwrap().ids[0].clone());
        }
        (
            state,
            CanvasRequest {
                doc_id: scene.doc.id,
                page_id: scene.page.id,
                ids,
                width: 69,
                height: 45,
                left: 0.,
                top: 0.,
                scale: 1.,
            },
        )
    }

    #[test]
    fn request_keeps_page_order_rejects_stale_or_oversized_views() {
        let (state, mut req) = example();
        req.ids.reverse();
        let items = handle_native_canvas(&state, &req).unwrap();
        assert_eq!(items[0].id, req.ids[1]);
        req.ids.truncate(1);
        assert_eq!(
            handle_native_canvas(&state, &req).unwrap()[0].id,
            req.ids[0]
        );
        req.width = u32::MAX;
        assert!(handle_native_canvas(&state, &req).is_err());
        req.width = 66;
        req.scale = f64::NAN;
        assert!(handle_native_canvas(&state, &req).is_err());
        req.scale = 2.;
        req.page_id.push('x');
        assert!(handle_native_canvas(&state, &req).is_err());
        req.page_id.pop();
        req.doc_id.push('x');
        assert!(handle_native_canvas(&state, &req).is_err());
        req.doc_id.pop();
        req.ids.push("missing".into());
        assert!(handle_native_canvas(&state, &req).is_err());
    }

    #[test]
    #[ignore = "需要硬件 GPU"]
    fn hardware_canvas_draws_ordered_rgba_and_reuses_paths() {
        let (state, mut req) = example();
        let mut items = handle_native_canvas(&state, &req).unwrap();
        items[0].fill = Some("#ff0000".into());
        items[1].fill = Some("#0000ff".into());
        let at = |p: &[u8], x: usize| -> [u8; 4] {
            let n = (12 * 69 + x) * 4;
            p[n..n + 4].try_into().unwrap()
        };
        for offset in [0, 7] {
            req.left = offset as f64;
            let frame = canvas::draw(req.clone(), items.clone()).unwrap();
            assert_eq!(frame.len(), 69 * 45 * 4);
            assert_eq!(at(&frame, offset + 1), [0; 4]);
            assert_eq!(at(&frame, offset + 10), [255, 0, 0, 255]);
            assert_eq!(at(&frame, offset + 25), [0, 0, 255, 255]);
        }
        items[1].fill_opacity = 0.5;
        let frame = canvas::draw(req, items).unwrap();
        assert_eq!(at(&frame, 49)[2], 255);
        assert!(matches!(at(&frame, 49)[3], 127 | 128));
    }
}
