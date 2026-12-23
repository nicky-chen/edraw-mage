//! 流程图的自动端口。只改变连接点，不重建边，箭头、标注、关系仍属于原线。
//! 预览只返回路线，落位时写入文档，渲染、命中、导出和撤销都读取同一对端口。
use super::{
    geom::{hit, Point},
    layers,
    model::{ConnectorElement, ConnectorKind, Document, Element, Endpoint, Page, PortRef},
    ops::ChangeSet,
    ports::{self, PortTable},
    render::{indexed_route, RouteIndex},
    routing::{parallel, Route},
    shape_numbers::ShapeNumbers,
    templates,
};
use std::collections::{HashMap, HashSet};

fn eligible(page: &Page, e: &Element) -> bool {
    matches!(e, Element::Connector(c)
        if c.connector == ConnectorKind::Orthogonal && c.avoid && c.waypoints.is_empty() && c.parallel.is_none()
        && c.base.protection.is_empty() && !layers::is_locked(page, e) && !layers::is_hidden(page, e))
}

fn geometry(e: &Element) -> (f64, f64, f64, f64, f64, bool, bool) {
    let b = e.base();
    (b.x, b.y, b.width, b.height, b.rotation, b.flip_h, b.flip_v)
}

fn endpoint_changed(a: &Element, b: &Element) -> bool {
    geometry(a) != geometry(b)
        || matches!((a,b),(Element::Shape(x),Element::Shape(y))
        if x.ports != y.ports || x.shape != y.shape || x.stencil != y.stencil || x.outline != y.outline)
}

// 旧模板用固定端口表示默认走向。仅认原编号、原起终点、原端口完全相符的线。
// 不依赖文字、当前层序或坐标，用户新拉的线和重接的端点不参与转换。
pub(crate) fn initialize(doc: &mut Document) -> bool {
    let mut migrated = false;
    let Some(id) = doc.template.as_deref() else {
        return false;
    };
    if !templates::workspace(id).is_some_and(|w| w.category == "flowchart") {
        return false;
    }
    let Some(mut original) = templates::document_of(id) else {
        return false;
    };
    ShapeNumbers::default().update(&mut original);
    let source = &original.pages[0];
    let baseline: HashMap<_, _> = source
        .elements
        .iter()
        .map(|e| (e.base().shape_number, e))
        .collect();
    let signature = |page: &Page, c: &ConnectorElement| {
        let endpoint = |end: &Endpoint| {
            let Endpoint::Port {
                element_id,
                port: PortRef::Index { index },
            } = end
            else {
                return None;
            };
            let e = page.elements.iter().find(|e| e.base().id == *element_id)?;
            Some((e.base().shape_number?, *index))
        };
        Some([endpoint(&c.start)?, endpoint(&c.end)?])
    };
    for page in &mut doc.pages {
        let mut converted = Vec::new();
        let mut moved = false;
        for (i, e) in page.elements.iter().enumerate() {
            let Some(&original) = baseline.get(&e.base().shape_number) else {
                continue;
            };
            if matches!(e, Element::Shape(_)) {
                moved |= geometry(e) != geometry(original);
            }
            let (Element::Connector(c), Element::Connector(old)) = (e, original) else {
                continue;
            };
            if c.added.is_none()
                && eligible(page, e)
                && signature(source, old).is_some_and(|pair| Some(pair) == signature(page, c))
            {
                converted.push(i);
            }
        }
        if converted.is_empty() {
            continue;
        }
        migrated = true;
        for i in converted {
            let Element::Connector(c) = &mut page.elements[i] else {
                continue;
            };
            for end in [&mut c.start, &mut c.end] {
                if let Endpoint::Port { port, .. } = end {
                    if let PortRef::Index { index } = *port {
                        *port = PortRef::Flow {
                            index,
                            preferred: index,
                            lane: None,
                        };
                    }
                }
            }
        }
        if moved {
            reroute(page, None);
        }
    }
    migrated
}

