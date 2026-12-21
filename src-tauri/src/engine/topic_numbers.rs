//! 编号规则只存到所选主题。渲染时按当前分支关系和画布顺序生成前缀，原文不含编号。
use super::model::{Element, ListFormat, Page};
use super::{geom::element_center, layers, ops, tree::Tree};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use ts_rs::TS;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TopicFormat.ts")]
pub enum TopicFormat {
    Decimal,
    UpperAlpha,
    LowerAlpha,
    UpperRoman,
    LowerRoman,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TopicMark.ts")]
pub enum TopicMark {
    High,
    Medium,
    Low,
    Todo,
    Ongoing,
    Done,
    Star,
    Question,
}

impl TopicMark {
    pub fn prefix(self) -> &'static str {
        match self {
            Self::High => "❶ ",
            Self::Medium => "❷ ",
            Self::Low => "❸ ",
            Self::Todo => "□ ",
            Self::Ongoing => "◐ ",
            Self::Done => "✓ ",
            Self::Star => "★ ",
            Self::Question => "? ",
        }
    }
}

pub fn mark(page: &Page, ids: &[String], mark: Option<TopicMark>) -> Option<ops::ChangeSet> {
    let [id] = ids else { return None };
    let e = page.elements.iter().find(|e| &e.base().id == id)?;
    let Element::Shape(shape) = e else {
        return None;
    };
    if layers::is_hidden(page, e)
        || layers::is_locked(page, e)
        || shape.base.protection.text
        || shape.topic_mark == mark
    {
        return None;
    }
    let mut updated = shape.clone();
    updated.topic_mark = mark;
    ops::update_elements(page, &[Element::Shape(updated)]).ok()
}

/// `levels` 为 0 时对所有层编号。
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TopicNumbering.ts")]
pub struct TopicNumbering {
    pub format: TopicFormat,
    pub levels: u8,
}

impl TopicFormat {
    fn number(self, index: usize) -> String {
        let format = match self {
            Self::Decimal => ListFormat::Decimal,
            Self::UpperAlpha | Self::LowerAlpha => ListFormat::LowerAlpha,
            Self::UpperRoman | Self::LowerRoman => ListFormat::LowerRoman,
        };
        let marker = format.marker(index);
        let value = marker.trim_end_matches(". ");
        match self {
            Self::UpperAlpha | Self::UpperRoman => value.to_ascii_uppercase(),
            _ => value.to_owned(),
        }
    }
}

pub fn set(page: &Page, ids: &[String], rule: Option<TopicNumbering>) -> Option<ops::ChangeSet> {
    let [id] = ids else { return None };
    let source = page.elements.iter().find(|e| &e.base().id == id)?;
    if layers::is_hidden(page, source)
        || layers::is_locked(page, source)
        || source.base().protection.text
        || rule.is_some_and(|r| r.levels > 4)
    {
        return None;
    }
    let Element::Shape(mut updated) = source.clone() else {
        return None;
    };
    updated.numbering = rule;
    ops::update_elements(page, &[Element::Shape(updated)]).ok()
}

pub fn labels(page: &Page) -> HashMap<&str, String> {
    let mut queue = VecDeque::new();
    let mut seen = HashSet::new();
    for e in &page.elements {
        if let Element::Shape(s) = e {
            if let Some(rule) = s.numbering {
                if !layers::is_hidden(page, e) {
                    let id = s.base.id.as_str();
                    queue.push_back((id, rule, 0, String::new()));
                    seen.insert(id);
                }
            }
        }
    }
    let mut out = HashMap::new();
    if queue.is_empty() {
        return out;
    }
    let positions: HashMap<_, _> = page
        .elements
        .iter()
        .map(|e| (e.base().id.as_str(), element_center(e.base())))
        .collect();
    let mut tree = Tree::of(page, false);
    while let Some((id, rule, depth, prefix)) = queue.pop_front() {
        if rule.levels != 0 && depth >= usize::from(rule.levels) {
            continue;
        }
        let Some(mut children) = tree.children.remove(id) else {
            continue;
        };
        let center = positions[id];
        let horizontal_row = children.first().is_some_and(|first| {
            children
                .iter()
                .all(|id| (positions[id].y - positions[first].y).abs() < 1.)
        });
        children.sort_by(|a, b| {
            let (a, b) = (positions[a], positions[b]);
            if horizontal_row {
                return a.x.total_cmp(&b.x);
            }
            (a.x < center.x - 1.)
                .cmp(&(b.x < center.x - 1.))
                .then(a.y.total_cmp(&b.y))
                .then(a.x.total_cmp(&b.x))
        });
        for (i, child) in children.into_iter().enumerate() {
            if !seen.insert(child) {
                continue;
            }
            let part = rule.format.number(i + 1);
            // 过深的层级仅保留末级，避免异常输入产生无界的长前缀。
            let value = if prefix.is_empty() || prefix.len() > 64 {
                part
            } else {
                format!("{prefix}.{part}")
            };
            out.insert(child, format!("{value}. "));
            queue.push_back((child, rule, depth + 1, value));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;
    #[test]
    fn numbers_are_derived_and_reversible() {
        let mut doc = templates::document_of("mind_plan").unwrap();
        let original = doc.clone();
        let root = doc.pages[0].elements[0].base().id.clone();
        for levels in [1, 2, 0] {
            let change = set(
                &doc.pages[0],
                std::slice::from_ref(&root),
                Some(TopicNumbering {
                    format: TopicFormat::UpperRoman,
                    levels,
                }),
            )
            .unwrap();
            change.apply(&mut doc).unwrap();
            let page = &doc.pages[0];
            let numbers = labels(page);
            assert!(!numbers.contains_key(root.as_str()));
            assert!(numbers.values().any(|v| v == "I. "));
            assert_eq!(numbers.values().any(|v| v == "I.I. "), levels != 1);
            for (before, after) in original.pages[0]
                .elements
                .iter()
                .zip(&page.elements)
                .skip(1)
            {
                assert_eq!(before, after)
            }
            change.invert().apply(&mut doc).unwrap();
            assert_eq!(doc, original);
        }
    }
}
