//! 吸附：拖动 / 新建元素时的对齐与等距。语义取 excalidraw PointSnap / GapSnap 的子集，
//! 只吸附包围盒锚点（min / center / max），不做轮廓吸附。
//!
//! - 点吸附：移动中的包围盒锚点靠近静止元素锚点（容差内）时对齐，画一条参考线；
//! - 间距吸附：一对静止元素在另一轴上有重叠时，它们之间的空隙给出三类候选——
//!   空隙中置（空隙装得下移动元素时让它居中）、贴右、贴左（保持同样的间距）；
//! - 缩放吸附（[`snap_resize`]）：对边固定，只吸被拖动的边 / 角。
//!
//! 每根轴独立取「修正量最小」的候选；已经精确重合时也保留参考线。
//! 静止元素集合由调用方给（不含正在动的元素自己），每一项是元素的**呈现外接框**：带旋转的元素
//! 给旋转后的轴对齐包围盒，锚点就是它的边与中线（椭圆、圆的真实外接框与之相同）；连接线按路线。
//! 沿吸附轴重叠、互相包含的静止元素对没有看得见的空隙，不出间距候选。
//! 模型里没有「隐藏」这回事（只有锁定），可见性过滤无从谈起；锁定的元素当不当参照由调用方定。
//!
//! 吸不吸附由调用方随手势帧显式传入（[`snap_move_if`] / [`snap_resize`] 的 `snap`）：
//! 参考线显示关着、或按住修饰键临时关闭时传 `Some(false)`——既不改坐标也不出参考线。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::engine::geom::handles::Handle;
use crate::engine::geom::resize::{ResizeLimits, MIN_SIZE};
use crate::engine::geom::{
    element_center, rotate_point, rotate_vector, union_bounds, Bounds, Point,
};
use crate::engine::model::ElementBase;

/// 吸附参考线：画在画布上帮用户确认对齐位置。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/GuideLine.ts")]
pub struct GuideLine {
    /// 轴：`X` 表示竖线（x = at），`Y` 表示横线（y = at）。
    pub axis: Axis,
    pub at: f64,
    // 另一轴上参与对齐的图元范围，视图另加固定像素的端部留白。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub span: Option<[f64; 2]>,
    /// 斜线（角度吸附的 45° 对角线）：线段两端的文档坐标，已含端部留白。给了它就画这条线段，
    /// `axis` / `at` / `span` 对它没有意义。旧数据没有这个字段时按没有算。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub slant: Option<[Point; 2]>,
}

/// 用原坐标定位，防止页面切换、撤销或删除后迟到的松手改写其他线。
pub fn edit_guide(
    page: &super::model::Page,
    axis: Axis,
    from: Option<f64>,
    to: Option<f64>,
) -> crate::error::AppResult<Option<super::model::Page>> {
    use crate::error::AppError;
    let guides = page.ruler_guides.as_deref().unwrap_or_default();
    let find = |at: f64| {
        guides
            .iter()
            .position(|g| g.axis == axis && (g.at - at).abs() < 1e-7)
    };
    if let Some(at) = to {
        let limit = match axis {
            Axis::X => page.size.width,
            Axis::Y => page.size.height,
        };
        if !at.is_finite() || !(0.0..=limit).contains(&at) {
            return Err(AppError::InvalidInput("参考线超出页面".into()));
        }
        if find(at).is_some() {
            return Ok(None);
        }
    }
    let mut next = guides.to_vec();
    match (from, to) {
        (Some(old), target) => {
            let Some(i) = find(old) else { return Ok(None) };
            if let Some(at) = target {
                next[i].at = at;
            } else {
                next.remove(i);
            }
        }
        (None, Some(at)) => next.push(GuideLine::new(axis, at)),
        (None, None) => return Ok(None),
    }
    Ok(Some(super::model::Page {
        ruler_guides: (!next.is_empty()).then_some(next),
        ..page.clone()
    }))
}

/// 页面缩小时，纸外参考线仍可在列表中编辑，不再参与吸附。
pub fn visible_guides(page: &super::model::Page) -> std::borrow::Cow<'_, [GuideLine]> {
    let guides = page.ruler_guides.as_deref().unwrap_or_default();
    let inside = |g: &GuideLine| {
        let max = match g.axis {
            Axis::X => page.size.width,
            Axis::Y => page.size.height,
        };
        (0.0..=max).contains(&g.at)
    };
    if guides.iter().all(inside) {
        std::borrow::Cow::Borrowed(guides)
    } else {
        std::borrow::Cow::Owned(guides.iter().copied().filter(inside).collect())
    }
}

impl GuideLine {
    fn new(axis: Axis, at: f64) -> Self {
        Self {
            axis,
            at,
            span: None,
            slant: None,
        }
    }

    /// 过 `point`、沿 `direction` 的斜参考线：两头各留出 `margin`。
    fn slanted(point: Point, direction: Point, margin: f64) -> Self {
        Self {
            axis: Axis::X,
            at: 0.0,
            span: None,
            slant: Some([
                point.sub(direction.scale(margin)),
                point.add(direction.scale(margin)),
            ]),
        }
    }
}

/// 角度吸附的结果：吸附后的点，以及要画的那条斜参考线（吸上的点离锚点太近时没有线）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AngleSnap {
    pub point: Point,
    pub guide: Option<GuideLine>,
}

/// 角度吸附：拖动的点吸到过相邻锚点的 45° 对角线上——横平竖直之外最常用的「规整」角度。
/// `anchors` 是路线上与它相邻的点；`snapped` 说明 `point` 的 x / y 是不是已经吸到了别的点上
/// （端点、拐点）：吸过的那一维保留、只把另一维挪到线上；都没吸就取点在线上的正交投影。
/// 过两个锚点的两条对角线都够得着时取它们的交点。吸上的点离任一锚点不到两倍容差就不吸
/// （锚点旁边各个方向的线都在容差内，没有明确的目标）。返回 `None` 表示没吸上。
pub fn snap_to_angles(
    point: Point,
    snapped: (bool, bool),
    anchors: &[Point],
    threshold: f64,
    margin: f64,
) -> Option<AngleSnap> {
    // （锚点, 斜率 ±1, 离线的距离）：只留容差内的线
    let mut lines: Vec<(Point, f64, f64)> = anchors
        .iter()
        .map(|anchor| {
            let delta = point.sub(*anchor);
            let slope = if delta.x * delta.y < 0.0 { -1.0 } else { 1.0 };
            (
                *anchor,
                slope,
                (delta.y - slope * delta.x).abs() / std::f64::consts::SQRT_2,
            )
        })
        .filter(|(_, _, distance)| *distance < threshold)
        .collect();
    // 平行的两条线只留近的那条（一样近留先出现的）
    if lines.len() == 2 && lines[0].1 == lines[1].1 {
        if lines[1].2 < lines[0].2 {
            lines.swap(0, 1);
        }
        lines.truncate(1);
    }
    let (slope, result) = match lines.as_slice() {
        [] => return None,
        // 两条不同斜率的线：交点
        [(a, m, _), (b, _, _)] => {
            let x = (m * (b.y - a.y) + a.x + b.x) / 2.0;
            (*m, Point::new(x, a.y + m * (x - a.x)))
        }
        [(a, m, _)] => {
            let x = a.x + ((point.x - a.x) + m * (point.y - a.y)) / 2.0;
            let result = match snapped {
                // 两维都吸过了：只有本来就在线上才算
                (true, true) => {
                    if (point.y - a.y - m * (point.x - a.x)).abs() < 1e-6 {
                        point
                    } else {
                        return None;
                    }
                }
                (true, false) => Point::new(point.x, a.y + m * (point.x - a.x)),
                (false, true) => Point::new(a.x + m * (point.y - a.y), point.y),
                // 都没吸：正交投影
                (false, false) => Point::new(x, a.y + m * (x - a.x)),
            };
            (*m, result)
        }
        _ => unreachable!("最多两条线"),
    };
    // 离锚点太近：各个方向都在容差内，没有明确的目标
    if anchors
        .iter()
        .any(|anchor| anchor.dist(result) < 2.0 * threshold)
    {
        return None;
    }
    Some(AngleSnap {
        point: result,
        guide: Some(GuideLine::slanted(result, Point::new(1.0, slope), margin)),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "../../src/lib/types/bindings/SnapAxis.ts")]
pub enum Axis {
    X,
    Y,
}

/// 悬停不产生吸附。每一侧只在空隙中画一段，线的端点都在图形边界。
pub(super) struct HoverHints {
    source: Bounds,
    nearest: [Option<(f64, [Point; 2])>; 4],
}

impl HoverHints {
    pub fn new(source: Bounds) -> Self {
        Self {
            source,
            nearest: [None; 4],
        }
    }
    pub fn reaches(&self, b: Bounds) -> bool {
        let a = self.source.expand(1e-7);
        (a.min_x <= b.max_x && a.max_x >= b.min_x) || (a.min_y <= b.max_y && a.max_y >= b.min_y)
    }
    pub fn consider(&mut self, b: Bounds) {
        let a = self.source;
        let pairs = [
            (a.min_x, b.max_x, true),
            (a.max_x, b.min_x, true),
            (a.min_y, b.max_y, false),
            (a.max_y, b.min_y, false),
        ];
        for (i, (from, to, horizontal)) in pairs.into_iter().enumerate() {
            let distance = if i % 2 == 0 { from - to } else { to - from };
            if distance <= 1e-7 || self.nearest[i].is_some_and(|(gap, _)| gap <= distance) {
                continue;
            }
            let anchors = |r: Bounds| {
                if horizontal {
                    [center_y(r), r.min_y, r.max_y]
                } else {
                    [center_x(r), r.min_x, r.max_x]
                }
            };
            if let Some((at, _)) = anchors(a)
                .into_iter()
                .zip(anchors(b))
                .find(|(x, y)| (x - y).abs() < 1e-7)
            {
                let segment = [from, to].map(|end| {
                    if horizontal {
                        Point::new(end, at)
                    } else {
                        Point::new(at, end)
                    }
                });
                self.nearest[i] = Some((distance, segment));
            }
        }
    }
    pub fn lines(self) -> Vec<[Point; 2]> {
        self.nearest
            .into_iter()
            .flatten()
            .map(|(_, line)| line)
            .collect()
    }
}

/// 吸附结果：建议加到当前位置上的修正量，以及给前端画的参考线。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SnapResult {
    pub delta: Point,
    pub guides: Vec<GuideLine>,
}

