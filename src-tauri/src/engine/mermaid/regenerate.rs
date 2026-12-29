//! 原文只保存在一个成员上。复制时来源随图元重新编号，不会借副本改到原图。
use crate::engine::{
    layers,
    model::{Document, Element, Endpoint, Page},
    ops,
    protection::base_mut,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/MermaidMember.ts")]
pub struct MermaidMember {
    pub owner: String,
    pub count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub code: Option<String>,
}

pub fn attach_source(elements: &mut [Element], code: String) {
    let Some(first) = elements.first() else {
        return;
    };
    let owner = first.base().id.clone();
    let count = elements.len();
    let mut code = Some(code);
    for e in elements {
        base_mut(e).mermaid = Some(Box::new(MermaidMember {
            owner: owner.clone(),
            count,
            code: code.take(),
        }));
    }
}

fn member(e: &Element, owner: &str) -> bool {
    e.base().mermaid.as_ref().is_some_and(|m| m.owner == owner)
}

pub fn selected_source(page: &Page, selected: &[&Element]) -> Option<(String, String)> {
    let owner = &selected.first()?.base().mermaid.as_ref()?.owner;
    if !selected.iter().all(|e| member(e, owner)) {
        return None;
    }
    let anchor = page
        .elements
        .iter()
        .find(|e| e.base().id == *owner && member(e, owner) && !layers::is_hidden(page, e))?;
    let code = anchor.base().mermaid.as_ref()?.code.as_ref()?;
    (code.len() <= super::MAX_CODE_BYTES).then(|| (owner.clone(), code.clone()))
}

fn has_extra_data(e: &Element) -> bool {
    match e {
        Element::Image(_) => true,
        Element::Shape(s) => {
            s.sheet_formulas.is_some()
                || s.smart.is_some()
                || s.part.is_some()
                || s.task.is_some()
                || s.table_cell.is_some()
                || s.data_rule.is_some()
                || s.photo.is_some()
                || !s.ports.is_empty()
        }
        _ => false,
    }
}

pub fn regenerate(
    doc: &Document,
    page: &Page,
    selection: &[String],
    owner: &str,
    new: &[Element],
) -> Option<(ops::ChangeSet, Vec<String>)> {
    let old: Vec<_> = page
        .elements
        .iter()
        .filter(|e| member(e, owner))
        .cloned()
        .collect();
    let anchor = old.iter().find(|e| e.base().id == owner)?;
    let origin = anchor.base().mermaid.as_ref()?;
    let ids: HashSet<_> = old.iter().map(|e| e.base().id.as_str()).collect();
    if selection.is_empty()
        || !selection.iter().all(|id| ids.contains(id.as_str()))
        || origin.code.is_none()
        || ids.len() != origin.count
        || old.len() != origin.count
    {
        return None;
    }
    let layer = &anchor.base().layer_id;
    let groups: HashSet<_> = old
        .iter()
        .filter_map(|e| e.base().group_id.as_deref())
        .collect();
    let inside = |id: &str| ids.contains(id);
    let targets = |url: &str| {
        url.starts_with("#draw?page=")
            && url
                .split('&')
                .any(|arg| arg.strip_prefix("shape=").is_some_and(inside))
    };
    for p in &doc.pages {
        for e in &p.elements {
            let b = e.base();
            if b.link.as_ref().is_some_and(|l| {
                targets(&l.url) || l.links.iter().flatten().any(|entry| targets(&entry.url))
            }) {
                return None;
            }
            if p.id != page.id {
                continue;
            }
            let ours = inside(&b.id);
            if !ours && crate::engine::symbol_sheet::references(e, &ids) {
                return None;
            }
            if ours
                && (!layers::allows_edit(page, e)
                    || b.locked
                    || !b.protection.is_empty()
                    || b.layer_id != *layer
                    || b.attachments.is_some()
                    || b.note.is_some()
                    || b.note_content.is_some()
                    || b.link.is_some()
                    || b.properties.is_some()
                    || b.timeline.is_some()
                    || has_extra_data(e))
            {
                return None;
            }
            if !ours && b.group_id.as_deref().is_some_and(|g| groups.contains(g)) {
                return None;
            }
            if b.container_id
                .as_deref()
                .is_some_and(|id| inside(id) != ours)
            {
                return None;
            }
            if let Element::Connector(c) = e {
                for end in [&c.start, &c.end] {
                    if matches!(end,Endpoint::Port{element_id,..} if inside(element_id)!=ours) {
                        return None;
                    }
                }
            }
        }
    }
    let target = ops::elements_center(page, &old)?;
    let mut scratch = page.clone();
    scratch.elements = new.to_vec();
    let center = ops::elements_center(&scratch, new)?;
    let mut after = Vec::new();
    let mut inserted = false;
    for e in &page.elements {
        if !member(e, owner) {
            after.push(e.clone());
        } else if !inserted {
            inserted = true;
            for item in new {
                let mut moved =
                    ops::translate_element(item, target.x - center.x, target.y - center.y);
                base_mut(&mut moved).layer_id.clone_from(layer);
                after.push(moved);
            }
        }
    }
    Some((
        ops::diff_elements(&page.id, &page.elements, &after),
        new.iter().map(|e| e.base().id.clone()).collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{
        mermaid::{build, MermaidStyle},
        model::{ElementLink, PageSize},
        text::FakeMeasurer,
    };

    fn elements(code: &str) -> Vec<Element> {
        let mut graph = build(code, &FakeMeasurer, &MermaidStyle::default());
        assert!(graph.issues.is_empty());
        attach_source(&mut graph.elements, code.into());
        graph.elements
    }
    fn document() -> Document {
        let mut doc = Document::new(
            "source",
            PageSize {
                width: 840.,
                height: 600.,
            },
        );
        doc.pages[0].elements = elements("graph LR\nA-->B");
        doc
    }
    #[test]
    fn regenerating_a_complete_copy_leaves_the_original_alone() {
        let mut doc = document();
        let page = &mut doc.pages[0];
        let original = page.elements.clone();
        let copy = ops::clone_elements(page, &original, 230., 120.);
        let center = ops::elements_center(page, &copy[..2]).unwrap();
        page.elements.extend(copy.clone());
        let (owner, code) = selected_source(page, &[&copy[2]]).unwrap();
        assert_eq!(code, "graph LR\nA-->B");
        assert_eq!(owner, copy[0].base().id);
        assert!(selected_source(page, &[&original[1], &copy[0]]).is_none());
        let before = doc.clone();
        let new = elements("graph LR\nX-->Y-->Z");
        let (change, _) = regenerate(
            &doc,
            &doc.pages[0],
            &[copy[1].base().id.clone()],
            &owner,
            &new,
        )
        .unwrap();
        change.apply(&mut doc).unwrap();
        let page = &doc.pages[0];
        assert_eq!(&page.elements[..3], original.as_slice());
        assert_eq!(page.elements.len(), 8);
        assert_eq!(
            ops::elements_center(page, &page.elements[3..]).unwrap(),
            center
        );
        change.invert().apply(&mut doc).unwrap();
        assert_eq!(doc, before);
    }
    #[test]
    fn replacements_reject_missing_members_and_external_dependencies() {
        let base = document();
        let owner = base.pages[0].elements[0].base().id.clone();
        let new = elements("graph LR\nX-->Z");
        let blocked = |doc: &Document| {
            assert!(regenerate(
                doc,
                &doc.pages[0],
                std::slice::from_ref(&owner),
                &owner,
                &new
            )
            .is_none())
        };
        let mut doc = base.clone();
        doc.pages[0].elements.pop();
        blocked(&doc);
        let mut doc = base.clone();
        base_mut(&mut doc.pages[0].elements[1]).locked = true;
        blocked(&doc);
        let mut doc = base.clone();
        base_mut(&mut doc.pages[0].elements[1]).note = Some("保留".into());
        blocked(&doc);
        let mut doc = base.clone();
        let mut wire = doc.pages[0].elements[2].clone();
        base_mut(&mut wire).id = "outside".into();
        base_mut(&mut wire).mermaid = None;
        doc.pages[0].elements.push(wire);
        blocked(&doc);
        let mut doc = base.clone();
        let mut other = Page::new("links", doc.pages[0].size);
        other.elements = elements("graph TD\nJump");
        base_mut(&mut other.elements[0]).link = Some(ElementLink {
            link_click: None,
            url: format!("#draw?page={}&shape={owner}", doc.pages[0].id),
            links: None,
            actions: None,
        });
        doc.pages.push(other);
        blocked(&doc);
    }
}
