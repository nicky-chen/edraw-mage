//! 手绘识别：把一笔自由曲线的采样点识别成最接近的图形（直线 / 箭头 / 矩形 / 椭圆 / 菱形 /
//! 三角形），给置信度。收尾时命中就落成图形，不命中照旧留自由曲线。
//!
//! 做法：先把笔迹按弧长重采样成固定点数（[`RESAMPLE_POINTS`]），再看它闭不闭合（首尾距离与
//! 外接框对角线的比例）。不闭合的看直度与偏离：笔直的是直线；笔直但末端有偏离成簇的是箭头。
//! 闭合的把外接框里的理想轮廓（矩形 / 椭圆 / 菱形 / 朝四个方向之一的三角形）当模板，算笔迹点
//! 到模板轮廓的平均最近距离（按对角线归一）——最小且不过阈值的那个就是它；都不过就返回 `None`
//! （照旧落曲线）。

use super::geom::hit::distance_to_polyline;
use super::geom::{Bounds, Point};

/// 识别前把笔迹重采样成这么多点：点数不影响判定，只影响精度与开销。
pub const RESAMPLE_POINTS: usize = 64;
/// 首尾距离小于对角线的这个比例算闭合。
const CLOSED_GAP: f64 = 0.22;
/// 闭合图形的拟合误差（笔迹点到理想轮廓的平均最近距离 / 对角线）不超过它才算。
const SHAPE_ERROR_LIMIT: f64 = 0.05;
/// 细长条不当作闭合图形（更像来回涂的一条线）：长边 / 短边 的上限。
const MAX_ASPECT: f64 = 14.0;
/// 直线的直度（弦长 / 弧长）阈值与偏离弦（按对角线归一）的上限。
const LINE_STRAIGHTNESS: f64 = 0.965;
const LINE_DEVIATION: f64 = 0.045;
/// 箭头：偏离轴超过这个比例的点占比在下面的区间里、且绝大多数都在末段（沿轴投影 ≥ 这个比例）。
const ARROW_DEVIATION: f64 = 0.055;
const ARROW_MIN_FRACTION: f64 = 0.03;
const ARROW_MAX_FRACTION: f64 = 0.45;
const ARROW_LEAD_FRACTION: f64 = 0.6;
/// 太小的笔迹不识别（点一下、误触）。
const MIN_SIZE: f64 = 8.0;
/// 椭圆模板的采样点数。
const ELLIPSE_TEMPLATE: usize = 48;

/// 识别出来的形状种类：直线与箭头落成直线连接线（箭头带终点箭头），其余落成内置图形。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SketchKind {
    Line,
    Arrow,
    Rectangle,
    Ellipse,
    Diamond,
    Triangle,
}

/// 识别结果：种类、画出来的外接框、直线 / 箭头的起点与终点（箭头是箭尖）、置信度（0–1）与
/// 三角形朝向的旋转角（度，顺时针；其余为 0）。
#[derive(Debug, Clone, PartialEq)]
pub struct SketchMatch {
    pub kind: SketchKind,
    pub bounds: Bounds,
    pub from: Point,
    pub to: Point,
    pub rotation: f64,
    pub confidence: f64,
}

/// 按弧长把折线重采样成 `count` 个等距点（含首尾）。零长度折线返回空。
pub fn resample(points: &[Point], count: usize) -> Vec<Point> {
    if count < 2 || points.len() < 2 {
        return Vec::new();
    }
    let lengths: Vec<f64> = points.windows(2).map(|w| w[0].dist(w[1])).collect();
    let total: f64 = lengths.iter().sum();
    if total <= 1e-9 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(count);
    out.push(points[0]);
    let step = total / (count - 1) as f64;
    let mut seg = 0usize;
    let mut acc = 0.0;
    for i in 1..count - 1 {
        let target = step * i as f64;
        while seg + 1 < lengths.len() && acc + lengths[seg] < target {
            acc += lengths[seg];
            seg += 1;
        }
        let local = if lengths[seg] > 1e-12 {
            ((target - acc) / lengths[seg]).clamp(0.0, 1.0)
        } else {
            0.0
        };
        out.push(lerp(points[seg], points[seg + 1], local));
    }
    out.push(points[points.len() - 1]);
    out
}

