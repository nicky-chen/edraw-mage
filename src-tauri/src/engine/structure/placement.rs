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
    let parent = page.elements.iter().rev().find(|e| {
        matches!(e, Element::Shape(_))
            && bounds(e.base()).contains_point(at)
            && !layers::is_hidden(page, e)
    })?;
    let p = bounds(parent.base());
    *target = Some(p);
    let fraction = if down {
        (at.x - p.min_x) / p.width()
    } else {
        (at.y - p.min_y) / p.height()
    };
    move_under(
        page,
        source,
        parent,
        down,
        Order::Fraction(fraction.clamp(0., 1.)),
    )
}

/// 大纲按标识换上级，不能用模拟点击穿过重叠卡片。操作前再核对上下级，拒绝过期的行。
pub(crate) fn outline_level(
    page: &Page,
    ws: &crate::engine::dto::TemplateWorkspace,
    id: &str,
    pid: &str,
    promote: bool,
) -> Option<ops::ChangeSet> {
    let rows = crate::engine::tree::outline(page, ws)?;
    let row = rows.iter().find(|r| r.id == id)?;
    let expected = if promote { &row.outdent } else { &row.indent };
    if expected.as_deref() != Some(pid) {
        return None;
    }
    let order = if promote {
        Order::After(row.parent.as_deref()?)
    } else {
        Order::Last
    };
    move_under(
        page,
        ports::find_element(page, id)?,
        ports::find_element(page, pid)?,
        ws.category == "org" || ws.template == "mind_tree",
        order,
    )
}

#[derive(Clone, Copy)]
enum Order<'a> {
    Fraction(f64),
    Last,
    After(&'a str),
}

