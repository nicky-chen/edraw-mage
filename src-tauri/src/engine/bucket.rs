//! 油漆桶：把页面上的轮廓与连接线当墙，找出点在哪个封闭面里（最里面的那个面），
//! 落一块同形的多边形（「图形自带的单位框路径」`ShapeElement.outline`，点集就是面的边界）。
//!
//! 步骤：
//! 1. 收墙：可见图形的轮廓（展开成折线）与连接线的路线，按段收进来（超过 `MAX_WALLS` 放弃）。
//! 2. 吸合与剖分：端点离得 ≤ `SNAP`（0.5pt）的并成同一个顶点；两两求真正的交点与端点落到
//!    别的线段上的 T 形接头，把线段拆开——平面被切成不再相交的边。
//! 3. 搭桥：悬空的端点（度数为 1）离另一个悬空端点 ≤ `BRIDGE`（6pt）就补一条边连上（缺口合拢）。
//! 4. 找面：按顶点角度序走半边，一圈有向边就是一个面；取有向面积为正（内面）的面里、
//!    包住点击点且面积最小的那个。

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use super::geom::hit::{
    closest_point_on_segment, distance_to_segment, point_in_polygon, segment_intersection,
};
use super::geom::{self, Bounds, Point};
use super::layers;
use super::model::{Element, Fill, Page, ShapeElement, ShapeKind};
use super::render;
use super::routing;
use super::shapes::{self, Geometry};

/// 端点吸合半径（pt）：离得这么近的端点当成同一个顶点。
pub const SNAP: f64 = 0.5;
/// 缺口搭桥（pt）：两个悬空端点离得这么近就补一条边连上。
pub const BRIDGE: f64 = 6.0;
/// 墙段上限：展开后超过这么多线段就放弃（静默返回没有面），免得剖分开销失控。
pub const MAX_WALLS: usize = 600;
/// 面多边形的最小面积（pt²）：更小的当噪点（退化、来回重合的边）。
const MIN_FACE_AREA: f64 = 1.0;

/// 点在页面上的哪个封闭面里：返回包住它的最小面（逆时针点序，文档坐标）。没有封闭面返回 `None`。
pub fn find_face(page: &Page, point: Point) -> Option<Vec<Point>> {
    let walls = wall_segments(page)?;
    let graph = build_graph(walls)?;
    let mut best: Option<(f64, Vec<Point>)> = None;
    for face in graph.faces() {
        if !point_in_polygon(point, &face) {
            continue;
        }
        let area = face_area(&face);
        if best.as_ref().is_none_or(|(current, _)| area < *current) {
            best = Some((area, face));
        }
    }
    best.map(|(_, face)| face)
}

/// 面多边形 → 同形的多边形图形：外接框定位置与尺寸，点集归一化成单位框路径（`M…L…Z`），
/// 填充是给定的颜色、无描边。面退化（框太小、点不够）返回 `None`。
pub fn shape_from_face(points: &[Point], fill: &str) -> Option<ShapeElement> {
    let (bounds, outline) = polygon_outline(points)?;
    let mut shape = ShapeElement::new(
        bounds.min_x,
        bounds.min_y,
        bounds.width(),
        bounds.height(),
        ShapeKind::Rectangle,
    );
    shape.outline = Some(outline.into_boxed_str());
    shape.style.fill = Fill::solid(fill);
    shape.style.stroke.width = 0.0;
    Some(shape)
}

