//! 命中判定：点与图形、多边形、线段的关系。全部是纯函数。
//!
//! 所有判定都带容差（文档单位）：命令层按「描边半宽 + 屏幕像素余量 ÷ 缩放」算好后传进来，
//! 这样缩放画布后点选手感不变。图形的判定一律在元素局部坐标系里做（已抵消旋转）。

use super::{element_bounds, element_corners, to_local, Bounds, Point};
use crate::engine::model::{ElementBase, ShapeKind};
use crate::engine::shapes::{self, Geometry};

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
    // 尺寸不是正数（或不是数）时上界取 0：不让 clamp 因为上界为负 / NaN 而 panic
    let r = radius.clamp(0.0, (width.min(height) / 2.0).max(0.0));
    let (half_w, half_h) = (width / 2.0, height / 2.0);
    let qx = (x - half_w).abs() - (half_w - r);
    let qy = (y - half_h).abs() - (half_h - r);
    Point::new(qx.max(0.0), qy.max(0.0)).length() + qx.max(qy).min(0.0) - r
}

/// 点相对于一条折线（顶点首尾相连）的环绕数：与 SVG 默认的 nonzero 填充规则一致，
/// 不为零就在图形内。射线从点向右水平发出，边向上穿过它加一、向下穿过它减一；顶点正好
/// 落在射线上时每条边只算一次（一半开区间），自相交的折线各圈按绕向累加——同向套叠的
/// 两圈内部仍是内部，反向绕的那一圈才是洞。点数不足三个时环绕数为零。
pub fn winding_number(point: Point, ring: &[Point]) -> i32 {
    let mut winding = 0;
    for (a, b) in ring_edges(ring) {
        if a.y <= point.y {
            if b.y > point.y && orient(a, b, point) > 0.0 {
                winding += 1;
            }
        } else if b.y <= point.y && orient(a, b, point) < 0.0 {
            winding -= 1;
        }
    }
    winding
}

/// 一条折线的边（含末点回到起点那一条）；点数不足两个没有边。
fn ring_edges(ring: &[Point]) -> impl Iterator<Item = (Point, Point)> + '_ {
    let close = ring
        .last()
        .zip(ring.first())
        .filter(|(last, first)| last != first);
    ring.windows(2)
        .map(|pair| (pair[0], pair[1]))
        .chain(close.map(|(last, first)| (*last, *first)))
}

/// 套索覆盖轮廓的一部分或穿过轮廓。包住整个套索的大底板不选。
pub fn lasso_touches(ring: &[Point], outline: &[Point], closed: bool) -> bool {
    if ring.len() < 3 || outline.is_empty() {
        return false;
    }
    let crosses = |(a, b)| ring_edges(ring).any(|(c, d)| segments_intersect(a, b, c, d));
    point_in_polygon(outline[0], ring)
        || if closed {
            ring_edges(outline).any(crosses)
        } else {
            outline.windows(2).any(|pair| crosses((pair[0], pair[1])))
        }
}

