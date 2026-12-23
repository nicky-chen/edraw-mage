//! 只跟踪明确分开的同端线。手势帧仅生成预览，落位时才保存折点。
use super::{
    editable, element_bounds, layers, layout, render, Bounds, ConnectorElement, ConnectorKind,
    Element, Endpoint, Page,
};
use crate::engine::ops::ChangeSet;
use std::collections::{HashMap, HashSet};

fn touches(c: &ConnectorElement, moved: &HashSet<&str>) -> bool {
    [&c.start, &c.end].iter().any(
        |p| matches!(p, Endpoint::Port { element_id, .. } if moved.contains(element_id.as_str())),
    )
}

#[derive(Debug, Default)]
pub(crate) struct Plan(Vec<Bundle>);
#[derive(Debug)]
struct Bundle {
    slots: Vec<usize>,
    corridor: Option<Bounds>,
}

fn corridor(page: &Page, first: &ConnectorElement, slots: &[usize]) -> Option<Bounds> {
    if first.connector != ConnectorKind::Orthogonal
        || !slots
            .iter()
            .all(|&i| matches!(&page.elements[i],Element::Connector(c) if c.avoid))
    {
        return None;
    }
    // 自动线可能远离直连区，旧折点也要纳入，才能在障碍移出后重新居中。
    let (a, b, _, _) = render::connector_ends(&page.elements, first);
    let mut region = super::super::corridor(a, b);
    for &i in slots {
        if let Element::Connector(c) = &page.elements[i] {
            if let Some(b) = Bounds::from_points(c.waypoints.iter().copied()) {
                region = region.union(b.expand(1.));
            }
        }
    }
    Some(region)
}

impl Plan {
    pub(crate) fn new(page: &Page, moving: &HashSet<&str>) -> Self {
        let mut groups = HashMap::<&str, Vec<usize>>::new();
        for (i, e) in page.elements.iter().enumerate() {
            let Element::Connector(c) = e else { continue };
            if let Some(p) = &c.parallel {
                groups.entry(&p.bundle).or_default().push(i);
            }
        }
        let mut plan = Vec::new();
        for mut slots in groups.into_values() {
            if slots.len() < 2 {
                continue;
            }
            let Some(first) = editable(page, &page.elements[slots[0]]) else {
                continue;
            };
            let Some(lane) = &first.parallel else {
                continue;
            };
            // 同组内只要有线被锁住或端口已不一致，整束保持原状。
            if !matches!(lane.spacing, 8 | 16 | 24)
                || !slots.iter().all(|&i| {
                    editable(page, &page.elements[i]).is_some_and(|c| {
                        c.parallel
                            .as_ref()
                            .is_some_and(|p| p.spacing == lane.spacing)
                            && super::same_terminals(first, c)
                    })
                })
            {
                continue;
            }
            slots.sort_by_key(|&i| match &page.elements[i] {
                Element::Connector(c) => c.parallel.as_ref().map(|p| p.order),
                _ => None,
            });
            let corridor = corridor(page, first, &slots);
            if corridor.is_some() || touches(first, moving) {
                plan.push(Bundle { slots, corridor });
            }
        }
        Self(plan)
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(crate) fn updates<'a>(
        &self,
        page: &Page,
        moved: &HashSet<&str>,
        obstacles: impl Iterator<Item = &'a Element>,
    ) -> Vec<(usize, ConnectorElement)> {
        let mut changes = Vec::new();
        if self.is_empty() {
            return changes;
        }
        let regions: Vec<_> = obstacles
            .filter(|e| !matches!(e, Element::Connector(_)) && !layers::is_hidden(page, e))
            .map(|e| element_bounds(e.base()))
            .collect();
        for Bundle { slots, corridor } in &self.0 {
            let Element::Connector(first) = &page.elements[slots[0]] else {
                continue;
            };
            if !touches(first, moved)
                && !corridor.is_some_and(|area| regions.iter().any(|b| area.intersects(*b)))
            {
                continue;
            }
            let Some(lines) = slots
                .iter()
                .map(|&i| editable(page, page.elements.get(i)?))
                .collect::<Option<Vec<_>>>()
            else {
                continue;
            };
            let Some(lane) = &lines[0].parallel else {
                continue;
            };
            if let Some(updated) = layout(page, &lines, f64::from(lane.spacing)) {
                for (&i, element) in slots.iter().zip(updated) {
                    if let Element::Connector(c) = element {
                        changes.push((i, c));
                    }
                }
            }
        }
        changes
    }
}

pub(crate) fn settle(page: &mut Page, change: &ChangeSet, moved: &HashSet<&str>) -> bool {
    let mut changed = false;
    // 线本身被编辑时解除跟随。移动两端或整个容器时折点也会平移，应保留关系。
    for entry in &change.elements {
        let (Some(Element::Connector(old)), Some(Element::Connector(new))) =
            (&entry.before, &entry.after)
        else {
            continue;
        };
        if new.parallel.is_none() || old.parallel != new.parallel {
            continue;
        }
        if old.connector != new.connector
            || old.start != new.start
            || old.end != new.end
            || (old.waypoints != new.waypoints && !touches(new, moved))
        {
            if let Some(Element::Connector(c)) =
                entry.after_index.and_then(|i| page.elements.get_mut(i))
            {
                debug_assert_eq!(c.base.id, entry.id);
                c.parallel = None;
                changed = true;
            }
        }
    }
    let obstacles = change
        .elements
        .iter()
        .filter(|entry| {
            moved.contains(entry.id.as_str()) || entry.before.is_none() || entry.after.is_none()
        })
        .flat_map(|entry| entry.before.iter().chain(&entry.after))
        .filter(|e| !matches!(e, Element::Connector(_)));
    if obstacles.clone().next().is_some() {
        for (slot, updated) in Plan::new(page, moved).updates(page, moved, obstacles) {
            if let Element::Connector(c) = &mut page.elements[slot] {
                if c.waypoints != updated.waypoints {
                    c.waypoints = updated.waypoints;
                    changed = true;
                }
            }
        }
    }
    changed
}
