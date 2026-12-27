//! 图库预览、落图与图片拖入共用的放置规则。
use super::{
    containers,
    geom::{cascade_offset, element_bounds, Bounds, Point},
    layers,
    model::{Element, Page, ShapeElement, ShapeKind},
    render,
};

/// 显式拖放不给可视区。点击插入仍从可视区中心向外逐圈找空位。
pub fn place(
    page: &Page,
    wanted: Bounds,
    within: Option<Bounds>,
) -> (Bounds, Option<Bounds>, Option<String>) {
    if within.is_none() && wanted.width() > 0. && wanted.height() > 0. {
        if let Some((rect, body, owner)) = in_container(page, wanted) {
            return (rect, Some(body), owner);
        }
    }
    let obstacles: Vec<_> = page
        .elements
        .iter()
        .filter(|e| !layers::is_hidden(page, e))
        .map(|e| element_bounds(&render::presented_base(page, e)))
        .collect();
    (
        wanted.translate(cascade_offset(wanted, &obstacles, 20., 8., 60, within)),
        None,
        None,
    )
}

/// 普通画布快速添加保留图形尺寸和出线间距，优先在与出线垂直的方向找空位。
pub fn place_connected(page: &Page, shape: &mut ShapeElement, vertical: bool) {
    let wanted = element_bounds(&shape.base);
    let (w, h) = (shape.base.width, shape.base.height);
    let paper = Bounds::from_rect(0., 0., page.size.width, page.size.height);
    let area = if page.auto_expand {
        paper.union(wanted)
    } else {
        paper
    };
    let rect = Bounds::from_rect(
        wanted.min_x.min(area.max_x - w).max(area.min_x),
        wanted.min_y.min(area.max_y - h).max(area.min_y),
        w,
        h,
    );
    let mut occupied: Vec<_> = page
        .elements
        .iter()
        .filter(|e| !matches!(e, Element::Connector(_)) && !layers::is_hidden(page, e))
        .map(|e| element_bounds(e.base()))
        .filter(|b| !(b.width() > 2. * w && b.height() > 2. * h && b.contains(rect)))
        .collect();
    if !occupied.iter().any(|b| b.intersects(rect.expand(3.))) {
        shape.base.x = rect.min_x;
        shape.base.y = rect.min_y;
        return;
    }
    let strip = if vertical {
        Bounds::from_rect(area.min_x, rect.min_y, area.width(), h)
    } else {
        Bounds::from_rect(rect.min_x, area.min_y, w, area.height())
    };
    occupied.sort_by(|a, b| a.min_x.total_cmp(&b.min_x));
    let point = rect.center();
    let slot = nearest_slot(strip, rect, &occupied, point)
        .or_else(|| nearest_slot(area, rect, &occupied, point))
        .unwrap_or_else(|| {
            // 整页放不下时，只有允许自动扩展的页面才向外续一行或一列。
            if !page.auto_expand {
                return rect;
            }
            let extent = occupied.into_iter().fold(paper, Bounds::union);
            if vertical {
                Bounds::from_rect(extent.max_x + 6., rect.min_y, w, h)
            } else {
                Bounds::from_rect(rect.min_x, extent.max_y + 6., w, h)
            }
        });
    shape.base.x = slot.min_x;
    shape.base.y = slot.min_y;
}

fn in_container(page: &Page, wanted: Bounds) -> Option<(Bounds, Bounds, Option<String>)> {
    let layer = layers::target_layer(page);
    // 从顶层向下拾取，不能把普通矩形、表格单元、泳道或符号包的内置替身当作容器。
    let frame = page
        .elements
        .iter()
        .rev()
        .filter(|e| {
            let Element::Shape(s) = e else { return false };
            let b = &s.base;
            s.shape == ShapeKind::Container
                && b.layer_id == layer
                && b.rotation == 0.
                && b.group_id.is_none()
                && s.stencil.is_none()
                && s.outline.is_none()
                && s.vertical_lane.is_none()
                && s.part.is_none()
                && s.table_cell.is_none()
                && !layers::is_hidden(page, e)
                && !layers::is_locked(page, e)
                && element_bounds(b).contains_point(wanted.center())
        })
        .min_by(|a, b| {
            (a.base().width * a.base().height).total_cmp(&(b.base().width * b.base().height))
        })?;
    let owner = containers::automatic(page, frame).then(|| frame.base().id.clone());
    let outer = element_bounds(frame.base());
    let body = containers::body(frame.base());
    if body.width() < 1. || body.height() < 1. {
        return None;
    }
    let padding = 4f64.min(body.width().min(body.height()) * 0.05);
    let area = body.expand(-padding);
    let mut occupied: Vec<_> = page
        .elements
        .iter()
        .filter(|e| !matches!(e, Element::Connector(_)) && !layers::is_hidden(page, e))
        .map(|e| element_bounds(e.base()))
        .filter(|b| !b.contains(outer) && b.intersects(area))
        .collect();
    occupied.sort_by(|a, b| a.min_x.total_cmp(&b.min_x));
    let fit = (area.width() / wanted.width())
        .min(area.height() / wanted.height())
        .min(1.);
    let pointer = wanted.center();
    let rect_at = |scale: f64| {
        let w = wanted.width() * scale;
        let h = wanted.height() * scale;
        // 先限右下再限左上，避免贴边时浮点误差导致 clamp 上下界倒置。
        Bounds::from_rect(
            (pointer.x - w / 2.).min(area.max_x - w).max(area.min_x),
            (pointer.y - h / 2.).min(area.max_y - h).max(area.min_y),
            w,
            h,
        )
    };
    for factor in [1., 0.9, 0.8, 0.7, 0.6] {
        let rect = rect_at(fit * factor);
        if let Some(free) = nearest_slot(area, rect, &occupied, pointer) {
            return Some((free, body, owner));
        }
    }
    // 满框时允许明确叠放，仍保证预览与松手的位置一致。
    Some((rect_at(fit), body, owner))
}

