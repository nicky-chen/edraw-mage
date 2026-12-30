//! macOS 程序坞里应用图标的启动动效。
//!
//! 启动时把自家图标左右回摆收正（歪向 −14°，以 10°、−6.5°、3.5° 回摆，1 秒停稳），播完交还给系统图标。
//! Tauri 的窗口 `set_icon` 改的是窗口自己的图标（标题栏的代理图标），程序坞认的是 `NSApplication` 的
//! 应用图标，所以这里直接走 AppKit：帧在后台线程用 `image` 预先转好、编成 PNG，再逐帧回到主线程换上去
//! （AppKit 只能在主线程碰）。
//! 「减少动态效果」开着、或冒烟驾驭（`EDRAW_DESKTOP_SMOKE`）时不播；非 macOS 平台上是空操作。
//! 窗口里启动壳的动效（弹出、宝石闪光、呼吸）在 `index.html`，两处各管各的。

/// 与窗口里的启动壳对齐：图标在窗口里弹出收尾（0.72 秒）时，程序坞里的开始回摆。
#[cfg(any(target_os = "macos", test))]
const START_DELAY: std::time::Duration = std::time::Duration::from_millis(720);
/// 30fps、31 帧：正好 1 秒。
#[cfg(any(target_os = "macos", test))]
const FRAME_INTERVAL: std::time::Duration = std::time::Duration::from_millis(33);
#[cfg(any(target_os = "macos", test))]
const FRAME_COUNT: usize = 31;

#[cfg(target_os = "macos")]
pub fn start(app: tauri::AppHandle) {
    use std::thread;
    use std::time::Instant;

    if std::env::var_os("EDRAW_DESKTOP_SMOKE").is_some() {
        return;
    }
    let started = Instant::now();
    // 问「减少动态效果」要在主线程；问完再开后台线程转帧
    let player = app.clone();
    if let Err(err) = app.run_on_main_thread(move || {
        if prefers_reduced_motion() {
            return;
        }
        if let Err(err) = thread::Builder::new()
            .name("dock-icon".into())
            .spawn(move || play(player, started))
        {
            eprintln!("dock icon animation: {err}");
        }
    }) {
        eprintln!("dock icon animation: {err}");
    }
}

#[cfg(not(target_os = "macos"))]
pub fn start(_app: tauri::AppHandle) {}

#[cfg(target_os = "macos")]
fn play(app: tauri::AppHandle, started: std::time::Instant) {
    use std::thread;
    use std::time::Instant;

    let base = base_image();
    let frames: Vec<Vec<u8>> = (0..FRAME_COUNT)
        .map(|i| encode_png(frame(&base, i as f32 / (FRAME_COUNT - 1) as f32)))
        .collect();
    let start_at = started + START_DELAY;
    let now = Instant::now();
    if start_at > now {
        thread::sleep(start_at - now);
    }
    for png in frames {
        if app
            .run_on_main_thread(move || set_application_icon(Some(png.as_slice())))
            .is_err()
        {
            return;
        }
        thread::sleep(FRAME_INTERVAL);
    }
    // 播完交还给系统：传 nil 回到包里的图标
    let _ = app.run_on_main_thread(|| set_application_icon(None));
}

#[cfg(target_os = "macos")]
fn prefers_reduced_motion() -> bool {
    use objc2::msg_send;
    use objc2_app_kit::NSWorkspace;

    // objc2-app-kit 0.3 还没给这个方法生成绑定，直接发消息
    let workspace = NSWorkspace::sharedWorkspace();
    unsafe { msg_send![&*workspace, accessibilityDisplayShouldReduceMotion] }
}

#[cfg(target_os = "macos")]
fn set_application_icon(png: Option<&[u8]>) {
    use objc2::AnyThread;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::{MainThreadMarker, NSData, NSSize};

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let image = png.map(|png| {
        let data = NSData::with_bytes(png);
        let image =
            NSImage::initWithData(NSImage::alloc(), &data).expect("embedded icon frame decodes");
        image.setSize(NSSize::new(ICON_SIZE as f64, ICON_SIZE as f64));
        image
    });
    unsafe { NSApplication::sharedApplication(mtm).setApplicationIconImage(image.as_deref()) };
}

/// 帧的边长（像素）：程序坞里的图标最大 128pt，Retina 下就是 256 像素。
#[cfg(any(target_os = "macos", test))]
const ICON_SIZE: u32 = 256;

#[cfg(any(target_os = "macos", test))]
fn base_image() -> image::RgbaImage {
    image::load_from_memory(include_bytes!("../icons/128x128@2x.png"))
        .expect("embedded dock icon decodes")
        .to_rgba8()
}

/// 回摆的角度曲线（度）：`progress` 从 0 到 1 对应起步到停稳。
/// 节点与正弦式缓动同窗口启动壳早先的那条 CSS 曲线一致：0 → −14° → 10° → −6.5° → 3.5° → 0。
#[cfg(any(target_os = "macos", test))]
fn wobble_angle(progress: f32) -> f32 {
    const KEYS: [(f32, f32); 6] = [
        (0.0, 0.0),
        (0.18, -14.0),
        (0.40, 10.0),
        (0.60, -6.5),
        (0.78, 3.5),
        (1.0, 0.0),
    ];
    let p = progress.clamp(0.0, 1.0);
    let ((t0, a0), (t1, a1)) = KEYS
        .windows(2)
        .find(|pair| p <= pair[1].0)
        .map(|pair| (pair[0], pair[1]))
        .unwrap_or((KEYS[4], KEYS[5]));
    let eased = 0.5 - 0.5 * (std::f32::consts::PI * (p - t0) / (t1 - t0)).cos();
    a0 + (a1 - a0) * eased
}

