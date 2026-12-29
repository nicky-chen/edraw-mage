//! 按手柄缩放：单元素（含旋转）与多元素整体缩放。
//!
//! 约定：尺寸拖过对边时钳到最小尺寸 [`MIN_SIZE`]，不翻转——翻转是独立操作。
//! 单元素缩放在「以固定手柄为原点、抵消元素旋转」的坐标系里计算，所以旋转元素拖起来
//! 仍沿自己的边伸缩，固定点严格不动。

use super::handles::Handle;
use super::{
    element_bounds, element_center, rotate_point, rotate_vector, union_bounds, Bounds, Point,
};
use crate::engine::model::{Element, ElementBase};
use crate::engine::protection::ProtectionAspect;

/// 缩放后的最小尺寸（pt）。
pub const MIN_SIZE: f64 = 1.0;

/// 在图形的局部矩形内重画、平移或拉伸文字区。始终以按下时的文字区计算，防止连续更新累积误差。
pub fn text_frame(
    b: &ElementBase,
    frame: super::Bounds,
    anchor: Point,
    point: Point,
    create: bool,
    handle: Option<Handle>,
) -> super::Bounds {
    let end = crate::engine::geom::to_local(b, point);
    let (dx, dy) = handle.map(Handle::drag_direction).unwrap_or_default();
    let axis = |a: f64, z: f64, start: f64, stop: f64, max: f64, dir: Option<f64>| {
        let min = 8.0_f64.min(max);
        if create {
            let left = start.min(stop).clamp(0.0, max - min);
            (left, start.max(stop).clamp(left + min, max.max(left + min)))
        } else if let Some(sign) = dir {
            let min = min.min(z - a);
            if sign < 0.0 {
                ((a + stop - start).clamp(0.0, (z - min).max(0.0)), z)
            } else {
                (a, (z + stop - start).clamp((a + min).min(max), max))
            }
        } else if handle.is_none() {
            let delta = (stop - start).clamp(-a, (max - z).max(-a));
            (a + delta, z + delta)
        } else {
            (a, z)
        }
    };
    let (min_x, max_x) = axis(frame.min_x, frame.max_x, anchor.x, end.x, b.width, dx);
    let (min_y, max_y) = axis(frame.min_y, frame.max_y, anchor.y, end.y, b.height, dy);
    super::Bounds {
        min_x,
        min_y,
        max_x,
        max_y,
    }
}

/// 等比缩放的倍率：取指针在「固定角 → 原对角」方向上的投影，让新矩形仍贴着这条对角线。
/// 调用方保证 `width` / `height` 不小于 [`MIN_SIZE`]。
fn fit_diagonal(pointer: Point, width: f64, height: f64, dir_x: f64, dir_y: f64) -> f64 {
    let diagonal = Point::new(dir_x * width, dir_y * height);
    let len2 = diagonal.dot(diagonal);
    let scale = if len2 > 0.0 {
        pointer.dot(diagonal) / len2
    } else {
        1.0
    };
    scale.max(MIN_SIZE / width).max(MIN_SIZE / height)
}

/// 手柄起拖时一次确定。吸附候选与最终几何共用尺寸、比例与保护限制。
#[derive(Debug, Clone, Copy)]
pub(crate) struct ResizeLimits {
    pub locked: [bool; 2],
    pub aspect: bool,
    pub floor: [f64; 2],
    // 只有可动成员真正到达选区边缘时才吸附。此限制不干涉自由缩放。
    pub snap_min: [f64; 2],
}

impl ResizeLimits {
    /// 连接线跟随选区缩放，但没有宽高保护。含旋转成员的多选必须等比，
    /// 此时任何一维被锁定都不能缩放，手柄和起拖判断共用这条规则。
    pub fn for_selection(movable: &[Element], group: bool, floor: [f64; 2]) -> Option<Self> {
        let mut boxes = movable
            .iter()
            .filter(|e| !matches!(e, Element::Connector(_)))
            .map(Element::base)
            .peekable();
        boxes.peek()?;
        let limits = Self::new(boxes, group, floor);
        (!limits.fixed(false)).then_some(limits)
    }

