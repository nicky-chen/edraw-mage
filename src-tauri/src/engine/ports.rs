//! 连接点：固定端口、周界投影、端点解析。
//!
//! 端点（[`Endpoint`]）钉在元素上时，坐标要随元素几何实时解析：
//! - `PortRef::Index`：第 n 个固定端口（四边中点，顺时针，0=上）；
//! - `PortRef::Ratio`：元素局部坐标 0–1 的比例点（随旋转）；
//! - `PortRef::Auto`：朝另一端方向在周界上的投影（跟手，参考 mxPerimeter）。
//!
//! 全部在元素局部坐标算好再转回文档坐标，旋转自然正确。

use crate::engine::geom::{element_center, to_document, to_local, Point};
use crate::engine::model::{Element, ElementBase, Endpoint, Page, PortRef, ShapeKind};

/// 内置形状的固定端口数（四边中点）。符号库接进来后按符号声明的端口数扩展。
pub const DEFAULT_PORT_COUNT: u32 = 4;

/// 第 index 个固定端口（元素局部坐标）。超界返回 `None`。
/// 0=上中，1=右中，2=下中，3=左中（顺时针）。
pub fn fixed_port(shape: ShapeKind, width: f64, height: f64, index: u32) -> Option<Point> {
    let _ = shape; // 四种内置形状的端口位置一致；符号几何接入后按符号定义
    match index {
        0 => Some(Point::new(width / 2.0, 0.0)),
        1 => Some(Point::new(width, height / 2.0)),
        2 => Some(Point::new(width / 2.0, height)),
        3 => Some(Point::new(0.0, height / 2.0)),
        _ => None,
    }
}

/// 元素的全部固定端口（文档坐标，随旋转）。拖连接线时前端画胶点标记用。
pub fn glue_points(base: &ElementBase, shape: ShapeKind) -> Vec<Point> {
    (0..DEFAULT_PORT_COUNT)
        .filter_map(|index| fixed_port(shape, base.width, base.height, index))
        .map(|local| to_document(base, local))
        .collect()
}

/// 沿「元素中心 → direction」的射线与形状周界的交点（文档坐标）。
/// 圆角矩形按矩形处理（圆角只差几个像素，不值得专门求交）。
pub fn perimeter_point(base: &ElementBase, shape: ShapeKind, direction: Point) -> Point {
    let center = element_center(base);
    // 方向向量转到元素坐标系（抵消旋转）；射线求交在「中心为原点」的坐标系里做
    let local_dir = crate::engine::geom::rotate_vector(direction.sub(center), -base.rotation);
    let hit_centered = match shape {
        ShapeKind::Rectangle | ShapeKind::RoundedRectangle => {
            ray_box(local_dir, base.width / 2.0, base.height / 2.0)
        }
        ShapeKind::Ellipse => ray_ellipse(local_dir, base.width / 2.0, base.height / 2.0),
        ShapeKind::Diamond => ray_diamond(local_dir, base.width / 2.0, base.height / 2.0),
    };
    // 中心系 → 左上角系，再转回文档坐标
    let local = hit_centered.add(Point::new(base.width / 2.0, base.height / 2.0));
    to_document(base, local)
}

/// 射线与以原点为中心的矩形（半宽 hx、半高 hy）的交点。方向为零向量时退化为上边中点。
fn ray_box(dir: Point, half_w: f64, half_h: f64) -> Point {
    if dir == Point::ZERO {
        return Point::new(0.0, -half_h);
    }
    let scale = (half_w / dir.x.abs()).min(half_h / dir.y.abs());
    Point::new(dir.x * scale, dir.y * scale)
}

/// 射线与椭圆的交点（参数角直接给闭式解）。
fn ray_ellipse(dir: Point, radius_x: f64, radius_y: f64) -> Point {
    if dir == Point::ZERO {
        return Point::new(0.0, -radius_y);
    }
    let theta = (dir.y / radius_y).atan2(dir.x / radius_x);
    Point::new(radius_x * theta.cos(), radius_y * theta.sin())
}