/// 面多边形 → 外接框与单位框路径。去掉贴得太近的相邻点、共线的中间点（曲线展平出来的密点）。
pub fn polygon_outline(points: &[Point]) -> Option<(Bounds, String)> {
    let bounds = Bounds::from_points(points.iter().copied())?;
    let width = bounds.width();
    let height = bounds.height();
    if width < 2.0 || height < 2.0 {
        return None;
    }
    let mut clean: Vec<Point> = Vec::new();
    for p in points {
        let q = Point::new((p.x - bounds.min_x) / width, (p.y - bounds.min_y) / height);
        if clean.last().is_some_and(|last| last.dist(q) < 1e-4) {
            continue;
        }
        clean.push(q);
    }
    while clean.len() > 1 && clean[0].dist(clean[clean.len() - 1]) < 1e-4 {
        clean.pop();
    }
    if clean.len() < 3 {
        return None;
    }
    let simplified = simplify_collinear(&clean);
    let ring: &[Point] = if simplified.len() >= 3 {
        &simplified
    } else {
        &clean
    };
    let mut path = String::new();
    for (index, p) in ring.iter().enumerate() {
        path.push(if index == 0 { 'M' } else { 'L' });
        path.push_str(&format!("{:.5} {:.5}", p.x, p.y));
    }
    path.push('Z');
    Some((bounds, path))
}

/// 去掉闭合环上共线的中间点（叉积接近零）；去掉太多（少于 3 个）就原样返回。
fn simplify_collinear(points: &[Point]) -> Vec<Point> {
    let n = points.len();
    let mut kept = Vec::with_capacity(n);
    for i in 0..n {
        let prev = points[(i + n - 1) % n];
        let cur = points[i];
        let next = points[(i + 1) % n];
        let cross = (cur.x - prev.x) * (next.y - cur.y) - (cur.y - prev.y) * (next.x - cur.x);
        if cross.abs() > 1e-6 {
            kept.push(cur);
        }
    }
    if kept.len() >= 3 {
        kept
    } else {
        points.to_vec()
    }
}

/// 把页面上可见的图形轮廓与连接线路线收成线段（文档坐标）。线段超过 `MAX_WALLS` 放弃。
fn wall_segments(page: &Page) -> Option<Vec<(Point, Point)>> {
    let mut segments: Vec<(Point, Point)> = Vec::new();
    let mut push = |a: Point, b: Point| -> bool {
        if a.dist(b) <= 1e-6 {
            return true;
        }
        segments.push((a, b));
        segments.len() <= MAX_WALLS
    };
    for element in &page.elements {
        if layers::is_hidden(page, element) {
            continue;
        }
        match element {
            Element::Shape(shape) => {
                let width = shape.base.width;
                let height = shape.base.height;
                let geometry = Geometry::of(shape);
                let flipped = geometry.flipped(shape.base.flip_h, shape.base.flip_v);
                for sub in shapes::outline_subpaths(geometry, width, height) {
                    if sub.points.len() < 2 {
                        continue;
                    }
                    let mapped: Vec<Point> = sub
                        .points
                        .iter()
                        .map(|p| geom::to_document(&shape.base, flipped.map(width, height, *p)))
                        .collect();
                    let first = mapped[0];
                    let last = mapped[mapped.len() - 1];
                    for pair in mapped.windows(2) {
                        if !push(pair[0], pair[1]) {
                            return None;
                        }
                    }
                    if sub.closed && first.dist(last) > 1e-6 && !push(last, first) {
                        return None;
                    }
                }
            }
            Element::Connector(connector) => {
                let route = render::route_of(page, connector);
                let points = routing::flatten(&route, 8);
                for pair in points.windows(2) {
                    if !push(pair[0], pair[1]) {
                        return None;
                    }
                }
            }
            _ => {}
        }
    }
    if segments.len() < 3 {
        return None;
    }
    Some(segments)
}

/// 平面剖分出来的图：顶点（吸合后的代表点）、无向边与按角度排好序的邻接表。
struct WallGraph {
    vertices: Vec<Point>,
    edges: Vec<(usize, usize)>,
    adjacency: Vec<Vec<usize>>,
}

