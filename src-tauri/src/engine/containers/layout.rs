//! 布局容器：子项排布开着的容器（`ShapeElement.child_layout`），成员增减、挪动、改大小之后自动按
//! 排布重排，装不下时容器长大。每次修改提交之后对页面上所有这类容器跑一遍；已经排好的什么都不动。
//! 只动能动的成员（锁定的、位置受保护的、藏在层里的、转过的留在原地、不占位），顺序按成员现在
//! 的位置定——拖动成员改顺序，松手后排布把它吸到新位置上。

use super::{can_follow, direct};
use crate::engine::geom::{element_bounds, Bounds, Point};
use crate::engine::layers;
use crate::engine::model::{ChildLayout, Element, Page};
use crate::engine::protection::{base_mut, ProtectionAspect};

/// 成员离容器边的留白（pt）。
pub(crate) const PAD: f64 = 16.0;
/// 位置差小于这个值就不算动（pt）。
const EPSILON: f64 = 0.01;

/// 页面上所有开了子项排布的容器各排一遍；有东西动了返回 true。
pub(crate) fn reflow(page: &mut Page) -> bool {
    let containers: Vec<(String, ChildLayout)> = page
        .elements
        .iter()
        .filter_map(|e| match e {
            Element::Shape(s) if s.base.rotation == 0.0 => {
                Some((s.base.id.clone(), s.child_layout.as_deref().copied()?))
            }
            _ => None,
        })
        .collect();
    if containers.is_empty() {
        return false;
    }
    let mut moved = false;
    // 两遍：里层的布局容器先按自己的成员定下尺寸，外层再按它的实际大小排
    for _ in 0..2 {
        for (id, layout) in &containers {
            if reflow_one(page, id, layout) {
                moved = true;
            }
        }
    }
    moved
}

/// 页面上有没有开着子项排布的容器：没有就不用在每次提交之后跑一遍。
pub(crate) fn any(page: &Page) -> bool {
    page.elements
        .iter()
        .any(|e| matches!(e, Element::Shape(s) if s.child_layout.is_some()))
}

/// 成员能不能跟着排：容器的直接成员、能动、没转。
fn movable(page: &Page, frame: &Element, e: &Element) -> bool {
    direct(frame, e)
        && can_follow(page, e)
        && !e.base().locked
        && e.base().rotation == 0.0
        && !e.base().protects(ProtectionAspect::X)
        && !e.base().protects(ProtectionAspect::Y)
        && !layers::is_locked(page, e)
}

fn reflow_one(page: &mut Page, id: &str, layout: &ChildLayout) -> bool {
    let Some(index) = page.elements.iter().position(|e| e.base().id == id) else {
        return false;
    };
    let Element::Shape(frame) = &page.elements[index] else {
        return false;
    };
    let origin = element_bounds(&frame.base);
    let frame_grow_x = frame.base.locked || frame.base.protects(ProtectionAspect::Width);
    let frame_grow_y = frame.base.locked || frame.base.protects(ProtectionAspect::Height);
    let frame_index = index;
    // 按现在的位置定顺序：横排先比 x，竖排与网格（按行读）先比 y——排好之后再排一遍顺序不变
    let by_row = matches!(layout, ChildLayout::Row { .. });
    let mut members: Vec<(usize, Bounds)> = page
        .elements
        .iter()
        .enumerate()
        .filter(|(_, e)| movable(page, &page.elements[frame_index], e))
        .map(|(index, e)| (index, element_bounds(e.base())))
        .collect();
    members.sort_by(|(_, a), (_, b)| {
        if by_row {
            a.min_x
                .total_cmp(&b.min_x)
                .then(a.min_y.total_cmp(&b.min_y))
        } else {
            a.min_y
                .total_cmp(&b.min_y)
                .then(a.min_x.total_cmp(&b.min_x))
        }
    });
    let (targets, needed) = match layout {
        ChildLayout::Row { gap } => row(&members, origin, *gap),
        ChildLayout::Column { gap } => column(&members, origin, *gap),
        ChildLayout::Grid { columns, gap } => grid(&members, origin, (*columns).max(1), *gap),
    };
    let mut moved = false;
    for (index, target) in targets {
        let base = base_mut(&mut page.elements[index]);
        if (base.x - target.x).abs() >= EPSILON || (base.y - target.y).abs() >= EPSILON {
            base.x = target.x;
            base.y = target.y;
            moved = true;
        }
    }
    // 装不下就长大；只长不缩（留白是用户留的）
    let Element::Shape(frame) = &mut page.elements[frame_index] else {
        return moved;
    };
    if !frame_grow_x && needed.0 > origin.width() + EPSILON {
        frame.base.width = needed.0;
        moved = true;
    }
    if !frame_grow_y && needed.1 > origin.height() + EPSILON {
        frame.base.height = needed.1;
        moved = true;
    }
    moved
}

