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

pub mod edit;
pub(crate) mod parallel;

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

/// 初始两柄在弦的同侧，水平、竖直与斜向拖出都能看到弯曲。
pub fn bezier_controls(start: Point, end: Point) -> [Point; 2] {
    let delta = end.sub(start);
    let offset = Point::new(delta.y, -delta.x).scale(0.3);
    [
        start.lerp(end, 1. / 3.).add(offset),
        start.lerp(end, 2. / 3.).add(offset),
    ]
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
            Route::Polyline(cleanup_with_waypoints(points, waypoints))
        }
        ConnectorKind::Bezier => {
            let [a, b] = match waypoints {
                [a, b] => [*a, *b],
                _ => bezier_controls(start, end),
            };
            Route::Cubic(vec![[start, a, b, end]])
        }
        ConnectorKind::Curved => {
            Route::Cubic(curved_segments(start, start_dir, end, end_dir, waypoints))
        }
        // 自由曲线的采样点不在入参里，这里只连两端；带采样点的路线见 `render::route_of`
        ConnectorKind::Freehand => Route::Cubic(super::freehand::segments(start, end, &[])),
    }
}

/// 布线用的一端：坐标、出线方向（自由端为 `None`）、所在元素的呈现外接框（自由端为 `None`）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RouteEnd {
    pub point: Point,
    pub dir: Option<Point>,
    pub obstacle: Option<Bounds>,
}

/// 知道两端所在元素的直角布线：先绕开两端所在的元素与途中的障碍（`obstacles`：页面上其他
/// 图形 / 文本的呈现外接框，不含两端元素），找不到路再同 [`route`]。
///
/// 带用户拐点时按段处理：头一段从起点所在的框里按出线方向出来，最后一段按出线方向进到终点
/// 所在的框里（这两段照样绕开途中的障碍）；中间的段是用户定的路，直接走肘形折线。
pub fn route_around_boxes(
    kind: ConnectorKind,
    start: RouteEnd,
    end: RouteEnd,
    waypoints: &[Point],
    obstacles: &[Bounds],
    paper: Option<Bounds>,
) -> Route {
    if !matches!(kind, ConnectorKind::Orthogonal) {
        return route(kind, start.point, start.dir, end.point, end.dir, waypoints);
    }
    // 两端落在同一个框里：那个框是这次的背景（容器 / 底板），不绕
    let mut others: Vec<Bounds> = obstacles
        .iter()
        .copied()
        .filter(|box_| !box_.contains_point(start.point) && !box_.contains_point(end.point))
        .collect();
    if waypoints.is_empty() {
        if let Some(points) = route_around(start, end, &others, paper) {
            let points: Vec<Point> = once(start.point).chain(points).collect();
            return Route::Polyline(cleanup_polyline(points));
        }
        return route(kind, start.point, start.dir, end.point, end.dir, waypoints);
    }
    // 带拐点：逐段接起来
    let mut points = vec![start.point];
    let mut current = RouteEnd {
        dir: start.dir,
        obstacle: start.obstacle,
        ..start
    };
    let targets = waypoints
        .iter()
        .copied()
        .map(|waypoint| RouteEnd {
            point: waypoint,
            dir: None,
            obstacle: None,
        })
        .chain(once(end));
    for (index, target) in targets.enumerate() {
        let last = index == waypoints.len();
        // 头一段与最后一段绕开途中的障碍；中间的段听用户的
        let avoid_others = index == 0 || last;
        // 渲染器已排除两端图形。分段后另一端的框仍然是障碍，不能从中穿过。
        let opposite = if last { start.obstacle } else { end.obstacle };
        let count = others.len();
        if avoid_others {
            others.extend(
                opposite.filter(|b| {
                    !b.contains_point(current.point) && !b.contains_point(target.point)
                }),
            );
        }
        let leg = if avoid_others {
            route_around(current, target, &others, paper)
        } else {
            None
        }
        .unwrap_or_else(|| {
            orthogonal_segments(current.point, current.dir, target.point, target.dir, &[])
        });
        others.truncate(count);
        points.extend(leg);
        current = target;
    }
    Route::Polyline(cleanup_with_waypoints(points, waypoints))
}

