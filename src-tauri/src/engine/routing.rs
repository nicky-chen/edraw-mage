//! 布线：把「端点 + 用户拐点」变成渲染可用的路径几何。
//!
//! - 直线：折线（允许经过用户拐点）；
//! - 直角折线：按「出发轴 / 到达轴」组合出单拐或 S 形，用户拐点作为轴对齐的途经点逐段接入；
//! - 曲线：按切线方向的三次贝塞尔链（每段控制点取段长的 1/3，拐点处切线取相邻段方向的平均）。
//!
//! 端点坐标与出线方向由 `ports` 解析；这里只做纯几何。

use crate::engine::geom::Point;
use crate::engine::model::ConnectorKind;

/// 一条连接线的路由结果。
#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    /// 折线：相邻点连直线（直线与直角折线共用）。
    Polyline(Vec<Point>),
    /// 三次贝塞尔链：每段 `[起点, 控制1, 控制2, 终点]`，段与段首尾相接。
    Cubic(Vec<[Point; 4]>),
}

/// 轴向。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Axis {
    Horizontal,
    Vertical,
}

fn axis_of(direction: Point) -> Axis {
    if direction.x.abs() >= direction.y.abs() {
        Axis::Horizontal
    } else {
        Axis::Vertical
    }
}

/// 布线。
/// - `start_dir` / `end_dir`：端点出线方向（钉在元素上时是端口法向）；`None` 表示自由端，
///   方向由相邻段决定。
/// - `waypoints`：用户拖出来的拐点（文档坐标，按给定顺序经过）。
pub fn route(
    kind: ConnectorKind,
    start: Point,
    start_dir: Option<Point>,
    end: Point,
    end_dir: Option<Point>,
    waypoints: &[Point],
) -> Route {
    match kind {
        ConnectorKind::Straight | ConnectorKind::Orthogonal => {
            let mut points = vec![start];
            if matches!(kind, ConnectorKind::Straight) {
                points.extend_from_slice(waypoints);
                points.push(end);
            } else {
                points.extend(orthogonal_segments(
                    start, start_dir, end, end_dir, waypoints,
                ));
            }
            Route::Polyline(cleanup_polyline(points))
        }
        ConnectorKind::Curved => {
            Route::Cubic(curved_segments(start, start_dir, end, end_dir, waypoints))
        }
    }
}

/// 直角折线：途经点逐段接肘形折线。
fn orthogonal_segments(
    start: Point,
    start_dir: Option<Point>,
    end: Point,
    end_dir: Option<Point>,
    waypoints: &[Point],
) -> Vec<Point> {
    let mut out = Vec::new();
    let mut current = start;
    // 当前段的走向轴：出线方向给的，否则取起终点方向
    let mut current_axis = match start_dir {
        Some(dir) => axis_of(dir),
        None => axis_of(end.sub(start)),
    };

    let mut targets: Vec<Point> = waypoints.to_vec();
    targets.push(end);
    for (i, target) in targets.iter().enumerate() {
        let is_last = i + 1 == targets.len();
        let to_axis = if is_last { end_dir.map(axis_of) } else { None };
        let elbow = elbow_points(current, *target, current_axis, to_axis);
        out.extend(elbow.0);
        current_axis = elbow.1;
        current = *target;
    }
    out
}

/// 从 `from` 到 `to` 的肘形折线（不含 `from`）：返回（途经点, 到达轴）。
/// `to_axis` 为 `None` 时取出发轴的垂直轴（单拐）。
fn elbow_points(
    from: Point,
    to: Point,
    from_axis: Axis,
    to_axis: Option<Axis>,
) -> (Vec<Point>, Axis) {
    let to_axis = to_axis.unwrap_or(match from_axis {
        Axis::Horizontal => Axis::Vertical,
        Axis::Vertical => Axis::Horizontal,
    });
    if from.dist(to) <= 1e-6 {
        return (vec![to], to_axis);
    }
    let points = match (from_axis, to_axis) {
        (Axis::Horizontal, Axis::Vertical) => vec![Point::new(to.x, from.y), to],
        (Axis::Vertical, Axis::Horizontal) => vec![Point::new(from.x, to.y), to],
        // 同轴：S 形（中段垂直于该轴）
        (Axis::Horizontal, Axis::Horizontal) => {
            let middle_x = (from.x + to.x) / 2.0;
            vec![Point::new(middle_x, from.y), Point::new(middle_x, to.y), to]
        }
        (Axis::Vertical, Axis::Vertical) => {
            let middle_y = (from.y + to.y) / 2.0;
            vec![Point::new(from.x, middle_y), Point::new(to.x, middle_y), to]
        }
    };
    (points, to_axis)
}

