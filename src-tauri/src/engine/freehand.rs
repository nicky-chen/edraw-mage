//! 自由曲线连接线：采样、平滑与线型互转的纯几何。
//!
//! 曲线是经过「起点 → 采样点 → 终点」的向心 Catmull-Rom 样条，每段写成一段三次贝塞尔
//! （[`segments`]）：曲线严格经过每个采样点，相邻段在采样点处切线连续。向心参数化按相邻点的
//! 距离定节点间距，采样点疏密不均、急转或折返时也不会打结、过冲。
//!
//! 采样点之间的最小间距是 [`SAMPLE_SPACING`]（文档单位，不随缩放变）：拖动时指针离开上一个
//! 采样点这么远才记下一个，所以一条线上的点数与它画了多长成正比，停着不动不会攒点。

use crate::engine::geom::Point;
use crate::engine::routing::{flatten, Route};

/// 采样点之间的最小间距（pt）。
pub const SAMPLE_SPACING: f64 = 4.0;
/// 一条自由曲线最多记这么多采样点：再长的笔画从这以后直着连到终点。
pub const MAX_SAMPLES: usize = 2000;
/// 向心参数化的指数（0.5 = 向心 Catmull-Rom）。
const ALPHA: f64 = 0.5;
/// 判为重合的距离：这么近的两点算同一个点。
const COINCIDE: f64 = 1e-6;

/// 拖动经过 `point`：离上一个采样点（第一个采样点看起点 `from`）至少 [`SAMPLE_SPACING`]
/// 才记下来。采到上限 [`MAX_SAMPLES`] 之后不再记。
pub fn push_sample(samples: &mut Vec<Point>, from: Point, point: Point) {
    if samples.len() >= MAX_SAMPLES {
        return;
    }
    let last = samples.last().copied().unwrap_or(from);
    if last.dist(point) >= SAMPLE_SPACING {
        samples.push(point);
    }
}

/// 收尾：去掉紧挨终点的尾部采样点。终点吸附到胶点上时指针多半差着几pt，末尾的采样点
/// 会比终点更远——留着，曲线到最后会折回一个小钩。
pub fn trim_tail(samples: &mut Vec<Point>, end: Point) {
    while samples
        .last()
        .is_some_and(|last| last.dist(end) < SAMPLE_SPACING)
    {
        samples.pop();
    }
}

/// 把一条路线按弧长等距重采样成自由曲线的采样点（线型改成自由曲线时用）：沿摊平的路线
/// 每隔 `spacing` 取一点，不含两端。路线是一条直线时没有采样点（两端连起来就是它）。
pub fn resample(route: &Route, spacing: f64) -> Vec<Point> {
    let flat = flatten(route, RESAMPLE_SEGMENTS);
    let Some((first, rest)) = flat.split_first() else {
        return Vec::new();
    };
    let Some(last) = flat.last() else {
        return Vec::new();
    };
    if spacing.is_nan() || spacing <= 0.0 || first.dist(*last) < COINCIDE {
        return Vec::new();
    }
    let total: f64 = rest
        .iter()
        .scan(*first, |previous, point| {
            let length = previous.dist(*point);
            *previous = *point;
            Some(length)
        })
        .sum();
    let mut samples = Vec::new();
    // 按弧长走：`walked` 是当前段起点的弧长位置，`target` 是下一个采样点的弧长位置
    let (mut walked, mut target) = (0.0, spacing);
    'walk: for segment in flat.windows(2) {
        let (a, b) = (segment[0], segment[1]);
        let length = a.dist(b);
        while target <= walked + length {
            // 终点跟前（1pt 内）不再放点：末段太短，曲线到终点时不好收
            if target > total - 1.0 {
                break 'walk;
            }
            samples.push(a.lerp(b, along(length, target - walked)));
            target += spacing;
        }
        walked += length;
    }
    // 两端的连线就是这条路线：不用采样点
    if samples
        .iter()
        .all(|sample| distance_to_segment(*sample, *first, *last) <= COINCIDE)
    {
        return Vec::new();
    }
    samples
}

/// 段内比例：段的长度不是正数时落在起点上；贴着两头（浮点误差）时直接取端点。
fn along(length: f64, distance: f64) -> f64 {
    if length.is_nan() || length <= 0.0 {
        return 0.0;
    }
    let t = distance / length;
    if t < COINCIDE {
        0.0
    } else if 1.0 - t < COINCIDE {
        1.0
    } else {
        t
    }
}

/// 重采样时把曲线摊成折线的每段采样数：弯得厉害的曲线，摊粗了采样点会偏离曲线。
const RESAMPLE_SEGMENTS: usize = 96;

