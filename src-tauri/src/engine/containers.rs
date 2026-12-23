//! 显式的容器归属。几何只在用户要求绑定时取一次，平移只读父子关系。
use super::{
    dto::ArrangeAction,
    geom::element_bounds,
    layers,
    model::{Element, Endpoint, Page, ShapeKind},
    ops,
    protection::base_mut,
};
use crate::error::AppResult;
use std::collections::{HashMap, HashSet};

fn frame(e: &Element) -> bool {
    matches!(e, Element::Shape(s) if s.shape == ShapeKind::Container
        && s.vertical_lane.is_none() && s.stencil.is_none() && s.outline.is_none())
}

fn eligible(page: &Page, e: &Element) -> bool {
    let b = e.base();
    b.group_id.is_none()
        && !b.protection.select
        && !b.protection.x
        && !b.protection.y
        && b.timeline.is_none()
        && !layers::is_hidden(page, e)
        && !layers::is_locked(page, e)
        && match e {
            Element::Connector(_) => false,
            Element::Shape(s) => {
                s.part.is_none()
                    && s.table_cell.is_none()
                    && s.smart.is_none()
                    && s.task.is_none()
                    && s.gantt_header.is_none()
                    && s.vertical_lane.is_none()
                    && (s.shape != ShapeKind::Container || frame(e))
            }
            _ => true,
        }
}

fn direct(parent: &Element, item: &Element) -> bool {
    item.base().container_id.as_ref() == Some(&parent.base().id)
        && item.base().layer_id == parent.base().layer_id
}

pub(crate) fn options(page: &Page, selected: &[&Element]) -> (Option<u32>, Option<bool>) {
    let [e] = selected else { return (None, None) };
    let detach = (e.base().container_id.is_some()
        && e.base().group_id.is_none()
        && !layers::is_locked(page, e)
        && !layers::is_hidden(page, e))
    .then_some(true);
    if !frame(e) || !eligible(page, e) || e.base().rotation != 0. {
        return (None, detach);
    }
    let count = page
        .elements
        .iter()
        .filter(|item| direct(e, item) && eligible(page, item))
        .count();
    (Some(count as u32), detach)
}

pub(crate) fn edit(
    page: &Page,
    ids: &[String],
    action: &ArrangeAction,
) -> AppResult<ops::ChangeSet> {
    let empty = || Ok(ops::ChangeSet::default());
    let [id] = ids else { return empty() };
    let Some(root) = page.elements.iter().find(|e| &e.base().id == id) else {
        return empty();
    };
    let (count, detach) = options(page, &[root]);
    if matches!(action, ArrangeAction::DetachMember) && detach.is_some() {
        let mut copy = root.clone();
        base_mut(&mut copy).container_id = None;
        return ops::update_elements(page, &[copy]);
    }
    if count.is_none() {
        return empty();
    }
    let mut updates = vec![];
    if matches!(action, ArrangeAction::ReleaseContents) {
        for e in page
            .elements
            .iter()
            .filter(|e| direct(root, e) && eligible(page, e))
        {
            let mut copy = e.clone();
            base_mut(&mut copy).container_id = None;
            updates.push(copy);
        }
    } else if matches!(action, ArrangeAction::BindContents) {
        // 父框缩小、子框移出再覆盖父框时，不能反向收纳祖先。
        let parents: HashMap<_, _> = page
            .elements
            .iter()
            .filter_map(|e| Some((&e.base().id, e.base().container_id.as_ref()?)))
            .collect();
        let mut ancestors = HashSet::from([id]);
        let mut current = id;
        while let Some(parent) = parents.get(current) {
            if !ancestors.insert(*parent) {
                return empty();
            }
            current = parent;
        }
        let bounds = element_bounds(root.base());
        let inside: Vec<_> = page
            .elements
            .iter()
            .filter_map(|e| {
                let b = e.base();
                if b.layer_id != root.base().layer_id
                    || ancestors.contains(&b.id)
                    || !eligible(page, e)
                    || b.container_id
                        .as_ref()
                        .is_some_and(|p| !ancestors.contains(p))
                {
                    return None;
                }
                let rect = element_bounds(b);
                (rect != bounds && bounds.contains(rect)).then_some((e, rect))
            })
            .collect();
        let mut frames: Vec<_> = inside
            .iter()
            .filter(|(e, _)| frame(e) && e.base().rotation == 0.)
            .collect();
        frames.sort_by(|(_, a), (_, b)| {
            (a.width() * a.height()).total_cmp(&(b.width() * b.height()))
        });
        for &(e, rect) in &inside {
            let owner = frames
                .iter()
                .find(|(_, b)| *b != rect && b.contains(rect))
                .map_or(id, |(outer, _)| &outer.base().id);
            if e.base().container_id.as_ref() != Some(owner) {
                let mut copy = e.clone();
                base_mut(&mut copy).container_id = Some(owner.clone());
                updates.push(copy);
            }
        }
    }
    ops::update_elements(page, &updates)
}

