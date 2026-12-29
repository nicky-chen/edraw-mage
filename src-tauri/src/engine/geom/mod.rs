//! 基础几何：点与向量运算、旋转、轴对齐包围盒。全部是纯函数，不做 IO。
//!
//! 坐标系与 SVG 一致：原点在左上，x 向右、y 向下。角度用「度」存储（便于界面显示与存档可读），
//! 正角度在屏幕上是顺时针——与 SVG 的 `rotate()` 一致，前端不用做角度换算。

pub mod handles;
pub mod hit;
pub mod resize;
pub(crate) mod spatial;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::model::ElementBase;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Point.ts")]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };

    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    pub fn add(self, rhs: Self) -> Self {
        Self::new(self.x + rhs.x, self.y + rhs.y)
    }

    pub fn sub(self, rhs: Self) -> Self {
        Self::new(self.x - rhs.x, self.y - rhs.y)
    }

    pub fn scale(self, factor: f64) -> Self {
        Self::new(self.x * factor, self.y * factor)
    }

    /// 点积。
    pub fn dot(self, rhs: Self) -> f64 {
        self.x * rhs.x + self.y * rhs.y
    }

    /// 二维叉积的 z 分量：b 在 a 的顺时针一侧为正（y 轴向下的屏幕坐标系）。
    pub fn cross(self, rhs: Self) -> f64 {
        self.x * rhs.y - self.y * rhs.x
    }

    pub fn length(self) -> f64 {
        self.x.hypot(self.y)
    }

    pub fn dist(self, other: Self) -> f64 {
        self.sub(other).length()
    }

    /// 从 self 到 other 按比例 t 取点。
    pub fn lerp(self, other: Self, t: f64) -> Self {
        self.add(other.sub(self).scale(t))
    }
}

/// 度 → 弧度。
pub fn deg_to_rad(degrees: f64) -> f64 {
    degrees * std::f64::consts::PI / 180.0
}

/// 弧度 → 度。
pub fn rad_to_deg(radians: f64) -> f64 {
    radians * 180.0 / std::f64::consts::PI
}

/// 把角度归一化到 [0, 360)。模型约定旋转始终存归一化后的值，避免 0 与 360 被当成两种状态。
pub fn normalize_degrees(degrees: f64) -> f64 {
    let r = degrees % 360.0;
    if r < 0.0 {
        r + 360.0
    } else {
        r
    }
}

/// 绕 `center` 旋转一个点（度；屏幕上顺时针为正）。
pub fn rotate_point(point: Point, center: Point, degrees: f64) -> Point {
    center.add(rotate_vector(point.sub(center), degrees))
}

/// 只旋转向量，不平移。
pub fn rotate_vector(vector: Point, degrees: f64) -> Point {
    let (sin, cos) = deg_to_rad(degrees).sin_cos();
    Point::new(
        vector.x * cos - vector.y * sin,
        vector.x * sin + vector.y * cos,
    )
}

/// 轴对齐包围盒。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Bounds.ts")]
pub struct Bounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