/// 横排：从左到右排成一行，竖直居中。返回各成员的左上角与容器至少要多大。
fn row(members: &[(usize, Bounds)], origin: Bounds, gap: f64) -> (Vec<(usize, Point)>, (f64, f64)) {
    let inner = origin.height() - 2.0 * PAD;
    let mut x = origin.min_x + PAD;
    let mut targets = Vec::with_capacity(members.len());
    let mut tallest: f64 = 0.0;
    for &(index, bounds) in members {
        targets.push((
            index,
            Point::new(
                x,
                origin.min_y + PAD + (inner - bounds.height()).max(0.0) / 2.0,
            ),
        ));
        x += bounds.width() + gap;
        tallest = tallest.max(bounds.height());
    }
    let width = if members.is_empty() {
        0.0
    } else {
        x - gap - origin.min_x + PAD
    };
    (targets, (width, tallest + 2.0 * PAD))
}

/// 竖排：从上到下排成一列，水平居中。
fn column(
    members: &[(usize, Bounds)],
    origin: Bounds,
    gap: f64,
) -> (Vec<(usize, Point)>, (f64, f64)) {
    let inner = origin.width() - 2.0 * PAD;
    let mut y = origin.min_y + PAD;
    let mut targets = Vec::with_capacity(members.len());
    let mut widest: f64 = 0.0;
    for &(index, bounds) in members {
        targets.push((
            index,
            Point::new(
                origin.min_x + PAD + (inner - bounds.width()).max(0.0) / 2.0,
                y,
            ),
        ));
        y += bounds.height() + gap;
        widest = widest.max(bounds.width());
    }
    let height = if members.is_empty() {
        0.0
    } else {
        y - gap - origin.min_y + PAD
    };
    (targets, (widest + 2.0 * PAD, height))
}