/// 两端元素外接框的外扩边距，以及出线后先走的一小段（pt）。小段不短于最长的箭头
/// （线宽 4pt 时 12pt），箭头才不会叠在第一个拐角上。
const BOX_MARGIN: f64 = 8.0;
const EXIT_STUB: f64 = 12.0;
/// 每拐一个弯的附加代价（相当于多走这么多 pt）：长度相近时取拐弯少的路。
const TURN_COST: f64 = 20.0;
/// 网格在两端出线方向上再往外延伸的距离：保证「先出线再拐弯」的那一步有处可落。
const OUTER_REACH: f64 = 40.0;
/// 只限制提供网格坐标的途中障碍数，通道内所有障碍都参与碰撞检测。
const MAX_OBSTACLES: usize = 24;
/// 途中障碍离「两端包围盒」超过这个距离（pt）就不再纳入：合理的路线用不着绕到那么外面。
const CORRIDOR_REACH: f64 = 48.0;
pub(super) fn corridor(from: Point, to: Point) -> Bounds {
    Bounds::from_points([from, to])
        .unwrap()
        .expand(CORRIDOR_REACH + BOX_MARGIN)
}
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

/// 沿端口的出线轴向外拖动时，只校正横向误差。短距离斜拖或朝背面拖不锁轴。
pub(crate) fn on_exit_axis(port: Point, dir: Point, free: Point, tolerance: f64) -> Option<Point> {
    let axis = axis_dir(dir);
    let delta = free.sub(port);
    let along = delta.dot(axis);
    let across = delta.cross(axis).abs();
    (along > across && across <= tolerance).then(|| {
        if axis.x == 0. {
            Point::new(port.x, free.y)
        } else {
            Point::new(free.x, port.y)
        }
    })
}

/// 已存的自由端或精确落点不能挪动。末段短到放不下箭头时，让两端相向出线，
/// 由原来的双端布线器把偏差放到中段。短线没有两段引线的空间，仍按原规则走。
pub(super) fn free_tip_direction(port: Point, dir: Point, free: Point, size: f64) -> Option<Point> {
    let projected = on_exit_axis(port, dir, free, size)?;
    let length = port.dist(projected);
    (projected != free && length >= BOX_MARGIN + 2. * EXIT_STUB.max(size))
        .then(|| axis_dir(dir).scale(-1.))
}

/// 绕开 `own`（起点、终点所在元素的外接框，自由端为 `None`）与 `others`（途中的障碍）的
/// 直角折线：返回 `from` 之后（含）到 `to`（含）的点；找不到路返回 `None`。
///
/// 先按「从 `from` 沿出线方向离开、沿 `to` 的出线方向进入」找；这样找不到（比如出线方向上
/// 紧贴着别的框）再放宽对进出方向的约束，只保证不穿框。两端挨得很近、标准净空下挤不下时，
/// 逐级缩小净空再试——线贴得紧一点，也强于从图形上穿过去。
fn route_around(
    start: RouteEnd,
    end: RouteEnd,
    others: &[Bounds],
    paper: Option<Bounds>,
) -> Option<Vec<Point>> {
    let (from, to) = (start.point, end.point);
    if start.obstacle.is_none() && end.obstacle.is_none() && others.is_empty() {
        return None;
    }
    // 途中的障碍只留「两端包围盒附近」的那些，按离两端和中点的远近选择网格坐标
    let mut near: Vec<Bounds> = Vec::new();
    if !others.is_empty() {
        let corridor = corridor(from, to);
        let middle = from.lerp(to, 0.5);
        let mut candidates: Vec<(f64, Bounds)> = others
            .iter()
            .filter(|box_| box_.intersects(corridor))
            .map(|box_| {
                let center = box_.center();
                (
                    center
                        .dist(middle)
                        .min(center.dist(from))
                        .min(center.dist(to)),
                    *box_,
                )
            })
            .collect();
        candidates.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        near = candidates.into_iter().map(|(_, box_)| box_).collect();
    }
    // 只在原路线越界时重试。用户主动放在纸外的端点 / 拐点原样保留。
    // 纸内无路时宁可沿用原路线，也不截断连接或穿过障碍。
    let search = |frame| {
        [BOX_MARGIN, 2.0, 0.0]
            .into_iter()
            .find_map(|clearance| route_with_clearance(start, end, &near, clearance, frame))
    };
    let points = search(None)?;
    if let Some(frame) = paper.filter(|f| f.contains_point(from) && f.contains_point(to)) {
        if points.iter().any(|&p| !frame.contains_point(p)) {
            return search(Some(frame)).or(Some(points));
        }
    }
    Some(points)
}

/// 每条网格线上以一位代表一段相邻边。与障碍内部相交才禁止，精确贴边可走。
/// 两端、两个引线、两个端框、途中障碍和最外层边界最多占 58 个坐标。
fn blocked_edges(along: &[f64], across: &[f64], boxes: &[Bounds], vertical: bool) -> Vec<u64> {
    const { assert!(2 * MAX_OBSTACLES + 10 <= 64) };
    let mut rows = vec![0; across.len()];
    for b in boxes {
        let (x0, x1, y0, y1) = if vertical {
            (b.min_y, b.max_y, b.min_x, b.max_x)
        } else {
            (b.min_x, b.max_x, b.min_y, b.max_y)
        };
        let first = along.partition_point(|x| *x <= x0).saturating_sub(1);
        let end = along.partition_point(|x| *x < x1).min(along.len() - 1);
        if end <= first {
            continue;
        }
        let lo = across.partition_point(|y| *y <= y0);
        let hi = across.partition_point(|y| *y < y1);
        if hi <= lo {
            continue;
        }
        let mask = (1u64 << end) - (1u64 << first);
        for row in &mut rows[lo..hi] {
            *row |= mask;
        }
    }
    rows
}