    /// 混选时手柄按整个选区绘制，锁定成员留在原位。如果外沿只属于
    /// 锁定成员，或向内缩过了它，就不能提示可动成员贴上了参考线。
    pub fn limit_guides(&mut self, frame: &[ElementBase], movable: &[Element], handle: Handle) {
        if frame.len() == movable.len() || self.aspect {
            return;
        }
        let ids: std::collections::HashSet<_> = movable.iter().map(|e| &e.base().id).collect();
        let bounds = |active| {
            frame
                .iter()
                .filter(|b| ids.contains(&b.id) == active)
                .map(super::element_bounds)
                .reduce(super::Bounds::union)
        };
        let (Some(free), Some(fixed)) = (bounds(true), bounds(false)) else {
            return;
        };
        let (dx, dy) = handle.drag_direction();
        let extent = |dir: Option<f64>,
                      [fixed_min, fixed_max]: [f64; 2],
                      [free_min, free_max]: [f64; 2]| {
            match dir {
                None => 0.,
                Some(d) if d > 0. && free_max >= fixed_max => fixed_max - fixed_min.min(free_min),
                Some(d) if d < 0. && free_min <= fixed_min => fixed_max.max(free_max) - fixed_min,
                _ => f64::INFINITY,
            }
        };
        self.snap_min = [
            extent(dx, [fixed.min_x, fixed.max_x], [free.min_x, free.max_x]),
            extent(dy, [fixed.min_y, fixed.max_y], [free.min_y, free.max_y]),
        ];
    }

    fn fixed(self, keep_aspect: bool) -> bool {
        let [w, h] = self.locked;
        (w && h) || ((keep_aspect || self.aspect) && (w || h))
    }

    pub fn new<'a>(
        members: impl Iterator<Item = &'a ElementBase>,
        group: bool,
        mut floor: [f64; 2],
    ) -> Self {
        let mut locked = [false; 2];
        let mut aspect = false;
        for base in members {
            locked[0] |= base.protects(ProtectionAspect::Width);
            locked[1] |= base.protects(ProtectionAspect::Height);
            aspect |=
                base.protects(ProtectionAspect::Aspect) || (group && !axis_aligned(base.rotation));
            if group {
                floor[0] = floor[0].max(MIN_SIZE / base.width.max(MIN_SIZE));
                floor[1] = floor[1].max(MIN_SIZE / base.height.max(MIN_SIZE));
            }
        }
        Self {
            locked,
            aspect,
            floor,
            snap_min: [0.; 2],
        }
    }
}

/// 单元素缩放：返回新的几何（只改 x / y / width / height，旋转不变）。
/// `pointer` 是被拖手柄当前的文档坐标；固定不动的点是对角手柄的位置。
///
/// 遵守元素的保护清单（见 `engine::protection`）：锁了宽 / 高，那一维不跟着指针走、另一维照常；
/// 锁了纵横比等同于一直按着 Shift（`keep_aspect`）；纵横比锁着而某一维也锁着时，另一维要保持
/// 比例只能一起不动，原样返回。
pub fn resize_element(
    base: &ElementBase,
    handle: Handle,
    pointer: Point,
    keep_aspect: bool,
) -> ElementBase {
    resize_element_with_limits(
        base,
        handle,
        pointer,
        keep_aspect,
        ResizeLimits::new(std::iter::once(base), false, [0.; 2]),
    )
}

pub(crate) fn resize_element_with_limits(
    base: &ElementBase,
    handle: Handle,
    pointer: Point,
    keep_aspect: bool,
    limits: ResizeLimits,
) -> ElementBase {
    let center = element_center(base);
    let (dir_x, dir_y) = handle.drag_direction();
    let fixed = handle.opposite().anchor();
    let anchor = rotate_point(
        Point::new(
            base.x + fixed.x * base.width,
            base.y + fixed.y * base.height,
        ),
        center,
        base.rotation,
    );
    // 抵消旋转后，元素在以 anchor 为原点的坐标系里是轴对齐的
    let p = rotate_point(pointer, anchor, -base.rotation).sub(anchor);

    let (w, h) = (base.width.max(MIN_SIZE), base.height.max(MIN_SIZE));
    let [lock_w, lock_h] = limits.locked;
    let floor = limits.floor;
    let keep_aspect = keep_aspect || limits.aspect;
    if limits.fixed(keep_aspect) {
        return base.clone();
    }
    let (mut new_w, mut new_h) = (w, h);
    if let (Some(dx), false) = (dir_x, lock_w) {
        new_w = (dx * p.x).max(MIN_SIZE).max(w * floor[0]);
    }
    if let (Some(dy), false) = (dir_y, lock_h) {
        new_h = (dy * p.y).max(MIN_SIZE).max(h * floor[1]);
    }
    if keep_aspect {
        let scale = match (dir_x, dir_y) {
            (Some(dx), Some(dy)) => fit_diagonal(p, w, h, dx, dy),
            (Some(_), None) => new_w / w,
            (None, Some(_)) => new_h / h,
            (None, None) => 1.0,
        }
        .max(MIN_SIZE / w.min(h))
        .max(floor[0])
        .max(floor[1]);
        new_w = w * scale;
        new_h = h * scale;
    }

    // 新矩形在 anchor 坐标系里的中心，转回文档坐标
    let local_center = Point::new((0.5 - fixed.x) * new_w, (0.5 - fixed.y) * new_h);
    let new_center = anchor.add(rotate_vector(local_center, base.rotation));
    ElementBase {
        x: new_center.x - new_w / 2.0,
        y: new_center.y - new_h / 2.0,
        width: new_w,
        height: new_h,
        ..base.clone()
    }
}

