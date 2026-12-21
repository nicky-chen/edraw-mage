//! 只在 AppKit 主线程变更图层树。WebView 保留菜单、浮窗和输入焦点，Metal 层在其下。
use super::{unavailable, AppResult, CanvasRequest, Screen};
use objc2::rc::Retained;
use objc2_app_kit::NSView;
use objc2_foundation::{NSPoint, NSRect, NSSize};
use objc2_quartz_core::{CAMetalLayer, CATransaction};
use std::{cell::RefCell, sync::Arc};
use tauri::WebviewWindow;

struct Layer {
    metal: Retained<CAMetalLayer>,
    screen: Screen,
}
thread_local! {static LAYER:RefCell<Option<Layer>>=const{RefCell::new(None)};}

pub async fn attach<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    req: &CanvasRequest,
) -> AppResult<Option<Screen>> {
    let Some(place) = req.surface.clone() else {
        return Ok(None);
    };
    let (w, h) = (req.width as f64 / place.dpr, req.height as f64 / place.dpr);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let win = window.clone();
    window
        .with_webview(move |view| {
            let result = LAYER.with_borrow_mut(|slot| -> AppResult<Screen> {
                // SAFETY: with_webview 在主线程提供本次回调内有效的 WKWebView，继承自 NSView。
                let web = unsafe { &*view.inner().cast::<NSView>() };
                let host =
                    unsafe { web.superview() }.ok_or_else(|| unavailable("未找到宿主视图"))?;
                host.setWantsLayer(true);
                let parent = host.layer().ok_or_else(|| unavailable("未找到宿主图层"))?;
                if slot
                    .as_ref()
                    .is_none_or(|l| l.metal.superlayer().as_deref() != Some(&*parent))
                {
                    win.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)))
                        .map_err(unavailable)?;
                    let metal = CAMetalLayer::new();
                    metal.setOpaque(true);
                    // SAFETY: 创建时由 Retained 持有，wgpu 的 Metal 后端另行 retain 该图层。
                    // 只有生成的 Surface 送到渲染线程，IPC 不接受任何指针或窗口句柄。
                    let surface = unsafe {
                        super::instance().create_surface_unsafe(
                            wgpu::SurfaceTargetUnsafe::CoreAnimationLayer(
                                Retained::as_ptr(&metal).cast_mut().cast(),
                            ),
                        )
                    }
                    .map_err(unavailable)?;
                    parent.insertSublayer_atIndex(&metal, 0);
                    if let Some(old) = slot.replace(Layer {
                        metal,
                        screen: Arc::new(surface),
                    }) {
                        old.metal.removeFromSuperlayer();
                    }
                }
                let layer = slot.as_ref().unwrap();
                let web_frame = web.frame();
                let y = if host.isFlipped() {
                    place.y
                } else {
                    web_frame.size.height - place.y - h
                };
                let rect = NSRect::new(
                    NSPoint::new(web_frame.origin.x + place.x, web_frame.origin.y + y),
                    NSSize::new(w, h),
                );
                CATransaction::begin();
                CATransaction::setDisableActions(true);
                layer.metal.setContentsScale(place.dpr);
                layer.metal.setFrame(rect);
                CATransaction::commit();
                Ok(layer.screen.clone())
            });
            let _ = tx.send(result);
        })
        .map_err(unavailable)?;
    rx.await.map_err(unavailable)?.map(Some)
}