impl Bounds {
    /// 由矩形得到包围盒；宽高为负时自动归一。
    pub fn from_rect(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            min_x: x.min(x + width),
            min_y: y.min(y + height),
            max_x: x.max(x + width),
            max_y: y.max(y + height),
        }
    }

    /// 包住一组点的最小包围盒；没有点返回 `None`。
    pub fn from_points(points: impl IntoIterator<Item = Point>) -> Option<Self> {
        let mut bounds: Option<Self> = None;
        for p in points {
            bounds = Some(match bounds {
                None => Self::from_rect(p.x, p.y, 0.0, 0.0),
                Some(b) => Self {
                    min_x: b.min_x.min(p.x),
                    min_y: b.min_y.min(p.y),
                    max_x: b.max_x.max(p.x),
                    max_y: b.max_y.max(p.y),
                },
            });
        }
        bounds
    }

    pub fn width(self) -> f64 {
        self.max_x - self.min_x
    }

    pub fn height(self) -> f64 {
        self.max_y - self.min_y
    }

    pub fn center(self) -> Point {
        Point::new(
            (self.min_x + self.max_x) / 2.0,
            (self.min_y + self.max_y) / 2.0,
        )
    }

    pub fn union(self, other: Self) -> Self {
        Self {
            min_x: self.min_x.min(other.min_x),
            min_y: self.min_y.min(other.min_y),
            max_x: self.max_x.max(other.max_x),
            max_y: self.max_y.max(other.max_y),
        }
    }

    /// 四边各外扩 `margin`（可为负，用于收缩）。
    pub fn expand(self, margin: f64) -> Self {
        Self::from_rect(
            self.min_x - margin,
            self.min_y - margin,
            self.width() + 2.0 * margin,
            self.height() + 2.0 * margin,
        )
    }

    pub fn translate(self, delta: Point) -> Self {
        Self {
            min_x: self.min_x + delta.x,
            min_y: self.min_y + delta.y,
            max_x: self.max_x + delta.x,
            max_y: self.max_y + delta.y,
        }
    }

    pub fn contains_point(self, point: Point) -> bool {
        point.x >= self.min_x
            && point.x <= self.max_x
            && point.y >= self.min_y
            && point.y <= self.max_y
    }

    /// 是否整体包住另一个包围盒。
    pub fn contains(self, other: Self) -> bool {
        other.min_x >= self.min_x
            && other.min_y >= self.min_y
            && other.max_x <= self.max_x
            && other.max_y <= self.max_y
    }

    pub fn intersects(self, other: Self) -> bool {
        self.min_x <= other.max_x
            && self.max_x >= other.min_x
            && self.min_y <= other.max_y
            && self.max_y >= other.min_y
    }

    /// 四角：[左上, 右上, 右下, 左下]。
    pub fn corners(self) -> [Point; 4] {
        [
            Point::new(self.min_x, self.min_y),
            Point::new(self.max_x, self.min_y),
            Point::new(self.max_x, self.max_y),
            Point::new(self.min_x, self.max_y),
        ]
    }
}

/// 元素的中心点（文档坐标），也是旋转中心。
pub fn element_center(base: &ElementBase) -> Point {
    Point::new(base.x + base.width / 2.0, base.y + base.height / 2.0)
}

/// 元素未旋转时的四角（文档坐标）：[左上, 右上, 右下, 左下]。
pub fn element_local_corners(base: &ElementBase) -> [Point; 4] {
    Bounds::from_rect(base.x, base.y, base.width, base.height).corners()
}

/// 元素按自身角度旋转后的四角（文档坐标），顺序同上。
pub fn element_corners(base: &ElementBase) -> [Point; 4] {
    let center = element_center(base);
    let mut corners = element_local_corners(base);
    for corner in &mut corners {
        *corner = rotate_point(*corner, center, base.rotation);
    }
    corners
}

/// 元素旋转后的轴对齐包围盒。
pub fn element_bounds(base: &ElementBase) -> Bounds {
    Bounds::from_points(element_corners(base)).expect("四个角总能构成包围盒")
}

