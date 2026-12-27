//! 显式整理同端连线。自动布局与手工路线共用可编辑折点。
mod follow;
use super::{axis_dir, edit::RouteDrag, flatten, Bounds, ConnectorKind, Point};
use crate::{
    engine::{
        geom::{element_bounds, hit},
        layers,
        model::{ConnectorElement, Element, Endpoint, Page},
        ops, render,
    },
    error::{AppError, AppResult},
};
pub(crate) use follow::{settle, Plan};

fn editable<'a>(page: &Page, e: &'a Element) -> Option<&'a ConnectorElement> {
    let Element::Connector(c) = e else {
        return None;
    };
    (c.connector != ConnectorKind::Freehand
        && c.base.group_id.is_none()
        && c.lane_divider != Some(true)
        && c.topic_relation != Some(true)
        && c.base.protection.is_empty()
        && !layers::is_locked(page, e)
        && !layers::is_hidden(page, e))
    .then_some(c)
}

fn same_terminals(first: &ConnectorElement, c: &ConnectorElement) -> bool {
    c.base.layer_id == first.base.layer_id
        && c.connector == first.connector
        && ((c.start == first.start && c.end == first.end)
            || (c.start == first.end && c.end == first.start))
}

fn bundle<'a>(page: &'a Page, selected: &[&'a Element]) -> Option<Vec<&'a ConnectorElement>> {
    let first = editable(page, selected.first()?)?;
    if first.parallel.is_none() && !first.waypoints.is_empty() {
        return None;
    }
    let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
        (&first.start, &first.end)
    else {
        return None;
    };
    if a == b && first.connector != ConnectorKind::Orthogonal {
        return None;
    }
    let same = |e: &'a Element| {
        editable(page, e).filter(|c| {
            same_terminals(first, c)
                && match (&first.parallel, &c.parallel) {
                    (Some(a), Some(b)) => a.bundle == b.bundle,
                    (None, None) => c.waypoints.is_empty(),
                    _ => false,
                }
        })
    };
    // 单选可以解开完全重叠、无法逐条点取的线。多选只处理显式选中的同一束。
    let mut lines: Vec<_> = if selected.len() == 1 {
        if let Some(lane) = &first.parallel {
            // 单选已分开的线时按整束改间距，不能把锁住的同伴落下。
            page.elements.iter().filter(|e| matches!(e,Element::Connector(c) if c.parallel.as_ref().is_some_and(|p|p.bundle == lane.bundle))).map(same).collect::<Option<_>>()?
        } else {
            page.elements.iter().filter_map(same).collect()
        }
    } else {
        selected.iter().map(|e| same(e)).collect::<Option<_>>()?
    };
    if lines.len() < 2
        || ![a, b].iter().all(|id| {
            page.elements.iter().any(|e| {
                &e.base().id == *id
                    && !matches!(e, Element::Connector(_))
                    && !layers::is_hidden(page, e)
            })
        })
    {
        return None;
    }
    if first.parallel.is_some() {
        lines.sort_by_key(|line| line.parallel.as_ref().map(|p| p.order));
    }
    Some(lines)
}

pub(crate) fn options(page: &Page, selected: &[&Element]) -> (Option<u32>, Option<bool>) {
    if !selected.iter().all(|e| matches!(e, Element::Connector(_))) {
        return (None, None);
    }
    let reset = selected.iter().any(|e| {
        editable(page, e).is_some_and(|c| {
            c.parallel.is_some() || !c.waypoints.is_empty() || c.detached_dirs.is_some()
        })
    });
    (
        bundle(page, selected).map(|lines| lines.len() as u32),
        reset.then_some(true),
    )
}