/// 最近空位的纵坐标要么是指针所在行，要么紧邻一个障碍的上/下沿。
/// 每行按从左到右的顺序扫描空隙，限制候选行数，避免密集图拖动时反复全量搜索。
fn nearest_slot(area: Bounds, rect: Bounds, occupied: &[Bounds], pointer: Point) -> Option<Bounds> {
    const GAP: f64 = 6.;
    let (w, h) = (rect.width(), rect.height());
    let mut rows = vec![rect.min_y, area.min_y, area.max_y - h];
    for b in occupied {
        rows.extend([b.min_y - GAP - h, b.max_y + GAP]);
    }
    rows.retain(|&y| y >= area.min_y && y + h <= area.max_y + 1e-8);
    rows.sort_by(|a, b| {
        (a - rect.min_y)
            .abs()
            .total_cmp(&(b - rect.min_y).abs())
            .then(a.total_cmp(b))
    });
    rows.dedup();
    let mut best = None;
    let mut distance = f64::INFINITY;
    for y in rows.into_iter().take(96) {
        if (y + h / 2. - pointer.y).abs() >= distance {
            break;
        }
        let mut consider = |left: f64, right: f64| {
            if right - left + 1e-8 < w {
                return;
            }
            let at = Bounds::from_rect(rect.min_x.min(right - w).max(left), y, w, h);
            let d = at.center().dist(pointer);
            if d < distance {
                distance = d;
                best = Some(at);
            }
        };
        let mut left = area.min_x;
        for b in occupied {
            if b.max_y + GAP <= y + 1e-8 || b.min_y - GAP >= y + h - 1e-8 {
                continue;
            }
            consider(left, b.min_x - GAP);
            left = left.max(b.max_x + GAP);
            if left + w > area.max_x + 1e-8 {
                break;
            }
        }
        consider(left, area.max_x);
    }
    best
}

#[cfg(test)]
mod tests {
    use super::super::model::{PageSize, ShapeElement};
    use super::*;
    fn fixture() -> Page {
        let mut page = Page::new(
            "落点",
            PageSize {
                width: 780.,
                height: 470.,
            },
        );
        page.elements.push(Element::Shape(ShapeElement::new(
            44.,
            107.,
            692.,
            274.,
            ShapeKind::Container,
        )));
        page
    }

    #[test]
    fn free_drop_preserves_size_and_click_still_cascades() {
        let page = fixture();
        let wanted = Bounds::from_rect(185., 230., 160., 100.);
        assert_eq!(place(&page, wanted, None).0, wanted);
        let (click, target, _) =
            place(&page, wanted, Some(Bounds::from_rect(0., 0., 1600., 1600.)));
        assert!(target.is_none());
        assert!(!click.intersects(element_bounds(page.elements[0].base())));
    }

    #[test]
    fn constrained_drop_avoids_header_even_when_flipped_and_scales_to_fit() {
        let mut page = fixture();
        for flip in [false, true] {
            if let Element::Shape(s) = &mut page.elements[0] {
                s.base.flip_v = flip;
            }
            let (rect, target, _) =
                place(&page, Bounds::from_rect(-200., -100., 1000., 650.), None);
            let body = target.unwrap();
            assert!(body.contains(rect));
            assert!((rect.width() / rect.height() - 1000. / 650.).abs() < 1e-8);
            assert_eq!(body.min_y == 107., flip);
        }
    }

    #[test]
    fn full_container_keeps_the_drop_inside_and_hidden_frame_does_not_catch_it() {
        let mut page = fixture();
        page.elements.push(Element::Shape(ShapeElement::new(
            45.,
            149.,
            690.,
            231.,
            ShapeKind::Rectangle,
        )));
        let wanted = Bounds::from_rect(640., 335., 160., 80.);
        let (rect, target, _) = place(&page, wanted, None);
        assert!(target.unwrap().contains(rect));
        assert_eq!(rect.width(), 160.);
        page.default_layer.visible = false;
        assert_eq!(place(&page, wanted, None), (wanted, None, None));
    }

    #[test]
    fn crowded_drop_fits_between_members_and_bottom_edge_without_touching_members() {
        let mut page = fixture();
        for (x, y) in [
            (70., 218.),
            (230., 218.),
            (398., 168.),
            (398., 280.),
            (588., 218.),
        ] {
            page.elements.push(Element::Shape(ShapeElement::new(
                x,
                y,
                120.,
                84.,
                ShapeKind::Rectangle,
            )));
        }
        let (rect, target, _) = place(&page, Bounds::from_rect(168., 271., 160., 100.), None);
        assert!(target.unwrap().contains(rect));
        assert_eq!(rect, Bounds::from_rect(200., 308., 96., 60.));
        assert!(page.elements[1..]
            .iter()
            .all(|e| !element_bounds(e.base()).intersects(rect)));
    }
}
