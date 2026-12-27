//! 泳道在沿行方向的局部坐标里按同层、同列、边界相接识别。复制只重建行内连线，跨行连线保持原来的引用。
use super::geom::{element_bounds, Bounds, Point};
use super::model::{
    Arrowhead, ConnectorElement, ConnectorKind, DashStyle, Element, ElementBase, Endpoint,
    LineStyle, Page, PortRef, ShapeElement,
};
use super::ports;
use super::{layers, ops, shapes::ShapeKind};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize, ts_rs::TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/LaneAction.ts")]
pub enum LaneAction {
    Divider { at: Point },
    Transpose,
    Absorb,
    Duplicate,
    Add,
    Height { value: f64 },
    Width { value: f64 },
}

const EPS: f64 = 0.01;

fn lane(e: &Element) -> Option<&ShapeElement> {
    match e {
        Element::Shape(s)
            if s.shape == ShapeKind::Container
                && s.base.rotation == 0.
                && s.stencil.is_none()
                && s.outline.is_none() =>
        {
            Some(s)
        }
        _ => None,
    }
}

fn column<'a>(page: &'a Page, base: &ElementBase) -> Vec<&'a ElementBase> {
    let vertical = page
        .elements
        .iter()
        .find_map(|e| lane(e).filter(|s| s.base.id == base.id))
        .and_then(|s| s.vertical_lane);
    let mut rows: Vec<_> = page
        .elements
        .iter()
        .filter_map(lane)
        .filter(|s| s.vertical_lane == vertical)
        .map(|s| &s.base)
        .filter(|b| {
            b.layer_id == base.layer_id
                && (b.x - base.x).abs() < EPS
                && (b.width - base.width).abs() < EPS
        })
        .collect();
    rows.sort_by(|a, b| a.y.total_cmp(&b.y));
    let mut start = 0;
    for (i, pair) in rows.windows(2).enumerate() {
        if (pair[0].y + pair[0].height - pair[1].y).abs() > EPS {
            if pair[0].y >= base.y {
                return rows[start..=i].to_vec();
            }
            start = i + 1;
        }
    }
    rows[start..].to_vec()
}

fn belongs(e: &Element, area: Bounds, ids: &HashSet<&str>) -> bool {
    match e {
        Element::Connector(c) => {
            let inside = |end: &Endpoint| match end {
                Endpoint::Free { point } => area.contains_point(*point),
                Endpoint::Port { element_id, .. } => ids.contains(element_id.as_str()),
            };
            inside(&c.start) && inside(&c.end)
        }
        _ => ids.contains(e.base().id.as_str()),
    }
}

pub fn edit(page: &Page, selected: &[String], action: LaneAction) -> ops::ChangeSet {
    oriented(page, selected, action).unwrap_or_default()
}

// 每条分割线是一根无箭头直线，按比例钉住整列的首尾泳道。重排行高和宽度时跟随端点。
fn divider(page: &Page, rows: &[&ElementBase], at: Point) -> Option<ops::ChangeSet> {
    let top = *rows.first()?;
    let bottom = *rows.last()?;
    let x = at.x - top.x;
    if !x.is_finite()
        || x < 4.
        || x > top.width - 4.
        || !rows.iter().any(|r| element_bounds(r).contains_point(at))
        || rows
            .iter()
            .any(|r| r.locked || r.group_id.is_some() || r.protection.connect)
    {
        return None;
    }
    let top_point = Point::new(at.x, top.y);
    let bottom_point = Point::new(at.x, bottom.y + bottom.height);
    let endpoint = |b: &ElementBase, p| Endpoint::Port {
        element_id: b.id.clone(),
        port: PortRef::Ratio {
            point: ports::ratio_of(b, p),
        },
    };
    let start = endpoint(top, top_point);
    let end = endpoint(bottom, bottom_point);
    if page.elements.iter().any(|e| {
        matches!(e, Element::Connector(c) if c.lane_divider == Some(true)
            && c.start == start && c.end == end)
    }) {
        return None;
    }
    let mut base = ElementBase::new(0., 0., 0., 0.);
    base.layer_id = top.layer_id.clone();
    let line = Element::Connector(ConnectorElement {
        base,
        start,
        end,
        connector: ConnectorKind::Straight,
        style: LineStyle {
            end_arrow: Arrowhead::None,
            dash: DashStyle::Dash,
            ..LineStyle::default()
        },
        waypoints: vec![],
        samples: vec![],
        text: None,
        avoid: false,
        added: Some(ops::next_connector_order(page)),
        lane_divider: Some(true),
        topic_relation: None,
        detached_dirs: None,
        parallel: None,
        flow_animation: None,
    });
    let mut after = page.elements.clone();
    let last = after
        .iter()
        .rposition(|e| rows.iter().any(|r| r.id == e.base().id))?;
    after.insert(last + 1, line);
    Some(ops::diff_elements(&page.id, &page.elements, &after))
}