fn route_with_clearance(
    start: RouteEnd,
    end: RouteEnd,
    near: &[Bounds],
    clearance: f64,
    frame: Option<Bounds>,
) -> Option<Vec<Point>> {
    let (from, from_dir) = (start.point, start.dir);
    let (to, to_dir) = (end.point, end.dir);
    let own = [start.obstacle, end.obstacle];
    let inflate = |b: &Bounds| Bounds {
        min_x: b.min_x - clearance,
        min_y: b.min_y - clearance,
        max_x: b.max_x + clearance,
        max_y: b.max_y + clearance,
    };
    let same = |a: &Bounds, b: &Bounds| {
        (a.min_x - b.min_x).abs() < EPS
            && (a.min_y - b.min_y).abs() < EPS
            && (a.max_x - b.max_x).abs() < EPS
            && (a.max_y - b.max_y).abs() < EPS
    };
    let obstacles: Vec<Bounds> = own
        .iter()
        .flatten()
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
    // 手工折点可能比默认出线长度更近。沿端口方向已经可以直达时，不要越过折点再绕回来。
    let direct = |p: Point, q: Point, dir: Point, own: Option<Bounds>| {
        let direction = snap_dir(dir, p, own.as_slice());
        let delta = q.sub(p);
        delta.dot(direction) > 0.
            && delta.cross(direction).abs() < 1e-9
            && !near.iter().any(|b| crosses(p, q, &inflate(b)))
    };
    if match (from_dir, to_dir) {
        (Some(dir), None) if own[1].is_none() => direct(from, to, dir, own[0]),
        (None, Some(dir)) if own[0].is_none() => direct(to, from, dir, own[1]),
        _ => false,
    } {
        return Some(vec![to]);
    }
    // `point` 落在 `o` 的范围里（含贴着边）时，沿 `dir` 还有多远到它的边；不在里面返回 `None`
    let within = |point: Point, o: &Bounds, dir: Point| -> Option<f64> {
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
    // 出线点：先沿出线方向走出自己所在的框，再走一小段；那一小段停在挡在前面的障碍前面
    // （不越过它），对面就是另一端的框时只走到两框中间——两头在这里碰头，挨得再近也是
    // 一条直线，不会越过对方再折回来。
    let exit = |p: Point, dir: Option<Point>, mine: Option<Bounds>, theirs: Option<Bounds>| {
        let Some(dir) = dir else {
            return (p, None);
        };
        let mine = mine.as_ref().map(inflate);
        let facing = mine.iter().copied().collect::<Vec<_>>();
        let dir = snap_dir(dir, p, &facing);
        let mut current = p;
        for _ in 0..4 {
            let distance = mine
                .iter()
                .filter_map(|o| within(current, o, dir))
                .fold(0.0_f64, f64::max);
            if distance <= EPS {
                break;
            }
            current = Point::new(current.x + dir.x * distance, current.y + dir.y * distance);
        }
        // 沿出线方向到各个障碍的近边的距离（只在出线这条线上、且还在前方的才算）
        let horizontal = dir.x != 0.0;
        let (along, across) = if horizontal {
            (current.x, current.y)
        } else {
            (current.y, current.x)
        };
        let sign = if horizontal { dir.x } else { dir.y };
        // 纸边也会限制引线长度，不能先出纸再折回。
        let mut room = frame
            .and_then(|f| within(current, &f, dir))
            .unwrap_or(f64::INFINITY);
        let mut room_theirs = f64::INFINITY;
        for o in &obstacles {
            if mine.is_some_and(|b| same(&b, o)) {
                continue;
            }
            let (near_edge, far_edge, low, high) = if horizontal {
                (o.min_x, o.max_x, o.min_y, o.max_y)
            } else {
                (o.min_y, o.max_y, o.min_x, o.max_x)
            };
            if across < low - EPS || across > high + EPS {
                continue;
            }
            let boundary = if sign > 0.0 { near_edge } else { far_edge };
            // 已经走过了的障碍不算
            let distance = (boundary - along) * sign;
            if distance < -EPS {
                continue;
            }
            let distance = distance.max(0.0);
            room = room.min(distance);
            if theirs.is_some_and(|b| same(&inflate(&b), o)) {
                room_theirs = room_theirs.min(distance);
            }
        }
        let stub = EXIT_STUB.min(room).min(room_theirs / 2.0).max(0.0);
        (
            Point::new(current.x + dir.x * stub, current.y + dir.y * stub),
            Some(dir),
        )
    };
    let (p0, d0) = exit(from, from_dir, own[0], own[1]);
    let (q0, d1) = exit(to, to_dir, own[1], own[0]);
    if frame.is_some_and(|f| !f.contains_point(p0) || !f.contains_point(q0)) {
        return None;
    }
    if p0.dist(q0) <= 1e-6 {
        return Some(vec![to]);
    }

    // 两端相向且中间通道畅通时，折线居中。只检查引线之外的部分，
    // 两段引线已由 exit 按框和净空截短。中段受阻仍由网格寻路。
    if let (Some(a), Some(b)) = (d0, d1) {
        let room = q0.sub(p0).dot(a);
        // 并排的同向端口已经留足两端引线时，直接接通两引线，避免额外外绕一圈。
        if a.dot(b) > 0.999
            && room.abs() < EPS
            && p0.dist(from) > EPS
            && q0.dist(to) > EPS
            && obstacles.iter().all(|o| !crosses(p0, q0, o))
        {
            return Some(vec![p0, q0, to]);
        }
        if a.dot(b) < -0.999 && room >= 0. {
            let p = p0.add(a.scale(room * 0.5));
            let q = q0.add(b.scale(room * 0.5));
            if obstacles
                .iter()
                .all(|o| !crosses(p0, p, o) && !crosses(p, q, o) && !crosses(q, q0, o))
            {
                return Some(vec![p, q, to]);
            }
        }
    }

    // 稀疏网格：两端出线点的坐标、出线方向上再往外的坐标（保证进 / 出的那一步存在）+ 各障碍的边
    let mut xs = vec![p0.x, q0.x];
    let mut ys = vec![p0.y, q0.y];
    let grid_limit = own.iter().flatten().count() + MAX_OBSTACLES;
    for o in obstacles.iter().take(grid_limit) {
        xs.extend([o.min_x, o.max_x]);
        ys.extend([o.min_y, o.max_y]);
    }
    // 密集图额外保留最外层绕行通道。其它矩形只封住网格边，不再扩大搜索空间。
    if obstacles.len() > grid_limit {
        xs.extend([
            obstacles.iter().map(|o| o.min_x).reduce(f64::min)?,
            obstacles.iter().map(|o| o.max_x).reduce(f64::max)?,
        ]);
        ys.extend([
            obstacles.iter().map(|o| o.min_y).reduce(f64::min)?,
            obstacles.iter().map(|o| o.max_y).reduce(f64::max)?,
        ]);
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
    // 截到纸边的只是候选网格坐标。随后仍用原障碍判定通行，不能直接裁切最终折线。
    if let Some(f) = frame {
        for x in &mut xs {
            *x = x.clamp(f.min_x, f.max_x);
        }
        for y in &mut ys {
            *y = y.clamp(f.min_y, f.max_y);
        }
    }
    sort_dedup(&mut xs);
    sort_dedup(&mut ys);
    let index_of =
        |values: &[f64], value: f64| values.iter().position(|v| (*v - value).abs() < 1e-6);
    let (si, sj) = (index_of(&xs, p0.x)?, index_of(&ys, p0.y)?);
    let (gi, gj) = (index_of(&xs, q0.x)?, index_of(&ys, q0.y)?);
    let node = |i: usize, j: usize| Point::new(xs[i], ys[j]);
    let masks = (obstacles.len() > grid_limit).then(|| {
        (
            blocked_edges(&xs, &ys, &obstacles, false),
            blocked_edges(&ys, &xs, &obstacles, true),
        )
    });
    let free = |i: usize, j: usize| !obstacles.iter().any(|o| inside(node(i, j), o));
    // 相邻网格点之间能走：两端都不在障碍里，线段不穿障碍
    let step_ok = |a: (usize, usize), b: (usize, usize)| {
        if let Some((horizontal, vertical)) = &masks {
            return if a.1 == b.1 {
                horizontal[a.1] & (1 << a.0.min(b.0)) == 0
            } else {
                vertical[a.0] & (1 << a.1.min(b.1)) == 0
            };
        }
        if !free(a.0, a.1) || !free(b.0, b.1) {
            return false;
        }
        let (pa, pb) = (node(a.0, a.1), node(b.0, b.1));
        !obstacles.iter().any(|o| crosses(pa, pb, o))
    };

    // 带方向的 A*，曼哈顿距离是剩余路程下界。同估价按累计代价、原下标排，保留等价路径次序。
    // 状态 = (网格点, 进入方向)；拐弯加代价，不许原路折回
    let (cols, rows) = (xs.len(), ys.len());
    let state = |i: usize, j: usize, d: usize| (i * rows + j) * 4 + d;
    let goal_dir = d1.map(|dir| dir_index(Point::new(-dir.x, -dir.y)));
    let search = |constrained: bool| -> Option<Vec<Point>> {
        let mut cost = vec![f64::INFINITY; cols * rows * 4];
        let mut parent = vec![None::<usize>; cols * rows * 4];
        let mut queue = BinaryHeap::new();
        let priority = |g: f64, i: usize, j: usize| {
            let lower = (xs[gi] - xs[i]).abs() + (ys[gj] - ys[j]).abs();
            (Reverse(Ordered(g + lower)), Reverse(Ordered(g)))
        };
        let initial: Vec<usize> = match d0 {
            Some(dir) if constrained => vec![dir_index(dir)],
            _ => (0..4).collect(),
        };
        for d in initial {
            cost[state(si, sj, d)] = 0.0;
            queue.push((priority(0., si, sj), state(si, sj, d)));
        }
        let mut best: Option<usize> = None;
        while let Some(((_, Reverse(Ordered(c))), current)) = queue.pop() {
            let d = current % 4;
            let cell = current / 4;
            let (i, j) = (cell / rows, cell % rows);
            if c > cost[current] {
                continue;
            }
            let at_goal = (i, j) == (gi, gj);
            // 两端背向出线且 q0 到端口已有足够的直线时，可在 q0 转弯，不用绕到外侧网格点。
            // 仍然禁止逆向折返，短引线则沿用原来的终点方向限制。
            let can_enter = |wanted: usize| {
                wanted == d
                    || (d0.is_some_and(|start| start.dot(DIRS[wanted]) > 0.999)
                        && from.sub(to).dot(DIRS[wanted]) > EPS
                        && q0.dist(to) + EPS >= EXIT_STUB
                        && DIRS[wanted].dot(DIRS[d]).abs() < EPS)
            };
            if at_goal && (!constrained || goal_dir.is_none_or(can_enter)) {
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
                // 在终点引线上拐弯也计入路径代价，同价优先保留原来的直入路线。
                let entry_cost =
                    if (ni, nj) == (gi, gj) && constrained && goal_dir.is_some_and(|g| g != next_d)
                    {
                        TURN_COST + EPS
                    } else {
                        0.
                    };
                let next_cost = c
                    + node(i, j).dist(node(ni, nj))
                    + if next_d == d { 0.0 } else { TURN_COST }
                    + entry_cost;
                let target = state(ni, nj, next_d);
                if next_cost < cost[target] {
                    cost[target] = next_cost;
                    parent[target] = Some(current);
                    queue.push((priority(next_cost, ni, nj), target));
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

/// 自环：两端钉在同一个元素上的直角连接线。从起点沿出线方向走出去 30 pt，
/// 绕到终点的出线方向上再回来——不从这个元素中间穿过去。
pub fn self_loop(
    start: Point,
    start_dir: Point,
    end: Point,
    end_dir: Point,
    bounds: Bounds,
) -> Vec<Point> {
    loop_with_reach(start, start_dir, end, end_dir, bounds, 30.)
}

fn loop_with_reach(
    start: Point,
    start_dir: Point,
    end: Point,
    end_dir: Point,
    bounds: Bounds,
    reach: f64,
) -> Vec<Point> {
    let a = axis_dir(start_dir);
    let b = axis_dir(end_dir);
    let p1 = start.add(a.scale(reach));
    let p2 = end.add(b.scale(reach));
    let mut points = vec![start];
    if start.dist(end) < EPS && a.dot(b) > 0.5 {
        let side = Point::new(-a.y, a.x).scale(reach - 10.);
        let inner = start.add(a.scale(EXIT_STUB));
        points.extend([p1, p1.add(side), inner.add(side), inner]);
    } else if a.dot(b) > 0.5 {
        // 同一侧的两端可能不等高（或不等宽），沿较外侧的端口对齐。
        let far = p1.dot(a).max(p2.dot(a));
        points.extend([p1, p2].map(|p| p.add(a.scale(far - p.dot(a)))));
    } else if a.dot(b).abs() < 0.5 {
        // 相邻的两边：拐一个角
        points.push(p1);
        // 先沿起点的出线方向走到终点那条边的延长线上，再折向终点
        let corner = if a.x != 0.0 {
            Point::new(p1.x, p2.y)
        } else {
            Point::new(p2.x, p1.y)
        };
        points.push(corner);
        points.push(p2);
    } else {
        // 左右端口从上方绕行，上下端口从右侧绕行。
        let around = |p: Point| {
            if a.x != 0. {
                Point::new(p.x, bounds.min_y - reach)
            } else {
                Point::new(bounds.max_x + reach, p.y)
            }
        };
        points.extend([p1, around(p1), around(p2), p2]);
    }
    points.push(end);
    cleanup_polyline(points)
}

/// 折线按弧长的中点，以及它所在的那一段是不是竖着的。
pub fn polyline_midpoint(points: &[Point]) -> Option<(Point, bool)> {
    let total: f64 = points.windows(2).map(|s| s[0].dist(s[1])).sum();
    if total <= EPS {
        return points.first().map(|p| (*p, false));
    }
    let mut walked = 0.0;
    for segment in points.windows(2) {
        let (a, b) = (segment[0], segment[1]);
        let length = a.dist(b);
        if walked + length >= total / 2.0 {
            let t = ((total / 2.0 - walked) / length).clamp(0.0, 1.0);
            return Some((a.lerp(b, t), (b.x - a.x).abs() < (b.y - a.y).abs()));
        }
        walked += length;
    }
    points.last().map(|p| (*p, false))
}

/// `point` 在折线上最近点的弧长位置（从折线起点量起）：按线段投影算，落在长线段中间也算数，
/// 不会被「最近的顶点是哪一头」带偏。没有线段返回 `None`。
pub fn polyline_arc_position(points: &[Point], point: Point) -> Option<f64> {
    let mut walked = 0.0;
    let mut best: Option<(f64, f64)> = None;
    for segment in points.windows(2) {
        let (a, b) = (segment[0], segment[1]);
        let length = a.dist(b);
        let span = b.sub(a);
        let along = if length > f64::EPSILON {
            point.sub(a).dot(span) / (length * length)
        } else {
            0.0
        }
        .clamp(0.0, 1.0);
        let distance = a.lerp(b, along).dist(point);
        if best.is_none_or(|(closest, _)| distance < closest) {
            best = Some((distance, walked + along * length));
        }
        walked += length;
    }
    best.map(|(_, position)| position)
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
    cleanup_with_waypoints(points, &[])
}

fn cleanup_with_waypoints(points: Vec<Point>, waypoints: &[Point]) -> Vec<Point> {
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
            // 折返的人工拐点不是冗余点，移除后整段将不再经过它。
            if !collinear || (b.sub(a).dot(c.sub(b)) < 0. && waypoints.contains(&b)) {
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
            None,
        ))
    }

    /// 线段的每一截都离 `area` 至少 `margin`（没从边上擦过去）。
    fn assert_clear_with_margin(points: &[Point], area: Bounds, margin: f64) {
        assert_clear_of(points, area.expand(margin - 1.0));
    }

    #[test]
    fn fixed_page_routes_around_the_inside_of_a_wall_and_preserves_manual_exits() {
        let paper = box_(0., 0., 400., 300.);
        let wall = box_(170., 0., 50., 90.);
        let path = |frame, via: &[Point]| {
            polyline(route_around_boxes(
                ConnectorKind::Orthogonal,
                RouteEnd {
                    point: point(100., 20.),
                    dir: Some(RIGHT),
                    obstacle: Some(box_(0., 0., 100., 40.)),
                },
                RouteEnd {
                    point: point(300., 20.),
                    dir: Some(LEFT),
                    obstacle: Some(box_(300., 0., 100., 40.)),
                },
                via,
                &[wall],
                frame,
            ))
        };
        let unrestricted = path(None, &[]);
        assert!(unrestricted.iter().any(|p| p.y < 0.));
        let fixed = path(Some(paper), &[]);
        assert!(fixed.iter().all(|&p| paper.contains_point(p)), "{fixed:?}");
        assert!(fixed.iter().any(|p| p.y > wall.max_y));
        assert_clear_of(&fixed, wall);
        let outside = point(194., -35.);
        let manual = path(Some(paper), &[outside]);
        assert!(crate::engine::geom::hit::distance_to_polyline(outside, &manual) < EPS);
    }

    #[test]
    fn fixed_page_shortens_exit_stubs_only_when_they_would_leave_the_paper() {
        let paper = box_(0., 0., 300., 300.);
        for x in [296., 289., 260.] {
            let endpoint = |y| RouteEnd {
                point: point(x, y),
                dir: Some(RIGHT),
                obstacle: Some(box_(x - 90., y - 20., 90., 40.)),
            };
            let path = |frame| {
                polyline(route_around_boxes(
                    ConnectorKind::Orthogonal,
                    endpoint(60.),
                    endpoint(200.),
                    &[],
                    &[],
                    frame,
                ))
            };
            let fixed = path(Some(paper));
            assert!(fixed.iter().all(|&p| paper.contains_point(p)), "{fixed:?}");
            assert!(fixed[1].x > x && fixed[fixed.len() - 2].x > x);
            if x == 260. {
                assert_points(
                    &fixed,
                    &[(260., 60.), (280., 60.), (280., 200.), (260., 200.)],
                );
                assert_eq!(fixed, path(None));
            }
        }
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
    fn grid_return_turns_at_the_exit_stub_without_overshooting_the_frame() {
        let obstacles = [
            box_(60., 160., 120., 84.),
            box_(340., 160., 120., 84.),
            box_(200., 264., 120., 84.),
        ];
        let points = around(
            point(320., 202.),
            Some(RIGHT),
            point(60., 306.),
            Some(LEFT),
            Some(box_(200., 160., 120., 84.)),
            Some(box_(60., 264., 120., 84.)),
            &obstacles,
        );
        for b in obstacles {
            assert_clear_of(&points, b);
        }
        assert!(points.iter().all(|p| p.x >= 40. - EPS), "{points:?}");
        assert!(points[points.len() - 2].x <= 48.);
    }

    #[test]
    fn dense_routes_check_even_obstacles_outside_the_coordinate_budget() {
        for vertical in [false, true] {
            let xy = |x, y| if vertical { point(y, x) } else { point(x, y) };
            let obstacles: Vec<_> = (0..100)
                .map(|i| {
                    let x = 50. + 20. * f64::from(i);
                    let h = if i == 23 || i == 78 { 43. } else { 6. };
                    Bounds::from_points([xy(x, -h), xy(x + 8., h)]).unwrap()
                })
                .collect();
            let points = around(
                xy(0., 0.),
                None,
                xy(2100., 0.),
                None,
                None,
                None,
                &obstacles,
            );
            assert_eq!(points.first(), Some(&xy(0., 0.)));
            assert_eq!(points.last(), Some(&xy(2100., 0.)));
            for area in obstacles {
                assert_clear_with_margin(&points, area, BOX_MARGIN);
            }
        }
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
            None,
        ));
        // 路线照常经过用户拖的拐点（与相邻段共线时不必单列成顶点，落在线上即可）；
        // 头一段照样绕开挡在出线方向上的障碍（不再横穿它）
        let waypoint = point(210.0, 120.0);
        assert!(
            crate::engine::geom::hit::distance_to_polyline(waypoint, &points) <= 1e-6,
            "{points:?}"
        );
        assert_clear_of(&points, box_(150.0, 0.0, 80.0, 80.0));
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
            None,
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

    #[test]
    fn waypoint_legs_leave_and_enter_along_the_port_directions() {
        // 两个用户拐点：头一段从起点所在的框沿出线方向走到第一个拐点，中间一段听用户的，
        // 最后一段逆着终点端口的朝向进到终点所在的框里
        let a = box_(0.0, 0.0, 100.0, 60.0);
        let b = box_(300.0, 200.0, 100.0, 60.0);
        let points = polyline(route_around_boxes(
            ConnectorKind::Orthogonal,
            RouteEnd {
                point: point(100.0, 30.0),
                dir: Some(RIGHT),
                obstacle: Some(a),
            },
            RouteEnd {
                point: point(300.0, 230.0),
                dir: Some(LEFT),
                obstacle: Some(b),
            },
            &[point(150.0, 30.0), point(150.0, 230.0)],
            &[],
            None,
        ));
        assert_points(
            &points,
            &[(100.0, 30.0), (150.0, 30.0), (150.0, 230.0), (300.0, 230.0)],
        );
        assert_clear_of(&points, a);
        assert_clear_of(&points, b);
    }

    #[test]
    fn a_single_waypoint_still_splits_the_route_into_legs() {
        // 只有一个拐点时也要走「头一段 + 最后一段」，不能把拐点跳过去
        let a = box_(0.0, 0.0, 100.0, 60.0);
        let b = box_(300.0, 200.0, 100.0, 60.0);
        let points = polyline(route_around_boxes(
            ConnectorKind::Orthogonal,
            RouteEnd {
                point: point(100.0, 30.0),
                dir: Some(RIGHT),
                obstacle: Some(a),
            },
            RouteEnd {
                point: point(300.0, 230.0),
                dir: Some(LEFT),
                obstacle: Some(b),
            },
            &[point(150.0, 30.0)],
            &[],
            None,
        ));
        assert_clear_of(&points, a);
        assert_clear_of(&points, b);
        for waypoint in [point(150.0, 30.0), point(300.0, 230.0)] {
            assert!(
                crate::engine::geom::hit::distance_to_polyline(waypoint, &points) <= 1e-6,
                "{points:?} 没有经过 {waypoint:?}"
            );
        }
    }

    #[test]
    fn a_wall_ten_points_from_the_port_is_routed_around() {
        // 出线方向上 10pt 处横着一堵墙（比起点所在的框上下都长）：常规的 8pt 净空挤不下，
        // 就贴得紧一点从墙外面绕过去，而不是从墙上穿过去
        let a = box_(0.0, 0.0, 100.0, 60.0);
        let wall = box_(110.0, -20.0, 30.0, 100.0);
        let points = around(
            point(100.0, 30.0),
            Some(RIGHT),
            point(300.0, 30.0),
            Some(LEFT),
            Some(a),
            None,
            &[wall],
        );
        assert_clear_of(&points, wall);
        assert_clear_of(&points, a);
    }

    #[test]
    fn self_loop_on_the_same_side_is_a_u_outside_the_shape() {
        let bounds = box_(0.0, 0.0, 100.0, 60.0);
        let points = self_loop(point(100.0, 30.0), RIGHT, point(100.0, 50.0), RIGHT, bounds);
        assert_points(
            &points,
            &[(100.0, 30.0), (130.0, 30.0), (130.0, 50.0), (100.0, 50.0)],
        );
        assert_clear_of(&points, bounds);
    }

    #[test]
    fn self_loop_on_adjacent_sides_takes_the_outer_corner() {
        let bounds = box_(0.0, 0.0, 100.0, 60.0);
        let points = self_loop(point(100.0, 30.0), RIGHT, point(50.0, 60.0), DOWN, bounds);
        assert_points(
            &points,
            &[
                (100.0, 30.0),
                (130.0, 30.0),
                (130.0, 90.0),
                (50.0, 90.0),
                (50.0, 60.0),
            ],
        );
        assert_clear_of(&points, bounds);
    }

    #[test]
    fn self_loop_on_opposite_sides_goes_over_the_top() {
        // 两端在相对的两条边上：从元素的上方绕过去，不横穿元素
        let bounds = box_(0.0, 0.0, 100.0, 60.0);
        let points = self_loop(point(100.0, 30.0), RIGHT, point(0.0, 30.0), LEFT, bounds);
        assert_points(
            &points,
            &[
                (100.0, 30.0),
                (130.0, 30.0),
                (130.0, -30.0),
                (-30.0, -30.0),
                (-30.0, 30.0),
                (0.0, 30.0),
            ],
        );
        assert_clear_of(&points, bounds);
    }

    #[test]
    fn polyline_midpoint_walks_half_the_arc_length() {
        // 单段：几何中点，所在的那一段是横的
        assert_eq!(
            polyline_midpoint(&[point(0.0, 0.0), point(10.0, 0.0)]),
            Some((point(5.0, 0.0), false))
        );
        // 多段：按弧长走到一半，落在竖着的那一段中间
        assert_eq!(
            polyline_midpoint(&[
                point(0.0, 0.0),
                point(10.0, 0.0),
                point(10.0, 10.0),
                point(20.0, 10.0),
            ]),
            Some((point(10.0, 5.0), true))
        );
        // 中点恰好落在拐点上：算在前一段上（这里是横的）
        assert_eq!(
            polyline_midpoint(&[point(0.0, 0.0), point(10.0, 0.0), point(10.0, 10.0)]),
            Some((point(10.0, 0.0), false))
        );
        // 退化：一个点、没有点
        assert_eq!(
            polyline_midpoint(&[point(3.0, 4.0)]),
            Some((point(3.0, 4.0), false))
        );
        assert_eq!(polyline_midpoint(&[]), None);
    }

    #[test]
    fn arc_position_projects_onto_segments_not_vertices() {
        let polyline = [
            point(0.0, 0.0),
            point(30.0, 0.0),
            point(30.0, 75.0),
            point(70.0, 75.0),
        ];
        // 长线段的前半截：离这一段起点的顶点更近，但位置在线段里头
        assert_eq!(
            polyline_arc_position(&polyline, point(40.0, 75.0)),
            Some(115.0)
        );
        assert_eq!(
            polyline_arc_position(&polyline, point(50.0, 60.0)),
            Some(125.0)
        );
        // 顶点上
        assert_eq!(
            polyline_arc_position(&polyline, point(30.0, 75.0)),
            Some(105.0)
        );
        // 折线之前 / 之后：夹到两端
        assert_eq!(
            polyline_arc_position(&polyline, point(-5.0, 0.0)),
            Some(0.0)
        );
        assert_eq!(
            polyline_arc_position(&polyline, point(90.0, 80.0)),
            Some(145.0)
        );
        // 没有线段
        assert_eq!(
            polyline_arc_position(&[point(1.0, 1.0)], point(0.0, 0.0)),
            None
        );
        assert_eq!(polyline_arc_position(&[], point(0.0, 0.0)), None);
    }
}