fn lerp(a: Point, b: Point, t: f64) -> Point {
    Point::new(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)
}

fn path_length(points: &[Point]) -> f64 {
    points.windows(2).map(|w| w[0].dist(w[1])).sum()
}

/// 点到线段所在直线的垂直距离。
fn perpendicular(p: Point, a: Point, b: Point) -> f64 {
    let ab = b.sub(a);
    let len = ab.x.hypot(ab.y);
    if len <= 1e-12 {
        return p.dist(a);
    }
    (p.sub(a).cross(ab)).abs() / len
}

/// 置信度：误差越小越接近 1；刚过阈值的给 0.1。
fn confidence(error: f64, limit: f64) -> f64 {
    (1.0 - error / limit).clamp(0.1, 1.0)
}

/// 手绘识别入口：`points` 是整笔笔迹（起点 → 采样点 → 终点，文档坐标）。认不出来返回 `None`。
pub fn recognize(points: &[Point]) -> Option<SketchMatch> {
    let resampled = resample(points, RESAMPLE_POINTS);
    if resampled.len() < 4 {
        return None;
    }
    let bounds = Bounds::from_points(resampled.iter().copied())?;
    let diagonal = bounds.width().hypot(bounds.height());
    if diagonal < MIN_SIZE {
        return None;
    }
    let length = path_length(&resampled);
    if length <= 0.0 {
        return None;
    }
    let first = resampled[0];
    let last = resampled[resampled.len() - 1];
    let gap = first.dist(last);
    let closed = gap <= CLOSED_GAP * diagonal;
    if closed {
        // 绕得比外接框对角线还短的一小圈不是闭合图形
        if length < 1.5 * diagonal {
            return None;
        }
        return match_closed(&resampled, bounds, diagonal);
    }
    let straightness = gap / length;
    let max_deviation = resampled
        .iter()
        .map(|p| perpendicular(*p, first, last))
        .fold(0.0, f64::max);
    if straightness >= LINE_STRAIGHTNESS && max_deviation <= LINE_DEVIATION * diagonal {
        let error = (1.0 - straightness).max(max_deviation / diagonal * 0.5);
        let limit = (1.0 - LINE_STRAIGHTNESS).max(LINE_DEVIATION * 0.5);
        return Some(SketchMatch {
            kind: SketchKind::Line,
            bounds,
            from: first,
            to: last,
            rotation: 0.0,
            confidence: confidence(error, limit),
        });
    }
    match_arrow(&resampled, bounds, diagonal, first, length)
}