fn spans(e: &Element, rows: &[&ElementBase]) -> bool {
    let Element::Connector(c) = e else {
        return false;
    };
    c.lane_divider == Some(true)
        && matches!(&c.start, Endpoint::Port{element_id,..} if element_id==&rows[0].id)
        && matches!(&c.end, Endpoint::Port{element_id,..} if element_id==&rows[rows.len()-1].id)
}

fn plan(page: &Page, selected: &[String], action: LaneAction) -> Option<ops::ChangeSet> {
    let [id] = selected else { return None };
    let source = page.elements.iter().find(|e| e.base().id == *id)?;
    let row = lane(source)?;
    let b = &row.base;
    if layers::is_locked(page, source) || layers::is_hidden(page, source) || b.group_id.is_some() {
        return None;
    }
    let rows = column(page, b);
    if matches!(action, LaneAction::Transpose) {
        return turn(page, &rows, row.vertical_lane == Some(true));
    }
    if let LaneAction::Divider { at } = action {
        return divider(page, &rows, at);
    }
    if matches!(action, LaneAction::Absorb) {
        return absorb(page, &rows, b);
    }
    let eligible = |e: &Element| e.base().layer_id == b.layer_id;
    let mut after = page.clone();
    if let LaneAction::Width { value } = action {
        if !(40.0..=10000.).contains(&value) {
            return None;
        }
        let in_column = |base: &ElementBase| rows.iter().any(|r| r.id == base.id);
        if value < b.width
            && page.elements.iter().any(|e| {
                let bounds = element_bounds(e.base());
                eligible(e)
                    && !matches!(e, Element::Connector(_))
                    && !in_column(e.base())
                    && bounds.max_x > b.x + value + EPS
                    && rows
                        .iter()
                        .any(|r| element_bounds(r).expand(EPS).contains(bounds))
            })
        {
            return None;
        }
        for e in &mut after.elements {
            if in_column(e.base()) {
                let Element::Shape(s) = e else { return None };
                if s.base.group_id.is_some()
                    || s.base.locked
                    || s.base.protection.width
                    || s.base.protection.aspect
                {
                    return None;
                }
                s.base.width = value;
            }
        }
        return Some(ops::diff_elements(
            &page.id,
            &page.elements,
            &after.elements,
        ));
    }
    let area = element_bounds(b).expand(EPS);
    let mut below = area;
    below.min_y = b.y + b.height - EPS;
    let last = rows.last()?;
    below.max_y = last.y + last.height + EPS;
    let within = |rect: Bounds| {
        page.elements
            .iter()
            .filter(|e| {
                eligible(e)
                    && !matches!(e, Element::Connector(_))
                    && rect.contains(element_bounds(e.base()))
            })
            .map(|e| e.base().id.as_str())
            .collect::<HashSet<_>>()
    };
    let inside = within(area);
    let lower = within(below);
    let resize = matches!(action, LaneAction::Height { .. });
    let dy = match action {
        LaneAction::Height { value } => {
            if !(24.0..=10000.).contains(&value) || b.protection.height || b.protection.aspect {
                return None;
            }
            value - b.height
        }
        _ => b.height,
    };
    if dy.abs() < EPS {
        return None;
    }
    let mut originals = vec![source.clone()];
    let mut groups = HashMap::new();
    for (e, target) in page.elements.iter().zip(after.elements.iter_mut()) {
        if spans(e, &rows) {
            continue;
        }
        let active = eligible(e);
        let in_row = active && belongs(e, area, &inside);
        let down = active && belongs(e, below, &lower);
        // 不拆散跨行或跨层的组。
        if let Some(group) = &e.base().group_id {
            let region = (in_row, down);
            if groups
                .insert(group, region)
                .is_some_and(|old| old != region)
            {
                return None;
            }
        }
        if e.base().id == *id {
            if let Element::Shape(s) = target {
                if resize {
                    s.base.height += dy;
                }
            }
            continue;
        }
        if in_row && matches!(action, LaneAction::Duplicate) {
            if e.base().locked {
                return None;
            }
            originals.push(e.clone());
        }
        if !down && !(in_row && resize) {
            continue;
        }
        let p = &e.base().protection;
        if e.base().locked || p.y || matches!(e,Element::Connector(_) if p.start||p.end) {
            return None;
        }
        // 任务位于标题带以下的正文区，按正文中心的位移移动，不拉伸任务。
        *target = ops::move_element(
            e,
            0.,
            if down {
                dy
            } else if row.vertical_lane == Some(true) {
                dy * 0.5
            } else {
                dy * 0.575
            },
        );
        if in_row && dy < 0. && !matches!(target, Element::Connector(_)) {
            let rect = element_bounds(target.base());
            if rect.min_y
                < b.y
                    + (b.height + dy)
                        * if row.vertical_lane == Some(true) {
                            0.
                        } else {
                            0.15
                        }
                    - EPS
                || rect.max_y > b.y + b.height + dy + EPS
            {
                return None;
            }
        }
    }
    if !resize {
        let copies = if matches!(action, LaneAction::Add) {
            let mut blank = row.clone();
            blank.base = ElementBase::new(b.x, b.y + dy, b.width, b.height);
            blank.base.layer_id = b.layer_id.clone();
            if let Some(text) = &mut blank.text {
                text.content.clear()
            }
            vec![Element::Shape(blank)]
        } else {
            ops::clone_elements(page, &originals, 0., dy)
        };
        if last.id == b.id {
            for e in &mut after.elements {
                if !spans(e, &rows) {
                    continue;
                }
                let Element::Connector(c) = e else {
                    return None;
                };
                if c.base.locked
                    || c.base.protection.end
                    || b.protection.connect
                    || c.base.layer_id != b.layer_id
                {
                    return None;
                }
                if let Endpoint::Port { element_id, .. } = &mut c.end {
                    *element_id = copies[0].base().id.clone();
                }
            }
        }
        let added = ops::insert_elements(&after, &copies);
        ops::apply_elements(&mut after.elements, &added.elements);
        // 新框紧邻原框放在背景层次，原有的跨行连线不能被不透明的泳道挡住。
        let index = after.elements.iter().position(|e| e.base().id == *id)?;
        let inserted = after
            .elements
            .iter()
            .position(|e| e.base().id == copies[0].base().id)?;
        let frame = after.elements.remove(inserted);
        after.elements.insert(index + 1, frame);
    }
    Some(ops::diff_elements(
        &page.id,
        &page.elements,
        &after.elements,
    ))
}

