//! 选区几何：包围盒、缩放手柄与旋转手柄的位置。位置在 Rust 算好，前端只照着画；
//! 手柄的拾取由前端靠 DOM 节点识别，这里的 [`hit_handle`] 供命令层与测试使用。
//!
//! 手柄在屏幕上的大小恒定（不随缩放变），所以位置计算要把缩放换算进去。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{element_center, rotate_point, union_bounds, Bounds, Point};
use crate::engine::model::{CropRect, ElementBase};

/// 缩放手柄的屏幕边长（px）。
pub const HANDLE_SIZE: f64 = 8.0;
/// 旋转图标中心离上边中点的屏幕距离。
pub const ROTATE_HANDLE_GAP: f64 = 25.0;
/// 选区某条边短于「这么多倍手柄宽」时不显示该边的中点手柄，免得挤在一起。
const MIN_SIZE_FOR_SIDE_HANDLES: f64 = 3.0 * HANDLE_SIZE;

/// 选区上的手柄。`Rotate` 是旋转手柄，其余八个用于缩放。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "../../src/lib/types/bindings/Handle.ts")]
pub enum Handle {
    Nw,
    N,
    Ne,
    E,
    Se,
    S,
    Sw,
    W,
    Rotate,
}

impl Handle {
    /// 八个缩放手柄，从左上起顺时针排列。
    pub const RESIZE: [Self; 8] = [
        Self::Nw,
        Self::N,
        Self::Ne,
        Self::E,
        Self::Se,
        Self::S,
        Self::Sw,
        Self::W,
    ];

    /// 缩放时固定不动的对角手柄。
    pub fn opposite(self) -> Self {
        match self {
            Self::Nw => Self::Se,
            Self::N => Self::S,
            Self::Ne => Self::Sw,
            Self::E => Self::W,
            Self::Se => Self::Nw,
            Self::S => Self::N,
            Self::Sw => Self::Ne,
            Self::W => Self::E,
            Self::Rotate => Self::S,
        }
    }

    /// 是否边中点手柄（只沿一条轴缩放）。
    pub fn is_side(self) -> bool {
        matches!(self, Self::N | Self::E | Self::S | Self::W)
    }

    /// 手柄在选区矩形上的锚点（0..1 的比例坐标）。
    pub fn anchor(self) -> Point {
        match self {
            Self::Nw => Point::new(0.0, 0.0),
            Self::N => Point::new(0.5, 0.0),
            Self::Ne => Point::new(1.0, 0.0),
            Self::E => Point::new(1.0, 0.5),
            Self::Se => Point::new(1.0, 1.0),
            Self::S => Point::new(0.5, 1.0),
            Self::Sw => Point::new(0.0, 1.0),
            Self::W => Point::new(0.0, 0.5),
            Self::Rotate => Point::new(0.5, 0.0),
        }
    }

    /// 拖动手柄时选区沿 x / y 往哪边伸缩：-1 往左 / 上，+1 往右 / 下；`None` 表示该轴不变。
    /// 旋转手柄两轴都不变（它不缩放）。
    pub fn drag_direction(self) -> (Option<f64>, Option<f64>) {
        if self == Self::Rotate {
            return (None, None);
        }
        let axis = |v: f64| if v == 0.5 { None } else { Some(v * 2.0 - 1.0) };
        let anchor = self.anchor();
        (axis(anchor.x), axis(anchor.y))
    }
}

/// 某个手柄的中心（文档坐标）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/HandlePos.ts")]
pub struct HandlePos {
    pub handle: Handle,
    pub x: f64,
    pub y: f64,
}

/// 选区几何：前端照着画虚线框与手柄，命令层用它做拾取与缩放。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SelectionGeometry.ts"
)]
pub struct SelectionGeometry {
    /// 轴对齐包围盒（文档坐标）。
    pub bounds: Bounds,
    /// 选区矩形四角（文档坐标）：[左上, 右上, 右下, 左下]。单元素时随元素旋转，多元素时不旋转。
    pub corners: [Point; 4],
    /// 选区矩形的角度（度）：单元素 = 元素角度，多元素 = 0。
    pub rotation: f64,
    /// 选区矩形中心（旋转中心）。
    pub center: Point,
    /// 缩放手柄中心（文档坐标）；小选区会省略边中点手柄。
    pub handles: Vec<HandlePos>,
    /// 旋转手柄中心（文档坐标）。
    pub rotate_handle: Point,
}

