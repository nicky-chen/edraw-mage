//! 布线：把「端点 + 用户拐点」变成渲染可用的路径几何。
//!
//! - 直线：折线（允许经过用户拐点）；
//! - 直角折线：按「出发轴 / 到达轴」组合出单拐或 S 形，用户拐点作为轴对齐的途经点逐段接入；
//! - 曲线：按切线方向的三次贝塞尔链（每段控制点取段长的 1/3，拐点处切线取相邻段方向的平均）。
//!
//! 端点坐标与出线方向由 `ports` 解析；这里只做纯几何。
//!
//! 直角折线知道两端所在元素的外接框与途中的其他图形（[`route_around_boxes`]）：出线方向与
//! 另一端相反时绕开自己的图形，而不是穿过去；两个图形之间隔着别的图形时绕过去。
//! 做法是在「两端出线点 + 障碍各边」构成的稀疏网格上找总代价（长度 + 拐弯代价）最小的路；
//! 找不到路时退回普通的肘形折线。两端落在同一个障碍里（图形放在容器 / 大底板上）时，
//! 那个障碍是这次的背景，不绕。

use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::iter::once;

use crate::engine::geom::{Bounds, Point};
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

/// 布线用的一端：坐标、出线方向（自由端为 `None`）、所在元素的呈现外接框（自由端为 `None`）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RouteEnd {
    pub point: Point,
    pub dir: Option<Point>,
    pub obstacle: Option<Bounds>,
}

/// 知道两端所在元素的直角布线：没有用户拐点时先绕开两端所在的元素与途中的障碍
/// （`obstacles`：页面上其他图形 / 文本的呈现外接框，不含两端元素）；找不到路、
/// 或带用户拐点时同 [`route`]。
pub fn route_around_boxes(
    kind: ConnectorKind,
    start: RouteEnd,
    end: RouteEnd,
    waypoints: &[Point],
    obstacles: &[Bounds],
) -> Route {
    if matches!(kind, ConnectorKind::Orthogonal) && waypoints.is_empty() {
        let own: Vec<Bounds> = [start.obstacle, end.obstacle]
            .into_iter()
            .flatten()
            .collect();
        // 两端落在同一个框里：那个框是这次的背景（容器 / 底板），不绕
        let others: Vec<Bounds> = obstacles
            .iter()
            .copied()
            .filter(|box_| !box_.contains_point(start.point) && !box_.contains_point(end.point))
            .collect();
        if !own.is_empty() || !others.is_empty() {
            if let Some(points) =
                route_around(start.point, start.dir, end.point, end.dir, &own, &others)
            {
                let points: Vec<Point> = once(start.point).chain(points).collect();
                return Route::Polyline(cleanup_polyline(points));
            }
        }
    }
    route(kind, start.point, start.dir, end.point, end.dir, waypoints)
}

/// 两端元素外接框的外扩边距，以及出线后先走的一小段（pt）。
const BOX_MARGIN: f64 = 8.0;
const EXIT_STUB: f64 = 10.0;
/// 每拐一个弯的附加代价（相当于多走这么多 pt）：长度相近时取拐弯少的路。
const TURN_COST: f64 = 20.0;
/// 网格在两端出线方向上再往外延伸的距离：保证「先出线再拐弯」的那一步有处可落。
const OUTER_REACH: f64 = 40.0;
/// 一次布线最多纳入这么多途中障碍：网格的行数与列数都随障碍边数增长，规模是平方级的。
const MAX_OBSTACLES: usize = 24;
/// 途中障碍离「两端包围盒」超过这个距离（pt）就不再纳入：合理的路线用不着绕到那么外面。
const CORRIDOR_REACH: f64 = 48.0;
const EPS: f64 = 1e-6;

/// 四个轴向：右、左、下、上。
const DIRS: [Point; 4] = [
    Point::new(1.0, 0.0),
    Point::new(-1.0, 0.0),
    Point::new(0.0, 1.0),
    Point::new(0.0, -1.0),
];

fn dir_index(dir: Point) -> usize {
    DIRS.iter()
        .position(|axis| axis.dot(dir) > 0.5)
        .unwrap_or(0)
}