// 交换两轴后复用水平泳道的插入、缩放、分割线和保护判断。只对变更项还原坐标。
fn swap_axes(e: &mut Element) {
    let b = super::protection::base_mut(e);
    std::mem::swap(&mut b.x, &mut b.y);
    std::mem::swap(&mut b.width, &mut b.height);
    std::mem::swap(&mut b.protection.width, &mut b.protection.height);
    std::mem::swap(&mut b.protection.x, &mut b.protection.y);
    if let Element::Connector(c) = e {
        for pt in c.waypoints.iter_mut().chain(&mut c.samples) {
            std::mem::swap(&mut pt.x, &mut pt.y);
        }
        for end in [&mut c.start, &mut c.end] {
            if let Endpoint::Free { point }
            | Endpoint::Port {
                port: PortRef::Ratio { point },
                ..
            } = end
            {
                std::mem::swap(&mut point.x, &mut point.y);
            }
        }
    }
}

fn oriented(page: &Page, selected: &[String], action: LaneAction) -> Option<ops::ChangeSet> {
    let [id] = selected else { return None };
    let row = lane(page.elements.iter().find(|e| e.base().id == *id)?)?;
    if row.vertical_lane != Some(true) {
        return plan(page, selected, action);
    }
    let mut local = page.clone();
    for e in &mut local.elements {
        swap_axes(e);
    }
    let action = match action {
        LaneAction::Divider { at } => LaneAction::Divider {
            at: Point::new(at.y, at.x),
        },
        LaneAction::Height { value } => LaneAction::Width { value },
        LaneAction::Width { value } => LaneAction::Height { value },
        rest => rest,
    };
    let mut changes = plan(&local, selected, action)?;
    for edit in &mut changes.elements {
        for e in edit.before.iter_mut().chain(&mut edit.after) {
            swap_axes(e);
        }
    }
    Some(changes)
}