/// 点到线段的距离。
fn distance_to_segment(point: Point, a: Point, b: Point) -> f64 {
    let span = b.sub(a);
    let length = span.length();
    if length <= f64::EPSILON {
        return point.dist(a);
    }
    let along = point.sub(a).dot(span) / (length * length);
    point.dist(a.lerp(b, along.clamp(0.0, 1.0)))
}

/// 改连接线的线型（线型互转），`page` 是它所在的页（按现有路线采样要解析两端）：
/// - 改成自由曲线：按现有路线采样（[`resample`]，间距 [`SAMPLE_SPACING`]），拐点清掉——
///   曲线照着原来的路线走；
/// - 从自由曲线改成别的：采样点与拐点都清掉，按新线型在两端之间重新布线（手绘的路线不保留）；
/// - 其余线型之间互转：只换线型，拐点照旧。
pub fn change_kind(
    page: &crate::engine::model::Page,
    connector: &mut crate::engine::model::ConnectorElement,
    kind: crate::engine::model::ConnectorKind,
) {
    use crate::engine::model::ConnectorKind;
    if connector.connector == kind {
        return;
    }
    match kind {
        ConnectorKind::Freehand => {
            connector.samples = resample(
                &crate::engine::render::route_of(page, connector),
                SAMPLE_SPACING,
            );
            connector.waypoints.clear();
        }
        ConnectorKind::Bezier => {
            let (start, end, _, _) =
                crate::engine::render::connector_ends(&page.elements, connector);
            connector.samples.clear();
            connector.waypoints = crate::engine::routing::bezier_controls(start, end).to_vec();
        }
        _ if matches!(
            connector.connector,
            ConnectorKind::Freehand | ConnectorKind::Bezier
        ) =>
        {
            connector.samples.clear();
            connector.waypoints.clear();
        }
        _ => {}
    }
    connector.detached_dirs = None;
    connector.connector = kind;
}

/// 手绘平滑的高斯核（5 抽头）：中间权最大、两侧递减，一遍就把采样点上的抖动抹平。
const SMOOTH_KERNEL: [f64; 5] = [1.0, 4.0, 6.0, 4.0, 1.0];
/// 平滑至少要有这么多采样点：更少的笔迹本来就直，平滑反而把清楚的折线抹圆。
const SMOOTH_MIN_SAMPLES: usize = 3;

/// 手绘采样点的平滑（高斯 + 端点镜像）：对「起点 → 采样点 → 终点」这条折线的每个采样点取
/// 邻域加权平均（核 `[1, 4, 6, 4, 1] / 16`）。起点与终点固定不动（笔迹不会漂）；折叠线两端缺的
/// 邻居按端点镜像补（`2·p₀ − p₁` 与 `2·pₙ₋₁ − pₙ₋₂`），所以贴着端点的采样点也不会被拽向端点。
/// 共线的等距采样点原样不动（核的权加起来是 1）。采样点少于 3 个时原样返回。
pub fn smooth(start: Point, end: Point, samples: &[Point]) -> Vec<Point> {
    if samples.len() < SMOOTH_MIN_SAMPLES {
        return samples.to_vec();
    }
    let mut line: Vec<Point> = Vec::with_capacity(samples.len() + 2);
    line.push(start);
    line.extend_from_slice(samples);
    line.push(end);
    let last = line.len() - 1;
    // 第 i 个点：越界按两端镜像（起点、终点本身不参与平滑，只在算邻居时用到）
    let at = |i: isize| -> Point {
        if i < 0 {
            line[0].scale(2.0).sub(line[(-i) as usize])
        } else if i as usize > last {
            let over = i as usize - last;
            line[last].scale(2.0).sub(line[last - over])
        } else {
            line[i as usize]
        }
    };
    (1..=last - 1)
        .map(|i| {
            let mut sum = Point::ZERO;
            for (offset, weight) in SMOOTH_KERNEL.iter().enumerate() {
                let at_index = i as isize + offset as isize - 2;
                sum = sum.add(at(at_index).scale(*weight));
            }
            sum.scale(1.0 / 16.0)
        })
        .collect()
}

