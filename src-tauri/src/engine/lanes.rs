//! 水平泳道按同层、同列、边界相接识别。复制只重建行内连线，跨行连线保持原来的引用。
use super::geom::{element_bounds, Bounds};
use super::model::{Element, ElementBase, Endpoint, Page, ShapeElement};
use super::{layers, ops, shapes::ShapeKind};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize, ts_rs::TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/LaneAction.ts")]
pub enum LaneAction {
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
    let mut rows: Vec<_> = page
        .elements
        .iter()
        .filter_map(lane)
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
    plan(page, selected, action).unwrap_or_default()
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
        *target = ops::move_element(e, 0., if down { dy } else { dy * 0.575 });
        if in_row && dy < 0. && !matches!(target, Element::Connector(_)) {
            let rect = element_bounds(target.base());
            if rect.min_y < b.y + (b.height + dy) * 0.15 - EPS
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;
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