pub(super) fn automatic(e: &Element) -> bool {
    matches!(e, Element::Connector(c) if [&c.start,&c.end].iter().all(|end| matches!(end, Endpoint::Port {port:PortRef::Flow{..},..})))
}

const LOCAL_THRESHOLD: usize = 200;

fn touches(c: &ConnectorElement, ids: &HashSet<&str>) -> bool {
    [&c.start, &c.end].into_iter().any(
        |end| matches!(end, Endpoint::Port{element_id,..} if ids.contains(element_id.as_str())),
    )
}

// 把相邻步骤的进出线一起考虑，才有机会把被占的出口让给更合适的分支。
// 限制的是额外扩展，直接关联的线始终参与。不按层序截取部分分支。
const NEIGHBOR_LIMIT: usize = 12;

#[derive(Debug)]
struct ScopedEdge {
    slot: usize,
    optimize: bool,
}

fn scope(page: &Page, local: Option<&HashSet<&str>>) -> Vec<ScopedEdge> {
    let lines = page.elements.iter().enumerate().filter_map(|(slot, e)| {
        let Element::Connector(c) = e else {
            return None;
        };
        (c.connector == ConnectorKind::Orthogonal && !layers::is_hidden(page, e))
            .then_some((slot, c))
    });
    let can_change = |i: usize| automatic(&page.elements[i]) && eligible(page, &page.elements[i]);
    let Some(local) = local else {
        if !lines.clone().any(|(i, _)| can_change(i)) {
            return Vec::new();
        }
        return lines
            .map(|(slot, _)| ScopedEdge {
                slot,
                optimize: can_change(slot),
            })
            .collect();
    };
    let endpoints = |slots: &HashSet<usize>| {
        let mut ids = HashSet::new();
        for &slot in slots {
            let Element::Connector(c) = &page.elements[slot] else {
                continue;
            };
            for end in [&c.start, &c.end] {
                if let Endpoint::Port { element_id, .. } = end {
                    ids.insert(element_id.as_str());
                }
            }
        }
        ids
    };
    let mut active: HashSet<_> = lines
        .clone()
        .filter_map(|(i, c)| (can_change(i) && touches(c, local)).then_some(i))
        .collect();
    if active.is_empty() {
        return Vec::new();
    }
    let mut neighbors = endpoints(&active);
    if active.len() < NEIGHBOR_LIMIT {
        let expanded: HashSet<_> = lines
            .clone()
            .filter_map(|(i, c)| (can_change(i) && touches(c, &neighbors)).then_some(i))
            .take(NEIGHBOR_LIMIT + 1)
            .collect();
        if expanded.len() <= NEIGHBOR_LIMIT && expanded.len() > active.len() {
            active = expanded;
            neighbors = endpoints(&active);
        }
    }
    // 按页面原序求解，非候选线只保留所占通道，不变更用户端口。
    lines
        .filter_map(|(slot, c)| {
            touches(c, &neighbors).then_some(ScopedEdge {
                slot,
                optimize: active.contains(&slot),
            })
        })
        .collect()
}

#[derive(Debug)]
pub(super) struct Preview {
    nodes: Vec<usize>,
    edges: Vec<ScopedEdge>,
    parallel: parallel::Plan,
}

impl Preview {
    pub(super) fn new(page: &Page, moving: &HashSet<&str>) -> Option<Self> {
        if moving.is_empty() {
            return None;
        }
        let nodes: Vec<_> = page
            .elements
            .iter()
            .enumerate()
            .filter_map(|(slot, e)| {
                (!matches!(e, Element::Connector(_)) && moving.contains(e.base().id.as_str()))
                    .then_some(slot)
            })
            .collect();
        if nodes.is_empty() {
            return None;
        }
        let parallel = parallel::Plan::new(page, moving);
        let local = (page.elements.len() >= LOCAL_THRESHOLD).then_some(moving);
        let edges = if nodes
            .iter()
            .any(|&i| matches!(page.elements[i], Element::Shape(_)))
        {
            scope(page, local)
        } else {
            Vec::new()
        };
        (!edges.is_empty() || !parallel.is_empty()).then_some(Self {
            nodes,
            edges,
            parallel,
        })
    }

