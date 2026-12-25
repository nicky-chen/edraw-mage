//! 组织卡片批量更新。先对原页建立索引，整批验证成功后再产生一笔历史。
use super::{
    layers, layout,
    model::{Element, Page, TextProps},
    ops,
    shape_data::{self, NumberFormat, PropertyType, ShapeProperty},
    tree::{Tree, TreeScope},
};
use crate::error::{AppError, AppResult};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CardUpdate.ts")]
pub struct CardUpdate {
    pub key: String,
    pub title: Option<String>,
    pub fields: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CardPhoto.ts")]
pub struct CardPhoto {
    pub asset_id: String,
    pub width: u32,
    pub height: u32,
}

/// 换形后保留的照片引用只有在当前形状仍提供照片槽时才用于渲染和输出。
pub(crate) fn visible_photo(card: &super::model::ShapeElement) -> Option<&CardPhoto> {
    let photo = card.photo.as_deref()?;
    (photo.width > 0
        && photo.height > 0
        && (super::timeline::photo_slot(card)
            || super::shapes::Geometry::of(card).supports_photo()))
    .then_some(photo)
}

pub fn set_photo(
    page: &Page,
    selected: &[Element],
    id: &str,
    photo: Option<CardPhoto>,
) -> AppResult<ops::ChangeSet> {
    let [Element::Shape(card)] = selected else {
        return Ok(Default::default());
    };
    if card.base.id != id
        || card.base.protection.style
        || !(super::shapes::Geometry::of(card).supports_photo()
            || super::timeline::photo_slot(card))
    {
        return Ok(Default::default());
    }
    let mut card = card.clone();
    card.photo = photo.map(Box::new);
    ops::update_elements(page, &[Element::Shape(card)])
}

pub fn update(
    page: &Page,
    property: Option<&str>,
    rows: &[CardUpdate],
) -> AppResult<ops::ChangeSet> {
    let invalid = || AppError::InvalidInput("请检查匹配列、标题、卡片保护和形状属性".into());
    if rows.is_empty() || rows.len() > 5000 || property.is_some_and(|name| name.trim().is_empty()) {
        return Err(invalid());
    }
    let mut lookup = HashMap::new();
    for element in &page.elements {
        let Element::Shape(s) = element else { continue };
        if layers::is_hidden(page, element) {
            continue;
        }
        let value = if let Some(name) = property {
            s.base
                .properties
                .as_ref()
                .and_then(|list| list.iter().find(|f| f.name == name))
                .map(|f| f.value.as_str())
        } else {
            s.text.as_ref().map(|t| t.content.as_str())
        };
        if let Some(key) = value.map(str::trim).filter(|v| !v.is_empty()) {
            lookup
                .entry(key)
                .and_modify(|old| *old = None)
                .or_insert(Some((element, s)));
        }
    }
    let mut keys = HashSet::new();
    let mut changes = Vec::new();
    for row in rows {
        let key = row.key.trim();
        let &(e, s) = lookup
            .get(key)
            .and_then(Option::as_ref)
            .ok_or_else(invalid)?;
        if !keys.insert(key)
            || layers::is_locked(page, e)
            || s.base.protection.select
            || row.fields.len() > 128
        {
            return Err(invalid());
        }
        let mut card = s.clone();
        if let Some(title) = row.title.as_deref() {
            if s.base.protection.text || title.trim().is_empty() || title.len() > 4096 {
                return Err(invalid());
            }
            card.text
                .get_or_insert_with(|| TextProps::new("", Default::default()))
                .content = title.to_owned();
        }
        if !row.fields.is_empty() {
            let fields = card.base.properties.get_or_insert_with(Vec::new);
            let mut names = HashSet::new();
            for (name, value) in &row.fields {
                if !names.insert(name.to_lowercase()) {
                    return Err(invalid());
                }
                if let Some(field) = fields.iter_mut().find(|f| f.name == *name) {
                    field.value.clone_from(value);
                } else {
                    fields.push(ShapeProperty {
                        name: name.clone(),
                        value: value.clone(),
                        kind: PropertyType::Text,
                        prompt: String::new(),
                        choices: vec![],
                        format: NumberFormat::Decimal,
                        decimals: 0,
                        grouping: true,
                        unit: String::new(),
                        uppercase: None,
                    });
                }
            }
            shape_data::validate(fields)?;
        }
        if &card != s {
            changes.push(Element::Shape(card));
        }
    }
    ops::update_elements(page, &changes)
}

pub fn reflow(page: &Page, selected: &[String], right: bool) -> AppResult<ops::ChangeSet> {
    let [root] = selected else {
        return Ok(Default::default());
    };
    let tree = Tree::of(page, false);
    let branch = tree.related(root, TreeScope::Branch);
    if branch.len() < 2 {
        return Ok(Default::default());
    }
    let ids: Vec<_> = branch.into_iter().map(str::to_owned).collect();
    let mode = if right {
        layout::LayoutMode::TreeRight
    } else {
        layout::LayoutMode::TreeDown
    };
    layout::arrange(page, &ids, &layout::LayoutPlan { mode, gap: 16. })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;

    #[test]
    fn photos_respect_card_layout_and_protection() {
        use crate::engine::shapes::{Geometry, ShapeKind};
        let mut doc = templates::document_of("org_company").unwrap();
        let page = &mut doc.pages[0];
        let Element::Shape(card) = &mut page.elements[0] else {
            panic!()
        };
        let id = card.base.id.clone();
        let photo = CardPhoto {
            asset_id: "local".into(),
            width: 640,
            height: 320,
        };
        assert!(!Geometry::of(card).supports_photo());
        card.shape = ShapeKind::OrgCard;
        let (rect, _) = Geometry::of(card).photo_slot(100., 80., &photo).unwrap();
        assert!(rect.max_x < 32. && rect.min_x > 0.);
        assert!((rect.width() / rect.height() - 2.).abs() < 1e-8);
        card.shape = ShapeKind::OrgPortrait;
        let (rect, _) = Geometry::of(card).photo_slot(100., 80., &photo).unwrap();
        assert!(rect.max_y < 44. && rect.min_y > 0.);
        let change = set_photo(page, &page.elements[..1], &id, Some(photo.clone())).unwrap();
        assert_eq!(change.elements.len(), 1);
        assert!(
            set_photo(page, &page.elements[..1], "changed", Some(photo.clone()))
                .unwrap()
                .elements
                .is_empty()
        );
        let Element::Shape(card) = &mut page.elements[0] else {
            panic!()
        };
        card.base.protection.style = true;
        assert!(set_photo(page, &page.elements[..1], &id, Some(photo))
            .unwrap()
            .elements
            .is_empty());
    }

    fn row(key: &str, name: &str) -> CardUpdate {
        CardUpdate {
            key: key.into(),
            title: None,
            fields: vec![("姓名".into(), name.into())],
        }
    }
    #[test]
    fn imports_are_atomic_and_use_the_pre_change_index() {
        let mut doc = templates::document_of("org_company").unwrap();
        let before = doc.clone();
        let a = row("开发组", "甲");
        let b = row("测试组", "乙");
        let page = &doc.pages[0];
        assert!(update(page, None, &[a.clone(), row("不存在", "赵")]).is_err());
        assert!(update(page, None, &[a.clone(), a.clone()]).is_err());
        let mut duplicate = a.clone();
        duplicate.fields.push(("姓名".into(), "丙".into()));
        assert!(update(page, None, &[duplicate]).is_err());
        let first = update(page, None, &[a, b]).unwrap();
        assert_eq!(first.elements.len(), 2);
        first.apply(&mut doc).unwrap();
        let mut a = row("甲", "乙");
        a.title = Some("项目组".into());
        let second = update(&doc.pages[0], Some("姓名"), &[a, row("乙", "甲")]).unwrap();
        assert_eq!(second.elements.len(), 2);
        second.apply(&mut doc).unwrap();
        let page = &mut doc.pages[0];
        let item=page.elements.iter_mut().find(|e|matches!(e,Element::Shape(s) if s.text.as_ref().is_some_and(|t|t.content=="项目组"))).unwrap();
        let id = item.base().id.clone();
        super::super::protection::base_mut(item).locked = true;
        assert!(update(page, None, &[row("测试组", "丁"), row("项目组", "庚")]).is_err());
        let item = page
            .elements
            .iter_mut()
            .find(|e| e.base().id == id)
            .unwrap();
        super::super::protection::base_mut(item).locked = false;
        second.invert().apply(&mut doc).unwrap();
        first.invert().apply(&mut doc).unwrap();
        assert_eq!(doc, before);
    }
    #[test]
    fn reflow_does_not_move_sibling_departments() {
        let doc = templates::document_of("org_company").unwrap();
        let page = &doc.pages[0];
        let id=page.elements.iter().find(|e|matches!(e,Element::Shape(s) if s.text.as_ref().is_some_and(|t|t.content=="技术部"))).unwrap().base().id.clone();
        let tree = Tree::of(page, false);
        let branch = tree.related(&id, TreeScope::Branch);
        let change = reflow(page, std::slice::from_ref(&id), true).unwrap();
        assert_eq!(branch.len(), 3);
        assert!(!change.elements.is_empty());
        assert!(change
            .elements
            .iter()
            .all(|c| branch.contains(c.id.as_str())));
    }
}