/// 对「移动中的包围盒」做吸附。`threshold` 是文档单位的容差。
/// 这是不带开关的入口（一直吸）；带开关的见 [`snap_move_if`]。
#[cfg(test)]
pub fn snap_move(moving: Bounds, stationary: &[Bounds], threshold: f64) -> SnapResult {
    snap_move_with_guides(moving, stationary, threshold, &[])
}

fn snap_move_with_guides(
    moving: Bounds,
    stationary: &[Bounds],
    threshold: f64,
    ruler: &[GuideLine],
) -> SnapResult {
    let (dx, guide_x) = snap_axis(Axis::X, moving, stationary, threshold, ruler);
    let (dy, guide_y) = snap_axis(Axis::Y, moving, stationary, threshold, ruler);
    let mut guides = Vec::new();
    if let Some(at) = guide_x {
        guides.push(GuideLine::new(Axis::X, at));
    }
    if let Some(at) = guide_y {
        guides.push(GuideLine::new(Axis::Y, at));
    }
    SnapResult {
        delta: Point::new(dx, dy),
        guides,
    }
}

/// 按最终落点为每个方向保留一个对齐提示。受保护或 Shift 约束的方向不得被吸附拉偏。
pub fn constrain_move(
    mut result: SnapResult,
    moving: Bounds,
    stationary: &[Bounds],
    free: [bool; 2],
) -> SnapResult {
    if !free[0] {
        result.delta.x = 0.;
    }
    if !free[1] {
        result.delta.y = 0.;
    }
    result.guides.retain(|g| match g.axis {
        Axis::X => free[0],
        Axis::Y => free[1],
    });
    let placed = moving.translate(result.delta);
    for axis in [Axis::X, Axis::Y] {
        let anchors = |b: Bounds| match axis {
            Axis::X => [b.min_x, center_x(b), b.max_x],
            Axis::Y => [b.min_y, center_y(b), b.max_y],
        };
        let span = |b: Bounds| match axis {
            Axis::X => [b.min_y, b.max_y],
            Axis::Y => [b.min_x, b.max_x],
        };
        // 同宽或同高时边和中心同时重合。保留引起吸附的那一条；
        // 锁轴下没有修正量时，按左 / 上、中心、右 / 下的优先级补一条。
        let snapped = result.guides.iter_mut().find(|g| g.axis == axis);
        let mut candidates = anchors(placed);
        if let Some(guide) = &snapped {
            candidates[0] = guide.at;
        }
        for at in candidates {
            let matches = |value: f64| (value - at).abs() < 1e-7;
            let mut extent = span(placed);
            let mut aligned = false;
            for b in stationary {
                if anchors(*b).into_iter().any(matches) {
                    aligned = true;
                    let [lo, hi] = span(*b);
                    extent = [extent[0].min(lo), extent[1].max(hi)];
                }
            }
            if let Some(guide) = snapped {
                guide.span = Some(extent);
                break;
            }
            if aligned {
                result.guides.push(GuideLine {
                    axis,
                    at,
                    span: Some(extent),
                    slant: None,
                });
                break;
            }
        }
    }
    result
}

/// 带开关的移动吸附。`snap` 是前端随手势帧传来的「这一帧吸不吸附」：
/// - `None`（没传）/ `Some(true)`：照常吸附，结果与 [`snap_move`] 完全一致；
/// - `Some(false)`（参考线显示关着、或按住修饰键临时关闭）：既不改坐标也不出参考线。
pub fn snap_move_if(
    snap: Option<bool>,
    moving: Bounds,
    stationary: &[Bounds],
    threshold: f64,
    ruler: &[GuideLine],
) -> SnapResult {
    if snap == Some(false) {
        return SnapResult::default();
    }
    snap_move_with_guides(moving, stationary, threshold, ruler)
}

/// 缩放吸附的输入：缩放手势当前帧的事实，调用方原样填进来。
#[derive(Debug, Clone, Copy)]
pub struct ResizeSnapInput<'a> {
    /// 被缩放的元素（手势开始时的原件，没缩放过的几何）。一个元素按它自己的矩形吸附（随旋转），
    /// 多个元素按选区包围盒吸附（不旋转）。
    pub originals: &'a [ElementBase],
    pub(crate) limits: ResizeLimits,
    /// 被拖的手柄。
    pub handle: Handle,
    /// 指针位置（文档坐标，已扣掉抓取偏移——就是要交给 `resize_element` / `resize_group` 的那个点）。
    pub pointer: Point,
    /// 等比缩放（按住 Shift）：手柄沿对角线走，不做对齐吸附。
    pub keep_aspect: bool,
    /// 静止元素的呈现外接框（不含正在缩放的元素）。
    pub stationary: &'a [Bounds],
    /// 页面外接框：给了就把被拖的边 / 角吸到页面四边与两条中线上。
    pub page: Option<Bounds>,
    pub ruler: &'a [GuideLine],
    /// 容差（文档单位：屏幕像素 ÷ 视口缩放）。
    pub threshold: f64,
}

/// 缩放手势的吸附：对边固定，只吸附被拖动的边 / 角——让它落到静止元素的边、中线或页面参考线上，
/// 元素的其余部分照 `resize_element` / `resize_group` 的规则跟着伸缩。与移动吸附的差别：
/// - 只有被拖的那一 / 两根轴参与：边手柄吸一轴，角手柄吸两轴，不动的轴绝不改；
/// - 只做边 / 中线的对齐，不做等距（间距吸附对缩放没有意义）；
/// - 吸完尺寸不能小于最小尺寸，否则这一下不吸（不会把元素吸没）；
/// - 旋转过的单个元素按手柄的真实位置算：手柄沿元素自己那条边走，只吸它走得动的屏幕轴
///   （转了 90° 的「右边」手柄是上下走的，吸的是 y 方向的线）。
///
/// `snap` 的含义同 [`snap_move_if`]。返回值的 `delta` 是加到指针位置上的修正量；
/// 等比缩放、手柄不伸缩、没有参照时原样返回。
pub fn snap_resize(snap: Option<bool>, input: ResizeSnapInput<'_>) -> SnapResult {
    if snap == Some(false) || input.keep_aspect || input.limits.aspect {
        return SnapResult::default();
    }
    let (dir_x, dir_y) = input.handle.drag_direction();
    if dir_x.is_none() && dir_y.is_none() {
        return SnapResult::default();
    }
    // 候选参考线：静止元素与页面的两条边、一条中线
    let mut lines_x = Vec::new();
    let mut lines_y = Vec::new();
    for guide in input.ruler {
        match guide.axis {
            Axis::X => lines_x.push(guide.at),
            Axis::Y => lines_y.push(guide.at),
        }
    }
    for bounds in input.stationary.iter().chain(input.page.iter()) {
        lines_x.extend([bounds.min_x, center_x(*bounds), bounds.max_x]);
        lines_y.extend([bounds.min_y, center_y(*bounds), bounds.max_y]);
    }
    // 尺寸吸附：被拖的边落到「固定边往拖动方向量一个静止元素的宽 / 高」处，缩出来的尺寸就与它相同
    let (size_x, size_y) = size_lines(
        input.originals,
        input.handle,
        input.stationary,
        input.limits.locked,
    );
    lines_x.extend(size_x);
    lines_y.extend(size_y);
    match input.originals {
        [single] if single.rotation.rem_euclid(360.) != 0. => snap_resize_single(
            single,
            input.handle,
            input.pointer,
            (&lines_x, &lines_y),
            input.threshold,
            input.limits,
        ),
        _ => snap_resize_selection(
            input.originals,
            input.handle,
            input.pointer,
            (&lines_x, &lines_y),
            input.threshold,
            input.limits,
        ),
    }
    .unwrap_or_default()
}