/// 「起点 → 采样点 → 终点」的向心 Catmull-Rom 样条，写成首尾相接的三次贝塞尔链
/// （每段 `[起点, 控制1, 控制2, 终点]`）。曲线经过每一个点；相邻的点重合时只算一个。
/// 两端的切向取相邻一段的方向：没有采样点就是两端的连线。少于两个点返回空链。
pub fn segments(start: Point, end: Point, samples: &[Point]) -> Vec<[Point; 4]> {
    let mut points: Vec<Point> = Vec::with_capacity(samples.len() + 2);
    for point in std::iter::once(start)
        .chain(samples.iter().copied())
        .chain(std::iter::once(end))
    {
        if points.last().is_none_or(|last| last.dist(point) > COINCIDE) {
            points.push(point);
        }
    }
    (0..points.len().saturating_sub(1))
        .map(|index| {
            let (p1, p2) = (points[index], points[index + 1]);
            let chord = p2.sub(p1);
            // 这一段的节点间距；两侧邻段的间距（向心：按距离的平方根）
            let span = chord.length().powf(ALPHA);
            let before = index
                .checked_sub(1)
                .map(|at| points[at])
                .filter(|p0| p0.dist(p1) > COINCIDE);
            let after = points
                .get(index + 2)
                .copied()
                .filter(|p3| p3.dist(p2) > COINCIDE);
            let c1 = match before {
                // 切向 (P2 − P0) / (t2 − t0)：端点没有前一个点，取这一段的方向
                Some(p0) => p1.add(p2.sub(p0).scale(span / (3.0 * knot_gap(p1, p0, p2)))),
                None => p1.add(chord.scale(1.0 / 3.0)),
            };
            let c2 = match after {
                Some(p3) => p2.sub(p3.sub(p1).scale(span / (3.0 * knot_gap(p2, p1, p3)))),
                None => p2.sub(chord.scale(1.0 / 3.0)),
            };
            [p1, c1, c2, p2]
        })
        .collect()
}