/// 把出线方向归到四个轴向上。端点落在外接框的某条边上就用那条边的外法向（自动端口的
/// 法向在角附近是斜的，按主轴归并可能贴着边走）；否则取主轴。
fn snap_dir(dir: Point, point: Point, boxes: &[Bounds]) -> Point {
    const EPS: f64 = 0.5;
    for box_ in boxes {
        if (point.y - box_.min_y).abs() > EPS && (point.y - box_.max_y).abs() > EPS {
            if (point.x - box_.min_x).abs() <= EPS {
                return DIRS[1];
            }
            if (point.x - box_.max_x).abs() <= EPS {
                return DIRS[0];
            }
        }
        if (point.x - box_.min_x).abs() > EPS && (point.x - box_.max_x).abs() > EPS {
            if (point.y - box_.min_y).abs() <= EPS {
                return DIRS[3];
            }
            if (point.y - box_.max_y).abs() <= EPS {
                return DIRS[2];
            }
        }
    }
    axis_dir(dir)
}

fn axis_dir(dir: Point) -> Point {
    if dir.x.abs() >= dir.y.abs() {
        DIRS[if dir.x >= 0.0 { 0 } else { 1 }]
    } else {
        DIRS[if dir.y >= 0.0 { 2 } else { 3 }]
    }
}

