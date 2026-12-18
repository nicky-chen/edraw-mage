//! 内置形状的 SVG 路径生成。坐标是元素局部坐标：左上角为原点，宽 `w` 高 `h`；
//! 元素的位置与旋转由渲染项的 transform 负责，路径本身不含位移。

use crate::engine::model::ShapeKind;

/// 圆角矩形默认圆角半径（pt），与参考软件的默认矩形一致。
pub const DEFAULT_CORNER_RADIUS: f64 = 16.0;

pub fn shape_path(shape: ShapeKind, w: f64, h: f64) -> String {
    match shape {
        ShapeKind::Rectangle => rect_path(w, h),
        ShapeKind::RoundedRectangle => round_rect_path(w, h, DEFAULT_CORNER_RADIUS),
        ShapeKind::Ellipse => ellipse_path(w, h),
        ShapeKind::Diamond => diamond_path(w, h),
    }
}

pub fn rect_path(w: f64, h: f64) -> String {
    format!("M0 0 H{} V{} H0 Z", num(w), num(h))
}

pub fn round_rect_path(w: f64, h: f64, radius: f64) -> String {
    // 半径最多到短边的一半，否则四个角会重叠、路径自交。
    let r = radius.min(w / 2.0).min(h / 2.0).max(0.0);
    let (wr, hr) = (w - r, h - r);
    format!(
        "M{r} 0 H{wr} A{r} {r} 0 0 1 {w} {r} V{hr} A{r} {r} 0 0 1 {wr} {h} \
         H{r} A{r} {r} 0 0 1 0 {hr} V{r} A{r} {r} 0 0 1 {r} 0 Z",
        r = num(r),
        wr = num(wr),
        w = num(w),
        hr = num(hr),
        h = num(h),
    )
}

pub fn ellipse_path(w: f64, h: f64) -> String {
    let (rx, ry) = (w / 2.0, h / 2.0);
    format!(
        "M{} 0 A{} {} 0 1 1 {} {} A{} {} 0 1 1 {} 0 Z",
        num(rx),
        num(rx),
        num(ry),
        num(rx),
        num(h),
        num(rx),
        num(ry),
        num(rx)
    )
}

pub fn diamond_path(w: f64, h: f64) -> String {
    let (cx, cy) = (w / 2.0, h / 2.0);
    format!(
        "M{} 0 L{} {} L{} {} L0 {} Z",
        num(cx),
        num(w),
        num(cy),
        num(cx),
        num(h),
        num(cy)
    )
}

/// 数字格式化：最多保留 3 位小数并去掉尾零，保证路径字符串稳定（便于测试与 diff）。
pub(crate) fn num(v: f64) -> String {
    let s = format!("{v:.3}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" {
        "0".to_string()
    } else {
        s.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rect_path_corners() {
        assert_eq!(rect_path(100.0, 22.0), "M0 0 H100 V22 H0 Z");
    }

    #[test]
    fn round_rect_clamps_radius_to_half_of_short_side() {
        // 高 10 → 半径被压到 5：只按宽钳制的话，半径 16 会让路径越出元素框（出现负坐标）
        let d = round_rect_path(40.0, 10.0, 16.0);
        assert_eq!(
            d,
            "M5 0 H35 A5 5 0 0 1 40 5 V5 A5 5 0 0 1 35 10 H5 A5 5 0 0 1 0 5 V5 A5 5 0 0 1 5 0 Z"
        );
        // 窄而高同理，按宽钳制
        assert!(round_rect_path(10.0, 40.0, 16.0).contains("A5 5 "));
        // 两边都够长时保留原半径
        assert!(round_rect_path(40.0, 40.0, 16.0).contains("A16 16 "));
        // 退化为直角
        assert!(round_rect_path(40.0, 10.0, 0.0).contains("A0 0 "));
        assert!(round_rect_path(40.0, 10.0, -3.0).contains("A0 0 "));
    }

    #[test]
    fn ellipse_path_uses_two_arcs_through_centers() {
        assert_eq!(
            ellipse_path(100.0, 50.0),
            "M50 0 A50 25 0 1 1 50 50 A50 25 0 1 1 50 0 Z"
        );
    }

    #[test]
    fn diamond_path_hits_side_midpoints() {
        assert_eq!(diamond_path(100.0, 50.0), "M50 0 L100 25 L50 50 L0 25 Z");
    }

    #[test]
    fn numbers_are_trimmed_and_never_negative_zero() {
        assert_eq!(num(1.0), "1");
        assert_eq!(num(0.5), "0.5");
        assert_eq!(num(1.23456), "1.235");
        assert_eq!(num(-0.0001), "0");
    }

    #[test]
    fn every_builtin_shape_produces_a_path() {
        for kind in [
            ShapeKind::Rectangle,
            ShapeKind::RoundedRectangle,
            ShapeKind::Ellipse,
            ShapeKind::Diamond,
        ] {
            assert!(!shape_path(kind, 100.0, 22.0).is_empty());
        }
    }
}