fn move_under(
    page: &Page,
    source: &Element,
    parent: &Element,
    down: bool,
    order: Order<'_>,
) -> Option<ops::ChangeSet> {
    let Element::Shape(child) = source else {
        return None;
    };
    let id = child.base.id.as_str();
    let tree = Tree::of(page, false);
    let moved = tree.related(id, TreeScope::Branch);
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
    let mut new = page.elements.clone();
    // 左右分布的导图保留另一侧原位。提升后与原上级同侧，降级跟随新上级。
    let outline = !matches!(order, Order::Fraction(_));
    let old_parent = ports::find_element(page, old)?;
    let left = outline
        && !down
        && match order {
            Order::After(_) => center(old_parent.base()).x < center(parent.base()).x,
            _ => center(old_parent.base()).x > center(parent.base()).x,
        };
    let side = if down {
        2
    } else if left {
        3
    } else {
        1
    };
    let Element::Connector(link) = new.iter_mut().find(|e| e.base().id == line.base.id)? else {
        return None;
    };
    link.start = port(node, side);
    link.end = port(child, (side + 2) % 4);
    link.waypoints.clear();
    // 按新连线收集子树。调整层级时先排内层，再用内层最新的范围给同级让位。
    let mut linked = page.clone();
    linked.elements = new;
    let mut new = linked.elements.clone();
    let tree = Tree::of(&linked, false);
    let roots = if matches!(order, Order::Last) {
        [pid, old]
    } else {
        [old, pid]
    };
    for root in roots {
        let parent = bounds(new.iter().find(|e| e.base().id == root)?.base());
        let mut groups = Vec::new();
        for &member in tree
            .children
            .get(root)
            .into_iter()
            .flatten()
            .filter(|m| **m != id)
            .chain((root == pid).then_some(&id))
        {
            if outline
                && !down
                && member != id
                && (center(ports::find_element(page, member)?.base()).x
                    < center(ports::find_element(page, root)?.base()).x)
                    != left
            {
                continue;
            }
            let branch = tree.related(member, TreeScope::Branch);
            if branch.is_empty()
                || branch.contains(root)
                || branch.iter().any(|k| {
                    *k != member
                        && edges(&linked).any(|(c, a, b)| {
                            b == *k && !branch.contains(a) && c.topic_relation != Some(true)
                        })
                })
            {
                return None;
            }
            let outer = new
                .iter()
                .filter(|e| branch.contains(e.base().id.as_str()))
                .map(|e| bounds(e.base()))
                .reduce(Bounds::union)?;
            let pos = if down {
                outer.center().x
            } else {
                outer.center().y
            };
            groups.push((member, branch, outer, pos));
        }
        if groups.is_empty() {
            continue;
        }
        groups.sort_by(|a, b| a.3.total_cmp(&b.3));
        if let Some(i) = groups.iter().position(|g| g.0 == id) {
            let g = groups.remove(i);
            let at = match order {
                Order::Fraction(t) => (t * groups.len() as f64).round() as usize,
                Order::Last => groups.len(),
                Order::After(previous) => groups.iter().position(|g| g.0 == previous)? + 1,
            };
            groups.insert(at, g);
        }
        let extent = |b: Bounds| if down { b.width() } else { b.height() };
        let total = groups.iter().map(|g| extent(g.2) + 16.).sum::<f64>() - 16.;
        let mut cursor = if down {
            parent.center().x
        } else {
            parent.center().y
        } - total / 2.;
        let mut affected = std::collections::HashSet::new();
        for (_, branch, outer, _) in groups {
            if outline && root == roots[1] {
                affected.extend(branch.iter().copied());
            }
            let (dx, dy) = if down {
                (cursor - outer.min_x, parent.max_y + 48. - outer.min_y)
            } else if left {
                (parent.min_x - 48. - outer.max_x, cursor - outer.min_y)
            } else {
                (parent.max_x + 48. - outer.min_x, cursor - outer.min_y)
            };
            cursor += extent(outer) + 16.;
            for (e, n) in page.elements.iter().zip(&mut new) {
                if branch.contains(e.base().id.as_str()) {
                    if !editable(page, e)
                        || e.base().group_id.is_some()
                        || e.base().fold.is_some_and(|f| f.downstream)
                    {
                        return None;
                    }
                    *n = ops::translate_element(n, dx, dy);
                }
            }
        }
        if !affected.is_empty() {
            avoid_neighbors(&linked, &mut new, &affected, down);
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

/// 放射状图的旁支可能挡在重排位置。把整个受影响的分支集合移到最近的空档，
/// 不改其内部顺序，也不挪无关分支。每个相交的投影给出一段不可用的偏移量。
fn avoid_neighbors(
    page: &Page,
    new: &mut [Element],
    affected: &std::collections::HashSet<&str>,
    down: bool,
) {
    let mut blocked = Vec::new();
    let fixed: Vec<_> = new
        .iter()
        .filter(|e| {
            matches!(e, Element::Shape(_))
                && !affected.contains(e.base().id.as_str())
                && !layers::is_hidden(page, e)
        })
        .map(|e| bounds(e.base()))
        .collect();
    for e in new
        .iter()
        .filter(|e| affected.contains(e.base().id.as_str()))
    {
        let a = bounds(e.base());
        for b in &fixed {
            if down && a.max_y > b.min_y && b.max_y > a.min_y {
                blocked.push((b.min_x - a.max_x - 8., b.max_x - a.min_x + 8.));
            } else if !down && a.max_x > b.min_x && b.max_x > a.min_x {
                blocked.push((b.min_y - a.max_y - 8., b.max_y - a.min_y + 8.));
            }
        }
    }
    blocked.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut hi = 0.;
    for &(a, b) in &blocked {
        if a < hi && hi < b {
            hi = b;
        }
    }
    if hi == 0. {
        return;
    }
    blocked.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut lo = 0.;
    for &(a, b) in &blocked {
        if a < lo && lo < b {
            lo = a;
        }
    }
    let delta = if hi < -lo { hi } else { lo };
    let (dx, dy) = if down { (delta, 0.) } else { (0., delta) };
    for e in new
        .iter_mut()
        .filter(|e| affected.contains(e.base().id.as_str()))
    {
        *e = ops::translate_element(e, dx, dy);
    }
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