/// 射线与菱形（|x/hx| + |y/hy| = 1）的交点。
fn ray_diamond(dir: Point, half_w: f64, half_h: f64) -> Point {
    if dir == Point::ZERO {
        return Point::new(0.0, -half_h);
    }
    let denom = dir.x.abs() / half_w + dir.y.abs() / half_h;
    if denom <= f64::EPSILON {
        return Point::new(0.0, -half_h);
    }
    Point::new(dir.x / denom, dir.y / denom)
}

/// 解析端点当前的文档坐标。
/// - `toward`：另一端的位置，`Auto` 端口朝它投影；
/// - 元素（或声明的端口）找不到时返回 `None`，由布线层沿用上次位置。
pub fn resolve_endpoint(elements: &[Element], endpoint: &Endpoint, toward: Point) -> Option<Point> {
    let Endpoint::Port { element_id, port } = endpoint else {
        return match endpoint {
            Endpoint::Free { point } => Some(*point),
            _ => unreachable!("上面已匹配"),
        };
    };
    let element = elements
        .iter()
        .find(|element| element.base().id == *element_id)?;
    let base = element.base();
    let shape = match element {
        Element::Shape(shape) => Some(shape.shape),
        _ => None,
    };
    let local = match port {
        PortRef::Auto => {
            let shape = shape.unwrap_or(ShapeKind::Rectangle);
            to_local(base, perimeter_point(base, shape, toward))
        }
        PortRef::Index { index } => {
            let shape = shape.unwrap_or(ShapeKind::Rectangle);
            fixed_port(shape, base.width, base.height, *index)?
        }
        PortRef::Ratio { point } => Point::new(point.x * base.width, point.y * base.height),
    };
    Some(to_document(base, local))
}

/// 解析端点离开元素的方向（单位向量），布线用它决定出线方向。
/// 固定端口与比例点用法线方向（朝外）；`Auto` 用投影射线方向。找不到元素返回 `None`。
pub fn endpoint_direction(
    elements: &[Element],
    endpoint: &Endpoint,
    toward: Point,
) -> Option<Point> {
    let Endpoint::Port { element_id, port } = endpoint else {
        return None;
    };
    let element = elements
        .iter()
        .find(|element| element.base().id == *element_id)?;
    let base = element.base();
    let center = element_center(base);
    let shape = match element {
        Element::Shape(shape) => Some(shape.shape),
        _ => None,
    };
    let shape = shape.unwrap_or(ShapeKind::Rectangle);
    let hit = match port {
        PortRef::Auto => perimeter_point(base, shape, toward),
        PortRef::Index { index } => {
            let local = fixed_port(shape, base.width, base.height, *index)?;
            to_document(base, local)
        }
        PortRef::Ratio { point } => to_document(
            base,
            Point::new(point.x * base.width, point.y * base.height),
        ),
    };
    let direction = hit.sub(center);
    let length = direction.length();
    if length <= f64::EPSILON {
        return Some(Point::new(0.0, -1.0));
    }
    Some(direction.scale(1.0 / length))
}

