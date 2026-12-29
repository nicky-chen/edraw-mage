//! 橡皮擦：一笔（按住拖出来的路径）穿过哪些元素就把它们删掉。
//!
//! 判「穿过」只看几何：图形的轮廓（[`shapes::outline_subpaths`]，含自定义路径 / 符号包 / 圆角）、
//! 文本框与图片的框、连接线的路线（[`render::route_of`] 展开成折线）。笔迹的任一段与轮廓的任一条
//! 边相交（[`segments_intersect`]），或笔迹的任一点离轮廓够近（[`distance_to_polyline`]），就算
//! 打中。笔迹的点落在「画着东西的地方」也算：有填充的图形的填充范围（nonzero、镜像都在内）、
//! 文本框与图片的框里面；空心图形的中间是空的，要碰到轮廓才算。点一下与划过是同一条规则——
//! 点一下就是只有一个点的笔迹。锁定、所在层锁定或受「删除」保护的不参与；藏着的层里的本来就不参与。

use super::geom::hit::{
    distance_to_polyline, distance_to_segment, hit_shape, point_in_polygon, segments_intersect,
};
use super::geom::{self, Bounds, Point};
use super::groups;
use super::layers;
use super::model::{Element, FillKind, Page};
use super::protection::ProtectionAspect;
use super::render;
use super::routing;
use super::shapes::{self, Geometry};

/// 笔迹离轮廓多近算碰到（pt）。
pub const ERASER_TOLERANCE: f64 = 3.0;
/// 连接线路线展开成折线时每条曲线段的采样数（与拾取一致）。
const CONNECTOR_SAMPLES: usize = 12;

/// 一段轮廓：若干点 + 是不是闭合环。
type Ring = (Vec<Point>, bool);

/// 一条笔迹路径打中的元素 id（按页面里的先后顺序）。不看的元素（藏着、锁着、受删除保护）
/// 直接跳过。`path` 是文档坐标下的折线；空路径什么都不打中。
pub fn hits(page: &Page, path: &[Point]) -> Vec<String> {
    if path.is_empty() {
        return Vec::new();
    }
    let stroke = stroke_bounds(path);
    let mut ids = Vec::new();
    for element in &page.elements {
        let base = element.base();
        if !groups::visible(page, element)
            || layers::is_locked(page, element)
            || base.protects(ProtectionAspect::Delete)
        {
            continue;
        }
        // 连接线的 base 只是占位，外接框要按路线算（路线只算一次，预筛与命中共用）；别的按元素框
        let (bounds, slack) = match element {
            Element::Connector(connector) => {
                let route = render::route_of(page, connector);
                let points = routing::flatten(&route, CONNECTOR_SAMPLES);
                (
                    Bounds::from_points(points.iter().copied()),
                    // 预筛的容差要跟命中一致：粗线离中心线远一点也算碰到
                    ERASER_TOLERANCE + connector.style.width / 2.0,
                )
            }
            _ => (Some(geom::element_bounds(base)), ERASER_TOLERANCE),
        };
        if bounds.is_none_or(|bounds| !bounds_touch(&stroke, &bounds, slack)) {
            continue;
        }
        let hit = match element {
            Element::Shape(shape) => {
                let width = shape.base.width;
                let height = shape.base.height;
                let geometry = Geometry::of(shape);
                let flipped = geometry.flipped(shape.base.flip_h, shape.base.flip_v);
                let touches = shapes::outline_subpaths(geometry, width, height)
                    .into_iter()
                    .filter(|sub| sub.points.len() >= 2)
                    .map(|sub| {
                        let points: Vec<Point> = sub
                            .points
                            .iter()
                            .map(|p| geom::to_document(&shape.base, flipped.map(width, height, *p)))
                            .collect();
                        (points, sub.closed)
                    })
                    .any(|ring| stroke_hits_ring(path, &ring, ERASER_TOLERANCE, false));
                // 有填充的图形：笔迹落在填充范围里也算碰到
                touches
                    || (is_filled(shape)
                        && path.iter().any(|p| {
                            hit_shape(&shape.base, Geometry::of(shape), 0.0, *p, true, 0.0)
                        }))
            }
            Element::Text(_) | Element::Image(_) => {
                // 文本框与图片：框里面画着东西，笔迹落在里面也算
                let ring = (geom::element_corners(base).to_vec(), true);
                stroke_hits_ring(path, &ring, ERASER_TOLERANCE, true)
            }
            Element::Connector(connector) => {
                let route = render::route_of(page, connector);
                let points = routing::flatten(&route, CONNECTOR_SAMPLES);
                let tolerance = ERASER_TOLERANCE + connector.style.width / 2.0;
                stroke_hits_ring(path, &(points, false), tolerance, false)
            }
        };
        if hit {
            ids.push(base.id.clone());
        }
    }
    ids
}