/// 箭头：最远的那个点当箭尖；离「起点 → 箭尖」这条轴明显偏开的点成簇地长在箭尖那一端
/// （箭头的两条倒刺），整笔又没绕出去太远。
fn match_arrow(
    points: &[Point],
    bounds: Bounds,
    diagonal: f64,
    first: Point,
    length: f64,
) -> Option<SketchMatch> {
    let (tip_index, tip) = points
        .iter()
        .enumerate()
        .max_by(|a, b| {
            a.1.dist(first)
                .partial_cmp(&b.1.dist(first))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(i, p)| (i, *p))?;
    if tip_index == 0 {
        return None;
    }
    let shaft = first.dist(tip);
    if shaft <= 0.0 || length > 2.4 * shaft {
        return None;
    }
    let axis = tip.sub(first).scale(1.0 / shaft);
    let mut deviant = 0usize;
    let mut near_tip = 0usize;
    for p in points {
        let rel = p.sub(first);
        let along = rel.x * axis.x + rel.y * axis.y;
        let perp = (rel.x * axis.y - rel.y * axis.x).abs();
        if perp > ARROW_DEVIATION * diagonal {
            deviant += 1;
            if along >= ARROW_LEAD_FRACTION * shaft {
                near_tip += 1;
            }
        }
    }
    let fraction = deviant as f64 / points.len() as f64;
    if deviant < 2
        || !(ARROW_MIN_FRACTION..=ARROW_MAX_FRACTION).contains(&fraction)
        || near_tip * 4 < deviant * 3
    {
        return None;
    }
    Some(SketchMatch {
        kind: SketchKind::Arrow,
        bounds,
        from: first,
        to: tip,
        rotation: 0.0,
        confidence: (0.4 + 0.6 * near_tip as f64 / deviant as f64).clamp(0.1, 1.0),
    })
}

/// 闭合笔迹与外接框里的理想轮廓比对：取平均最近距离最小、且不过阈值的模板。
fn match_closed(points: &[Point], bounds: Bounds, diagonal: f64) -> Option<SketchMatch> {
    let w = bounds.width();
    let h = bounds.height();
    if w < 1.0 || h < 1.0 || w.max(h) / w.min(h) > MAX_ASPECT {
        return None;
    }
    let (cx, cy) = (
        (bounds.min_x + bounds.max_x) / 2.0,
        (bounds.min_y + bounds.max_y) / 2.0,
    );
    let (rx, ry) = (w / 2.0, h / 2.0);
    let rectangle = vec![
        Point::new(bounds.min_x, bounds.min_y),
        Point::new(bounds.max_x, bounds.min_y),
        Point::new(bounds.max_x, bounds.max_y),
        Point::new(bounds.min_x, bounds.max_y),
        Point::new(bounds.min_x, bounds.min_y),
    ];
    let ellipse: Vec<Point> = (0..=ELLIPSE_TEMPLATE)
        .map(|i| {
            let angle = std::f64::consts::TAU * i as f64 / ELLIPSE_TEMPLATE as f64;
            Point::new(cx + rx * angle.cos(), cy + ry * angle.sin())
        })
        .collect();
    let diamond = vec![
        Point::new(cx, bounds.min_y),
        Point::new(bounds.max_x, cy),
        Point::new(cx, bounds.max_y),
        Point::new(bounds.min_x, cy),
        Point::new(cx, bounds.min_y),
    ];
    let triangle = |a: Point, b: Point, c: Point| vec![a, b, c, a];
    let triangles = [
        (
            0.0,
            triangle(
                Point::new(cx, bounds.min_y),
                Point::new(bounds.max_x, bounds.max_y),
                Point::new(bounds.min_x, bounds.max_y),
            ),
        ),
        (
            180.0,
            triangle(
                Point::new(bounds.min_x, bounds.min_y),
                Point::new(bounds.max_x, bounds.min_y),
                Point::new(cx, bounds.max_y),
            ),
        ),
        (
            90.0,
            triangle(
                Point::new(bounds.min_x, bounds.min_y),
                Point::new(bounds.min_x, bounds.max_y),
                Point::new(bounds.max_x, cy),
            ),
        ),
        (
            270.0,
            triangle(
                Point::new(bounds.max_x, bounds.min_y),
                Point::new(bounds.max_x, bounds.max_y),
                Point::new(bounds.min_x, cy),
            ),
        ),
    ];
    let mut candidates: Vec<(SketchKind, f64, &Vec<Point>)> = vec![
        (SketchKind::Rectangle, 0.0, &rectangle),
        (SketchKind::Ellipse, 0.0, &ellipse),
        (SketchKind::Diamond, 0.0, &diamond),
    ];
    for (rotation, template) in &triangles {
        candidates.push((SketchKind::Triangle, *rotation, template));
    }
    let mut best: Option<(SketchKind, f64, f64)> = None;
    for (kind, rotation, template) in candidates {
        let error = points
            .iter()
            .map(|p| distance_to_polyline(*p, template))
            .sum::<f64>()
            / points.len() as f64
            / diagonal;
        if best.is_none_or(|(_, _, current)| error < current) {
            best = Some((kind, rotation, error));
        }
    }
    let (kind, rotation, error) = best?;
    if error > SHAPE_ERROR_LIMIT {
        return None;
    }
    Some(SketchMatch {
        kind,
        bounds,
        from: points[0],
        to: points[points.len() - 1],
        rotation,
        confidence: confidence(error, SHAPE_ERROR_LIMIT),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point(x: f64, y: f64) -> Point {
        Point::new(x, y)
    }

    fn line(a: Point, b: Point, steps: usize) -> Vec<Point> {
        (0..=steps)
            .map(|i| lerp(a, b, i as f64 / steps as f64))
            .collect()
    }

    /// 一条轻微抖动的近似直线（手抖的笔迹）。
    fn wobbly_line(a: Point, b: Point, steps: usize, amplitude: f64) -> Vec<Point> {
        let dir = b.sub(a);
        let len = dir.x.hypot(dir.y);
        let normal = point(-dir.y / len, dir.x / len);
        (0..=steps)
            .map(|i| {
                let t = i as f64 / steps as f64;
                let wobble =
                    (t * std::f64::consts::TAU * 3.0).sin() * amplitude * (t * (1.0 - t) * 4.0);
                lerp(a, b, t).add(normal.scale(wobble))
            })
            .collect()
    }

    fn rect_points(x: f64, y: f64, w: f64, h: f64, wobble: f64) -> Vec<Point> {
        let mut points = Vec::new();
        let corners = [
            point(x, y),
            point(x + w, y),
            point(x + w, y + h),
            point(x, y + h),
            point(x, y),
        ];
        for i in 0..4 {
            let side = line(corners[i], corners[i + 1], 16);
            for (j, p) in side.into_iter().enumerate() {
                if j == 0 && i > 0 {
                    continue;
                }
                let jitter = if j % 2 == 0 { wobble } else { -wobble };
                points.push(point(p.x + jitter, p.y - jitter));
            }
        }
        points
    }

    fn ellipse_points(cx: f64, cy: f64, rx: f64, ry: f64) -> Vec<Point> {
        (0..=48)
            .map(|i| {
                let angle = std::f64::consts::TAU * (i % 48) as f64 / 48.0;
                point(cx + rx * angle.cos(), cy + ry * angle.sin())
            })
            .collect()
    }

    #[test]
    fn resample_gives_evenly_spaced_points_with_both_ends() {
        let points = resample(&[point(0.0, 0.0), point(10.0, 0.0), point(10.0, 10.0)], 5);
        assert_eq!(points.len(), 5);
        assert_eq!(points[0], point(0.0, 0.0));
        assert_eq!(points[4], point(10.0, 10.0));
        // 弧长 20 分四段：5、10（拐角）、15、20
        assert!((points[1].x - 5.0).abs() < 1e-9);
        assert!((points[2].x - 10.0).abs() < 1e-9 && points[2].y.abs() < 1e-9);
        assert!((points[3].y - 5.0).abs() < 1e-9 && (points[3].x - 10.0).abs() < 1e-9);
        assert!(resample(&[point(1.0, 1.0), point(1.0, 1.0)], 8).is_empty());
    }

    #[test]
    fn a_straight_stroke_recognizes_as_a_line() {
        let drawn = wobbly_line(point(20.0, 40.0), point(220.0, 100.0), 30, 0.8);
        let found = recognize(&drawn).expect("直线");
        assert_eq!(found.kind, SketchKind::Line);
        assert!(found.confidence > 0.5, "置信度 {:?}", found.confidence);
        assert!(found.from.dist(point(20.0, 40.0)) < 1.0);
        assert!(found.to.dist(point(220.0, 100.0)) < 1.0);
    }

    #[test]
    fn an_arrow_stroke_recognizes_as_an_arrow_pointing_at_the_tip() {
        // 主干 (20,100) → (220,100)，末端往回撇两条倒刺
        let mut drawn = wobbly_line(point(20.0, 100.0), point(220.0, 100.0), 24, 1.0);
        drawn.push(point(180.0, 70.0));
        drawn.push(point(220.0, 100.0));
        drawn.push(point(180.0, 130.0));
        let found = recognize(&drawn).expect("箭头");
        assert_eq!(found.kind, SketchKind::Arrow);
        // 箭头指向外侧的那一端（离起点最远的点），不是最后一笔的位置
        assert!(found.from.dist(point(20.0, 100.0)) < 1.0);
        assert!(
            found.to.dist(point(220.0, 100.0)) < 1.0,
            "箭尖 {:?}",
            found.to
        );
    }

    #[test]
    fn a_closed_loop_recognizes_as_a_rectangle() {
        let drawn = rect_points(50.0, 60.0, 160.0, 100.0, 1.5);
        let found = recognize(&drawn).expect("矩形");
        assert_eq!(found.kind, SketchKind::Rectangle);
        assert!(
            (found.bounds.width() - 160.0).abs() < 6.0,
            "{:?}",
            found.bounds
        );
        assert!((found.bounds.height() - 100.0).abs() < 6.0);
        assert!(found.confidence > 0.6, "置信度 {:?}", found.confidence);
    }

    #[test]
    fn a_round_loop_recognizes_as_an_ellipse_not_a_rectangle() {
        for drawn in [
            ellipse_points(200.0, 150.0, 90.0, 60.0),
            ellipse_points(200.0, 150.0, 70.0, 70.0),
        ] {
            let found = recognize(&drawn).expect("椭圆");
            assert_eq!(found.kind, SketchKind::Ellipse, "{:?}", found.kind);
        }
    }

    #[test]
    fn a_diamond_and_triangles_recognize_with_their_orientation() {
        let diamond = vec![
            point(200.0, 60.0),
            point(280.0, 140.0),
            point(200.0, 220.0),
            point(120.0, 140.0),
            point(200.0, 60.0),
        ];
        let found = recognize(&diamond).expect("菱形");
        assert_eq!(found.kind, SketchKind::Diamond);

        let up = vec![
            point(200.0, 60.0),
            point(290.0, 200.0),
            point(110.0, 200.0),
            point(200.0, 60.0),
        ];
        let found = recognize(&up).expect("上三角");
        assert_eq!(found.kind, SketchKind::Triangle);
        assert_eq!(found.rotation, 0.0);

        let down = vec![
            point(110.0, 60.0),
            point(290.0, 60.0),
            point(200.0, 200.0),
            point(110.0, 60.0),
        ];
        assert_eq!(recognize(&down).unwrap().rotation, 180.0);

        let right = vec![
            point(110.0, 60.0),
            point(110.0, 200.0),
            point(260.0, 130.0),
            point(110.0, 60.0),
        ];
        assert_eq!(recognize(&right).unwrap().rotation, 90.0);

        let left = vec![
            point(260.0, 60.0),
            point(260.0, 200.0),
            point(110.0, 130.0),
            point(260.0, 60.0),
        ];
        assert_eq!(recognize(&left).unwrap().rotation, 270.0);
    }

    #[test]
    fn a_blob_or_open_squiggle_is_not_recognized() {
        // 歪歪扭扭的一大团（不是任何规则图形）
        let blob: Vec<Point> = (0..=40)
            .map(|i| {
                let angle = std::f64::consts::TAU * i as f64 / 40.0;
                let radius = 60.0 + 22.0 * (angle * 2.0).sin() + 12.0 * (angle * 3.0 + 1.0).cos();
                point(200.0 + radius * angle.cos(), 200.0 + radius * angle.sin())
            })
            .collect();
        assert_eq!(recognize(&blob), None, "怪团不算图形");
        // 一个开口的 C 形弧
        let arc: Vec<Point> = (0..=20)
            .map(|i| {
                let angle =
                    std::f64::consts::PI * 0.8 + std::f64::consts::PI * 1.3 * i as f64 / 20.0;
                point(200.0 + 80.0 * angle.cos(), 200.0 + 80.0 * angle.sin())
            })
            .collect();
        assert_eq!(recognize(&arc), None);
        // 点一下的小笔迹
        assert_eq!(recognize(&[point(100.0, 100.0), point(101.0, 101.0)]), None);
        // 来回涂的锯齿线（直线不是、箭头也不是）
        let zigzag: Vec<Point> = (0..=30)
            .map(|i| point(i as f64 * 8.0, if i % 2 == 0 { 100.0 } else { 160.0 }))
            .collect();
        assert_eq!(recognize(&zigzag), None);
    }
}