impl SelectionGeometry {
    /// 缩放手柄对应的选区矩形上的点（文档坐标，随选区旋转）：角手柄是角，边手柄是边中点。
    /// 即使从手柄边缘抓起，缩放也保留指针与中心的偏移。
    pub fn anchor_of(&self, handle: Handle) -> Point {
        let anchor = handle.anchor();
        // 选区矩形是平行四边形：点 = 左上 + ax·(右上 − 左上) + ay·(左下 − 左上)
        let [top_left, top_right, _, bottom_left] = self.corners;
        top_left
            .add(top_right.sub(top_left).scale(anchor.x))
            .add(bottom_left.sub(top_left).scale(anchor.y))
    }
}

/// 未旋转的矩形（文档坐标）。
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// 计算选区几何。`zoom` 是视口缩放：手柄间距按屏幕像素保持恒定，非法值（≤ 0）按 1 处理。
/// 空选区返回 `None`。
pub fn selection_geometry(bases: &[ElementBase], zoom: f64) -> Option<SelectionGeometry> {
    let (rect, rotation, center) = match bases {
        [] => return None,
        [only] => (
            Rect {
                x: only.x,
                y: only.y,
                width: only.width,
                height: only.height,
            },
            only.rotation,
            element_center(only),
        ),
        _ => {
            let bounds = union_bounds(bases)?;
            (
                Rect {
                    x: bounds.min_x,
                    y: bounds.min_y,
                    width: bounds.width(),
                    height: bounds.height(),
                },
                0.0,
                bounds.center(),
            )
        }
    };
    let zoom = if zoom > 0.0 { zoom } else { 1.0 };

    let corners = Bounds::from_rect(rect.x, rect.y, rect.width, rect.height)
        .corners()
        .map(|corner| rotate_point(corner, center, rotation));
    let bounds = Bounds::from_points(corners).expect("四个角总能构成包围盒");

    let min_side = MIN_SIZE_FOR_SIDE_HANDLES / zoom;
    let mut handles = Vec::with_capacity(Handle::RESIZE.len());
    for handle in Handle::RESIZE {
        let too_small = match handle {
            Handle::N | Handle::S => rect.width < min_side,
            Handle::E | Handle::W => rect.height < min_side,
            _ => false,
        };
        if too_small {
            continue;
        }
        let anchor = handle.anchor();
        let position = rotate_point(
            Point::new(
                rect.x + anchor.x * rect.width,
                rect.y + anchor.y * rect.height,
            ),
            center,
            rotation,
        );
        handles.push(HandlePos {
            handle,
            x: position.x,
            y: position.y,
        });
    }

    // 旋转手柄：上边缘中点再往外一个间距（沿选区自身的「上」方向，随选区旋转）
    let rotate_handle = rotate_point(
        Point::new(rect.x + rect.width / 2.0, rect.y - ROTATE_HANDLE_GAP / zoom),
        center,
        rotation,
    );

    Some(SelectionGeometry {
        bounds,
        corners,
        rotation,
        center,
        handles,
        rotate_handle,
    })
}

/// 手柄拾取：点落在哪个手柄的方块里（手柄屏幕边长恒定）；都不在返回 `None`。
pub fn hit_handle(geometry: &SelectionGeometry, point: Point, zoom: f64) -> Option<Handle> {
    let zoom = if zoom > 0.0 { zoom } else { 1.0 };
    let half = HANDLE_SIZE / 2.0 / zoom;
    let inside =
        |center: Point| (point.x - center.x).abs() <= half && (point.y - center.y).abs() <= half;
    if inside(geometry.rotate_handle) {
        return Some(Handle::Rotate);
    }
    geometry
        .handles
        .iter()
        .filter(|h| inside(Point::new(h.x, h.y)))
        // 小选区上手柄可能重叠：取离点最近的
        .min_by(|a, b| {
            point
                .dist(Point::new(a.x, a.y))
                .partial_cmp(&point.dist(Point::new(b.x, b.y)))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|h| h.handle)
}

/// 裁剪区某个轴上的锚：拖着一条边时对边是锚，按住 Alt 时中心是锚；没拖到这个轴就不动。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CropAnchor {
    Fixed,
    Low,
    High,
    Center,
}