/// 图形有没有看得见的填充（图案 / 纹理 / 图片填充的前景都算画着东西）。
fn is_filled(shape: &super::model::ShapeElement) -> bool {
    !matches!(shape.style.fill.kind, FillKind::None) && shape.style.fill.opacity > 0.0
}

fn stroke_bounds(path: &[Point]) -> Bounds {
    Bounds::from_rect(
        path.iter().map(|p| p.x).fold(f64::INFINITY, f64::min),
        path.iter().map(|p| p.y).fold(f64::INFINITY, f64::min),
        path.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max)
            - path.iter().map(|p| p.x).fold(f64::INFINITY, f64::min),
        path.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max)
            - path.iter().map(|p| p.y).fold(f64::INFINITY, f64::min),
    )
}

fn bounds_touch(a: &Bounds, b: &Bounds, slack: f64) -> bool {
    a.min_x - slack <= b.max_x
        && a.max_x + slack >= b.min_x
        && a.min_y - slack <= b.max_y
        && a.max_y + slack >= b.min_y
}

/// 笔迹是不是碰到这个轮廓：任一点离轮廓够近、任一段与轮廓的边相交；`interior` 为真时闭合环
/// 里面画着东西（文本框、图片的框），笔迹的点落在里面也算。
fn stroke_hits_ring(path: &[Point], ring: &Ring, tolerance: f64, interior: bool) -> bool {
    let (points, closed) = ring;
    if points.len() < 2 {
        return false;
    }
    // 闭合环补上首点，折线的最后一条边才在 distance_to_polyline 里算数
    let mut closed_points: Vec<Point>;
    let polyline: &[Point] = if *closed && points.first() != points.last() {
        closed_points = points.clone();
        closed_points.push(points[0]);
        &closed_points
    } else {
        points
    };
    if path
        .iter()
        .any(|p| distance_to_polyline(*p, polyline) <= tolerance)
    {
        return true;
    }
    if interior && *closed && path.iter().any(|p| point_in_polygon(*p, points)) {
        return true;
    }
    if path.len() >= 2 {
        for segment in path.windows(2) {
            for edge in polyline.windows(2) {
                if segments_close(segment[0], segment[1], edge[0], edge[1], tolerance) {
                    return true;
                }
            }
        }
    }
    false
}