pub(crate) fn edit(
    page: &Page,
    selected: &[&Element],
    spacing: Option<u8>,
) -> AppResult<ops::ChangeSet> {
    let Some(spacing) = spacing else {
        let updated: Vec<_> = selected
            .iter()
            .filter_map(|e| editable(page, e))
            .filter(|c| {
                c.parallel.is_some() || !c.waypoints.is_empty() || c.detached_dirs.is_some()
            })
            .map(|c| {
                let mut copy = c.clone();
                copy.waypoints.clear();
                copy.detached_dirs = None;
                copy.parallel = None;
                Element::Connector(copy)
            })
            .collect();
        return ops::update_elements(page, &updated);
    };
    if !matches!(spacing, 8 | 16 | 24) {
        return Err(AppError::InvalidInput("连线间距无效".into()));
    }
    let Some(lines) = bundle(page, selected) else {
        return Ok(ops::ChangeSet::default());
    };
    let mut changes = layout(page, &lines, f64::from(spacing)).ok_or_else(|| {
        AppError::InvalidInput("没有足够空间分开连线，请减小间距或移开障碍".into())
    })?;
    if changes.iter().zip(&lines).all(|(e,old)| matches!(e,Element::Connector(c)
        if c.parallel.as_ref().is_some_and(|lane|lane.spacing==spacing) && c.waypoints == old.waypoints)) {
        return Ok(ops::ChangeSet::default());
    }
    let id = crate::engine::model::new_id();
    for (i, element) in changes.iter_mut().enumerate() {
        if let Element::Connector(c) = element {
            c.parallel = Some(crate::engine::model::ParallelLane {
                bundle: id.clone(),
                order: i as u32,
                spacing,
            });
        }
    }
    ops::update_elements(page, &changes)
}

fn layout(page: &Page, lines: &[&ConnectorElement], spacing: f64) -> Option<Vec<Element>> {
    // 用当前两端重新布一条基准线。上次分线的折点不能再作为偏移基准。
    let mut guide = lines[0].clone();
    guide.waypoints.clear();
    let first = &guide;
    let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
        (&first.start, &first.end)
    else {
        return None;
    };
    let (start, end, dir, back) = render::connector_ends(&page.elements, first);
    let shape = page.elements.iter().find(|e| &e.base().id == a)?;
    let base = flatten(&render::route_of(page, first), 16);
    let obstacles: Vec<_> = page
        .elements
        .iter()
        .filter(|e| !matches!(e, Element::Connector(_)) && !layers::is_hidden(page, e))
        .filter_map(|e| {
            let bounds = element_bounds(e.base());
            if &e.base().id == a || &e.base().id == b {
                // 轮廓投影或自定义端口可能在外接框内部，不能将合法出线误判为穿越。
                let inner = bounds.expand(-0.01);
                return (!inner.contains_point(start) && !inner.contains_point(end))
                    .then_some(inner);
            }
            (!bounds.contains_point(start) && !bounds.contains_point(end))
                .then(|| bounds.expand(1.))
        })
        .collect();
    let index = render::RouteIndex::build(page);
    let mut updated = Vec::new();
    let centered = (lines.len() as f64 - 1.) / 2.;
    // 先尝试两侧等分。通道一侧被占时整束改走另一侧，无法容纳就不做部分修改。
    for (origin, step) in [(-centered, 1.), (0., 1.), (0., -1.)] {
        updated.clear();
        let mut seen = std::collections::HashSet::new();
        let mut complete = true;
        for (i, line) in lines.iter().enumerate() {
            let amount = if a == b {
                i as f64 * spacing
            } else {
                (origin + i as f64 * step) * spacing
            };
            let keep_auto = amount == 0. && first.connector != ConnectorKind::Bezier;
            let mut points = if keep_auto {
                Vec::new()
            } else if a == b {
                let path = super::loop_with_reach(
                    start,
                    dir?,
                    end,
                    back?,
                    element_bounds(shape.base()),
                    30. + amount,
                );
                path.get(1..path.len().checked_sub(1)?)?.to_vec()
            } else {
                shifted(first.connector, &base, amount)?
            };
            if line.start != first.start {
                points.reverse();
            }
            let mut copy = (*line).clone();
            copy.waypoints = points;
            let route = render::indexed_route(page, &copy, index.as_ref());
            let actual = flatten(&route, 16);
            // 校验最终布线，包含未偏移的中心线。短线清理折角后可能退回同一条路。
            let mut key: Vec<_> = actual
                .iter()
                .map(|p| ((p.x * 100.).round() as i64, (p.y * 100.).round() as i64))
                .collect();
            if line.start != first.start {
                key.reverse();
            }
            if actual.len() < 2
                || (!keep_auto && actual.len() < 3)
                || !seen.insert(key)
                || obstructed(&actual, &obstacles)
            {
                complete = false;
                break;
            }
            updated.push(Element::Connector(copy));
        }
        if complete && !updated.is_empty() {
            return Some(updated);
        }
        if a == b {
            break;
        }
    }
    None
}

