//! 以排列单元排布。布局只给单元平移量，端点、画法、层与组由原编辑操作保留。
use super::{
    geom::{Bounds, Point},
    layers,
    model::{Element, Endpoint, Page},
    ops,
    protection::ProtectionAspect,
};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/LayoutMode.ts")]
pub enum LayoutMode {
    TreeDown,
    TreeRight,
    Layered,
    Circle,
    Grid,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LayoutPlan.ts")]
pub struct LayoutPlan {
    pub mode: LayoutMode,
    pub gap: f64,
}

pub(super) fn positions(
    mode: LayoutMode,
    sizes: &[(f64, f64)],
    edges: &[(usize, usize)],
    gap: f64,
) -> Vec<(f64, f64)> {
    let n = sizes.len();
    let (w, h) = sizes
        .iter()
        .fold((0f64, 0f64), |(w, h), s| (w.max(s.0), h.max(s.1)));
    match mode {
        LayoutMode::Grid => {
            let cols = (n as f64).sqrt().ceil() as usize;
            (0..n)
                .map(|i| ((i % cols) as f64 * (w + gap), (i / cols) as f64 * (h + gap)))
                .collect()
        }
        LayoutMode::Circle => {
            let r = (w.hypot(h) + gap) / (2. * (std::f64::consts::PI / n as f64).sin());
            (0..n)
                .map(|i| {
                    let angle = i as f64 * std::f64::consts::TAU / n as f64;
                    (r * angle.sin(), -r * angle.cos())
                })
                .collect()
        }
        _ => {
            let sideways = mode == LayoutMode::TreeRight;
            let mut parents = HashSet::new();
            let mut links = edges.to_vec();
            if mode != LayoutMode::Layered {
                if links.is_empty() {
                    links.extend((1..n).map(|i| ((i - 1) / 2, i)));
                }
                links.retain(|&(_, target)| parents.insert(target));
            }
            let canonical = sizes
                .iter()
                .map(|&(w, h)| if sideways { (h, w) } else { (w, h) })
                .collect::<Vec<_>>();
            super::layered::layered_with_gap(&canonical, &links, gap, gap + 16.)
                .boxes
                .into_iter()
                .map(|(x, y, w, h)| {
                    let (x, y) = (x + w / 2., y + h / 2.);
                    if sideways {
                        (y, x)
                    } else {
                        (x, y)
                    }
                })
                .collect()
        }
    }
}

pub fn arrange(page: &Page, ids: &[String], plan: &LayoutPlan) -> AppResult<ops::ChangeSet> {
    if !plan.gap.is_finite() || !(4.0..=400.).contains(&plan.gap) {
        return Err(AppError::InvalidInput("间距必须在 4 到 400 之间".into()));
    }
    let by_id: HashMap<_, _> = page
        .elements
        .iter()
        .map(|e| (e.base().id.as_str(), e))
        .collect();
    let (units, mut taken) = movable_units(page, ids, &by_id)?;
    if units.len() < 2 {
        return Ok(ops::ChangeSet::default());
    }
    let index: HashMap<_, _> = units
        .iter()
        .enumerate()
        .flat_map(|(i, u)| u.ids.iter().map(move |id| (id.as_str(), i)))
        .collect();
    let mut links = Vec::new();
    for e in &page.elements {
        if let Element::Connector(c) = e {
            if c.topic_relation == Some(true) || layers::is_hidden(page, e) {
                continue;
            }
            if let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
                (&c.start, &c.end)
            {
                if let (Some(&i), Some(&j)) = (index.get(a.as_str()), index.get(b.as_str())) {
                    if i != j {
                        links.push((i, j));
                    }
                }
            }
        }
    }
    links.sort_unstable();
    links.dedup();
    if units.len() > 3000
        || (matches!(
            plan.mode,
            LayoutMode::Layered | LayoutMode::TreeRight | LayoutMode::TreeDown
        ) && (units.len() > 1000 || units.len() * links.len() > 600000))
    {
        return Err(AppError::InvalidInput("请缩小自动布局的选区".into()));
    }
    let sizes = units
        .iter()
        .map(|u| (u.bounds.width(), u.bounds.height()))
        .collect::<Vec<_>>();
    let coords = positions(plan.mode, &sizes, &links, plan.gap);
    let from = units
        .iter()
        .map(|u| u.bounds)
        .reduce(Bounds::union)
        .unwrap()
        .center();
    let to = coords
        .iter()
        .zip(&sizes)
        .map(|(&(x, y), &(w, h))| Bounds::from_rect(x - w / 2., y - h / 2., w, h))
        .reduce(Bounds::union)
        .unwrap();
    let axis = |old: f64, min: f64, max: f64, total: f64| {
        let leading = (old - (max - min) / 2.).clamp(8., (total - (max - min) - 8.).max(8.));
        leading - min
    };
    let ox = axis(from.x, to.min_x, to.max_x, page.size.width);
    let oy = axis(from.y, to.min_y, to.max_y, page.size.height);
    let mut updates = Vec::new();
    for (unit, (x, y)) in units.iter().zip(coords) {
        let center = unit.bounds.center();
        let dx = x + ox - center.x;
        let mut dy = y + oy - center.y;
        // 锁定元素、选区外的图形和先排好的单元都不能覆盖。
        loop {
            let target = Bounds::from_rect(
                unit.bounds.min_x + dx,
                unit.bounds.min_y + dy,
                unit.bounds.width(),
                unit.bounds.height(),
            );
            let Some(bottom) = taken
                .iter()
                .filter(|b| {
                    let x = (target.min_x - b.max_x).max(b.min_x - target.max_x).max(0.);
                    let y = (target.min_y - b.max_y).max(b.min_y - target.max_y).max(0.);
                    x * x + y * y < plan.gap * plan.gap - 1e-7
                })
                .map(|b| b.max_y)
                .reduce(f64::max)
            else {
                taken.push(target);
                break;
            };
            dy = bottom + plan.gap - unit.bounds.min_y;
        }
        for id in &unit.ids {
            if dx.abs() > 1e-7 || dy.abs() > 1e-7 {
                updates.push(ops::move_element(by_id[id.as_str()], dx, dy));
            }
        }
    }
    ops::update_elements(page, &updates)
}

/// 自动布局与分散重叠共用的排列单元：能动的那几个（`units`），加上不能动（锁定、受保护、藏在
/// 层里）但别的单元要绕开的那些的外接框（`taken`）。`ids` 是选区，为空就是整页：选区外的图形
/// 不动，跟着选中的容器走的成员除外。
fn movable_units(
    page: &Page,
    ids: &[String],
    by_id: &HashMap<&str, &Element>,
) -> AppResult<(Vec<ops::ArrangeUnit>, Vec<Bounds>)> {
    let wanted: HashSet<_> = ids.iter().map(String::as_str).collect();
    let grouped: HashSet<_> = page
        .elements
        .iter()
        .filter(|e| wanted.contains(e.base().id.as_str()))
        .filter_map(|e| e.base().group_id.as_deref())
        .collect();
    let candidates: Vec<_> = page
        .elements
        .iter()
        .filter(|e| !matches!(e, Element::Connector(_)) || e.base().group_id.is_some())
        .map(|e| e.base().id.as_str())
        .collect();
    let mut units = Vec::new();
    let mut taken = Vec::new();
    let (blocks, following) =
        super::containers::layout_units(page, by_id, ops::arrange_units(page, &candidates)?);
    for u in blocks {
        let members = u
            .ids
            .iter()
            .map(|id| by_id[id.as_str()])
            .collect::<Vec<_>>();
        let movable = members
            .iter()
            .any(|e| !following.contains(e.base().id.as_str()))
            && members.iter().all(|e| {
                let b = e.base();
                !layers::is_hidden(page, e)
                    && !layers::is_locked(page, e)
                    && !b.protects(ProtectionAspect::X)
                    && !b.protects(ProtectionAspect::Y)
                    && (wanted.is_empty()
                        || following.contains(b.id.as_str())
                        || wanted.contains(b.id.as_str())
                        || b.group_id.as_deref().is_some_and(|id| grouped.contains(id)))
            });
        if movable {
            units.push(u);
        } else if members.iter().any(|e| !layers::is_hidden(page, e)) {
            taken.push(u.bounds);
        }
    }
    Ok((units, taken))
}

/// 分散重叠时最多推几轮：每轮把当前压着的对各自推开一点，一般的图十几轮就散开。
const SPREAD_PASSES: usize = 120;
/// 一轮里推力的衰减：几个单元同时互相压着时不至于推过头、来回荡。
const SPREAD_EASE: f64 = 0.8;

/// 两个离得比 `gap` 近的框该往哪边分：沿重叠少的那条轴，`a` 要挪的方向（单位向量）与这一轮
/// 要分开的距离（重叠量，已经把间距算进去）。
fn apart(a: Bounds, b: Bounds, gap: f64) -> Option<(Point, f64)> {
    // 两边各让出半个间距再比：挨着不到 `gap` 也算压着
    let overlap_x = a.max_x.min(b.max_x) - a.min_x.max(b.min_x) + gap;
    let overlap_y = a.max_y.min(b.max_y) - a.min_y.max(b.min_y) + gap;
    if overlap_x <= 0.0 || overlap_y <= 0.0 {
        return None;
    }
    let (axis, overlap, leading) = if overlap_x <= overlap_y {
        (
            Point::new(1.0, 0.0),
            overlap_x,
            a.center().x <= b.center().x,
        )
    } else {
        (
            Point::new(0.0, 1.0),
            overlap_y,
            a.center().y <= b.center().y,
        )
    };
    // 左（上）边的往左（上）让
    Some((axis.scale(if leading { -1.0 } else { 1.0 }), overlap))
}

/// 分散重叠：把互相压着的排列单元沿重叠少的那条轴推开，直到两两之间留出 `gap`。只动压着的、
/// 各自挪最短的路，图的大致形状不变；锁定、受保护与选区外的单元不动，别的单元绕开它们。
/// 连接线不动，跟着两端重新布线。固定页上推出去的部分按纸边截住。
pub fn spread(page: &Page, ids: &[String], gap: f64) -> AppResult<ops::ChangeSet> {
    if !gap.is_finite() || !(0.0..=200.0).contains(&gap) {
        return Err(AppError::InvalidInput("间距必须在 0 到 200 之间".into()));
    }
    let by_id: HashMap<_, _> = page
        .elements
        .iter()
        .map(|e| (e.base().id.as_str(), e))
        .collect();
    let (units, fixed) = movable_units(page, ids, &by_id)?;
    if units.is_empty() || units.len() > 2000 {
        return Ok(ops::ChangeSet::default());
    }
    let origin: Vec<Bounds> = units.iter().map(|u| u.bounds).collect();
    let mut boxes = origin.clone();
    for _ in 0..SPREAD_PASSES {
        let mut push = vec![Point::ZERO; boxes.len()];
        let mut pressed = false;
        // 按 x 排序只比左缘还在前一个右缘之内的：压着的对两条轴上都重叠
        let mut order: Vec<usize> = (0..boxes.len()).collect();
        order.sort_by(|&i, &j| boxes[i].min_x.total_cmp(&boxes[j].min_x));
        for (position, &i) in order.iter().enumerate() {
            for &j in &order[position + 1..] {
                if boxes[j].min_x >= boxes[i].max_x + gap {
                    break;
                }
                if let Some((direction, distance)) = apart(boxes[i], boxes[j], gap) {
                    // 谁在左边（上边）不确定：`apart` 给的是 i 的方向
                    push[i] = push[i].add(direction.scale(distance / 2.0));
                    push[j] = push[j].sub(direction.scale(distance / 2.0));
                    pressed = true;
                }
            }
            for other in &fixed {
                if let Some((direction, distance)) = apart(boxes[i], *other, gap) {
                    push[i] = push[i].add(direction.scale(distance));
                    pressed = true;
                }
            }
        }
        if !pressed {
            break;
        }
        for slot in 0..boxes.len() {
            let moved = boxes[slot].translate(push[slot].scale(SPREAD_EASE));
            // 固定页：推出去的部分按纸边截住，后面的轮次接着把它往纸里推
            boxes[slot] = if page.auto_expand {
                moved
            } else {
                Bounds::from_rect(
                    moved
                        .min_x
                        .clamp(0.0, (page.size.width - moved.width()).max(0.0)),
                    moved
                        .min_y
                        .clamp(0.0, (page.size.height - moved.height()).max(0.0)),
                    moved.width(),
                    moved.height(),
                )
            };
        }
    }
    let mut updates = Vec::new();
    for (unit, (from, to)) in units.iter().zip(origin.iter().zip(&boxes)) {
        let dx = to.min_x - from.min_x;
        let dy = to.min_y - from.min_y;
        // 两位小数以内不算动
        if dx.abs() < 0.005 && dy.abs() < 0.005 {
            continue;
        }
        for id in &unit.ids {
            updates.push(ops::move_element(by_id[id.as_str()], dx, dy));
        }
    }
    ops::update_elements(page, &updates)
}

/// 在水平、垂直两条轴上合并被占用的平移区间，避免枚举所有位置与所有障碍的组合。
fn container_offset(page: &Page, area: Bounds, outside: &[Bounds]) -> Option<Point> {
    if !outside.iter().any(|r| area.intersects(*r)) {
        return Some(Point::ZERO);
    }
    let mut choices = Vec::new();
    for horizontal in [true, false] {
        let project = |r: Bounds| {
            if horizontal {
                (r.min_x, r.max_x)
            } else {
                (r.min_y, r.max_y)
            }
        };
        let (lo, hi) = project(area);
        let mut ranges: Vec<_> = outside
            .iter()
            .filter(|r| {
                if horizontal {
                    r.min_y <= area.max_y && r.max_y >= area.min_y
                } else {
                    r.min_x <= area.max_x && r.max_x >= area.min_x
                }
            })
            .map(|r| {
                let (start, end) = project(*r);
                (start - hi - 16., end - lo + 16.)
            })
            .collect();
        ranges.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut left = 0f64;
        let mut right = 0f64;
        for (a, b) in &ranges {
            if *a <= right {
                right = right.max(*b);
            }
        }
        for (a, b) in ranges.iter().rev() {
            if *b >= left {
                left = left.min(*a);
            }
        }
        for d in [left, right] {
            let delta = if horizontal {
                Point::new(d, 0.)
            } else {
                Point::new(0., d)
            };
            let r = area.translate(delta);
            if r.min_x >= 0.
                && r.min_y >= 0.
                && (page.auto_expand || (r.max_x <= page.size.width && r.max_y <= page.size.height))
            {
                choices.push(delta);
            }
        }
    }
    choices
        .into_iter()
        .min_by(|a, b| a.dot(*a).total_cmp(&b.dot(*b)))
}

/// 单独整理一个外框，不把它当作内容的障碍，也不移动页面其它对象。
pub fn pack_container(
    page: &Page,
    ids: &[String],
    mode: Option<LayoutMode>,
) -> AppResult<ops::ChangeSet> {
    use super::geom::element_bounds;
    use super::model::ShapeKind;
    let empty = || Ok(ops::ChangeSet::default());
    let [id] = ids else { return empty() };
    let Some(outer @ Element::Shape(frame)) = page.elements.iter().find(|e| &e.base().id == id)
    else {
        return empty();
    };
    let Some(members) = super::diagram_parts::enclosed(page, &[outer]) else {
        return empty();
    };
    let b = &frame.base;
    if b.protection.width
        || b.protection.height
        || b.protection.aspect
        || frame.vertical_lane.is_some()
        || frame.stencil.is_some()
        || frame.outline.is_some()
    {
        return empty();
    }
    let bounds = element_bounds(b);
    let wanted: HashSet<_> = members.iter().map(String::as_str).collect();
    let mut contents = vec![];
    let mut titles = Vec::new();
    let mut outside = Vec::new();
    let ratio = if frame.shape == ShapeKind::Container {
        super::shapes::HEADER_RATIO
    } else {
        0.
    };
    let mut min_width = 0f64;
    let mut min_height = 0f64;
    for e in &page.elements {
        let base = e.base();
        if base.id == *id
            || base.layer_id != b.layer_id
            || matches!(e, Element::Connector(_))
            || layers::is_hidden(page, e)
        {
            continue;
        }
        let other = element_bounds(base);
        if !bounds.contains(other) {
            if !bounds.intersects(other) {
                outside.push(other);
            }
            continue;
        }
        if super::diagram_parts::header_text(frame, e) {
            if layers::is_locked(page, e)
                || base.group_id.is_some()
                || base.timeline.is_some()
                || base.protection.x
                || base.protection.y
                || base.protection.select
            {
                return empty();
            }
            let area = element_bounds(base);
            min_width = min_width.max(area.max_x - b.x + 8.);
            let offset = if b.flip_v {
                b.y + b.height - area.min_y
            } else {
                area.max_y - b.y
            };
            min_height = min_height.max((offset + 4.) / ratio);
            titles.push(e);
            continue;
        }
        // 不把锁定、分组及有独立语义的对象挤出外框。
        if !wanted.contains(base.id.as_str())
            || base.timeline.is_some()
            || base.branch_hidden
            || matches!(e,Element::Shape(s) if s.task.is_some()||s.part.is_some()||s.smart.is_some()||s.table_cell.is_some()||s.shape==ShapeKind::Container)
            || mode.is_some() && (base.protection.x || base.protection.y)
        {
            return empty();
        }
        contents.push(e);
    }
    let mut updates = Vec::new();
    let mut horizontal_margin = 16.;
    if let Some(mode) = mode.filter(|_| contents.len() > 1) {
        let index: HashMap<_, _> = contents
            .iter()
            .enumerate()
            .map(|(i, e)| (e.base().id.as_str(), i))
            .collect();
        let mut links = Vec::new();
        for e in &page.elements {
            let Element::Connector(c) = e else { continue };
            if c.topic_relation == Some(true) || layers::is_hidden(page, e) {
                continue;
            }
            if let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
                (&c.start, &c.end)
            {
                if let (Some(&i), Some(&j)) = (index.get(a.as_str()), index.get(b.as_str())) {
                    if i != j {
                        links.push((i, j))
                    }
                }
            }
        }
        if contents.len() > 1000 || contents.len() * links.len() > 600000 {
            return Err(AppError::InvalidInput("请缩小容器的整理范围".into()));
        }
        let sizes: Vec<_> = contents
            .iter()
            .map(|e| {
                let r = element_bounds(e.base());
                (r.width(), r.height())
            })
            .collect();
        if !links.is_empty() {
            horizontal_margin = 28.;
        }
        let coords = positions(
            mode,
            &sizes,
            &links,
            if links.is_empty() { 20. } else { 32. },
        );
        let min_x = coords
            .iter()
            .zip(&sizes)
            .map(|(p, s)| p.0 - s.0 / 2.)
            .reduce(f64::min)
            .unwrap();
        let min_y = coords
            .iter()
            .zip(&sizes)
            .map(|(p, s)| p.1 - s.1 / 2.)
            .reduce(f64::min)
            .unwrap();
        let height = coords
            .iter()
            .zip(&sizes)
            .map(|(p, s)| p.1 + s.1 / 2.)
            .reduce(f64::max)
            .unwrap()
            - min_y;
        let head = if b.flip_v {
            0.
        } else {
            ((height + 32.) / (1. - ratio)).max(min_height) * ratio
        };
        for (e, (x, y)) in contents.iter().zip(coords) {
            let from = element_bounds(e.base()).center();
            updates.push(ops::move_element(
                e,
                b.x + horizontal_margin + x - min_x - from.x,
                b.y + 16. + head + y - min_y - from.y,
            ));
        }
    }
    let area = if updates.is_empty() {
        contents
            .iter()
            .map(|e| element_bounds(e.base()))
            .reduce(Bounds::union)
    } else {
        updates
            .iter()
            .map(|e| element_bounds(e.base()))
            .reduce(Bounds::union)
    };
    let Some(area) = area else { return empty() };
    let mut next = frame.clone();
    let base = &mut next.base;
    base.width = (area.width() + 2. * horizontal_margin).max(min_width);
    base.height = ((area.height() + 32.) / (1. - ratio)).max(min_height);
    base.x = area.min_x - horizontal_margin;
    base.y = area.min_y - 16. - if b.flip_v { 0. } else { base.height * ratio };
    // 适应内容时只收回外框留白，成员的位置保持不动。重新排版时外框与
    // 成员整体移回纸内，再从这个落点避让外部对象。放不下就保留原布局。
    if !page.auto_expand {
        let (w, h) = (page.size.width, page.size.height);
        if updates.is_empty() {
            base.width = base.width.min(w);
            base.height = base.height.min(h);
            if ratio > 0. {
                let space = if b.flip_v { h - area.max_y } else { area.min_y };
                base.height = base.height.min(space / ratio);
            }
            if base.width < min_width || base.height < min_height {
                return empty();
            }
        } else if base.width > w || base.height > h {
            return empty();
        }
        let delta = Point::new(
            base.x.clamp(0., w - base.width) - base.x,
            base.y.clamp(0., h - base.height) - base.y,
        );
        base.translate(delta.x, delta.y);
        if updates.is_empty() {
            let body = if ratio > 0. {
                super::containers::body(base)
            } else {
                element_bounds(base)
            };
            if !body.contains(area) {
                return empty();
            }
        } else if delta != Point::ZERO {
            for item in &mut updates {
                *item = ops::move_element(item, delta.x, delta.y);
            }
        }
    }
    if !updates.is_empty() {
        let Some(delta) = container_offset(page, element_bounds(base), &outside) else {
            return empty();
        };
        if delta != Point::ZERO {
            base.translate(delta.x, delta.y);
            for item in &mut updates {
                *item = ops::move_element(item, delta.x, delta.y);
            }
        }
    }
    for title in titles {
        let dy = base.y - b.y + if b.flip_v { base.height - b.height } else { 0. };
        updates.push(ops::move_element(title, base.x - b.x, dy));
    }
    updates.push(Element::Shape(next));
    ops::update_elements(page, &updates)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{PageSize, ShapeElement, ShapeKind};

    fn page_with(shapes: &[(f64, f64, f64, f64)]) -> (Page, Vec<String>) {
        let mut page = Page::new("test", PageSize::A4_LANDSCAPE);
        let ids = shapes
            .iter()
            .map(|(x, y, w, h)| {
                let shape = ShapeElement::new(*x, *y, *w, *h, ShapeKind::Rectangle);
                let id = shape.base.id.clone();
                page.elements.push(Element::Shape(shape));
                id
            })
            .collect();
        (page, ids)
    }

    fn apply(page: &mut Page, change: &ops::ChangeSet) -> Vec<(f64, f64, f64, f64)> {
        ops::apply_elements(&mut page.elements, &change.elements);
        page.elements
            .iter()
            .map(|element| {
                let base = element.base();
                (base.x, base.y, base.width, base.height)
            })
            .collect()
    }

    fn overlaps(shapes: &[(f64, f64, f64, f64)]) -> usize {
        shapes
            .iter()
            .enumerate()
            .filter(|(i, a)| {
                shapes.iter().skip(i + 1).any(|b| {
                    a.0 < b.0 + b.2 && a.0 + a.2 > b.0 && a.1 < b.1 + b.3 && a.1 + a.3 > b.1
                })
            })
            .count()
    }

    #[test]
    fn spread_pushes_overlapping_shapes_apart_along_the_thinner_overlap() {
        // 两个矩形横向压着 20、纵向完全重合：沿横向分开，各让一半，顺序不变
        let (mut page, _) = page_with(&[(10., 10., 40., 40.), (30., 10., 40., 40.)]);
        let change = spread(&page, &[], 0.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0, "{shapes:?}");
        assert!(
            shapes[0].0 + shapes[0].2 <= shapes[1].0 + 1e-6,
            "{shapes:?}"
        );
        assert!(
            (shapes[0].0 - (10. - 10.)).abs() < 0.6 && (shapes[1].0 - (30. + 10.)).abs() < 0.6,
            "{shapes:?}"
        );
        assert!((shapes[0].1 - 10.).abs() < 1e-6, "纵向没压着就不动");
        // 竖向压着：沿竖向分开
        let (mut page, _) = page_with(&[(10., 10., 40., 40.), (10., 30., 40., 40.)]);
        let change = spread(&page, &[], 0.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0);
        assert!(
            (shapes[0].0 - 10.).abs() < 1e-6 && shapes[0].1 + shapes[0].3 <= shapes[1].1 + 1e-6,
            "{shapes:?}"
        );
        // 留出间距
        let (mut page, _) = page_with(&[(10., 10., 40., 40.), (30., 10., 40., 40.)]);
        let change = spread(&page, &[], 8.).unwrap();
        let shapes = apply(&mut page, &change);
        assert!(
            shapes[1].0 - (shapes[0].0 + shapes[0].2) >= 8. - 1.5,
            "{shapes:?}"
        );
    }

    #[test]
    fn spread_moves_only_the_selection_and_leaves_locked_and_apart_shapes_alone() {
        // 没压着的图形：空变更
        let (page, _) = page_with(&[(10., 10., 40., 40.), (200., 10., 40., 40.)]);
        assert!(spread(&page, &[], 0.).unwrap().is_empty());
        // 选区只有第二个：第一个不动，选中的那个整个让开
        let (mut page, ids) = page_with(&[(10., 10., 40., 40.), (30., 10., 40., 40.)]);
        let change = spread(&page, std::slice::from_ref(&ids[1]), 0.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0, "{shapes:?}");
        assert_eq!(shapes[0].0, 10., "选区外的不动");
        assert!(shapes[1].0 >= 50. - 1e-6, "{shapes:?}");
        // 锁定的不动
        let (mut page, _) = page_with(&[(10., 10., 40., 40.), (30., 10., 40., 40.)]);
        let Element::Shape(locked) = &mut page.elements[0] else {
            unreachable!()
        };
        locked.base.locked = true;
        let change = spread(&page, &[], 0.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0, "{shapes:?}");
        assert_eq!(shapes[0].0, 10., "锁定的不动");
        assert!(shapes[1].0 >= 50. - 1e-6, "{shapes:?}");
    }

    #[test]
    fn spread_resolves_a_pile_and_keeps_a_fixed_page_inside_its_paper() {
        // 四个叠在一起
        let (mut page, _) = page_with(&[(50., 50., 40., 40.); 4]);
        let change = spread(&page, &[], 4.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0, "{shapes:?}");
        // 固定页靠边的两个：推出去的部分按纸边截住，但照样散开
        let mut page = Page::new(
            "fixed",
            PageSize {
                width: 200.,
                height: 100.,
            },
        );
        page.auto_expand = false;
        for x in [140., 150.] {
            page.elements.push(Element::Shape(ShapeElement::new(
                x,
                30.,
                40.,
                40.,
                ShapeKind::Rectangle,
            )));
        }
        let change = spread(&page, &[], 0.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0, "{shapes:?}");
        assert!(
            shapes.iter().all(|s| s.0 >= 0. && s.0 + s.2 <= 200. + 1e-6),
            "{shapes:?}"
        );
    }

    #[test]
    fn spread_rejects_an_odd_gap() {
        let (page, _) = page_with(&[(10., 10., 40., 40.)]);
        assert!(spread(&page, &[], f64::NAN).is_err());
        assert!(spread(&page, &[], 300.).is_err());
    }
    #[test]
    fn fixed_page_keeps_fitted_frames_and_repacked_children_inside_each_corner() {
        use super::super::geom::element_bounds;
        let paper = Bounds::from_rect(0., 0., 480., 320.);
        for x in [2., 286.] {
            for y in [2., 158.] {
                let mut page = Page::new(
                    "test",
                    PageSize {
                        width: 480.,
                        height: 320.,
                    },
                );
                page.auto_expand = false;
                let frame = ShapeElement::new(x, y, 192., 160., ShapeKind::Container);
                let ids = vec![frame.base.id.clone()];
                page.elements.push(Element::Shape(frame));
                for (dx, dy) in [(6., 27.), (99., 124.)] {
                    page.elements.push(Element::Shape(ShapeElement::new(
                        x + dx,
                        y + dy,
                        88.,
                        34.,
                        ShapeKind::Rectangle,
                    )));
                }
                let before = page.clone();
                for mode in [
                    None,
                    Some(LayoutMode::Grid),
                    Some(LayoutMode::TreeDown),
                    Some(LayoutMode::TreeRight),
                    Some(LayoutMode::Circle),
                    Some(LayoutMode::Layered),
                ] {
                    let change = pack_container(&page, &ids, mode).unwrap();
                    assert!(!change.is_empty(), "{x} {y} {mode:?}");
                    ops::apply_elements(&mut page.elements, &change.elements);
                    let frame = page.elements[0].base();
                    assert!(paper.contains(element_bounds(frame)));
                    let body = super::super::containers::body(frame);
                    for member in &page.elements[1..] {
                        assert!(body.contains(element_bounds(member.base())));
                    }
                    if mode.is_none() {
                        assert_eq!(page.elements[1..], before.elements[1..]);
                    }
                    ops::apply_elements(&mut page.elements, &change.invert().elements);
                    assert_eq!(page, before);
                }
                page.size.width = 195.;
                assert!(pack_container(&page, &ids, Some(LayoutMode::Grid))
                    .unwrap()
                    .is_empty());
            }
        }
    }

    #[test]
    fn growing_frame_avoids_external_notes_without_moving_them() {
        use crate::engine::geom::element_bounds;
        use crate::engine::model::{ElementBase, TextElement, TextProps};
        let mut page = Page::new(
            "test",
            PageSize {
                width: 780.,
                height: 470.,
            },
        );
        let frame = ShapeElement::new(44., 107., 692., 274., ShapeKind::Container);
        let ids = vec![frame.base.id.clone()];
        page.elements.push(Element::Shape(frame));
        for (x, y, w, h) in [(64., 117., 500., 21.), (50., 406., 700., 20.)] {
            page.elements.push(Element::Text(TextElement {
                base: ElementBase::new(x, y, w, h),
                text: TextProps::new("说明", Default::default()),
                style: Default::default(),
            }));
        }
        for i in 0..5 {
            page.elements.push(Element::Shape(ShapeElement::new(
                60. + 130. * i as f64,
                200.,
                120.,
                84.,
                ShapeKind::Rectangle,
            )));
        }
        let before = page.clone();
        let change = pack_container(&page, &ids, Some(LayoutMode::Circle)).unwrap();
        assert!(!change.is_empty());
        ops::apply_elements(&mut page.elements, &change.elements);
        let b = element_bounds(page.elements[0].base());
        assert!(b.contains(element_bounds(page.elements[1].base())));
        assert!(!b.intersects(element_bounds(page.elements[2].base())));
        assert_eq!(page.elements[2], before.elements[2]);
        assert_eq!(
            super::super::diagram_parts::enclosed(&page, &[&page.elements[0]])
                .unwrap()
                .len(),
            5
        );
        ops::apply_elements(&mut page.elements, &change.invert().elements);
        assert_eq!(page, before);
        page.auto_expand = false;
        assert!(pack_container(&page, &ids, Some(LayoutMode::Circle))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn separate_title_does_not_become_a_grid_cell() {
        use crate::engine::model::{ElementBase, TextElement, TextProps};
        let mut page = Page::new(
            "test",
            PageSize {
                width: 780.,
                height: 470.,
            },
        );
        let frame = ShapeElement::new(44., 107., 692., 274., ShapeKind::Container);
        let ids = vec![frame.base.id.clone()];
        page.elements.push(Element::Shape(frame));
        page.elements.push(Element::Text(TextElement {
            base: ElementBase::new(64., 117., 500., 21.),
            text: TextProps::new("生产环境", Default::default()),
            style: Default::default(),
        }));
        for x in [70., 230., 398., 588.] {
            page.elements.push(Element::Shape(ShapeElement::new(
                x,
                218.,
                120.,
                84.,
                ShapeKind::Rectangle,
            )));
        }
        assert_eq!(
            super::super::diagram_parts::enclosed(&page, &[&page.elements[0]])
                .unwrap()
                .len(),
            4
        );
        let change = pack_container(&page, &ids, Some(LayoutMode::Grid)).unwrap();
        ops::apply_elements(&mut page.elements, &change.elements);
        let frame = page.elements[0].base();
        let title = page.elements[1].base();
        assert!(frame.width < 600. && frame.x + frame.width >= title.x + title.width);
        assert!(title.y + title.height <= frame.y + frame.height * 0.15);
        assert!((page.elements[2].base().y - page.elements[3].base().y).abs() < 0.001);
    }
    #[test]
    fn container_layout_keeps_header_outside_elements_and_history() {
        use crate::engine::geom::element_bounds;
        use crate::engine::model::Document;
        let mut doc = Document::new(
            "test",
            PageSize {
                width: 800.,
                height: 600.,
            },
        );
        let frame = ShapeElement::new(10., 20., 400., 300., ShapeKind::Container);
        let ids = vec![frame.base.id.clone()];
        doc.pages[0].elements.push(Element::Shape(frame));
        for x in [30., 100., 180., 460.] {
            doc.pages[0].elements.push(Element::Shape(ShapeElement::new(
                x,
                100.,
                80.,
                40.,
                ShapeKind::Rectangle,
            )));
        }
        let old = doc.pages[0].clone();
        for mode in [
            None,
            Some(LayoutMode::Grid),
            Some(LayoutMode::Layered),
            Some(LayoutMode::TreeDown),
            Some(LayoutMode::TreeRight),
            Some(LayoutMode::Circle),
        ] {
            let change = pack_container(&doc.pages[0], &ids, mode).unwrap();
            change.apply(&mut doc).unwrap();
            let elements = &doc.pages[0].elements;
            let f = elements[0].base();
            for (i, item) in elements[1..4].iter().enumerate() {
                let area = element_bounds(item.base());
                assert!(area.min_y >= f.y + f.height * 0.15 + 15.99);
                assert!(element_bounds(f).contains(area));
                if mode.is_some() {
                    assert!(!elements[1..1 + i]
                        .iter()
                        .any(|prev| element_bounds(prev.base()).intersects(area)));
                } else {
                    assert_eq!(item, &old.elements[1 + i]);
                }
            }
            assert_eq!(elements[4], old.elements[4]);
            change.invert().apply(&mut doc).unwrap();
            assert_eq!(doc.pages[0], old);
        }
        super::super::protection::base_mut(&mut doc.pages[0].elements[1]).locked = true;
        assert!(pack_container(&doc.pages[0], &ids, Some(LayoutMode::Grid))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn layouts_preserve_anchors_and_do_not_overlap() {
        let mut page = Page::new(
            "test",
            PageSize {
                width: 842.,
                height: 595.,
            },
        );
        for i in 0..25 {
            let mut shape = ShapeElement::new(30., 30., 80. + i as f64, 50., ShapeKind::Rectangle);
            shape.base.locked = i == 0;
            page.elements.push(Element::Shape(shape));
        }
        for mode in [
            LayoutMode::TreeDown,
            LayoutMode::TreeRight,
            LayoutMode::Layered,
            LayoutMode::Grid,
            LayoutMode::Circle,
        ] {
            let change = arrange(&page, &[], &LayoutPlan { mode, gap: 20. }).unwrap();
            let mut next = page.clone();
            ops::apply_elements(&mut next.elements, &change.elements);
            assert_eq!(next.elements[0], page.elements[0]);
            let ids = next
                .elements
                .iter()
                .map(|e| e.base().id.as_str())
                .collect::<Vec<_>>();
            let units = ops::arrange_units(&next, &ids).unwrap();
            for (i, u) in units.iter().enumerate() {
                assert!(units[..i].iter().all(|o| !o.bounds.intersects(u.bounds)));
            }
        }
    }
    #[test]
    fn five_hundred_nodes() {
        let mut page = Page::new(
            "test",
            PageSize {
                width: 842.,
                height: 595.,
            },
        );
        use crate::engine::{
            geom::element_bounds,
            model::{ConnectorElement, ConnectorKind, ElementBase, PortRef},
            render,
            routing::Route,
        };
        for i in 0..500 {
            let mut node = ShapeElement::new(
                0.,
                0.,
                80. + (i % 5) as f64 * 8.,
                40. + (i % 3) as f64 * 5.,
                ShapeKind::Rectangle,
            );
            if i < 2 {
                node.base.group_id = Some("anchor".into());
                node.base.locked = i == 0;
                node.base.x = 90. * i as f64;
            }
            page.elements.push(Element::Shape(node));
        }
        for i in 1..500 {
            let port = |id: usize| Endpoint::Port {
                element_id: page.elements[id].base().id.clone(),
                port: PortRef::Auto,
            };
            page.elements.push(Element::Connector(ConnectorElement {
                base: ElementBase::new(0., 0., 1., 1.),
                connector: ConnectorKind::Orthogonal,
                start: port((i - 1) / 2),
                end: port(i),
                waypoints: if i == 3 {
                    vec![Point::new(8., -64.)]
                } else {
                    vec![]
                },
                style: Default::default(),
                text: None,
                avoid: true,
                added: None,
                lane_divider: None,
                topic_relation: None,
                detached_dirs: None,
                parallel: None,
                flow_animation: None,
                samples: vec![],
            }));
        }
        for mode in [
            LayoutMode::TreeDown,
            LayoutMode::TreeRight,
            LayoutMode::Layered,
            LayoutMode::Grid,
            LayoutMode::Circle,
        ] {
            let start = std::time::Instant::now();
            let change = arrange(&page, &[], &LayoutPlan { mode, gap: 32. }).unwrap();
            let elapsed = start.elapsed();
            println!("{mode:?} 500 nodes, 499 edges: {elapsed:?}");
            if std::env::var_os("EM_LAYOUT_GATE").is_some() {
                assert!(
                    elapsed <= std::time::Duration::from_millis(200),
                    "{mode:?} {elapsed:?}"
                );
            }
            let mut next = page.clone();
            ops::apply_elements(&mut next.elements, &change.elements);
            assert_eq!(next.elements[..2], page.elements[..2]);
            assert_eq!(next.elements[500..], page.elements[500..]);
            let boxes = next.elements[..500]
                .iter()
                .map(|e| element_bounds(e.base()))
                .collect::<Vec<_>>();
            for i in 2..500 {
                let a = boxes[i];
                for b in &boxes[..i] {
                    let x = (a.min_x - b.max_x).max(b.min_x - a.max_x).max(0.);
                    let y = (a.min_y - b.max_y).max(b.min_y - a.max_y).max(0.);
                    assert!(x.hypot(y) >= 31.99999, "{mode:?} {a:?} {b:?}");
                }
            }
            let Element::Connector(c) = &next.elements[502] else {
                panic!()
            };
            let Route::Polyline(path) = render::route_of(&next, c) else {
                panic!()
            };
            assert!(
                crate::engine::geom::hit::distance_to_polyline(c.waypoints[0], &path) < 1e-6,
                "{mode:?} {path:?}"
            );
            for segment in path.windows(2) {
                let edge = Bounds::from_points(segment.iter().copied()).unwrap();
                assert!(
                    !boxes.iter().any(|b| b.expand(-0.01).intersects(edge)),
                    "{mode:?} {edge:?}"
                );
            }
        }
    }
}