impl WallGraph {
    /// 每个面的边界（有向边绕一圈的顶点序列），只留内面（有向面积为正且不为退化）。
    fn faces(&self) -> Vec<Vec<Point>> {
        let mut visited: HashSet<(usize, usize)> = HashSet::new();
        let mut faces = Vec::new();
        let cap = self.edges.len() * 2 + 4;
        for &(u, v) in &self.edges {
            for (from, to) in [(u, v), (v, u)] {
                if visited.contains(&(from, to)) {
                    continue;
                }
                let mut polygon: Vec<Point> = Vec::new();
                let mut current = (from, to);
                while visited.insert(current) {
                    polygon.push(self.vertices[current.0]);
                    let next = self.next_half_edge(current.0, current.1);
                    if next == (from, to) || polygon.len() > cap {
                        break;
                    }
                    current = next;
                }
                if polygon.len() >= 3 && face_area(&polygon) > MIN_FACE_AREA {
                    faces.push(polygon);
                }
            }
        }
        faces
    }

    /// 半边 `u → v` 的下一条：到 `v` 之后取邻接表里 `u` 的前一条（顺时针转过去最紧的那条），
    /// 这样走出来的内面是逆时针的（有向面积为正）。
    fn next_half_edge(&self, u: usize, v: usize) -> (usize, usize) {
        let list = &self.adjacency[v];
        let Some(pos) = list.iter().position(|&w| w == u) else {
            return (v, u);
        };
        let next = list[(pos + list.len() - 1) % list.len()];
        (v, next)
    }
}

/// 把原始墙段变成平面剖分图：端点吸合 → 交点 / T 形接头处拆开 → 顶点聚类、去重边 →
/// 悬空端点搭桥 → 邻接表按角度排序。没有边返回 `None`。
fn build_graph(segments: Vec<(Point, Point)>) -> Option<WallGraph> {
    // 1. 端点吸合
    let endpoints: Vec<Point> = segments.iter().flat_map(|&(a, b)| [a, b]).collect();
    let (reps, map) = cluster_points(&endpoints, SNAP);
    let mut snapped: Vec<(Point, Point)> = Vec::new();
    for pair in map.chunks(2) {
        let (a, b) = (reps[pair[0]], reps[pair[1]]);
        if a.dist(b) > 1e-6 {
            snapped.push((a, b));
        }
    }
    if snapped.is_empty() {
        return None;
    }
    // 2. 交点 / T 形接头处拆开
    let split = split_at_intersections(&snapped);
    if split.is_empty() {
        return None;
    }
    // 3. 拆出来的顶点再聚类（交点与接头点合并），去重边
    let endpoints: Vec<Point> = split.iter().flat_map(|&(a, b)| [a, b]).collect();
    let (mut vertices, map) = cluster_points(&endpoints, SNAP);
    let mut edge_set: HashSet<(usize, usize)> = HashSet::new();
    for pair in map.chunks(2) {
        let (u, v) = (pair[0], pair[1]);
        if u != v {
            edge_set.insert((u.min(v), u.max(v)));
        }
    }
    let mut edges: Vec<(usize, usize)> = edge_set.into_iter().collect();
    edges.sort_unstable();
    if edges.is_empty() {
        return None;
    }
    // 4. 悬空端点搭桥：每个悬空端点找离它 ≤ BRIDGE 的最近一条边（别的边；也包括别的悬空端点），
    //    在投影点处把那条边拆开、补一条边连上。每次搭一根，搭完重新看一眼度数（搭过的端点不再悬空）。
    bridge_gaps(&mut vertices, &mut edges);
    edges.sort_unstable();
    edges.dedup();
    // 5. 邻接表按角度排序
    let mut adjacency: Vec<Vec<usize>> = vec![Vec::new(); vertices.len()];
    for &(u, v) in &edges {
        adjacency[u].push(v);
        adjacency[v].push(u);
    }
    for (u, list) in adjacency.iter_mut().enumerate() {
        let center = vertices[u];
        list.sort_by(|&a, &b| {
            let angle = |index: usize| {
                let p = vertices[index];
                (p.y - center.y).atan2(p.x - center.x)
            };
            angle(a).partial_cmp(&angle(b)).unwrap_or(Ordering::Equal)
        });
        list.dedup();
    }
    Some(WallGraph {
        vertices,
        edges,
        adjacency,
    })
}