    pub(super) fn affected(&self) -> impl Iterator<Item = usize> + '_ {
        self.edges
            .iter()
            .filter(|edge| edge.optimize)
            .map(|edge| edge.slot)
    }

    // 多选中有的节点受保护或拖回原点。这一帧只按真正变化的几何选边。
    pub(super) fn routes(
        &self,
        page: &Page,
        before: &[Element],
        index: Option<&RouteIndex>,
    ) -> HashMap<usize, Route> {
        if before.len() != page.elements.len() {
            return HashMap::new();
        }
        let moved: HashSet<_> = self
            .nodes
            .iter()
            .filter_map(|&slot| {
                let (a, b) = (&before[slot], &page.elements[slot]);
                (a.base().id == b.base().id && endpoint_changed(a, b))
                    .then_some(b.base().id.as_str())
            })
            .collect();
        if moved.is_empty() {
            return HashMap::new();
        }
        let obstacles = self
            .nodes
            .iter()
            .copied()
            .filter(|&i| moved.contains(page.elements[i].base().id.as_str()))
            .flat_map(|i| [&before[i], &page.elements[i]]);
        let mut preview: HashMap<_, _> = self
            .parallel
            .updates(page, &moved, obstacles)
            .into_iter()
            .map(|(i, c)| (i, indexed_route(page, &c, index)))
            .collect();
        if self.edges.is_empty() {
            return preview;
        }
        let local = (page.elements.len() >= LOCAL_THRESHOLD).then_some(&moved);
        let subset;
        let slots = if local.is_some() && moved.len() != self.nodes.len() {
            // 实际变动子集可能重新满足扩展上限，不能只过滤原集合。
            subset = scope(page, local);
            &subset
        } else {
            &self.edges
        };
        preview.extend(
            solve(page, slots, index)
                .into_iter()
                .map(|(i, c)| (i, Route::Polyline(c.points))),
        );
        preview
    }
}

pub(crate) fn settle(page: &mut Page, change: &ChangeSet) -> bool {
    let mut shape_moved = false;
    let mut moved = HashSet::new();
    for entry in &change.elements {
        if let (Some(a), Some(b)) = (&entry.before, &entry.after) {
            if !matches!(b, Element::Connector(_)) && endpoint_changed(a, b) {
                shape_moved |= matches!(b, Element::Shape(_));
                moved.insert(entry.id.as_str());
            }
        }
    }
    let ports_changed = shape_moved && reroute(page, Some(change));
    parallel::settle(page, change, &moved) || ports_changed
}

#[derive(Clone, Copy, PartialEq)]
struct Pair {
    indices: [u32; 2],
    lanes: [Option<i8>; 2],
}
struct Choice {
    ports: Pair,
    points: Vec<Point>,
    cost: f64,
}

fn set_ports(c: &mut ConnectorElement, ports: Pair) -> bool {
    let mut changed = false;
    for (k, end) in [&mut c.start, &mut c.end].into_iter().enumerate() {
        if let Endpoint::Port {
            port: PortRef::Flow { index, lane, .. },
            ..
        } = end
        {
            changed |= *index != ports.indices[k] || *lane != ports.lanes[k];
            *index = ports.indices[k];
            *lane = ports.lanes[k];
        }
    }
    changed
}

