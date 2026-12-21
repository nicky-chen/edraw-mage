//! Windows 宿主只在 UI 线程上管理合成树。WebView2 保留焦点、命中和浮层。
use super::{unavailable, AppResult, CanvasRequest, Screen};
use std::{cell::RefCell, sync::Arc};
use tauri::WebviewWindow;
use windows::{
    core::Interface,
    Win32::{
        Foundation::HWND,
        Graphics::DirectComposition::{
            DCompositionCreateDevice2, IDCompositionDesktopDevice, IDCompositionTarget,
            IDCompositionVisual,
        },
    },
};

struct Layer {
    hwnd: HWND,
    screen: Screen,
    visual: IDCompositionVisual,
    _target: IDCompositionTarget,
    device: IDCompositionDesktopDevice,
}

thread_local! {
    static LAYER: RefCell<Option<Layer>> = const { RefCell::new(None) };
}

impl Layer {
    fn new(hwnd: HWND) -> AppResult<Self> {
        // SAFETY: HWND 来自当前主窗口，非 IPC 参数。false 让目标位于 WebView2 子窗口下方。
        // 交换链由 wgpu 创建，DirectComposition 不创建自己的 DXGI 绘图表面。
        unsafe {
            let device: IDCompositionDesktopDevice =
                DCompositionCreateDevice2(None).map_err(unavailable)?;
            let target = device
                .CreateTargetForHwnd(hwnd, false)
                .map_err(unavailable)?;
            let visual: IDCompositionVisual = device
                .CreateVisual()
                .map_err(unavailable)?
                .cast()
                .map_err(unavailable)?;
            target.SetRoot(&visual).map_err(unavailable)?;
            // wgpu 持有额外 COM 引用，渲染线程不借用 UI 线程上的 Rust 对象。
            let surface = super::instance()
                .create_surface_unsafe(wgpu::SurfaceTargetUnsafe::CompositionVisual(
                    visual.as_raw(),
                ))
                .map_err(unavailable)?;
            Ok(Self {
                hwnd,
                screen: Arc::new(surface),
                visual,
                _target: target,
                device,
            })
        }
    }
}

async fn on_ui<R: tauri::Runtime, T: Send + 'static>(
    window: &WebviewWindow<R>,
    action: impl FnOnce(&WebviewWindow<R>, HWND, &mut Option<Layer>) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let win = window.clone();
    window
        .run_on_main_thread(move || {
            let result = win.hwnd().map_err(unavailable).and_then(|handle| {
                LAYER.with_borrow_mut(|slot| action(&win, HWND(handle.0), slot))
            });
            let _ = tx.send(result);
        })
        .map_err(unavailable)?;
    rx.await.map_err(unavailable)?
}

pub async fn attach<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    req: &CanvasRequest,
) -> AppResult<Option<Screen>> {
    let Some(place) = req.surface.clone() else {
        return Ok(None);
    };
    on_ui(window, move |win, hwnd, slot| {
        if slot.as_ref().is_none_or(|layer| layer.hwnd != hwnd) {
            let layer = Layer::new(hwnd)?;
            win.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)))
                .map_err(unavailable)?;
            *slot = Some(layer);
        }
        let layer = slot.as_ref().unwrap();
        // SAFETY: 合成对象在当前 UI 线程创建且被 Layer 持有。DPR 含 WebView 缩放。
        unsafe {
            layer
                .visual
                .SetOffsetX2((place.x * place.dpr).round() as f32)
                .map_err(unavailable)?;
            layer
                .visual
                .SetOffsetY2((place.y * place.dpr).round() as f32)
                .map_err(unavailable)?;
        }
        Ok(Some(layer.screen.clone()))
    })
    .await
}

/// configure 会把新交换链写入 visual，必须在绘制之后提交，否则首帧或调整尺寸后为空。
pub async fn commit<R: tauri::Runtime>(window: &WebviewWindow<R>, screen: Screen) -> AppResult<()> {
    on_ui(window, move |_, hwnd, slot| {
        let layer = slot
            .as_ref()
            .filter(|layer| layer.hwnd == hwnd && Arc::ptr_eq(&layer.screen, &screen))
            .ok_or_else(|| unavailable("窗口合成目标已改变"))?;
        // SAFETY: 来自同一窗口且仍有效的合成设备。
        unsafe { layer.device.Commit() }.map_err(unavailable)
    })
    .await
}