/// 缺口搭桥：把每个悬空端点（度数为 1）连到离它 ≤ `BRIDGE` 的最近一条边上（在投影点处拆开那条边、
/// 顶点不够近就新加一个）。最多搭 `MAX_BRIDGES` 根，防止退化输入下死循环。
fn bridge_gaps(vertices: &mut Vec<Point>, edges: &mut Vec<(usize, usize)>) {
    const MAX_BRIDGES: usize = 128;
    for _ in 0..MAX_BRIDGES {
        let mut degree = vec![0usize; vertices.len()];
        for &(u, v) in edges.iter() {
            degree[u] += 1;
            degree[v] += 1;
        }
        let mut best: Option<(f64, usize, usize, f64)> = None;
        for v in 0..vertices.len() {
            if degree[v] != 1 {
                continue;
            }
            let p = vertices[v];
            for (index, &(a, b)) in edges.iter().enumerate() {
                if a == v || b == v {
                    continue;
                }
                let q = closest_point_on_segment(p, vertices[a], vertices[b]);
                let distance = p.dist(q);
                if distance > BRIDGE || distance <= 1e-9 {
                    continue;
                }
                if best.is_none_or(|(current, ..)| distance < current) {
                    let t = segment_param(vertices[a], vertices[b], q);
                    best = Some((distance, v, index, t));
                }
            }
        }
        let Some((_, v, index, t)) = best else {
            break;
        };
        let (a, b) = edges[index];
        let q = lerp(vertices[a], vertices[b], t);
        let target = if t <= 1e-6 {
            a
        } else if t >= 1.0 - 1e-6 {
            b
        } else if let Some(existing) =
            (0..vertices.len()).find(|&i| i != v && vertices[i].dist(q) <= SNAP)
        {
            existing
        } else {
            // 新建顶点：把那条边从投影点处拆成两段
            vertices.push(q);
            let new_vertex = vertices.len() - 1;
            edges.swap_remove(index);
            edges.push((a, new_vertex));
            edges.push((new_vertex, b));
            new_vertex
        };
        if target != v
            && !edges
                .iter()
                .any(|&(x, y)| (x == v && y == target) || (x == target && y == v))
        {
            edges.push((v, target));
        }
    }
}

/// 把每一段在交点与 T 形接头处拆成小段：一条边的端点落在另一条边上（容差 `SNAP` 内）也算
/// 接头，在投影处拆开。
fn split_at_intersections(segments: &[(Point, Point)]) -> Vec<(Point, Point)> {
    let n = segments.len();
    let mut params: Vec<Vec<f64>> = vec![vec![0.0, 1.0]; n];
    for i in 0..n {
        for j in (i + 1)..n {
            let (a1, a2) = segments[i];
            let (b1, b2) = segments[j];
            if !boxes_touch(a1, a2, b1, b2, SNAP) {
                continue;
            }
            if let Some(p) = segment_intersection(a1, a2, b1, b2) {
                push_param(&mut params[i], segment_param(a1, a2, p));
                push_param(&mut params[j], segment_param(b1, b2, p));
            }
            for endpoint in [b1, b2] {
                if let Some(t) = interior_param(a1, a2, endpoint) {
                    push_param(&mut params[i], t);
                }
            }
            for endpoint in [a1, a2] {
                if let Some(t) = interior_param(b1, b2, endpoint) {
                    push_param(&mut params[j], t);
                }
            }
        }
    }
    let mut out = Vec::new();
    for (segment, ts) in segments.iter().zip(params) {
        let mut ts = ts;
        ts.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
        ts.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
        for pair in ts.windows(2) {
            if pair[1] - pair[0] < 1e-9 {
                continue;
            }
            let a = lerp(segment.0, segment.1, pair[0]);
            let b = lerp(segment.0, segment.1, pair[1]);
            if a.dist(b) > 1e-6 {
                out.push((a, b));
            }
        }
    }
    out
}

