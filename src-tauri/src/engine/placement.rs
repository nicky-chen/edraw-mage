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
    // 固定页先把首选位置移回纸内，再约束级联搜索。这样满页退回零偏移时也不会出界。
    let (wanted, within) = if page.auto_expand {
        (wanted, within)
    } else {
        let paper = Bounds::from_rect(0., 0., page.size.width, page.size.height);
        let fitted = fit_at(wanted, paper, 1.);
        let limit = within
            .and_then(|view| on_paper(page, view))
            .filter(|v| v.width() >= fitted.width() && v.height() >= fitted.height())
            .unwrap_or(paper);
        (fit_at(fitted, limit, 1.), Some(limit))
    };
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

/// 旧图的容器或当前可视区可能跨出纸边。交集为空时不反向构造矩形。
fn on_paper(page: &Page, mut area: Bounds) -> Option<Bounds> {
    if !page.auto_expand {
        area.min_x = area.min_x.max(0.);
        area.min_y = area.min_y.max(0.);
        area.max_x = area.max_x.min(page.size.width);
        area.max_y = area.max_y.min(page.size.height);
    }
    (area.width() > 0. && area.height() > 0.).then_some(area)
}

/// 尽量保留尺寸和指针中心，只有整块区域都放不下时才等比缩小。
fn fit_at(wanted: Bounds, area: Bounds, factor: f64) -> Bounds {
    if factor == 1. && area.contains(wanted) {
        return wanted;
    }
    let scale = (area.width() / wanted.width())
        .min(area.height() / wanted.height())
        .min(1.)
        * factor;
    let w = (wanted.width() * scale).min(area.width());
    let h = (wanted.height() * scale).min(area.height());
    let pointer = wanted.center();
    Bounds::from_rect(
        (pointer.x - w / 2.).min(area.max_x - w).max(area.min_x),
        (pointer.y - h / 2.).min(area.max_y - h).max(area.min_y),
        w,
        h,
    )
}

/// 绘图工具单击以指针为中心。矩形和椭圆沿用绘图工具预设，其余读取内置符号表。
pub(crate) fn drawing_click(shape: ShapeKind, at: Point) -> Bounds {
    let (width, height) = match shape {
        ShapeKind::Rectangle => (100., 22.),
        ShapeKind::Ellipse => (160., 100.),
        _ => (shape.def().width, shape.def().height),
    };
    Bounds::from_rect(at.x - width / 2., at.y - height / 2., width, height)
}

/// 指定放置范围时保留点击位置，不参与图库的级联避让。手动拖绘不传范围。
pub(crate) fn drawn_shape(page: &Page, wanted: Bounds, within: Option<Bounds>) -> Bounds {
    within
        .and_then(|area| on_paper(page, area))
        .map_or(wanted, |area| fit_at(wanted, area, 1.))
}

/// 文本框不参与图库避让。固定页只把越界部分移回纸内，不改变正常落点。
pub(crate) fn place_text(page: &Page, base: &mut super::model::ElementBase) {
    if !page.auto_expand {
        base.width = base.width.min(page.size.width);
        base.height = base.height.min(page.size.height);
        base.x = base.x.clamp(0., page.size.width - base.width);
        base.y = base.y.clamp(0., page.size.height - base.height);
    }
}