/// 绕开 `own`（两端所在元素的外接框）与 `others`（途中的障碍）的直角折线：返回 `from`
/// 之后（含）到 `to`（含）的点；找不到路返回 `None`。
/// 先按「从 `from` 沿出线方向离开、沿 `to` 的出线方向进入」找；这样找不到（比如出线方向上
/// 紧贴着别的框）再放宽对进出方向的约束，只保证不穿框。
fn route_around(
    from: Point,
    from_dir: Option<Point>,
    to: Point,
    to_dir: Option<Point>,
    own: &[Bounds],
    others: &[Bounds],
) -> Option<Vec<Point>> {
    if own.is_empty() && others.is_empty() {
        return None;
    }
    // 途中的障碍只留「两端包围盒附近」的那些，太多时按离两端中点的远近取最近的一批
    let mut near: Vec<Bounds> = Vec::new();
    if !others.is_empty() {
        let corridor = Bounds::from_points([from, to])?.expand(CORRIDOR_REACH + BOX_MARGIN);
        let middle = from.lerp(to, 0.5);
        let mut candidates: Vec<(f64, Bounds)> = others
            .iter()
            .filter(|box_| box_.intersects(corridor))
            .map(|box_| (box_.center().dist(middle), *box_))
            .collect();
        candidates.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        near = candidates
            .into_iter()
            .take(MAX_OBSTACLES)
            .map(|(_, box_)| box_)
            .collect();
    }
    let inflate = |b: &Bounds| Bounds {
        min_x: b.min_x - BOX_MARGIN,
        min_y: b.min_y - BOX_MARGIN,
        max_x: b.max_x + BOX_MARGIN,
        max_y: b.max_y + BOX_MARGIN,
    };
    let obstacles: Vec<Bounds> = own
        .iter()
        .map(inflate)
        .chain(near.iter().map(inflate))
        .collect();
    // 没有东西要绕：交给普通的肘形折线
    if obstacles.is_empty() {
        return None;
    }
    let inside =
        |p: Point, b: &Bounds| p.x > b.min_x && p.x < b.max_x && p.y > b.min_y && p.y < b.max_y;
    // 轴对齐线段是否伸进障碍内部（只在边上擦过不算）
    let crosses = |a: Point, b: Point, o: &Bounds| {
        if (a.y - b.y).abs() <= 1e-9 {
            a.y > o.min_y && a.y < o.max_y && a.x.max(b.x) > o.min_x && a.x.min(b.x) < o.max_x
        } else {
            a.x > o.min_x && a.x < o.max_x && a.y.max(b.y) > o.min_y && a.y.min(b.y) < o.max_y
        }
    };
    // 出线点：沿出线方向一路越过挡在路上的所有障碍（含自己所在的框），再走一小段
    let exit = |p: Point, dir: Option<Point>| {
        let Some(dir) = dir else {
            return (p, None);
        };
        let dir = snap_dir(dir, p, own);
        // `point` 所在（含贴着边）的障碍沿出线方向还剩多远；不在里面的不算
        let ahead = |point: Point, o: &Bounds| -> Option<f64> {
            if point.x < o.min_x - EPS
                || point.x > o.max_x + EPS
                || point.y < o.min_y - EPS
                || point.y > o.max_y + EPS
            {
                return None;
            }
            Some(if dir.x > 0.0 {
                o.max_x - point.x
            } else if dir.x < 0.0 {
                point.x - o.min_x
            } else if dir.y > 0.0 {
                o.max_y - point.y
            } else {
                point.y - o.min_y
            })
        };
        let mut current = p;
        // 逐个越过：先走出自己所在的框与压在端点上的障碍，再看「先走的一小段」会不会
        // 落进紧挨着的障碍里（落进去就接着越过它）
        for _ in 0..2 * obstacles.len() + 2 {
            let distance = obstacles
                .iter()
                .filter_map(|o| ahead(current, o))
                .filter(|along| *along > EPS)
                .fold(0.0_f64, f64::max);
            if distance > 0.0 {
                current = Point::new(current.x + dir.x * distance, current.y + dir.y * distance);
                continue;
            }
            let step = Point::new(current.x + dir.x * EXIT_STUB, current.y + dir.y * EXIT_STUB);
            let blocked = obstacles
                .iter()
                .filter(|o| inside(step, o))
                .filter_map(|o| ahead(step, o))
                .fold(0.0_f64, f64::max);
            if blocked <= 0.0 {
                break;
            }
            current = Point::new(step.x + dir.x * blocked, step.y + dir.y * blocked);
        }
        (
            Point::new(current.x + dir.x * EXIT_STUB, current.y + dir.y * EXIT_STUB),
            Some(dir),
        )
    };
    let (p0, d0) = exit(from, from_dir);
    let (q0, d1) = exit(to, to_dir);
    if p0.dist(q0) <= 1e-6 {
        return Some(vec![to]);
    }

    // 稀疏网格：两端出线点的坐标、出线方向上再往外的坐标（保证进 / 出的那一步存在）+ 各障碍的边
    let mut xs = vec![p0.x, q0.x];
    let mut ys = vec![p0.y, q0.y];
    for o in &obstacles {
        xs.extend([o.min_x, o.max_x]);
        ys.extend([o.min_y, o.max_y]);
    }
    for (point, dir) in [(p0, d0), (q0, d1)] {
        if let Some(dir) = dir {
            xs.push(point.x + dir.x * OUTER_REACH);
            ys.push(point.y + dir.y * OUTER_REACH);
        }
    }
    let sort_dedup = |values: &mut Vec<f64>| {
        values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        values.dedup_by(|a, b| (*a - *b).abs() < 1e-6);
    };
    sort_dedup(&mut xs);
    sort_dedup(&mut ys);
    let index_of =
        |values: &[f64], value: f64| values.iter().position(|v| (*v - value).abs() < 1e-6);
    let (si, sj) = (index_of(&xs, p0.x)?, index_of(&ys, p0.y)?);
    let (gi, gj) = (index_of(&xs, q0.x)?, index_of(&ys, q0.y)?);
    let node = |i: usize, j: usize| Point::new(xs[i], ys[j]);
    let free = |i: usize, j: usize| !obstacles.iter().any(|o| inside(node(i, j), o));
    // 相邻网格点之间能走：两端都不在障碍里，线段不穿障碍
    let step_ok = |a: (usize, usize), b: (usize, usize)| {
        if !free(a.0, a.1) || !free(b.0, b.1) {
            return false;
        }
        let (pa, pb) = (node(a.0, a.1), node(b.0, b.1));
        !obstacles.iter().any(|o| crosses(pa, pb, o))
    };

    // 带方向的 Dijkstra：状态 = (网格点, 进入方向)；拐弯加代价，不许原路折回
    let (cols, rows) = (xs.len(), ys.len());
    let state = |i: usize, j: usize, d: usize| (i * rows + j) * 4 + d;
    let goal_dir = d1.map(|dir| dir_index(Point::new(-dir.x, -dir.y)));
    let search = |constrained: bool| -> Option<Vec<Point>> {
        let mut cost = vec![f64::INFINITY; cols * rows * 4];
        let mut parent = vec![None::<usize>; cols * rows * 4];
        let mut queue: BinaryHeap<(Reverse<Ordered>, usize)> = BinaryHeap::new();
        let initial: Vec<usize> = match d0 {
            Some(dir) if constrained => vec![dir_index(dir)],
            _ => (0..4).collect(),
        };
        for d in initial {
            cost[state(si, sj, d)] = 0.0;
            queue.push((Reverse(Ordered(0.0)), state(si, sj, d)));
        }
        let mut best: Option<usize> = None;
        while let Some((Reverse(Ordered(c)), current)) = queue.pop() {
            let d = current % 4;
            let cell = current / 4;
            let (i, j) = (cell / rows, cell % rows);
            if c > cost[current] {
                continue;
            }
            let at_goal = (i, j) == (gi, gj);
            if at_goal && (!constrained || goal_dir.is_none_or(|wanted| wanted == d)) {
                best = Some(current);
                break;
            }
            for (next_d, next_dir) in DIRS.iter().enumerate() {
                if next_dir.dot(DIRS[d]) < -0.5 {
                    continue;
                }
                let (ni, nj) = (
                    i as isize + next_dir.x as isize,
                    j as isize + next_dir.y as isize,
                );
                if ni < 0 || nj < 0 || ni as usize >= cols || nj as usize >= rows {
                    continue;
                }
                let (ni, nj) = (ni as usize, nj as usize);
                if !step_ok((i, j), (ni, nj)) {
                    continue;
                }
                let next_cost =
                    c + node(i, j).dist(node(ni, nj)) + if next_d == d { 0.0 } else { TURN_COST };
                let target = state(ni, nj, next_d);
                if next_cost < cost[target] {
                    cost[target] = next_cost;
                    parent[target] = Some(current);
                    queue.push((Reverse(Ordered(next_cost)), target));
                }
            }
        }
        let mut path = Vec::new();
        let mut cursor = best?;
        while let Some(previous) = parent[cursor] {
            let cell = cursor / 4;
            path.push(node(cell / rows, cell % rows));
            cursor = previous;
        }
        path.push(p0);
        path.reverse();
        path.push(to);
        Some(path)
    };
    search(true).or_else(|| search(false))
}

