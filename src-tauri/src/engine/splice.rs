//! 把图形接到连接线上。两条路：图形拖到线身上松开，线从图形这里断开、图形接在中间（落线插入）；
//! 线头悬空时在线头上接一个新图形（双击线头）。只算变更，不碰选区、历史和数据库。
use super::{
    geom::{element_bounds, hit::closest_point_on_segment, Bounds, Point},
    layers,
    model::{
        new_id, ConnectorElement, ConnectorKind, Element, Endpoint, Page, PortRef, ShapeElement,
        ShapeKind,
    },
    placement, ports,
    protection::ProtectionAspect,
    render, routing,
};

/// 拖到连接线上松开时，落点离线身这么远（屏幕像素）以内才算落在这条线上——拖动比点选难对准，
/// 比点选的余量宽。
pub const DROP_REACH_SCREEN: f64 = 10.0;

/// 曲线摊平成折线时的采样数（与连接线的命中判定同一个量级）。
const SAMPLES: usize = 12;

/// 这条连接线能不能从中间断开：没成组、没锁、没保护，所在层能改，不是泳道分隔线 / 主题关联线 / 自由曲线。
fn splittable(page: &Page, line: &Element) -> bool {
    let Element::Connector(connector) = line else {
        return false;
    };
    let base = &connector.base;
    layers::allows_edit(page, line)
        && !layers::is_locked(page, line)
        && base.group_id.is_none()
        && base.protection.is_empty()
        && connector.lane_divider.is_none()
        && connector.topic_relation != Some(true)
        && connector.connector != ConnectorKind::Freehand
}

/// 这条连接线的 `end` 端（否则是起点）能不能改接：没成组、没锁、所在层能改，这一端没受保护，
/// 不是泳道分隔线 / 主题关联线。
fn end_editable(page: &Page, line: &Element, end: bool) -> bool {
    let Element::Connector(connector) = line else {
        return false;
    };
    let aspect = if end {
        ProtectionAspect::End
    } else {
        ProtectionAspect::Start
    };
    layers::allows_edit(page, line)
        && !layers::is_locked(page, line)
        && connector.base.group_id.is_none()
        && !connector.base.protects(aspect)
        && connector.lane_divider.is_none()
        && connector.topic_relation != Some(true)
}

/// 落点上最上层那条能从中间断开的连接线（按画出来的路线判，跳线记号不算）；`zoom` 把屏幕余量
/// 换算成文档单位，非法（≤ 0）按 1 算。
pub fn line_at(page: &Page, at: Point, zoom: f64) -> Option<&Element> {
    let zoom = if zoom > 0.0 { zoom } else { 1.0 };
    page.elements.iter().rev().find(|element| {
        let Element::Connector(connector) = element else {
            return false;
        };
        if !splittable(page, element) {
            return false;
        }
        let route = render::route_of(page, connector);
        let points = routing::flatten(&route, SAMPLES);
        let reach = connector.style.width / 2.0 + DROP_REACH_SCREEN / zoom;
        super::geom::hit::distance_to_polyline(at, &points) <= reach
    })
}

/// 折线上离 `point` 最近处的弧长，连同折线的总长。
fn arc_position(points: &[Point], point: Point) -> (f64, f64) {
    let mut nearest = (f64::INFINITY, 0.0);
    let mut start = 0.0;
    for pair in points.windows(2) {
        let length = pair[0].dist(pair[1]);
        let closest = closest_point_on_segment(point, pair[0], pair[1]);
        let distance = point.dist(closest);
        if distance < nearest.0 {
            nearest = (distance, start + pair[0].dist(closest));
        }
        start += length;
    }
    (nearest.1, start)
}

