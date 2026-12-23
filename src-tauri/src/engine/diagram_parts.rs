//! 模板里明确登记的局部结构。普通图形和旧文件不按位置升级。
use super::{
    geom::{element_bounds, element_center, Bounds},
    layers,
    model::{Element, Endpoint, Page, ShapeElement, ShapeKind, TextProps},
    ops,
    protection::base_mut,
};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DiagramPart.ts")]
pub struct DiagramPart {
    pub series: String,
    pub role: PartRole,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PartRole.ts")]
pub enum PartRole {
    Tier,
    Column,
    Card,
    Priority,
    Spine,
    FishHead,
    Stem,
    CauseGroup,
    Twig,
    FunnelStage,
    Check,
    Completed,
    Doing,
    Pending,
    ReportSummary,
    RetryStep,
    AlarmLevel,
    AlarmCritical,
    AlarmGeneral,
    Zone,
    Host,
    Instance,
    Coverage,
    AccessPoint,
    Rack,
    RackUnit,
    MatrixMember,
    Manager,
    Assistant,
    Member,
    Entity,
    Class,
    Lifeline,
    Field,
}

#[derive(Clone, Debug, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TierAction.ts")]
pub enum TierAction {
    Insert { above: bool, title: String },
    Move { up: bool },
}

fn member(element: &Element, role: PartRole) -> Option<(&ShapeElement, &str)> {
    let Element::Shape(shape) = element else {
        return None;
    };
    let info = shape.part.as_ref()?;
    (info.role == role && !info.series.is_empty()).then_some((shape, info.series.as_str()))
}
/// 状态按钮与合计在同一次文档变更中提交。普通项目文字不参与匹配。
pub fn check_item(page: &Page, ids: &[String], state: u8) -> Option<ops::ChangeSet> {
    let [id] = ids else { return None };
    let (item, series) = member(
        page.elements.iter().find(|e| e.base().id == *id)?,
        PartRole::Check,
    )?;
    let marks = ["✓", "…", "○"];
    let mark = *marks.get(state as usize)?;
    if item.text.as_ref()?.content == mark {
        return None;
    }
    let mut totals = [0; 3];
    let mut after = page.elements.clone();
    for (e, new) in page.elements.iter().zip(&mut after) {
        let Some((s, key)) = member(e, PartRole::Check) else {
            continue;
        };
        if key != series {
            continue;
        }
        let Element::Shape(next) = new else {
            return None;
        };
        let text = next.text.as_mut()?;
        if s.base.id == *id {
            if layers::is_locked(page, e) || layers::is_hidden(page, e) || s.base.protection.text {
                return None;
            }
            text.content = mark.into();
        }
        totals[marks.iter().position(|&m| m == text.content)?] += 1;
    }
    for (i, role) in [PartRole::Completed, PartRole::Doing, PartRole::Pending]
        .iter()
        .enumerate()
    {
        let mut matches = page
            .elements
            .iter()
            .enumerate()
            .filter(|(_, e)| member(e, *role).is_some_and(|(_, k)| k == series));
        let (index, e) = matches.next()?;
        if matches.next().is_some()
            || layers::is_locked(page, e)
            || layers::is_hidden(page, e)
            || e.base().protection.text
        {
            return None;
        }
        let Element::Shape(chip) = &mut after[index] else {
            return None;
        };
        let text = chip.text.as_mut()?;
        // 允许用户重命名分类，保留数字两侧的文字。
        let start = text.content.find(|c: char| c.is_ascii_digit())?;
        let end = start
            + text.content[start..]
                .bytes()
                .take_while(u8::is_ascii_digit)
                .count();
        text.content
            .replace_range(start..end, &totals[i].to_string());
    }
    Some(ops::diff_elements(&page.id, &page.elements, &after))
}

fn cause_position<'a>(
    page: &'a Page,
    element: &Element,
) -> Option<(&'a Element, &'a Element, f64, f64)> {
    let (_, series) =
        member(element, PartRole::CauseGroup).or_else(|| member(element, PartRole::Stem))?;
    if layers::is_locked(page, element)
        || layers::is_hidden(page, element)
        || element.base().protection.connect
    {
        return None;
    }
    let source = |role| {
        page.elements
            .iter()
            .find(|e| member(e, role).is_some_and(|(_, key)| key == series))
    };
    let stem = source(PartRole::Stem)?;
    let twig = source(PartRole::Twig)?;
    let group = twig.base().group_id.as_ref()?;
    let note = page
        .elements
        .iter()
        .find(|e| matches!(e, Element::Text(_)) && e.base().group_id.as_ref() == Some(group))?;
    for e in [stem, twig, note] {
        if e.base().layer_id != element.base().layer_id
            || layers::is_locked(page, e)
            || layers::is_hidden(page, e)
            || e.base().protection.x
            || e.base().protection.y
        {
            return None;
        }
    }
    if note.base().protection.text || note.base().rotation != 0. {
        return None;
    }
    let b = stem.base();
    let tip = element_bounds(twig.base());
    for ratio in [0.60, 0.24, 0.93, 0.10] {
        let anchor =
            super::geom::to_document(b, super::geom::Point::new(b.width * ratio, b.height / 2.));
        let (dx, dy) = (anchor.x - tip.max_x, anchor.y - tip.center().y);
        let proposed = element_bounds(ops::translate_element(note, dx, dy).base());
        if page.elements.iter().any(|e| {
            !layers::is_hidden(page, e)
                && (matches!(e, Element::Text(_))
                    || member(e, PartRole::CauseGroup).is_some()
                    || member(e, PartRole::Twig).is_some())
                && element_bounds(e.base()).intersects(proposed)
        }) {
            continue;
        }
        return Some((twig, note, dx, dy));
    }
    None
}
pub fn cause_preview(page: &Page, selected: &[&Element]) -> Option<Bounds> {
    let [one] = selected else { return None };
    let (_, note, dx, dy) = cause_position(page, one)?;
    Some(element_bounds(ops::translate_element(note, dx, dy).base()))
}
pub fn add_cause(page: &Page, ids: &[String], title: &str) -> Option<ops::ChangeSet> {
    let [id] = ids else { return None };
    if title.is_empty() || title.chars().count() > 64 || title.chars().any(char::is_control) {
        return None;
    }
    let (twig, note, dx, dy) =
        cause_position(page, page.elements.iter().find(|e| e.base().id == *id)?)?;
    let mut added = ops::clone_elements(page, &[note.clone(), twig.clone()], dx, dy);
    let Element::Text(note) = &mut added[0] else {
        return None;
    };
    note.text.content = title.into();
    Some(ops::insert_elements(page, &added))
}

