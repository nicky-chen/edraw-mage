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
        || req.overlay.is_some_and(|d| !(0.5..=8.).contains(&d))
        || req.surface.as_ref().is_some_and(|p| {
            !(0.5..=8.).contains(&p.dpr)
                || !(-1e5..=1e5).contains(&p.x)
                || !(-1e5..=1e5).contains(&p.y)
                || p.grid
                    .is_some_and(|g| g.iter().any(|n| !(0.001..=1e6).contains(n)))
        })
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
    Ok(items)
}

pub fn prepare(state: &SharedState, req: &CanvasRequest) -> AppResult<canvas::Batch> {
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex, Weak},
    };
    // 资源 ID 不可变。仅可见帧持有强引用，离屏后释放解码缓存与原始字节。
    static CACHE: Mutex<Option<HashMap<String, Weak<crate::database::AssetRecord>>>> =
        Mutex::new(None);
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    let mut items = handle_native_canvas(&guard, req)?;
    if let Some(id) = &req.editing {
        if let Some(item) = items.iter_mut().find(|i| &i.id == id) {
            item.text.clear();
        }
    }
    let mut assets = HashMap::new();
    let mut lock = CACHE.lock().map_err(|_| AppError::StateLock)?;
    let cache = lock.get_or_insert_with(HashMap::new);
    cache.retain(|_, v| v.strong_count() > 0);
    for href in items.iter().flat_map(|i| {
        i.href.clone().into_iter().chain(
            i.image_fill
                .as_ref()
                .map(|pic| crate::engine::render::asset_href(&pic.asset_id)),
        )
    }) {
        let Some(id) = href.strip_prefix("asset:") else {
            return Err(AppError::InvalidInput("图片引用无效".into()));
        };
        let record = if let Some(a) = cache.get(id).and_then(Weak::upgrade) {
            a
        } else {
            let a = Arc::new(
                guard
                    .db
                    .load_asset(id)?
                    .ok_or_else(|| AppError::NotFound(id.into()))?,
            );
            cache.insert(id.into(), Arc::downgrade(&a));
            a
        };
        assets.insert(href, record);
    }
    let editor = guard.editor.as_ref().unwrap();
    let graph = editor.graph.borrow();
    let page = super::active_page(editor)?;
    Ok(canvas::Batch {
        items,
        assets,
        page_size: Some(page.size),
        background: page.background.clone(),
        corners: graph.corners,
        marquee: graph.marquee,
    })
}