/// 拖动缩放不能挪动固定角。每一条外沿都随倍率线性移动，求它在触边前
/// 能走完的比例。原本已在框外的部分可以退回，但不能继续向外拉。
pub(crate) fn resize_fraction(old: Bounds, new: Bounds, area: Bounds, uniform: bool) -> Point {
    let b = area.union(old);
    let fraction = |start: f64, end: f64, limit: f64| {
        if end > limit + 1e-9 {
            ((limit - start) / (end - start)).clamp(0., 1.)
        } else {
            1.
        }
    };
    let x = fraction(-old.min_x, -new.min_x, -b.min_x).min(fraction(old.max_x, new.max_x, b.max_x));
    let y = fraction(-old.min_y, -new.min_y, -b.min_y).min(fraction(old.max_y, new.max_y, b.max_y));
    if uniform {
        Point::new(x.min(y), x.min(y))
    } else {
        Point::new(x, y)
    }
}

/// 斜放时两个局部轴同时影响外接框，按同一进度收回。直角旋转只交换宽高对应的纸面轴。
pub(crate) fn limit_resize(
    before: &ElementBase,
    after: &mut ElementBase,
    area: Bounds,
    uniform: bool,
) -> Point {
    let swapped = axis_aligned(before.rotation - 90.);
    let fraction = resize_fraction(
        element_bounds(before),
        element_bounds(after),
        area,
        uniform || !(swapped || axis_aligned(before.rotation)),
    );
    if swapped && fraction.x != fraction.y {
        // 中心按纸面方向插值，宽高按交换后的方向插值，固定点才能留在原处。
        let start = element_center(before);
        let end = element_center(after);
        after.width = before.width + fraction.y * (after.width - before.width);
        after.height = before.height + fraction.x * (after.height - before.height);
        after.x = start.x + fraction.x * (end.x - start.x) - after.width / 2.;
        after.y = start.y + fraction.y * (end.y - start.y) - after.height / 2.;
        return fraction;
    }
    if fraction.x < 1. {
        after.x = before.x + fraction.x * (after.x - before.x);
        after.width = before.width + fraction.x * (after.width - before.width);
    }
    if fraction.y < 1. {
        after.y = before.y + fraction.y * (after.y - before.y);
        after.height = before.height + fraction.y * (after.height - before.height);
    }
    fraction
}

/// 一组元素缩放用的映射：固定点 `anchor` 不动，其余点相对它在横 / 纵方向分别乘 `sx` / `sy`。
/// 形状与文本按它改中心与尺寸；连接线的自由端点与拐点按它改坐标，和图形一起缩放。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GroupScale {
    pub anchor: Point,
    pub sx: f64,
    pub sy: f64,
}

impl GroupScale {
    pub(crate) fn limit_to(&mut self, old: Bounds, area: Bounds, uniform: bool) -> Point {
        let start = self.apply(Point::new(old.min_x, old.min_y));
        let end = self.apply(Point::new(old.max_x, old.max_y));
        let new = Bounds::from_rect(start.x, start.y, end.x - start.x, end.y - start.y);
        let fraction = resize_fraction(old, new, area, uniform);
        if fraction.x < 1. {
            self.sx = 1. + fraction.x * (self.sx - 1.);
        }
        if fraction.y < 1. {
            self.sy = 1. + fraction.y * (self.sy - 1.);
        }
        fraction
    }

    /// 映射一个文档坐标的点。
    pub fn apply(&self, point: Point) -> Point {
        Point::new(
            self.anchor.x + (point.x - self.anchor.x) * self.sx,
            self.anchor.y + (point.y - self.anchor.y) * self.sy,
        )
    }

    /// 元素跟着映射走：中心与尺寸同比变化，旋转与镜像不变。
    pub fn apply_base(&self, base: &ElementBase) -> ElementBase {
        let center = self.apply(element_center(base));
        let (new_w, new_h) = (
            (base.width * self.sx).max(MIN_SIZE),
            (base.height * self.sy).max(MIN_SIZE),
        );
        ElementBase {
            x: center.x - new_w / 2.0,
            y: center.y - new_h / 2.0,
            width: new_w,
            height: new_h,
            ..base.clone()
        }
    }

