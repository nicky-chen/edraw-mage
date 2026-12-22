use super::*;

pub(super) fn slots(page: &Page, rack: &Element) -> Vec<(Bounds, bool)> {
    let b = bounds(rack.base());
    let h = b.height() / 7.;
    (1..=6)
        .map(|i| {
            let slot = Bounds::from_rect(
                b.min_x + 6.,
                b.min_y + f64::from(i) * h + 2.,
                b.width() - 12.,
                h - 4.,
            );
            let full = page
                .elements
                .iter()
                .any(|e| role(e) == Some(Role::RackUnit) && slot.contains_point(center(e.base())));
            (slot, full)
        })
        .collect()
}
pub(super) fn place(
    page: &Page,
    source: &Element,
    at: Point,
    target: &mut Option<Bounds>,
) -> Option<ops::ChangeSet> {
    if !is_device(page, source) {
        return None;
    }
    let Element::Shape(mut s) = source.clone() else {
        return None;
    };
    let host = role(source) == Some(Role::Instance);
    if !host && !matches!(role(source), None | Some(Role::RackUnit)) {
        return None;
    }
    let frame = page.elements.iter().rev().find(|e| {
        role(e) == Some(if host { Role::Host } else { Role::Rack })
            && bounds(e.base()).contains_point(at)
            && editable(page, e)
            && e.base().layer_id == s.base.layer_id
    })?;
    let b = bounds(frame.base());
    if frame.base().rotation != 0. || s.base.rotation != 0. {
        return None;
    }
    *target = Some(b);
    if host {
        if s.base.width > b.width() - 12. || s.base.height > b.height() - 32. {
            return None;
        }
        let x = (at.x - s.base.width / 2.).clamp(b.min_x + 6., b.max_x - s.base.width - 6.);
        let y = (at.y - s.base.height / 2.).clamp(b.min_y + 26., b.max_y - s.base.height - 6.);
        let candidates = std::iter::once((x, y)).chain((0..256).map(|i| {
            (
                b.min_x + 8. + f64::from(i % 16) * (s.base.width + 8.),
                b.min_y + 26. + f64::from(i / 16) * (s.base.height + 8.),
            )
        }));
        let (x, y) = candidates.into_iter().find(|&(x, y)| {
            let rect = Bounds::from_rect(x, y, s.base.width, s.base.height);
            b.contains(rect)
                && !page.elements.iter().any(|e| {
                    e.base().id != s.base.id
                        && role(e) == Some(Role::Instance)
                        && rect.expand(3.).intersects(bounds(e.base()))
                })
        })?;
        s.base.x = x;
        s.base.y = y;
    } else {
        let (slot, _) = slots(page, frame).into_iter().find(|(slot, _)| {
            slot.contains_point(at)
                && !page.elements.iter().any(|e| {
                    e.base().id != s.base.id
                        && role(e) == Some(Role::RackUnit)
                        && slot.contains_point(center(e.base()))
                })
        })?;
        s.base.x = slot.min_x;
        s.base.y = slot.min_y;
        s.base.width = slot.width();
        s.base.height = slot.height();
    }
    tag(
        &mut s,
        if host { Role::Instance } else { Role::RackUnit },
        &part(frame)?.series,
    );
    ops::update_elements(page, &[Element::Shape(s)]).ok()
}

pub(super) fn radius(page: &Page, e: &Element, at: Point) -> Option<ops::ChangeSet> {
    let key = &part(e)?.series;
    let get = |r| {
        page.elements
            .iter()
            .find(|s| part(s).is_some_and(|p| p.role == r && p.series == *key) && editable(page, s))
    };
    let circle = get(Role::Coverage)?;
    let c = center(get(Role::AccessPoint)?.base());
    let mut updated = circle.clone();
    let b = base_mut(&mut updated);
    let r = at.dist(c).clamp(32., 2000.);
    let h = r * b.height / b.width.max(1.);
    b.x = c.x - r;
    b.y = c.y - h;
    b.width = 2. * r;
    b.height = 2. * h;
    ops::update_elements(page, &[updated]).ok()
}

