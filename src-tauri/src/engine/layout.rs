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
    let wanted: HashSet<_> = ids.iter().map(String::as_str).collect();
    let by_id: HashMap<_, _> = page
        .elements
        .iter()
        .map(|e| (e.base().id.as_str(), e))
        .collect();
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
        super::containers::layout_units(page, &by_id, ops::arrange_units(page, &candidates)?);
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