/// 沿主轴尾端向外延伸。只复制同侧的一个带文字短骨，不改已有类别或原因。
pub fn add_category(
    page: &Page,
    source: &Element,
    above: bool,
    title: &str,
    cause: &str,
) -> Option<ops::ChangeSet> {
    if [title, cause]
        .iter()
        .any(|s| s.trim().is_empty() || s.chars().count() > 64 || s.chars().any(char::is_control))
    {
        return None;
    }
    let (_, fish) =
        member(source, PartRole::Spine).or_else(|| member(source, PartRole::FishHead))?;
    let spine = page
        .elements
        .iter()
        .find(|e| member(e, PartRole::Spine).is_some_and(|(_, k)| k == fish))?;
    let free = |e: &Element| {
        !layers::is_locked(page, e)
            && !layers::is_hidden(page, e)
            && e.base().protection.is_empty()
            && e.base().layer_id == spine.base().layer_id
    };
    if !free(spine) || spine.base().rotation != 0. || spine.base().group_id.is_some() {
        return None;
    }
    let axis = element_bounds(spine.base());
    let (stem, key) = page
        .elements
        .iter()
        .filter_map(|e| {
            let (_, key) = member(e, PartRole::Stem)?;
            let anchor = super::geom::to_document(
                e.base(),
                super::geom::Point::new(0., e.base().height / 2.),
            );
            (axis.expand(1.).contains_point(anchor)
                && (element_center(e.base()).y < axis.center().y) == above
                && free(e))
            .then_some((e, key))
        })
        .min_by(|(a, _), (b, _)| a.base().x.total_cmp(&b.base().x))?;
    let item = |role| {
        page.elements
            .iter()
            .find(|e| member(e, role).is_some_and(|(_, k)| k == key))
    };
    let heading = item(PartRole::CauseGroup)?;
    let twig = item(PartRole::Twig)?;
    let group = twig.base().group_id.as_ref()?;
    let note = page
        .elements
        .iter()
        .find(|e| matches!(e, Element::Text(_)) && e.base().group_id.as_ref() == Some(group))?;
    let originals = [stem, heading, twig, note];
    if !originals.iter().all(|e| free(e)) {
        return None;
    }
    let outer = originals
        .iter()
        .map(|e| element_bounds(e.base()))
        .reduce(Bounds::union)?;
    let dx = outer.min_x.min(axis.min_x) - outer.max_x - 16.;
    if dx >= 0.
        || page.elements.iter().any(|e| {
            !layers::is_hidden(page, e)
                && !matches!(e, Element::Connector(_))
                && outer
                    .translate(super::geom::Point::new(dx, 0.))
                    .intersects(element_bounds(e.base()))
        })
    {
        return None;
    }
    let mut added = ops::clone_elements(page, &originals.map(Clone::clone), dx, 0.);
    let Element::Shape(h) = &mut added[1] else {
        return None;
    };
    h.text.as_mut()?.content = title.into();
    let Element::Text(t) = &mut added[3] else {
        return None;
    };
    t.text.content = cause.into();
    let mut elements = page.elements.clone();
    let b = base_mut(
        elements
            .iter_mut()
            .find(|e| e.base().id == spine.base().id)?,
    );
    b.x += dx;
    b.width -= dx;
    ops::apply_elements(&mut elements, &ops::insert_elements(page, &added).elements);
    Some(ops::diff_elements(&page.id, &page.elements, &elements))
}