/// 让 `f64` 能进二叉堆的包装（只比大小）。
struct Ordered(f64);

impl PartialEq for Ordered {
    fn eq(&self, other: &Self) -> bool {
        self.0 == other.0
    }
}
impl Eq for Ordered {}
impl PartialOrd for Ordered {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Ordered {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.0
            .partial_cmp(&other.0)
            .unwrap_or(std::cmp::Ordering::Equal)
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

    fn box_(x: f64, y: f64, w: f64, h: f64) -> Bounds {
        Bounds::from_rect(x, y, w, h)
    }

    /// 折线的线段不得伸进 `area` 内部（端点贴边不算）。
    fn assert_clear_of(points: &[Point], area: Bounds) {
        for segment in points.windows(2) {
            let (a, b) = (segment[0], segment[1]);
            let penetrates = if (a.y - b.y).abs() < 1e-6 {
                a.y > area.min_y
                    && a.y < area.max_y
                    && a.x.max(b.x) > area.min_x + 1e-6
                    && a.x.min(b.x) < area.max_x - 1e-6
            } else {
                a.x > area.min_x
                    && a.x < area.max_x
                    && a.y.max(b.y) > area.min_y + 1e-6
                    && a.y.min(b.y) < area.max_y - 1e-6
            };
            assert!(!penetrates, "线段 {a:?}→{b:?} 穿过了 {area:?}");
        }
    }

    fn orthogonal(
        start: Point,
        start_dir: Option<Point>,
        end: Point,
        end_dir: Option<Point>,
        start_box: Option<Bounds>,
        end_box: Option<Bounds>,
    ) -> Vec<Point> {
        around(start, start_dir, end, end_dir, start_box, end_box, &[])
    }

    fn around(
        start: Point,
        start_dir: Option<Point>,
        end: Point,
        end_dir: Option<Point>,
        start_box: Option<Bounds>,
        end_box: Option<Bounds>,
        obstacles: &[Bounds],
    ) -> Vec<Point> {
        polyline(route_around_boxes(
            ConnectorKind::Orthogonal,
            RouteEnd {
                point: start,
                dir: start_dir,
                obstacle: start_box,
            },
            RouteEnd {
                point: end,
                dir: end_dir,
                obstacle: end_box,
            },
            &[],
            obstacles,
        ))
    }

    /// 线段的每一截都离 `area` 至少 `margin`（没从边上擦过去）。
    fn assert_clear_with_margin(points: &[Point], area: Bounds, margin: f64) {
        assert_clear_of(points, area.expand(margin - 1.0));
    }