/// 仅在平移和复制时展开。保持页内顺序，选中父子时每个元素只出现一次。
pub(crate) fn with_contents(page: &Page, selected: Vec<Element>) -> Vec<Element> {
    let mut queue: Vec<_> = selected
        .iter()
        .filter(|e| frame(e) && eligible(page, e))
        .collect();
    if queue.is_empty() {
        return selected;
    }
    let mut children: HashMap<&str, Vec<&Element>> = HashMap::new();
    for e in &page.elements {
        if let Some(parent) = e.base().container_id.as_deref() {
            children.entry(parent).or_default().push(e);
        }
    }
    let mut ids: HashSet<_> = selected.iter().map(|e| e.base().id.as_str()).collect();
    let mut bound = HashMap::new();
    while let Some(parent) = queue.pop() {
        for child in children
            .remove(parent.base().id.as_str())
            .unwrap_or_default()
        {
            if !direct(parent, child) || !eligible(page, child) {
                continue;
            }
            bound.insert(parent.base().id.as_str(), &parent.base().layer_id);
            bound.insert(child.base().id.as_str(), &child.base().layer_id);
            if ids.insert(&child.base().id) && frame(child) {
                queue.push(child);
            }
        }
    }
    if bound.is_empty() {
        return selected;
    }
    page.elements
        .iter()
        .filter(|e| {
            if ids.contains(e.base().id.as_str()) {
                return true;
            }
            let Element::Connector(c) = e else {
                return false;
            };
            let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
                (&c.start, &c.end)
            else {
                return false;
            };
            bound.get(a.as_str()).copied() == Some(&c.base.layer_id)
                && bound.get(b.as_str()).copied() == Some(&c.base.layer_id)
                && c.lane_divider != Some(true)
                && c.topic_relation != Some(true)
                && c.base.group_id.is_none()
                && c.base.protection.is_empty()
                && !layers::is_hidden(page, e)
                && !layers::is_locked(page, e)
        })
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Document, PageSize, ShapeElement};

    fn sample() -> Document {
        let mut doc = Document::new("绑定容器", PageSize::A4_LANDSCAPE);
        let shape = |id: &str, kind, x, size| {
            let mut s = ShapeElement::new(x, x, size, size, kind);
            s.base.id = id.to_owned();
            Element::Shape(s)
        };
        doc.pages[0].elements = vec![
            shape("outer", ShapeKind::Container, 0., 400.),
            shape("inner", ShapeKind::Container, 100., 220.),
            shape("node", ShapeKind::Rectangle, 160., 60.),
            shape("peer", ShapeKind::Rectangle, 32., 40.),
            shape("outside", ShapeKind::Rectangle, 390., 40.),
        ];
        doc
    }

    fn bind(doc: &mut Document) {
        let change = edit(
            &doc.pages[0],
            &["outer".into()],
            &ArrangeAction::BindContents,
        )
        .unwrap();
        change.apply(doc).unwrap();
    }

    #[test]
    fn nested_members_keep_their_identity_after_moving_and_copying() {
        let mut doc = sample();
        let before = doc.pages[0].clone();
        bind(&mut doc);
        let page = &mut doc.pages[0];
        let e = &mut page.elements;
        assert_eq!(e[1].base().container_id.as_deref(), Some("outer"));
        assert_eq!(e[2].base().container_id.as_deref(), Some("inner"));
        assert_eq!(e[3].base().container_id.as_deref(), Some("outer"));
        assert_eq!(e[4].base().container_id, None);
        base_mut(&mut e[2]).x = 610.;
        let items = with_contents(page, page.elements[..2].to_vec());
        assert_eq!(items.len(), 4);
        let copies = ops::clone_elements(page, &items, 10., 15.);
        assert_eq!(
            copies[1].base().container_id.as_ref(),
            Some(&copies[0].base().id)
        );
        assert_eq!(
            copies[2].base().container_id.as_ref(),
            Some(&copies[1].base().id)
        );
        assert_eq!(
            ops::clone_elements(page, &items[2..3], 0., 0.)[0]
                .base()
                .container_id,
            None
        );
        assert_eq!(
            with_contents(&before, vec![before.elements[0].clone()]).len(),
            1
        );
    }

    #[test]
    fn release_detach_and_deletion_are_reversible() {
        let mut doc = sample();
        bind(&mut doc);
        let page = doc.pages[0].clone();
        let release = edit(&page, &["outer".into()], &ArrangeAction::ReleaseContents).unwrap();
        release.apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0].elements[1].base().container_id, None);
        assert_eq!(
            doc.pages[0].elements[2].base().container_id.as_deref(),
            Some("inner")
        );
        release.invert().apply(&mut doc).unwrap();
        let detach = edit(&page, &["node".into()], &ArrangeAction::DetachMember).unwrap();
        detach.apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0].elements[2].base().container_id, None);
        detach.invert().apply(&mut doc).unwrap();
        let delete = ops::delete_elements(&page, &["outer", "inner"]).unwrap();
        delete.apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0].elements.len(), 3);
        assert!(doc.pages[0]
            .elements
            .iter()
            .all(|e| e.base().container_id.is_none()));
        delete.invert().apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0], page);
    }

    #[test]
    fn excludes_protected_members_and_never_reverses_ancestry() {
        let mut doc = sample();
        let e = &mut doc.pages[0].elements;
        base_mut(&mut e[3]).protection.x = true;
        bind(&mut doc);
        let page = &mut doc.pages[0];
        assert!(page.elements[3].base().container_id.is_none());
        let inner = base_mut(&mut page.elements[1]);
        inner.x = -20.;
        inner.y = -20.;
        inner.width = 500.;
        inner.height = 500.;
        let change = edit(page, &["inner".into()], &ArrangeAction::BindContents).unwrap();
        assert!(!change.elements.iter().any(|delta| delta.id == "outer"));
        base_mut(&mut page.elements[1]).locked = true;
        assert_eq!(with_contents(page, vec![page.elements[0].clone()]).len(), 1);
        base_mut(&mut page.elements[1]).locked = false;
        base_mut(&mut page.elements[1]).layer_id = Some("other".into());
        assert_eq!(with_contents(page, vec![page.elements[0].clone()]).len(), 1);
    }
}
