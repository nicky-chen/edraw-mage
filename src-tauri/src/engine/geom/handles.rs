//! 选区几何：包围盒、缩放手柄与旋转手柄的位置。位置在 Rust 算好，前端只照着画；
//! 手柄的拾取由前端靠 DOM 节点识别，这里的 [`hit_handle`] 供命令层与测试使用。
//!
//! 手柄在屏幕上的大小恒定（不随缩放变），所以位置计算要把缩放换算进去。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{element_center, rotate_point, union_bounds, Bounds, Point};
use crate::engine::model::ElementBase;

/// 缩放手柄的屏幕边长（px）。
pub const HANDLE_SIZE: f64 = 8.0;
/// 旋转手柄与选区上边缘的间距（屏幕 px，不含手柄自身）。
pub const ROTATE_HANDLE_GAP: f64 = 16.0;
/// 选区虚线框与元素边界之间的间距（屏幕 px）。
pub const SELECTION_MARGIN: f64 = 4.0;
/// 选区某条边短于「这么多倍手柄宽」时不显示该边的中点手柄，免得挤在一起。
const MIN_SIZE_FOR_SIDE_HANDLES: f64 = 5.0 * HANDLE_SIZE;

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
    /// 手柄画在它的外侧，所以缩放要按「指针 − 抓取偏移」贴回这个点，而不是贴到指针本身。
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

    // 手柄中心落在「选区四边外扩（虚线框间距 + 半个手柄）」的矩形上
    let outset = (SELECTION_MARGIN + HANDLE_SIZE / 2.0) / zoom;
    let outline = Rect {
        x: rect.x - outset,
        y: rect.y - outset,
        width: rect.width + 2.0 * outset,
        height: rect.height + 2.0 * outset,
    };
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
                outline.x + anchor.x * outline.width,
                outline.y + anchor.y * outline.height,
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
        Point::new(
            outline.x + outline.width / 2.0,
            outline.y - ROTATE_HANDLE_GAP / zoom,
        ),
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
        // 手柄中心 = 选区外扩 4（虚线框间距）+ 4（半个手柄）
        assert_point(position(&g, Handle::Nw), 2.0, 2.0);
        assert_point(position(&g, Handle::N), 60.0, 2.0);
        assert_point(position(&g, Handle::E), 118.0, 35.0);
        assert_point(position(&g, Handle::Se), 118.0, 68.0);
        assert_point(position(&g, Handle::Sw), 2.0, 68.0);
        // 旋转手柄在上边中点再往上 16
        assert_point(g.rotate_handle, 60.0, -14.0);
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
        // 放大两倍：屏幕上同样的 8px 间距只占 4 个文档单位
        assert_point(position(&g, Handle::Nw), 6.0, 6.0);
        assert_point(g.rotate_handle, 60.0, -2.0);
        // 放大后 10pt 宽的元素在屏幕上够宽，边中点手柄出现
        let small =
            selection_geometry(&[base(0.0, 0.0, 10.0, 10.0, 0.0)], 100.0).expect("geometry");
        assert_eq!(small.handles.len(), 8);
        // 非法缩放按 1 处理
        let fallback = selection_geometry(&items, 0.0).expect("geometry");
        assert_point(position(&fallback, Handle::Nw), 2.0, 2.0);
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
        // E 手柄（未旋转时在右边中点外 8：(118,35)）绕中心转 90° 后到了下边中点外
        assert_point(position(&g, Handle::E), 60.0, 93.0);
        // 旋转手柄（未旋转时在上边中点上方 16+8：(60,-14)）跟着转到右边
        assert_point(g.rotate_handle, 109.0, 35.0);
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
        // 角手柄的锚点就是选区的角（手柄画在它外 8），边手柄是边中点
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
            hit_handle(&g, Point::new(121.5, 71.5), 1.0),
            Some(Handle::Se)
        );
        assert_eq!(hit_handle(&g, g.rotate_handle, 1.0), Some(Handle::Rotate));
        assert_eq!(hit_handle(&g, Point::new(60.0, 35.0), 1.0), None);
        // 缩放 4 倍时手柄在文档坐标里只有 2 个单位宽
        assert_eq!(hit_handle(&g, Point::new(121.5, 71.5), 4.0), None);
        assert_eq!(
            hit_handle(&g, Point::new(118.5, 68.5), 4.0),
            Some(Handle::Se)
        );
    }
}