/// 线头处线的走向（从线里指向线外的单位向量）：取摊平的路线最末（最前）一段，跳过压成一点的采样。
/// 路线短得没有方向时返回 `None`。
fn direction_at(points: &[Point], end: bool) -> Option<Point> {
    let tip = if end { points.last() } else { points.first() }?;
    let apart = |step: &Point| step.dist(*tip) > 1e-3;
    let inner = if end {
        points.iter().rev().skip(1).find(|step| apart(step))
    } else {
        points.iter().skip(1).find(|step| apart(step))
    }?;
    let delta = tip.sub(*inner);
    let length = delta.length();
    (length > 0.0).then(|| delta.scale(1.0 / length))
}

/// 图形上最朝着 `toward` 方向的固定端口；没有（或方向为零）就按周界投影。
fn facing(added: &ShapeElement, toward: Point) -> PortRef {
    ports::port_facing(&added.base, ports::PortTable::of(added), toward)
        .map(|index| PortRef::Index { index })
        .unwrap_or(PortRef::Auto)
}

/// 图形 `added`（已经摆好位置）落在连接线 `line` 上、落点 `at`：线从图形这里断开——原来那条改成
/// 「原起点 → 图形」，再补一条「图形 → 原终点」（同线型与样式，新 id）。拐点按落点在线上的弧长位置
/// 分给前后两段，落进图形里的拐点去掉；标注跟着长的那半段走，留在原处附近。线不能断返回 `None`。
pub fn into_line(
    page: &Page,
    element: &Element,
    added: &ShapeElement,
    at: Point,
) -> Option<(ConnectorElement, ConnectorElement)> {
    let Element::Connector(line) = element else {
        return None;
    };
    if !splittable(page, element) {
        return None;
    }
    let route = render::route_of(page, line);
    let points = routing::flatten(&route, SAMPLES);
    let (first, last) = (*points.first()?, *points.last()?);
    let (here, total) = arc_position(&points, at);
    let center = Bounds::from_rect(
        added.base.x,
        added.base.y,
        added.base.width,
        added.base.height,
    )
    .center();
    let inside = element_bounds(&added.base).expand(1.0);
    let keep = |waypoint: &Point| !inside.contains_point(*waypoint);
    let split = line
        .waypoints
        .iter()
        .take_while(|waypoint| arc_position(&points, **waypoint).0 <= here + 1e-6)
        .count();

    let mut head = line.clone();
    head.waypoints = line.waypoints[..split]
        .iter()
        .copied()
        .filter(keep)
        .collect();
    head.end = Endpoint::Port {
        element_id: added.base.id.clone(),
        port: facing(added, first.sub(center)),
    };

    let mut tail = line.clone();
    tail.base.id = new_id();
    tail.waypoints = line.waypoints[split..]
        .iter()
        .copied()
        .filter(keep)
        .collect();
    tail.start = Endpoint::Port {
        element_id: added.base.id.clone(),
        port: facing(added, last.sub(center)),
    };
    if total - here > here {
        head.text = None;
    } else {
        tail.text = None;
    }
    Some((head, tail))
}

