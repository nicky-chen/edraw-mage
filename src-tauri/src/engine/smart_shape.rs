//! 重复元素与可选主体构成普通组合。成员编号随复制保存，重排不改已有元素 id。
use super::{
    geom::{element_bounds, element_center, Point},
    layers,
    model::{new_id, Element, Endpoint, Fill, Page, ShapeElement},
    ops, theme,
};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/SmartLayout.ts")]
pub enum SmartLayout {
    Linear,
    Grid,
    Snake,
    Arc,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SmartRule.ts")]
pub struct SmartRule {
    pub layout: SmartLayout,
    pub count: u8,
    pub columns: u8,
    pub gap_x: f64,
    pub gap_y: f64,
    pub vertical: bool,
    pub reverse: bool,
    pub angle: f64,
    pub sweep: f64,
    pub diameter: f64,
    pub odd: Option<String>,
    pub even: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SmartMember.ts")]
pub struct SmartMember {
    // 0 是可选主体，1 是重复源。
    pub slot: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub original_fill: Option<Fill>,
    pub rule: SmartRule,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SmartSelection.ts")]
pub struct SmartSelection {
    pub source: String,
    pub main: Option<String>,
    pub rule: Option<SmartRule>,
    pub minimum: u8,
    pub can_fill: bool,
}

impl SmartRule {
    fn valid(&self) -> bool {
        (2..=64).contains(&self.count)
            && (1..=64).contains(&self.columns)
            && (0.0..=500.).contains(&self.gap_x)
            && (0.0..=500.).contains(&self.gap_y)
            && (-360.0..=360.).contains(&self.angle)
            && (1.0..=360.).contains(&self.sweep)
            && (1.0..=5000.).contains(&self.diameter)
            && [&self.odd, &self.even]
                .into_iter()
                .flatten()
                .all(|c| theme::validate_color(c, "填充").is_ok())
    }

    // 无主体时以第一个重复元素为锚。有主体时圆心或第一行前的标题保持原位。
    fn offset(&self, i: u8, cell: (f64, f64), main: Option<&ShapeElement>) -> Point {
        let sign = if self.reverse { -1. } else { 1. };
        let (w, h) = cell;
        let (dx, dy) = (w + self.gap_x, h + self.gap_y);
        let title = main.map(|s| element_bounds(&s.base));
        match self.layout {
            SmartLayout::Linear if self.vertical => Point::new(
                0.,
                sign * (dy * i as f64 + title.map_or(0., |t| (t.height() + h) * 0.5 + self.gap_y)),
            ),
            SmartLayout::Linear => Point::new(
                sign * (dx * i as f64 + title.map_or(0., |t| (t.width() + w) * 0.5 + self.gap_x)),
                0.,
            ),
            SmartLayout::Grid | SmartLayout::Snake => {
                let cols = self.columns.min(self.count);
                let row = i / cols;
                let col = if self.layout == SmartLayout::Snake && row % 2 == 1 {
                    cols - 1 - i % cols
                } else {
                    i % cols
                };
                let x = col as f64
                    - if main.is_some() {
                        (cols - 1) as f64 * 0.5
                    } else {
                        0.
                    };
                Point::new(
                    sign * x * dx,
                    row as f64 * dy + title.map_or(0., |t| (t.height() + h) * 0.5 + self.gap_y),
                )
            }
            SmartLayout::Arc => {
                let steps = if self.sweep == 360. {
                    self.count
                } else {
                    self.count - 1
                };
                let radial = |index: u8| {
                    let angle =
                        (self.angle + sign * self.sweep * index as f64 / steps as f64).to_radians();
                    Point::new(angle.cos(), angle.sin()).scale(self.diameter * 0.5)
                };
                if main.is_some() {
                    radial(i)
                } else {
                    radial(i).sub(radial(0))
                }
            }
        }
    }
}

fn attached(page: &Page, id: &str) -> bool {
    page.elements.iter().any(|e|matches!(e,Element::Connector(c) if [&c.start,&c.end].iter().any(|ep|matches!(ep,Endpoint::Port{element_id,..} if element_id==id))))
}

pub fn selection(page: &Page, selected: &[&Element]) -> Option<SmartSelection> {
    let first = selected.first()?.base();
    let group = first.group_id.as_ref();
    if selected.len() > 65 || (group.is_none() && selected.len() > 2) {
        return None;
    }
    if group.is_some()
        && page
            .elements
            .iter()
            .filter(|e| e.base().group_id.as_ref() == group)
            .count()
            != selected.len()
    {
        return None;
    }
    let mut can_fill = true;
    let mut minimum = 2;
    let mut main = None;
    let mut source = None;
    let mut rule = None;
    let mut slots = [false; 66];
    for (i, e) in selected.iter().enumerate() {
        let Element::Shape(s) = e else {
            return None;
        };
        let b = &s.base;
        let p = &b.protection;
        if s.task.is_some()
            || b.group_id.as_ref() != group
            || b.layer_id != first.layer_id
            || p.x
            || p.y
            || p.select
            || layers::is_locked(page, e)
            || layers::is_hidden(page, e)
        {
            return None;
        }
        can_fill &= !p.style && !p.group_fill && !p.group_style;
        if group.is_none() {
            if i == 0 {
                source = Some(b.id.clone())
            } else {
                main = Some(b.id.clone())
            }
            continue;
        }
        let member = s.smart.as_ref()?;
        let slot = member.slot;
        if !member.rule.valid()
            || slot > member.rule.count
            || slots[slot as usize]
            || rule.as_ref().is_some_and(|r| r != &member.rule)
        {
            return None;
        }
        slots[slot as usize] = true;
        rule = Some(member.rule.clone());
        match slot {
            0 => main = Some(b.id.clone()),
            1 => source = Some(b.id.clone()),
            _ if p.delete || attached(page, &b.id) => minimum = minimum.max(slot),
            _ => {}
        }
    }
    if rule
        .as_ref()
        .is_some_and(|r| r.count as usize + usize::from(main.is_some()) != selected.len())
    {
        return None;
    }
    Some(SmartSelection {
        source: source?,
        main,
        rule,
        minimum,
        can_fill,
    })
}

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SmartSymbol.ts")]
pub struct SmartSymbol {
    pub shape: super::model::ShapeKind,
    pub stencil: Option<String>,
}

impl SmartSymbol {
    fn instantiate(&self, anchor: Point) -> Option<ShapeElement> {
        let mut s = if let Some(key) = &self.stencil {
            let def = super::stencil::lookup(key)?;
            ShapeElement::from_stencil(0., 0., def.width, def.height, key, def.filled)
        } else {
            let def = self.shape.def();
            ShapeElement::new(0., 0., def.width, def.height, self.shape)
        };
        s.base.x = anchor.x - s.base.width * 0.5;
        s.base.y = anchor.y - s.base.height * 0.5;
        Some(s)
    }