fn push_param(ts: &mut Vec<f64>, t: f64) {
    if t.is_finite() {
        ts.push(t.clamp(0.0, 1.0));
    }
}

fn lerp(a: Point, b: Point, t: f64) -> Point {
    Point::new(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)
}

fn segment_param(a: Point, b: Point, p: Point) -> f64 {
    let ab = b.sub(a);
    let len2 = ab.dot(ab);
    if len2 <= 1e-12 {
        return 0.0;
    }
    (p.sub(a).dot(ab) / len2).clamp(0.0, 1.0)
}

/// 端点落在另一条线段内部（离得 ≤ `SNAP`、又不贴着两端）：返回那一段上的参数。
fn interior_param(a: Point, b: Point, endpoint: Point) -> Option<f64> {
    if endpoint.dist(a) <= SNAP || endpoint.dist(b) <= SNAP {
        return None;
    }
    if distance_to_segment(endpoint, a, b) > SNAP {
        return None;
    }
    Some(segment_param(a, b, endpoint))
}

fn boxes_touch(a1: Point, a2: Point, b1: Point, b2: Point, slack: f64) -> bool {
    let (a_min_x, a_max_x) = (a1.x.min(a2.x), a1.x.max(a2.x));
    let (a_min_y, a_max_y) = (a1.y.min(a2.y), a1.y.max(a2.y));
    let (b_min_x, b_max_x) = (b1.x.min(b2.x), b1.x.max(b2.x));
    let (b_min_y, b_max_y) = (b1.y.min(b2.y), b1.y.max(b2.y));
    a_min_x - slack <= b_max_x
        && a_max_x + slack >= b_min_x
        && a_min_y - slack <= b_max_y
        && a_max_y + slack >= b_min_y
}

/// 把点按容差聚成簇：离已有代表点 ≤ `tolerance` 的归到那一簇（空间散列，只查附近 3×3 格）。
fn cluster_points(points: &[Point], tolerance: f64) -> (Vec<Point>, Vec<usize>) {
    let cell = tolerance.max(1e-6);
    let mut reps: Vec<Point> = Vec::new();
    let mut grid: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    let mut map = Vec::with_capacity(points.len());
    for &p in points {
        let key = ((p.x / cell).floor() as i64, (p.y / cell).floor() as i64);
        let mut found = None;
        'search: for dx in -1..=1 {
            for dy in -1..=1 {
                if let Some(bucket) = grid.get(&(key.0 + dx, key.1 + dy)) {
                    for &index in bucket {
                        if reps[index].dist(p) <= tolerance {
                            found = Some(index);
                            break 'search;
                        }
                    }
                }
            }
        }
        let index = match found {
            Some(index) => index,
            None => {
                let index = reps.len();
                reps.push(p);
                grid.entry(key).or_default().push(index);
                index
            }
        };
        map.push(index);
    }
    (reps, map)
}

/// 多边形的有向面积（鞋带公式的一半；逆时针为正）。
fn signed_area(points: &[Point]) -> f64 {
    let n = points.len();
    let mut sum = 0.0;
    for i in 0..n {
        let a = points[i];
        let b = points[(i + 1) % n];
        sum += a.x * b.y - b.x * a.y;
    }
    sum / 2.0
}