/// 横排按行高、竖排按列宽伸缩。先沿文字框自身的轴保持对齐锚点，再向纸内让位。
pub(crate) fn fit_text_box(page: &Page, text: &mut super::model::TextElement, extent: f64) {
    use super::geom::{resize::limit_resize, rotate_vector};
    use super::model::{TextAlign, VAlign};
    use super::protection::ProtectionAspect;

    let style = &text.text.style;
    let base = &mut text.base;
    let protected = base.protects(ProtectionAspect::X) || base.protects(ProtectionAspect::Y);
    let before = protected.then(|| base.clone());
    let vertical = style.vertical();
    let axis = if vertical {
        Point::new(1., 0.)
    } else {
        Point::new(0., 1.)
    };
    let direction = rotate_vector(axis, base.rotation);
    let anchor = if vertical {
        match style.align {
            TextAlign::Left | TextAlign::Justify => 0.,
            TextAlign::Center => 0.5,
            TextAlign::Right => 1.,
        }
    } else {
        match style.v_align {
            VAlign::Top => 0.,
            VAlign::Middle => 0.5,
            VAlign::Bottom => 1.,
        }
    };
    let mut growth = extent - if vertical { base.width } else { base.height };
    let area = (!page.auto_expand).then(|| {
        let old = element_bounds(base);
        let paper = Bounds::from_rect(0., 0., page.size.width, page.size.height).union(old);
        // 旋转后，本地增长量在纸面两个方向上都有投影。只限制框，不改正文。
        for (component, room) in [
            (direction.x.abs(), paper.width() - old.width()),
            (direction.y.abs(), paper.height() - old.height()),
        ] {
            if component > 1e-9 {
                growth = growth.min(room.max(0.) / component);
            }
        }
        paper
    });
    base.width += axis.x * growth;
    base.height += axis.y * growth;
    base.x += growth * (direction.x * (0.5 - anchor) - axis.x * 0.5);
    base.y += growth * (direction.y * (0.5 - anchor) - axis.y * 0.5);
    if let Some(paper) = area {
        let rect = element_bounds(base);
        base.x += (paper.min_x - rect.min_x).max(0.) + (paper.max_x - rect.max_x).min(0.);
        base.y += (paper.min_y - rect.min_y).max(0.) + (paper.max_y - rect.max_y).min(0.);
    }
    if let Some(before) = before {
        if base.protects(ProtectionAspect::X) {
            base.x = before.x;
        }
        if base.protects(ProtectionAspect::Y) {
            base.y = before.y;
        }
        if let Some(paper) = area {
            limit_resize(&before, base, paper, true);
        }
    }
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
    let body = on_paper(page, containers::body(frame.base()))?;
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
    let pointer = wanted.center();
    for factor in [1., 0.9, 0.8, 0.7, 0.6] {
        let rect = fit_at(wanted, area, factor);
        if let Some(free) = nearest_slot(area, rect, &occupied, pointer) {
            return Some((free, body, owner));
        }
    }
    // 满框时允许明确叠放，仍保证预览与松手的位置一致。
    Some((fit_at(wanted, area, 1.), body, owner))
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
    fn fixed_drop_clamps_all_edges_and_cascades_inward() {
        let mut page = fixture();
        page.elements.clear();
        page.auto_expand = false;
        let paper = Bounds::from_rect(0., 0., 780., 470.);
        for (x, y) in [(-75., -45.), (695., -45.), (-75., 415.), (695., 415.)] {
            let wanted = Bounds::from_rect(x, y, 160., 100.);
            let first = place(&page, wanted, None).0;
            assert!(paper.contains(first));
            assert_eq!((first.width(), first.height()), (160., 100.));
            page.elements.push(Element::Shape(ShapeElement::new(
                first.min_x,
                first.min_y,
                160.,
                100.,
                ShapeKind::Rectangle,
            )));
            let second = place(&page, wanted, None).0;
            assert!(paper.contains(second) && !first.intersects(second));
            page.elements.clear();
        }
        let wanted = Bounds::from_rect(735., 435., 160., 100.);
        let view = Bounds::from_rect(730., 400., 220., 200.);
        assert!(paper.contains(place(&page, wanted, Some(view)).0));
        let large = place(&page, Bounds::from_rect(-560., -100., 1600., 800.), None).0;
        assert!(paper.contains(large));
        assert_eq!((large.width(), large.height()), (780., 390.));
        page.auto_expand = true;
        assert_eq!(place(&page, wanted, None).0, wanted);
    }

    #[test]
    fn fixed_drop_fits_inside_visible_part_of_an_overflowing_container() {
        let mut page = fixture();
        page.auto_expand = false;
        page.size.width = 300.;
        page.size.height = 260.;
        let Element::Shape(frame) = &mut page.elements[0] else {
            unreachable!()
        };
        frame.auto_members = Some(true);
        let id = frame.base.id.clone();
        let (rect, body, owner) = place(&page, Bounds::from_rect(174., 185., 240., 140.), None);
        let body = body.unwrap();
        assert_eq!(owner, Some(id));
        assert_eq!((body.max_x, body.max_y), (300., 260.));
        assert!(body.contains(rect));
        assert!((rect.width() / rect.height() - 240. / 140.).abs() < 1e-8);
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