// 去掉分隔相邻泳道的框，保留流程成员、跨泳道连线和 z 序。首尾分割线仍然钉住整个泳道组。
fn absorb(page: &Page, rows: &[&ElementBase], b: &ElementBase) -> Option<ops::ChangeSet> {
    let index = rows.iter().position(|r| r.id == b.id)?;
    let neighbor = *rows.get(if index == 0 { 1 } else { index - 1 })?;
    if b.protection.delete
        || neighbor.locked
        || neighbor.group_id.is_some()
        || neighbor.protection.height
        || neighbor.protection.aspect
        || (index == 0 && neighbor.protection.y)
    {
        return None;
    }
    let mut after = page.elements.clone();
    after.retain(|e| e.base().id != b.id);
    for e in &mut after {
        if e.base().id == neighbor.id {
            let n = super::protection::base_mut(e);
            n.y = n.y.min(b.y);
            n.height += b.height;
        }
        if let Element::Connector(c) = e {
            for (end, protected) in [
                (&mut c.start, c.base.protection.start),
                (&mut c.end, c.base.protection.end),
            ] {
                if let Endpoint::Port { element_id, port } = end {
                    if element_id == &b.id {
                        if c.base.locked
                            || protected
                            || neighbor.protection.connect
                            || layers::layer_locked(page, c.base.layer_id.as_deref())
                        {
                            return None;
                        }
                        *element_id = neighbor.id.clone();
                        if c.lane_divider != Some(true) {
                            *port = PortRef::Auto;
                        }
                    }
                }
            }
        }
    }
    Some(ops::diff_elements(&page.id, &page.elements, &after))
}