    /// 同一套倍率换成以 `center` 为固定点（Alt 中心缩放：选区中心不动，四边一起伸缩）。
    pub fn about_center(self, center: Point) -> Self {
        Self {
            anchor: center,
            ..self
        }
    }
}

/// 角度是 180° 的整数倍时元素的边仍与坐标轴平行：横竖可以分别缩放。
fn axis_aligned(rotation: f64) -> bool {
    let turn = rotation.rem_euclid(180.0);
    !(1e-9..=180.0 - 1e-9).contains(&turn)
}

/// 多元素缩放的映射。`frame` 是选区框的来源（选区里全部元素的呈现几何：手柄就画在它们的
/// 外包上），整组相对固定角缩放——基准和手柄是同一个框，一上手才不会跳。`members` 是跟着
/// 走的元素：其中有旋转过的（不是 180° 的整数倍）就只做等比缩放，横竖倍率不同会让它
/// 变形、跳动。没有可拖的方向返回恒等映射；`frame` 为空返回 `None`。
///
/// 遵守保护清单（整组操作的口径，见 `engine::protection`）：`members` 里任一元素锁了宽 / 高，
/// 整组在这一维不动（倍率 1）；任一锁了纵横比，整组只能等比；纵横比锁着而某一维也锁着时
/// 整组都不动，返回恒等映射。连接线没有尺寸，调用方不把它放进 `members`。
pub fn group_scale(
    members: &[ElementBase],
    frame: &[ElementBase],
    handle: Handle,
    pointer: Point,
    keep_aspect: bool,
) -> Option<GroupScale> {
    group_scale_with_limits(
        frame,
        handle,
        pointer,
        keep_aspect,
        ResizeLimits::new(members.iter(), true, [0.; 2]),
    )
}

pub(crate) fn group_scale_with_limits(
    frame: &[ElementBase],
    handle: Handle,
    pointer: Point,
    keep_aspect: bool,
    limits: ResizeLimits,
) -> Option<GroupScale> {
    let bounds = union_bounds(frame)?;
    let (dir_x, dir_y) = handle.drag_direction();
    if dir_x.is_none() && dir_y.is_none() {
        return Some(GroupScale {
            anchor: bounds.center(),
            sx: 1.0,
            sy: 1.0,
        });
    }
    let fixed = handle.opposite().anchor();
    let anchor = Point::new(
        bounds.min_x + fixed.x * bounds.width(),
        bounds.min_y + fixed.y * bounds.height(),
    );
    let offset = pointer.sub(anchor);
    let (bound_w, bound_h) = (bounds.width().max(MIN_SIZE), bounds.height().max(MIN_SIZE));
    let [lock_w, lock_h] = limits.locked;
    let keep_aspect = keep_aspect || limits.aspect;
    if limits.fixed(keep_aspect) {
        return Some(GroupScale {
            anchor,
            sx: 1.0,
            sy: 1.0,
        });
    }
    let mut sx = if lock_w {
        1.0
    } else {
        dir_x.map_or(1.0, |dx| (dx * offset.x).max(MIN_SIZE) / bound_w)
    };
    let mut sy = if lock_h {
        1.0
    } else {
        dir_y.map_or(1.0, |dy| (dy * offset.y).max(MIN_SIZE) / bound_h)
    };
    if keep_aspect {
        match (dir_x, dir_y) {
            (Some(dx), Some(dy)) => {
                let scale = fit_diagonal(offset, bound_w, bound_h, dx, dy);
                sx = scale;
                sy = scale;
            }
            (Some(_), None) => sy = sx,
            (None, Some(_)) => sx = sy,
            (None, None) => {}
        }
    }
    // 先按组中最小成员限制倍率。若各成员事后单独截断，缩小时相对位置和比例会走样。
    sx = sx.max(limits.floor[0]);
    sy = sy.max(limits.floor[1]);
    if keep_aspect {
        sx = sx.max(sy);
        sy = sx;
    }
    Some(GroupScale { anchor, sx, sy })
}