/// 点是否在多边形内（nonzero 环绕数，与填充规则一致）。顶点按顺序给出，首尾自动相连。
pub fn point_in_polygon(point: Point, polygon: &[Point]) -> bool {
    winding_number(point, polygon) != 0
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

/// 折线上离点最近的点（各段投影里取最近的）；点数不足两个返回 `None`。
pub fn closest_point_on_polyline(point: Point, points: &[Point]) -> Option<Point> {
    points
        .windows(2)
        .map(|pair| closest_point_on_segment(point, pair[0], pair[1]))
        .min_by(|a, b| {
            point
                .dist(*a)
                .partial_cmp(&point.dist(*b))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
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

/// 图形轮廓到局部坐标点的有符号距离：内部为负、外部为正。
///
/// `radius` 是老参数：圆角矩形的半径以几何为准（[`Geometry::corner_radius`]，按短边成比例，
/// 与画出来的轮廓同一个值），传入的值不参与判定，留着只为不改调用点。
/// 其余形状按画出来的路径算：轮廓与细节线的所有线段都量距离，内外按填充范围（nonzero）判；
/// 开放路径的首尾不相连。
pub fn shape_signed_distance(
    geometry: impl Into<Geometry>,
    width: f64,
    height: f64,
    radius: f64,
    local: Point,
) -> f64 {
    let geometry = geometry.into();
    let _ = radius;
    match geometry.analytic_kind() {
        Some(ShapeKind::Rectangle) => rounded_rect_sdf(local.x, local.y, width, height, 0.0),
        Some(ShapeKind::RoundedRectangle) => rounded_rect_sdf(
            local.x,
            local.y,
            width,
            height,
            geometry.corner_radius(width, height),
        ),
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
            // 四条边都算上（含末点回到起点的左上那条斜边）
            let corners = diamond_corners(width, height);
            let dist = ring_edges(&corners)
                .map(|(a, b)| distance_to_segment(local, a, b))
                .fold(f64::MAX, f64::min);
            if point_in_polygon(local, &corners) {
                -dist
            } else {
                dist
            }
        }
        // 其余形状（含符号包里的符号）的轮廓是任意路径：按展平后的子路径算
        _ => shapes::outline_signed_distance(
            &shapes::outline_subpaths(geometry.clone(), width, height),
            &shapes::detail_subpaths(geometry, width, height),
            local,
        ),
    }
}

/// 点是否命中图形。
/// - 实心（`filled`）：落在图形内部即命中，轮廓或任何一笔（细节线）外 `tolerance` 以内也算；
/// - 空心：只有落在画出来的线（轮廓与细节线）两侧 `tolerance` 的带内才命中——
///   空心图形中间要能点穿到下层。
///
/// 镜像经 [`Geometry::flipped`] 一并算进去（轮廓、细节线、内外判定都在图形实际画出来的
/// 位置上）。`radius` 是老参数，不参与判定：圆角矩形的半径以几何为准，见
/// [`shape_signed_distance`]。
pub fn hit_shape(
    base: &ElementBase,
    geometry: impl Into<Geometry>,
    radius: f64,
    point: Point,
    filled: bool,
    tolerance: f64,
) -> bool {
    let _ = radius;
    let distance = geometry
        .into()
        .flipped(base.flip_h, base.flip_v)
        .signed_distance(base.width, base.height, to_local(base, point));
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

/// 「阻止边缘拾取」的边缘带宽度（文档单位）：描边两侧各这么宽的一圈不算「内部」。取与点选
/// 容差（[`pick_tolerance`]）同一个量——描边半宽 + 4 屏幕像素 ÷ 缩放：平时它让描边外侧这么宽
/// 也算点中，开了这项之后描边内侧同样宽的一圈反而不算，点在描边上不再选得中，要往里再点。
/// 缩放画布时它跟着变，手感和点选容差一致。
pub fn edge_band(stroke_width: f64, zoom: f64) -> f64 {
    pick_tolerance(stroke_width, zoom)
}

/// 「阻止边缘拾取」的图形点选：点要落在图形内部、并且离画出来的线（轮廓与细节线）比 `band`
/// 远才算命中（有符号距离 ≤ −`band`）。镜像与 [`hit_shape`] 一样经 [`Geometry::flipped`] 算。
pub fn hit_shape_interior(
    base: &ElementBase,
    geometry: impl Into<Geometry>,
    point: Point,
    band: f64,
) -> bool {
    geometry
        .into()
        .flipped(base.flip_h, base.flip_v)
        .signed_distance(base.width, base.height, to_local(base, point))
        <= -band
}

/// 「阻止边缘拾取」的文本框点选：点要落在外框以内、并且离四条边比 `band` 远才算命中。
pub fn hit_rect_interior(base: &ElementBase, point: Point, band: f64) -> bool {
    let local = to_local(base, point);
    rounded_rect_sdf(local.x, local.y, base.width, base.height, 0.0) <= -band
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
            layer_id: None,
            protection: Default::default(),
            link: None,
            note: None,
            note_content: None,
            shape_number: None,
            attachments: None,
            properties: None,
            fold: None,
            branch_hidden: false,
            timeline: None,
            container_id: None,
            mermaid: None,
            tooltip: None,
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
    fn point_in_polygon_counts_windings() {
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
        // 两种绕向都算内部；环绕数按绕向累加（屏幕坐标系里顺时针为正）：同向套两圈是 2、反向抵成 0
        let clockwise = [
            Point::new(0.0, 0.0),
            Point::new(10.0, 0.0),
            Point::new(10.0, 10.0),
            Point::new(0.0, 10.0),
        ];
        assert_eq!(winding_number(Point::new(5.0, 5.0), &clockwise), 1);
        assert_eq!(winding_number(Point::new(15.0, 5.0), &clockwise), 0);
        let twice = [clockwise, clockwise].concat();
        assert_eq!(winding_number(Point::new(5.0, 5.0), &twice), 2);
        let counter = [clockwise[0], clockwise[3], clockwise[2], clockwise[1]];
        assert_eq!(
            winding_number(Point::new(5.0, 5.0), &[clockwise, counter].concat()),
            0
        );
        assert_eq!(winding_number(Point::new(5.0, 5.0), &clockwise[..2]), 0);
    }

    /// 符号包符号（直接构造，不走装载校验）：默认 100×100，轮廓写在单位框里。
    fn stencil(outline: &str) -> Geometry {
        Geometry::from(std::sync::Arc::new(crate::engine::stencil::StencilDef {
            text_frame: None,
            id: "s".to_string(),
            name: "s".to_string(),
            width: 100.0,
            height: 100.0,
            aspect: crate::engine::stencil::PackAspect::Variable,
            outline: outline.to_string(),
            details: String::new(),
            filled: true,
        }))
    }

    #[test]
    fn every_diamond_edge_is_hittable() {
        // 菱形 100×60：左上斜边 (0,30)–(50,0) 的中点 (25,15)，沿朝外的法线挪 2
        let edge_length = (50.0f64 * 50.0 + 30.0 * 30.0).sqrt();
        let normal = Point::new(-30.0 / edge_length, -50.0 / edge_length);
        let outside = Point::new(25.0, 15.0).add(normal.scale(2.0));
        let diamond = base(0.0, 0.0, 100.0, 60.0, 0.0);
        // 有符号距离就是 2（旧实现量距离时漏了「末点回到起点」那条边，算出来是 29）
        assert_close(
            shape_signed_distance(ShapeKind::Diamond, 100.0, 60.0, 0.0, outside),
            2.0,
        );
        // 空心：贴着这条边应命中；离它远了不命中
        assert!(hit_shape(
            &diamond,
            ShapeKind::Diamond,
            0.0,
            outside,
            false,
            3.0
        ));
        assert!(!hit_shape(
            &diamond,
            ShapeKind::Diamond,
            0.0,
            Point::new(25.0, 15.0).add(normal.scale(6.0)),
            false,
            3.0
        ));
        // 实心：这条边的外侧容差以内也算，越出容差不算
        assert!(hit_shape(
            &diamond,
            ShapeKind::Diamond,
            0.0,
            outside,
            true,
            3.0
        ));
        assert!(!hit_shape(
            &diamond,
            ShapeKind::Diamond,
            0.0,
            Point::new(25.0, 15.0).add(normal.scale(6.0)),
            true,
            3.0
        ));
        // 四条边都一样：各自的中点沿真正的法线挪 2，距离都是 2
        let center = Point::new(50.0, 30.0);
        for (from, to) in [
            (Point::new(50.0, 0.0), Point::new(100.0, 30.0)),
            (Point::new(100.0, 30.0), Point::new(50.0, 60.0)),
            (Point::new(50.0, 60.0), Point::new(0.0, 30.0)),
            (Point::new(0.0, 30.0), Point::new(50.0, 0.0)),
        ] {
            let middle = from.lerp(to, 0.5);
            let direction = to.sub(from);
            let mut normal = Point::new(direction.y, -direction.x).scale(1.0 / direction.length());
            if normal.dot(middle.sub(center)) < 0.0 {
                normal = normal.scale(-1.0);
            }
            assert_close(
                shape_signed_distance(
                    ShapeKind::Diamond,
                    100.0,
                    60.0,
                    0.0,
                    middle.add(normal.scale(2.0)),
                ),
                2.0,
            );
        }
    }

    #[test]
    fn compound_outlines_follow_the_nonzero_fill_rule() {
        // 外圈与内圈同向绕：nonzero 下中间没有洞，整块都是内部（界面画出来的就是这样）
        let same_way = stencil(
            "M0 0.5 A0.5 0.5 0 1 1 1 0.5 A0.5 0.5 0 1 1 0 0.5 Z M0.2 0.5 A0.3 0.3 0 1 1 0.8 0.5 A0.3 0.3 0 1 1 0.2 0.5 Z",
        );
        // 反向绕：中间是洞
        let with_hole = stencil(
            "M0 0.5 A0.5 0.5 0 1 1 1 0.5 A0.5 0.5 0 1 1 0 0.5 Z M0.2 0.5 A0.3 0.3 0 1 0 0.8 0.5 A0.3 0.3 0 1 0 0.2 0.5 Z",
        );
        let ring = base(0.0, 0.0, 100.0, 100.0, 0.0);
        let center = Point::new(50.0, 50.0);
        assert!(shape_signed_distance(same_way.clone(), 100.0, 100.0, 0.0, center) < 0.0);
        assert!(hit_shape(&ring, same_way, 0.0, center, true, 0.5));
        assert!(shape_signed_distance(with_hole.clone(), 100.0, 100.0, 0.0, center) > 19.0);
        assert!(!hit_shape(&ring, with_hole.clone(), 0.0, center, true, 0.5));
        // 两圈之间两种都是内部
        assert!(hit_shape(
            &ring,
            with_hole,
            0.0,
            Point::new(85.0, 50.0),
            true,
            0.5
        ));
        // 五角星一笔画成（自相交的五边形）：中间的五边形被绕了两圈，nonzero 下是实心的
        let pentagram =
            stencil("M0.5 0 L0.79389 0.90451 L0.02447 0.34549 L0.97553 0.34549 L0.20611 0.90451 Z");
        assert_eq!(
            winding_number(
                center,
                &shapes::outline_points(pentagram.clone(), 100.0, 100.0)[0]
            ),
            2
        );
        assert!(hit_shape(&ring, pentagram, 0.0, center, true, 0.5));
    }

    #[test]
    fn detail_lines_are_hittable_strokes() {
        // 空心的网格框：内部的分隔线是看得见的笔画，点在它附近应命中
        let grid = base(0.0, 0.0, 180.0, 120.0, 0.0);
        assert!(hit_shape(
            &grid,
            ShapeKind::Grid,
            0.0,
            Point::new(60.0, 30.0),
            false,
            3.0
        ));
        assert!(hit_shape(
            &grid,
            ShapeKind::Grid,
            0.0,
            Point::new(100.0, 40.0),
            false,
            3.0
        ));
        // 离所有的线都远：中间照样点得穿
        assert!(!hit_shape(
            &grid,
            ShapeKind::Grid,
            0.0,
            Point::new(90.0, 20.0),
            false,
            3.0
        ));
        // 「或」门：圆里的十字线
        let or = base(0.0, 0.0, 100.0, 100.0, 0.0);
        assert!(hit_shape(
            &or,
            ShapeKind::Or,
            0.0,
            Point::new(50.0, 25.0),
            false,
            3.0
        ));
        assert!(hit_shape(
            &or,
            ShapeKind::Or,
            0.0,
            Point::new(25.0, 50.0),
            false,
            3.0
        ));
        // 实心的多文档：后面两张纸的顶边在主轮廓外面，点在它附近也算命中；离线远了不算
        let docs = base(0.0, 0.0, 130.0, 80.0, 0.0);
        assert!(hit_shape(
            &docs,
            ShapeKind::MultiDocument,
            0.0,
            Point::new(10.0, 1.0),
            true,
            3.0
        ));
        assert!(!hit_shape(
            &docs,
            ShapeKind::MultiDocument,
            0.0,
            Point::new(5.0, 8.0),
            true,
            3.0
        ));
        // 细节线跟着图形一起镜像：带条纹的箭头水平翻转后，条纹挪到右边的箭头里
        let mut striped = base(0.0, 0.0, 120.0, 60.0, 0.0);
        assert!(!hit_shape(
            &striped,
            ShapeKind::StripedArrow,
            0.0,
            Point::new(96.0, 30.0),
            false,
            3.0
        ));
        striped.flip_h = true;
        assert!(hit_shape(
            &striped,
            ShapeKind::StripedArrow,
            0.0,
            Point::new(96.0, 30.0),
            false,
            3.0
        ));
    }

    #[test]
    fn open_symbols_do_not_hit_the_closing_edge_they_never_had() {
        // 空心的左括号（30×100）：画出来的只有上横、竖、下横三条线；
        // 「末点回到起点」那条右边的竖线并不存在，点在它附近不该命中（旧实现按闭合多边形量距离）
        let bracket = base(0.0, 0.0, 30.0, 100.0, 0.0);
        assert!(!hit_shape(
            &bracket,
            ShapeKind::BracketLeft,
            0.0,
            Point::new(29.0, 70.0),
            false,
            3.0
        ));
        assert!(!hit_shape(
            &bracket,
            ShapeKind::BracketLeft,
            0.0,
            Point::new(28.0, 50.0),
            false,
            3.0
        ));
        // 画出来的三条线照常命中
        for point in [
            Point::new(-2.0, 50.0),
            Point::new(15.0, -2.0),
            Point::new(20.0, 102.0),
        ] {
            assert!(
                hit_shape(&bracket, ShapeKind::BracketLeft, 0.0, point, false, 3.0),
                "{point:?}"
            );
        }
        // 大括号同理：上下两端之间没有那条竖线
        let brace = base(0.0, 0.0, 30.0, 100.0, 0.0);
        assert!(!hit_shape(
            &brace,
            ShapeKind::BraceLeft,
            0.0,
            Point::new(29.0, 60.0),
            false,
            3.0
        ));
        assert!(hit_shape(
            &brace,
            ShapeKind::BraceLeft,
            0.0,
            Point::new(-2.0, 50.0),
            false,
            3.0
        ));
        // 实心形状的开放轮廓：填充范围照旧按首尾相连算，但外面那条并不存在的边不可命中
        let open = stencil("M0.1 0.1 L0.9 0.1 L0.9 0.9 L0.1 0.9");
        let element = base(0.0, 0.0, 100.0, 100.0, 0.0);
        assert!(hit_shape(
            &element,
            open.clone(),
            0.0,
            Point::new(50.0, 50.0),
            true,
            0.5
        ));
        // 右边 x=90 的线画出来了：贴着它命中
        assert!(hit_shape(
            &element,
            open.clone(),
            0.0,
            Point::new(91.0, 50.0),
            true,
            3.0
        ));
        // 「末点回到起点」那条左边的线没有画出来：贴着它不命中（按闭合多边形量，它离边只有 1）
        assert!(!hit_shape(
            &element,
            open.clone(),
            0.0,
            Point::new(9.0, 50.0),
            true,
            3.0
        ));
    }

    #[test]
    fn rounded_rect_is_hit_where_it_is_drawn() {
        // 300×200 的圆角矩形：半径按短边成比例是 32。圆弧的 45° 点在轮廓上
        let radius = 32.0;
        let on_arc = Point::new(
            radius - radius * std::f64::consts::FRAC_1_SQRT_2,
            radius - radius * std::f64::consts::FRAC_1_SQRT_2,
        );
        let rounded = base(0.0, 0.0, 300.0, 200.0, 0.0);
        assert_close(
            shape_signed_distance(ShapeKind::RoundedRectangle, 300.0, 200.0, 0.0, on_arc),
            0.0,
        );
        // 空心：贴着圆弧应命中（旧实现拿定值 16 量，这一点离圆角 6.6，点不中）
        assert!(hit_shape(
            &rounded,
            ShapeKind::RoundedRectangle,
            16.0,
            on_arc,
            false,
            3.0
        ));
        // 被圆角切掉的那一小块在外面
        assert!(
            shape_signed_distance(
                ShapeKind::RoundedRectangle,
                300.0,
                200.0,
                0.0,
                Point::new(4.0, 4.0)
            ) > 0.0
        );
        // 老参数 radius 不再参与判定（旧调用点传的是默认尺寸下的 16）
        assert_eq!(
            shape_signed_distance(ShapeKind::RoundedRectangle, 300.0, 200.0, 16.0, on_arc),
            shape_signed_distance(ShapeKind::RoundedRectangle, 300.0, 200.0, 0.0, on_arc)
        );
        // 四个角都一样：镜像之后圆弧还在角上
        let mut flipped = rounded.clone();
        flipped.flip_h = true;
        flipped.flip_v = true;
        assert!(hit_shape(
            &flipped,
            ShapeKind::RoundedRectangle,
            0.0,
            Point::new(300.0 - on_arc.x, 200.0 - on_arc.y),
            false,
            3.0
        ));
        // 默认尺寸下半径还是 16：直边中点与圆弧的 45° 点都在轮廓上
        let default = base(0.0, 0.0, 160.0, 100.0, 0.0);
        let quarter = 16.0 - 16.0 * std::f64::consts::FRAC_1_SQRT_2;
        assert_close(
            shape_signed_distance(
                ShapeKind::RoundedRectangle,
                160.0,
                100.0,
                0.0,
                Point::new(quarter, quarter),
            ),
            0.0,
        );
        assert!(hit_shape(
            &default,
            ShapeKind::RoundedRectangle,
            0.0,
            Point::new(quarter, quarter),
            false,
            3.0
        ));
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

    #[test]
    fn interior_hit_excludes_the_band_along_the_stroke() {
        let rect = base(0.0, 0.0, 100.0, 50.0, 0.0);
        // 边缘带 = 描边半宽 + 4 屏幕像素 ÷ 缩放
        let band = edge_band(1.0, 1.0);
        assert_close(band, 4.5);
        assert_close(edge_band(1.0, 2.0), 2.5);
        assert_close(edge_band(3.0, 1.0), 5.5);
        // 中心命中
        assert!(hit_shape_interior(
            &rect,
            ShapeKind::Rectangle,
            Point::new(50.0, 25.0),
            band
        ));
        // 贴着描边的一圈不命中：描边外 1pt、描边上、描边内 4pt
        for point in [(99.0, 25.0), (100.0, 25.0), (96.0, 25.0), (50.0, 3.0)] {
            assert!(
                !hit_shape_interior(
                    &rect,
                    ShapeKind::Rectangle,
                    Point::new(point.0, point.1),
                    band
                ),
                "{point:?} 在边缘带里"
            );
            // 对照：普通点选下这些都命中
            assert!(hit_shape(
                &rect,
                ShapeKind::Rectangle,
                0.0,
                Point::new(point.0, point.1),
                true,
                band
            ));
        }
        // 离描边比带宽才命中
        assert!(hit_shape_interior(
            &rect,
            ShapeKind::Rectangle,
            Point::new(95.0, 25.0),
            band
        ));
        assert!(hit_shape_interior(
            &rect,
            ShapeKind::Rectangle,
            Point::new(50.0, 5.0),
            band
        ));
        // 旋转过的图形照样在局部坐标里判
        let turned = base(0.0, 0.0, 100.0, 50.0, 90.0);
        assert!(hit_shape_interior(
            &turned,
            ShapeKind::Rectangle,
            Point::new(50.0, 25.0),
            band
        ));
        assert!(!hit_shape_interior(
            &turned,
            ShapeKind::Rectangle,
            Point::new(50.0, -22.0),
            band
        ));
        // 文本框：同一个带宽
        assert!(hit_rect_interior(&rect, Point::new(50.0, 25.0), band));
        assert!(!hit_rect_interior(&rect, Point::new(96.0, 25.0), band));
        assert!(!hit_rect_interior(&rect, Point::new(103.0, 25.0), band));
        assert!(hit_rect_interior(&rect, Point::new(95.0, 25.0), band));
    }
}
