//! 程序坞动效只接管 NSDockTile，应用图标和窗口图标始终不变。
//! 应用就绪和从程序坞重新打开时各连续呼吸两轮。时间取单调时钟，主线程忙时跳过过期帧。

use std::time::Duration;

// 对齐 index.html 的 startup-breathe：启动后 1.2 秒起，2.8 秒内 1 → 0.4 → 1。
#[cfg(target_os = "macos")]
pub const START_DELAY: Duration = Duration::from_millis(1200);
const CYCLE: Duration = Duration::from_millis(2800);

fn opacity_at(elapsed: Duration) -> Option<f64> {
    if elapsed >= CYCLE * 2 {
        return None;
    }
    let phase = if elapsed >= CYCLE {
        elapsed - CYCLE
    } else {
        elapsed
    };
    // 两半对称。对 CSS cubic-bezier(0.37, 0, 0.63, 1) 的 x 二分求参数，再取 y。
    let x = phase.min(CYCLE - phase).as_secs_f64() * 2.0 / CYCLE.as_secs_f64();
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..16 {
        let t = (lo + hi) / 2.0;
        let u = 1.0 - t;
        if 3.0 * u * t * (0.37 * u + 0.63 * t) + t * t * t < x {
            lo = t;
        } else {
            hi = t;
        }
    }
    let t = (lo + hi) / 2.0;
    Some(1.0 - 0.6 * t * t * (3.0 - 2.0 * t))
}

#[cfg(target_os = "macos")]
pub use macos::start;

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use dispatch2::{DispatchQueue, DispatchTime};
    use objc2::{msg_send, rc::Retained, AnyThread, MainThreadOnly};
    use objc2_app_kit::{
        NSApplication, NSDockTile, NSImage, NSImageScaling, NSImageView, NSView, NSWorkspace,
    };
    use objc2_foundation::{MainThreadMarker, NSData, NSPoint, NSRect};
    use std::{cell::RefCell, time::Instant};

    struct Animation {
        tile: Retained<NSDockTile>,
        icon: Retained<NSImageView>,
        started: Instant,
    }

    thread_local! {
        static PLAYER: RefCell<Option<Animation>> = const { RefCell::new(None) };
    }

    pub fn start(delay: Duration) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        if std::env::var_os("EDRAW_DESKTOP_SMOKE").is_some() || PLAYER.with_borrow(Option::is_some)
        {
            return;
        }
        let workspace = NSWorkspace::sharedWorkspace();
        // objc2-app-kit 0.3 尚无此属性的绑定。
        let reduced: bool =
            unsafe { msg_send![&*workspace, accessibilityDisplayShouldReduceMotion] };
        let tile = NSApplication::sharedApplication(mtm).dockTile();
        if reduced || tile.contentView(mtm).is_some() {
            return;
        }

        let data = NSData::with_bytes(include_bytes!("../icons/128x128@2x.png"));
        let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else {
            return;
        };
        let bounds = NSRect::new(NSPoint::ZERO, tile.size());
        let root = NSView::initWithFrame(NSView::alloc(mtm), bounds);
        let icon = NSImageView::initWithFrame(NSImageView::alloc(mtm), bounds);
        icon.setImage(Some(&image));
        icon.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);
        root.addSubview(&icon);
        tile.setContentView(Some(&root));
        PLAYER.set(Some(Animation {
            tile,
            icon,
            started: Instant::now() + delay,
        }));
        tick();
    }

    fn tick() {
        PLAYER.with_borrow_mut(|player| {
            let Some(animation) = player else { return };
            let Animation {
                tile,
                icon,
                started,
            } = animation;
            if let Some(alpha) = opacity_at(started.elapsed()) {
                icon.setAlphaValue(alpha);
                tile.display();
                let wait = started
                    .saturating_duration_since(Instant::now())
                    .max(Duration::from_millis(33));
                let next = DispatchTime::try_from(wait).unwrap();
                if DispatchQueue::main().after(next, tick).is_ok() {
                    return;
                }
            }
            tile.setContentView(None);
            tile.display();
            *player = None;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_startup_panel_and_returns_control_after_two_breaths() {
        let at = |ms| opacity_at(Duration::from_millis(ms)).unwrap();
        for (ms, expected) in [(0, 1.0), (700, 0.7), (1400, 0.4), (2100, 0.7), (2799, 1.0)] {
            assert!((at(ms) - expected).abs() < 0.0001);
            assert_eq!(at(ms + 2800), at(ms));
        }
        assert_eq!(opacity_at(Duration::from_millis(5600)), None);
        assert_eq!(opacity_at(Duration::from_secs(7)), None);
    }

    #[test]
    fn dims_smoothly_then_brightens_at_the_same_rate() {
        let mut last = 1.0;
        for ms in 1..=1400 {
            let elapsed = Duration::from_millis(ms);
            let alpha = opacity_at(elapsed).unwrap();
            assert!((0.4..=last).contains(&alpha));
            assert!(last - alpha < 0.001);
            assert_eq!(opacity_at(CYCLE - elapsed), Some(alpha));
            last = alpha;
        }
    }
}