    #[test]
    fn orthogonal_goes_around_a_shape_between_the_ends() {
        let a = box_(0.0, 0.0, 100.0, 60.0);
        let b = box_(260.0, 0.0, 100.0, 60.0);
        // 中间的图形比两端都高：只能从它上面或下面绕（两头一样远，取先直走再拐的那条）
        let middle = box_(140.0, -10.0, 80.0, 80.0);
        let points = around(
            point(100.0, 30.0),
            Some(RIGHT),
            point(260.0, 30.0),
            Some(LEFT),
            Some(a),
            Some(b),
            &[middle],
        );
        assert_points(
            &points,
            &[
                (100.0, 30.0),
                (132.0, 30.0),
                (132.0, 78.0),
                (228.0, 78.0),
                (228.0, 30.0),
                (260.0, 30.0),
            ],
        );
        assert_clear_with_margin(&points, middle, 7.0);
        assert_clear_of(&points, a);
        assert_clear_of(&points, b);
        // 中间的图形偏上：从下面绕更近
        let low = box_(140.0, -60.0, 80.0, 80.0);
        let points = around(
            point(100.0, 30.0),
            Some(RIGHT),
            point(260.0, 30.0),
            Some(LEFT),
            Some(a),
            Some(b),
            &[low],
        );
        assert_clear_with_margin(&points, low, 7.0);
        assert!(points.iter().all(|p| p.y >= 20.0), "{points:?}");
    }

    #[test]
    fn a_shape_containing_both_ends_is_background_not_an_obstacle() {
        let a = box_(0.0, 0.0, 120.0, 80.0);
        let b = box_(300.0, 0.0, 120.0, 80.0);
        // 两个图形都放在一块大底板（容器）上：连接线直接横穿底板，不绕到它外面去
        let container = box_(-200.0, -150.0, 900.0, 400.0);
        let points = around(
            point(120.0, 40.0),
            Some(RIGHT),
            point(300.0, 40.0),
            Some(LEFT),
            Some(a),
            Some(b),
            &[container],
        );
        assert_points(&points, &[(120.0, 40.0), (300.0, 40.0)]);
    }

    #[test]
    fn free_ends_go_around_the_shape_in_between() {
        let middle = box_(140.0, -10.0, 80.0, 80.0);
        let points = around(
            point(0.0, 30.0),
            None,
            point(300.0, 30.0),
            None,
            None,
            None,
            &[middle],
        );
        assert_eq!(points[0], point(0.0, 30.0));
        assert_eq!(*points.last().unwrap(), point(300.0, 30.0));
        assert_clear_with_margin(&points, middle, 7.0);
        assert!(points.len() <= 4, "{points:?}");
    }

    #[test]
    fn obstacles_away_from_the_ends_change_nothing() {
        // 途中的障碍离两端很远：路线同没有障碍时一样（还是普通的肘形折线）
        let points = around(
            point(0.0, 0.0),
            None,
            point(100.0, 60.0),
            None,
            None,
            None,
            &[box_(500.0, 500.0, 80.0, 80.0)],
        );
        assert_points(&points, &[(0.0, 0.0), (100.0, 0.0), (100.0, 60.0)]);
        // 带用户拐点：听用户的，不绕
        let a = box_(0.0, 0.0, 120.0, 80.0);
        let points = polyline(route_around_boxes(
            ConnectorKind::Orthogonal,
            RouteEnd {
                point: point(120.0, 40.0),
                dir: Some(RIGHT),
                obstacle: Some(a),
            },
            RouteEnd {
                point: point(300.0, 120.0),
                dir: Some(LEFT),
                obstacle: None,
            },
            &[point(210.0, 120.0)],
            &[box_(150.0, 0.0, 80.0, 80.0)],
        ));
        // 路线照常经过用户拖的拐点，横穿那个障碍
        assert!(points.contains(&point(210.0, 120.0)), "{points:?}");
    }

    #[test]
    fn a_crowded_corridor_still_routes_and_crosses_at_most_the_ignored_ones() {
        // 走廊里塞了远超上限的障碍：照样出一条路线（纳入最近的那些），不卡死、不越界
        let mut obstacles = Vec::new();
        for row in 0..12 {
            for col in 0..10 {
                obstacles.push(box_(
                    60.0 + col as f64 * 24.0,
                    -80.0 + row as f64 * 16.0,
                    12.0,
                    8.0,
                ));
            }
        }
        let points = around(
            point(40.0, 0.0),
            None,
            point(320.0, 0.0),
            None,
            None,
            None,
            &obstacles,
        );
        assert_eq!(points[0], point(40.0, 0.0));
        assert_eq!(*points.last().unwrap(), point(320.0, 0.0));
        // 相邻点都是轴对齐的
        for segment in points.windows(2) {
            assert!(
                (segment[0].x - segment[1].x).abs() < 1e-6
                    || (segment[0].y - segment[1].y).abs() < 1e-6,
                "{points:?}"
            );
        }
    }