/// 两条线段的距离在容差内：相交，或某一端到另一条线段够近（平行贴着经过也算）。
fn segments_close(a1: Point, a2: Point, b1: Point, b2: Point, tolerance: f64) -> bool {
    segments_intersect(a1, a2, b1, b2)
        || distance_to_segment(a1, b1, b2) <= tolerance
        || distance_to_segment(a2, b1, b2) <= tolerance
        || distance_to_segment(b1, a1, a2) <= tolerance
        || distance_to_segment(b2, a1, a2) <= tolerance
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Page, ShapeElement, ShapeKind};

    fn point(x: f64, y: f64) -> Point {
        Point::new(x, y)
    }

    fn page_with_rect() -> (Page, String) {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        let shape = ShapeElement::new(100.0, 100.0, 120.0, 80.0, ShapeKind::Rectangle);
        let id = shape.base.id.clone();
        page.elements.push(Element::Shape(shape));
        (page, id)
    }

    #[test]
    fn a_stroke_crossing_a_shape_hits_it_and_one_away_misses() {
        let (page, id) = page_with_rect();
        // 横穿矩形
        let through = [point(60.0, 140.0), point(260.0, 140.0)];
        assert_eq!(hits(&page, &through), vec![id.clone()]);
        // 从上方经过，离得远
        let above = [point(60.0, 20.0), point(260.0, 20.0)];
        assert!(hits(&page, &above).is_empty());
        // 只点一下：点在有填充的矩形里面算打中，点在外边不算
        assert_eq!(hits(&page, &[point(160.0, 140.0)]), vec![id.clone()]);
        assert!(hits(&page, &[point(160.0, 40.0)]).is_empty());
        // 贴着边经过（容差内）也算
        let near = [point(60.0, 98.0), point(260.0, 98.0)];
        assert_eq!(hits(&page, &near), vec![id]);
    }

    #[test]
    fn a_click_and_a_scrub_inside_follow_the_same_rule() {
        let (mut page, id) = page_with_rect();
        // 有填充的图形：点一下里面、在里面来回划，都算碰到——点一下就是只有一个点的笔迹
        let scrub = [
            point(130.0, 130.0),
            point(150.0, 145.0),
            point(170.0, 135.0),
        ];
        assert_eq!(hits(&page, &[point(160.0, 140.0)]), vec![id.clone()]);
        assert_eq!(hits(&page, &scrub), vec![id.clone()]);
        // 空心图形：中间是空的，点一下 / 划过里面都不算，要碰到轮廓
        {
            let Element::Shape(shape) = &mut page.elements[0] else {
                unreachable!()
            };
            shape.style.fill = crate::engine::model::Fill::none();
        }
        assert!(
            hits(&page, &[point(160.0, 140.0)]).is_empty(),
            "空心图形点中间不删"
        );
        assert!(hits(&page, &scrub).is_empty(), "空心图形划过中间不删");
        let near_edge = [point(60.0, 98.0), point(260.0, 98.0)];
        assert_eq!(hits(&page, &near_edge), vec![id.clone()], "碰到轮廓才算");
        // 文本框：框里面画着字，点一下里面也算
        let text = crate::engine::model::TextElement {
            base: crate::engine::model::ElementBase::new(300.0, 100.0, 120.0, 40.0),
            text: crate::engine::model::TextProps::new(
                "说明",
                crate::engine::model::TextStyle::default(),
            ),
            style: Default::default(),
        };
        let text_id = text.base.id.clone();
        page.elements.push(Element::Text(text));
        assert_eq!(hits(&page, &[point(310.0, 110.0)]), vec![text_id]);
    }

    #[test]
    fn hits_are_stateless_so_the_preview_can_query_only_the_new_tail() {
        // 前端的预览只发新增的尾段（带一个重叠点）：各段命中的并集就是整条路径的命中
        let (page, id) = page_with_rect();
        let path = [
            point(60.0, 20.0),
            point(60.0, 140.0),
            point(260.0, 140.0),
            point(260.0, 300.0),
        ];
        let whole = hits(&page, &path);
        let mut tail_union = hits(&page, &path[..2]);
        tail_union.extend(hits(&page, &path[1..]));
        tail_union.sort();
        tail_union.dedup();
        assert_eq!(whole, vec![id.clone()]);
        assert_eq!(tail_union, vec![id]);
    }

    #[test]
    fn locked_or_protected_elements_are_not_erased() {
        let (mut page, id) = page_with_rect();
        let through = [point(60.0, 140.0), point(260.0, 140.0)];
        {
            let Element::Shape(shape) = &mut page.elements[0] else {
                unreachable!()
            };
            shape.base.locked = true;
        }
        assert!(hits(&page, &through).is_empty(), "锁定的不算");
        {
            let Element::Shape(shape) = &mut page.elements[0] else {
                unreachable!()
            };
            shape.base.locked = false;
            shape.base.protection.delete = true;
        }
        assert!(hits(&page, &through).is_empty(), "受「删除」保护的不算");
        {
            let Element::Shape(shape) = &mut page.elements[0] else {
                unreachable!()
            };
            shape.base.protection.delete = false;
        }
        assert_eq!(hits(&page, &through), vec![id]);
        // 隐藏的层里的也不参与
        page.layers.push(crate::engine::model::Layer {
            id: "hidden".to_string(),
            name: "藏".to_string(),
            visible: false,
            locked: false,
            printable: None,
        });
        layers::set_layer(&mut page.elements[0], Some("hidden".to_string()));
        assert!(hits(&page, &through).is_empty(), "藏着的层里的不算");
    }

    #[test]
    fn a_stroke_crossing_a_connector_hits_it() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        let connector = crate::engine::model::ConnectorElement {
            base: crate::engine::model::ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: crate::engine::model::ConnectorKind::Straight,
            start: crate::engine::model::Endpoint::Free {
                point: point(50.0, 50.0),
            },
            end: crate::engine::model::Endpoint::Free {
                point: point(250.0, 50.0),
            },
            waypoints: Vec::new(),
            style: crate::engine::model::LineStyle::default(),
            text: None,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        };
        let id = connector.base.id.clone();
        page.elements.push(Element::Connector(connector));
        // 竖着穿过这条横线
        let cut = [point(150.0, 10.0), point(150.0, 120.0)];
        assert_eq!(hits(&page, &cut), vec![id]);
        // 在线的端点之外经过
        let miss = [point(300.0, 10.0), point(300.0, 120.0)];
        assert!(hits(&page, &miss).is_empty());
    }
}