fn shifted(kind: ConnectorKind, base: &[Point], amount: f64) -> Option<Vec<Point>> {
    let start = *base.first()?;
    let end = *base.last()?;
    let delta = end.sub(start);
    if delta.length() < 1e-6 {
        return None;
    }
    let offset = Point::new(-delta.y, delta.x).scale(amount / delta.length());
    match kind {
        ConnectorKind::Straight | ConnectorKind::Curved => {
            Some(vec![start.lerp(end, 0.5).add(offset)])
        }
        ConnectorKind::Bezier => {
            // 两柄同移 4/3 倍，三次曲线在 t=0.5 处恰好移动指定间距。
            Some(
                [1. / 3., 2. / 3.]
                    .map(|t| start.lerp(end, t).add(offset.scale(4. / 3.)))
                    .to_vec(),
            )
        }
        ConnectorKind::Orthogonal => {
            // 优先移动中间的长段，端口仍沿原方向出入。单直段沿用画布拖菱形的短引出段。
            let (i, segment) = base.windows(2).enumerate().max_by(|(i, a), (j, b)| {
                let score = |k: usize, p: &[Point]| (k > 0 && k + 2 < base.len(), p[0].dist(p[1]));
                score(*i, a)
                    .partial_cmp(&score(*j, b))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })?;
            let dir = axis_dir(segment[1].sub(segment[0]));
            let drag = RouteDrag::new(base.to_vec(), &[], Point::ZERO, Some(i as u32), false)?;
            Some(drag.waypoints(Point::new(-dir.y, dir.x).scale(amount), 0.))
        }
        ConnectorKind::Freehand => None,
    }
}