/// 曲线：贝塞尔链。端点切向由出线方向给，拐点切向取相邻段方向的平均。
fn curved_segments(
    start: Point,
    start_dir: Option<Point>,
    end: Point,
    end_dir: Option<Point>,
    waypoints: &[Point],
) -> Vec<[Point; 4]> {
    let mut points = vec![start];
    points.extend(waypoints.iter().copied().filter(|w| w.dist(start) > 1e-6));
    points.push(end);
    points = cleanup_polyline(points);
    if points.len() < 2 {
        return Vec::new();
    }

    let segment_dir = |a: Point, b: Point| -> Point {
        let d = b.sub(a);
        let length = d.length();
        if length <= f64::EPSILON {
            Point::new(1.0, 0.0)
        } else {
            d.scale(1.0 / length)
        }
    };

    let n = points.len();
    let mut tangents: Vec<Point> = Vec::with_capacity(n);
    for i in 0..n {
        // 切向统一存「行进方向」：起点的出线方向即行进方向；终点的端点方向是端口朝外
        // 的法向，行进方向取其反向；拐点取相邻两段方向的平均。
        let tangent = match i {
            0 => start_dir.unwrap_or(segment_dir(points[0], points[1])),
            i if i + 1 == n => end_dir
                .map(|dir| dir.scale(-1.0))
                .unwrap_or_else(|| segment_dir(points[n - 2], points[n - 1])),
            _ => {
                let incoming = segment_dir(points[i - 1], points[i]);
                let outgoing = segment_dir(points[i], points[i + 1]);
                let sum = incoming.add(outgoing);
                let length = sum.length();
                if length <= f64::EPSILON {
                    outgoing
                } else {
                    sum.scale(1.0 / length)
                }
            }
        };
        tangents.push(tangent);
    }

    (0..n - 1)
        .map(|i| {
            let (a, b) = (points[i], points[i + 1]);
            let length = a.dist(b) / 3.0;
            [
                a,
                a.add(tangents[i].scale(length)),
                b.sub(tangents[i + 1].scale(length)),
                b,
            ]
        })
        .collect()
}

/// 把路线摊平成折线（贝塞尔按 `samples` 段采样）。命中判定与箭头定位都用它。
pub fn flatten(route: &Route, samples: usize) -> Vec<Point> {
    let samples = samples.max(2);
    match route {
        Route::Polyline(points) => points.clone(),
        Route::Cubic(segments) => {
            let mut out = Vec::new();
            for segment in segments {
                let [start, c1, c2, end] = *segment;
                for i in 0..samples {
                    let t = i as f64 / (samples - 1) as f64;
                    out.push(cubic_point(start, c1, c2, end, t));
                }
            }
            if let Some(last) = segments.last() {
                out.push(last[3]);
            }
            out
        }
    }
}

/// 三次贝塞尔在参数 t 处的点。
fn cubic_point(p0: Point, p1: Point, p2: Point, p3: Point, t: f64) -> Point {
    let inv = 1.0 - t;
    let a = inv * inv * inv;
    let b = 3.0 * inv * inv * t;
    let c = 3.0 * inv * t * t;
    let d = t * t * t;
    Point::new(
        a * p0.x + b * p1.x + c * p2.x + d * p3.x,
        a * p0.y + b * p1.y + c * p2.y + d * p3.y,
    )
}