fn movable(page: &Page, e: &Element) -> bool {
    let b = e.base();
    !layers::is_locked(page, e)
        && !layers::is_hidden(page, e)
        && b.rotation == 0.
        && !b.protection.x
        && !b.protection.y
}

fn tiers<'a>(page: &'a Page, selected: &[&Element]) -> Option<(usize, Vec<&'a ShapeElement>)> {
    let [one] = selected else { return None };
    let (chosen, series) = member(one, PartRole::Tier)?;
    let mut rows = vec![];
    for e in &page.elements {
        let Some((s, id)) = member(e, PartRole::Tier) else {
            continue;
        };
        if id != series {
            continue;
        }
        let b = &s.base;
        let p = &b.protection;
        if !movable(page, e)
            || p.width
            || p.height
            || p.aspect
            || p.style
            || b.flip_h
            || b.flip_v
            || b.group_id.is_some()
            || b.layer_id != chosen.base.layer_id
            || s.stencil.is_some()
            || !matches!(s.shape, ShapeKind::Triangle | ShapeKind::Trapezoid)
        {
            return None;
        }
        rows.push(s);
    }
    rows.sort_by(|a, b| a.base.y.total_cmp(&b.base.y));
    if !(2..=12).contains(&rows.len())
        || rows[0].shape != ShapeKind::Triangle
        || rows[1..].iter().any(|s| s.shape != ShapeKind::Trapezoid)
    {
        return None;
    }
    let at = rows.iter().position(|s| s.base.id == chosen.base.id)?;
    Some((at, rows))
}

pub fn tier_selection(page: &Page, selected: &[&Element]) -> Option<(usize, usize)> {
    let (at, tiers) = tiers(page, selected)?;
    Some((at, tiers.len()))
}