/// 多元素缩放：选区框与跟着走的元素是同一批时用它（每个元素的中心与尺寸同比变化）。
/// 返回与输入一一对应的新几何；空选区返回 `None`。
pub fn resize_group(
    bases: &[ElementBase],
    handle: Handle,
    pointer: Point,
    keep_aspect: bool,
) -> Option<Vec<ElementBase>> {
    let scale = group_scale(bases, bases, handle, pointer, keep_aspect)?;
    Some(bases.iter().map(|base| scale.apply_base(base)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(x: f64, y: f64, w: f64, h: f64, rotation: f64) -> ElementBase {
        ElementBase {
            id: "e".to_string(),
            x,
            y,
            width: w,
            height: h,
            rotation,
            locked: false,
            flip_h: false,
            flip_v: false,
            group_id: None,
            layer_id: None,
            protection: Default::default(),
            link: None,
            note: None,
            note_content: None,
            shape_number: None,
            attachments: None,
            properties: None,
            fold: None,
            branch_hidden: false,
            timeline: None,
            container_id: None,
            mermaid: None,
            tooltip: None,
        }
    }

    /// 断言几何（x, y, w, h, rotation）。
    fn assert_geom(base: &ElementBase, x: f64, y: f64, w: f64, h: f64, rotation: f64) {
        for (name, actual, expected) in [
            ("x", base.x, x),
            ("y", base.y, y),
            ("w", base.width, w),
            ("h", base.height, h),
            ("rot", base.rotation, rotation),
        ] {
            assert!(
                (actual - expected).abs() < 1e-9,
                "{name}: {actual} ≠ {expected}（{base:?}）"
            );
        }
    }

    #[test]
    fn quarter_turn_corner_can_slide_along_the_edge() {
        let area = Bounds::from_rect(0., 0., 300., 300.);
        for (rotation, handle) in [(90., Handle::Se), (270., Handle::Nw)] {
            // 纸面上的右上角 (85,50) 是锚点，左下角 (35,150) 向左下拉。
            let before = base(10., 75., 100., 50., rotation);
            for (point, width, height) in [
                (Point::new(-65., 250.), 200., 85.),
                (Point::new(5., 350.), 250., 80.),
                (Point::new(-5., 350.), 250., 85.),
            ] {
                let mut after = resize_element(&before, handle, point, false);
                limit_resize(&before, &mut after, area, false);
                let bounds = element_bounds(&after);
                assert!((bounds.max_x - 85.).abs() < 1e-9);
                assert!((bounds.min_y - 50.).abs() < 1e-9);
                assert!((after.width - width).abs() < 1e-9);
                assert!((after.height - height).abs() < 1e-9);
            }
            let mut after = resize_element(&before, handle, Point::new(-65., 350.), true);
            limit_resize(&before, &mut after, area, true);
            assert!((after.width - 170.).abs() < 1e-9);
            assert!((after.height - 85.).abs() < 1e-9);
        }
    }

    #[test]
    fn corner_drag_keeps_the_opposite_corner_fixed() {
        let start = base(10.0, 10.0, 100.0, 50.0, 0.0);
        // 东南角拖到 (150,80)：左上角不动
        assert_geom(
            &resize_element(&start, Handle::Se, Point::new(150.0, 80.0), false),
            10.0,
            10.0,
            140.0,
            70.0,
            0.0,
        );
        // 西北角拖到 (30,25)：东南角 (110,60) 不动
        assert_geom(
            &resize_element(&start, Handle::Nw, Point::new(30.0, 25.0), false),
            30.0,
            25.0,
            80.0,
            35.0,
            0.0,
        );
        // 西南角拖到 (20,90)：右上角 (110,10) 不动
        assert_geom(
            &resize_element(&start, Handle::Sw, Point::new(20.0, 90.0), false),
            20.0,
            10.0,
            90.0,
            80.0,
            0.0,
        );
    }

    #[test]
    fn side_drag_changes_one_axis_only() {
        let start = base(10.0, 10.0, 100.0, 50.0, 0.0);
        assert_geom(
            &resize_element(&start, Handle::E, Point::new(160.0, 999.0), false),
            10.0,
            10.0,
            150.0,
            50.0,
            0.0,
        );
        // 上边中点往下拖：底边不动
        assert_geom(
            &resize_element(&start, Handle::N, Point::new(999.0, 40.0), false),
            10.0,
            40.0,
            100.0,
            20.0,
            0.0,
        );
        // 左边中点往右拖过右边：钳到最小尺寸，原点落在右边缘
        assert_geom(
            &resize_element(&start, Handle::W, Point::new(500.0, 0.0), false),
            109.0,
            10.0,
            MIN_SIZE,
            50.0,
            0.0,
        );
    }

    #[test]
    fn dragging_past_the_fixed_corner_clamps_instead_of_flipping() {
        let start = base(10.0, 10.0, 100.0, 50.0, 0.0);
        assert_geom(
            &resize_element(&start, Handle::Se, Point::new(5.0, 5.0), false),
            10.0,
            10.0,
            MIN_SIZE,
            MIN_SIZE,
            0.0,
        );
        assert_geom(
            &resize_element(&start, Handle::Se, Point::new(5.0, 5.0), true),
            10.0,
            10.0,
            2.0,
            1.0,
            0.0,
        );
    }

    #[test]
    fn keep_aspect_follows_the_diagonal() {
        let start = base(0.0, 0.0, 100.0, 50.0, 0.0);
        // 角手柄：指针 (200,150) 投影到对角线方向 → 2.2 倍
        assert_geom(
            &resize_element(&start, Handle::Se, Point::new(200.0, 150.0), true),
            0.0,
            0.0,
            220.0,
            110.0,
            0.0,
        );
        // 边手柄：按被拖的轴等比。右边中点被拖时固定的是左边中点 (0,25)，
        // 所以竖直方向以中线为轴对称生长：y = 25 - 150/2
        assert_geom(
            &resize_element(&start, Handle::E, Point::new(300.0, 0.0), true),
            0.0,
            -50.0,
            300.0,
            150.0,
            0.0,
        );
        // 上边中点被拖时固定的是下边中点 (50,50)，水平方向以中线为轴对称生长：x = 50 - 200/2
        assert_geom(
            &resize_element(&start, Handle::N, Point::new(0.0, -50.0), true),
            -50.0,
            -50.0,
            200.0,
            100.0,
            0.0,
        );
    }

    #[test]
    fn rotated_element_resizes_along_its_own_edges() {
        // 100×50 绕中心 (60,35) 顺时针转 90°：元素自己的「右边」现在在下方，西边中点落在 (60,-15)
        let start = base(10.0, 10.0, 100.0, 50.0, 90.0);
        let resized = resize_element(&start, Handle::E, Point::new(60.0, 135.0), false);
        // 沿元素自身的宽伸长 50：新矩形 (−15,35,150,50)，旋转 90° 后占 y∈[-15,135]
        assert_geom(&resized, -15.0, 35.0, 150.0, 50.0, 90.0);
        // 固定端（元素自己的左边中点，局部坐标 (0,25)）在文档坐标里仍是 (60,-15)
        let fixed_end = super::super::to_document(&resized, Point::new(0.0, 25.0));
        assert!(
            (fixed_end.x - 60.0).abs() < 1e-9 && (fixed_end.y + 15.0).abs() < 1e-9,
            "{fixed_end:?}"
        );
    }

    #[test]
    fn group_resize_scales_every_member_about_the_anchor() {
        let items = [
            base(0.0, 0.0, 10.0, 10.0, 0.0),
            base(20.0, 20.0, 10.0, 10.0, 0.0),
        ];
        let resized =
            resize_group(&items, Handle::Se, Point::new(60.0, 60.0), false).expect("group");
        assert_eq!(resized.len(), 2);
        assert_geom(&resized[0], 0.0, 0.0, 20.0, 20.0, 0.0);
        assert_geom(&resized[1], 40.0, 40.0, 20.0, 20.0, 0.0);
        // 旋转手柄不改变尺寸，原样返回
        let same =
            resize_group(&items, Handle::Rotate, Point::new(999.0, 999.0), false).expect("group");
        assert_eq!(same.len(), 2);
        assert_geom(&same[0], 0.0, 0.0, 10.0, 10.0, 0.0);
    }

    #[test]
    fn group_resize_moves_rotated_members_by_their_center() {
        // 竖条的包围盒 x∈[50,70]、y∈[-30,70]；整组放大两倍，固定角是包围盒左上角 (50,-30)，
        // 所以东南角从 (70,70) 拖到 (90,170)
        let items = [base(10.0, 10.0, 100.0, 20.0, 90.0)];
        let resized =
            resize_group(&items, Handle::Se, Point::new(90.0, 170.0), false).expect("group");
        assert_geom(&resized[0], -30.0, 50.0, 200.0, 40.0, 90.0);
    }

    #[test]
    fn group_resize_of_empty_selection_is_none() {
        assert_eq!(resize_group(&[], Handle::Se, Point::ZERO, false), None);
    }

    #[test]
    fn a_rotated_member_makes_the_whole_group_scale_uniformly() {
        // 100×100 的方块转 45° 后占 (179.29,−20.71)..(320.71,120.71)；和不旋转的 (0,0,100,100) 取并集
        let items = [
            base(0.0, 0.0, 100.0, 100.0, 0.0),
            base(200.0, 0.0, 100.0, 100.0, 45.0),
        ];
        let reach = 100.0 * std::f64::consts::SQRT_2 / 2.0;
        let (top, right) = (50.0 - reach, 250.0 + reach);
        // 东南角拖到一个横竖倍率不等的位置（横 ×2、纵 ×1）
        let pointer = Point::new(2.0 * right, 2.0 * 50.0 - top);
        let scale = group_scale(&items, &items, Handle::Se, pointer, false).expect("scale");
        assert!(
            (scale.sx - scale.sy).abs() < 1e-9,
            "有旋转元素时只能等比：{scale:?}"
        );
        let rotated = scale.apply_base(&items[1]);
        assert_geom(
            &rotated,
            rotated.x,
            rotated.y,
            rotated.width,
            rotated.width,
            45.0,
        );
        // 没有旋转元素时同一个位置就是横竖分别缩放
        let free = group_scale(&items[..1], &items, Handle::Se, pointer, false).expect("scale");
        assert!(
            (free.sx - 2.0).abs() < 1e-9 && (free.sy - 1.0).abs() < 1e-9,
            "{free:?}"
        );
    }

    #[test]
    fn group_scale_takes_the_frame_the_handles_are_drawn_on() {
        // 选区是一个图形 (0,0,100,50) 加一条从它下面绕过的连接线（路线范围 (0,50,200,100)）：
        // 手柄画在两者的外包 (0,0,200,150) 上
        let shape = base(0.0, 0.0, 100.0, 50.0, 0.0);
        let route = base(0.0, 50.0, 200.0, 100.0, 0.0);
        let frame = [shape.clone(), route];
        let members = [shape.clone()];
        // 按在东南手柄上还没拖：恒等映射，不会一上手就把图形撑大
        let still = group_scale(
            &members,
            &frame,
            Handle::Se,
            Point::new(200.0, 150.0),
            false,
        )
        .expect("scale");
        assert_eq!(
            still,
            GroupScale {
                anchor: Point::new(0.0, 0.0),
                sx: 1.0,
                sy: 1.0
            }
        );
        // 只按图形算框的话，同一个指针位置会把图形拉宽一倍、撑高三倍（跳变）
        let jumped = group_scale(
            &members,
            &members,
            Handle::Se,
            Point::new(200.0, 150.0),
            false,
        )
        .expect("scale");
        assert!(
            (jumped.sx - 2.0).abs() < 1e-9 && (jumped.sy - 3.0).abs() < 1e-9,
            "{jumped:?}"
        );
    }

    #[test]
    fn group_scale_maps_points_and_can_be_re_anchored_at_the_center() {
        let scale = GroupScale {
            anchor: Point::new(10.0, 20.0),
            sx: 2.0,
            sy: 0.5,
        };
        let mapped = scale.apply(Point::new(30.0, 40.0));
        assert!((mapped.x - 50.0).abs() < 1e-9 && (mapped.y - 30.0).abs() < 1e-9);
        // 以 (30,40) 为中心：这个点自己不动
        let centered = scale.about_center(Point::new(30.0, 40.0));
        let fixed = centered.apply(Point::new(30.0, 40.0));
        assert!((fixed.x - 30.0).abs() < 1e-9 && (fixed.y - 40.0).abs() < 1e-9);
    }

    #[test]
    fn locked_width_or_height_keeps_that_dimension_and_frees_the_other() {
        let mut start = base(10.0, 10.0, 100.0, 50.0, 0.0);
        start.protection.width = true;
        // 拖东边中点：宽度锁着，什么都不动
        assert_geom(
            &resize_element(&start, Handle::E, Point::new(200.0, 35.0), false),
            10.0,
            10.0,
            100.0,
            50.0,
            0.0,
        );
        // 拖下边中点：高照常改
        assert_geom(
            &resize_element(&start, Handle::S, Point::new(60.0, 110.0), false),
            10.0,
            10.0,
            100.0,
            100.0,
            0.0,
        );
        // 拖东南角：只有高跟着指针，对角（西北角）照旧不动
        assert_geom(
            &resize_element(&start, Handle::Se, Point::new(200.0, 110.0), false),
            10.0,
            10.0,
            100.0,
            100.0,
            0.0,
        );
        // 锁高：拖东边中点宽照常改、拖南边中点不动
        let mut start = base(10.0, 10.0, 100.0, 50.0, 0.0);
        start.protection.height = true;
        assert_geom(
            &resize_element(&start, Handle::E, Point::new(200.0, 35.0), false),
            10.0,
            10.0,
            190.0,
            50.0,
            0.0,
        );
        assert_geom(
            &resize_element(&start, Handle::S, Point::new(60.0, 110.0), false),
            10.0,
            10.0,
            100.0,
            50.0,
            0.0,
        );
        // 宽高都锁：拖哪儿都不动
        start.protection.width = true;
        assert_eq!(
            resize_element(&start, Handle::Se, Point::new(300.0, 300.0), false),
            start
        );
        // 锁定的元素等同于全锁
        let mut locked = base(10.0, 10.0, 100.0, 50.0, 0.0);
        locked.locked = true;
        assert_eq!(
            resize_element(&locked, Handle::Se, Point::new(300.0, 300.0), false),
            locked
        );
    }

    #[test]
    fn edge_and_group_handles_preserve_proportions_at_the_minimum_size() {
        let wide = base(10., 10., 100., 25., 0.);
        let tall = base(130., 10., 10., 40., 0.);
        let small = resize_element(&wide, Handle::E, Point::ZERO, true);
        assert_geom(&small, 10., 22., 4., 1., 0.);
        let small = resize_element(&tall, Handle::S, Point::ZERO, true);
        assert_geom(&small, 134.5, 10., 1., 4., 0.);
        let group = [wide, tall];
        let scaled = resize_group(&group, Handle::Se, Point::ZERO, true).unwrap();
        assert_geom(&scaled[0], 10., 10., 10., 2.5, 0.);
        assert_geom(&scaled[1], 22., 10., 1., 4., 0.);
    }

    #[test]
    fn locked_aspect_ratio_scales_proportionally_like_holding_shift() {
        let mut start = base(10.0, 10.0, 100.0, 50.0, 0.0);
        start.protection.aspect = true;
        // 拖东边中点把宽拉到 200：高按原来的比例跟着到 100（中线不动）
        assert_geom(
            &resize_element(&start, Handle::E, Point::new(210.0, 35.0), false),
            10.0,
            -15.0,
            200.0,
            100.0,
            0.0,
        );
        // 与显式按住 Shift 的结果一模一样
        let shifted = {
            let mut plain = base(10.0, 10.0, 100.0, 50.0, 0.0);
            plain.protection.aspect = false;
            resize_element(&plain, Handle::E, Point::new(210.0, 35.0), true)
        };
        let locked = resize_element(&start, Handle::E, Point::new(210.0, 35.0), false);
        assert_eq!(
            (shifted.x, shifted.y, shifted.width, shifted.height),
            (locked.x, locked.y, locked.width, locked.height)
        );
        // 纵横比锁着、宽也锁着：高要保持比例只能一起不动
        start.protection.width = true;
        assert_eq!(
            resize_element(&start, Handle::S, Point::new(60.0, 110.0), false),
            start
        );
        // 只剩纵横比锁着时还能等比缩放
        start.protection.width = false;
        assert!(resize_element(&start, Handle::S, Point::new(60.0, 110.0), false) != start);
    }

    #[test]
    fn group_scale_honours_the_protection_of_any_member() {
        let mut a = base(0.0, 0.0, 100.0, 100.0, 0.0);
        let mut b = base(100.0, 0.0, 100.0, 100.0, 0.0);
        let members = [a.clone(), b.clone()];
        // 没有保护：拖东南角到 (400, 300)，整组横向 2 倍、纵向 3 倍
        let free = group_scale(
            &members,
            &members,
            Handle::Se,
            Point::new(400.0, 300.0),
            false,
        )
        .expect("scale");
        assert!(
            (free.sx - 2.0).abs() < 1e-9 && (free.sy - 3.0).abs() < 1e-9,
            "{free:?}"
        );

        // b 锁了宽：整组横向不动，纵向照常
        b.protection.width = true;
        let members = [a.clone(), b.clone()];
        let scale = group_scale(
            &members,
            &members,
            Handle::Se,
            Point::new(400.0, 300.0),
            false,
        )
        .expect("scale");
        assert!(
            (scale.sx - 1.0).abs() < 1e-9 && (scale.sy - 3.0).abs() < 1e-9,
            "{scale:?}"
        );

        // a 锁了纵横比：整组只能等比（取对角线方向的投影）
        a.protection.aspect = true;
        let members = [a.clone(), b.clone()];
        let scale = group_scale(
            &members,
            &members,
            Handle::Se,
            Point::new(400.0, 300.0),
            false,
        )
        .expect("scale");
        // 纵横比锁着而 b 的宽也锁着：整组都不动
        assert_eq!(
            scale,
            GroupScale {
                anchor: Point::new(0.0, 0.0),
                sx: 1.0,
                sy: 1.0
            }
        );
        b.protection.width = false;
        let members = [a.clone(), b.clone()];
        let scale = group_scale(
            &members,
            &members,
            Handle::Se,
            Point::new(400.0, 300.0),
            false,
        )
        .expect("scale");
        assert!(
            (scale.sx - scale.sy).abs() < 1e-9 && scale.sx > 1.0,
            "{scale:?}"
        );
    }
}