/// 拖图片的裁剪手柄之后的裁剪区：`from` 是起拖时的裁剪区，`handle` 是拖的手柄，`delta` 是指针
/// 在图片里的位移（比例坐标：横向 1 是整张图的宽、纵向 1 是整张图的高）。`keep_aspect`（Shift）
/// 让整块裁剪区按同一个比例缩放、长宽比保持起拖时的样子——比例取主轴的相对变化（角手柄是位移
/// 大的那个轴、边手柄是被拖的轴），再按两根轴的锚各自能容纳的最大边长夹住；边手柄的另一轴
/// 围绕中线伸缩。`from_center`（Alt）以裁剪区中心为锚、对边一起动。结果夹回 0–1、边长不小于
/// `CropRect::MIN`。
pub fn drag_crop(
    from: CropRect,
    handle: Handle,
    delta: Point,
    keep_aspect: bool,
    from_center: bool,
) -> CropRect {
    use CropAnchor::*;
    let (left, top, right, bottom) = match handle {
        Handle::Nw => (true, true, false, false),
        Handle::N => (false, true, false, false),
        Handle::Ne => (false, true, true, false),
        Handle::E => (false, false, true, false),
        Handle::Se => (false, false, true, true),
        Handle::S => (false, false, false, true),
        Handle::Sw => (true, false, false, true),
        Handle::W => (true, false, false, false),
        Handle::Rotate => return from,
    };
    let min = CropRect::MIN;
    let cx = from.x + from.width / 2.0;
    let cy = from.y + from.height / 2.0;
    let (mut l, mut t, mut r, mut b) = (from.x, from.y, from.x + from.width, from.y + from.height);
    // 锚：拖一边时对边是锚；按住 Alt（或两根边都动）时中心是锚；没拖的轴先不动
    let mut anchor_x = match (left, right, from_center) {
        (false, false, _) => Fixed,
        (true, _, true) | (_, true, true) => Center,
        (true, false, false) => High,
        _ => Low,
    };
    let mut anchor_y = match (top, bottom, from_center) {
        (false, false, _) => Fixed,
        (true, _, true) | (_, true, true) => Center,
        (true, false, false) => High,
        _ => Low,
    };
    // 先按位移推边
    if from_center {
        if left {
            l = from.x + delta.x;
            r = 2.0 * cx - l;
        } else if right {
            r = from.x + from.width + delta.x;
            l = 2.0 * cx - r;
        }
        if top {
            t = from.y + delta.y;
            b = 2.0 * cy - t;
        } else if bottom {
            b = from.y + from.height + delta.y;
            t = 2.0 * cy - b;
        }
    } else {
        if left {
            l += delta.x;
        }
        if right {
            r += delta.x;
        }
        if top {
            t += delta.y;
        }
        if bottom {
            b += delta.y;
        }
    }
    // Shift：整块裁剪区按同一个比例缩放。比例取主轴的相对变化（角手柄是位移大的那个轴、边手柄是被拖
    // 的轴），再按两根轴的锚各自能容纳的最大边长夹住——两轴用同一个比例，贴边时被夹回来的那一轴
    // 会带着另一轴一起回缩，长宽比不会走样
    if keep_aspect {
        let (drag_x, drag_y) = (left || right, top || bottom);
        // 边手柄：另一轴围绕中线伸缩
        if drag_x && !drag_y {
            anchor_y = Center;
        } else if drag_y && !drag_x {
            anchor_x = Center;
        }
        let from_w = from.width.max(min);
        let from_h = from.height.max(min);
        let scale_x = (r - l).max(0.0) / from_w;
        let scale_y = (b - t).max(0.0) / from_h;
        let scale = match (drag_x, drag_y) {
            // 角手柄：位移（相对起拖尺寸）大的那个轴说了算，一样大取横向
            (true, true) => {
                let change_x = (r - l - from.width).abs() / from_w;
                let change_y = (b - t - from.height).abs() / from_h;
                if change_x >= change_y {
                    scale_x
                } else {
                    scale_y
                }
            }
            (true, false) => scale_x,
            (false, true) => scale_y,
            _ => 1.0,
        };
        // 这根轴按锚能容纳的最大边长：低边不动是 1 − 低边，高边不动是高边，居中是两侧取短再翻倍
        let room = |anchor: CropAnchor, low: f64, high: f64, center: f64, span: f64| match anchor {
            Low => 1.0 - low,
            High => high,
            Center => 2.0 * center.min(1.0 - center),
            Fixed => span,
        };
        let max_w = room(anchor_x, l, r, cx, from_w);
        let max_h = room(anchor_y, t, b, cy, from_h);
        let scale = scale.clamp(
            (min / from_w).max(min / from_h),
            (max_w / from_w).min(max_h / from_h),
        );
        let (w, h) = (from_w * scale, from_h * scale);
        // 边按锚摆放：锚着的那条边不动，居中的两边一起动
        (l, r) = match anchor_x {
            Low => (l, l + w),
            High => (r - w, r),
            Center => (cx - w / 2.0, cx + w / 2.0),
            Fixed => (l, r),
        };
        (t, b) = match anchor_y {
            Low => (t, t + h),
            High => (b - h, b),
            Center => (cy - h / 2.0, cy + h / 2.0),
            Fixed => (t, b),
        };
    }
    let (l, r) = settle_crop_axis(l, r, anchor_x, cx);
    let (t, b) = settle_crop_axis(t, b, anchor_y, cy);
    CropRect {
        x: l,
        y: t,
        width: r - l,
        height: b - t,
    }
}