pub fn pyramid(page: &Page, ids: &[String], action: TierAction) -> Option<ops::ChangeSet> {
    let [id] = ids else { return None };
    let (index, rows) = tiers(page, &[page.elements.iter().find(|e| e.base().id == *id)?])?;
    let first = &rows[0].base;
    let last = &rows.last()?.base;
    let cx = element_center(first).x;
    let (top, bottom, step, y) = (first.width, last.width, last.height, first.y);
    if bottom <= top || top <= 0. || step <= 0. {
        return None;
    }
    let mut order: Vec<_> = rows.iter().map(|s| s.base.id.clone()).collect();
    let mut after = page.elements.clone();
    match action {
        TierAction::Move { up } => {
            let to = if up { index.checked_sub(1)? } else { index + 1 };
            if to >= rows.len() {
                return None;
            }
            order.swap(index, to);
        }
        TierAction::Insert { above, title } => {
            if rows.len() >= 12
                || title.is_empty()
                || title.chars().count() > 128
                || title.chars().any(char::is_control)
            {
                return None;
            }
            let prev = rows[index];
            let mut added = ShapeElement::new(0., 0., bottom, step, ShapeKind::Trapezoid);
            added.base.layer_id = first.layer_id.clone();
            added.style = prev.style.clone();
            added.part = prev.part.clone();
            added.text = Some(TextProps::new(title, prev.text.as_ref()?.style.clone()));
            order.insert(index + usize::from(!above), added.base.id.clone());
            after.insert(
                layers::insert_index(page, first.layer_id.as_deref()),
                Element::Shape(added),
            );
        }
    }
    let increment = (bottom - top) / (order.len() - 1) as f64;
    let mut cursor = y;
    for (i, id) in order.iter().enumerate() {
        let width = top + increment * i as f64;
        let height = if i == 0 { first.height } else { step };
        let Element::Shape(s) = after.iter_mut().find(|e| e.base().id == *id)? else {
            return None;
        };
        s.base.x = cx - width / 2.;
        s.base.y = cursor;
        s.base.width = width;
        s.base.height = height;
        s.shape = if i == 0 {
            ShapeKind::Triangle
        } else {
            ShapeKind::Trapezoid
        };
        let inset = increment / (2. * width);
        s.outline =
            (i > 0).then(|| format!("M{inset:.6} 0 H{:.6} L1 1 H0 Z", 1. - inset).into_boxed_str());
        for e in &page.elements {
            let Element::Connector(line) = e else {
                continue;
            };
            let (
                Endpoint::Port {
                    element_id: from, ..
                },
                Endpoint::Port {
                    element_id: note, ..
                },
            ) = (&line.start, &line.end)
            else {
                continue;
            };
            if from != id {
                continue;
            }
            let Some(label @ Element::Text(_)) =
                page.elements.iter().find(|e| e.base().id == *note)
            else {
                continue;
            };
            if !movable(page, label)
                || label.base().group_id.is_some()
                || layers::is_locked(page, e)
                || layers::is_hidden(page, e)
            {
                return None;
            }
            let b = base_mut(after.iter_mut().find(|e| e.base().id == *note)?);
            b.y = cursor + (height - b.height) / 2.;
        }
        cursor += height;
    }
    Some(ops::diff_elements(&page.id, &page.elements, &after))
}

pub(super) fn header_text(frame: &ShapeElement, item: &Element) -> bool {
    if frame.shape != ShapeKind::Container || !matches!(item, Element::Text(_)) {
        return false;
    }
    let b = &frame.base;
    let area = element_bounds(item.base());
    let h = b.height * super::shapes::HEADER_RATIO;
    if b.flip_v {
        area.min_y >= b.y + b.height - h
    } else {
        area.max_y <= b.y + h
    }
}