fn candidates(
    page: &Page,
    c: &ConnectorElement,
    index: Option<&RouteIndex>,
) -> Option<Vec<Choice>> {
    let ports_of = |end: &Endpoint| {
        let Endpoint::Port {
            element_id,
            port: PortRef::Flow { preferred, .. },
        } = end
        else {
            return None;
        };
        let e = match index {
            Some(idx) => idx.targets(page, end).first()?,
            None => page.elements.iter().find(|e| e.base().id == *element_id)?,
        };
        let Element::Shape(s) = e else { return None };
        if s.stencil.is_some()
            || !s.ports.is_empty()
            || !s.base.protection.is_empty()
            || layers::is_hidden(page, e)
            || layers::is_locked(page, e)
        {
            return None;
        }
        let points = ports::glue_points(&s.base, PortTable::of(s));
        points.get(*preferred as usize)?;
        Some((*preferred, points))
    };
    if matches!((&c.start,&c.end),(Endpoint::Port{element_id:a,..},Endpoint::Port{element_id:b,..}) if a==b)
    {
        return None;
    }
    let (a, starts) = ports_of(&c.start)?;
    let (b, ends) = ports_of(&c.end)?;
    let mut trial = c.clone();

    let mut consider = |indices: [u32; 2]| {
        let ports = Pair {
            indices,
            lanes: [None; 2],
        };
        set_ports(&mut trial, ports);
        let Route::Polyline(points) = indexed_route(page, &trial, index) else {
            return None;
        };
        let changes = u32::from(indices[0] != a) + u32::from(indices[1] != b);
        // 少一个弯值得多走两段短引线。端口偏好用来稳定小幅移动。
        let cost = path_cost(&points) + 18. * f64::from(changes);
        Some(Choice {
            ports,
            points,
            cost,
        })
    };
    let mut choices = vec![consider([a, b])?];
    // 直达的默认边先保留，避免为一次小幅移动重算无关线路。
    if choices.first()?.points.len() == 2 {
        return Some(choices);
    }
    for (i, start) in starts.iter().enumerate() {
        for (j, end) in ends.iter().enumerate() {
            let pair = [i as u32, j as u32];
            if pair == [a, b] {
                continue;
            }
            if start.dist(*end) < 1e-6 {
                continue;
            }
            choices.extend(consider(pair));
        }
    }
    choices.sort_by(|a, b| a.cost.total_cmp(&b.cost));
    Some(choices)
}

const CROSSING: f64 = 160.;

// 重叠会让两条线看上去像一条。优先避免共用一段，其次减少交叉。
fn conflict(a: &[Point], b: &[Point]) -> f64 {
    let mut cost = 0.;
    for x in a.windows(2) {
        for y in b.windows(2) {
            let dir = x[1].sub(x[0]);
            let length = dir.length();
            if length < 1e-6 {
                continue;
            }
            let axis = dir.scale(1. / length);
            let u = y[0].sub(x[0]);
            let v = y[1].sub(x[0]);
            let gap = axis.cross(u).abs();
            if gap < 18. && axis.cross(u.sub(v)).abs() < 1e-6 {
                let (p, q) = (axis.dot(u), axis.dot(v));
                let overlap = p.max(q).min(length) - p.min(q).max(0.);
                if overlap > 1e-6 {
                    cost += if gap < 4. {
                        450. + overlap
                    } else {
                        overlap.min(48.)
                    };
                }
            } else if hit::segment_intersection(x[0], x[1], y[0], y[1]).is_some() {
                cost += CROSSING;
            }
        }
    }
    cost
}

fn reroute(page: &mut Page, change: Option<&ChangeSet>) -> bool {
    // 模板迁移保留全局选边。大页上的交互和编辑只处理局部区域。
    let local = change
        .filter(|_| page.elements.len() >= LOCAL_THRESHOLD)
        .map(|c| {
            c.elements
                .iter()
                .map(|e| e.id.as_str())
                .collect::<HashSet<_>>()
        });
    let slots = scope(page, local.as_ref());
    if slots.is_empty() {
        return false;
    }
    let index = RouteIndex::build(page);
    let mut changed = false;
    for (i, choice) in solve(page, &slots, index.as_ref()) {
        if let Element::Connector(c) = &mut page.elements[i] {
            changed |= set_ports(c, choice.ports);
        }
    }
    changed
}