#[tauri::command]
pub async fn native_canvas<R: tauri::Runtime>(
    #[allow(unused_variables)] window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, SharedState>,
    req: CanvasRequest,
) -> AppResult<tauri::ipc::Response> {
    let items = prepare(&state, &req)?;
    #[cfg(target_os = "macos")]
    let screen = canvas::metal::attach(&window, &req).await?;
    #[cfg(windows)]
    let screen = canvas::composition::attach(&window, &req).await?;
    #[cfg(not(any(target_os = "macos", windows)))]
    let screen = None;
    #[cfg(windows)]
    let pending = screen.clone();
    let pixels = tauri::async_runtime::spawn_blocking(move || canvas::render(req, items, screen))
        .await
        .map_err(|e| AppError::Io(e.to_string()))??;
    #[cfg(windows)]
    if let Some(surface) = pending {
        canvas::composition::commit(&window, surface).await?;
    }
    Ok(tauri::ipc::Response::new(pixels))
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
                surface: None,
                overlay: None,
                editing: None,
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
    #[ignore = "需要硬件 GPU 和中英文字体"]
    fn hardware_text_follows_viewport_and_layer_order() {
        use crate::engine::{model::TextStyle, render::TextLine};
        let (state, mut req) = example();
        let mut item = handle_native_canvas(&state, &req).unwrap().remove(0);
        req.width = 240;
        req.height = 112;
        item.fill = None;
        item.stroke_width = 0.;
        item.text = vec![TextLine {
            content: "A订单42".into(),
            x: 2.,
            y: 12.,
            width: 60.,
            baseline_shift: 0.,
            highlight: None,
            rotation: None,
            style: TextStyle {
                font_family: "Arial".into(),
                font_size: 12.,
                ..Default::default()
            },
        }];
        let render = |req: &CanvasRequest, items| {
            canvas::draw(
                req.clone(),
                canvas::Batch {
                    items,
                    ..Default::default()
                },
            )
            .unwrap()
        };
        for (scale, bold, italic, angle) in [
            (1., false, false, None),
            (1.625, false, false, None),
            (2., true, true, Some(12.)),
        ] {
            req.scale = scale;
            req.left = 0.;
            req.top = 0.;
            item.text[0].style.bold = bold;
            item.text[0].style.italic = italic;
            item.text[0].rotation = angle;
            let first = render(&req, vec![item.clone()]);
            let ink = |pixels: &[u8]| {
                pixels
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .enumerate()
                    .filter(|(_, p)| p[3] > 96)
                    .map(|(n, _)| n)
                    .collect::<Vec<_>>()
            };
            let original = ink(&first);
            assert!(original.len() > 45);
            req.left = 13.;
            req.top = 9.;
            let moved = render(&req, vec![item.clone()]);
            let shifted = ink(&moved);
            assert_eq!(shifted[0], original[0] + 9 * 240 + 13);
            assert!(shifted.len().abs_diff(original.len()) < 5);
        }
        let mut cover = item.clone();
        cover.id.push_str("-cover");
        cover.text.clear();
        cover.path = Some("M0 0H100V50H0Z".into());
        cover.fill = Some("#ffffff".into());
        let covered = render(&req, vec![item, cover]);
        assert!(covered
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| p[3] == 0 || p[..3] == [255; 3]));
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
            let frame = canvas::draw(
                req.clone(),
                canvas::Batch {
                    items: items.clone(),
                    ..Default::default()
                },
            )
            .unwrap();
            assert_eq!(frame.len(), 69 * 45 * 4);
            assert_eq!(at(&frame, offset + 1), [0; 4]);
            assert_eq!(at(&frame, offset + 10), [255, 0, 0, 255]);
            assert_eq!(at(&frame, offset + 25), [0, 0, 255, 255]);
        }
        items[1].fill_opacity = 0.5;
        let frame = canvas::draw(
            req,
            canvas::Batch {
                items,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(at(&frame, 49)[2], 255);
        assert!(matches!(at(&frame, 49)[3], 127 | 128));
    }

    #[test]
    #[ignore = "需要硬件 GPU"]
    fn hardware_brushes_shadow_and_asset_pixels() {
        use crate::engine::{
            fill_tiles,
            model::{FillKind, Shadow, ShadowKind, TileStyle},
            render::LinearGradient,
        };
        let (state, req) = example();
        let mut i = handle_native_canvas(&state, &req).unwrap().remove(0);
        let render = |i: &RenderItem, assets| {
            canvas::draw(
                req.clone(),
                canvas::Batch {
                    items: vec![i.clone()],
                    assets,
                    ..Default::default()
                },
            )
            .unwrap()
        };
        let px = |bytes: &[u8], x: usize| -> [u8; 4] {
            let n = (12 * 69 + x) * 4;
            bytes[n..n + 4].try_into().unwrap()
        };
        i.gradient = Some(LinearGradient {
            from: "#ff0000".into(),
            to: "#0000ff".into(),
            angle: 0.,
            x1: 0.,
            y1: 0.,
            x2: 30.,
            y2: 0.,
        });
        i.shadow = Some(Shadow {
            size: None,
            color: "#000000".into(),
            opacity: 0.8,
            offset_x: 9.,
            offset_y: 0.,
            blur: 2.,
            shadow_kind: ShadowKind::Outer,
        });
        let pixels = render(&i, Default::default());
        assert!(px(&pixels, 8)[0] > 200 && px(&pixels, 30)[2] > 200 && px(&pixels, 38)[3] > 100);
        let original = i.shadow.clone();
        i.shadow.as_mut().unwrap().opacity = 0.;
        let cleared = render(&i, Default::default());
        assert_eq!(px(&cleared, 38)[3], 0);
        i.shadow = original;
        i.x += 3.;
        let moved = render(&i, Default::default());
        assert_eq!(px(&moved, 41), px(&pixels, 38));
        i.x -= 3.;
        i.gradient = None;
        i.shadow = None;
        i.pattern = Some(fill_tiles::paint(
            FillKind::Pattern,
            TileStyle::Vertical,
            "#000000",
            "#ffffff",
        ));
        let pixels = render(&i, Default::default());
        assert!(
            (6..32).any(|x| px(&pixels, x)[0] < 200) && (6..32).any(|x| px(&pixels, x)[0] > 240)
        );
        let tile = i.pattern.as_mut().unwrap();
        tile.background = "#ff0000".into();
        tile.foreground = "#ff0000".into();
        let changed = render(&i, Default::default());
        assert_eq!(px(&changed, 18), [255, 0, 0, 255]);
        i.pattern = None;
        i.fill = None;
        i.href = Some("asset:fixture".into());
        let asset=crate::database::AssetRecord{id:"fixture".into(),mime:"image/svg+xml".into(),width:4,height:4,data:br#"<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="lime"/></svg>"#.to_vec()};
        let pixels = render(
            &i,
            std::collections::HashMap::from([("asset:fixture".into(), std::sync::Arc::new(asset))]),
        );
        assert_eq!(px(&pixels, 18), [0, 255, 0, 255]);
    }
}

#[cfg(test)]
#[path = "canvas_scale.rs"]
mod scale;