/// 只提供同层、完全包含的独立对象。用户选择后仍需明确组合。
pub fn enclosed(page: &Page, selected: &[&Element]) -> Option<Vec<String>> {
    let [e @ Element::Shape(s)] = selected else {
        return None;
    };
    if !matches!(
        s.shape,
        ShapeKind::Container | ShapeKind::Rectangle | ShapeKind::RoundedRectangle
    ) || s.part.is_some()
        || s.table_cell.is_some()
        || s.base.group_id.is_some()
        || !movable(page, e)
    {
        return None;
    }
    let outer = element_bounds(&s.base);
    let ids: Vec<_> = page
        .elements
        .iter()
        .filter(|other| {
            let b = other.base();
            s.base.id != b.id
                && b.layer_id == s.base.layer_id
                && b.group_id.is_none()
                && !b.protection.select
                && !layers::is_hidden(page, other)
                && !layers::is_locked(page, other)
                && !matches!(other, Element::Connector(_))
                && !header_text(s, other)
                && outer.contains(element_bounds(b))
                && outer != element_bounds(b)
        })
        .map(|e| e.base().id.clone())
        .collect();
    (!ids.is_empty()).then_some(ids)
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/BoardTarget.ts")]
pub struct BoardTarget {
    pub column: Bounds,
    pub row: Bounds,
    pub count: usize,
}

struct Placement {
    target: BoardTarget,
    changes: Vec<(usize, f64, f64, Option<f64>)>,
}

pub fn board_pair(selected: &[&Element]) -> Option<(String, String)> {
    let (card, badge, _) = pair_of(selected)?;
    Some((card.base.id.clone(), badge.base.id.clone()))
}
fn pair_of<'a>(selected: &[&'a Element]) -> Option<(&'a ShapeElement, &'a ShapeElement, &'a str)> {
    if selected.len() != 2 {
        return None;
    }
    let (card, series) = selected.iter().find_map(|e| member(e, PartRole::Card))?;
    let (badge, other) = selected
        .iter()
        .find_map(|e| member(e, PartRole::Priority))?;
    let group = card.base.group_id.as_deref()?;
    if series != other || badge.base.group_id.as_deref() != Some(group) {
        return None;
    }
    Some((card, badge, series))
}
fn plan(page: &Page, selected: &[&Element]) -> Option<Placement> {
    let (card, _, series) = pair_of(selected)?;
    let anchor = element_center(&card.base);
    let mut changes = vec![];
    let mut target = None;
    for (ci, col) in page.elements.iter().enumerate() {
        let Some((column, key)) = member(col, PartRole::Column) else {
            continue;
        };
        if key != series {
            continue;
        }
        let bounds = element_bounds(&column.base);
        let hit = bounds.contains_point(anchor);
        let mut cards: Vec<_> = page
            .elements
            .iter()
            .enumerate()
            .filter_map(|(i, e)| {
                let (s, key) = member(e, PartRole::Card)?;
                (key == series && bounds.contains_point(element_center(&s.base))).then_some((i, s))
            })
            .collect();
        if cards.len() > 100 || !movable(page, col) || col.base().layer_id != card.base.layer_id {
            return None;
        }
        cards.sort_by(|a, b| a.1.base.y.total_cmp(&b.1.base.y));
        let gap = card.base.height * (24. / 66.);
        let mut y = bounds.min_y + card.base.height * (52. / 66.);
        for (i, s) in &cards {
            let group = s.base.group_id.as_ref()?;
            let pair: Vec<_> = page
                .elements
                .iter()
                .enumerate()
                .filter(|(_, e)| e.base().group_id.as_ref() == Some(group))
                .collect();
            if pair.len() != 2
                || !pair
                    .iter()
                    .any(|(_, e)| member(e, PartRole::Priority).is_some_and(|(_, k)| k == series))
                || s.base.width > bounds.width()
            {
                return None;
            }
            let x = bounds.center().x - s.base.width / 2.;
            let row = Bounds::from_rect(x, y, s.base.width, s.base.height);
            if s.base.id == card.base.id {
                if !hit || target.is_some() {
                    return None;
                }
                target = Some(BoardTarget {
                    column: bounds,
                    row,
                    count: cards.len(),
                });
            }
            for (index, e) in pair {
                if !movable(page, e) || e.base().layer_id != card.base.layer_id {
                    return None;
                }
                changes.push((index, x - page.elements[*i].base().x, y - s.base.y, None));
            }
            y += s.base.height + gap;
        }
        if y > bounds.max_y {
            let p = &column.base.protection;
            if p.height || p.aspect {
                return None;
            }
            changes.push((ci, 0., 0., Some(y - bounds.min_y)));
        }
    }
    Some(Placement {
        target: target?,
        changes,
    })
}
pub fn board_target(page: &Page, selection: &[&Element]) -> Option<BoardTarget> {
    plan(page, selection).map(|p| p.target)
}
pub fn settle_board(page: &mut Page, ids: &[String]) -> bool {
    if ids.len() != 2 {
        return false;
    }
    let selected: Vec<_> = page
        .elements
        .iter()
        .filter(|e| ids.contains(&e.base().id))
        .collect();
    let Some(plan) = plan(page, &selected) else {
        return false;
    };
    for (i, dx, dy, height) in plan.changes {
        let b = base_mut(&mut page.elements[i]);
        b.translate(dx, dy);
        if let Some(h) = height {
            b.height = h
        }
    }
    sync_status(page);
    true
}