    #[test]
    fn an_obstacle_right_in_front_of_the_exit_is_turned_around() {
        // 出线方向上紧贴着一堵墙：出线点先停在墙前面，再从墙上方绕过去
        let a = box_(0.0, 0.0, 100.0, 60.0);
        let wall = box_(130.0, -20.0, 30.0, 100.0);
        let points = around(
            point(100.0, 30.0),
            Some(RIGHT),
            point(300.0, 30.0),
            None,
            Some(a),
            None,
            &[wall],
        );
        assert_eq!(points[0], point(100.0, 30.0));
        // 第一个拐点停在墙前面
        assert!(points[1].x <= 122.0 && points[1].y == 30.0, "{points:?}");
        assert_eq!(*points.last().unwrap(), point(300.0, 30.0));
        assert_clear_with_margin(&points, wall, 7.0);
        assert!(points.len() <= 5, "{points:?}");
    }

    #[test]
    fn facing_ports_stay_straight_or_take_one_bend() {
        let a = box_(0.0, 0.0, 120.0, 80.0);
        let b = box_(300.0, 0.0, 120.0, 80.0);
        // 对齐：仍是直线
        let points = orthogonal(
            point(120.0, 40.0),
            Some(RIGHT),
            point(300.0, 40.0),
            Some(LEFT),
            Some(a),
            Some(b),
        );
        assert_points(&points, &[(120.0, 40.0), (300.0, 40.0)]);
        // 错位：一个拐
        let points = orthogonal(
            point(120.0, 40.0),
            Some(RIGHT),
            point(300.0, 100.0),
            Some(LEFT),
            Some(a),
            Some(b),
        );
        assert_eq!(points.len(), 4, "{points:?}");
        assert_eq!(points[0], point(120.0, 40.0));
        assert_eq!(points[3], point(300.0, 100.0));
        assert_clear_of(&points, a);
        assert_clear_of(&points, b);
    }

    #[test]
    fn port_facing_away_from_the_target_routes_around_its_own_shape() {
        // 底边中点朝下出线，另一端在右上方：不能从图形内部穿过去
        let a = box_(0.0, 0.0, 120.0, 80.0);
        let points = orthogonal(
            point(60.0, 80.0),
            Some(DOWN),
            point(300.0, 20.0),
            None,
            Some(a),
            None,
        );
        assert_eq!(points[0], point(60.0, 80.0));
        assert_eq!(*points.last().unwrap(), point(300.0, 20.0));
        assert!(points.len() <= 4, "{points:?}");
        assert_clear_of(&points, a);
        // 出线方向确实朝下：先离开图形再拐
        assert!(points[1].y > a.max_y, "{points:?}");
        assert_eq!(points[1].x, 60.0);
    }

    #[test]
    fn target_port_facing_outward_is_entered_from_outside() {
        let b = box_(300.0, 0.0, 120.0, 80.0);
        // 终点是右边中点、朝右出线：必须从右侧进入
        let points = orthogonal(
            point(60.0, 200.0),
            None,
            point(420.0, 40.0),
            Some(RIGHT),
            None,
            Some(b),
        );
        let n = points.len();
        assert_eq!(*points.last().unwrap(), point(420.0, 40.0));
        assert!(points[n - 2].x > b.max_x, "{points:?}");
        assert_eq!(points[n - 2].y, 40.0);
        assert!(points.len() <= 4, "{points:?}");
        assert_clear_of(&points, b);
    }

    #[test]
    fn free_ends_without_boxes_keep_the_plain_elbows() {
        let points = orthogonal(point(0.0, 0.0), None, point(100.0, 60.0), None, None, None);
        assert_points(&points, &[(0.0, 0.0), (100.0, 0.0), (100.0, 60.0)]);
        // 用户拖了拐点：听用户的，不再绕
        let a = box_(0.0, 0.0, 120.0, 80.0);
        let points = polyline(route_around_boxes(
            ConnectorKind::Orthogonal,
            RouteEnd {
                point: point(60.0, 80.0),
                dir: Some(DOWN),
                obstacle: Some(a),
            },
            RouteEnd {
                point: point(300.0, 20.0),
                dir: None,
                obstacle: None,
            },
            &[point(60.0, 20.0)],
            &[],
        ));
        assert!(points.contains(&point(60.0, 20.0)));
    }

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