/// 回摆曲线上 `progress` 处的一帧：把底图绕中心转过该处的角度，居中贴回同样大小的透明画布。
/// `image` 0.25 只剩 90° 整数倍的旋转，自由角度这里自己采样：目标像素反查到源图的位置、双线性插值；
/// 先预乘再插值，透明处的颜色不参与，边缘不会发黑。
#[cfg(any(target_os = "macos", test))]
fn frame(base: &image::RgbaImage, progress: f32) -> image::RgbaImage {
    use image::{Rgba, RgbaImage};

    let theta = wobble_angle(progress).to_radians();
    if theta == 0.0 {
        return base.clone();
    }
    let (width, height) = base.dimensions();
    let (cx, cy) = ((width - 1) as f32 / 2.0, (height - 1) as f32 / 2.0);
    let (sin, cos) = theta.sin_cos();
    let premultiplied: Vec<[f32; 4]> = base
        .pixels()
        .map(|p| {
            let a = p[3] as f32 / 255.0;
            [p[0] as f32 * a, p[1] as f32 * a, p[2] as f32 * a, a]
        })
        .collect();
    let sample = |x: i32, y: i32| -> [f32; 4] {
        if x < 0 || y < 0 || x >= width as i32 || y >= height as i32 {
            [0.0; 4]
        } else {
            premultiplied[y as usize * width as usize + x as usize]
        }
    };
    RgbaImage::from_fn(width, height, |x, y| {
        // 角度的正方向与 CSS 一致（屏幕上顺时针）：目标像素逆着摆动的方向转回源图
        let (dx, dy) = (x as f32 - cx, y as f32 - cy);
        let (sx, sy) = (cx + cos * dx + sin * dy, cy - sin * dx + cos * dy);
        let (x0, y0) = (sx.floor(), sy.floor());
        let (fx, fy) = (sx - x0, sy - y0);
        let (x0, y0) = (x0 as i32, y0 as i32);
        let corners = [
            ((1.0 - fx) * (1.0 - fy), x0, y0),
            (fx * (1.0 - fy), x0 + 1, y0),
            ((1.0 - fx) * fy, x0, y0 + 1),
            (fx * fy, x0 + 1, y0 + 1),
        ];
        let mut out = [0.0f32; 4];
        for (weight, px, py) in corners {
            let s = sample(px, py);
            for k in 0..4 {
                out[k] += weight * s[k];
            }
        }
        if out[3] <= f32::EPSILON {
            return Rgba([0, 0, 0, 0]);
        }
        let channel = |v: f32| (v / out[3]).round().clamp(0.0, 255.0) as u8;
        Rgba([
            channel(out[0]),
            channel(out[1]),
            channel(out[2]),
            (out[3] * 255.0).round().clamp(0.0, 255.0) as u8,
        ])
    })
}

#[cfg(any(target_os = "macos", test))]
fn encode_png(frame: image::RgbaImage) -> Vec<u8> {
    use std::io::Cursor;

    let mut png = Vec::new();
    image::DynamicImage::ImageRgba8(frame)
        .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
        .expect("png encodes");
    png
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_angle_curve_passes_through_the_damped_swing_keyframes() {
        let close = |a: f32, b: f32| (a - b).abs() < 0.01;
        assert!(close(wobble_angle(0.0), 0.0));
        assert!(close(wobble_angle(0.18), -14.0));
        assert!(close(wobble_angle(0.40), 10.0));
        assert!(close(wobble_angle(0.60), -6.5));
        assert!(close(wobble_angle(0.78), 3.5));
        assert!(close(wobble_angle(1.0), 0.0));
        // 两端之外不外推；幅度不超过最大的一摆
        assert!(close(wobble_angle(-1.0), 0.0));
        assert!(close(wobble_angle(2.0), 0.0));
        for i in 0..=1000 {
            assert!(wobble_angle(i as f32 / 1000.0).abs() <= 14.0 + 0.01);
        }
        // 每段内部正弦式缓动：段中点过半程
        assert!(close(wobble_angle(0.09), -7.0));
    }

    #[test]
    fn frames_keep_the_canvas_size_and_swing_about_the_center() {
        let base = base_image();
        assert_eq!((base.width(), base.height()), (ICON_SIZE, ICON_SIZE));
        // 停稳处就是底图本身
        assert_eq!(frame(&base, 1.0), base);
        // 最大一摆：四角各空出来（转过的正方形不再是正方形），画面中心不变
        let swung = frame(&base, 0.18);
        assert_eq!((swung.width(), swung.height()), (ICON_SIZE, ICON_SIZE));
        assert_eq!(swung.get_pixel(0, 0)[3], 0);
        let mid = ICON_SIZE / 2;
        let a = base.get_pixel(mid, mid);
        let b = swung.get_pixel(mid, mid);
        assert!(a[3] > 0 && b[3] > 0, "{a:?} vs {b:?}");
        assert!(
            a.0.iter()
                .zip(b.0.iter())
                .all(|(x, y)| x.abs_diff(*y) <= 24),
            "{a:?} vs {b:?}"
        );
        // 向左摆与向右摆是两张不同的图
        assert_ne!(frame(&base, 0.18), frame(&base, 0.40));
        // 每帧都能编成 PNG、再解回来还是同样大小
        for i in 0..FRAME_COUNT {
            let png = encode_png(frame(&base, i as f32 / (FRAME_COUNT - 1) as f32));
            let decoded = image::load_from_memory(&png)
                .expect("frame png decodes")
                .to_rgba8();
            assert_eq!(decoded.dimensions(), (ICON_SIZE, ICON_SIZE));
        }
    }
}