/// 把裁剪区一条轴上的两条边收进 0–1 并保住最小边长（锚在哪里，哪里就不动）。
fn settle_crop_axis(lo: f64, hi: f64, anchor: CropAnchor, center: f64) -> (f64, f64) {
    let min = CropRect::MIN;
    match anchor {
        CropAnchor::Fixed => (lo, hi),
        CropAnchor::Low => {
            let a = lo.clamp(0.0, 1.0 - min);
            (a, hi.clamp(a + min, 1.0))
        }
        CropAnchor::High => {
            let b = hi.clamp(min, 1.0);
            (lo.clamp(0.0, b - min), b)
        }
        CropAnchor::Center => {
            let half = (0.5 * (hi - lo)).clamp(0.5 * min, center.min(1.0 - center).max(0.5 * min));
            (center - half, center + half)
        }
    }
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

    fn position(geometry: &SelectionGeometry, handle: Handle) -> Point {
        let h = geometry
            .handles
            .iter()
            .find(|h| h.handle == handle)
            .unwrap_or_else(|| panic!("应有 {handle:?} 手柄"));
        Point::new(h.x, h.y)
    }

    fn assert_point(actual: Point, x: f64, y: f64) {
        assert!(
            (actual.x - x).abs() < 1e-9 && (actual.y - y).abs() < 1e-9,
            "{actual:?}"
        );
    }

    #[test]
    fn handle_helpers() {
        assert_eq!(Handle::Nw.opposite(), Handle::Se);
        assert_eq!(Handle::E.opposite(), Handle::W);
        assert_eq!(Handle::N.anchor(), Point::new(0.5, 0.0));
        assert!(Handle::N.is_side());
        assert!(!Handle::Se.is_side());
        assert_eq!(Handle::Se.drag_direction(), (Some(1.0), Some(1.0)));
        assert_eq!(Handle::Nw.drag_direction(), (Some(-1.0), Some(-1.0)));
        assert_eq!(Handle::N.drag_direction(), (None, Some(-1.0)));
        assert_eq!(Handle::W.drag_direction(), (Some(-1.0), None));
        assert_eq!(Handle::Rotate.drag_direction(), (None, None));
    }

    #[test]
    fn single_element_has_eight_handles_when_large_enough() {
        let g = selection_geometry(&[base(10.0, 10.0, 100.0, 50.0, 0.0)], 1.0).expect("geometry");
        assert_eq!(g.bounds, Bounds::from_rect(10.0, 10.0, 100.0, 50.0));
        assert_eq!(g.rotation, 0.0);
        assert_point(g.corners[2], 110.0, 60.0);
        assert_eq!(g.handles.len(), 8);
        // 方块骑在虚线上，边中点手柄与连接控件分开。
        assert_point(position(&g, Handle::Nw), 10.0, 10.0);
        assert_point(position(&g, Handle::N), 60.0, 10.0);
        assert_point(position(&g, Handle::E), 110.0, 35.0);
        assert_point(position(&g, Handle::Se), 110.0, 60.0);
        assert_point(position(&g, Handle::Sw), 10.0, 60.0);
        assert_point(g.rotate_handle, 60.0, -15.0);
        let compact = selection_geometry(&[base(0.0, 0.0, 68.0, 38.0, 0.0)], 1.0).unwrap();
        assert_eq!(compact.handles.len(), 8);
    }

    #[test]
    fn small_selection_hides_side_handles() {
        let tall = selection_geometry(&[base(0.0, 0.0, 10.0, 100.0, 0.0)], 1.0).expect("geometry");
        // 宽不足：上下中点手柄消失，左右中点保留
        assert_eq!(tall.handles.len(), 6);
        assert!(tall.handles.iter().all(|h| h.handle != Handle::N));
        assert!(tall.handles.iter().any(|h| h.handle == Handle::E));

        let tiny = selection_geometry(&[base(0.0, 0.0, 10.0, 10.0, 0.0)], 1.0).expect("geometry");
        assert_eq!(tiny.handles.len(), 4);
        assert!(tiny.handles.iter().all(|h| !h.handle.is_side()));
    }

    #[test]
    fn zoom_keeps_handle_spacing_constant_on_screen() {
        let items = [base(10.0, 10.0, 100.0, 50.0, 0.0)];
        let g = selection_geometry(&items, 2.0).expect("geometry");
        // 放大两倍：缩放手柄仍贴边，旋转间距折半
        assert_point(position(&g, Handle::Nw), 10.0, 10.0);
        assert_point(g.rotate_handle, 60.0, -2.5);
        // 放大后 10pt 宽的元素在屏幕上够宽，边中点手柄出现
        let small =
            selection_geometry(&[base(0.0, 0.0, 10.0, 10.0, 0.0)], 100.0).expect("geometry");
        assert_eq!(small.handles.len(), 8);
        // 非法缩放按 1 处理
        let fallback = selection_geometry(&items, 0.0).expect("geometry");
        assert_point(position(&fallback, Handle::Nw), 10.0, 10.0);
    }

    #[test]
    fn rotated_single_element_rotates_its_handles() {
        // 100×50 绕中心 (60,35) 顺时针转 90°：变成 x∈[35,85]、y∈[-15,85] 的竖条
        let g = selection_geometry(&[base(10.0, 10.0, 100.0, 50.0, 90.0)], 1.0).expect("geometry");
        assert_eq!(g.rotation, 90.0);
        assert_point(g.center, 60.0, 35.0);
        // 原「右上角」(110,10) 顺时针转 90° 后落到右下角 (85,85)
        assert_point(g.corners[1], 85.0, 85.0);
        // 包围盒是竖条的（旋转带浮点误差，按容差比较）
        assert_point(g.bounds.corners()[0], 35.0, -15.0);
        assert_point(g.bounds.corners()[2], 85.0, 85.0);
        // E 手柄（未旋转时在右边中点：(110,35)）绕中心转 90° 后到了下边中点
        assert_point(position(&g, Handle::E), 60.0, 85.0);
        // 旋转手柄（未旋转时在上边中点上方 25：(60,-15)）跟着转到右边
        assert_point(g.rotate_handle, 110.0, 35.0);
    }

    #[test]
    fn multi_selection_is_an_unrotated_bounding_box() {
        // 竖条的包围盒 x∈[40,60]、y∈[-40,60]，与右下角的小方块取并集
        let items = [
            base(0.0, 0.0, 100.0, 20.0, 90.0),
            base(200.0, 200.0, 10.0, 10.0, 0.0),
        ];
        let g = selection_geometry(&items, 1.0).expect("geometry");
        assert_eq!(g.rotation, 0.0);
        assert_eq!(g.bounds, Bounds::from_rect(40.0, -40.0, 170.0, 250.0));
        assert_eq!(g.handles.len(), 8);
        assert_point(g.corners[0], 40.0, -40.0);
        assert_point(g.corners[2], 210.0, 210.0);
    }

    #[test]
    fn anchor_of_is_the_point_on_the_selection_rect() {
        let g = selection_geometry(&[base(10.0, 10.0, 100.0, 50.0, 0.0)], 1.0).expect("geometry");
        // 角手柄的锚点就是选区的角，边手柄是边中点
        assert_point(g.anchor_of(Handle::Se), 110.0, 60.0);
        assert_point(g.anchor_of(Handle::Nw), 10.0, 10.0);
        assert_point(g.anchor_of(Handle::N), 60.0, 10.0);
        assert_point(g.anchor_of(Handle::W), 10.0, 35.0);
        // 旋转 90° 的元素：锚点跟着转——原右下角 (110,60) 绕中心 (60,35) 落到左下角 (35,85)
        let rotated =
            selection_geometry(&[base(10.0, 10.0, 100.0, 50.0, 90.0)], 1.0).expect("geometry");
        assert_point(rotated.anchor_of(Handle::Se), 35.0, 85.0);
        assert_point(rotated.anchor_of(Handle::E), 60.0, 85.0);
    }

    #[test]
    fn empty_selection_has_no_geometry() {
        assert_eq!(selection_geometry(&[], 1.0), None);
    }

    #[test]
    fn hit_handle_picks_the_box_under_the_point() {
        let items = [base(10.0, 10.0, 100.0, 50.0, 0.0)];
        let g = selection_geometry(&items, 1.0).expect("geometry");
        assert_eq!(
            hit_handle(&g, position(&g, Handle::Se), 1.0),
            Some(Handle::Se)
        );
        // 手柄方块（8px）边缘以内都算
        assert_eq!(
            hit_handle(&g, Point::new(113.5, 63.5), 1.0),
            Some(Handle::Se)
        );
        assert_eq!(hit_handle(&g, g.rotate_handle, 1.0), Some(Handle::Rotate));
        assert_eq!(hit_handle(&g, Point::new(60.0, 35.0), 1.0), None);
        // 缩放 4 倍时手柄在文档坐标里只有 2 个单位宽
        assert_eq!(hit_handle(&g, Point::new(113.5, 63.5), 4.0), None);
        assert_eq!(
            hit_handle(&g, Point::new(110.5, 60.5), 4.0),
            Some(Handle::Se)
        );
    }

    fn crop(x: f64, y: f64, width: f64, height: f64) -> CropRect {
        CropRect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn dragging_a_crop_handle_moves_its_edges_and_keeps_the_opposite_ones() {
        let full = CropRect::FULL;
        // 往内拖四条边：只动拖的那条，对边与别的轴都不动
        assert_eq!(
            drag_crop(full, Handle::E, Point::new(-0.25, 0.4), false, false),
            crop(0.0, 0.0, 0.75, 1.0)
        );
        assert_eq!(
            drag_crop(full, Handle::W, Point::new(0.2, 0.0), false, false),
            crop(0.2, 0.0, 0.8, 1.0)
        );
        assert_eq!(
            drag_crop(full, Handle::N, Point::new(0.0, 0.3), false, false),
            crop(0.0, 0.3, 1.0, 0.7)
        );
        assert_eq!(
            drag_crop(full, Handle::S, Point::new(0.0, -0.4), false, false),
            crop(0.0, 0.0, 1.0, 0.6)
        );
        assert_eq!(
            drag_crop(full, Handle::Se, Point::new(-0.3, -0.5), false, false),
            crop(0.0, 0.0, 0.7, 0.5)
        );
        assert_eq!(
            drag_crop(full, Handle::Nw, Point::new(0.1, 0.2), false, false),
            crop(0.1, 0.2, 0.9, 0.8)
        );
        // 往外拖：夹回 0–1
        assert_eq!(
            drag_crop(
                crop(0.2, 0.2, 0.5, 0.5),
                Handle::Nw,
                Point::new(-0.9, -0.9),
                false,
                false
            ),
            crop(0.0, 0.0, 0.7, 0.7)
        );
        // 往里拖过头：留最小边长，对边不动（浮点比较给一点余量）
        let close = |a: CropRect, b: CropRect| {
            (a.x - b.x).abs() < 1e-9
                && (a.y - b.y).abs() < 1e-9
                && (a.width - b.width).abs() < 1e-9
                && (a.height - b.height).abs() < 1e-9
        };
        assert!(close(
            drag_crop(full, Handle::E, Point::new(-2.0, 0.0), false, false),
            crop(0.0, 0.0, CropRect::MIN, 1.0)
        ));
        assert!(close(
            drag_crop(full, Handle::W, Point::new(2.0, 0.0), false, false),
            crop(1.0 - CropRect::MIN, 0.0, CropRect::MIN, 1.0)
        ));
        // 旋转手柄不拖裁剪
        assert_eq!(
            drag_crop(
                crop(0.1, 0.1, 0.5, 0.5),
                Handle::Rotate,
                Point::new(0.3, 0.3),
                false,
                false
            ),
            crop(0.1, 0.1, 0.5, 0.5)
        );
    }

    #[test]
    fn shift_keeps_the_aspect_and_alt_drags_from_the_centre() {
        let full = CropRect::FULL;
        // 角手柄 Shift：按位移大的轴定，另一边按比例推（整张图长宽比 1：1）
        assert_eq!(
            drag_crop(full, Handle::Se, Point::new(-0.4, -0.1), true, false),
            crop(0.0, 0.0, 0.6, 0.6)
        );
        assert_eq!(
            drag_crop(full, Handle::Se, Point::new(-0.1, -0.3), true, false),
            crop(0.0, 0.0, 0.7, 0.7)
        );
        // 起点不是整张图：保持起拖时的长宽比（宽 0.6 高 0.3 → 2:1）
        let wide = crop(0.2, 0.2, 0.6, 0.3);
        let out = drag_crop(wide, Handle::Nw, Point::new(0.1, 0.0), true, false);
        assert!(
            (out.width - 0.5).abs() < 1e-9 && (out.height - 0.25).abs() < 1e-9,
            "{out:?}"
        );
        assert!(
            (out.x - 0.3).abs() < 1e-9 && (out.y - 0.25).abs() < 1e-9,
            "{out:?}"
        );
        // 边手柄 Shift：另一轴围绕中线伸缩
        let out = drag_crop(full, Handle::E, Point::new(-0.4, 0.0), true, false);
        assert!(
            (out.x - 0.0).abs() < 1e-9 && (out.width - 0.6).abs() < 1e-9,
            "{out:?}"
        );
        assert!(
            (out.y - 0.2).abs() < 1e-9 && (out.height - 0.6).abs() < 1e-9,
            "{out:?}"
        );
        // Alt：对边一起动，中心不动
        let out = drag_crop(full, Handle::E, Point::new(-0.2, 0.0), false, true);
        assert!(
            (out.x - 0.2).abs() < 1e-9 && (out.width - 0.6).abs() < 1e-9,
            "{out:?}"
        );
        assert_eq!(out.y, 0.0);
        assert_eq!(out.height, 1.0);
        let out = drag_crop(full, Handle::Nw, Point::new(0.1, 0.2), false, true);
        assert!(
            (out.x - 0.1).abs() < 1e-9 && (out.width - 0.8).abs() < 1e-9,
            "{out:?}"
        );
        assert!(
            (out.y - 0.2).abs() < 1e-9 && (out.height - 0.6).abs() < 1e-9,
            "{out:?}"
        );
        // Alt 拖过头夹回 0–1：中心不动、宽度对半分
        let out = drag_crop(
            crop(0.2, 0.2, 0.6, 0.6),
            Handle::E,
            Point::new(2.0, 0.0),
            false,
            true,
        );
        assert!(
            (out.x - 0.0).abs() < 1e-9 && (out.width - 1.0).abs() < 1e-9,
            "{out:?}"
        );
        assert!((out.y - 0.2).abs() < 1e-9, "没拖的轴不动：{out:?}");
        // 还没拖过（整张图）的 Alt 角手柄往里收
        let out = drag_crop(full, Handle::Se, Point::new(-0.1, -0.2), false, true);
        assert!(
            (out.width - 0.8).abs() < 1e-9 && (out.x - 0.1).abs() < 1e-9,
            "{out:?}"
        );
        assert!(
            (out.height - 0.6).abs() < 1e-9 && (out.y - 0.2).abs() < 1e-9,
            "{out:?}"
        );
    }

    /// 断言裁剪区的四个数各自对上（浮点允许 1e-9 的误差）。
    fn assert_crop(out: CropRect, x: f64, y: f64, width: f64, height: f64) {
        assert!(
            (out.x - x).abs() < 1e-9
                && (out.y - y).abs() < 1e-9
                && (out.width - width).abs() < 1e-9
                && (out.height - height).abs() < 1e-9,
            "{out:?} ≠ ({x}, {y}, {width}, {height})"
        );
    }

    #[test]
    fn shift_keeps_one_scale_for_both_axes_when_an_edge_hits_the_border() {
        // 以前两根轴各自收口：被拖的轴贴边夹回来之后，推出来的那一轴不跟着回缩，比例就走样了
        let full = CropRect::FULL;
        // 东边手柄往右拖出图：宽度被 1 − 0.2 夹到 0.8，高度也按同一个比例（1 : 1）是 0.8
        let out = drag_crop(
            crop(0.2, 0.2, 0.6, 0.6),
            Handle::E,
            Point::new(0.5, 0.0),
            true,
            false,
        );
        assert_crop(out, 0.2, 0.1, 0.8, 0.8);
        // 南边手柄往下拖：高度方向还有余地，但宽度（2 : 1）已经占满整张图、又是居中的——整块不动
        let out = drag_crop(
            crop(0.0, 0.0, 1.0, 0.5),
            Handle::S,
            Point::new(0.0, 0.3),
            true,
            false,
        );
        assert_crop(out, 0.0, 0.0, 1.0, 0.5);
        // 整张图拖角：纵向的位移更大、按它算出 1.5 倍，但两轴都只能到 1——夹回原样，不是 0.6 × 1
        let out = drag_crop(full, Handle::Se, Point::new(-0.4, 0.5), true, false);
        assert_crop(out, 0.0, 0.0, 1.0, 1.0);
        // 角手柄拖到头：从 (0.4, 0, 0.2, 0.5) 算是横向 3.5 倍、纵向 2.2 倍，宽最多到 3 倍、高最多到 2 倍，
        // 取小的——两轴都是 2 倍
        let out = drag_crop(
            crop(0.4, 0.0, 0.2, 0.5),
            Handle::Se,
            Point::new(0.5, 0.6),
            true,
            false,
        );
        assert_crop(out, 0.4, 0.0, 0.4, 1.0);
        // Alt + Shift 拖边手柄：对边一起动、中心不动，比例照旧保持
        let out = drag_crop(full, Handle::E, Point::new(-0.2, 0.0), true, true);
        assert_crop(out, 0.2, 0.2, 0.6, 0.6);
        // 缩到比最小边长还小：两轴一起停在最小边长（锚着的低边不动），不会一轴是 MIN、另一轴被推成别的
        let out = drag_crop(
            crop(0.2, 0.2, 0.6, 0.6),
            Handle::Se,
            Point::new(-0.6, -0.6),
            true,
            false,
        );
        assert_crop(out, 0.2, 0.2, CropRect::MIN, CropRect::MIN);
    }
}
