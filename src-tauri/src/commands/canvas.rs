//! 视口请求只含页面标识、可见集与屏幕变换。文档内容始终取自当前引擎。
use crate::{
    canvas::{self, CanvasRequest},
    engine::{geom::Bounds, render::RenderItem},
    error::{AppError, AppResult},
    store::{EngineState, SharedState},
};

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
    if editor.doc.id != req.doc_id || page.id != req.page_id {
        return Err(AppError::InvalidInput("画布已变化".into()));
    }
    let graph = editor.graph.borrow();
    if !graph.matches(page) {
        return Err(AppError::InvalidInput("场景已过期".into()));
    }
    let hits = if req.indexed.unwrap_or(false) {
        let b = Bounds::from_rect(
            -req.left / req.scale,
            -req.top / req.scale,
            req.width as f64 / req.scale,
            req.height as f64 / req.scale,
        );
        graph.query(b.expand(1. / req.scale))
    } else {
        let mut hits = req
            .ids
            .iter()
            .filter_map(|id| graph.get(id))
            .collect::<Vec<_>>();
        hits.sort_unstable_by_key(|e| e.0);
        hits.dedup_by_key(|e| e.0);
        if hits.len() != req.ids.len() {
            return Err(AppError::InvalidInput("图元已过期".into()));
        }
        hits
    };
    if hits.len() > 20000 {
        return Err(AppError::InvalidInput("视口图元过多".into()));
    }
    let items: Vec<_> = hits.into_iter().map(|(_, item)| item.clone()).collect();
    if items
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
                indexed: None,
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
    fn indexed_window_and_pick_follow_replacements_and_z_order() {
        let (mut state, mut req) = example();
        req.indexed = Some(true);
        req.ids.clear();
        let items = handle_native_canvas(&state, &req).unwrap();
        assert_eq!(items.len(), 2);
        let selected = state.editor.as_ref().unwrap().selection.clone();
        let hit = crate::commands::edit::handle_scene_hit(
            &mut state,
            from_value(json!({"x":26,"y":15,"zoom":1,"additive":false})).unwrap(),
        )
        .unwrap();
        assert_eq!(hit, Some(items[1].id.clone()));
        assert_eq!(state.editor.as_ref().unwrap().selection, selected);
        req.left = -1000.;
        assert!(handle_native_canvas(&state, &req).unwrap().is_empty());
        let mut moved = items[0].clone();
        moved.x += 1000.;
        moved.paint_bounds = Some(Bounds::from_rect(
            moved.x,
            moved.y,
            moved.width,
            moved.height,
        ));
        state
            .editor
            .as_ref()
            .unwrap()
            .graph
            .borrow_mut()
            .patch(std::slice::from_ref(&moved));
        assert_eq!(handle_native_canvas(&state, &req).unwrap(), vec![moved]);
        req.left = 0.;
        assert_eq!(handle_native_canvas(&state, &req).unwrap(), items[1..]);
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