/// 级联偏移：`wanted` 与已有元素的包围盒（`obstacles`）重叠时，在原落点周围按 `step` 的网格找空位，
/// 离原落点越近越优先（先右后左、先上后下，一圈一圈往外），与任何元素都留 `gap` 的间距。
/// 从符号库连续插入同一个符号时靠它错开，不会一个个摞在一起。
/// 给了 `within`（当前可视区）就只认落在可视区里的空位——新图形一定出现在用户看得见的地方；
/// 找遍 `rings` 圈都没有空位（或可视区已经塞满）就返回零向量，摞在原落点上（新图形在最上层且处于选中态）。
pub fn cascade_offset(
    wanted: Bounds,
    obstacles: &[Bounds],
    step: f64,
    gap: f64,
    rings: usize,
    within: Option<Bounds>,
) -> Point {
    let clearance = wanted.expand(gap);
    let free = |offset: Point| {
        !obstacles
            .iter()
            .any(|obstacle| obstacle.intersects(clearance.translate(offset)))
    };
    // 图形本身比可视区还大时放哪儿都露不全，就不再受可视区限制
    let area =
        within.filter(|area| wanted.width() <= area.width() && wanted.height() <= area.height());
    let visible = |offset: Point| area.is_none_or(|area| area.contains(wanted.translate(offset)));
    for ring in 0..=rings {
        let mut cells = ring_cells(ring);
        // 等距的格子定个固定次序：右下优先（顺着流程图往下走的习惯），再右上、左下、左上
        cells.sort_by_key(|(i, j)| {
            let quadrant = (usize::from(*i < 0)) * 2 + usize::from(*j < 0);
            (i * i + j * j, quadrant, -i.abs(), j.abs())
        });
        for (i, j) in cells {
            let offset = Point::new(i as f64 * step, j as f64 * step);
            if free(offset) && visible(offset) {
                return offset;
            }
        }
    }
    Point::ZERO
}

/// 以原点为中心、边长 `2 * ring + 1` 的那一圈格子坐标（`ring = 0` 只有原点），顺序是从左上角顺时针绕一圈。
fn ring_cells(ring: usize) -> Vec<(i32, i32)> {
    let ring = ring as i32;
    let mut cells = Vec::with_capacity(ring.max(1) as usize * 8);
    for i in -ring..=ring {
        for j in -ring..=ring {
            if i.abs() == ring || j.abs() == ring {
                cells.push((i, j));
            }
        }
    }
    cells
}

/// 多个元素的包围盒并集；空集合返回 `None`。
pub fn union_bounds(bases: &[ElementBase]) -> Option<Bounds> {
    bases.iter().map(element_bounds).reduce(Bounds::union)
}

/// 文档坐标 → 元素局部坐标（原点在元素左上角，已抵消旋转）。
pub fn to_local(base: &ElementBase, point: Point) -> Point {
    rotate_point(point, element_center(base), -base.rotation).sub(Point::new(base.x, base.y))
}