/// 页面辅助：按 id 找元素（命令层与测试用）。
pub fn find_element<'a>(page: &'a Page, id: &str) -> Option<&'a Element> {
    page.elements.iter().find(|element| element.base().id == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{ElementBase, Page, PageSize, ShapeElement};

    fn shape_element(
        id: &str,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        rotation: f64,
        kind: ShapeKind,
    ) -> Element {
        Element::Shape(ShapeElement {
            base: ElementBase {
                id: id.to_string(),
                x,
                y,
                width: w,
                height: h,
                rotation,
                locked: false,
                flip_h: false,
                flip_v: false,
                group_id: None,
            },
            shape: kind,
            style: Default::default(),
            text: None,
        })
    }

    fn page_with(elements: Vec<Element>) -> Page {
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.elements = elements;
        page
    }

    fn assert_point(actual: Point, x: f64, y: f64) {
        assert!(
            (actual.x - x).abs() < 1e-9 && (actual.y - y).abs() < 1e-9,
            "{actual:?} ≠ ({x}, {y})"
        );
    }

    #[test]
    fn fixed_ports_are_side_midpoints() {
        assert_point(
            fixed_port(ShapeKind::Rectangle, 100.0, 50.0, 0).unwrap(),
            50.0,
            0.0,
        );
        assert_point(
            fixed_port(ShapeKind::Rectangle, 100.0, 50.0, 1).unwrap(),
            100.0,
            25.0,
        );
        assert_point(
            fixed_port(ShapeKind::Rectangle, 100.0, 50.0, 2).unwrap(),
            50.0,
            50.0,
        );
        assert_point(
            fixed_port(ShapeKind::Rectangle, 100.0, 50.0, 3).unwrap(),
            0.0,
            25.0,
        );
        assert!(fixed_port(ShapeKind::Rectangle, 100.0, 50.0, 4).is_none());
    }

    #[test]
    fn glue_points_follow_rotation() {
        // 100×50 转了 90°：上中点 (50,0) 绕中心 (60,35) 转到右侧 (85,35) 附近
        let base = ElementBase {
            id: "e".to_string(),
            x: 10.0,
            y: 10.0,
            width: 100.0,
            height: 50.0,
            rotation: 90.0,
            locked: false,
            flip_h: false,
            flip_v: false,
            group_id: None,
        };
        let points = glue_points(&base, ShapeKind::Rectangle);
        assert_eq!(points.len(), 4);
        // 上中点 (60,10) → 绕 (60,35) 顺时针 90° → (85,35)
        assert_point(points[0], 85.0, 35.0);
    }

    #[test]
    fn perimeter_projection_per_shape() {
        let base = ElementBase {
            id: "e".to_string(),
            x: 0.0,
            y: 0.0,
            width: 100.0,
            height: 50.0,
            rotation: 0.0,
            locked: false,
            flip_h: false,
            flip_v: false,
            group_id: None,
        };
        // 正右方 → 矩形右边中点；椭圆右顶点；菱形右顶点
        let right = Point::new(200.0, 25.0);
        assert_point(
            perimeter_point(&base, ShapeKind::Rectangle, right),
            100.0,
            25.0,
        );
        assert_point(
            perimeter_point(&base, ShapeKind::Ellipse, right),
            100.0,
            25.0,
        );
        assert_point(
            perimeter_point(&base, ShapeKind::Diamond, right),
            100.0,
            25.0,
        );
        // 斜向射线（斜率 10/50 = 0.2 < 25/50）：先撞右边界 → (100, 35)
        let diagonal = Point::new(100.0, 25.0 + 10.0);
        let hit = perimeter_point(&base, ShapeKind::Rectangle, diagonal);
        assert!(
            (hit.x - 100.0).abs() < 1e-9 && (hit.y - 35.0).abs() < 1e-9,
            "{hit:?}"
        );
        // 椭圆：角度参数化，点在椭圆上
        let hit = perimeter_point(&base, ShapeKind::Ellipse, diagonal);
        let normalized = (hit.x - 50.0) / 50.0;
        let other = (hit.y - 25.0) / 25.0;
        assert!(
            (normalized * normalized + other * other - 1.0).abs() < 1e-9,
            "{hit:?}"
        );
        // 菱形：交点满足 |x/hx| + |y/hy| = 1
        let hit = perimeter_point(&base, ShapeKind::Diamond, diagonal);
        let sum = (hit.x - 50.0).abs() / 50.0 + (hit.y - 25.0).abs() / 25.0;
        assert!((sum - 1.0).abs() < 1e-9, "{hit:?}");
        // 中心正上方
        let up = Point::new(50.0, -100.0);
        assert_point(perimeter_point(&base, ShapeKind::Rectangle, up), 50.0, 0.0);
        // 方向恰为中心：退化到上边中点
        assert_point(
            perimeter_point(&base, ShapeKind::Ellipse, Point::new(50.0, 25.0)),
            50.0,
            0.0,
        );
    }

    #[test]
    fn perimeter_follows_rotation() {
        let base = ElementBase {
            id: "e".to_string(),
            x: 0.0,
            y: 0.0,
            width: 100.0,
            height: 50.0,
            rotation: 90.0,
            locked: false,
            flip_h: false,
            flip_v: false,
            group_id: None,
        };
        // 元素转 90° 后，文档坐标「正下方」对应局部坐标的「正左方」→ 左边中点 (0,25)
        // 转回文档：左边中点 (0,25) 绕中心 (50,25) 顺时针 90° → (50, 75)
        let hit = perimeter_point(&base, ShapeKind::Rectangle, Point::new(50.0, 200.0));
        assert_point(hit, 50.0, 75.0);
    }

    #[test]
    fn resolve_endpoints_of_each_kind() {
        let elements = vec![shape_element(
            "a",
            0.0,
            0.0,
            100.0,
            50.0,
            0.0,
            ShapeKind::Rectangle,
        )];
        // 自由端点原样返回
        let free = Endpoint::Free {
            point: Point::new(7.0, 8.0),
        };
        assert_point(
            resolve_endpoint(&elements, &free, Point::ZERO).unwrap(),
            7.0,
            8.0,
        );
        // 固定端口 1（右中）
        let port = Endpoint::Port {
            element_id: "a".to_string(),
            port: PortRef::Index { index: 1 },
        };
        assert_point(
            resolve_endpoint(&elements, &port, Point::ZERO).unwrap(),
            100.0,
            25.0,
        );
        // 比例点 (0.5, 1.0) → 下中
        let ratio = Endpoint::Port {
            element_id: "a".to_string(),
            port: PortRef::Ratio {
                point: Point::new(0.5, 1.0),
            },
        };
        assert_point(
            resolve_endpoint(&elements, &ratio, Point::ZERO).unwrap(),
            50.0,
            50.0,
        );
        // Auto：朝向 (200, 25) → 右边中点
        let auto = Endpoint::Port {
            element_id: "a".to_string(),
            port: PortRef::Auto,
        };
        assert_point(
            resolve_endpoint(&elements, &auto, Point::new(200.0, 25.0)).unwrap(),
            100.0,
            25.0,
        );
        // 元素不存在 → None
        let missing = Endpoint::Port {
            element_id: "nope".to_string(),
            port: PortRef::Auto,
        };
        assert!(resolve_endpoint(&elements, &missing, Point::ZERO).is_none());
        // 端口号超界 → None
        let out_of_range = Endpoint::Port {
            element_id: "a".to_string(),
            port: PortRef::Index { index: 9 },
        };
        assert!(resolve_endpoint(&elements, &out_of_range, Point::ZERO).is_none());
    }

    #[test]
    fn endpoint_direction_points_outward() {
        let elements = vec![shape_element(
            "a",
            0.0,
            0.0,
            100.0,
            50.0,
            0.0,
            ShapeKind::Rectangle,
        )];
        let port = Endpoint::Port {
            element_id: "a".to_string(),
            port: PortRef::Index { index: 1 },
        };
        let dir = endpoint_direction(&elements, &port, Point::ZERO).unwrap();
        assert_point(dir, 1.0, 0.0);
        // Auto 朝右 → 方向 (1, 0)
        let auto = Endpoint::Port {
            element_id: "a".to_string(),
            port: PortRef::Auto,
        };
        let dir = endpoint_direction(&elements, &auto, Point::new(200.0, 25.0)).unwrap();
        assert!((dir.x - 1.0).abs() < 1e-9 && dir.y.abs() < 1e-9, "{dir:?}");
        // 自由端点没有方向
        assert!(endpoint_direction(
            &elements,
            &Endpoint::Free { point: Point::ZERO },
            Point::ZERO
        )
        .is_none());
    }

    #[test]
    fn find_element_by_id() {
        let page = page_with(vec![shape_element(
            "a",
            0.0,
            0.0,
            10.0,
            10.0,
            0.0,
            ShapeKind::Rectangle,
        )]);
        assert!(find_element(&page, "a").is_some());
        assert!(find_element(&page, "b").is_none());
    }
}
