//! 命中判定：点与图形、多边形、线段的关系。全部是纯函数。
//!
//! 所有判定都带容差（文档单位）：命令层按「描边半宽 + 屏幕像素余量 ÷ 缩放」算好后传进来，
//! 这样缩放画布后点选手感不变。图形的判定一律在元素局部坐标系里做（已抵消旋转）。

use super::{element_bounds, element_corners, flip_local, to_local, Bounds, Point};
use crate::engine::model::{ElementBase, ShapeKind};

/// 点选余量（屏幕 px）：描边之外再放宽这么多，细线和小图形才好点中。
pub const PICK_TOLERANCE_SCREEN: f64 = 4.0;

/// 点选容差（文档单位）：描边半宽 + 屏幕余量按缩放换算。缩放非法（≤ 0）按 1 处理。
pub fn pick_tolerance(stroke_width: f64, zoom: f64) -> f64 {
    let zoom = if zoom > 0.0 { zoom } else { 1.0 };
    stroke_width / 2.0 + PICK_TOLERANCE_SCREEN / zoom
}

/// 圆角矩形的有符号距离：内部为负、外部为正、轮廓上为 0。`radius` 自动钳制到短边的一半；
/// `radius` 为 0 时就是普通矩形。
pub fn rounded_rect_sdf(x: f64, y: f64, width: f64, height: f64, radius: f64) -> f64 {
    let r = radius.clamp(0.0, width.min(height) / 2.0);
    let (half_w, half_h) = (width / 2.0, height / 2.0);
    let qx = (x - half_w).abs() - (half_w - r);
    let qy = (y - half_h).abs() - (half_h - r);
    Point::new(qx.max(0.0), qy.max(0.0)).length() + qx.max(qy).min(0.0) - r
}

/// 点是否在多边形内（射线法）。顶点按顺序给出，首尾自动相连。
pub fn point_in_polygon(point: Point, polygon: &[Point]) -> bool {
    let mut inside = false;
    let n = polygon.len();
    for i in 0..n {
        let a = polygon[i];
        let b = polygon[(i + 1) % n];
        // 这条边跨过点的水平线，且交点在点的右侧
        if (a.y > point.y) != (b.y > point.y) {
            let x_cross = a.x + (point.y - a.y) * (b.x - a.x) / (b.y - a.y);
            if point.x < x_cross {
                inside = !inside;
            }
        }
    }
    inside
}

/// 线段上离点最近的点。
pub fn closest_point_on_segment(point: Point, a: Point, b: Point) -> Point {
    let ab = b.sub(a);
    let len2 = ab.dot(ab);
    if len2 <= f64::EPSILON {
        return a;
    }
    a.add(ab.scale((point.sub(a).dot(ab) / len2).clamp(0.0, 1.0)))
}

pub fn distance_to_segment(point: Point, a: Point, b: Point) -> f64 {
    point.dist(closest_point_on_segment(point, a, b))
}

/// 点到折线的最近距离；点数不足两个视为无穷远。
pub fn distance_to_polyline(point: Point, points: &[Point]) -> f64 {
    points
        .windows(2)
        .map(|pair| distance_to_segment(point, pair[0], pair[1]))
        .fold(f64::INFINITY, f64::min)
}

/// 三点构成的转向量：`b` 在 `a → c` 的顺时针一侧为正。
fn orient(a: Point, b: Point, c: Point) -> f64 {
    b.sub(a).cross(c.sub(a))
}

fn on_segment(a: Point, b: Point, p: Point) -> bool {
    orient(a, b, p) == 0.0
        && p.x >= a.x.min(b.x)
        && p.x <= a.x.max(b.x)
        && p.y >= a.y.min(b.y)
        && p.y <= a.y.max(b.y)
}

/// 两条线段是否相交（端点相触、共线重叠都算）。
pub fn segments_intersect(a1: Point, a2: Point, b1: Point, b2: Point) -> bool {
    let d1 = orient(b1, b2, a1);
    let d2 = orient(b1, b2, a2);
    let d3 = orient(a1, a2, b1);
    let d4 = orient(a1, a2, b2);
    if d1 != 0.0 && d2 != 0.0 && d3 != 0.0 && d4 != 0.0 {
        return ((d1 > 0.0) != (d2 > 0.0)) && ((d3 > 0.0) != (d4 > 0.0));
    }
    on_segment(a1, a2, b1)
        || on_segment(a1, a2, b2)
        || on_segment(b1, b2, a1)
        || on_segment(b1, b2, a2)
}