    fn replace(&self, page: &Page, target: &mut ShapeElement) -> Option<()> {
        let protection = &target.base.protection;
        if protection.style
            || protection.group_style
            || protection.group_fill
            || target.photo.is_some()
            || attached(page, &target.base.id)
        {
            return None;
        }
        let replacement = self.instantiate(element_center(&target.base))?;
        target.shape = replacement.shape;
        target.stencil = replacement.stencil;
        target.outline = None;
        Some(())
    }
}

/// 空选区从图库起步。局部页只包含源符号，排布规则与从选区创建完全相同。
pub fn insert(
    page: &Page,
    at: Point,
    rule: SmartRule,
    repeated: &SmartSymbol,
    main: Option<&SmartSymbol>,
) -> Option<ops::ChangeSet> {
    if !layers::is_usable(page, page.active_layer.as_deref())
        || ![at.x, at.y].iter().all(|n| n.abs() <= 1e6)
    {
        return None;
    }
    let mut draft = Page::new("", page.size);
    let source = repeated.instantiate(at)?;
    let id = source.base.id.clone();
    draft.elements.push(Element::Shape(source));
    let change = edit(&draft, std::slice::from_ref(&id), &id, rule, None, main)?;
    ops::apply_elements(&mut draft.elements, &change.elements);
    let shift = at.sub(ops::elements_center(&draft, &draft.elements)?);
    for item in &mut draft.elements {
        let Element::Shape(shape) = item else {
            return None;
        };
        shape.base.x += shift.x;
        shape.base.y += shift.y;
        layers::assign_target(page, item);
    }
    Some(ops::insert_elements(page, &draft.elements))
}

pub fn edit(
    page: &Page,
    ids: &[String],
    source: &str,
    rule: SmartRule,
    repeated_symbol: Option<&SmartSymbol>,
    main_symbol: Option<&SmartSymbol>,
) -> Option<ops::ChangeSet> {
    let selected: Vec<_> = page
        .elements
        .iter()
        .filter(|e| ids.contains(&e.base().id))
        .collect();
    let info = selection(page, &selected)?;
    if !rule.valid() || rule.count < info.minimum || (info.rule.is_some() && source != info.source)
    {
        return None;
    }
    if !info.can_fill
        && (info.rule.as_ref().and_then(|r| r.odd.as_ref()) != rule.odd.as_ref()
            || info.rule.as_ref().and_then(|r| r.even.as_ref()) != rule.even.as_ref())
    {
        return None;
    }
    let seed = *selected.iter().find(|e| e.base().id == source)?;
    let group = seed.base().group_id.clone().unwrap_or_else(new_id);
    let mut main = None;
    let mut copies = Vec::new();
    for e in &selected {
        let Element::Shape(s) = e else {
            return None;
        };
        let slot = if info.rule.is_some() {
            s.smart.as_ref()?.slot
        } else {
            u8::from(s.base.id == source)
        };
        if slot == 0 {
            main = Some(s.clone());
        } else if slot <= rule.count {
            copies.push((slot, s.clone()));
        }
    }
    copies.sort_by_key(|(slot, _)| *slot);
    let anchor = element_center(main.as_ref().map_or(seed.base(), |s| &s.base));
    // 图库编辑只发生在创建阶段，预览与提交都基于这批局部副本。
    if info.rule.is_some() && (repeated_symbol.is_some() || main_symbol.is_some()) {
        return None;
    }
    if let Some(symbol) = repeated_symbol {
        symbol.replace(page, &mut copies.first_mut()?.1)?;
    }
    if let Some(symbol) = main_symbol {
        if let Some(target) = main.as_mut() {
            symbol.replace(page, target)?;
        } else {
            let mut target = symbol.instantiate(anchor)?;
            target.base.layer_id.clone_from(&seed.base().layer_id);
            main = Some(target);
        }
    }
    let mut cell = (0_f64, 0_f64);
    for (_, s) in &copies {
        let bounds = element_bounds(&s.base);
        cell = (cell.0.max(bounds.width()), cell.1.max(bounds.height()));
    }
    let prototype = Element::Shape(copies.first()?.1.clone());
    while copies.len() < rule.count as usize {
        let Element::Shape(mut copy) =
            ops::clone_elements(page, std::slice::from_ref(&prototype), 0., 0.).pop()?
        else {
            return None;
        };
        copy.base.shape_number = None;
        copies.push((copies.len() as u8 + 1, copy));
    }
    let tag = |mut s: ShapeElement, slot, original_fill| {
        s.base.group_id = Some(group.clone());
        s.smart = Some(Box::new(SmartMember {
            slot,
            original_fill,
            rule: rule.clone(),
        }));
        Element::Shape(s)
    };
    let mut members = Vec::new();
    for (slot, mut s) in copies {
        let pt = anchor.add(rule.offset(slot - 1, cell, main.as_ref()));
        s.base.x = pt.x - s.base.width * 0.5;
        s.base.y = pt.y - s.base.height * 0.5;
        let color = if slot % 2 == 1 { &rule.odd } else { &rule.even };
        // 取消交替填色时恢复原填充。手工改过填充的成员保留手工值。
        let original = s.smart.as_ref().and_then(|old| {
            let previous = if old.slot % 2 == 1 {
                &old.rule.odd
            } else {
                &old.rule.even
            };
            if previous
                .as_ref()
                .is_some_and(|c| s.style.fill == Fill::solid(c))
            {
                old.original_fill.clone()
            } else {
                None
            }
        });
        if info.can_fill {
            if let Some(fill) = original {
                s.style.fill = fill;
            }
            let backup = color
                .as_ref()
                .map(|c| std::mem::replace(&mut s.style.fill, Fill::solid(c)));
            members.push(tag(s, slot, backup));
        } else {
            members.push(tag(s, slot, original));
        }
    }
    if let Some(main) = main {
        members.push(tag(main, 0, None));
    }
    // 保持组合紧邻原最高成员，其他图层与未参与元素的顺序不变。
    let top = page
        .elements
        .iter()
        .rposition(|e| ids.contains(&e.base().id))?;
    let mut after = page.elements.clone();
    after.retain(|e| !ids.contains(&e.base().id));
    after.splice(top + 1 - selected.len()..top + 1 - selected.len(), members);
    Some(ops::diff_elements(&page.id, &page.elements, &after))
}