/// 三个相邻点跨两段的节点间距：`|a − b|^α + |b − c|^α`。
fn knot_gap(a: Point, b: Point, c: Point) -> f64 {
    a.dist(b).powf(ALPHA) + b.dist(c).powf(ALPHA)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point(x: f64, y: f64) -> Point {
        Point::new(x, y)
    }

    fn assert_close(actual: Point, expected: Point) {
        assert!(
            (actual.x - expected.x).abs() < 1e-9 && (actual.y - expected.y).abs() < 1e-9,
            "{actual:?} ≠ {expected:?}"
        );
    }

    /// 三次贝塞尔在 t 处的点。
    fn bezier(segment: [Point; 4], t: f64) -> Point {
        let inv = 1.0 - t;
        let [p0, p1, p2, p3] = segment;
        p0.scale(inv * inv * inv)
            .add(p1.scale(3.0 * inv * inv * t))
            .add(p2.scale(3.0 * inv * t * t))
            .add(p3.scale(t * t * t))
    }

    /// 曲线上离 `point` 最近的距离（每段采 200 点）。
    fn distance_to_curve(segments: &[[Point; 4]], point: Point) -> f64 {
        segments
            .iter()
            .flat_map(|segment| (0..=200).map(move |i| bezier(*segment, i as f64 / 200.0)))
            .map(|sample| sample.dist(point))
            .fold(f64::INFINITY, f64::min)
    }

    #[test]
    fn curve_passes_through_every_sample_and_both_ends() {
        let start = point(0.0, 0.0);
        let end = point(100.0, 40.0);
        let samples = [point(20.0, 30.0), point(50.0, -10.0), point(80.0, 60.0)];
        let curve = segments(start, end, &samples);
        assert_eq!(curve.len(), 4, "n 个点 n − 1 段");
        assert_close(curve[0][0], start);
        assert_close(curve[3][3], end);
        // 相邻段首尾相接：每个采样点既是上一段的终点，也是下一段的起点
        for (index, sample) in samples.iter().enumerate() {
            assert_close(curve[index][3], *sample);
            assert_close(curve[index + 1][0], *sample);
        }
    }

    #[test]
    fn a_line_without_samples_is_a_straight_chord() {
        let curve = segments(point(0.0, 0.0), point(90.0, 0.0), &[]);
        assert_eq!(curve.len(), 1);
        let [a, c1, c2, b] = curve[0];
        assert_close(a, point(0.0, 0.0));
        assert_close(c1, point(30.0, 0.0));
        assert_close(c2, point(60.0, 0.0));
        assert_close(b, point(90.0, 0.0));
        // 两端重合：没有可画的线
        assert!(segments(point(5.0, 5.0), point(5.0, 5.0), &[]).is_empty());
    }

    #[test]
    fn evenly_spaced_collinear_samples_stay_on_the_line() {
        // 直线改成自由曲线：采样点等距共线，曲线不偏离直线
        let samples: Vec<Point> = (1..20).map(|i| point(i as f64 * 5.0, 0.0)).collect();
        for segment in segments(point(0.0, 0.0), point(100.0, 0.0), &samples) {
            for control in segment {
                assert!(control.y.abs() < 1e-9, "{control:?} 离开了直线");
            }
        }
    }

    #[test]
    fn tangents_are_continuous_at_samples() {
        let curve = segments(
            point(0.0, 0.0),
            point(60.0, 0.0),
            &[point(20.0, 40.0), point(40.0, 40.0)],
        );
        // 采样点 1：上一段的到达方向与下一段的出发方向同向
        let incoming = curve[0][3].sub(curve[0][2]);
        let outgoing = curve[1][1].sub(curve[1][0]);
        assert!(
            incoming.cross(outgoing).abs() < 1e-9,
            "{incoming:?} {outgoing:?}"
        );
        assert!(incoming.dot(outgoing) > 0.0, "方向不能反过来");
    }

    #[test]
    fn dense_samples_follow_a_right_angle_without_bulging() {
        // 沿着一条直角折线每 4pt 一个采样点：曲线在每个采样点处平滑地拐过去，离折线不超过半个间距
        let mut samples = Vec::new();
        for i in 1..25 {
            samples.push(point(i as f64 * 4.0, 0.0));
        }
        for i in 0..25 {
            samples.push(point(100.0, i as f64 * 4.0));
        }
        let curve = segments(point(0.0, 0.0), point(100.0, 100.0), &samples);
        for segment in &curve {
            for step in 0..=50 {
                let p = bezier(*segment, step as f64 / 50.0);
                // 离折线（y = 0 或 x = 100）的距离：拐角内外都取两条边的较近者
                let to_polyline = p.y.abs().min((p.x - 100.0).abs());
                assert!(to_polyline <= 2.0, "{p:?} 离折线 {to_polyline}");
            }
        }
    }

    #[test]
    fn duplicates_and_sharp_turnbacks_do_not_produce_nans() {
        // 相邻重合、折返（起点与第二个采样点重合）、单点：都不出 NaN
        for samples in [
            vec![point(10.0, 0.0), point(10.0, 0.0), point(20.0, 5.0)],
            vec![
                point(20.0, 0.0),
                point(0.0, 0.0),
                point(20.0, 0.0),
                point(40.0, 0.0),
            ],
            vec![point(20.0, 0.0), point(10.0, 1e-9)],
        ] {
            for segment in segments(point(0.0, 0.0), point(40.0, 0.0), &samples) {
                for p in segment {
                    assert!(p.x.is_finite() && p.y.is_finite(), "{segment:?}");
                }
            }
        }
    }

    #[test]
    fn samples_are_taken_at_least_a_spacing_apart() {
        let mut samples = Vec::new();
        let from = point(0.0, 0.0);
        push_sample(&mut samples, from, point(1.0, 0.0));
        assert!(samples.is_empty(), "离起点不到一个间距：不记");
        push_sample(&mut samples, from, point(4.0, 0.0));
        assert_eq!(samples, vec![point(4.0, 0.0)]);
        push_sample(&mut samples, from, point(7.9, 0.0));
        assert_eq!(samples.len(), 1, "离上一个采样点不到一个间距：不记");
        push_sample(&mut samples, from, point(8.0, 3.0));
        assert_eq!(samples.len(), 2);
    }

    #[test]
    fn sampling_stops_at_the_cap() {
        let mut samples = Vec::new();
        for i in 0..(MAX_SAMPLES as i64 * 2) {
            push_sample(&mut samples, Point::ZERO, point(i as f64 * 10.0, 0.0));
        }
        assert_eq!(samples.len(), MAX_SAMPLES);
    }

    #[test]
    fn trailing_samples_next_to_the_snapped_end_are_trimmed() {
        let end = point(100.0, 0.0);
        let mut samples = vec![point(50.0, 0.0), point(98.0, 1.0), point(99.0, 2.0)];
        trim_tail(&mut samples, end);
        assert_eq!(samples, vec![point(50.0, 0.0)]);
        let mut untouched = vec![point(50.0, 0.0), point(95.0, 0.0)];
        trim_tail(&mut untouched, end);
        assert_eq!(untouched.len(), 2, "离终点够远的采样点留着");
    }

    #[test]
    fn resampling_a_polyline_walks_its_length_and_skips_the_ends() {
        // 直角折线 (0,0) → (100,0) → (100,50)：每 10pt 一个点，拐点 (100,0) 正好落在格点上
        let route = Route::Polyline(vec![point(0.0, 0.0), point(100.0, 0.0), point(100.0, 50.0)]);
        let samples = resample(&route, 10.0);
        assert_eq!(samples.len(), 14, "{samples:?}");
        assert_close(samples[0], point(10.0, 0.0));
        assert!(
            samples.contains(&point(100.0, 0.0)),
            "拐点要保留：{samples:?}"
        );
        assert_close(*samples.last().expect("非空"), point(100.0, 40.0));
        assert!(
            samples.iter().all(|p| p.x <= 100.0 + 1e-9),
            "采样点都在路线的长度之内"
        );
    }

    #[test]
    fn resampling_a_straight_route_gives_no_samples() {
        let route = Route::Polyline(vec![point(0.0, 0.0), point(300.0, 0.0)]);
        assert!(resample(&route, SAMPLE_SPACING).is_empty());
        // 一段退化的曲线（两端重合）同理
        let degenerate = Route::Cubic(vec![[point(5.0, 5.0); 4]]);
        assert!(resample(&degenerate, SAMPLE_SPACING).is_empty());
        // 间距不合法：不出点
        assert!(resample(
            &Route::Polyline(vec![point(0.0, 0.0), point(30.0, 0.0)]),
            0.0
        )
        .is_empty());
    }

    #[test]
    fn resampling_a_curve_stays_on_it() {
        // 一段明显弯的贝塞尔：重采样后每个采样点都在曲线上，再用它们连回的曲线也贴着原曲线
        let route = Route::Cubic(vec![[
            point(0.0, 0.0),
            point(0.0, 200.0),
            point(200.0, 200.0),
            point(200.0, 0.0),
        ]]);
        let samples = resample(&route, SAMPLE_SPACING);
        assert!(samples.len() > 20, "{samples:?}");
        let fine: Vec<Point> = (0..=2000)
            .map(|i| bezier(route_cubic(&route), i as f64 / 2000.0))
            .collect();
        for sample in &samples {
            let nearest = fine
                .windows(2)
                .map(|segment| distance_to_segment(*sample, segment[0], segment[1]))
                .fold(f64::INFINITY, f64::min);
            // 摊平是按参数等分的折线，弯得最急处有百分之一pt级的误差
            assert!(nearest < 0.05, "{sample:?} 不在曲线上（离 {nearest}）");
        }
        let back = segments(point(0.0, 0.0), point(200.0, 0.0), &samples);
        for p in fine.iter().step_by(20) {
            assert!(
                distance_to_curve(&back, *p) < 0.5,
                "{p:?} 离连回去的曲线太远"
            );
        }
    }

    fn route_cubic(route: &Route) -> [Point; 4] {
        match route {
            Route::Cubic(segments) => segments[0],
            Route::Polyline(_) => panic!("应为曲线"),
        }
    }

    #[test]
    fn smoothing_keeps_the_ends_and_moves_jitter_toward_its_neighbours() {
        // 一条上下抖动的近似直线：起点、终点与共线的等距点不动，中间的锯齿被抹平
        let start = point(0.0, 0.0);
        let end = point(100.0, 0.0);
        let zigzag: Vec<Point> = (1..20)
            .map(|i| point(i as f64 * 5.0, if i % 2 == 0 { 4.0 } else { -4.0 }))
            .collect();
        let smoothed = smooth(start, end, &zigzag);
        assert_eq!(smoothed.len(), zigzag.len());
        // 两端附近的点：镜像补齐邻居，不会往端点漂（原端点不在采样点里）
        assert!(
            smoothed[0].y.abs() < 4.0,
            "贴起点的采样点被抹平：{smoothed:?}"
        );
        assert!(
            smoothed[smoothed.len() - 1].y.abs() < 4.0,
            "贴终点的采样点被抹平"
        );
        // 中间的锯齿幅度被压低，但方向不变（没有过冲成反向）
        for (before, after) in zigzag.iter().zip(&smoothed).skip(2).take(zigzag.len() - 4) {
            // 抖幅变小、方向不翻转（交替 ±4 的锯齿正好把 y 抵消成 0：低通把奈奎斯特频率抹掉）
            assert!(
                after.y.abs() < before.y.abs() && after.y * before.y >= 0.0,
                "{before:?} → {after:?}"
            );
            assert!((after.x - before.x).abs() < 1e-9, "只抹平，不挪 x");
        }
        // 共线的等距点原样不动（核权加起来是 1）
        let straight: Vec<Point> = (1..10).map(|i| point(i as f64 * 10.0, 0.0)).collect();
        let kept = smooth(start, point(100.0, 0.0), &straight);
        for (before, after) in straight.iter().zip(&kept) {
            assert!((before.dist(*after)) < 1e-9, "{before:?} → {after:?}");
        }
        // 采样点太少不平滑
        let two = [point(10.0, 5.0), point(20.0, -5.0)];
        assert_eq!(smooth(start, end, &two), two.to_vec());
    }
}