fn face_area(points: &[Point]) -> f64 {
    signed_area(points).abs()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{
        ConnectorElement, ConnectorKind, ElementBase, Endpoint, LineStyle, Page,
    };

    fn point(x: f64, y: f64) -> Point {
        Point::new(x, y)
    }

    fn rect_shape(x: f64, y: f64, w: f64, h: f64) -> ShapeElement {
        ShapeElement::new(x, y, w, h, ShapeKind::Rectangle)
    }

    fn segment(page: &mut Page, a: Point, b: Point) {
        page.elements.push(Element::Connector(ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Straight,
            start: Endpoint::Free { point: a },
            end: Endpoint::Free { point: b },
            waypoints: Vec::new(),
            style: LineStyle::default(),
            text: None,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        }));
    }

    #[test]
    fn clicking_inside_a_rectangle_shape_finds_its_interior() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        page.elements
            .push(Element::Shape(rect_shape(100.0, 80.0, 200.0, 120.0)));
        let face = find_face(&page, point(200.0, 140.0)).expect("面里的点");
        assert!(
            (face_area(&face) - 200.0 * 120.0).abs() < 1e-6,
            "{:?}",
            face_area(&face)
        );
        assert!(
            find_face(&page, point(500.0, 500.0)).is_none(),
            "外面没有面"
        );
        // 面里但点在矩形外的另一个框不关它的事
        assert!(find_face(&page, point(50.0, 50.0)).is_none());
    }

    #[test]
    fn nested_faces_pick_the_smallest_face_containing_the_point() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        page.elements
            .push(Element::Shape(rect_shape(0.0, 0.0, 400.0, 400.0)));
        page.elements
            .push(Element::Shape(rect_shape(100.0, 100.0, 100.0, 100.0)));
        // 小矩形里面 → 小矩形（面积 10000）
        let inner = find_face(&page, point(150.0, 150.0)).expect("内面");
        assert!((face_area(&inner) - 10000.0).abs() < 1e-6);
        // 两个外框之间 → 外面（面积 160000，只有它包住这个点）
        let outer = find_face(&page, point(50.0, 50.0)).expect("外面");
        assert!((face_area(&outer) - 160000.0).abs() < 1e-6);
    }

    #[test]
    fn connectors_split_a_rectangle_and_each_half_is_its_own_face() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        page.elements
            .push(Element::Shape(rect_shape(100.0, 100.0, 200.0, 100.0)));
        // 一条竖线把矩形平分成左右两半（两头各留 3pt 的缺口，靠搭桥连上）
        segment(&mut page, point(200.0, 103.0), point(200.0, 197.0));
        let left = find_face(&page, point(150.0, 150.0)).expect("左半");
        let right = find_face(&page, point(250.0, 150.0)).expect("右半");
        assert!(
            (face_area(&left) - 100.0 * 100.0).abs() < 15.0,
            "左半面积 {:?}",
            face_area(&left)
        );
        assert!(
            (face_area(&right) - 100.0 * 100.0).abs() < 15.0,
            "右半面积 {:?}",
            face_area(&right)
        );
        // 两边各有自己的面，不是同一个
        assert!(left != right);
    }

    #[test]
    fn a_gap_within_the_bridge_limit_closes_and_a_larger_gap_does_not() {
        // 四段线段围一个 120×80 的方形，右上角缺 4pt（端点相距 4√2 ≈ 5.66 ≤ 6）
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        let (x0, y0, x1, y1) = (100.0, 100.0, 220.0, 180.0);
        segment(&mut page, point(x0, y0), point(x1 - 4.0, y0));
        segment(&mut page, point(x1, y0 + 4.0), point(x1, y1));
        segment(&mut page, point(x1, y1), point(x0, y1));
        segment(&mut page, point(x0, y1), point(x0, y0));
        let face = find_face(&page, point(160.0, 140.0)).expect("4pt 的缺口搭桥合拢");
        assert!(
            face_area(&face) > 9000.0,
            "接近整个方形的面积：{:?}",
            face_area(&face)
        );

        // 缺口拉到 10pt（对角 ≈ 14 > 6）：搭不上桥，没有封闭面
        let mut open = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        segment(&mut open, point(x0, y0), point(x1 - 10.0, y0));
        segment(&mut open, point(x1, y0 + 10.0), point(x1, y1));
        segment(&mut open, point(x1, y1), point(x0, y1));
        segment(&mut open, point(x0, y1), point(x0, y0));
        assert_eq!(find_face(&open, point(160.0, 140.0)), None);
    }

    #[test]
    fn crossing_segments_are_split_at_the_intersection() {
        // 一个方形里两条交叉的对角线：点击落在一个三角形里（面积 = 方形四分之一）
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        page.elements
            .push(Element::Shape(rect_shape(0.0, 0.0, 200.0, 200.0)));
        segment(&mut page, point(0.0, 0.0), point(200.0, 200.0));
        segment(&mut page, point(200.0, 0.0), point(0.0, 200.0));
        let face = find_face(&page, point(100.0, 40.0)).expect("上面的三角形");
        assert!(
            (face_area(&face) - 10000.0).abs() < 1.0,
            "三角形面积 {:?}",
            face_area(&face)
        );
    }

    #[test]
    fn hidden_layers_are_not_walls() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        page.layers.push(crate::engine::model::Layer {
            id: "hidden".to_string(),
            name: "藏".to_string(),
            visible: false,
            locked: false,
            printable: None,
        });
        let mut shape = rect_shape(100.0, 100.0, 100.0, 100.0);
        shape.base.layer_id = Some("hidden".to_string());
        page.elements.push(Element::Shape(shape));
        assert_eq!(find_face(&page, point(150.0, 150.0)), None);
    }

    #[test]
    fn a_face_becomes_a_polygon_shape_with_the_same_outline() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        page.elements
            .push(Element::Shape(rect_shape(100.0, 80.0, 200.0, 120.0)));
        let face = find_face(&page, point(200.0, 140.0)).expect("面");
        let shape = shape_from_face(&face, "#ff8800").expect("多边形图形");
        assert_eq!(shape.style.fill.color.as_deref(), Some("#ff8800"));
        assert_eq!(shape.style.fill.kind, crate::engine::model::FillKind::Solid);
        assert_eq!(shape.style.stroke.width, 0.0, "无描边");
        let outline = shape.outline.as_deref().expect("带点集轮廓");
        assert!(
            outline.starts_with('M') && outline.ends_with('Z'),
            "{outline}"
        );
        assert_eq!(
            (
                shape.base.x,
                shape.base.y,
                shape.base.width,
                shape.base.height
            ),
            (100.0, 80.0, 200.0, 120.0)
        );
        // 多边形图形走 `Geometry::Path`：展开后的轮廓回得到同一个框
        let geometry = Geometry::of(&shape);
        assert!(matches!(geometry, Geometry::Path(_)));
        let subpaths = shapes::outline_subpaths(geometry, shape.base.width, shape.base.height);
        assert_eq!(subpaths.len(), 1);
        let bounds = Bounds::from_points(subpaths[0].points.iter().copied()).expect("轮廓的框");
        assert!((bounds.width() - 200.0).abs() < 0.1, "{:?}", bounds);
        assert!((bounds.height() - 120.0).abs() < 0.1);
        let area = face_area(&subpaths[0].points);
        assert!((area - 200.0 * 120.0).abs() < 1.0, "轮廓面积 {:?}", area);
    }

    #[test]
    fn an_ellipse_wall_yields_a_many_point_polygon_face() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        page.elements.push(Element::Shape(ShapeElement::new(
            100.0,
            100.0,
            160.0,
            100.0,
            ShapeKind::Ellipse,
        )));
        let face = find_face(&page, point(180.0, 150.0)).expect("椭圆里的面");
        let expected = std::f64::consts::PI * 80.0 * 50.0;
        // 展平出来的多边形面积略小于椭圆面积
        assert!(
            (face_area(&face) - expected).abs() / expected < 0.02,
            "面积 {:?} vs {expected}",
            face_area(&face)
        );
        let shape = shape_from_face(&face, "#ffffff").expect("多边形");
        // 单位框路径要被自带的路径解析器读得动
        let parsed = crate::engine::shapes::path::parse(shape.outline.as_deref().unwrap());
        assert!(!parsed.is_empty(), "路径可解析");
    }
}