/// 每根轴上的参考线。
type GuideLines<'a> = (&'a [f64], &'a [f64]);

/// 边手柄在某一根屏幕轴上的移动分量至少要有这么多（cos 45°）才吸那一轴：再小的话，
/// 要把边拖出很远才能让手柄落到那根线上。
const AXIS_REACH: f64 = std::f64::consts::FRAC_1_SQRT_2;

/// 尺寸吸附的参考线（横线一组、竖线一组）：被拖的边落到「固定边往拖动方向量一个静止元素的
/// 宽 / 高」处，缩出来的宽 / 高就等于那个静止元素的。旋转过的单个元素按它的真实朝向算：
/// 只有转了 90° 的倍数时这些线才与屏幕轴平行（转 90° 时它的宽沿屏幕竖直方向量，吸的是横线）；
/// 斜着的元素给不出画得出来的参考线，不参与。锁住的维度不给。
fn size_lines(
    originals: &[ElementBase],
    handle: Handle,
    stationary: &[Bounds],
    locked: [bool; 2],
) -> (Vec<f64>, Vec<f64>) {
    let (mut lines_x, mut lines_y) = (Vec::new(), Vec::new());
    let (dir_x, dir_y) = handle.drag_direction();
    let (dir_x, dir_y) = (dir_x.filter(|_| !locked[0]), dir_y.filter(|_| !locked[1]));
    if dir_x.is_none() && dir_y.is_none() {
        return (lines_x, lines_y);
    }
    let fixed = handle.opposite().anchor();
    match originals {
        [single] => {
            let rotation = single.rotation.rem_euclid(360.);
            if (rotation / 90. - (rotation / 90.).round()).abs() > 1e-9 {
                return (lines_x, lines_y);
            }
            let center = element_center(single);
            let anchor = rotate_point(
                Point::new(
                    single.x + fixed.x * single.width,
                    single.y + fixed.y * single.height,
                ),
                center,
                rotation,
            );
            // 元素自己的 x / y 轴在屏幕上的方向
            let along_x = rotate_vector(Point::new(1.0, 0.0), rotation);
            let along_y = rotate_vector(Point::new(0.0, 1.0), rotation);
            let mut push = |along: Point, at: Point| {
                if along.x.abs() > 0.5 {
                    lines_x.push(at.x);
                } else {
                    lines_y.push(at.y);
                }
            };
            for bounds in stationary {
                if let Some(dir) = dir_x {
                    push(along_x, anchor.add(along_x.scale(dir * bounds.width())));
                }
                if let Some(dir) = dir_y {
                    push(along_y, anchor.add(along_y.scale(dir * bounds.height())));
                }
            }
        }
        // 多选的外框（不旋转）
        _ => {
            if let Some(selection) = union_bounds(originals) {
                let anchor = Point::new(
                    selection.min_x + fixed.x * selection.width(),
                    selection.min_y + fixed.y * selection.height(),
                );
                for bounds in stationary {
                    if let Some(dir) = dir_x {
                        lines_x.push(anchor.x + dir * bounds.width());
                    }
                    if let Some(dir) = dir_y {
                        lines_y.push(anchor.y + dir * bounds.height());
                    }
                }
            }
        }
    }
    (lines_x, lines_y)
}

