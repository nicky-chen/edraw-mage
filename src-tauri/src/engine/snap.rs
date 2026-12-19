//! 吸附：拖动 / 新建元素时的对齐与等距。语义取 excalidraw PointSnap / GapSnap 的子集，
//! 只吸附包围盒锚点（min / center / max），不做轮廓吸附。
//!
//! - 点吸附：移动中的包围盒锚点靠近静止元素锚点（容差内）时对齐，画一条参考线；
//! - 间距吸附：一对静止元素在另一轴上有重叠时，它们之间的空隙给出三类候选——
//!   空隙中置（空隙装得下移动元素时让它居中）、贴右、贴左（保持同样的间距）。
//!
//! 每根轴独立取「修正量最小」的候选；两轴修正量都为 0 时不产生参考线。
//! 静止元素集合由调用方给（不含正在移动的元素自己）。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::engine::geom::{Bounds, Point};

/// 吸附参考线：画在画布上帮用户确认对齐位置。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/GuideLine.ts")]
pub struct GuideLine {
    /// 轴：`X` 表示竖线（x = at），`Y` 表示横线（y = at）。
    pub axis: Axis,
    pub at: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "../../src/lib/types/bindings/SnapAxis.ts")]
pub enum Axis {
    X,
    Y,
}

/// 吸附结果：建议加到当前位置上的修正量，以及给前端画的参考线。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SnapResult {
    pub delta: Point,
    pub guides: Vec<GuideLine>,
}

/// 对「移动中的包围盒」做吸附。`threshold` 是文档单位的容差。
pub fn snap_move(moving: Bounds, stationary: &[Bounds], threshold: f64) -> SnapResult {
    let (dx, guide_x) = snap_axis(Axis::X, moving, stationary, threshold);
    let (dy, guide_y) = snap_axis(Axis::Y, moving, stationary, threshold);
    let mut guides = Vec::new();
    if let Some(at) = guide_x {
        guides.push(GuideLine { axis: Axis::X, at });
    }
    if let Some(at) = guide_y {
        guides.push(GuideLine { axis: Axis::Y, at });
    }
    SnapResult {
        delta: Point::new(dx, dy),
        guides,
    }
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

    // 点吸附：锚点对锚点
    for stationary_bounds in stationary {
        for moving_anchor in anchors(moving) {
            for stationary_anchor in anchors(*stationary_bounds) {
                consider(
                    &mut best,
                    stationary_anchor - moving_anchor,
                    stationary_anchor,
                    threshold,
                );
            }
        }
    }

    // 间距吸附：一对静止元素之间的空隙（另一轴区间要有重叠，空隙才看得见）
    for (i, first) in stationary.iter().enumerate() {
        for second in stationary.iter().skip(i + 1) {
            let (left, right) = if min_of(*first) <= min_of(*second) {
                (first, second)
            } else {
                (second, first)
            };
            let (left_max, right_min) = (max_of(*left), min_of(*right));
            let gap = right_min - left_max;
            // 该对自身要有看得见的空隙，移动框也要与它们在另一轴上同处一段（跟 excalidraw 一致）
            if gap <= 0.0 || !overlaps_other(*left, *right) || !overlaps_other(moving, *left) {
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
        assert_eq!(
            result.guides,
            [GuideLine {
                axis: Axis::X,
                at: 156.0
            }]
        );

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
        assert_eq!(
            result.guides,
            [GuideLine {
                axis: Axis::X,
                at: 127.0
            }]
        );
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
        assert_eq!(
            result.guides,
            [GuideLine {
                axis: Axis::X,
                at: 125.0
            }]
        );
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
        assert!(result.guides.contains(&GuideLine {
            axis: Axis::X,
            at: 120.0
        }));
        // y：移动框中心 0 与静止框上边 0 对齐（点吸附）
        assert!(result.guides.contains(&GuideLine {
            axis: Axis::Y,
            at: 0.0
        }));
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
        assert_eq!(
            result.guides,
            [GuideLine {
                axis: Axis::Y,
                at: 156.0
            }]
        );
    }
}