fn solve(page: &Page, slots: &[ScopedEdge], index: Option<&RouteIndex>) -> Vec<(usize, Choice)> {
    let mut direct = Vec::new();

    let mut edges = Vec::new();
    let mut reserved = Vec::new();
    for &ScopedEdge { slot: i, optimize } in slots {
        let e = &page.elements[i];
        let Element::Connector(c) = e else { continue };
        if optimize {
            if let Some(choices) = candidates(page, c, index) {
                if choices.len() == 1 {
                    let direct_line = choices.into_iter().next().unwrap();
                    reserved.push(direct_line.points.clone());
                    direct.push((i, direct_line));
                } else {
                    edges.push((i, choices));
                }
                continue;
            }
        }
        if let Route::Polyline(points) = indexed_route(page, c, index) {
            reserved.push(points)
        }
    }
    // 对同一分支，先选短线可能会把唯一可用的出口占掉。顺逆各排一次，
    // 取整组代价更低的排法，避免穷举所有连线的端口组合。
    edges.sort_by(|(_, a), (_, b)| a[0].cost.total_cmp(&b[0].cost));
    let mut best = assign(edges.iter(), &reserved);
    if best.0 > 0. {
        let reverse = assign(edges.iter().rev(), &reserved);
        if reverse.0 < best.0 {
            best = reverse;
        }
    }
    if best.0 >= CROSSING {
        separate(page, index, &mut best.1, &reserved);
    }
    direct.extend(best.1.into_iter().map(|s| {
        (
            s.slot,
            Choice {
                ports: s.ports,
                points: s.points.into_owned(),
                cost: s.cost,
            },
        )
    }));
    direct
}

struct Selected<'a> {
    slot: usize,
    choices: &'a [Choice],
    ports: Pair,
    points: std::borrow::Cow<'a, [Point]>,
    cost: f64,
}

// 常规路线仍然冲突时，仅对已有线占用的端口试两侧分流。
// 取整组代价确实降低的结果，避免普通拖动生成额外的轮廓点。
fn separate(
    page: &Page,
    index: Option<&RouteIndex>,
    selected: &mut [Selected],
    fixed: &[Vec<Point>],
) {
    for slot in 0..selected.len() {
        let edge = &selected[slot];
        let neighbors = || {
            fixed.iter().map(Vec::as_slice).chain(
                selected
                    .iter()
                    .enumerate()
                    .filter(|(k, _)| *k != slot)
                    .map(|(_, v)| v.points.as_ref()),
            )
        };
        let conflicts =
            |path: &[Point]| neighbors().map(|other| conflict(path, other)).sum::<f64>();
        let penalty = conflicts(&edge.points);
        if penalty < CROSSING {
            continue;
        }
        let Element::Connector(c) = &page.elements[edge.slot] else {
            continue;
        };
        let mut trial = c.clone();
        let mut score = edge.cost + penalty;
        let mut replacement = None;
        for choice in edge.choices.iter().take(4) {
            let points = &choice.points;
            for (k, end) in [points.first(), points.last()].into_iter().enumerate() {
                let Some(p) = end else { continue };
                if !neighbors().any(|other| {
                    [other.first(), other.last()]
                        .into_iter()
                        .flatten()
                        .any(|q| p.dist(*q) < 1e-6)
                }) {
                    continue;
                }
                for side in [-1, 1] {
                    let mut split = choice.ports;
                    split.lanes[k] = Some(side);
                    set_ports(&mut trial, split);
                    let Route::Polyline(path) = indexed_route(page, &trial, index) else {
                        continue;
                    };
                    let Some(new) = (if k == 0 { path.first() } else { path.last() }) else {
                        continue;
                    };
                    if new.dist(*p) < 12. {
                        continue;
                    }
                    let cost = choice.cost - path_cost(points) + path_cost(&path) + 64.;
                    let total = cost + conflicts(&path);
                    if total < score {
                        score = total;
                        replacement = Some((split, path));
                    }
                }
            }
        }
        if let Some((split, path)) = replacement {
            selected[slot].ports = split;
            selected[slot].points = path.into();
        }
    }
}