/// 清理折线：去掉重合点，合并同轴的连续共线点。
fn cleanup_polyline(points: Vec<Point>) -> Vec<Point> {
    let mut deduped: Vec<Point> = Vec::with_capacity(points.len());
    for point in points {
        if deduped.last().is_none_or(|last| last.dist(point) > 1e-6) {
            deduped.push(point);
        }
    }
    // 合并共线（只对轴对齐有意义；斜线上的三点共线概率极低，不做）
    let mut merged = deduped;
    loop {
        let before = merged.len();
        let mut compacted: Vec<Point> = Vec::with_capacity(merged.len());
        compacted.push(merged[0]);
        for i in 1..merged.len().saturating_sub(1) {
            let (a, b, c) = (merged[i - 1], merged[i], merged[i + 1]);
            let collinear = ((a.x - b.x).abs() < 1e-6 && (b.x - c.x).abs() < 1e-6)
                || ((a.y - b.y).abs() < 1e-6 && (b.y - c.y).abs() < 1e-6);
            if !collinear {
                compacted.push(b);
            }
        }
        if merged.len() >= 2 {
            compacted.push(*merged.last().expect("非空"));
        }
        merged = compacted;
        if merged.len() == before || merged.len() <= 2 {
            break;
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point(x: f64, y: f64) -> Point {
        Point::new(x, y)
    }

    fn polyline(route: Route) -> Vec<Point> {
        match route {
            Route::Polyline(points) => points,
            Route::Cubic(_) => panic!("应为折线"),
        }
    }

    fn assert_points(actual: &[Point], expected: &[(f64, f64)]) {
        let actual: Vec<(f64, f64)> = actual.iter().map(|p| (p.x, p.y)).collect();
        for (a, e) in actual.iter().zip(expected) {
            assert!(
                (a.0 - e.0).abs() < 1e-6 && (a.1 - e.1).abs() < 1e-6,
                "{actual:?} ≠ {expected:?}"
            );
        }
        assert_eq!(actual.len(), expected.len(), "{actual:?} ≠ {expected:?}");
    }

    const RIGHT: Point = Point::new(1.0, 0.0);
    const LEFT: Point = Point::new(-1.0, 0.0);
    const DOWN: Point = Point::new(0.0, 1.0);
    const UP: Point = Point::new(0.0, -1.0);

    #[test]
    fn straight_line_is_two_points() {
        let result = route(
            ConnectorKind::Straight,
            point(0.0, 0.0),
            None,
            point(100.0, 50.0),
            None,
            &[],
        );
        assert_points(&polyline(result), &[(0.0, 0.0), (100.0, 50.0)]);
    }

    #[test]
    fn straight_line_passes_through_waypoints() {
        let waypoints = [point(30.0, 10.0), point(60.0, 40.0)];
        let result = route(
            ConnectorKind::Straight,
            point(0.0, 0.0),
            None,
            point(100.0, 50.0),
            None,
            &waypoints,
        );
        assert_points(
            &polyline(result),
            &[(0.0, 0.0), (30.0, 10.0), (60.0, 40.0), (100.0, 50.0)],
        );
    }

    #[test]
    fn orthogonal_collapses_to_a_straight_line_when_aligned() {
        // 左图的右端口 → 右图的左端口（同一水平线）
        let result = route(
            ConnectorKind::Orthogonal,
            point(0.0, 50.0),
            Some(RIGHT),
            point(100.0, 50.0),
            Some(LEFT),
            &[],
        );
        assert_points(&polyline(result), &[(0.0, 50.0), (100.0, 50.0)]);
    }

    #[test]
    fn orthogonal_same_axis_uses_an_s_shape() {
        // 两端都水平出线但错位：S 形（中段竖直）
        let result = route(
            ConnectorKind::Orthogonal,
            point(0.0, 0.0),
            Some(RIGHT),
            point(100.0, 80.0),
            Some(LEFT),
            &[],
        );
        assert_points(
            &polyline(result),
            &[(0.0, 0.0), (50.0, 0.0), (50.0, 80.0), (100.0, 80.0)],
        );
        // 两端都竖直出线：中段水平
        let result = route(
            ConnectorKind::Orthogonal,
            point(0.0, 0.0),
            Some(DOWN),
            point(100.0, 80.0),
            Some(UP),
            &[],
        );
        assert_points(
            &polyline(result),
            &[(0.0, 0.0), (0.0, 40.0), (100.0, 40.0), (100.0, 80.0)],
        );
    }

    #[test]
    fn orthogonal_different_axes_use_a_single_bend() {
        // 水平出、竖直到：拐点在 (end.x, start.y)
        let result = route(
            ConnectorKind::Orthogonal,
            point(0.0, 0.0),
            Some(RIGHT),
            point(100.0, 80.0),
            None,
            &[],
        );
        assert_points(
            &polyline(result),
            &[(0.0, 0.0), (100.0, 0.0), (100.0, 80.0)],
        );
        // 竖直出、水平到：拐点在 (start.x, end.y)
        let result = route(
            ConnectorKind::Orthogonal,
            point(0.0, 0.0),
            Some(DOWN),
            point(100.0, 80.0),
            None,
            &[],
        );
        assert_points(&polyline(result), &[(0.0, 0.0), (0.0, 80.0), (100.0, 80.0)]);
    }

    #[test]
    fn orthogonal_routes_through_user_waypoints() {
        // 水平出线，途经 (60, 30)，竖直到达
        let waypoints = [point(60.0, 30.0)];
        let result = route(
            ConnectorKind::Orthogonal,
            point(0.0, 0.0),
            Some(RIGHT),
            point(120.0, 90.0),
            Some(UP),
            &waypoints,
        );
        // 途经点先接一拐到 (60,0)→(60,30)，再对竖直到达走 S 形：中段 y = (30+90)/2 = 60。
        // (60,30) 落在 (60,0)→(60,60) 这段竖线上（共线合并），路线仍然穿过它。
        assert_points(
            &polyline(result),
            &[
                (0.0, 0.0),
                (60.0, 0.0),
                (60.0, 60.0),
                (120.0, 60.0),
                (120.0, 90.0),
            ],
        );
    }

    #[test]
    fn orthogonal_without_directions_guesses_from_endpoints() {
        // 没有出线方向：起终点走向决定首段轴向（斜向 → 水平优先）
        let result = route(
            ConnectorKind::Orthogonal,
            point(0.0, 0.0),
            None,
            point(100.0, 80.0),
            None,
            &[],
        );
        assert_points(
            &polyline(result),
            &[(0.0, 0.0), (100.0, 0.0), (100.0, 80.0)],
        );
    }

    #[test]
    fn curved_without_waypoints_is_a_single_cubic() {
        let result = route(
            ConnectorKind::Curved,
            point(0.0, 0.0),
            Some(RIGHT),
            point(100.0, 0.0),
            Some(LEFT),
            &[],
        );
        let Route::Cubic(segments) = result else {
            panic!("应为贝塞尔链");
        };
        assert_eq!(segments.len(), 1);
        let [start, c1, c2, end] = segments[0];
        assert_points(
            &[start, c1, c2, end],
            &[
                (0.0, 0.0),
                (100.0 / 3.0, 0.0),
                (200.0 / 3.0, 0.0),
                (100.0, 0.0),
            ],
        );
    }

    #[test]
    fn curved_chains_through_waypoints_with_blended_tangents() {
        let waypoints = [point(50.0, 30.0)];
        let result = route(
            ConnectorKind::Curved,
            point(0.0, 0.0),
            Some(RIGHT),
            point(100.0, 0.0),
            Some(LEFT),
            &waypoints,
        );
        let Route::Cubic(segments) = result else {
            panic!("应为贝塞尔链");
        };
        assert_eq!(segments.len(), 2);
        // 首段从起点出发、控制点在出线方向上
        assert!((segments[0][1].y).abs() < 1e-6, "{segments:?}");
        // 末段到达终点、第二控制点在到达方向上
        assert!((segments[1][2].y).abs() < 1e-6, "{segments:?}");
        // 段与段首尾相接
        assert!((segments[0][3].x - segments[1][0].x).abs() < 1e-6);
        assert!((segments[0][3].y - segments[1][0].y).abs() < 1e-6);
        assert!((segments[0][3].x - 50.0).abs() < 1e-6, "拐点必须被经过");
    }

    #[test]
    fn polyline_cleanup_removes_duplicates_and_collinear_points() {
        let cleaned = cleanup_polyline(vec![
            point(0.0, 0.0),
            point(0.0, 0.0),
            point(50.0, 0.0),
            point(80.0, 0.0),
            point(80.0, 40.0),
            point(80.0, 40.0),
        ]);
        assert_points(&cleaned, &[(0.0, 0.0), (80.0, 0.0), (80.0, 40.0)]);
    }

    #[test]
    fn degenerate_route_between_identical_points_is_one_point() {
        let result = route(
            ConnectorKind::Orthogonal,
            point(5.0, 5.0),
            Some(RIGHT),
            point(5.0, 5.0),
            None,
            &[],
        );
        let points = polyline(result);
        assert!(points.len() <= 2, "{points:?}");
        // 所有点重合，清理后只剩一个
        assert!(points.len() == 1, "{points:?}");
    }
}