/// 单个未旋转元素或多选的外框，沿屏幕轴独立吸附。
fn snap_resize_selection(
    originals: &[ElementBase],
    handle: Handle,
    pointer: Point,
    lines: GuideLines<'_>,
    threshold: f64,
    limits: ResizeLimits,
) -> Option<SnapResult> {
    let selection = union_bounds(originals)?;
    let fixed = handle.opposite().anchor();
    let anchor = Point::new(
        selection.min_x + fixed.x * selection.width(),
        selection.min_y + fixed.y * selection.height(),
    );
    let (dir_x, dir_y) = handle.drag_direction();
    let mut moved = pointer;
    let mut guides = Vec::new();
    // 候选必须在固定边的正确一侧，并为最小成员留出空间。一个方向
    // 受限，不应拦住另一个方向对齐，或掩盖容差内稍远的可用参考线。
    for (i, (axis, dir, value, fixed, size, candidates)) in [
        (
            Axis::X,
            dir_x,
            pointer.x,
            anchor.x,
            selection.width(),
            lines.0,
        ),
        (
            Axis::Y,
            dir_y,
            pointer.y,
            anchor.y,
            selection.height(),
            lines.1,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let Some(direction) = dir else { continue };
        if limits.locked[i] {
            continue;
        }
        let minimum = MIN_SIZE.max(size * limits.floor[i]).max(limits.snap_min[i]);
        if let Some(at) = nearest_line(candidates, value, threshold, |at| {
            direction * (at - fixed) + 1e-9 >= minimum
        }) {
            match axis {
                Axis::X => moved.x = at,
                Axis::Y => moved.y = at,
            }
            guides.push(GuideLine::new(axis, at));
        }
    }
    Some(SnapResult {
        delta: moved.sub(pointer),
        guides,
    })
}

/// 单个元素：在「以对边固定点为原点、抵消元素旋转」的坐标系里算——与 `resize_element`
/// 同一个坐标系，手柄沿元素自己的边走。
fn snap_resize_single(
    base: &ElementBase,
    handle: Handle,
    pointer: Point,
    lines: GuideLines<'_>,
    threshold: f64,
    limits: ResizeLimits,
) -> Option<SnapResult> {
    let center = element_center(base);
    let fixed = handle.opposite().anchor();
    let anchor = rotate_point(
        Point::new(
            base.x + fixed.x * base.width,
            base.y + fixed.y * base.height,
        ),
        center,
        base.rotation,
    );
    // p 的 x / y 是手柄沿元素自身的宽 / 高方向离固定点的距离（带方向），缩放后的尺寸由它决定
    let p = rotate_point(pointer, anchor, -base.rotation).sub(anchor);
    let (mut dir_x, mut dir_y) = handle.drag_direction();
    let mut local = Point::new(dir_x.map_or(0., |_| p.x), dir_y.map_or(0., |_| p.y));
    // 锁住的维度保留原长度。旋转后另一维仍能沿自身的方向吸附。
    if limits.locked[0] {
        local.x = dir_x.take().unwrap_or(0.) * base.width;
    }
    if limits.locked[1] {
        local.y = dir_y.take().unwrap_or(0.) * base.height;
    }
    let handle_at = anchor.add(rotate_vector(local, base.rotation));
    let min_w = MIN_SIZE.max(base.width * limits.floor[0]);
    let min_h = MIN_SIZE.max(base.height * limits.floor[1]);
    let sizes_ok = |q: Point| {
        dir_x.is_none_or(|dir| dir * q.x + 1e-9 >= min_w)
            && dir_y.is_none_or(|dir| dir * q.y + 1e-9 >= min_h)
    };
    let (next, guides) = match (dir_x, dir_y) {
        (None, None) => return None,
        // 边手柄只有一个自由度
        (Some(_), None) => snap_resize_side(
            true,
            base.rotation,
            p,
            handle_at,
            lines,
            threshold,
            &sizes_ok,
        )?,
        (None, Some(_)) => snap_resize_side(
            false,
            base.rotation,
            p,
            handle_at,
            lines,
            threshold,
            &sizes_ok,
        )?,
        _ => snap_resize_corner(base.rotation, p, handle_at, lines, threshold, &sizes_ok),
    };
    // 换算回指针：指针沿元素自己的轴挪，缩放出来的尺寸才正好落在参考线上
    let delta = rotate_vector(next.sub(p), base.rotation);
    Some(SnapResult { delta, guides })
}

/// 边手柄：手柄沿元素自己那条边的法向走，只有这一个自由度。两根屏幕轴都看，取离手柄最近的线。
/// 返回新的 `p` 与参考线；没有吸到返回 `None`。
fn snap_resize_side(
    free_x: bool,
    rotation: f64,
    p: Point,
    handle_at: Point,
    lines: GuideLines<'_>,
    threshold: f64,
    sizes_ok: &impl Fn(Point) -> bool,
) -> Option<(Point, Vec<GuideLine>)> {
    // 手柄移动的方向（单位向量）：元素自身的 x 轴（或 y 轴）转到屏幕上
    let along = rotate_vector(
        if free_x {
            Point::new(1.0, 0.0)
        } else {
            Point::new(0.0, 1.0)
        },
        rotation,
    );
    // （离线的距离, 要走的距离, 新的 p, 参考线）
    let mut best: Option<(f64, f64, Point, GuideLine)> = None;
    for (axis, reach, at, candidates) in [
        (Axis::X, along.x, handle_at.x, lines.0),
        (Axis::Y, along.y, handle_at.y, lines.1),
    ] {
        if reach.abs() < AXIS_REACH {
            continue;
        }
        for line in candidates.iter().copied() {
            let distance = (line - at).abs();
            if distance > threshold {
                continue;
            }
            // 手柄沿自己的方向走 travel 之后落在这条线上
            let travel = (line - at) / reach;
            let next = if free_x {
                Point::new(p.x + travel, p.y)
            } else {
                Point::new(p.x, p.y + travel)
            };
            if !sizes_ok(next) {
                continue;
            }
            let better = best.is_none_or(|(best_distance, best_travel, _, _)| {
                distance < best_distance
                    || (distance == best_distance && travel.abs() < best_travel)
            });
            if better {
                best = Some((distance, travel.abs(), next, GuideLine::new(axis, line)));
            }
        }
    }
    let (_, _, next, guide) = best?;
    Some((next, vec![guide]))
}

/// 角手柄：两个自由度，两根屏幕轴各取离手柄最近的线（先横后纵，各自都要缩完尺寸合法）。
fn snap_resize_corner(
    rotation: f64,
    p: Point,
    handle_at: Point,
    lines: GuideLines<'_>,
    threshold: f64,
    sizes_ok: &impl Fn(Point) -> bool,
) -> (Point, Vec<GuideLine>) {
    let mut next = p;
    let mut guides = Vec::new();
    for (axis, at, candidates) in [
        (Axis::X, handle_at.x, lines.0),
        (Axis::Y, handle_at.y, lines.1),
    ] {
        let candidate = |line| {
            let shift = match axis {
                Axis::X => Point::new(line - at, 0.0),
                Axis::Y => Point::new(0.0, line - at),
            };
            next.add(rotate_vector(shift, -rotation))
        };
        if let Some(line) = nearest_line(candidates, at, threshold, |v| sizes_ok(candidate(v))) {
            next = candidate(line);
            guides.push(GuideLine::new(axis, line));
        }
    }
    (next, guides)
}

/// 离 `value` 最近的参考线（容差内）；并列取先出现的那条。
fn nearest_line(
    lines: &[f64],
    value: f64,
    threshold: f64,
    allowed: impl Fn(f64) -> bool,
) -> Option<f64> {
    lines
        .iter()
        .copied()
        .filter(|line| (line - value).abs() <= threshold && allowed(*line))
        .min_by(|a, b| {
            (a - value)
                .abs()
                .partial_cmp(&(b - value).abs())
                .unwrap_or(std::cmp::Ordering::Equal)
        })
}

fn min_x(b: Bounds) -> f64 {
    b.min_x
}

fn max_x(b: Bounds) -> f64 {
    b.max_x
}

fn center_x(b: Bounds) -> f64 {
    (b.min_x + b.max_x) / 2.0
}

fn size_x(b: Bounds) -> f64 {
    b.max_x - b.min_x
}

fn min_y(b: Bounds) -> f64 {
    b.min_y
}

fn max_y(b: Bounds) -> f64 {
    b.max_y
}

fn center_y(b: Bounds) -> f64 {
    (b.min_y + b.max_y) / 2.0
}

fn size_y(b: Bounds) -> f64 {
    b.max_y - b.min_y
}

fn overlaps_y(a: Bounds, b: Bounds) -> bool {
    a.min_y <= b.max_y && a.max_y >= b.min_y
}

fn overlaps_x(a: Bounds, b: Bounds) -> bool {
    a.min_x <= b.max_x && a.max_x >= b.min_x
}

/// 记录候选：容差内、且修正量比现有候选更小（等距不优于点吸附——纯按距离）。
fn consider(best: &mut Option<(f64, f64)>, correction: f64, guide: f64, threshold: f64) {
    if correction.abs() <= threshold && best.is_none_or(|(c, _)| correction.abs() < c.abs()) {
        *best = Some((correction, guide));
    }
}

/// 一根轴上的吸附：返回 (修正量, 参考线位置或 None)。
fn snap_axis(
    axis: Axis,
    moving: Bounds,
    stationary: &[Bounds],
    threshold: f64,
    ruler: &[GuideLine],
) -> (f64, Option<f64>) {
    type AxisGet = fn(Bounds) -> f64;
    let (min_of, max_of, center_of, size_of): (AxisGet, AxisGet, AxisGet, AxisGet) = match axis {
        Axis::X => (min_x, max_x, center_x, size_x),
        Axis::Y => (min_y, max_y, center_y, size_y),
    };
    let overlaps_other: fn(Bounds, Bounds) -> bool = match axis {
        Axis::X => overlaps_y,
        Axis::Y => overlaps_x,
    };
    let anchors = |b: Bounds| [min_of(b), center_of(b), max_of(b)];

    let mut best: Option<(f64, f64)> = None;

    // 点吸附：点可以跨行跨列，不能使用下方的间距筛选。
    let moving_anchors = anchors(moving);
    // 标尺线只有一个轴，不可充当间距吸附的虚拟图形。
    for guide in ruler.iter().filter(|g| g.axis == axis) {
        for anchor in moving_anchors {
            consider(&mut best, guide.at - anchor, guide.at, threshold);
        }
    }
    for stationary_bounds in stationary {
        let fixed_anchors = anchors(*stationary_bounds);
        for moving_anchor in moving_anchors {
            for stationary_anchor in fixed_anchors {
                if moving_anchor == stationary_anchor && threshold >= 0. {
                    return (0., Some(stationary_anchor));
                }
                consider(
                    &mut best,
                    stationary_anchor - moving_anchor,
                    stationary_anchor,
                    threshold,
                );
            }
        }
    }

    // 间距要求左框与移动框在另一轴重叠，右框只要求与左框重叠。
    // 用全部可能左框的范围筛两端，避免漏掉跨行大容器另一侧的右框；保留原顺序以保证等距时的优先级。
    let candidates;
    let stationary = if stationary.len() > 64 {
        let span = stationary
            .iter()
            .copied()
            .filter(|&b| overlaps_other(moving, b))
            .reduce(Bounds::union);
        let Some(span) = span else {
            return best.map_or((0., None), |(d, g)| (d, Some(g)));
        };
        candidates = stationary
            .iter()
            .copied()
            .filter(|&b| overlaps_other(span, b))
            .collect::<Vec<_>>();
        candidates.as_slice()
    } else {
        stationary
    };

    // 间距吸附：一对静止元素之间的空隙（另一轴区间要有重叠，空隙才看得见）
    for (i, first) in stationary.iter().enumerate() {
        for second in stationary.iter().skip(i + 1) {
            let (left, right) = if min_of(*first) <= min_of(*second) {
                (first, second)
            } else {
                (second, first)
            };
            if !overlaps_other(moving, *left) || !overlaps_other(*left, *right) {
                continue;
            }
            let (left_max, right_min) = (max_of(*left), min_of(*right));
            let gap = right_min - left_max;
            // 该对自身要有看得见的空隙，移动框也要与它们在另一轴上同处一段（跟 excalidraw 一致）
            if gap <= 0.0 {
                continue;
            }
            // 空隙中置
            if gap > size_of(moving) {
                let target = left_max + gap / 2.0;
                consider(&mut best, target - center_of(moving), target, threshold);
            }
            // 贴到右边元素的右侧，保持同样间距
            let target_min = max_of(*right) + gap;
            consider(
                &mut best,
                target_min - min_of(moving),
                target_min,
                threshold,
            );
            // 贴到左边元素的左侧
            let target_max = min_of(*left) - gap;
            consider(
                &mut best,
                target_max - max_of(moving),
                target_max,
                threshold,
            );
        }
    }

    best.map(|(correction, guide)| (correction, Some(guide)))
        .unwrap_or((0.0, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(x: f64, y: f64, w: f64, h: f64) -> Bounds {
        Bounds::from_rect(x, y, w, h)
    }

    #[test]
    fn hover_only_spans_the_nearest_exactly_aligned_gaps() {
        let mut hints = HoverHints::new(bounds(20., 20., 10., 10.));
        for b in [
            bounds(0., 0., 80., 80.),
            bounds(80., 20., 10., 10.),
            bounds(40., 20., 10., 10.),
            bounds(32., 20.5, 10., 10.),
            bounds(20., 0., 15., 10.),
            bounds(25., 25., 10., 10.),
            bounds(0., 20., 10., 10.),
            bounds(15., 50., 20., 10.),
        ] {
            hints.consider(b);
        }
        assert_eq!(
            hints.lines(),
            vec![
                [Point::new(20., 25.), Point::new(10., 25.)],
                [Point::new(30., 25.), Point::new(40., 25.)],
                [Point::new(20., 20.), Point::new(20., 10.)],
                [Point::new(25., 30.), Point::new(25., 50.)],
            ]
        );
    }

    #[test]
    fn move_keeps_coincident_guides_without_overriding_axis_lock() {
        let moving = bounds(0., 20., 60., 32.);
        let stationary = [bounds(3., 100., 60., 32.), bounds(120., 20., 60., 32.)];
        let snapped = snap_move(moving, &stationary, 5.);
        let constrained = constrain_move(snapped.clone(), moving, &stationary, [false, true]);
        assert_eq!(constrained.delta, Point::new(0., 0.));
        assert_eq!(constrained.guides.len(), 1);
        assert_eq!(constrained.guides[0].at, 20.);
        assert!(constrained
            .guides
            .iter()
            .all(|g| g.span == Some([0., 180.])));
        assert!(constrained.guides.iter().all(|g| g.axis == Axis::Y));
        let both = constrain_move(snapped, moving, &stationary, [true, true]);
        assert_eq!(both.delta, Point::new(3., 0.));
        assert_eq!(both.guides.len(), 2);
        assert_eq!(both.guides[0].at, 3.);
        assert_eq!(both.guides[1].at, 20.);
    }

    #[test]
    fn no_snap_when_far_or_no_neighbors() {
        let far = snap_move(
            bounds(100.0, 100.0, 50.0, 50.0),
            &[bounds(0.0, 0.0, 50.0, 50.0)],
            8.0,
        );
        assert_eq!(far.delta, Point::ZERO);
        assert!(far.guides.is_empty());
        let empty = snap_move(bounds(100.0, 100.0, 50.0, 50.0), &[], 8.0);
        assert_eq!(empty.delta, Point::ZERO);
        assert!(empty.guides.is_empty());
    }

    #[test]
    fn point_snap_aligns_the_nearest_anchor_pair() {
        // 移动框右边 150 靠近静止框左边 156（差 6）
        let result = snap_move(
            bounds(100.0, 100.0, 50.0, 50.0),
            &[bounds(156.0, 0.0, 50.0, 50.0)],
            8.0,
        );
        assert!((result.delta.x - 6.0).abs() < 1e-9, "{:?}", result.delta);
        assert_eq!(result.delta.y, 0.0);
        assert_eq!(result.guides, [GuideLine::new(Axis::X, 156.0)]);

        // 超出容差不吸
        let result = snap_move(
            bounds(100.0, 100.0, 50.0, 50.0),
            &[bounds(160.0, 0.0, 50.0, 50.0)],
            8.0,
        );
        assert_eq!(result.delta, Point::ZERO);
    }

    #[test]
    fn point_snap_takes_the_closest_candidate() {
        // 候选 A：对齐到 156（移动框右边差 6）；候选 B：对齐到 127（移动框中心差 2）
        let result = snap_move(
            bounds(100.0, 100.0, 50.0, 50.0),
            &[
                bounds(156.0, 0.0, 50.0, 50.0),
                bounds(127.0, 0.0, 50.0, 50.0),
            ],
            8.0,
        );
        assert!((result.delta.x - 2.0).abs() < 1e-9, "{:?}", result.delta);
        // 127 与 152 都是差 2 的候选：并列时取先出现的那条（迭代顺序稳定）
        assert_eq!(result.guides, [GuideLine::new(Axis::X, 127.0)]);
    }

    #[test]
    fn both_axes_snap_independently() {
        // x：移动框右边 150 → 静止框左边 156（+6）；y：移动框中心 125 → 静止框中心 131（+6）
        let result = snap_move(
            bounds(100.0, 100.0, 50.0, 50.0),
            &[bounds(156.0, 106.0, 50.0, 50.0)],
            8.0,
        );
        assert!((result.delta.x - 6.0).abs() < 1e-9 && (result.delta.y - 6.0).abs() < 1e-9);
        assert_eq!(result.guides.len(), 2);
    }

    #[test]
    fn large_page_gap_candidates_keep_the_far_end_of_a_spanning_neighbor() {
        // 右框与移动框不相交，但与左框重叠，仍然应该吸到左侧等间距。
        let moving = bounds(0., 0., 10., 10.);
        let left = bounds(43., 0., 10., 100.);
        let right = bounds(83., 90., 10., 10.);
        let mut stationary = vec![right, left];
        let expected = snap_axis(Axis::X, moving, &stationary, 8., &[]);
        assert_eq!(expected, (3., Some(13.)));
        for i in 0..120 {
            stationary.push(bounds(500. + i as f64 * 40., 500., 20., 20.));
        }
        assert_eq!(snap_axis(Axis::X, moving, &stationary, 8., &[]), expected);
        // 点对齐仍可引用远处元素；两个同距离的点按原顺序取第一个。
        stationary.push(bounds(1., 700., 10., 10.));
        stationary.push(bounds(-1., 800., 10., 10.));
        assert_eq!(
            snap_axis(Axis::X, moving, &stationary, 8., &[]),
            (1., Some(1.))
        );
    }

    #[test]
    fn gap_snap_centers_inside_a_large_gap() {
        // 静止两框间空隙 150（50 → 200），移动框宽 50：中置目标中心 x = 125。
        // 移动框 y 取 40：与该对的 y 区间 [0,50] 有重叠，但各锚点都在容差外——只测 x 轴
        let result = snap_move(
            bounds(95.0, 40.0, 50.0, 50.0),
            &[bounds(0.0, 0.0, 50.0, 50.0), bounds(200.0, 0.0, 50.0, 50.0)],
            8.0,
        );
        // 移动框中心 120 → 修正 +5 到 125
        assert!((result.delta.x - 5.0).abs() < 1e-9, "{:?}", result.delta);
        assert_eq!(result.delta.y, 0.0);
        assert_eq!(result.guides, [GuideLine::new(Axis::X, 125.0)]);
    }

    #[test]
    fn gap_snap_keeps_the_spacing_on_the_side() {
        // 两框 (0..50) 与 (60..110) 的间距是 10；把移动框贴到右框右侧（目标 min_x = 120）
        let result = snap_move(
            bounds(118.0, -25.0, 50.0, 50.0),
            &[bounds(0.0, 0.0, 50.0, 50.0), bounds(60.0, 0.0, 50.0, 50.0)],
            8.0,
        );
        // x：等距候选修正 +2（120 − 118），优于点吸附（|110 − 118| = 8）
        assert!((result.delta.x - 2.0).abs() < 1e-9, "{:?}", result.delta);
        assert!(result.guides.contains(&GuideLine::new(Axis::X, 120.0)));
        // y：移动框中心 0 与静止框上边 0 对齐（点吸附）
        assert!(result.guides.contains(&GuideLine::new(Axis::Y, 0.0)));
    }

    #[test]
    fn gap_snap_ignores_pairs_without_perpendicular_overlap() {
        // 沿 x 有空隙，但 y 完全不重叠：空隙看不见，不产生等距候选
        let result = snap_move(
            bounds(95.0, 200.0, 50.0, 50.0),
            &[bounds(0.0, 0.0, 50.0, 50.0), bounds(200.0, 0.0, 50.0, 50.0)],
            8.0,
        );
        assert_eq!(result.delta, Point::ZERO);
        assert!(result.guides.is_empty());
    }

    #[test]
    fn vertical_axis_works_the_same() {
        // y 方向：移动框底 150 → 静止框顶 156（+6）；x 方向远离，不吸
        let result = snap_move(
            bounds(0.0, 100.0, 50.0, 50.0),
            &[bounds(200.0, 156.0, 50.0, 50.0)],
            8.0,
        );
        assert!((result.delta.y - 6.0).abs() < 1e-9, "{:?}", result.delta);
        assert_eq!(result.guides, [GuideLine::new(Axis::Y, 156.0)]);
    }

    #[test]
    fn move_snaps_only_when_the_frame_allows_it() {
        // 开关未传 / 传真：与一直以来的移动吸附完全一致
        let moving = bounds(100.0, 100.0, 50.0, 50.0);
        let stationary = [bounds(156.0, 106.0, 50.0, 50.0)];
        let always = snap_move(moving, &stationary, 8.0);
        assert!(!always.guides.is_empty());
        assert_eq!(snap_move_if(None, moving, &stationary, 8.0, &[]), always);
        assert_eq!(
            snap_move_if(Some(true), moving, &stationary, 8.0, &[]),
            always
        );
        // 参考线显示关着、或按住修饰键临时关闭：既不改坐标，也不出参考线
        assert_eq!(
            snap_move_if(Some(false), moving, &stationary, 8.0, &[]),
            SnapResult::default()
        );
    }

    #[test]
    fn rotated_elements_are_measured_by_their_rotated_bounding_box() {
        // 吸附只认调用方给的「呈现外接框」：带旋转的元素给旋转后的轴对齐包围盒（椭圆的真实外接框）。
        // 160×40 的椭圆转 90°：真实外接框是中心 (180,220) 周围的 40×160，x ∈ [160,200]
        use crate::engine::geom::element_bounds;
        use crate::engine::model::{Element, Page, PageSize, ShapeElement, ShapeKind};
        let page = Page::new("p", PageSize::A4_LANDSCAPE);
        let mut ellipse = ShapeElement::new(100.0, 200.0, 160.0, 40.0, ShapeKind::Ellipse);
        ellipse.base.rotation = 90.0;
        let presented = crate::engine::render::presented_base(&page, &Element::Shape(ellipse));
        let stationary = [element_bounds(&presented)];
        assert_close(stationary[0].min_x, 160.0, "真实外接框左边");
        assert_close(stationary[0].max_x, 200.0, "真实外接框右边");
        // 移动框右边 156 → 吸到真实外接框的左边 160（+4）。
        // 要是退回「未旋转的元素框」(100..260)，吸到的会是左边 100（−6）
        let result = snap_move(bounds(106.0, 100.0, 50.0, 50.0), &stationary, 8.0);
        assert_eq!(result.delta, Point::new(4.0, 0.0));
        assert_eq!(result.guides, [GuideLine::new(Axis::X, 160.0)]);
    }

    #[test]
    fn gap_snap_skips_pairs_that_overlap_along_the_axis() {
        // 两个静止元素沿 x 重叠（30..80 压在 0..50 上）：没有看得见的空隙，
        // 不出等距候选、也不出参考线（不会算出负间隙）。y 取 34 是为了避开锚点对齐的干扰
        let overlapping = [bounds(0.0, 0.0, 50.0, 50.0), bounds(30.0, 0.0, 50.0, 50.0)];
        assert_eq!(
            snap_move(bounds(100.0, 34.0, 50.0, 50.0), &overlapping, 8.0),
            SnapResult::default()
        );
        // 一个包住另一个：同理
        let nested = [
            bounds(0.0, 0.0, 100.0, 100.0),
            bounds(40.0, 40.0, 10.0, 10.0),
        ];
        assert_eq!(
            snap_move(bounds(120.0, 10.0, 50.0, 10.0), &nested, 8.0),
            SnapResult::default()
        );
        // 正在移动的元素压在静止元素身上：同样不出负间隙的等距候选
        let pair = [bounds(0.0, 0.0, 50.0, 50.0), bounds(60.0, 0.0, 50.0, 50.0)];
        assert_eq!(
            snap_move(bounds(100.0, 34.0, 50.0, 50.0), &pair, 8.0),
            SnapResult::default()
        );
    }

    // ----- 缩放吸附 -----

    use crate::engine::geom::resize::{resize_element, resize_group};
    use crate::engine::geom::to_document;

    fn base(x: f64, y: f64, width: f64, height: f64) -> ElementBase {
        ElementBase {
            id: "e".to_string(),
            x,
            y,
            width,
            height,
            rotation: 0.0,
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

    fn rotated(mut element: ElementBase, degrees: f64) -> ElementBase {
        element.rotation = degrees;
        element
    }

    fn resize_input<'a>(
        originals: &'a [ElementBase],
        handle: Handle,
        pointer: Point,
        stationary: &'a [Bounds],
    ) -> ResizeSnapInput<'a> {
        ResizeSnapInput {
            limits: ResizeLimits::new(originals.iter(), originals.len() > 1, [0.; 2]),
            originals,
            handle,
            pointer,
            keep_aspect: false,
            stationary,
            page: None,
            ruler: &[],
            threshold: 8.0,
        }
    }

    fn assert_close(actual: f64, expected: f64, what: &str) {
        assert!(
            (actual - expected).abs() < 1e-9,
            "{what}: {actual} ≠ {expected}"
        );
    }

    #[test]
    fn ruler_guides_only_contribute_their_own_axis_and_obey_constraints() {
        let ruler = [GuideLine::new(Axis::X, 154.), GuideLine::new(Axis::Y, 67.)];
        let moving = bounds(100., 20., 50., 50.);
        let stationary = [bounds(156., 100., 50., 50.)];
        let result = snap_move_if(None, moving, &stationary, 8., &ruler);
        assert_eq!(result.delta, Point::new(4., -3.));
        assert_eq!(
            constrain_move(result, moving, &stationary, [false, true]).delta,
            Point::new(0., -3.)
        );
        assert_eq!(
            snap_move_if(Some(false), moving, &stationary, 8., &ruler),
            SnapResult::default()
        );
        let originals = [base(10., 10., 100., 50.)];
        let mut input = resize_input(&originals, Handle::E, Point::new(150., 20.), &stationary);
        input.ruler = &ruler;
        assert_eq!(snap_resize(None, input).delta, Point::new(4., 0.));
        input.keep_aspect = true;
        assert_eq!(snap_resize(None, input), SnapResult::default());
    }

    #[test]
    fn resize_snaps_only_the_dragged_edge() {
        // 元素 (10,10,100,50)，拖右边中点：右边现在在 x = 150，离静止元素的左边 156 差 6
        let originals = [base(10.0, 10.0, 100.0, 50.0)];
        let element = &originals[0];
        let stationary = [bounds(156.0, 0.0, 50.0, 50.0)];
        let pointer = Point::new(150.0, 20.0);
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::E, pointer, &stationary),
        );
        assert_eq!(result.delta, Point::new(6.0, 0.0), "边手柄只吸被拖的那一轴");
        assert_eq!(result.guides, [GuideLine::new(Axis::X, 156.0)]);
        // 交给缩放：右边落到 156，对边（左边）与另一根轴纹丝不动
        let resized = resize_element(element, Handle::E, pointer.add(result.delta), false);
        assert_close(resized.x, 10.0, "左边不动");
        assert_close(resized.x + resized.width, 156.0, "右边吸到 156");
        assert_close(resized.y, 10.0, "y 不动");
        assert_close(resized.height, 50.0, "高不变");

        // 超出容差不吸
        let far = [bounds(160.0, 0.0, 50.0, 50.0)];
        assert_eq!(
            snap_resize(None, resize_input(&originals, Handle::E, pointer, &far)),
            SnapResult::default()
        );
    }

    #[test]
    fn resize_corner_snaps_both_axes_and_keeps_the_opposite_corner() {
        let originals = [base(10.0, 10.0, 100.0, 50.0)];
        let element = &originals[0];
        // x 方向的参照：静止元素的左边在 116；y 方向的参照：另一个元素的上边在 100
        let stationary = [
            bounds(0.0, 100.0, 50.0, 50.0),
            bounds(116.0, 0.0, 50.0, 10.0),
        ];
        let pointer = Point::new(120.0, 96.0);
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::Se, pointer, &stationary),
        );
        assert_eq!(result.delta, Point::new(-4.0, 4.0));
        assert_eq!(
            result.guides,
            [
                GuideLine::new(Axis::X, 116.0),
                GuideLine::new(Axis::Y, 100.0)
            ]
        );
        let resized = resize_element(element, Handle::Se, pointer.add(result.delta), false);
        assert_close(resized.x, 10.0, "对角固定：左边不动");
        assert_close(resized.y, 10.0, "对角固定：上边不动");
        assert_close(resized.x + resized.width, 116.0, "右边吸到 116");
        assert_close(resized.y + resized.height, 100.0, "下边吸到 100");
    }

    #[test]
    fn resize_snaps_to_the_page_edges_and_center_lines() {
        let originals = [base(100.0, 100.0, 50.0, 50.0)];
        let page = Bounds::from_rect(0.0, 0.0, 400.0, 300.0);
        // 没给页面就没有页面参考线
        assert_eq!(
            snap_resize(
                None,
                resize_input(&originals, Handle::E, Point::new(197.0, 100.0), &[])
            ),
            SnapResult::default()
        );
        // 右边吸到页面竖直中线 200
        let mut input = resize_input(&originals, Handle::E, Point::new(197.0, 100.0), &[]);
        input.page = Some(page);
        let result = snap_resize(None, input);
        assert_eq!(result.delta, Point::new(3.0, 0.0));
        assert_eq!(result.guides, [GuideLine::new(Axis::X, 200.0)]);
        // 左上角吸到页面左上角 (0, 0)
        let mut input = resize_input(&originals, Handle::Nw, Point::new(-5.0, -3.0), &[]);
        input.page = Some(page);
        let result = snap_resize(None, input);
        assert_eq!(result.delta, Point::new(5.0, 3.0));
        assert_eq!(result.guides.len(), 2);
    }

    #[test]
    fn resize_does_not_snap_when_it_is_off_or_aspect_locked() {
        let originals = [base(10.0, 10.0, 100.0, 50.0)];
        let stationary = [bounds(156.0, 0.0, 50.0, 50.0)];
        let input = resize_input(&originals, Handle::E, Point::new(150.0, 20.0), &stationary);
        // 这一帧不吸附：既不改坐标也不出参考线
        assert_eq!(snap_resize(Some(false), input), SnapResult::default());
        // 等比缩放：手柄沿对角线走，不做对齐吸附（同参考软件）
        let mut locked = input;
        locked.keep_aspect = true;
        assert_eq!(snap_resize(None, locked), SnapResult::default());
        assert!(!snap_resize(Some(true), input).guides.is_empty());
        // 没有可拖的轴（旋转手柄）、没有参照、没有元素：原样返回
        assert_eq!(
            snap_resize(
                None,
                resize_input(
                    &originals,
                    Handle::Rotate,
                    Point::new(999.0, 999.0),
                    &stationary
                )
            ),
            SnapResult::default()
        );
        assert_eq!(
            snap_resize(
                None,
                resize_input(&originals, Handle::Se, Point::new(999.0, 999.0), &[])
            ),
            SnapResult::default()
        );
        assert_eq!(
            snap_resize(
                None,
                resize_input(&[], Handle::Se, Point::new(999.0, 999.0), &stationary)
            ),
            SnapResult::default()
        );
    }

    #[test]
    fn resize_rejects_targets_that_would_collapse_the_element() {
        let originals = [base(10.0, 10.0, 100.0, 50.0)];
        // 拖左边中点，左边已经拉到离对边（x = 110）只剩 2 的地方：静止元素的右边 110 虽在
        // 容差内，吸过去宽度就是 0——这一下不吸
        let collapsing = [bounds(60.0, 0.0, 50.0, 50.0)];
        assert_eq!(
            snap_resize(
                None,
                resize_input(&originals, Handle::W, Point::new(108.0, 30.0), &collapsing)
            ),
            SnapResult::default()
        );
        // 线在 108：吸过去还剩 2 宽，照吸
        let fitting = [bounds(58.0, 0.0, 50.0, 50.0)];
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::W, Point::new(104.0, 30.0), &fitting),
        );
        assert_eq!(result.delta, Point::new(4.0, 0.0));
    }

    #[test]
    fn resize_uses_the_nearest_reachable_guide_on_each_axis() {
        // 10pt 的最窄成员限制整组宽度不小于 24pt。
        let items = [base(100., 100., 10., 80.), base(300., 100., 40., 80.)];
        let lines = [
            GuideLine::new(Axis::X, 119.),
            GuideLine::new(Axis::Y, 225.),
            GuideLine::new(Axis::X, 124.),
        ];
        let mut input = resize_input(&items, Handle::Se, Point::new(120., 227.), &[]);
        input.ruler = &lines[..2];
        let vertical = snap_resize(None, input);
        assert_eq!(vertical.delta, Point::new(0., -2.));
        assert_eq!(vertical.guides, [lines[1]]);
        input.ruler = &lines;
        let both = snap_resize(None, input);
        assert_eq!(both.delta, Point::new(4., -2.));
        assert_eq!(both.guides, [lines[2], lines[1]]);
        let resized =
            resize_group(&items, Handle::Se, input.pointer.add(both.delta), false).unwrap();
        let actual = union_bounds(&resized).unwrap();
        assert_eq!((actual.max_x, actual.max_y), (124., 225.));
        // 越过不动的右边后，不能再吸到右边以外。
        input.handle = Handle::W;
        input.pointer = Point::new(366., 140.);
        let outside = [GuideLine::new(Axis::X, 368.)];
        input.ruler = &outside;
        assert_eq!(snap_resize(None, input), SnapResult::default());
    }

    #[test]
    fn resize_respects_merged_cell_minima_and_protected_dimensions() {
        let mut items = [base(100., 100., 240., 80.)];
        let lines = [GuideLine::new(Axis::X, 103.), GuideLine::new(Axis::Y, 225.)];
        let pointer = Point::new(105., 227.);
        let mut input = resize_input(&items, Handle::Se, pointer, &[]);
        input.ruler = &lines;
        input.limits.floor[0] = 1. / 24.;
        assert_eq!(snap_resize(None, input).guides, [lines[1]]);
        items[0].protection.width = true;
        let mut input = resize_input(&items, Handle::Se, pointer, &[]);
        input.ruler = &lines;
        assert_eq!(snap_resize(None, input).guides, [lines[1]]);
        items[0].protection.width = false;
        items[0].protection.aspect = true;
        let mut input = resize_input(&items, Handle::Se, pointer, &[]);
        input.ruler = &lines;
        assert_eq!(snap_resize(None, input), SnapResult::default());
    }

    #[test]
    fn rotated_group_does_not_advertise_independent_axis_snaps() {
        let items = [
            base(0., 0., 10., 10.),
            rotated(base(20., 20., 10., 10.), 30.),
        ];
        let target = [bounds(33., 38., 50., 50.)];
        let input = resize_input(&items, Handle::Se, Point::new(30., 35.), &target);
        assert_eq!(snap_resize(None, input), SnapResult::default());
    }

    #[test]
    fn resize_of_a_quarter_turned_element_follows_the_handle() {
        // 100×50 转 90°：它的「右边」在屏幕上是底边，手柄在 (60,85)，拖动时上下走、横坐标不变。
        // 所以只吸 y 方向的线；x 方向的线再近也不吸
        let originals = [rotated(base(10.0, 10.0, 100.0, 50.0), 90.0)];
        let element = &originals[0];
        let handle_at = to_document(element, Point::new(100.0, 25.0));
        assert_close(handle_at.x, 60.0, "手柄横坐标");
        assert_close(handle_at.y, 85.0, "手柄纵坐标");
        let stationary = [
            // 上边在 101（y 方向的线）；另一条的竖直中线正好压在手柄的 x 上（不该被吸）
            bounds(0.0, 51.0, 50.0, 50.0),
            bounds(35.0, 200.0, 50.0, 50.0),
        ];
        // 已经往下拖了 10
        let pointer = Point::new(60.0, 95.0);
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::E, pointer, &stationary),
        );
        assert_close(result.delta.x, 0.0, "指针不横着走");
        assert_close(result.delta.y, 6.0, "指针往下走 6");
        assert_eq!(result.guides, [GuideLine::new(Axis::Y, 101.0)]);
        // 交给缩放后，手柄正好落在参考线上
        let resized = resize_element(element, Handle::E, pointer.add(result.delta), false);
        let landed = to_document(&resized, Point::new(resized.width, resized.height / 2.0));
        assert_close(landed.x, 60.0, "手柄横坐标不变");
        assert_close(landed.y, 101.0, "手柄落在参考线上");
    }

    #[test]
    fn resize_of_a_tilted_side_handle_lands_on_the_line() {
        // 转 30° 的 100×50：右边中点在 (98.30, 51.34)，手柄沿 (cos 30°, sin 30°) 斜着走。
        // 竖直中线在它右边 5：指针沿斜方向走过去，缩放出来的手柄正好落在这条线上
        let originals = [rotated(base(0.0, 0.0, 100.0, 50.0), 30.0)];
        let element = &originals[0];
        let handle_at = to_document(element, Point::new(100.0, 25.0));
        let line = handle_at.x + 5.0;
        let stationary = [Bounds::from_rect(line - 50.0, 200.0, 100.0, 10.0)];
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::E, handle_at, &stationary),
        );
        // 指针沿 30° 方向走：横向正好 5，纵向 5·tan30°
        assert_close(result.delta.x, 5.0, "指针横向走 5");
        assert_close(result.delta.y, 5.0 / 3f64.sqrt(), "指针纵向走 5·tan30°");
        // 参考线取的就是那条中线（外接框中心带一 ulp 的浮点误差，按容差比）
        assert_eq!(result.guides.len(), 1);
        assert_eq!(result.guides[0].axis, Axis::X);
        assert_close(result.guides[0].at, line, "参考线位置");
        let resized = resize_element(element, Handle::E, handle_at.add(result.delta), false);
        let landed = to_document(&resized, Point::new(resized.width, resized.height / 2.0));
        assert_close(landed.x, line, "手柄落在参考线上");
    }

    #[test]
    fn resize_of_a_selection_snaps_the_selection_box_edge() {
        // 选区包围盒 (0,0)-(30,30)：拖右下角，选区的右下角跟着指针走
        let items = [base(0.0, 0.0, 10.0, 10.0), base(20.0, 20.0, 10.0, 10.0)];
        // x 方向的线：0、16、32；y 方向的线：0、18.5、37
        let stationary = [bounds(0.0, 0.0, 32.0, 37.0)];
        let result = snap_resize(
            None,
            resize_input(&items, Handle::Se, Point::new(28.0, 35.0), &stationary),
        );
        assert_eq!(result.delta, Point::new(4.0, 2.0));
        assert_eq!(result.guides.len(), 2);
        let resized =
            resize_group(&items, Handle::Se, Point::new(32.0, 37.0), false).expect("选区");
        let selection = union_bounds(&resized).expect("包围盒");
        assert_close(selection.max_x, 32.0, "选区右边");
        assert_close(selection.max_y, 37.0, "选区下边");
    }

    #[test]
    fn resize_snaps_the_size_to_a_stationary_element() {
        // 静止元素 120×70 离得远，它自己的边 / 中线都够不着：能吸上的只有「尺寸线」
        let originals = [base(10.0, 10.0, 100.0, 50.0)];
        let stationary = [bounds(400.0, 300.0, 120.0, 70.0)];
        // 拖右边：固定边 x = 10，宽吸到 120 时右边在 130
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::E, Point::new(128.0, 20.0), &stationary),
        );
        assert_eq!(result.delta, Point::new(2.0, 0.0));
        assert_eq!(result.guides, vec![GuideLine::new(Axis::X, 130.0)]);
        // 拖左边：固定边是原来的右边 110，宽 120 时左边在 -10
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::W, Point::new(-13.0, 20.0), &stationary),
        );
        assert_eq!(result.delta, Point::new(3.0, 0.0));
        // 拖下边：高吸到 70
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::S, Point::new(60.0, 75.0), &stationary),
        );
        assert_eq!(result.delta, Point::new(0.0, 5.0));
        // 角手柄：宽高各自吸
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::Se, Point::new(128.0, 74.0), &stationary),
        );
        assert_eq!(result.delta, Point::new(2.0, 6.0));
        assert_eq!(result.guides.len(), 2);
        // 超出容差就不吸
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::E, Point::new(121.0, 20.0), &stationary),
        );
        assert_eq!(result, SnapResult::default());
    }

    #[test]
    fn resize_of_a_quarter_turned_element_snaps_its_own_width() {
        // 转了 90° 的元素：它的宽沿屏幕竖直方向量，尺寸线是横线，吸的仍是它自己的宽
        let mut turned = base(10.0, 10.0, 100.0, 50.0);
        turned.rotation = 90.0;
        let stationary = [bounds(400.0, 300.0, 120.0, 70.0)];
        let center = element_center(&turned);
        let anchor = rotate_point(Point::new(10.0, 35.0), center, 90.0);
        let along = rotate_vector(Point::new(1.0, 0.0), 90.0);
        assert_close(along.x, 0.0, "转 90° 后它的 x 轴是竖直的");
        let pointer = anchor.add(along.scale(117.0));
        let result = snap_resize(
            None,
            resize_input(&[turned], Handle::E, pointer, &stationary),
        );
        let snapped = pointer.add(result.delta);
        let local = rotate_point(snapped, anchor, -90.0).sub(anchor);
        assert_close(local.x, 120.0, "吸附后元素自己的宽");
        assert_close(local.y, 0.0, "边手柄只沿自己的方向走");
        assert_eq!(result.guides, vec![GuideLine::new(Axis::Y, snapped.y)]);
    }

    #[test]
    fn resize_of_a_tilted_element_gets_no_size_lines() {
        // 斜着的元素：尺寸线是斜的，画不出参考线，不参与尺寸吸附
        let mut tilted = base(10.0, 10.0, 100.0, 50.0);
        tilted.rotation = 30.0;
        let stationary = [bounds(400.0, 300.0, 120.0, 70.0)];
        let pointer = rotate_point(Point::new(128.0, 35.0), element_center(&tilted), 30.0);
        let result = snap_resize(
            None,
            resize_input(&[tilted], Handle::E, pointer, &stationary),
        );
        assert_eq!(result, SnapResult::default());
    }

    #[test]
    fn resize_of_a_selection_snaps_the_selection_box_size() {
        // 选区包围盒 (0,0)-(30,30)：拖右下角，缩出来的宽高吸到 120×70
        let items = [base(0.0, 0.0, 10.0, 10.0), base(20.0, 20.0, 10.0, 10.0)];
        let stationary = [bounds(400.0, 300.0, 120.0, 70.0)];
        let result = snap_resize(
            None,
            resize_input(&items, Handle::Se, Point::new(116.0, 66.0), &stationary),
        );
        assert_eq!(result.delta, Point::new(4.0, 4.0));
    }

    #[test]
    fn size_snaps_never_shrink_below_the_minimum() {
        // 静止元素只有 0.5 宽：吸上去会比最小尺寸还小，这一下不吸
        let originals = [base(10.0, 10.0, 100.0, 50.0)];
        let stationary = [bounds(400.0, 300.0, 0.5, 70.0)];
        let result = snap_resize(
            None,
            resize_input(&originals, Handle::E, Point::new(11.0, 20.0), &stationary),
        );
        assert_eq!(result, SnapResult::default());
    }

    #[test]
    fn angle_snap_projects_onto_the_diagonal_through_the_anchor() {
        let anchor = Point::new(100.0, 100.0);
        // 斜率 +1 的对角线：取正交投影
        let snap = snap_to_angles(
            Point::new(150.0, 145.0),
            (false, false),
            &[anchor],
            8.0,
            12.0,
        )
        .expect("在容差内");
        assert_eq!(snap.point, Point::new(147.5, 147.5));
        // 参考线：过吸附点、沿 (1,1)，两头各留 12
        let [from, to] = snap.guide.expect("参考线").slant.expect("斜线");
        assert_eq!(
            (from, to),
            (Point::new(135.5, 135.5), Point::new(159.5, 159.5))
        );
        // 斜率 -1
        let snap = snap_to_angles(
            Point::new(150.0, 60.0),
            (false, false),
            &[anchor],
            8.0,
            12.0,
        )
        .expect("在容差内");
        assert_eq!(snap.point, Point::new(145.0, 55.0));
        // 超出容差不吸
        assert_eq!(
            snap_to_angles(
                Point::new(150.0, 135.0),
                (false, false),
                &[anchor],
                8.0,
                12.0
            ),
            None
        );
    }

    #[test]
    fn angle_snap_keeps_a_coordinate_that_already_snapped() {
        let anchor = Point::new(100.0, 100.0);
        // x 已经吸到了别的点上：保留 x，把 y 挪到线上；y 吸过就反过来
        let snap = snap_to_angles(
            Point::new(150.0, 145.0),
            (true, false),
            &[anchor],
            8.0,
            12.0,
        )
        .expect("在容差内");
        assert_eq!(snap.point, Point::new(150.0, 150.0));
        let snap = snap_to_angles(
            Point::new(150.0, 145.0),
            (false, true),
            &[anchor],
            8.0,
            12.0,
        )
        .expect("在容差内");
        assert_eq!(snap.point, Point::new(145.0, 145.0));
        // 两维都吸过了：只有本来就在线上才算
        assert_eq!(
            snap_to_angles(Point::new(150.0, 145.0), (true, true), &[anchor], 8.0, 12.0),
            None
        );
        let snap = snap_to_angles(Point::new(150.0, 150.0), (true, true), &[anchor], 8.0, 12.0)
            .expect("本来就在线上");
        assert_eq!(snap.point, Point::new(150.0, 150.0));
    }

    #[test]
    fn angle_snap_takes_the_intersection_of_two_diagonals() {
        // 过 (0,0) 斜率 +1 与过 (200,0) 斜率 -1 交于 (100,100)
        let anchors = [Point::new(0.0, 0.0), Point::new(200.0, 0.0)];
        let snap = snap_to_angles(
            Point::new(104.0, 100.0),
            (false, false),
            &anchors,
            8.0,
            12.0,
        )
        .expect("两条线都够得着");
        assert_eq!(snap.point, Point::new(100.0, 100.0));
        // 平行的两条线只留近的那条：离 y = x 近，落在它上面
        let anchors = [Point::new(0.0, 0.0), Point::new(0.0, 20.0)];
        let snap = snap_to_angles(Point::new(50.0, 59.0), (false, false), &anchors, 8.0, 12.0)
            .expect("两条线都在容差内");
        assert_eq!(snap.point, Point::new(54.5, 54.5));
    }

    #[test]
    fn angle_snap_leaves_points_next_to_an_anchor_alone() {
        // 离锚点不到两倍容差：各个方向都在容差内，没有明确的目标
        assert_eq!(
            snap_to_angles(
                Point::new(108.0, 104.0),
                (false, false),
                &[Point::new(100.0, 100.0)],
                8.0,
                12.0
            ),
            None
        );
    }

    #[test]
    fn guide_lines_from_older_data_have_no_slant() {
        let guide: GuideLine = serde_json::from_str(r#"{"axis":"x","at":10.0}"#).expect("旧数据");
        assert_eq!((guide.slant, guide.span), (None, None));
        let guide: GuideLine =
            serde_json::from_str(r#"{"axis":"y","at":5.0,"span":[1.0,2.0]}"#).expect("旧数据");
        assert_eq!(guide.span, Some([1.0, 2.0]));
        // 没有斜线时不写这个键
        let json = serde_json::to_string(&GuideLine::new(Axis::X, 3.0)).expect("serialize");
        assert!(!json.contains("slant"), "{json}");
    }
}
