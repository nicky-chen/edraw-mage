//! 推挤移动：拖动选区时，被选区新外框压到的其他元素沿重叠较小的轴推开。
//!
//! 只算一次「当前这一帧」的推挤结果（相对各元素的原始位置）：锁定的、受位置保护的不推，
//! 隐藏的、折叠起来的组不推；推开的位移与移动一起落进同一个手势 diff（撤销一步复原）。

use std::collections::HashSet;

use super::geom::{self, Bounds, Point};
use super::groups;
use super::model::Page;
use super::protection::ProtectionAspect;
use super::render;

/// 被选区外框 `moving` 压到的元素与它们各自要挪的位移（按页面顺序）。
/// `moving_ids` 是选区里正在移动的元素 id，不参与推挤。
pub fn pushes(page: &Page, moving: Bounds, moving_ids: &HashSet<&str>) -> Vec<(String, Point)> {
    if moving.width() <= 0.0 || moving.height() <= 0.0 {
        return Vec::new();
    }
    let moving_center = moving.center();
    let mut out = Vec::new();
    for element in &page.elements {
        let base = element.base();
        if moving_ids.contains(base.id.as_str())
            || !groups::visible(page, element)
            || groups::collapsed_member(page, element)
            || super::layers::is_locked(page, element)
            // 连线不推（整条平移会拉歪曲线、挪走手工拐点）；组、表格、容器里的成员也不推（只推一个会把整体拆散）
            || matches!(element, super::model::Element::Connector(_))
            || base.group_id.is_some()
            || base.container_id.is_some()
        {
            continue;
        }
        let bounds = geom::element_bounds(&render::presented_base(page, element));
        let overlap_x = moving.min_x.max(bounds.min_x)..=moving.max_x.min(bounds.max_x);
        let overlap_y = moving.min_y.max(bounds.min_y)..=moving.max_y.min(bounds.max_y);
        let width = overlap_x.end() - overlap_x.start();
        let height = overlap_y.end() - overlap_y.start();
        if width <= 0.0 || height <= 0.0 {
            continue;
        }
        let (dx, dy) = if width <= height {
            if base.protects(ProtectionAspect::X) {
                (0.0, 0.0)
            } else if bounds.center().x < moving_center.x {
                (-width, 0.0)
            } else {
                (width, 0.0)
            }
        } else if base.protects(ProtectionAspect::Y) {
            (0.0, 0.0)
        } else if bounds.center().y < moving_center.y {
            (0.0, -height)
        } else {
            (0.0, height)
        };
        if dx != 0.0 || dy != 0.0 {
            out.push((base.id.clone(), Point::new(dx, dy)));
        }
    }
    out
}