/// 两条线段的交点。平行、共线或只是端点相触都返回 `None`——它用来找「真正穿过」的交点。
pub fn segment_intersection(a1: Point, a2: Point, b1: Point, b2: Point) -> Option<Point> {
    let r = a2.sub(a1);
    let s = b2.sub(b1);
    let denom = r.cross(s);
    if denom.abs() <= 1e-12 {
        return None;
    }
    let ac = b1.sub(a1);
    let t = ac.cross(s) / denom;
    let u = ac.cross(r) / denom;
    if !(1e-9..1.0 - 1e-9).contains(&t) || !(1e-9..1.0 - 1e-9).contains(&u) {
        return None;
    }
    Some(a1.add(r.scale(t)))
}

/// 点到椭圆轮廓的距离（椭圆以 (width/2, height/2) 为中心，在局部坐标系里）。
/// 先粗采样一圈取最近点作初值，再用牛顿迭代收敛；圆有闭式解。
pub fn distance_to_ellipse(x: f64, y: f64, width: f64, height: f64) -> f64 {
    let (rx, ry) = (width / 2.0, height / 2.0);
    let p = Point::new(x - rx, y - ry);
    if (rx - ry).abs() < 1e-9 {
        return (p.length() - rx).abs();
    }
    let at = |theta: f64| Point::new(rx * theta.cos(), ry * theta.sin());

    // 粗采样：32 个等分角里离 p 最近的一个
    let mut theta = (0..32)
        .map(|i| std::f64::consts::TAU * i as f64 / 32.0)
        .min_by(|a, b| {
            at(*a)
                .sub(p)
                .length()
                .partial_cmp(&at(*b).sub(p).length())
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .unwrap_or(0.0);

    // 牛顿迭代：最小化 |E(θ) - p|²
    for _ in 0..12 {
        let (sin, cos) = theta.sin_cos();
        let d = at(theta).sub(p);
        let first = Point::new(-rx * sin, ry * cos);
        let second = Point::new(-rx * cos, -ry * sin);
        let curvature = first.dot(first) + d.dot(second);
        if curvature.abs() <= 1e-12 {
            break;
        }
        let step = d.dot(first) / curvature;
        theta -= step;
        if step.abs() < 1e-10 {
            break;
        }
    }
    at(theta).sub(p).length()
}

/// 菱形的四个顶点（局部坐标）：[上, 右, 下, 左]。
pub fn diamond_corners(width: f64, height: f64) -> [Point; 4] {
    [
        Point::new(width / 2.0, 0.0),
        Point::new(width, height / 2.0),
        Point::new(width / 2.0, height),
        Point::new(0.0, height / 2.0),
    ]
}

/// 图形轮廓到局部坐标点的有符号距离：内部为负、外部为正。`radius` 只对圆角矩形有意义。
pub fn shape_signed_distance(
    geometry: impl Into<crate::engine::shapes::Geometry>,
    width: f64,
    height: f64,
    radius: f64,
    local: Point,
) -> f64 {
    let geometry = geometry.into();
    match geometry.builtin() {
        Some(ShapeKind::Rectangle) => rounded_rect_sdf(local.x, local.y, width, height, 0.0),
        Some(ShapeKind::RoundedRectangle) => {
            rounded_rect_sdf(local.x, local.y, width, height, radius)
        }
        Some(ShapeKind::Ellipse) => {
            let (rx, ry) = (width / 2.0, height / 2.0);
            let dx = (local.x - rx) / rx;
            let dy = (local.y - ry) / ry;
            let dist = distance_to_ellipse(local.x, local.y, width, height);
            if dx * dx + dy * dy <= 1.0 {
                -dist
            } else {
                dist
            }
        }
        Some(ShapeKind::Diamond) => {
            let corners = diamond_corners(width, height);
            let dist = distance_to_polyline(local, &corners);
            if point_in_polygon(local, &corners) {
                -dist
            } else {
                dist
            }
        }
        // 其余形状（含符号包里的符号）的轮廓是任意路径：按展平后的多边形算
        _ => polygon_signed_distance(
            &crate::engine::shapes::outline_points(geometry, width, height),
            local,
        ),
    }
}

/// 点到一组多边形（每个首尾闭合，按奇偶规则判断内外）的有符号距离：轮廓内部为负。
pub fn polygon_signed_distance(polygons: &[Vec<Point>], point: Point) -> f64 {
    let inside = polygons
        .iter()
        .filter(|polygon| point_in_polygon(point, polygon))
        .count()
        % 2
        == 1;
    let mut distance = f64::MAX;
    for polygon in polygons {
        for index in 0..polygon.len() {
            distance = distance.min(distance_to_polyline(
                point,
                &[polygon[index], polygon[(index + 1) % polygon.len()]],
            ));
        }
    }
    if inside {
        -distance
    } else {
        distance
    }
}

/// 点是否命中图形。
/// - 实心（`filled`）：落在图形内部即命中，轮廓外 `tolerance` 以内也算；
/// - 空心：只有落在轮廓两侧 `tolerance` 的带内才命中——空心图形中间要能点穿到下层。
pub fn hit_shape(
    base: &ElementBase,
    geometry: impl Into<crate::engine::shapes::Geometry>,
    radius: f64,
    point: Point,
    filled: bool,
    tolerance: f64,
) -> bool {
    // 镜像只翻转图形路径：先还原到路径所在的坐标系再判
    let distance = shape_signed_distance(
        geometry.into(),
        base.width,
        base.height,
        radius,
        flip_local(base, to_local(base, point)),
    );
    if filled {
        distance <= tolerance
    } else {
        distance.abs() <= tolerance
    }
}

/// 点是否落在元素外框（旋转后的矩形）`tolerance` 以内。文本框用它。
pub fn hit_rect(base: &ElementBase, point: Point, tolerance: f64) -> bool {
    let local = to_local(base, point);
    rounded_rect_sdf(local.x, local.y, base.width, base.height, 0.0) <= tolerance
}

/// 点是否命中折线（连接线）：到任一段的距离不超过容差。
pub fn hit_polyline(point: Point, points: &[Point], tolerance: f64) -> bool {
    distance_to_polyline(point, points) <= tolerance
}

/// 框选（完全包含）：元素旋转后的四个角全部落在选框内。
pub fn selection_contains(base: &ElementBase, selection: Bounds) -> bool {
    element_corners(base)
        .iter()
        .all(|corner| selection.contains_point(*corner))
}

/// 框选（交叉）：元素的包围盒与选框有交集。
pub fn selection_touches(base: &ElementBase, selection: Bounds) -> bool {
    element_bounds(base).intersects(selection)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(x: f64, y: f64, w: f64, h: f64, rotation: f64) -> ElementBase {
        ElementBase {
            id: "e".to_string(),
            x,
            y,
            width: w,
            height: h,
            rotation,
            locked: false,
            flip_h: false,
            flip_v: false,
            group_id: None,
        }
    }

    fn assert_close(actual: f64, expected: f64) {
        assert!((actual - expected).abs() < 1e-6, "{actual} ≠ {expected}");
    }

    #[test]
    fn rounded_rect_sdf_matches_plain_rect_when_radius_is_zero() {
        let sdf = |x, y| rounded_rect_sdf(x, y, 100.0, 50.0, 0.0);
        assert_close(sdf(50.0, 25.0), -25.0); // 中心：到最近边 25
        assert_close(sdf(0.0, 25.0), 0.0); // 左边上的点
        assert_close(sdf(-3.0, 25.0), 3.0); // 左边外 3
        assert_close(sdf(10.0, 10.0), -10.0);
        assert_close(sdf(110.0, 60.0), 200.0_f64.sqrt()); // 角外：到角 (100,50) 的距离 √(10²+10²)
    }

    #[test]
    fn rounded_rect_sdf_rounds_the_corners() {
        // 半径 20：未倒角的角 (0,0) 距圆心 (20,20) 为 20√2，减去半径 20 → 在外部 8.28
        assert_close(
            rounded_rect_sdf(0.0, 0.0, 100.0, 50.0, 20.0),
            20.0 * 2f64.sqrt() - 20.0,
        );
        // 直边中点不受圆角影响
        assert_close(rounded_rect_sdf(0.0, 25.0, 100.0, 50.0, 20.0), 0.0);
        assert_close(rounded_rect_sdf(50.0, 0.0, 100.0, 50.0, 20.0), 0.0);
        // 半径超过短边一半会被钳制成胶囊形，不能把内部翻到外面
        assert!(rounded_rect_sdf(50.0, 25.0, 100.0, 50.0, 999.0) < 0.0);
    }

    #[test]
    fn point_in_polygon_uses_ray_casting() {
        let square = [
            Point::new(0.0, 0.0),
            Point::new(10.0, 0.0),
            Point::new(10.0, 10.0),
            Point::new(0.0, 10.0),
        ];
        assert!(point_in_polygon(Point::new(5.0, 5.0), &square));
        assert!(!point_in_polygon(Point::new(15.0, 5.0), &square));
        // 凹多边形：L 形的缺口里不算内部
        let ell = [
            Point::new(0.0, 0.0),
            Point::new(10.0, 0.0),
            Point::new(10.0, 4.0),
            Point::new(4.0, 4.0),
            Point::new(4.0, 10.0),
            Point::new(0.0, 10.0),
        ];
        assert!(point_in_polygon(Point::new(2.0, 8.0), &ell));
        assert!(!point_in_polygon(Point::new(7.0, 7.0), &ell));
    }

    #[test]
    fn segment_distance_and_closest_point() {
        let (a, b) = (Point::new(0.0, 0.0), Point::new(10.0, 0.0));
        assert_eq!(
            closest_point_on_segment(Point::new(4.0, 3.0), a, b),
            Point::new(4.0, 0.0)
        );
        assert_eq!(closest_point_on_segment(Point::new(-4.0, 3.0), a, b), a);
        assert_eq!(closest_point_on_segment(Point::new(14.0, 3.0), a, b), b);
        assert_close(distance_to_segment(Point::new(4.0, -2.0), a, b), 2.0);
        // 退化线段（两个端点重合）
        assert_close(distance_to_segment(Point::new(3.0, 4.0), a, a), 5.0);
    }

    #[test]
    fn segment_intersection_rules() {
        let crossing = segment_intersection(
            Point::new(0.0, 0.0),
            Point::new(10.0, 10.0),
            Point::new(0.0, 10.0),
            Point::new(10.0, 0.0),
        );
        assert_eq!(crossing, Some(Point::new(5.0, 5.0)));
        // 平行线
        assert_eq!(
            segment_intersection(
                Point::new(0.0, 0.0),
                Point::new(10.0, 0.0),
                Point::new(0.0, 5.0),
                Point::new(10.0, 5.0)
            ),
            None
        );
        // 不相交
        assert!(!segments_intersect(
            Point::new(0.0, 0.0),
            Point::new(1.0, 1.0),
            Point::new(5.0, 5.0),
            Point::new(6.0, 9.0)
        ));
        // 端点相触算相交，但不产生「穿过」的交点
        assert!(segments_intersect(
            Point::new(0.0, 0.0),
            Point::new(10.0, 0.0),
            Point::new(10.0, 0.0),
            Point::new(20.0, 5.0)
        ));
        assert_eq!(
            segment_intersection(
                Point::new(0.0, 0.0),
                Point::new(10.0, 0.0),
                Point::new(10.0, 0.0),
                Point::new(20.0, 5.0)
            ),
            None
        );
    }

    #[test]
    fn ellipse_distance_covers_circle_and_offsets() {
        // 圆：距离就是到圆心的距离减半径
        assert_close(distance_to_ellipse(110.0, 50.0, 100.0, 100.0), 10.0);
        assert_close(distance_to_ellipse(50.0, 50.0, 100.0, 100.0), 50.0);
        // 椭圆 200×100（半轴 100×50）：右顶点外、上顶点外、内部
        assert_close(distance_to_ellipse(220.0, 50.0, 200.0, 100.0), 20.0);
        assert_close(distance_to_ellipse(100.0, -10.0, 200.0, 100.0), 10.0);
        assert_close(distance_to_ellipse(100.0, 50.0, 200.0, 100.0), 50.0);
        // 长轴端点斜上方：用采样验证牛顿迭代收敛到全局最近点
        let d = distance_to_ellipse(150.0, 80.0, 200.0, 100.0);
        let mut sampled = f64::INFINITY;
        for i in 0..20_000 {
            let t = std::f64::consts::TAU * i as f64 / 20_000.0;
            let q = Point::new(100.0 + 100.0 * t.cos(), 50.0 + 50.0 * t.sin());
            sampled = sampled.min(q.dist(Point::new(150.0, 80.0)));
        }
        assert!(d <= sampled + 1e-6, "牛顿结果 {d} 不应差于采样 {sampled}");
    }

    #[test]
    fn shape_signed_distance_sign_follows_inside_outside() {
        for shape in [
            ShapeKind::Rectangle,
            ShapeKind::RoundedRectangle,
            ShapeKind::Ellipse,
            ShapeKind::Diamond,
        ] {
            let (w, h) = (100.0, 60.0);
            assert!(
                shape_signed_distance(shape, w, h, 16.0, Point::new(50.0, 30.0)) < 0.0,
                "{shape:?} 中心应在内部"
            );
            assert!(
                shape_signed_distance(shape, w, h, 16.0, Point::new(150.0, 90.0)) > 0.0,
                "{shape:?} 远处应在外部"
            );
        }
        // 菱形的四个角（矩形四角）在菱形之外
        assert!(
            shape_signed_distance(ShapeKind::Diamond, 100.0, 60.0, 0.0, Point::new(0.0, 0.0)) > 0.0
        );
        // 椭圆左右顶点在椭圆上
        assert_close(
            shape_signed_distance(ShapeKind::Ellipse, 100.0, 60.0, 0.0, Point::new(0.0, 30.0)),
            0.0,
        );
    }

    #[test]
    fn hollow_shapes_only_hit_near_the_outline() {
        let rect = base(0.0, 0.0, 100.0, 60.0, 0.0);
        assert!(!hit_shape(
            &rect,
            ShapeKind::Rectangle,
            16.0,
            Point::new(50.0, 30.0),
            false,
            3.0
        ));
        assert!(hit_shape(
            &rect,
            ShapeKind::Rectangle,
            16.0,
            Point::new(1.0, 30.0),
            false,
            3.0
        ));
        assert!(hit_shape(
            &rect,
            ShapeKind::Rectangle,
            16.0,
            Point::new(-2.0, 30.0),
            false,
            3.0
        ));
        assert!(!hit_shape(
            &rect,
            ShapeKind::Rectangle,
            16.0,
            Point::new(-6.0, 30.0),
            false,
            3.0
        ));
    }

    #[test]
    fn filled_shapes_hit_anywhere_inside() {
        let rect = base(0.0, 0.0, 100.0, 60.0, 0.0);
        assert!(hit_shape(
            &rect,
            ShapeKind::Rectangle,
            16.0,
            Point::new(50.0, 30.0),
            true,
            3.0
        ));
        assert!(hit_shape(
            &rect,
            ShapeKind::Rectangle,
            16.0,
            Point::new(102.0, 30.0),
            true,
            3.0
        ));
        assert!(!hit_shape(
            &rect,
            ShapeKind::Rectangle,
            16.0,
            Point::new(104.0, 30.0),
            true,
            3.0
        ));
    }

    #[test]
    fn hit_testing_follows_element_rotation() {
        // 100×20 的横条绕中心转 90° 后是竖条：原来横条两端的点现在应当命中，横条中部的点不命中
        let bar = base(0.0, 0.0, 100.0, 20.0, 90.0);
        let filled = true;
        assert!(hit_shape(
            &bar,
            ShapeKind::Rectangle,
            0.0,
            Point::new(50.0, -20.0),
            filled,
            0.5
        ));
        assert!(hit_shape(
            &bar,
            ShapeKind::Rectangle,
            0.0,
            Point::new(50.0, 60.0),
            filled,
            0.5
        ));
        assert!(!hit_shape(
            &bar,
            ShapeKind::Rectangle,
            0.0,
            Point::new(5.0, 10.0),
            filled,
            0.5
        ));
    }

    #[test]
    fn rect_hit_for_text_boxes() {
        let text = base(10.0, 10.0, 80.0, 20.0, 0.0);
        assert!(hit_rect(&text, Point::new(50.0, 20.0), 0.0));
        assert!(hit_rect(&text, Point::new(95.0, 20.0), 6.0));
        assert!(!hit_rect(&text, Point::new(95.0, 20.0), 3.0));
    }

    #[test]
    fn polyline_hit_uses_tolerance() {
        let line = [
            Point::new(0.0, 0.0),
            Point::new(50.0, 0.0),
            Point::new(50.0, 40.0),
        ];
        assert!(hit_polyline(Point::new(25.0, 2.0), &line, 3.0));
        assert!(!hit_polyline(Point::new(25.0, 4.0), &line, 3.0));
        // 拐角外侧的点到折线的距离按最近一段算：(53,-4) 到拐点 (50,0) 是 5
        assert!(hit_polyline(Point::new(53.0, -4.0), &line, 5.5));
        assert!(!hit_polyline(Point::new(53.0, -4.0), &line, 4.5));
    }

    #[test]
    fn marquee_selection_modes() {
        // 100×20 的横条转 90° 后是竖条：x∈[40,60]，y∈[-40,60]
        let rotated = base(0.0, 0.0, 100.0, 20.0, 90.0);
        // 只框住上半截：算交叉，不算完全包含
        let partial = Bounds::from_rect(45.0, -20.0, 20.0, 40.0);
        assert!(!selection_contains(&rotated, partial));
        assert!(selection_touches(&rotated, partial));
        // 完全包住旋转后的四个角才算完全包含
        let full = Bounds::from_rect(35.0, -45.0, 30.0, 110.0);
        assert!(selection_contains(&rotated, full));
        assert!(selection_touches(&rotated, full));
        let away = Bounds::from_rect(200.0, 200.0, 10.0, 10.0);
        assert!(!selection_contains(&rotated, away));
        assert!(!selection_touches(&rotated, away));
    }

    #[test]
    fn pick_tolerance_scales_with_zoom() {
        assert_close(pick_tolerance(2.0, 1.0), 5.0);
        // 放大 4 倍：屏幕 4px 的余量只有 1 个文档单位
        assert_close(pick_tolerance(2.0, 4.0), 2.0);
        assert_close(pick_tolerance(2.0, 0.0), 5.0);
    }

    #[test]
    fn arbitrary_outlines_hit_inside_and_respect_mirroring() {
        let mut callout = base(0.0, 0.0, 140.0, 100.0, 0.0);
        // 标注气泡的尾巴在左下：尾巴尖附近算命中，右下对称的位置不算
        assert!(hit_shape(
            &callout,
            ShapeKind::CalloutRectangle,
            0.0,
            Point::new(17.0, 92.0),
            true,
            0.5
        ));
        assert!(!hit_shape(
            &callout,
            ShapeKind::CalloutRectangle,
            0.0,
            Point::new(123.0, 92.0),
            true,
            0.5
        ));
        // 水平镜像后尾巴挪到右下
        callout.flip_h = true;
        assert!(!hit_shape(
            &callout,
            ShapeKind::CalloutRectangle,
            0.0,
            Point::new(17.0, 92.0),
            true,
            0.5
        ));
        assert!(hit_shape(
            &callout,
            ShapeKind::CalloutRectangle,
            0.0,
            Point::new(123.0, 92.0),
            true,
            0.5
        ));
        // 线形符号（方括号）默认不填充：只有贴着线才命中，中间能点穿
        let bracket = base(0.0, 0.0, 30.0, 100.0, 0.0);
        assert!(!hit_shape(
            &bracket,
            ShapeKind::BracketLeft,
            0.0,
            Point::new(15.0, 50.0),
            false,
            3.0
        ));
        assert!(hit_shape(
            &bracket,
            ShapeKind::BracketLeft,
            0.0,
            Point::new(1.0, 50.0),
            false,
            3.0
        ));
        // 自交的多边形（蝴蝶结）按奇偶规则：上下两个三角形算内部，左右缺口不算
        let bow = base(0.0, 0.0, 80.0, 100.0, 0.0);
        assert!(!hit_shape(
            &bow,
            ShapeKind::Collate,
            0.0,
            Point::new(5.0, 50.0),
            true,
            0.01
        ));
        assert!(hit_shape(
            &bow,
            ShapeKind::Collate,
            0.0,
            Point::new(20.0, 10.0),
            true,
            0.01
        ));
    }
}