fn obstructed(path: &[Point], obstacles: &[Bounds]) -> bool {
    path.windows(2).any(|s| {
        let bounds = Bounds::from_rect(s[0].x, s[0].y, s[1].x - s[0].x, s[1].y - s[0].y);
        obstacles.iter().any(|b| {
            if !b.intersects(bounds) {
                return false;
            }
            let corners = b.corners();
            b.contains_point(s[0])
                || b.contains_point(s[1])
                || (0..4)
                    .any(|i| hit::segments_intersect(s[0], s[1], corners[i], corners[(i + 1) % 4]))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Document, ElementBase, PageSize, PortRef, ShapeElement, ShapeKind};

    fn sample(kind: ConnectorKind, count: usize) -> Document {
        let mut doc = Document::new("分线", PageSize::A4_LANDSCAPE);
        let elements = &mut doc.pages[0].elements;
        for (id, x) in [("a", 40.), ("b", 360.)] {
            let mut node = ShapeElement::new(x, 60., 80., 80., ShapeKind::Rectangle);
            node.base.id = id.into();
            elements.push(Element::Shape(node));
        }
        for n in 0..count {
            let mut line = ConnectorElement {
                base: ElementBase::new(0., 0., 0., 0.),
                connector: kind,
                start: port("a", 1),
                end: port("b", 3),
                waypoints: vec![],
                style: Default::default(),
                text: None,
                avoid: true,
                added: Some(n as u32),
                lane_divider: None,
                topic_relation: None,
                detached_dirs: None,
                parallel: None,
                flow_animation: None,
                samples: vec![],
            };
            if n % 2 == 1 {
                std::mem::swap(&mut line.start, &mut line.end);
            }
            elements.push(Element::Connector(line));
        }
        doc
    }
    fn port(id: &str, index: u32) -> Endpoint {
        Endpoint::Port {
            element_id: id.into(),
            port: PortRef::Index { index },
        }
    }
    fn line(e: &Element) -> &ConnectorElement {
        let Element::Connector(c) = e else { panic!() };
        c
    }
    fn path(page: &Page, idx: usize) -> Vec<Point> {
        flatten(&render::route_of(page, line(&page.elements[idx])), 33)
    }
    fn separated(kind: ConnectorKind) -> Document {
        let mut doc = sample(kind, 3);
        let page = &doc.pages[0];
        edit(page, &[&page.elements[2]], Some(16))
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        doc
    }

    #[test]
    fn preview_matches_saved_lanes_after_moving_one_end_and_undo() {
        use crate::engine::{flow_routing::Preview, history::History};
        for kind in [
            ConnectorKind::Orthogonal,
            ConnectorKind::Straight,
            ConnectorKind::Curved,
            ConnectorKind::Bezier,
        ] {
            let mut doc = separated(kind);
            let mut history = History::new();
            let page = &mut doc.pages[0];
            let before = page.clone();
            history.begin_gesture(page);
            let plan = Preview::new(page, &["b"].into_iter().collect()).unwrap();
            let Element::Shape(node) = &mut page.elements[1] else {
                panic!()
            };
            node.base.x += 80.;
            node.base.y += 100.;
            let routes = plan.routes(page, &before.elements, None);
            assert_eq!(routes.len(), 3, "{kind:?}");
            assert!(history.end_gesture(page, 0));
            for (slot, route) in routes {
                assert_eq!(flatten(&route, 33), path(page, slot));
            }
            assert_ne!(
                line(&page.elements[2]).waypoints,
                line(&before.elements[2]).waypoints
            );
            let mid = |slot| {
                super::super::polyline_midpoint(&path(page, slot))
                    .unwrap()
                    .0
            };
            for slot in [2, 4] {
                // 折线中间是竖直平行段，按垂直于该段的距离量间距。两条线的弧长中点会错开。
                let distance = if kind == ConnectorKind::Orthogonal {
                    let points = path(page, slot);
                    assert_eq!(points[1].x, points[2].x);
                    (points[1].x - path(page, 3)[1].x).abs()
                } else {
                    mid(slot).dist(mid(3))
                };
                assert!(
                    (distance - 16.).abs() < 0.1,
                    "{kind:?} {:?} {:?}",
                    path(page, slot),
                    path(page, 3)
                );
            }
            let expected = page.clone();
            history.undo(&mut doc).unwrap();
            assert_eq!(doc.pages[0], before);
            history.redo(&mut doc).unwrap();
            assert_eq!(doc.pages[0], expected);
        }
    }

    #[test]
    fn moving_custom_port_recomputes_the_bundle_without_moving_the_node() {
        use crate::engine::{history::History, model::CustomPort};
        let mut doc = sample(ConnectorKind::Straight, 3);
        let page = &mut doc.pages[0];
        let Element::Shape(a) = &mut page.elements[0] else {
            panic!()
        };
        a.ports.push(CustomPort {
            x: 1.,
            y: 0.5,
            name: None,
        });
        for e in &mut page.elements[2..] {
            let Element::Connector(c) = e else { panic!() };
            c.start = port("a", 4);
            c.end = port("b", 3);
        }
        edit(page, &[&page.elements[2]], Some(16))
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        let page = &mut doc.pages[0];
        let mut history = History::new();
        history.begin_gesture(page);
        let Element::Shape(a) = &mut page.elements[0] else {
            panic!()
        };
        a.ports[0].y = 0.9;
        assert!(history.end_gesture(page, 0));
        let p = line(&page.elements[2]).waypoints[0];
        let q = line(&page.elements[4]).waypoints[0];
        assert!((p.dist(q) - 32.).abs() < 0.01);
        assert!(p.lerp(q, 0.5).dist(Point::new(240., 116.)) < 0.01);
    }

    #[test]
    fn manual_route_changes_release_only_edited_line() {
        use crate::engine::history::History;
        for action in 0..4 {
            let mut doc = separated(ConnectorKind::Orthogonal);
            let page = &mut doc.pages[0];
            let mut history = History::new();
            history.begin_gesture(page);
            let Element::Connector(c) = &mut page.elements[2] else {
                panic!()
            };
            match action {
                0 => c.waypoints = vec![Point::new(170., 220.)],
                1 => c.end = port("b", 2),
                2 => {
                    c.start = Endpoint::Free {
                        point: Point::new(90., 210.),
                    }
                }
                _ => c.connector = ConnectorKind::Straight,
            }
            assert!(history.end_gesture(page, 0));
            let manual = page.elements[2].clone();
            assert!(line(&manual).parallel.is_none());
            assert!(line(&page.elements[3]).parallel.is_some());
            history.begin_gesture(page);
            let Element::Shape(node) = &mut page.elements[1] else {
                panic!()
            };
            node.base.x += 80.;
            history.end_gesture(page, 0);
            assert_eq!(manual, page.elements[2]);
            history.undo(&mut doc).unwrap();
            history.undo(&mut doc).unwrap();
            assert!(line(&doc.pages[0].elements[2]).parallel.is_some());
        }
    }

    #[test]
    fn copy_and_respace_keep_bundles_independent_and_skip_locked_lines() {
        let mut doc = separated(ConnectorKind::Straight);
        let page = &mut doc.pages[0];
        assert!(edit(page, &[&page.elements[3]], Some(16))
            .unwrap()
            .is_empty());
        let copies = ops::clone_elements(page, &page.elements, 0., 220.);
        let group = |e: &Element| line(e).parallel.as_ref().unwrap().bundle.clone();
        assert_ne!(group(&page.elements[2]), group(&copies[2]));
        assert_eq!(group(&copies[2]), group(&copies[4]));
        let loose = ops::clone_elements(page, &page.elements[2..], 0., 120.);
        assert!(loose.iter().all(|e| line(e).parallel.is_none()));
        page.elements.extend(copies);
        let change = edit(page, &[&page.elements[4]], Some(24)).unwrap();
        change.apply(&mut doc).unwrap();
        let page = &mut doc.pages[0];
        assert_eq!(
            line(&page.elements[2]).parallel.as_ref().unwrap().spacing,
            24
        );
        assert_eq!(
            line(&page.elements[7]).parallel.as_ref().unwrap().spacing,
            16
        );
        let Element::Connector(c) = &mut page.elements[4] else {
            panic!()
        };
        c.base.locked = true;
        assert_eq!(options(page, &[&page.elements[2]]).0, None);
        assert!(Plan::new(page, &["a"].into_iter().collect()).is_empty());
    }

    #[test]
    fn reverse_lines_separate_in_screen_order_and_undo_together() {
        for kind in [
            ConnectorKind::Orthogonal,
            ConnectorKind::Straight,
            ConnectorKind::Curved,
            ConnectorKind::Bezier,
        ] {
            let mut doc = sample(kind, 3);
            let before = doc.pages[0].clone();
            let selection = [&before.elements[3]];
            assert_eq!(options(&before, &selection), (Some(3), None));
            let change = edit(&before, &selection, Some(16)).unwrap();
            change.apply(&mut doc).unwrap();
            let page = &doc.pages[0];
            for i in 2..5 {
                let mut after = line(&page.elements[i]).clone();
                after.waypoints.clear();
                assert!(after.parallel.take().is_some());
                assert_eq!(&after, line(&before.elements[i]));
                let points = path(page, i);
                let center = super::super::polyline_midpoint(&points).unwrap().0;
                assert!(
                    (center.y - 100. - (i as f64 - 3.) * 16.).abs() < 0.01,
                    "{kind:?} {center:?}"
                );
            }
            let chosen: Vec<_> = page.elements[2..].iter().collect();
            assert_eq!(options(page, &chosen), (Some(3), Some(true)));
            let reset = edit(page, &chosen, None).unwrap();
            reset.apply(&mut doc).unwrap();
            assert_eq!(doc.pages[0], before);
            reset.invert().apply(&mut doc).unwrap();
            change.invert().apply(&mut doc).unwrap();
            assert_eq!(doc.pages[0], before);
        }
    }

    #[test]
    fn partial_selection_ignores_manual_protected_grouped_and_other_ports() {
        let mut doc = sample(ConnectorKind::Orthogonal, 9);
        for (i, e) in doc.pages[0].elements.iter_mut().enumerate().skip(5) {
            let Element::Connector(c) = e else { panic!() };
            match i {
                5 => c.waypoints.push(Point::new(170., 250.)),
                6 => c.base.protection.start = true,
                7 => c.base.locked = true,
                8 => c.base.group_id = Some("g".into()),
                9 => c.end = port("a", 2),
                10 => c.base.branch_hidden = true,
                _ => unreachable!(),
            }
        }
        let page = &doc.pages[0];
        let refs = &page.elements;
        assert_eq!(options(page, &[&refs[2]]).0, Some(3));
        let pair = [&refs[2], &refs[3]];
        assert_eq!(options(page, &pair).0, Some(2));
        assert!(edit(page, &pair, Some(255)).is_err());
        let change = edit(page, &pair, Some(8)).unwrap();
        assert_eq!(change.elements.len(), 2);
        assert!(change
            .elements
            .iter()
            .all(|delta| pair.iter().any(|e| e.base().id == delta.id)));
    }

    #[test]
    fn tight_corridor_uses_one_side_or_refuses_without_overwriting() {
        let mut doc = sample(ConnectorKind::Orthogonal, 2);
        // 固定中心路线，否则自动路由在第二个障碍出现时可以改走两块障碍的外侧。
        for e in &mut doc.pages[0].elements[2..] {
            if let Element::Connector(c) = e {
                c.avoid = false;
            }
        }
        for y in [70., 106.] {
            let page = &mut doc.pages[0];
            page.elements.push(Element::Shape(ShapeElement::new(
                190.,
                y,
                80.,
                24.,
                ShapeKind::Rectangle,
            )));
            let plan = edit(page, &[&page.elements[2]], Some(16));
            if y == 70. {
                let change = plan.unwrap();
                assert_eq!(change.elements.len(), 2);
                assert!(change
                    .elements
                    .iter()
                    .flat_map(|entry| line(entry.after.as_ref().unwrap()).waypoints.iter())
                    .any(|p| p.y > 110.));
            } else {
                assert!(plan.is_err());
            }
        }
    }

    #[test]
    fn moving_an_unconnected_wall_changes_all_lanes_then_releases_them() {
        use crate::engine::{flow_routing::Preview, history::History};
        let mut doc = separated(ConnectorKind::Orthogonal);
        let mut wall = ShapeElement::new(190., 245., 80., 78., ShapeKind::Rectangle);
        wall.base.id = "wall".into();
        doc.pages[0].elements.push(Element::Shape(wall));
        let initial = doc.pages[0].clone();
        let mut history = History::new();
        for y in [61., 245.] {
            let page = &mut doc.pages[0];
            let before = page.clone();
            let plan = Preview::new(page, &["wall"].into_iter().collect()).unwrap();
            history.begin_gesture(page);
            let Element::Shape(w) = &mut page.elements[5] else {
                panic!()
            };
            w.base.y = y;
            let bounds = element_bounds(&w.base).expand(-0.01);
            let preview = plan.routes(page, &before.elements, None);
            assert_eq!(preview.len(), 3);
            assert!(history.end_gesture(page, 0));
            for (slot, route) in preview {
                let path = path(page, slot);
                assert_eq!(flatten(&route, 33), path);
                assert!(!obstructed(&path, &[bounds]));
            }
            assert_ne!(page.elements[2..5], before.elements[2..5]);
        }
        assert_eq!(doc.pages[0], initial);
        history.undo(&mut doc).unwrap();
        assert_ne!(doc.pages[0], initial);
        history.undo(&mut doc).unwrap();
        assert_eq!(doc.pages[0], initial);
    }

    #[test]
    fn obstacles_outside_the_corridor_and_disabled_avoidance_leave_lanes_alone() {
        use crate::engine::flow_routing::Preview;
        let mut doc = separated(ConnectorKind::Orthogonal);
        let page = &mut doc.pages[0];
        let mut wall = ShapeElement::new(190., 245., 80., 78., ShapeKind::Rectangle);
        wall.base.id = "wall".into();
        page.elements.push(Element::Shape(wall));
        let moving = ["wall"].into_iter().collect();
        let plan = Preview::new(page, &moving).unwrap();
        let before = page.clone();
        let Element::Shape(w) = &mut page.elements[5] else {
            panic!()
        };
        w.base.y = 222.;
        assert!(plan.routes(page, &before.elements, None).is_empty());
        let Element::Connector(line) = &mut page.elements[4] else {
            panic!()
        };
        line.avoid = false;
        assert!(Plan::new(page, &moving).is_empty());
    }

    #[test]
    fn auto_routes_keep_clear_of_middle_obstacles() {
        let mut doc = sample(ConnectorKind::Orthogonal, 3);
        let page = &mut doc.pages[0];
        let wall = ShapeElement::new(190., 61., 80., 78., ShapeKind::Rectangle);
        let bounds = element_bounds(&wall.base).expand(-0.01);
        page.elements.push(Element::Shape(wall));
        edit(page, &[&page.elements[2]], Some(16))
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        let page = &doc.pages[0];
        let mut lanes = Vec::new();
        for i in 2..5 {
            let points = path(page, i);
            assert!(!obstructed(&points, &[bounds]));
            let mid = super::super::polyline_midpoint(&points).unwrap().0;
            assert!(
                lanes.iter().all(|p: &Point| p.dist(mid) >= 15.99),
                "{points:?} {lanes:?}"
            );
            lanes.push(mid);
        }
    }

    #[test]
    fn vertical_bundles_keep_each_lane_even_across_a_short_gap() {
        for (gap, count, spacing) in [(8., 4, 8), (180., 17, 24)] {
            let mut doc = sample(ConnectorKind::Orthogonal, count);
            let page = &mut doc.pages[0];
            let Element::Shape(node) = &mut page.elements[1] else {
                panic!()
            };
            node.base.x = 40.;
            node.base.y = 140. + gap;
            for (i, e) in page.elements[2..].iter_mut().enumerate() {
                let Element::Connector(c) = e else { panic!() };
                c.start = port("a", 2);
                c.end = port("b", 0);
                if i % 2 == 1 {
                    std::mem::swap(&mut c.start, &mut c.end);
                }
            }
            edit(page, &[&page.elements[2]], Some(spacing))
                .unwrap()
                .apply(&mut doc)
                .unwrap();
            let page = &doc.pages[0];
            for i in 0..count {
                let points = path(page, 2 + i);
                let mid = super::super::polyline_midpoint(&points).unwrap().0;
                let expected = 80. + ((count - 1) as f64 / 2. - i as f64) * f64::from(spacing);
                assert!((mid.x - expected).abs() < 0.01, "{points:?} {expected}");
            }
        }
    }

    #[test]
    fn loops_on_the_same_and_opposite_ports_stay_outside() {
        for (a, b) in [(1, 1), (0, 2), (1, 3), (2, 3)] {
            let mut doc = sample(ConnectorKind::Orthogonal, 3);
            for e in &mut doc.pages[0].elements[2..] {
                let Element::Connector(c) = e else { panic!() };
                c.start = port("a", a);
                c.end = port("a", b);
            }
            let page = &doc.pages[0];
            edit(page, &[&page.elements[2]], Some(16))
                .unwrap()
                .apply(&mut doc)
                .unwrap();
            let page = &doc.pages[0];
            let own = element_bounds(page.elements[0].base()).expand(-0.01);
            let mut previous = 0.;
            for i in 2..5 {
                let points = path(page, i);
                assert!(!obstructed(&points, &[own]), "{a} {b} {points:?}");
                assert!(points
                    .windows(2)
                    .all(|s| s[0].x == s[1].x || s[0].y == s[1].y));
                let len = points.windows(2).map(|s| s[0].dist(s[1])).sum::<f64>();
                assert!(len > previous, "{a} {b} {points:?}");
                previous = len;
            }
        }
    }
}