pub(super) fn reparent(
    page: &Page,
    source: &Element,
    at: Point,
    down: bool,
    target: &mut Option<Bounds>,
) -> Option<ops::ChangeSet> {
    let Element::Shape(child) = source else {
        return None;
    };
    let id = child.base.id.as_str();
    let tree = Tree::of(page, false);
    let moved = tree.related(id, TreeScope::Branch);
    let parent = page.elements.iter().rev().find(|e| {
        matches!(e, Element::Shape(_))
            && bounds(e.base()).contains_point(at)
            && !layers::is_hidden(page, e)
    })?;
    let Element::Shape(node) = parent else {
        return None;
    };
    let pid = node.base.id.as_str();
    if moved.contains(pid)
        || !editable(page, parent)
        || node.base.group_id.is_some()
        || node.base.layer_id != child.base.layer_id
        || node.base.fold.is_some_and(|f| f.downstream)
    {
        return None;
    }
    let mut incoming =
        edges(page).filter(|(line, _, b)| *b == id && line.topic_relation != Some(true));
    let (line, old, _) = incoming.next()?;
    if incoming.next().is_some()
        || !editable(page, ports::find_element(page, &line.base.id)?)
        || !editable(page, ports::find_element(page, old)?)
    {
        return None;
    }
    let p = bounds(parent.base());
    *target = Some(p);
    let mut new = page.elements.clone();
    let side = if down { 2 } else { 1 };
    let Element::Connector(link) = new.iter_mut().find(|e| e.base().id == line.base.id)? else {
        return None;
    };
    link.start = port(node, side);
    link.end = port(child, (side + 2) % 4);
    link.waypoints.clear();
    // 只平移两组直属分支，保持每组内部的相对位置。
    for root in [old, pid] {
        let mut groups = Vec::new();
        for &member in tree
            .children
            .get(root)
            .into_iter()
            .flatten()
            .filter(|m| **m != id)
            .chain((root == pid).then_some(&id))
        {
            let branch = tree.related(member, TreeScope::Branch);
            if branch.contains(root)
                || branch.iter().any(|k| {
                    *k != member
                        && edges(page).any(|(c, a, b)| {
                            b == *k && !branch.contains(a) && c.topic_relation != Some(true)
                        })
                })
            {
                return None;
            }
            let outer = page
                .elements
                .iter()
                .filter(|e| branch.contains(e.base().id.as_str()))
                .map(|e| bounds(e.base()))
                .reduce(Bounds::union)?;
            let pos = if member == id {
                let t = if down {
                    (at.x - p.min_x) / p.width()
                } else {
                    (at.y - p.min_y) / p.height()
                };
                t.clamp(0., 1.)
            } else {
                if down {
                    outer.center().x
                } else {
                    outer.center().y
                }
            };
            groups.push((member, branch, outer, pos));
        }
        if groups.is_empty() {
            continue;
        }
        groups.sort_by(|a, b| a.3.total_cmp(&b.3));
        if let Some(i) = groups.iter().position(|g| g.0 == id) {
            let g = groups.remove(i);
            groups.insert((g.3 * groups.len() as f64).round() as usize, g);
        }
        let parent = bounds(ports::find_element(page, root)?.base());
        let extent = |b: Bounds| if down { b.width() } else { b.height() };
        let total = groups.iter().map(|g| extent(g.2) + 16.).sum::<f64>() - 16.;
        let mut cursor = if down {
            parent.center().x
        } else {
            parent.center().y
        } - total / 2.;
        for (_, branch, outer, _) in groups {
            let (dx, dy) = if down {
                (cursor - outer.min_x, parent.max_y + 48. - outer.min_y)
            } else {
                (parent.max_x + 48. - outer.min_x, cursor - outer.min_y)
            };
            cursor += extent(outer) + 16.;
            for (e, n) in page.elements.iter().zip(&mut new) {
                if branch.contains(e.base().id.as_str()) && !moved.contains(e.base().id.as_str())
                    || branch.contains(id) && moved.contains(e.base().id.as_str())
                {
                    if !editable(page, e)
                        || e.base().group_id.is_some()
                        || e.base().fold.is_some_and(|f| f.downstream)
                    {
                        return None;
                    }
                    *n = ops::translate_element(e, dx, dy);
                }
            }
        }
        if old == pid {
            break;
        }
    }
    let mut updated = page.clone();
    updated.elements = new;
    braces(&mut updated, &[old, pid]);
    Some(ops::diff_elements(
        &page.id,
        &page.elements,
        &updated.elements,
    ))
}

pub(crate) fn braces(page: &mut Page, parents: &[&str]) {
    let tree = Tree::of(page, false);
    let mut updates = vec![];
    for (i, e) in page.elements.iter().enumerate() {
        if !parents.contains(&e.base().id.as_str())
            || !matches!(e,Element::Shape(s) if s.shape==ShapeKind::BraceLeft)
            || !editable(page, e)
        {
            continue;
        }
        let span = tree
            .children
            .get(e.base().id.as_str())
            .into_iter()
            .flatten()
            .filter_map(|id| ports::find_element(page, id))
            .map(|e| bounds(e.base()))
            .reduce(Bounds::union);
        if let Some(span) = span {
            updates.push((i, span));
        }
    }
    for (i, span) in updates {
        let b = base_mut(&mut page.elements[i]);
        b.y = span.min_y;
        b.height = span.height().max(20.);
    }
}