fn turn(page: &Page, rows: &[&ElementBase], vertical: bool) -> Option<ops::ChangeSet> {
    let first = *rows.first()?;
    let last = *rows.last()?;
    let area = element_bounds(first)
        .union(element_bounds(last))
        .expand(EPS);
    let ids: HashSet<_> = page
        .elements
        .iter()
        .filter(|e| {
            e.base().layer_id == first.layer_id
                && !matches!(e, Element::Connector(_))
                && area.contains(element_bounds(e.base()))
        })
        .map(|e| e.base().id.as_str())
        .collect();
    let is_lane = |id: &str| rows.iter().any(|r| r.id == id);
    let mut after = page.elements.clone();
    // 长边换轴后为顶部标题带留空，正文按原尺寸放置。逆向切换减回同一段偏移。
    let length = if vertical {
        first.width * 0.85
    } else {
        first.width / 0.85
    };
    let lead = if vertical {
        -first.width * 0.15
    } else {
        length * 0.15
    };
    let shift = |p: Point| {
        let band = rows
            .iter()
            .find(|r| p.y >= r.y - EPS && p.y <= r.y + r.height + EPS);
        let side = band.map_or(0., |r| r.height * if vertical { 0.075 } else { -0.075 });
        Point::new(
            first.y + p.x - first.x + lead,
            first.x + p.y - first.y + side,
        )
    };
    let mut groups = HashMap::new();
    let mut changed = HashSet::new();
    for e in &mut after {
        let b = e.base();
        let inside = b.layer_id == first.layer_id && belongs(e, area, &ids);
        if let Some(group) = &b.group_id {
            if groups
                .insert(group.clone(), inside)
                .is_some_and(|old| old != inside)
            {
                return None;
            }
        }
        if !inside {
            continue;
        }
        changed.insert(b.id.clone());
        let p = &b.protection;
        if b.locked || p.x || p.y || layers::is_hidden(page, e) {
            return None;
        }
        if let Element::Connector(c) = e {
            if c.base.protection.start || c.base.protection.end {
                return None;
            }
            if c.lane_divider == Some(true) {
                continue;
            }
            for pt in c.waypoints.iter_mut().chain(&mut c.samples) {
                *pt = shift(*pt);
            }
            for end in [&mut c.start, &mut c.end] {
                match end {
                    Endpoint::Free { point } => *point = shift(*point),
                    Endpoint::Port {
                        port: PortRef::Index { index },
                        element_id,
                    } if !is_lane(element_id) && *index < 4 => {
                        *index = 3 - *index;
                    }
                    _ => {}
                }
            }
            continue;
        }
        if is_lane(&b.id) {
            if p.width || p.height || p.aspect || b.group_id.is_some() {
                return None;
            }
            let Element::Shape(s) = e else { return None };
            s.base.x = first.y;
            s.base.y = first.x + (s.base.y - first.y);
            s.base.width = length;
            s.vertical_lane = (!vertical).then_some(true);
        } else {
            let pos = Point::new(b.x + b.width / 2., b.y + b.height / 2.);
            let next = shift(pos);
            let base = super::protection::base_mut(e);
            base.x = next.x - base.height / 2.;
            base.y = next.y - base.width / 2.;
            std::mem::swap(&mut base.width, &mut base.height);
        }
    }
    for e in &mut after {
        if changed.contains(&e.base().id) {
            let protection = e.base().protection;
            swap_axes(e);
            super::protection::base_mut(e).protection = protection;
        }
    }
    Some(ops::diff_elements(&page.id, &page.elements, &after))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;
    #[test]
    fn switching_columns_back_preserves_members_ports_and_titles() {
        for name in ["purchase", "invoice"] {
            let mut doc = templates::document_of(name).unwrap();
            let initial = doc.pages[0].elements.clone();
            let id = initial.iter().find_map(lane).unwrap().base.id.clone();
            let switch = |page: &Page| edit(page, std::slice::from_ref(&id), LaneAction::Transpose);
            switch(&doc.pages[0]).apply(&mut doc).unwrap();
            let columns = doc.pages[0]
                .elements
                .iter()
                .filter_map(lane)
                .collect::<Vec<_>>();
            assert!(columns.len() >= 3);
            assert!(columns.iter().all(|s| s.vertical_lane == Some(true)));
            assert!((columns[0].base.x + columns[0].base.width - columns[1].base.x).abs() < EPS);
            let prior = &columns[0].base;
            let area = element_bounds(prior);
            let mut vertical = doc.clone();
            for action in [
                LaneAction::Divider { at: area.center() },
                LaneAction::Duplicate,
                LaneAction::Add,
                LaneAction::Width {
                    value: prior.width + 20.,
                },
                LaneAction::Absorb,
            ] {
                let change = edit(&vertical.pages[0], std::slice::from_ref(&id), action);
                assert!(!change.is_empty(), "{name} {action:?}");
                change.apply(&mut vertical).unwrap();
                let items = &vertical.pages[0].elements;
                let line = items
                    .iter()
                    .find_map(|e| match e {
                        Element::Connector(c) if c.lane_divider == Some(true) => Some(c),
                        _ => None,
                    })
                    .unwrap();
                let (start, end, _, _) = crate::engine::render::connector_ends(items, line);
                assert!((start.y - end.y).abs() < EPS && end.x > start.x);
            }
            switch(&doc.pages[0]).apply(&mut doc).unwrap();
            assert_eq!(initial.len(), doc.pages[0].elements.len());
            for (old, new) in initial.iter().zip(&doc.pages[0].elements) {
                let a = old.base();
                let b = new.base();
                assert_eq!(a.id, b.id);
                for (x, y) in [
                    (a.x, b.x),
                    (a.y, b.y),
                    (a.width, b.width),
                    (a.height, b.height),
                ] {
                    assert!((x - y).abs() < EPS, "{name} {a:?} {b:?}");
                }
                if let (Element::Connector(x), Element::Connector(y)) = (old, new) {
                    assert_eq!(x.start, y.start);
                    assert_eq!(x.end, y.end);
                }
            }
        }
    }

    #[test]
    fn divider_tracks_append_copy_and_resize_without_duplicating() {
        let mut doc = templates::document_of("purchase").unwrap();
        let row = doc.pages[0]
            .elements
            .iter()
            .find_map(lane)
            .unwrap()
            .base
            .clone();
        let point = Point::new(row.x + row.width * 0.6, row.y + 4.);
        let divide = |p: &Page, point| {
            edit(
                p,
                std::slice::from_ref(&row.id),
                LaneAction::Divider { at: point },
            )
        };
        assert!(divide(&doc.pages[0], Point::new(row.x, point.y)).is_empty());
        divide(&doc.pages[0], point).apply(&mut doc).unwrap();
        assert!(divide(&doc.pages[0], point).is_empty());
        for action in [
            LaneAction::Duplicate,
            LaneAction::Add,
            LaneAction::Width {
                value: row.width + 80.,
            },
        ] {
            let page = &doc.pages[0];
            let rows = column(page, &row);
            let id = rows.last().unwrap().id.clone();
            let change = edit(page, &[id], action);
            assert!(!change.is_empty());
            change.apply(&mut doc).unwrap();
            let page = &doc.pages[0];
            let first = page.elements.iter().find_map(lane).unwrap();
            let rows = column(page, &first.base);
            let lines: Vec<_> = page.elements.iter().filter(|e| spans(e, &rows)).collect();
            assert_eq!(lines.len(), 1);
            let Element::Connector(c) = lines[0] else {
                unreachable!()
            };
            let (a, b, _, _) = crate::engine::render::connector_ends(&page.elements, c);
            let last = rows.last().unwrap();
            assert!((a.x - (first.base.x + first.base.width * 0.6)).abs() < EPS);
            assert!((a.x - b.x).abs() < EPS && (b.y - last.y - last.height).abs() < EPS);
        }
    }
    #[test]
    fn duplicate_preserves_internal_links_and_undo() {
        for template in ["purchase", "invoice"] {
            let mut doc = templates::document_of(template).unwrap();
            let before = doc.clone();
            let page = &before.pages[0];
            let row = &page.elements.iter().find_map(lane).unwrap().base;
            let edit = edit(page, std::slice::from_ref(&row.id), LaneAction::Duplicate);
            edit.apply(&mut doc).unwrap();
            let after = &doc.pages[0];
            let copies: Vec<_> = after
                .elements
                .iter()
                .filter(|e| !page.elements.iter().any(|old| old.base().id == e.base().id))
                .collect();
            assert_eq!(copies[0].base().y, row.y + row.height);
            let mut lines = 0;
            for e in &copies {
                if let Element::Connector(c) = e {
                    lines += 1;
                    for end in [&c.start, &c.end] {
                        let Endpoint::Port { element_id, .. } = end else {
                            panic!()
                        };
                        assert!(copies.iter().any(|e| e.base().id == *element_id));
                    }
                }
            }
            assert_eq!(lines, 1);
            for old in &page.elements {
                let new = after
                    .elements
                    .iter()
                    .find(|e| e.base().id == old.base().id)
                    .unwrap();
                if old.base().y >= row.y + row.height - EPS && !matches!(old, Element::Connector(_))
                {
                    assert_eq!(new.base().y, old.base().y + row.height);
                }
            }
            edit.invert().apply(&mut doc).unwrap();
            assert_eq!(doc, before);
        }
    }

    #[test]
    fn protected_content_blocks_shift_and_other_layers_stay_put() {
        let mut doc = templates::document_of("purchase").unwrap();
        let page = &mut doc.pages[0];
        let row = page.elements.iter().find_map(lane).unwrap().base.clone();
        let selected = [row.id];
        let mut shape = page
            .elements
            .iter()
            .filter_map(lane)
            .nth(1)
            .unwrap()
            .clone();
        shape.base.id = "other".into();
        shape.base.protection.y = true;
        page.elements.push(Element::Shape(shape.clone()));
        assert!(edit(page, &selected, LaneAction::Add).is_empty());
        shape.base.layer_id = Some("background".into());
        *page.elements.last_mut().unwrap() = Element::Shape(shape.clone());
        assert!(!edit(page, &selected, LaneAction::Add).is_empty());
        let change = edit(
            page,
            &selected,
            LaneAction::Height {
                value: row.height + 30.,
            },
        );
        change.apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0].elements.last(), Some(&Element::Shape(shape)));
        change.invert().apply(&mut doc).unwrap();
        let width = edit(
            &doc.pages[0],
            &selected,
            LaneAction::Width {
                value: row.width + 50.,
            },
        );
        assert_eq!(width.elements.len(), 4);
    }
}