/// 网格：每行 `columns` 个，格子取最大的成员那么大，成员在格子里左上对齐。
fn grid(
    members: &[(usize, Bounds)],
    origin: Bounds,
    columns: u32,
    gap: f64,
) -> (Vec<(usize, Point)>, (f64, f64)) {
    let cell_w = members.iter().map(|(_, b)| b.width()).fold(0.0, f64::max);
    let cell_h = members.iter().map(|(_, b)| b.height()).fold(0.0, f64::max);
    let columns = columns as usize;
    let rows = members.len().div_ceil(columns).max(1);
    let targets = members
        .iter()
        .enumerate()
        .map(|(position, &(index, _))| {
            let (col, row) = (position % columns, position / columns);
            (
                index,
                Point::new(
                    origin.min_x + PAD + col as f64 * (cell_w + gap),
                    origin.min_y + PAD + row as f64 * (cell_h + gap),
                ),
            )
        })
        .collect();
    (
        targets,
        (
            columns as f64 * cell_w + (columns - 1) as f64 * gap + 2.0 * PAD,
            rows as f64 * cell_h + (rows - 1) as f64 * gap + 2.0 * PAD,
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{ElementBase, ShapeElement, ShapeKind};
    use crate::engine::protection::base_mut;

    struct Fixture {
        page: Page,
        frame: String,
        members: Vec<String>,
    }

    /// 一个容器框（`width × height`，在 (100, 100)）带着几个 80×40 的成员，成员的 x 各不相同。
    /// `members` 按给出的 `xs` 的顺序；y 随 x 变，免得恰好排成一行。
    fn fixture(width: f64, height: f64, xs: &[f64]) -> Fixture {
        let mut page = Page::new("test", crate::engine::model::PageSize::A4_LANDSCAPE);
        let mut frame = ShapeElement::new(100.0, 100.0, width, height, ShapeKind::Container);
        let frame_id = frame.base.id.clone();
        frame.child_layout = Some(Box::new(ChildLayout::Row { gap: 10.0 }));
        page.elements.push(Element::Shape(frame));
        let members = xs
            .iter()
            .map(|&x| {
                let mut shape = ShapeElement::new(
                    x,
                    100.0 + 60.0 * (x / 50.0),
                    80.0,
                    40.0,
                    ShapeKind::Rectangle,
                );
                shape.base.container_id = Some(frame_id.clone());
                let id = shape.base.id.clone();
                page.elements.push(Element::Shape(shape));
                id
            })
            .collect();
        Fixture {
            page,
            frame: frame_id,
            members,
        }
    }

    /// 改一个元素的基本属性。
    fn edit_base(page: &mut Page, id: &str, edit: impl FnOnce(&mut ElementBase)) {
        let e = page
            .elements
            .iter_mut()
            .find(|e| e.base().id == id)
            .unwrap();
        edit(base_mut(e));
    }

    fn at(page: &Page, id: &str) -> (f64, f64, f64, f64) {
        let e = page.elements.iter().find(|e| e.base().id == id).unwrap();
        let b = e.base();
        (b.x, b.y, b.width, b.height)
    }

    #[test]
    fn row_lays_members_out_left_to_right_and_keeps_the_frame() {
        let mut f = fixture(400.0, 120.0, &[300.0, 120.0, 210.0]);
        assert!(reflow(&mut f.page), "第一次要动");
        // 顺序按现在的 x：120 的排最左、210 的居中、300 的在右；成员之间留 10，竖直居中：100 + 16 + (88 - 40) / 2
        assert_eq!(at(&f.page, &f.members[1]), (116.0, 140.0, 80.0, 40.0));
        assert_eq!(at(&f.page, &f.members[2]), (206.0, 140.0, 80.0, 40.0));
        assert_eq!(at(&f.page, &f.members[0]), (296.0, 140.0, 80.0, 40.0));
        assert_eq!(
            at(&f.page, &f.frame),
            (100.0, 100.0, 400.0, 120.0),
            "装得下就不长"
        );
        assert!(!reflow(&mut f.page), "已经排好：什么都不动");
    }

    #[test]
    fn the_frame_grows_when_members_do_not_fit_unless_it_is_locked() {
        let mut f = fixture(200.0, 120.0, &[120.0, 300.0]);
        assert!(reflow(&mut f.page));
        // 16 + 80 + 10 + 80 + 16 = 202
        assert_eq!(at(&f.page, &f.frame), (100.0, 100.0, 202.0, 120.0));
        // 高个子成员：容器跟着长高
        edit_base(&mut f.page, &f.members[1], |b| b.height = 90.0);
        assert!(reflow(&mut f.page));
        assert_eq!(at(&f.page, &f.frame).3, 122.0);
        // 锁定的容器不长：成员排出去也不动它
        let mut locked = fixture(200.0, 120.0, &[120.0, 300.0]);
        edit_base(&mut locked.page, &locked.frame, |b| b.locked = true);
        assert!(reflow(&mut locked.page));
        assert_eq!(
            at(&locked.page, &locked.frame),
            (100.0, 100.0, 200.0, 120.0)
        );
        assert_eq!(
            at(&locked.page, &locked.members[1]).0,
            206.0,
            "成员照排，伸出去就伸出去"
        );
    }

    #[test]
    fn locked_and_turned_members_stay_put_and_do_not_take_a_slot() {
        let mut f = fixture(400.0, 120.0, &[120.0, 210.0, 300.0]);
        // 中间的成员锁了、最后一个转了：都不动、不占位，只剩第一个排在最左
        edit_base(&mut f.page, &f.members[1], |b| b.locked = true);
        edit_base(&mut f.page, &f.members[2], |b| b.rotation = 30.0);
        let before: Vec<_> = f.members.iter().map(|id| at(&f.page, id)).collect();
        assert!(reflow(&mut f.page));
        assert_eq!(at(&f.page, &f.members[0]), (116.0, 140.0, 80.0, 40.0));
        assert_eq!(at(&f.page, &f.members[1]), before[1]);
        assert_eq!(at(&f.page, &f.members[2]), before[2]);
        assert!(any(&f.page));
    }

    #[test]
    fn column_and_grid_have_their_own_geometry() {
        let mut f = fixture(300.0, 400.0, &[120.0, 210.0]);
        if let Element::Shape(s) = &mut f.page.elements[0] {
            s.child_layout = Some(Box::new(ChildLayout::Column { gap: 20.0 }));
        }
        assert!(reflow(&mut f.page));
        // 竖排：水平居中 100 + 16 + (268 - 80) / 2；两个成员上下隔 20
        assert_eq!(at(&f.page, &f.members[0]), (210.0, 116.0, 80.0, 40.0));
        assert_eq!(at(&f.page, &f.members[1]), (210.0, 176.0, 80.0, 40.0));
        assert_eq!(
            at(&f.page, &f.frame).2,
            300.0,
            "只长不缩：成员只占 112 宽，容器也不缩"
        );
        let mut g = fixture(400.0, 400.0, &[120.0, 210.0, 300.0, 390.0]);
        if let Element::Shape(s) = &mut g.page.elements[0] {
            s.child_layout = Some(Box::new(ChildLayout::Grid {
                columns: 2,
                gap: 8.0,
            }));
        }
        assert!(reflow(&mut g.page));
        assert_eq!(at(&g.page, &g.members[0]), (116.0, 116.0, 80.0, 40.0));
        assert_eq!(at(&g.page, &g.members[1]), (204.0, 116.0, 80.0, 40.0));
        assert_eq!(at(&g.page, &g.members[2]), (116.0, 164.0, 80.0, 40.0));
        assert_eq!(at(&g.page, &g.members[3]), (204.0, 164.0, 80.0, 40.0));
    }

    #[test]
    fn an_inner_layout_container_is_sized_before_the_outer_one_places_it() {
        let mut f = fixture(400.0, 400.0, &[120.0, 210.0]);
        // 第一个成员自己也是布局容器（横排，里面两个 60×30 的成员），外层容器改成竖排
        let inner_id = f.members[0].clone();
        {
            let e = f
                .page
                .elements
                .iter_mut()
                .find(|e| e.base().id == inner_id)
                .unwrap();
            if let Element::Shape(s) = e {
                s.shape = ShapeKind::Container;
                s.child_layout = Some(Box::new(ChildLayout::Row { gap: 10.0 }));
            }
        }
        for x in [10.0, 70.0] {
            let mut shape = ShapeElement::new(x, 0.0, 60.0, 30.0, ShapeKind::Rectangle);
            shape.base.container_id = Some(inner_id.clone());
            page_push(&mut f.page, shape);
        }
        if let Element::Shape(s) = &mut f.page.elements[0] {
            s.child_layout = Some(Box::new(ChildLayout::Column { gap: 10.0 }));
        }
        assert!(reflow(&mut f.page));
        // 里层先按自己的两个成员长大：16 + 60 + 10 + 60 + 16 = 162 宽、16 + 30 + 16 = 62 高
        assert_eq!(at(&f.page, &inner_id).2, 162.0);
        assert_eq!(at(&f.page, &inner_id).3, 62.0);
        // 外层竖排按里层的实际大小排：里层在 (100 + 16 + (368 - 162) / 2, 116)
        assert_eq!(at(&f.page, &inner_id), (219.0, 116.0, 162.0, 62.0));
        assert_eq!(at(&f.page, &f.members[1]), (260.0, 188.0, 80.0, 40.0));
    }

    fn page_push(page: &mut Page, shape: ShapeElement) {
        page.elements.push(Element::Shape(shape));
    }

    #[test]
    fn base_new_has_no_child_layout_and_old_json_reads_back() {
        let mut shape = ShapeElement::new(0.0, 0.0, 10.0, 10.0, ShapeKind::Container);
        assert_eq!(shape.child_layout, None);
        shape.child_layout = Some(Box::new(ChildLayout::Grid {
            columns: 3,
            gap: 12.0,
        }));
        let json = serde_json::to_string(&Element::Shape(shape)).unwrap();
        let old = json.replace(
            r#","child_layout":{"kind":"grid","columns":3,"gap":12.0}"#,
            "",
        );
        let Element::Shape(read) = serde_json::from_str::<Element>(&old).unwrap() else {
            panic!()
        };
        assert_eq!(read.child_layout, None);
        assert!(json.contains(r#""child_layout":{"kind":"grid""#));
    }
}