pub fn count_in(page: &Page, e: &Element) -> Option<usize> {
    let (col, key) = member(e, PartRole::Column)?;
    let outer = element_bounds(&col.base);
    Some(
        page.elements
            .iter()
            .filter(|item| {
                member(item, PartRole::Card).is_some_and(|(card, k)| {
                    k == key && outer.contains_point(element_center(&card.base))
                }) && !layers::is_hidden(page, item)
            })
            .count(),
    )
}
/// 状态是模板管理的字段。改列名、拖放和复制与字段更新共用撤销记录。
pub fn sync_status(page: &mut Page) -> bool {
    use super::shape_data::{NumberFormat, PropertyType, ShapeProperty};
    let cols: Vec<_> = page
        .elements
        .iter()
        .filter_map(|e| {
            let (s, key) = member(e, PartRole::Column)?;
            Some((
                key.to_owned(),
                element_bounds(&s.base),
                s.text
                    .as_ref()?
                    .content
                    .chars()
                    .take(80)
                    .collect::<String>(),
            ))
        })
        .collect();
    if cols.is_empty() {
        return false;
    }
    let mut changed = false;
    for i in 0..page.elements.len() {
        let e = &page.elements[i];
        let Some((s, key)) = member(e, PartRole::Card) else {
            continue;
        };
        if !movable(page, e) {
            continue;
        }
        let value = cols
            .iter()
            .find(|(k, b, _)| k == key && b.contains_point(element_center(&s.base)))
            .map(|(_, _, name)| name.clone())
            .unwrap_or_default();
        let fields = base_mut(&mut page.elements[i])
            .properties
            .get_or_insert_with(Vec::new);
        if let Some(field) = fields.iter_mut().find(|p| p.name == "状态") {
            if field.prompt == "kanban.status" && field.value != value {
                field.value = value;
                changed = true;
            }
        } else if fields.len() < 64 {
            fields.push(ShapeProperty {
                name: "状态".into(),
                kind: PropertyType::Text,
                value,
                prompt: "kanban.status".into(),
                choices: vec![],
                format: NumberFormat::Decimal,
                decimals: 0,
                grouping: false,
                unit: String::new(),
                uppercase: None,
            });
            changed = true;
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;
    #[test]
    fn pyramid_keeps_identity_and_undoes_in_one_step() {
        let mut doc = templates::document_of("common_pyramid").unwrap();
        let old = doc.clone();
        let page = &doc.pages[0];
        let first = page
            .elements
            .iter()
            .find(|e| member(e, PartRole::Tier).is_some())
            .unwrap();
        let id = first.base().id.clone();
        let action = TierAction::Insert {
            above: false,
            title: "New".into(),
        };
        let change = pyramid(page, std::slice::from_ref(&id), action.clone()).unwrap();
        change.apply(&mut doc).unwrap();
        let updated = &doc.pages[0];
        assert_eq!(updated.elements.len(), old.pages[0].elements.len() + 1);
        let first = updated.elements.iter().find(|e| e.base().id == id).unwrap();
        assert_eq!(tier_selection(updated, &[first]), Some((0, 4)));
        let moved = pyramid(
            updated,
            std::slice::from_ref(&id),
            TierAction::Move { up: false },
        )
        .unwrap();
        moved.apply(&mut doc).unwrap();
        assert_eq!(
            tier_selection(&doc.pages[0], &[&doc.pages[0].elements[0]]),
            Some((1, 4))
        );
        moved.invert().apply(&mut doc).unwrap();
        change.invert().apply(&mut doc).unwrap();
        assert_eq!(old, doc);
        base_mut(&mut doc.pages[0].elements[1]).locked = true;
        assert!(pyramid(&doc.pages[0], &[id], action).is_none());
    }
    #[test]
    fn fishbone_previews_and_inserts_on_both_sides() {
        let mut doc = templates::document_of("common_fishbone").unwrap();
        let old = doc.clone();
        for heading in old.pages[0]
            .elements
            .iter()
            .filter(|e| member(e, PartRole::CauseGroup).is_some())
        {
            let page = &doc.pages[0];
            let target = cause_preview(page, &[heading]).unwrap();
            let change = add_cause(page, std::slice::from_ref(&heading.base().id), "New").unwrap();
            assert_eq!(change.elements.len(), 2);
            change.apply(&mut doc).unwrap();
            assert!(doc.pages[0]
                .elements
                .iter()
                .any(|e| matches!(e,Element::Text(t) if t.text.content=="New")
                    && element_bounds(e.base()) == target));
            change.invert().apply(&mut doc).unwrap();
            assert_eq!(doc, old);
        }
    }
    #[test]
    fn checklist_preserves_plain_text_and_undoes_totals_together() {
        let mut doc = templates::document_of("common_list").unwrap();
        let old = doc.clone();
        let page = &doc.pages[0];
        let id = page
            .elements
            .iter()
            .rev()
            .find(|e| member(e, PartRole::Check).is_some())
            .unwrap()
            .base()
            .id
            .clone();
        let change = check_item(page, &[id], 0).unwrap();
        assert_eq!(change.elements.len(), 3);
        change.apply(&mut doc).unwrap();
        let done = doc.pages[0]
            .elements
            .iter()
            .find_map(|e| member(e, PartRole::Completed))
            .unwrap()
            .0;
        assert_eq!(done.text.as_ref().unwrap().content, "已完成 4 项");
        change.invert().apply(&mut doc).unwrap();
        assert_eq!(doc, old);
    }
    #[test]
    fn kanban_keeps_badge_attached_and_makes_room() {
        let mut page = templates::document_of("common_kanban")
            .unwrap()
            .pages
            .remove(0);
        let col = page
            .elements
            .iter()
            .filter(|e| member(e, PartRole::Column).is_some())
            .nth(1)
            .unwrap()
            .base()
            .clone();
        let dx = col.x - page.elements[0].base().x;
        let mut ids = vec![];
        for e in &mut page.elements[1..3] {
            ids.push(e.base().id.clone());
            base_mut(e).translate(dx, 0.);
        }
        let before =
            element_center(page.elements[1].base()).sub(element_center(page.elements[2].base()));
        let preview = board_target(&page, &[&page.elements[1], &page.elements[2]]).unwrap();
        assert_eq!(preview.count, 4);
        assert!(settle_board(&mut page, &ids));
        assert_eq!(
            element_center(page.elements[1].base()).sub(element_center(page.elements[2].base())),
            before
        );
        assert!(
            page.elements
                .iter()
                .find(|e| e.base().id == col.id)
                .unwrap()
                .base()
                .height
                > col.height
        );
    }
}
