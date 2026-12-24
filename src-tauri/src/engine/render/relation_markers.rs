//! 专业关系线的标记用填充路径画，避免线身的虚线样式切断标记。
//! 只截短可见线身。端口、手柄、路由和标注的逻辑位置不变。
use super::{num, Arrowhead, Point};
use Arrowhead::*;

pub(super) fn scale(kind: Arrowhead) -> f64 {
    match kind {
        HollowTriangle | HollowDiamond => 1.8,
        ErOne | ErOptional | ErOneMany | ErMany => 2.5,
        _ => 1.,
    }
}

pub(crate) fn trim_marker(kind: Arrowhead, size: &mut f64, tip: Point, neighbor: Point) -> Point {
    if scale(kind) == 1. {
        return tip;
    }
    let length = tip.dist(neighbor);
    *size = size.min(length * 0.45);
    if length < 1e-6 {
        return tip;
    }
    tip.lerp(neighbor, *size / length)
}

// 局部 x 从端点向线内，y 垂直于线。空心部分使用反向内环。
pub(super) fn path(kind: Arrowhead, tip: Point, dir: Point, size: f64) -> String {
    if size < 1e-6 {
        return String::new();
    }
    let perp = Point::new(-dir.y, dir.x);
    let point = |x: f64, y: f64| {
        let p = tip.sub(dir.scale(x * size)).add(perp.scale(y * size));
        format!("{} {}", num(p.x), num(p.y))
    };
    let mut out = String::new();
    let mut polygon = |vertices: &[(f64, f64)]| {
        for (i, &(x, y)) in vertices.iter().enumerate() {
            out.push(if i == 0 { 'M' } else { 'L' });
            out.push_str(&point(x, y));
        }
        out.push('Z');
    };
    match kind {
        HollowTriangle => {
            polygon(&[(0., 0.), (1., -0.46), (1., 0.46)]);
            polygon(&[(0.26, 0.), (0.9, 0.3), (0.9, -0.3)]);
        }
        HollowDiamond => {
            polygon(&[(0., 0.), (0.5, -0.35), (1., 0.), (0.5, 0.35)]);
            polygon(&[(0.17, 0.), (0.5, 0.23), (0.83, 0.), (0.5, -0.23)]);
        }
        ErOne | ErOptional | ErOneMany | ErMany => {
            if matches!(kind, ErMany | ErOneMany) {
                polygon(&[
                    (0., -0.32),
                    (0.5, -0.03),
                    (0.5, 0.03),
                    (0., 0.32),
                    (0., 0.24),
                    (0.39, 0.),
                    (0., -0.24),
                ]);
            } else {
                polygon(&[(0.24, -0.31), (0.31, -0.31), (0.31, 0.31), (0.24, 0.31)]);
            }
            if matches!(kind, ErOne | ErOneMany) {
                polygon(&[(0.65, -0.31), (0.72, -0.31), (0.72, 0.31), (0.65, 0.31)]);
                polygon(&[(0., -0.035), (1., -0.035), (1., 0.035), (0., 0.035)]);
            } else {
                polygon(&[(0., -0.035), (0.59, -0.035), (0.59, 0.035), (0., 0.035)]);
                for (r, sweep) in [(0.24, 0), (0.17, 1)] {
                    let a = point(0.76 - r, 0.);
                    let b = point(0.76 + r, 0.);
                    let radius = num(size * r);
                    out.push_str(&format!("M{a} A{radius} {radius} 0 1 {sweep} {b} A{radius} {radius} 0 1 {sweep} {a} Z"));
                }
            }
        }
        _ => {}
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{model::LineStyle, render::route_paths, routing::Route};
    #[test]
    fn relation_ends_shorten_the_painted_segment_without_reversing_a_short_line() {
        for kind in [
            HollowTriangle,
            HollowDiamond,
            ErOne,
            ErOptional,
            ErOneMany,
            ErMany,
        ] {
            let style = LineStyle {
                begin_arrow: kind,
                end_arrow: kind,
                ..Default::default()
            };
            let (path, marker) = route_paths(
                &Route::Polyline(vec![Point::ZERO, Point::new(4., 0.)]),
                Point::ZERO,
                &style,
            );
            assert_eq!(path, "M1.8 0 L2.2 0");
            let marker = marker.unwrap();
            assert!(marker.matches('M').count() >= 4);
            assert!(!marker.contains("NaN"));
        }
    }
}
