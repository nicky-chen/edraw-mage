//! 对选中主题的可见子树换结构。快照只保存布局；重置不会覆盖后续编辑的内容与配色。
use super::*;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/BranchPattern.ts")]
pub enum BranchPattern {
    Down,
    Right,
    Brace,
    Fishbone,
    Timeline,
    Matrix,
    TreeTable,
    Reset,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/BranchRoute.ts")]
pub struct BranchRoute {
    id: String,
    start: Endpoint,
    end: Endpoint,
    kind: ConnectorKind,
    bends: Vec<Point>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/BranchRestore.ts")]
pub struct BranchRestore {
    pub pattern: BranchPattern,
    anchor: Point,
    positions: Vec<(String, Point)>,
    routes: Vec<BranchRoute>,
}

impl BranchRestore {
    // 复制完整子树时同步引用，局部复制绝不能重置到源文档的成员。
    pub(crate) fn remap(&mut self, ids: &HashMap<&str, String>) -> Option<()> {
        for (id, _) in &mut self.positions {
            *id = ids.get(id.as_str())?.clone();
        }
        for r in &mut self.routes {
            r.id = ids.get(r.id.as_str())?.clone();
            for end in [&mut r.start, &mut r.end] {
                let Endpoint::Port { element_id, .. } = end else {
                    return None;
                };
                *element_id = ids.get(element_id.as_str())?.clone();
            }
        }
        Some(())
    }
}

fn point(e: &Element) -> Point {
    Point::new(e.base().x, e.base().y)
}

pub(super) fn plan(
    page: &Page,
    root: &ShapeElement,
    pattern: BranchPattern,
) -> Option<ops::ChangeSet> {
    let id = root.base.id.as_str();
    let tree = Tree::of(page, false);
    let members = tree.related(id, TreeScope::Branch);
    if !(2..=512).contains(&members.len()) {
        return None;
    }
    let nodes: HashMap<_, _> = page
        .elements
        .iter()
        .filter(|e| members.contains(e.base().id.as_str()))
        .map(|e| (e.base().id.as_str(), e))
        .collect();
    let safe = |e: &Element| {
        editable(page, e)
            && e.base().group_id.is_none()
            && !e.base().fold.is_some_and(|f| f.downstream || f.upstream)
    };
    if nodes.values().any(|e| !safe(e)) {
        return None;
    }
    let mut lines = Vec::new();
    let mut children = HashSet::new();
    for e in &page.elements {
        let Element::Connector(c) = e else { continue };
        if c.topic_relation == Some(true) {
            continue;
        }
        let Some((start, end)) = ends(c) else {
            continue;
        };
        if !members.contains(end) || (end == id && !members.contains(start)) {
            continue;
        }
        if end == id
            || !members.contains(start)
            || !children.insert(end)
            || !safe(e)
            || c.connector == ConnectorKind::Freehand
        {
            return None;
        }
        lines.push(c);
    }
    if lines.len() + 1 != nodes.len() {
        return None;
    }
    let anchor = Point::new(root.base.x, root.base.y);
    // 拓扑改动后，旧快照不再匹配；不能用它覆盖新父子关系。
    let previous = root.branch_restore.as_deref().filter(|backup| {
        backup.positions.len() == nodes.len()
            && backup
                .positions
                .iter()
                .all(|(key, _)| nodes.contains_key(key.as_str()))
            && backup.routes.len() == lines.len()
            && backup.routes.iter().all(|old| {
                let (
                    Endpoint::Port {
                        element_id: start, ..
                    },
                    Endpoint::Port {
                        element_id: end, ..
                    },
                ) = (&old.start, &old.end)
                else {
                    return false;
                };
                lines
                    .iter()
                    .any(|c| c.base.id == old.id && ends(c) == Some((start.as_str(), end.as_str())))
            })
    });
    let mut updates = Vec::new();
    if pattern == BranchPattern::Reset {
        let saved = previous?;
        let delta = anchor.sub(saved.anchor);
        for (key, at) in &saved.positions {
            let mut n = nodes[key.as_str()].clone();
            let b = base_mut(&mut n);
            b.x = at.x + delta.x;
            b.y = at.y + delta.y;
            if let Element::Shape(s) = &mut n {
                if key == id {
                    s.branch_restore = None;
                }
            }
            updates.push(n);
        }
        for old in &saved.routes {
            let mut link = (*lines.iter().find(|c| c.base.id == old.id)?).clone();
            link.start = old.start.clone();
            link.end = old.end.clone();
            link.connector = old.kind;
            link.waypoints = old.bends.iter().map(|p| p.add(delta)).collect();
            updates.push(Element::Connector(link));
        }
        return ops::update_elements(page, &updates).ok();
    }
    let mut saved = previous.cloned().unwrap_or_else(|| BranchRestore {
        pattern,
        anchor,
        positions: page
            .elements
            .iter()
            .filter(|e| members.contains(e.base().id.as_str()))
            .map(|e| (e.base().id.clone(), point(e)))
            .collect(),
        routes: lines
            .iter()
            .map(|c| BranchRoute {
                id: c.base.id.clone(),
                start: c.start.clone(),
                end: c.end.clone(),
                kind: c.connector,
                bends: c.waypoints.clone(),
            })
            .collect(),
    });
    saved.pattern = pattern;
    let root_box = bounds(&root.base);
    let origin = root_box.center();
    let direct = tree.children.get(id)?;
    // 以连接顺序分栏，切换后再切回来不会被上一种几何位置重新排序。
    let mut groups = Vec::new();
    for &head in direct {
        let mut stack = vec![(head, 0usize)];
        let mut group = Vec::new();
        while let Some((k, depth)) = stack.pop() {
            group.push((k, depth));
            if let Some(list) = tree.children.get(k) {
                stack.extend(list.iter().rev().map(|c| (*c, depth + 1)));
            }
        }
        groups.push(group);
    }
    let (w, h) = nodes
        .iter()
        .filter(|(k, _)| **k != id)
        .map(|(_, e)| bounds(e.base()))
        .fold((0f64, 0f64), |(w, h), b| {
            (w.max(b.width()), h.max(b.height()))
        });
    let left = !matches!(pattern, BranchPattern::Right | BranchPattern::Down)
        && direct
            .iter()
            .filter(|k| center(nodes[**k].base()).x < origin.x)
            .count()
            * 2
            > direct.len();
    let sign = if left { -1. } else { 1. };
    let pitch = w + 32.;
    let step = h + 18.;
    let start = origin.x + sign * (root_box.width() / 2. + pitch / 2. + 20.);
    let columns = (groups.len() as f64).sqrt().ceil() as usize;
    let height = groups.iter().map(Vec::len).max()? as f64;
    let mut points = HashMap::new();
    if matches!(
        pattern,
        BranchPattern::Right | BranchPattern::Down | BranchPattern::Brace
    ) {
        use crate::engine::layout::{positions, LayoutMode};
        // 复用整图的树形排布，但固定分支根节点。
        let keys: Vec<_> = std::iter::once(id)
            .chain(groups.iter().flatten().map(|(key, _)| *key))
            .collect();
        let index: HashMap<_, _> = keys.iter().enumerate().map(|(i, k)| (*k, i)).collect();
        let sizes: Vec<_> = keys
            .iter()
            .map(|key| {
                let b = bounds(nodes[key].base());
                (b.width(), b.height())
            })
            .collect();
        let edges: Vec<_> = lines
            .iter()
            .filter_map(|c| ends(c))
            .map(|(a, b)| (index[a], index[b]))
            .collect();
        let mode = if pattern != BranchPattern::Down {
            LayoutMode::TreeRight
        } else {
            LayoutMode::TreeDown
        };
        let layout = positions(mode, &sizes, &edges, 16.);
        let (x, y) = layout[0];
        for (&key, &(u, v)) in keys.iter().zip(&layout).skip(1) {
            points.insert(key, Point::new(origin.x + sign * (u - x), origin.y + v - y));
        }
    } else {
        let mut row = 0.;
        for (i, group) in groups.iter().enumerate() {
            let side = if i % 2 == 0 { -1. } else { 1. };
            for (j, &(k, depth)) in group.iter().enumerate() {
                let (along, cross) = match pattern {
                    BranchPattern::TreeTable => (
                        depth as f64 * pitch,
                        (row - (members.len() - 2) as f64 / 2.) * step,
                    ),
                    BranchPattern::Matrix => (
                        (i % columns) as f64 * pitch,
                        ((i / columns) as f64 * (height + 0.5) + j as f64
                            - (groups.len().div_ceil(columns) as f64 * (height + 0.5) - 1.5) / 2.)
                            * step,
                    ),
                    BranchPattern::Fishbone | BranchPattern::Timeline => {
                        let fish = pattern == BranchPattern::Fishbone;
                        let col = if fish { i / 2 } else { i };
                        let offset = if fish {
                            (j as f64 + 1.) * step * 0.55
                        } else {
                            0.
                        };
                        let stride = if fish {
                            pitch + height * step * 0.55
                        } else {
                            pitch
                        };
                        (col as f64 * stride + offset, side * (j as f64 + 1.) * step)
                    }
                    BranchPattern::Right
                    | BranchPattern::Down
                    | BranchPattern::Brace
                    | BranchPattern::Reset => {
                        unreachable!()
                    }
                };
                points.insert(k, Point::new(start + sign * along, origin.y + cross));
                row += 1.;
            }
        }
    }
    // 整体让开旁支，保留列对齐以及主轴两侧的相对位置。
    let taken: Vec<_> = page
        .elements
        .iter()
        .filter(|e| {
            !members.contains(e.base().id.as_str())
                && !layers::is_hidden(page, e)
                && !matches!(e, Element::Connector(_))
        })
        .map(|e| bounds(e.base()).expand(8.))
        .collect();
    let mut shift = 0f64;
    let mut spans = vec![];
    for (&k, p) in &points {
        let b = bounds(nodes[k].base());
        let rect = b.translate(p.sub(b.center()));
        for other in &taken {
            if other.max_y <= rect.min_y || other.min_y >= rect.max_y {
                continue;
            }
            spans.push(if left {
                (rect.min_x - other.max_x, rect.max_x - other.min_x)
            } else {
                (other.min_x - rect.max_x, other.max_x - rect.min_x)
            });
        }
    }
    spans.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (lo, hi) in spans {
        if lo <= shift && shift < hi {
            shift = hi;
        }
    }
    for p in points.values_mut() {
        p.x += sign * shift;
    }
    let mut source = root.clone();
    source.branch_restore = Some(Box::new(saved));
    updates.push(Element::Shape(source));
    for &(key, _) in groups.iter().flatten() {
        let e = nodes[key];
        let delta = points[key].sub(center(e.base()));
        updates.push(ops::translate_element(e, delta.x, delta.y));
    }
    for link in lines {
        let (from, to) = ends(link)?;
        let mut c = link.clone();
        let a = if from == id { origin } else { points[from] };
        let b = points[to];
        c.start = Endpoint::Port {
            element_id: from.into(),
            port: PortRef::Auto,
        };
        c.end = Endpoint::Port {
            element_id: to.into(),
            port: PortRef::Auto,
        };
        c.connector = ConnectorKind::Orthogonal;
        c.waypoints.clear();
        if pattern == BranchPattern::Brace {
            // 同一父主题的子线共用括号中段，保留原有端点和每条线的独立编辑能力。
            c.connector = ConnectorKind::Straight;
            let dx = sign * (bounds(nodes[from].base()).width() / 2. + 16.);
            let mid = a.x + dx;
            let rise = b.y - a.y;
            if rise.abs() > 0.01 {
                let radius = (rise.abs() / 2.).min(8.);
                let d = rise.signum() * radius;
                let r = sign * radius;
                c.waypoints.push(Point::new(mid - r, a.y));
                c.waypoints.push(Point::new(mid - r * 0.3, a.y + d * 0.3));
                c.waypoints.push(Point::new(mid, a.y + d));
                if rise.abs() > 2. * radius {
                    c.waypoints.push(Point::new(mid, b.y - d));
                }
                c.waypoints.push(Point::new(mid + r * 0.3, b.y - d * 0.3));
                c.waypoints.push(Point::new(mid + r, b.y));
            }
        } else if matches!(pattern, BranchPattern::Fishbone | BranchPattern::Timeline) {
            c.connector = ConnectorKind::Straight;
            if from == id {
                let offset = if pattern == BranchPattern::Fishbone {
                    step * 0.55
                } else {
                    0.
                };
                c.waypoints.push(Point::new(b.x - sign * offset, a.y));
            } else if (b.y - a.y).abs() > step * 1.5 {
                // 隔行的子主题从列外接入，连线不穿过前一行的文字。
                let gap = sign * (w / 2. + 10.);
                c.waypoints.push(Point::new(a.x + gap, a.y));
                c.waypoints.push(Point::new(b.x + gap, b.y));
            }
        }
        updates.push(Element::Connector(c));
    }
    updates.retain(|e| ports::find_element(page, &e.base().id) != Some(e));
    ops::update_elements(page, &updates).ok()
}