/// 悬空的线头上接一个新图形：`end` 为真是终点、否则是起点。新图形顺着线头的走向摆在前面（离线头
/// `gap`），尺寸与样式照线另一头的图形；那一头也悬空（或不是图形）就取符号的默认尺寸。线头改钉在
/// 它朝回来的那个端口上。线头钉在图形上、或这条线的这一端不能改（锁了、保护了、成组……）时返回 `None`。
pub fn at_end(
    page: &Page,
    element: &Element,
    end: bool,
    shape: ShapeKind,
    gap: f64,
) -> Option<(ShapeElement, ConnectorElement)> {
    let Element::Connector(line) = element else {
        return None;
    };
    if !end_editable(page, element, end) {
        return None;
    }
    let endpoint = if end { &line.end } else { &line.start };
    let Endpoint::Free { point } = endpoint else {
        return None;
    };
    let other = if end { &line.start } else { &line.end };
    let model = match other {
        Endpoint::Port { element_id, .. } => match ports::find_element(page, element_id) {
            Some(Element::Shape(shape)) => Some(shape),
            _ => None,
        },
        _ => None,
    };
    let route = render::route_of(page, line);
    let points = routing::flatten(&route, SAMPLES);
    let direction =
        direction_at(&points, end).unwrap_or_else(|| Point::new(if end { 1.0 } else { -1.0 }, 0.0));
    let (width, height) = model
        .map(|model| (model.base.width, model.base.height))
        .unwrap_or((shape.def().width, shape.def().height));
    let reach = width / 2.0 * direction.x.abs() + height / 2.0 * direction.y.abs();
    let center = point.add(direction.scale(gap + reach));
    let mut added = ShapeElement::new(
        center.x - width / 2.0,
        center.y - height / 2.0,
        width,
        height,
        shape,
    );
    if let Some(model) = model {
        added.style = model.style.clone();
    }
    let incoming = facing(&added, direction.scale(-1.0));
    placement::place_connected(page, &mut added, direction.y.abs() >= direction.x.abs());
    let mut line = line.clone();
    let port = Endpoint::Port {
        element_id: added.base.id.clone(),
        port: incoming,
    };
    if end {
        line.end = port;
    } else {
        line.start = port;
    }
    Some((added, line))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page() -> Page {
        Page::new("页", super::super::model::PageSize::A4_LANDSCAPE)
    }

    fn rect(page: &mut Page, x: f64, y: f64, width: f64, height: f64) -> String {
        let shape = ShapeElement::new(x, y, width, height, ShapeKind::Rectangle);
        let id = shape.base.id.clone();
        page.elements.push(Element::Shape(shape));
        id
    }

    /// 甲在左、乙在右，中间一条甲 → 乙的直角线（可带拐点与标注）。
    fn linked(page: &mut Page, waypoints: Vec<Point>, text: bool) -> Element {
        let a = rect(page, 40., 200., 80., 60.);
        let b = rect(page, 500., 200., 80., 60.);
        let mut line = ConnectorElement {
            base: super::super::model::ElementBase::new(0., 0., 0., 0.),
            connector: ConnectorKind::Orthogonal,
            start: Endpoint::Port {
                element_id: a,
                port: PortRef::Index { index: 1 },
            },
            end: Endpoint::Port {
                element_id: b,
                port: PortRef::Index { index: 3 },
            },
            waypoints,
            style: Default::default(),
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
        if text {
            line.text = Some(super::super::model::TextProps::new(
                "是",
                Default::default(),
            ));
        }
        let element = Element::Connector(line);
        page.elements.push(element.clone());
        element
    }

    fn ends(line: &ConnectorElement) -> (Endpoint, Endpoint) {
        (line.start.clone(), line.end.clone())
    }

    #[test]
    fn line_at_finds_the_topmost_line_within_reach_and_skips_what_cannot_split() {
        let mut page = page();
        let line = linked(&mut page, Vec::new(), false);
        let line_id = line.base().id.clone();
        // 直角线从甲右胶点 (120, 230) 水平走到乙左胶点 (500, 230)
        assert_eq!(
            line_at(&page, Point::new(300., 230.), 1.).map(|e| e.base().id.clone()),
            Some(line_id.clone())
        );
        // 拖动的余量是 10 屏幕像素：离线身 9 算落在上面，30 不算；缩小（0.5）时折成 20 文档单位
        assert!(line_at(&page, Point::new(300., 239.), 1.).is_some());
        assert!(line_at(&page, Point::new(300., 260.), 1.).is_none());
        assert!(line_at(&page, Point::new(300., 250.), 0.5).is_some());
        assert!(line_at(&page, Point::new(300., 251.), 0.5).is_none());
        // 图形上不算
        assert!(line_at(&page, Point::new(80., 230.), 1.).is_none());
        // 锁了就不能断
        if let Some(Element::Connector(connector)) =
            page.elements.iter_mut().find(|e| e.base().id == line_id)
        {
            connector.base.locked = true;
        }
        assert!(line_at(&page, Point::new(300., 230.), 1.).is_none());
    }

    #[test]
    fn dropping_onto_a_line_splits_it_and_hands_waypoints_to_each_half() {
        let mut page = page();
        let line = linked(
            &mut page,
            vec![
                Point::new(200., 230.),
                Point::new(200., 100.),
                Point::new(400., 100.),
                Point::new(400., 230.),
            ],
            true,
        );
        let Element::Connector(connector) = &line else {
            unreachable!()
        };
        let line_id = connector.base.id.clone();
        // 落在上沿那一段 (200,100)→(400,100) 的中点，图形 (260,70,80×60) 罩住落点、不罩任何拐点
        let added = ShapeElement::new(260., 70., 80., 60., ShapeKind::Process);
        let added_id = added.base.id.clone();
        let (head, tail) = into_line(&page, &line, &added, Point::new(300., 100.)).unwrap();
        // 原线：甲 → 图形，留落点之前的两个拐点
        assert_eq!(head.base.id, line_id);
        assert_eq!(
            head.waypoints,
            vec![Point::new(200., 230.), Point::new(200., 100.)]
        );
        let (start, end) = ends(&head);
        assert_eq!(start, connector.start);
        // 甲的胶点在图形的左下：接在图形朝左的端口上
        assert!(
            matches!(end, Endpoint::Port { element_id, port: PortRef::Index { index } } if element_id == added_id && index == 3)
        );
        // 新线：图形 → 乙，带落点之后的两个拐点
        assert_ne!(tail.base.id, line_id);
        assert_eq!(
            tail.waypoints,
            vec![Point::new(400., 100.), Point::new(400., 230.)]
        );
        let (start, end) = ends(&tail);
        // 乙的胶点在图形的右下：从图形朝右的端口出
        assert!(
            matches!(start, Endpoint::Port { element_id, port: PortRef::Index { index } } if element_id == added_id && index == 1)
        );
        assert_eq!(end, connector.end);
        // 标注跟长的那半段：落点之后更长，挪到新线上；线型样式照原线
        assert!(head.text.is_none());
        assert!(tail.text.is_some());
        assert_eq!(tail.style, connector.style);
        assert_eq!(tail.connector, connector.connector);
    }

    #[test]
    fn label_follows_the_longer_half_and_waypoints_inside_the_shape_are_dropped() {
        let mut page = page();
        let line = linked(
            &mut page,
            vec![Point::new(200., 230.), Point::new(400., 230.)],
            true,
        );
        // 落点离甲近：前半段（长 180）短，标注跟原线；拐点都在图形外，各归各段
        let added = ShapeElement::new(260., 200., 80., 60., ShapeKind::Process);
        let (head, tail) = into_line(&page, &line, &added, Point::new(300., 230.)).unwrap();
        assert!(head.text.is_none());
        assert!(tail.text.is_some());
        assert_eq!(head.waypoints, vec![Point::new(200., 230.)]);
        assert_eq!(tail.waypoints, vec![Point::new(400., 230.)]);
        // 图形罩住第一个拐点 (200,230)、落点就在它上面：这个拐点落进图形里，去掉；落点之前只剩 80，
        // 标注仍跟后半段
        let added = ShapeElement::new(160., 200., 80., 60., ShapeKind::Process);
        let (head, tail) = into_line(&page, &line, &added, Point::new(200., 230.)).unwrap();
        assert!(head.waypoints.is_empty(), "落进图形里的拐点去掉");
        assert_eq!(tail.waypoints, vec![Point::new(400., 230.)]);
        assert!(tail.text.is_some());
    }

    #[test]
    fn a_locked_or_freehand_line_is_left_alone() {
        let mut page = page();
        let line = linked(&mut page, Vec::new(), false);
        let added = ShapeElement::new(260., 200., 80., 60., ShapeKind::Process);
        let mut locked = line.clone();
        if let Element::Connector(connector) = &mut locked {
            connector.base.locked = true;
        }
        assert!(into_line(&page, &locked, &added, Point::new(300., 230.)).is_none());
        let mut freehand = line.clone();
        if let Element::Connector(connector) = &mut freehand {
            connector.connector = ConnectorKind::Freehand;
        }
        assert!(into_line(&page, &freehand, &added, Point::new(300., 230.)).is_none());
    }

    #[test]
    fn attaching_at_a_dangling_end_puts_a_shape_ahead_of_the_tip_and_binds_the_end() {
        let mut page = page();
        rect(&mut page, 40., 200., 100., 50.);
        let Element::Shape(model) = page.elements.pop().unwrap() else {
            unreachable!()
        };
        let mut styled = model.clone();
        styled.style.fill.color = Some("#123456".into());
        page.elements.push(Element::Shape(styled.clone()));
        let mut line = ConnectorElement {
            base: super::super::model::ElementBase::new(0., 0., 0., 0.),
            connector: ConnectorKind::Straight,
            start: Endpoint::Port {
                element_id: model.base.id.clone(),
                port: PortRef::Index { index: 1 },
            },
            end: Endpoint::Free {
                point: Point::new(300., 225.),
            },
            waypoints: Vec::new(),
            style: Default::default(),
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
        line.waypoints = vec![Point::new(300., 225.)];
        let element = Element::Connector(line.clone());
        page.elements.push(element.clone());
        // 线从 (140, 225) 朝右走到线头 (300, 225)：新图形与另一头同尺寸（100×50）、同一样式，离线头 40
        let (added, bound) = at_end(&page, &element, true, ShapeKind::Process, 40.).unwrap();
        assert_eq!((added.base.width, added.base.height), (100., 50.));
        assert_eq!(added.base.x, 340.);
        assert_eq!(added.base.y, 200.);
        assert_eq!(added.shape, ShapeKind::Process);
        assert_eq!(added.style, styled.style, "样式照另一头的图形");
        let (_, end) = ends(&bound);
        assert!(
            matches!(end, Endpoint::Port { element_id, port: PortRef::Index { index } } if element_id == added.base.id && index == 3)
        );
        assert_eq!(bound.start, line.start);
        // 没有另一头的图形可照：取符号的默认尺寸
        let mut orphan = line.clone();
        orphan.start = Endpoint::Free {
            point: Point::new(200., 225.),
        };
        orphan.waypoints = Vec::new();
        let (added, _) = at_end(
            &page,
            &Element::Connector(orphan),
            true,
            ShapeKind::Process,
            40.,
        )
        .unwrap();
        assert_eq!(
            (added.base.width, added.base.height),
            (
                ShapeKind::Process.def().width,
                ShapeKind::Process.def().height
            )
        );
    }

    #[test]
    fn a_bound_or_protected_end_is_not_attached() {
        let mut page = page();
        let a = rect(&mut page, 40., 200., 100., 50.);
        let b = rect(&mut page, 400., 200., 100., 50.);
        let mut line = ConnectorElement {
            base: super::super::model::ElementBase::new(0., 0., 0., 0.),
            connector: ConnectorKind::Straight,
            start: Endpoint::Port {
                element_id: a,
                port: PortRef::Index { index: 1 },
            },
            end: Endpoint::Port {
                element_id: b,
                port: PortRef::Index { index: 3 },
            },
            waypoints: Vec::new(),
            style: Default::default(),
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
        // 钉在图形上的端点：不接
        assert!(at_end(
            &page,
            &Element::Connector(line.clone()),
            true,
            ShapeKind::Process,
            40.
        )
        .is_none());
        // 悬空但终点受保护：不接
        line.end = Endpoint::Free {
            point: Point::new(300., 225.),
        };
        let mut protection = super::super::protection::Protection::default();
        protection.set(ProtectionAspect::End, true);
        line.base.protection = protection;
        assert!(at_end(
            &page,
            &Element::Connector(line.clone()),
            true,
            ShapeKind::Process,
            40.
        )
        .is_none());
        // 起点没受保护：起点照常能接（它钉在图形上，所以仍不接——换成悬空就接得上）
        line.start = Endpoint::Free {
            point: Point::new(60., 225.),
        };
        assert!(at_end(
            &page,
            &Element::Connector(line),
            false,
            ShapeKind::Process,
            40.
        )
        .is_some());
    }
}
