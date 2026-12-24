//! 排列面板中的表格是一整个矩形。所有格子共享局部坐标系、缩放比例和旋转中心。
use super::grid_id;
use crate::engine::geom::{element_bounds, element_center, to_document, to_local, Bounds, Point};
use crate::engine::model::{Element, ElementBase, Page};
use crate::engine::{layers, ops, protection::base_mut, render};
use std::collections::{HashMap, HashSet};

/// 在任意格的局部坐标系里求整表外框，不依赖图层顺序和单元格的合并方式。
fn frame(cells: &[&Element]) -> Option<ElementBase> {
    let first = cells.first()?.base();
    let mut base = first.clone();
    let mut local = Bounds::from_rect(0., 0., first.width, first.height);
    for cell in cells {
        let b = cell.base();
        if b.rotation != first.rotation || b.width <= 0. || b.height <= 0. {
            return None;
        }
        let p = to_local(first, element_center(b));
        local = local.union(Bounds::from_rect(
            p.x - b.width / 2.,
            p.y - b.height / 2.,
            b.width,
            b.height,
        ));
        base.protection.width |= b.protection.width;
        base.protection.height |= b.protection.height;
        base.protection.aspect |= b.protection.aspect;
        base.protection.rotation |= b.protection.rotation;
    }
    let center = to_document(first, local.center());
    base.width = local.width();
    base.height = local.height();
    base.x = center.x - base.width / 2.;
    base.y = center.y - base.height / 2.;
    Some(base)
}

pub(crate) fn reference(page: &Page, element: &Element) -> Option<ElementBase> {
    let Some(group) = grid_id(element) else {
        return (!matches!(element, Element::Connector(_))).then(|| element.base().clone());
    };
    let cells: Vec<_> = page
        .elements
        .iter()
        .filter(|e| grid_id(e) == Some(group))
        .collect();
    frame(&cells)
}

/// 回显的宽高取焦点表格自身，定位使用实际参与排列的对象。
pub(crate) fn metrics(page: &Page, selected: &[&Element]) -> Option<(Point, f64, f64)> {
    let focus = *selected.last()?;
    grid_id(focus)?;
    let base = reference(page, focus)?;
    let bounds = if selected.iter().all(|e| grid_id(e) == grid_id(focus)) {
        element_bounds(&base)
    } else {
        let groups: HashSet<_> = selected
            .iter()
            .filter_map(|e| e.base().group_id.as_deref())
            .collect();
        let ids: HashSet<_> = selected.iter().map(|e| &e.base().id).collect();
        page.elements
            .iter()
            .filter(|e| {
                !layers::is_locked(page, e)
                    && !layers::is_hidden(page, e)
                    && (ids.contains(&e.base().id)
                        || e.base()
                            .group_id
                            .as_deref()
                            .is_some_and(|g| groups.contains(g)))
            })
            .map(|e| element_bounds(&render::presented_base(page, e)))
            .reduce(Bounds::union)?
    };
    Some((
        Point::new(bounds.min_x, bounds.min_y),
        base.width,
        base.height,
    ))
}

/// 非表格对象沿用原有的逐元素变换。一个表格只计算一次整表变换，所有格子同步映射。
pub(crate) fn transform_boxes(
    page: &Page,
    ids: &[&str],
    reference: Option<&Element>,
    edit: impl Fn(&mut ElementBase) -> bool,
) -> Vec<Element> {
    let ids: HashSet<_> = ids.iter().copied().collect();
    let mut tables: HashMap<&str, Vec<&Element>> = HashMap::new();
    let mut updated = Vec::new();
    for e in &page.elements {
        if let Some(group) = grid_id(e) {
            tables.entry(group).or_default().push(e);
        } else if ids.contains(e.base().id.as_str())
            && !matches!(e, Element::Connector(_))
            && !reference.is_some_and(|r| r.base().id == e.base().id)
        {
            let mut next = e.clone();
            if edit(base_mut(&mut next)) {
                updated.push(next);
            }
        }
    }
    for (group, cells) in tables {
        if reference.and_then(grid_id) == Some(group)
            || cells.iter().any(|e| {
                !ids.contains(e.base().id.as_str())
                    || layers::is_locked(page, e)
                    || layers::is_hidden(page, e)
            })
        {
            continue;
        }
        let Some(before) = frame(&cells) else {
            continue;
        };
        let mut after = before.clone();
        if !edit(&mut after) || before == after {
            continue;
        }
        let (sx, sy) = (after.width / before.width, after.height / before.height);
        let start = updated.len();
        for cell in cells {
            let b = cell.base();
            let local = to_local(&before, element_center(b));
            let center = to_document(&after, Point::new(local.x * sx, local.y * sy));
            let mut next = cell.clone();
            let n = base_mut(&mut next);
            n.width *= sx;
            n.height *= sy;
            n.x = center.x - n.width / 2.;
            n.y = center.y - n.height / 2.;
            n.rotation = after.rotation;
            if (sx != 1. && n.width < ops::MIN_ELEMENT_SIZE)
                || (sy != 1. && n.height < ops::MIN_ELEMENT_SIZE)
                || (b.protection.x && (n.x - b.x).abs() > 1e-6)
                || (b.protection.y && (n.y - b.y).abs() > 1e-6)
            {
                updated.truncate(start);
                break;
            }
            updated.push(next);
        }
    }
    updated
}