fn path_cost(points: &[Point]) -> f64 {
    points.windows(2).map(|s| s[0].dist(s[1])).sum::<f64>()
        + 32. * points.len().saturating_sub(2) as f64
}

fn assign<'a>(
    edges: impl Iterator<Item = &'a (usize, Vec<Choice>)>,
    fixed: &'a [Vec<Point>],
) -> (f64, Vec<Selected<'a>>) {
    let mut reserved: Vec<_> = fixed.iter().map(Vec::as_slice).collect();
    let mut chosen = Vec::new();
    let mut penalty = 0.;
    for (i, choices) in edges {
        let mut best = &choices[0];
        let mut score = f64::INFINITY;
        for choice in choices {
            if choice.cost >= score {
                break;
            }
            let cost = choice.cost
                + reserved
                    .iter()
                    .map(|other| conflict(&choice.points, other))
                    .sum::<f64>();
            if cost < score {
                score = cost;
                best = choice;
            }
        }
        penalty += score - choices[0].cost;
        chosen.push(Selected {
            slot: *i,
            choices,
            ports: best.ports,
            points: best.points.as_slice().into(),
            cost: best.cost,
        });
        reserved.push(&best.points);
    }
    (penalty, chosen)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::protection::base_mut;

    fn order() -> Document {
        let mut doc = templates::document_of("order").unwrap();
        ShapeNumbers::default().update(&mut doc);
        doc
    }
    fn swapped(page: &mut Page) {
        for (i, x, y) in [(2, 104.3, 449.), (3, 90.3, 314.6), (12, 350.7, 314.6)] {
            let node = base_mut(&mut page.elements[i]);
            node.x = x;
            node.y = y;
        }
    }

    fn line(page: &Page, slot: usize) -> &ConnectorElement {
        let Element::Connector(c) = &page.elements[slot] else {
            panic!("expected connector")
        };
        c
    }
    fn route(page: &Page, slot: usize) -> Vec<Point> {
        let Route::Polyline(points) = indexed_route(page, line(page, slot), None) else {
            panic!("expected polyline")
        };
        points
    }
    fn ends(c: &ConnectorElement) -> [&str; 2] {
        [&c.start, &c.end].map(|e| match e {
            Endpoint::Port { element_id, .. } => element_id.as_str(),
            _ => panic!("missing endpoint"),
        })
    }
    #[test]
    fn old_order_reopens_with_facing_ports_and_same_arrows() {
        let mut doc = order();
        swapped(&mut doc.pages[0]);
        let old = doc.pages[0].clone();
        assert!(initialize(&mut doc));
        let page = &doc.pages[0];
        let mut bends = 0;
        let mut paths = Vec::new();
        for i in [6, 7, 8, 9, 10, 13, 14, 15] {
            assert_eq!(ends(line(&old, i)), ends(line(page, i)));
            assert_eq!(line(&old, i).style, line(page, i).style);
            assert_eq!(line(&old, i).text, line(page, i).text);
            let points = route(page, i);
            bends += points.len() - 2;
            for s in points.windows(2) {
                let extent = super::super::geom::Bounds::from_points(s.iter().copied()).unwrap();
                for e in &page.elements {
                    if matches!(e, Element::Shape(_)) {
                        assert!(
                            !extent.intersects(
                                super::super::geom::element_bounds(e.base()).expand(-0.01)
                            ),
                            "segment {s:?} through {}",
                            e.base().id
                        );
                    }
                }
            }
            assert!(paths
                .iter()
                .all(|other: &Vec<Point>| conflict(&points, other) < CROSSING));
            paths.push(points);
        }
        assert!(bends <= 6, "{bends}");
        let out = route(page, 9);
        let incoming = route(page, 15);
        assert!((out[0].x - incoming[1].x).abs() < 1e-6);
        assert!(out[0].y - incoming[1].y >= 12.);
        assert!(!reroute(&mut doc.pages[0].clone(), None));
        let up = route(page, 8);
        assert_eq!(up.len(), 4);
        assert!((up[0].y - 449.).abs() < 1e-5);
        assert!((up[3].y - 398.6).abs() < 1e-5);
        assert!((up[1].y - (up[0].y + up[3].y) * 0.5).abs() < 1e-5);
        let back = route(page, 15);
        assert_eq!(back.len(), 2);
        assert!(back[0].x > back[1].x);
        assert!(!initialize(&mut doc));
    }

    #[test]
    fn preview_matches_release_without_changing_ports_or_history() {
        let mut doc = order();
        initialize(&mut doc);
        let mut page = doc.pages.remove(0);
        for count in [
            16,
            LOCAL_THRESHOLD - 1,
            LOCAL_THRESHOLD,
            LOCAL_THRESHOLD + 1,
        ] {
            while page.elements.len() < count {
                let mut node = page.elements[0].clone();
                let base = base_mut(&mut node);
                base.id = super::super::model::new_id();
                base.x = 3000. + 200. * page.elements.len() as f64;
                page.elements.push(node);
            }
            let original = page.clone();
            let moving = [2, 3, 12, 0]
                .map(|i| original.elements[i].base().id.as_str())
                .into_iter()
                .collect();
            let plan = Preview::new(&page, &moving).unwrap();
            assert!(plan.routes(&page, &original.elements, None).is_empty());
            swapped(&mut page);
            let moved = page.clone();
            let index = RouteIndex::build(&page);
            let routes = plan.routes(&page, &original.elements, index.as_ref());
            assert_eq!(page, moved);
            let change =
                crate::engine::ops::diff_elements(&page.id, &original.elements, &page.elements);
            assert!(settle(&mut page, &change));
            assert!(!routes.is_empty());
            for (i, e) in page
                .elements
                .iter()
                .enumerate()
                .filter(|(_, e)| automatic(e))
            {
                let shown = routes
                    .get(&i)
                    .cloned()
                    .unwrap_or_else(|| indexed_route(&moved, line(&moved, i), None));
                assert_eq!(
                    shown,
                    indexed_route(&page, line(&page, i), None),
                    "count={count} slot={i}"
                );
                if !routes.contains_key(&i) {
                    assert_eq!(*e, moved.elements[i]);
                }
            }
            page = original;
        }
    }

    #[test]
    fn gesture_and_ports_share_history_and_restore_the_original_direction() {
        let mut doc = order();
        initialize(&mut doc);
        let original = doc.pages[0].clone();
        let mut history = super::super::history::History::new();
        history.begin_gesture(&original);
        swapped(&mut doc.pages[0]);
        assert!(history.end_gesture(&mut doc.pages[0], 0));
        let after = doc.pages[0].clone();
        assert_eq!(history.summary().undo[0].count, 3);
        assert_eq!(route(&after, 15).len(), 2);
        history.undo(&mut doc).unwrap();
        assert_eq!(doc.pages[0], original);
        history.redo(&mut doc).unwrap();
        assert_eq!(doc.pages[0], after);
        history.begin_gesture(&after);
        for i in [2, 3, 12] {
            doc.pages[0].elements[i] = original.elements[i].clone();
        }
        assert!(history.end_gesture(&mut doc.pages[0], 0));
        assert_eq!(doc.pages[0], original);
    }

    #[test]
    fn split_exit_tracks_rotation_mirroring_and_old_midpoints() {
        let mut doc = order();
        let node = &mut doc.pages[0].elements[3];
        let b = base_mut(node);
        b.flip_h = true;
        b.rotation = 90.;
        let center = super::super::geom::element_center(b);
        let (w, h) = (b.width, b.height);
        let endpoint = |port| Endpoint::Port {
            element_id: node.base().id.clone(),
            port,
        };
        let resolve = |port| {
            ports::resolve_endpoint(std::slice::from_ref(node), &endpoint(port), Point::ZERO)
                .unwrap()
        };
        let old: PortRef =
            serde_json::from_str(r#"{"kind":"flow","index":1,"preferred":2}"#).unwrap();
        assert!(resolve(old).dist(center.add(Point::new(0., -w / 2.))) < 1e-6);
        let side = PortRef::Flow {
            index: 1,
            preferred: 2,
            lane: Some(1),
        };
        assert!(resolve(side).dist(center.add(Point::new(-h / 4., -w / 2.))) < 1e-6);
    }

    #[test]
    fn adjacent_branches_share_exit_choices_but_hubs_keep_all_direct_edges() {
        let mut doc = order();
        initialize(&mut doc);
        let page = &mut doc.pages[0];
        let pay = page.elements[2].base().id.clone();
        let pick = page.elements[3].base().id.clone();
        let selected = |page: &Page, id: &str| {
            scope(page, Some(&HashSet::from([id])))
                .into_iter()
                .filter(|edge| edge.optimize)
                .map(|edge| edge.slot)
                .collect::<Vec<_>>()
        };
        // 拣货的出线和通知分支也要一起参与，不能沿用上一次占据的入口。
        assert_eq!(selected(page, &pay), [6, 7, 8, 9, 13, 15]);
        base_mut(&mut page.elements[9]).locked = true;
        assert_eq!(selected(page, &pay), [6, 7, 8, 13, 15]);
        assert!(scope(page, Some(&HashSet::from([pay.as_str()])))
            .iter()
            .any(|e| e.slot == 9 && !e.optimize));
        base_mut(&mut page.elements[9]).locked = false;
        for n in 1..=NEIGHBOR_LIMIT {
            let mut branch = page.elements[9].clone();
            base_mut(&mut branch).id = super::super::model::new_id();
            page.elements.push(branch);
            if n + 6 <= NEIGHBOR_LIMIT {
                assert_eq!(selected(page, &pay).len(), 6 + n);
            } else {
                assert_eq!(selected(page, &pay), [7, 8]);
            }
        }
        assert_eq!(selected(page, &pick).len(), NEIGHBOR_LIMIT + 3);
    }

    #[test]
    fn manual_and_protected_routes_do_not_change() {
        for case in 0..8 {
            let mut doc = order();
            if case >= 4 {
                initialize(&mut doc);
            }
            let page = &mut doc.pages[0];
            let Element::Connector(c) = &mut page.elements[8] else {
                unreachable!()
            };
            match case {
                0 => c.added = Some(1),
                1 | 4 => {
                    if let Endpoint::Port { port, .. } = &mut c.start {
                        *port = PortRef::Index { index: 1 }
                    }
                }
                2 => c.avoid = false,
                3 => c.base.locked = true,
                5 => c.waypoints.push(Point::new(40., 300.)),
                6 => c.base.protection.delete = true,
                _ => {
                    if let Element::Shape(s) = &mut page.elements[2] {
                        s.ports.push(super::super::model::CustomPort {
                            x: 0.,
                            y: 0.2,
                            name: None,
                        })
                    }
                }
            }
            let before = line(page, 8).clone();
            swapped(page);
            if case < 4 {
                initialize(&mut doc);
            } else {
                reroute(page, None);
            }
            assert_eq!(&before, line(&doc.pages[0], 8), "case {case}");
        }
    }
}