/// 元素局部坐标 → 文档坐标。`to_local` 的逆变换。
pub fn to_document(base: &ElementBase, point: Point) -> Point {
    rotate_point(
        point.add(Point::new(base.x, base.y)),
        element_center(base),
        base.rotation,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_point(actual: Point, x: f64, y: f64) {
        assert!(
            (actual.x - x).abs() < 1e-9 && (actual.y - y).abs() < 1e-9,
            "{actual:?}"
        );
    }

    #[test]
    fn point_roundtrips_through_json() {
        let p = Point { x: 1.5, y: -2.0 };
        let json = serde_json::to_string(&p).expect("serialize");
        assert_eq!(json, r#"{"x":1.5,"y":-2.0}"#);
        assert_eq!(
            serde_json::from_str::<Point>(&json).expect("deserialize"),
            p
        );
    }

    #[test]
    fn vector_basics() {
        let a = Point::new(3.0, 4.0);
        assert_eq!(a.length(), 5.0);
        assert_eq!(a.add(Point::new(1.0, 1.0)), Point::new(4.0, 5.0));
        assert_eq!(a.sub(Point::new(1.0, 1.0)), Point::new(2.0, 3.0));
        assert_eq!(a.scale(2.0), Point::new(6.0, 8.0));
        assert_eq!(a.dot(Point::new(2.0, 0.0)), 6.0);
        // 屏幕坐标系 y 向下：x 轴正方向转到 y 轴正方向是顺时针，叉积为正
        assert_eq!(Point::new(1.0, 0.0).cross(Point::new(0.0, 1.0)), 1.0);
        assert_eq!(
            Point::new(1.0, 1.0).lerp(Point::new(3.0, 5.0), 0.5),
            Point::new(2.0, 3.0)
        );
    }

    #[test]
    fn rotation_is_clockwise_on_screen() {
        // 中心正上方的点，顺时针转 90° 后应到中心正右方
        let center = Point::new(10.0, 10.0);
        assert_point(
            rotate_point(Point::new(10.0, 0.0), center, 90.0),
            20.0,
            10.0,
        );
        assert_point(
            rotate_point(Point::new(10.0, 0.0), center, -90.0),
            0.0,
            10.0,
        );
        assert_point(
            rotate_point(Point::new(10.0, 0.0), center, 180.0),
            10.0,
            20.0,
        );
        // 旋转不改变到中心的距离
        let p = Point::new(13.0, 6.0);
        assert!((rotate_point(p, center, 37.0).dist(center) - 5.0).abs() < 1e-9);
    }

    #[test]
    fn degrees_are_normalized_to_half_open_range() {
        assert_eq!(normalize_degrees(0.0), 0.0);
        assert_eq!(normalize_degrees(360.0), 0.0);
        assert_eq!(normalize_degrees(725.0), 5.0);
        assert_eq!(normalize_degrees(-90.0), 270.0);
    }

    #[test]
    fn bounds_normalize_negative_size() {
        let b = Bounds::from_rect(10.0, 20.0, -4.0, -6.0);
        assert_eq!(
            b,
            Bounds {
                min_x: 6.0,
                min_y: 14.0,
                max_x: 10.0,
                max_y: 20.0
            }
        );
    }

    #[test]
    fn bounds_relations() {
        let a = Bounds::from_rect(0.0, 0.0, 10.0, 10.0);
        let b = Bounds::from_rect(5.0, 5.0, 10.0, 10.0);
        let c = Bounds::from_rect(20.0, 20.0, 5.0, 5.0);
        assert!(a.intersects(b));
        assert!(!a.intersects(c));
        assert!(a.contains(Bounds::from_rect(2.0, 2.0, 3.0, 3.0)));
        assert!(!a.contains(b));
        assert_eq!(a.union(b), Bounds::from_rect(0.0, 0.0, 15.0, 15.0));
        assert_eq!(a.expand(2.0), Bounds::from_rect(-2.0, -2.0, 14.0, 14.0));
        assert_eq!(
            a.translate(Point::new(1.0, 2.0)),
            Bounds::from_rect(1.0, 2.0, 10.0, 10.0)
        );
        assert_eq!(a.center(), Point::new(5.0, 5.0));
        assert!(a.contains_point(Point::new(0.0, 10.0)));
        assert!(!a.contains_point(Point::new(10.1, 5.0)));
    }

    #[test]
    fn bounds_from_points_handles_empty_and_single() {
        assert_eq!(Bounds::from_points([]), None);
        assert_eq!(
            Bounds::from_points([Point::new(3.0, 4.0)]),
            Some(Bounds::from_rect(3.0, 4.0, 0.0, 0.0))
        );
        assert_eq!(
            Bounds::from_points([Point::new(3.0, 4.0), Point::new(-1.0, 9.0)]),
            Some(Bounds::from_rect(-1.0, 4.0, 4.0, 5.0))
        );
    }

    fn base(rotation: f64) -> ElementBase {
        ElementBase {
            id: "e".to_string(),
            x: 100.0,
            y: 50.0,
            width: 40.0,
            height: 20.0,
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

    #[test]
    fn element_bounds_tight_without_rotation() {
        assert_eq!(
            element_bounds(&base(0.0)),
            Bounds::from_rect(100.0, 50.0, 40.0, 20.0)
        );
    }

    #[test]
    fn element_bounds_grow_with_rotation() {
        // 40×20 转到竖直：包围盒变成 20×40，中心不变
        let b = element_bounds(&base(90.0));
        assert!((b.width() - 20.0).abs() < 1e-9, "{b:?}");
        assert!((b.height() - 40.0).abs() < 1e-9, "{b:?}");
        assert_point(b.center(), 120.0, 60.0);
        // 45° 时包围盒最大：(40 + 20)·√2/2
        let d = element_bounds(&base(45.0));
        assert!((d.width() - 60.0 * 2f64.sqrt() / 2.0).abs() < 1e-9, "{d:?}");
        assert!((d.width() - d.height()).abs() < 1e-9, "{d:?}");
    }

    #[test]
    fn local_and_document_coordinates_roundtrip() {
        let b = base(30.0);
        for p in [
            Point::new(100.0, 50.0),
            Point::new(140.0, 70.0),
            Point::new(10.0, -5.0),
        ] {
            let back = to_document(&b, to_local(&b, p));
            assert_point(back, p.x, p.y);
        }
        // 局部坐标系里元素就是 (0,0)-(w,h) 的矩形
        let center = element_center(&b);
        assert_point(to_local(&b, center), 20.0, 10.0);
    }

    #[test]
    fn cascade_picks_the_nearest_free_slot_around_the_drop_point() {
        let shape = Bounds::from_rect(200.0, 200.0, 100.0, 50.0);
        // 周围没有别的元素：原样放下
        assert_point(cascade_offset(shape, &[], 20.0, 8.0, 60, None), 0.0, 0.0);
        // 在同一个落点连着放：每次挪到离落点最近的空位。100×50 的图形上下隔 60pt、左右隔 120pt
        // 才留足 8pt 间距，所以先上下、再左右（右优先于左），然后往外一层
        let mut placed: Vec<Bounds> = Vec::new();
        let mut offsets = Vec::new();
        for _ in 0..7 {
            let offset = cascade_offset(shape, &placed, 20.0, 8.0, 60, None);
            offsets.push((offset.x, offset.y));
            placed.push(shape.translate(offset));
        }
        assert_eq!(
            offsets,
            vec![
                (0.0, 0.0),
                (0.0, 60.0),
                (0.0, -60.0),
                (120.0, 0.0),
                (0.0, 120.0),
                (0.0, -120.0),
                (-120.0, 0.0)
            ]
        );
        // 找的圈数不够（只看原位，而原位已被占）：摞在原落点上
        let centre = Bounds::from_rect(200.0, 200.0, 100.0, 50.0);
        assert_point(
            cascade_offset(shape, &[centre], 20.0, 8.0, 0, None),
            0.0,
            0.0,
        );
    }

    #[test]
    fn cascade_stays_inside_the_visible_area_and_stacks_when_it_is_full() {
        let shape = Bounds::from_rect(120.0, 60.0, 100.0, 50.0);
        let view = Bounds::from_rect(0.0, 0.0, 340.0, 170.0);
        // 可视区里正好排得下 3×3：原位、下、上、右、左，再四个角；塞满之后摞回原位，不往可视区外面跑
        let mut placed: Vec<Bounds> = Vec::new();
        let mut offsets = Vec::new();
        for _ in 0..11 {
            let offset = cascade_offset(shape, &placed, 20.0, 8.0, 60, Some(view));
            assert!(
                view.contains(shape.translate(offset)),
                "挪到 {offset:?} 就出了可视区"
            );
            offsets.push((offset.x, offset.y));
            placed.push(shape.translate(offset));
        }
        assert_eq!(
            offsets,
            vec![
                (0.0, 0.0),
                (0.0, 60.0),
                (0.0, -60.0),
                (120.0, 0.0),
                (-120.0, 0.0),
                (120.0, 60.0),
                (120.0, -60.0),
                (-120.0, 60.0),
                (-120.0, -60.0),
                (0.0, 0.0),
                (0.0, 0.0)
            ]
        );
        // 图形比可视区还大：不再受可视区限制，照常找空位
        let tiny = Bounds::from_rect(0.0, 0.0, 80.0, 40.0);
        let centre = Bounds::from_rect(120.0, 60.0, 100.0, 50.0);
        assert_point(
            cascade_offset(shape, &[centre], 20.0, 8.0, 60, Some(tiny)),
            0.0,
            60.0,
        );
    }

    #[test]
    fn union_bounds_covers_all_elements_or_none() {
        assert_eq!(union_bounds(&[]), None);
        let items = [base(0.0), base(0.0)];
        assert_eq!(
            union_bounds(&items),
            Some(Bounds::from_rect(100.0, 50.0, 40.0, 20.0))
        );
    }
}
