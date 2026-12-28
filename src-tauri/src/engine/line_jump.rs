//! 跳线样式：直角连接线与别的连接线交叉处的「跨线」记号。
//!
//! 页面设置决定画不画、画哪一种（[`Page::line_jump`]）：`None` 不画。只有**自动布线的直角折线**
//! 会在交叉处画记号——直角线、没有用户拐点、不是自环；路线是用户定下来的线（拖过拐点）、
//! 直线与曲线自己都不画。被跨的那一条可以是页面上任何一条折线连接线（直线、带拐点的线、
//! 自环都算），曲线不参与求交。
//!
//! 规则：
//! - **真正的交叉才算**：交点严格落在两条线段的内部。共端点、相接（T 形）、重合段、相切都不算。
//! - **一处交叉只画一次**：相距不到 [`SAME_CROSSING`] 的交叉点算同一处，归给经过这里、又画得下
//!   记号的线里符合页面方向或先后规则的那一条，经过这里的其余线不画。
//! - **画不下就不画**：交叉点离这条线段的任一端不到 [`JUMP_SIZE`]（记号伸不开）时，这条线不认领它。
//! - **记号的样子**：弧是朝这条线行进方向**左侧**鼓起的半圆，半径 [`JUMP_SIZE`]；断口是交叉点
//!   两侧各让开 [`JUMP_SIZE`]。同一条线段上挨得很近的几处交叉（记号会叠在一起）并成一个较宽的
//!   记号：弧是沿线拉长的半椭圆（高度仍是 [`JUMP_SIZE`]），断口是连成一段的缺口。
//!
//! 画出来的线（含记号）是描边命中与连接线标注位置的依据；选中框、框选、吸附仍按不带记号的
//! 路线算（记号最多探出路线 [`JUMP_SIZE`]）。
//!
//! 开销：整页每次渲染求一次交叉（[`PageJumps::of`]）。先按路线的外接框粗筛，只对框相交的
//! 两条线逐段求交；求交叉得把全页的连接线都布出来，渲染连接线时就复用这一份路线。

use std::cell::RefCell;
use std::collections::HashMap;

use super::geom::hit;
use super::geom::{Bounds, Point};
use super::label_place::segment_hits_rect;
use super::layers;
use super::model::{
    ConnectorElement, ConnectorKind, Element, Endpoint, JumpRule, LineJumpStyle, LineStyle, Page,
};
use super::render;
use super::routing::{self, Route};
use super::shapes::num;

/// 记号的尺寸（pt）：弧的半径；断口在交叉点每一侧让开的距离。
pub const JUMP_SIZE: f64 = 4.0;
/// 两处交叉点相距不到这么多（pt）算同一处：一处只画一个记号。
pub(super) const SAME_CROSSING: f64 = 0.5;
/// 弧摊平成折线时的段数（命中与标注位置按它算）。
const ARC_CHORDS: usize = 12;

/// 整页的跨线记号：渲染一页前求一次（[`PageJumps::of`]），页面上每条连接线各取自己的。
pub struct PageJumps {
    pub(super) index: Option<std::sync::Arc<render::RouteIndex>>,
    /// 页面的跳线样式；`None`（不画）时什么都不求。
    style: Option<LineJumpStyle>,
    /// 页面上每条连接线的路线（按元素 id）。求交叉得把全页的线都布出来，渲染连接线时就复用
    /// 这一份、不再各布一遍；没开跳线时只保存自动选边的预览路线。
    routes: HashMap<String, Route>,
    /// 要画记号的连接线（按元素 id）与它的记号。
    marks: HashMap<String, Vec<Span>>,
    /// 标注找空位用：页面上每条连接线摊平后的折线与包围盒（按元素 id，第一次问到才布、算一次）。
    lines: RefCell<HashMap<String, (Bounds, Vec<Point>)>>,
    /// 已经落位的标注块（按连接线 id，文档坐标）：同一轮渲染里后面的标注躲开它们。
    labels: RefCell<HashMap<String, Bounds>>,
}

/// 一条线段上让给记号的区间：从 `from` 到 `to`，是沿这条线段量出来的距离（pt）。
#[derive(Debug, Clone, Copy, PartialEq)]
struct Span {
    segment: usize,
    from: f64,
    to: f64,
}

/// 页面上一条折线连接线（求交时的样子）。
struct Polyline<'a> {
    /// 元素在页面里的下标：绘制顺序，越大的层级越高。
    index: usize,
    id: &'a str,
    points: &'a [Point],
    bounds: Bounds,
    /// 这条线会不会在交叉处画记号（自动布线的直角折线）。
    jumpable: bool,
}

/// 一处真正的交叉：在哪个点上、落在哪条线（元素下标）的哪一条线段上、离这条线段的起点多远。
struct Crossing {
    point: Point,
    owner: usize,
    segment: usize,
    along: f64,
}

impl PageJumps {
    /// 求整页的交叉。页面没开跳线样式时是空的；开了就把全页的连接线布出来，能画记号的线
    /// 逐条与别的折线求交（先按外接框粗筛）。
    pub fn of(page: &Page) -> Self {
        let index = page.line_jump.and_then(|_| render::RouteIndex::build(page));
        Self::build(page, index.map(std::sync::Arc::new), None, HashMap::new())
    }
    pub(super) fn batch(
        page: &Page,
        preview: Option<(&super::flow_routing::Preview, &[Element])>,
    ) -> Self {
        let index = render::RouteIndex::build(page).map(std::sync::Arc::new);
        let routes = preview
            .map(|(plan, before)| plan.routes(page, before, index.as_deref()))
            .unwrap_or_default();
        Self::build(page, index, None, routes)
    }
    pub(super) fn subset(
        page: &Page,
        index: std::sync::Arc<render::RouteIndex>,
        routes: Vec<(usize, Route)>,
    ) -> Self {
        Self::build(page, Some(index), Some(routes), HashMap::new())
    }
    fn build(
        page: &Page,
        index: Option<std::sync::Arc<render::RouteIndex>>,
        subset: Option<Vec<(usize, Route)>>,
        mut preview: HashMap<usize, Route>,
    ) -> Self {
        let fresh = || (RefCell::new(HashMap::new()), RefCell::new(HashMap::new()));
        let Some(style) = page.line_jump else {
            let (lines, labels) = fresh();
            return Self {
                index,
                style: None,
                routes: preview
                    .into_iter()
                    .chain(subset.into_iter().flatten())
                    .map(|(i, r)| (page.elements[i].base().id.clone(), r))
                    .collect(),
                marks: HashMap::new(),
                lines,
                labels,
            };
        };
        // 保留页面真实下标来决定跨线归属。手势帧只访问变化集合，复用查询相交邻居时算出的路线。
        let routes = subset.unwrap_or_else(|| {
            page.elements
                .iter()
                .enumerate()
                .filter_map(|(slot, e)| {
                    let Element::Connector(c) = e else {
                        return None;
                    };
                    Some((
                        slot,
                        preview
                            .remove(&slot)
                            .unwrap_or_else(|| render::indexed_route(page, c, index.as_deref())),
                    ))
                })
                .collect()
        });
        let polylines: Vec<Polyline<'_>> = routes
            .iter()
            .filter_map(|&(index, ref route)| {
                let Element::Connector(connector) = &page.elements[index] else {
                    return None;
                };
                let Route::Polyline(points) = route else {
                    return None;
                };
                Some(Polyline {
                    index,
                    id: connector.base.id.as_str(),
                    points,
                    bounds: Bounds::from_points(points.iter().copied())?,
                    jumpable: jumpable(connector),
                })
            })
            .collect();
        let marks = {
            let rule = page.setup.as_ref().map(|s| s.rule);
            let spans = spans_by_owner(crossings_of(&polylines, rule), page, rule);
            polylines
                .iter()
                .filter_map(|line| {
                    spans
                        .get(&line.index)
                        .map(|spans| (line.id.to_string(), spans.clone()))
                })
                .collect()
        };
        let routes = routes
            .into_iter()
            .map(|(slot, route)| (page.elements[slot].base().id.clone(), route))
            .collect();
        let (lines, labels) = fresh();
        Self {
            index,
            style: Some(style),
            routes,
            marks,
            lines,
            labels,
        }
    }

    /// 有没有别的连接线（`skip` 以外、没藏在层里）穿过 `area`：别的线的标注块不让再压在别的线上。
    /// 每条线的折线按 id 记住，同一轮渲染里只摊平一次；包围盒不相交的线不逐段判。
    pub fn line_blocked(&self, page: &Page, skip: &str, area: Bounds) -> bool {
        for element in &page.elements {
            let Element::Connector(other) = element else {
                continue;
            };
            if other.base.id == skip || layers::is_hidden(page, element) {
                continue;
            }
            let route = self.routes.get(other.base.id.as_str()).cloned();
            let mut lines = self.lines.borrow_mut();
            let line = lines.entry(other.base.id.clone()).or_insert_with(|| {
                let route = route
                    .unwrap_or_else(|| render::indexed_route(page, other, self.index.as_deref()));
                let points = routing::flatten(&route, ARC_CHORDS);
                let bounds = Bounds::from_points(points.iter().copied())
                    .unwrap_or_else(|| Bounds::from_rect(0.0, 0.0, 0.0, 0.0));
                (bounds, points)
            });
            if line.0.intersects(area)
                && line
                    .1
                    .windows(2)
                    .any(|pair| segment_hits_rect(pair[0], pair[1], area))
            {
                return true;
            }
        }
        false
    }

    /// 这一轮渲染里已经落位的标注块（文档坐标）。
    pub fn labels(&self) -> Vec<Bounds> {
        self.labels.borrow().values().copied().collect()
    }

    /// 记下一个落位的标注块：后面渲染的标注找空位时躲开它。
    pub fn place_label(&self, id: &str, block: Bounds) {
        self.labels.borrow_mut().insert(id.to_string(), block);
    }

    /// 这条连接线的路线：开了跳线样式时，全页的路线在上面求交叉时已经布好，直接复用。
    pub fn route_of(&self, page: &Page, connector: &ConnectorElement) -> Route {
        self.routes
            .get(connector.base.id.as_str())
            .cloned()
            .unwrap_or_else(|| render::indexed_route(page, connector, self.index.as_deref()))
    }

    /// 这条连接线画出来的样子：有记号的直角折线把记号并进路线，其余就是路线本身。
    pub fn drawn<'a>(&'a self, connector: &ConnectorElement, route: &'a Route) -> Drawn<'a> {
        let Some(spans) = self.marks.get(connector.base.id.as_str()) else {
            return Drawn::Plain(route);
        };
        match route {
            Route::Polyline(points) => Drawn::Jumped(JumpedLine::build(
                points,
                spans,
                self.style.unwrap_or(LineJumpStyle::Arc),
            )),
            Route::Cubic(_) => Drawn::Plain(route),
        }
    }
}

/// 这条连接线会不会在交叉处画记号：只有自动布线的直角折线——直角线、没有用户拐点（路线是
/// 用户定下来的）、不是两头钉在同一个元素上的自环。
fn jumpable(connector: &ConnectorElement) -> bool {
    connector.connector == ConnectorKind::Orthogonal
        && connector.waypoints.is_empty()
        && !matches!(
            (&connector.start, &connector.end),
            (
                Endpoint::Port { element_id: a, .. },
                Endpoint::Port { element_id: b, .. }
            ) if a == b
        )
}

/// 能画记号的线与页面上别的折线的真正交叉（先按外接框粗筛）。交叉点离这条线段的任一端不到
/// [`JUMP_SIZE`] 时画不下记号，这条线不认领它。
fn crossings_of(polylines: &[Polyline<'_>], rule: Option<JumpRule>) -> Vec<Crossing> {
    let tree = super::geom::spatial::BoxIndex::new(
        polylines
            .iter()
            .enumerate()
            .map(|(i, l)| (i, l.bounds))
            .collect(),
    );
    let mut crossings = Vec::new();
    for line in polylines.iter().filter(|line| line.jumpable) {
        for (segment, pair) in line.points.windows(2).enumerate() {
            let (a, b) = (pair[0], pair[1]);
            let horizontal = (a.y - b.y).abs() < 1e-8;
            if matches!(rule, Some(JumpRule::Horizontal)) && !horizontal
                || matches!(rule, Some(JumpRule::Vertical)) && horizontal
            {
                continue;
            }
            let length = a.dist(b);
            let window = Bounds::from_points([a, b]).unwrap();
            for (other_id, _) in tree.query(window) {
                let other = &polylines[other_id];
                // 粗筛：外接框不相交的两条线不可能有交叉
                if other.index == line.index || !line.bounds.intersects(other.bounds) {
                    continue;
                }
                for pair in other.points.windows(2) {
                    // 平行、共线、只是端点相触都返回 `None`：只要真正穿过去的交点
                    let Some(point) = hit::segment_intersection(a, b, pair[0], pair[1]) else {
                        continue;
                    };
                    let along = a.dist(point);
                    if along + 1e-9 >= JUMP_SIZE && length - along + 1e-9 >= JUMP_SIZE {
                        crossings.push(Crossing {
                            point,
                            owner: line.index,
                            segment,
                            along,
                        });
                    }
                }
            }
        }
    }
    crossings
}

/// 一处交叉只画一次：相距不到 [`SAME_CROSSING`] 的交叉点算同一处，归给经过这里、能画记号的线里
/// 符合页面跳线逻辑的那条。返回每条归属线（元素下标）上的记号区间。
fn spans_by_owner(
    crossings: Vec<Crossing>,
    page: &Page,
    rule: Option<JumpRule>,
) -> HashMap<usize, Vec<Span>> {
    let rank = |index: usize| match (&page.elements[index], rule) {
        (Element::Connector(c), Some(JumpRule::Earlier | JumpRule::Later)) => (c.added, index),
        _ => (None, index),
    };
    // 同一处交叉：代表点与它目前的归属（下标是这一处的编号）
    let mut groups: Vec<(Point, usize)> = Vec::new();
    let mut group_of = Vec::with_capacity(crossings.len());
    let mut cells: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    for crossing in &crossings {
        // 相邻九格内寻找最早出现的代表点，跨格同一交点仍只认领一次。
        let cell = |v: f64| (v / SAME_CROSSING).floor() as i64;
        let (x, y) = (cell(crossing.point.x), cell(crossing.point.y));
        let mut matched = None;
        for dx in -1..=1 {
            for dy in -1..=1 {
                if let Some(ids) = cells.get(&(x.saturating_add(dx), y.saturating_add(dy))) {
                    for &id in ids {
                        if groups[id].0.dist(crossing.point) <= SAME_CROSSING {
                            matched = Some(matched.map_or(id, |old: usize| old.min(id)));
                            break;
                        }
                    }
                }
            }
        }
        let group = match matched {
            Some(group) => {
                let owner = &mut groups[group].1;
                let earlier = matches!(rule, Some(JumpRule::Earlier));
                if (rank(crossing.owner) < rank(*owner)) == earlier {
                    *owner = crossing.owner;
                }
                group
            }
            None => {
                cells.entry((x, y)).or_default().push(groups.len());
                groups.push((crossing.point, crossing.owner));
                groups.len() - 1
            }
        };
        group_of.push(group);
    }
    let mut spans: HashMap<usize, Vec<Span>> = HashMap::new();
    for (crossing, group) in crossings.into_iter().zip(group_of) {
        // 这处交叉归别的线画
        if groups[group].1 != crossing.owner {
            continue;
        }
        spans.entry(crossing.owner).or_default().push(Span {
            segment: crossing.segment,
            from: crossing.along - JUMP_SIZE,
            to: crossing.along + JUMP_SIZE,
        });
    }
    for spans in spans.values_mut() {
        merge_spans(spans);
    }
    spans
}

/// 同一条线段上挨着的记号（后一个还没开始、前一个就还没结束——画出来会叠在一起）并成一个。
fn merge_spans(spans: &mut Vec<Span>) {
    spans.sort_by(|a, b| a.segment.cmp(&b.segment).then(a.from.total_cmp(&b.from)));
    let mut merged: Vec<Span> = Vec::with_capacity(spans.len());
    for span in spans.drain(..) {
        match merged.last_mut() {
            Some(last) if last.segment == span.segment && span.from <= last.to => {
                last.to = last.to.max(span.to);
            }
            _ => merged.push(span),
        }
    }
    *spans = merged;
}

/// 连接线的描边命中，把跨线记号（弧 / 断口）一并算进去：按画出来的线判。
/// 页面没开跳线样式、这条线不画记号、或它在交叉处没有记号时返回 `None`——调用方照旧按路线判。
pub fn hit_drawn(
    page: &Page,
    connector: &ConnectorElement,
    route: &Route,
    point: Point,
    tolerance: f64,
) -> Option<bool> {
    if connector.style.corner_radius.is_some()
        && matches!(route,Route::Polyline(points) if points.len()>2)
    {
        use super::shapes::path::{flatten_subpaths, parse};
        if !render::route_bounds(route)
            .expand(tolerance + JUMP_SIZE)
            .contains_point(point)
        {
            return Some(false);
        }
        let jumps = PageJumps::of(page);
        let (line, marker) = jumps
            .drawn(connector, route)
            .paths(Point::ZERO, &connector.style);
        let hits = |d: &str| {
            flatten_subpaths(&parse(d)).iter().any(|sub| {
                sub.segments()
                    .any(|(a, b)| hit::distance_to_segment(point, a, b) <= tolerance)
            })
        };
        return Some(hits(&line) || marker.as_deref().is_some_and(hits));
    }
    page.line_jump?;
    if !jumpable(connector) {
        return None;
    }
    // 记号最多探出路线 JUMP_SIZE：点离路线的包围盒（外扩这么多）更远，就碰不到画出来的线，
    // 也就不必求整页的交叉
    let near = render::route_bounds(route).expand(tolerance + JUMP_SIZE);
    if !near.contains_point(point) {
        return Some(false);
    }
    match PageJumps::of(page).drawn(connector, route) {
        Drawn::Jumped(line) => Some(line.hit(point, tolerance)),
        Drawn::Plain(_) => None,
    }
}

/// 画出来的连接线：路线本身，或带跨线记号的直角折线。
#[derive(Debug)]
pub enum Drawn<'a> {
    Plain(&'a Route),
    Jumped(JumpedLine),
}

impl Drawn<'_> {
    /// 描边路径与填充标记路径（箭头），都是减去 `origin` 的局部坐标。
    pub fn paths(&self, origin: Point, style: &LineStyle) -> (String, Option<String>) {
        match self {
            Self::Plain(route) => render::route_paths(route, origin, style),
            Self::Jumped(line) => line.paths(origin, style),
        }
    }

    /// 连接线标注的锚点：画出来的这条线的弧长中点，以及它底下那条直线是不是竖着的。
    pub fn label_anchor(&self, samples: usize) -> Option<(Point, bool)> {
        match self {
            Self::Plain(route) => routing::polyline_midpoint(&routing::flatten(route, samples)),
            Self::Jumped(line) => line.midpoint(),
        }
    }
}

/// 带跨线记号的直角折线：断口把它分成几段，每段是首尾相接的直线与弧。
#[derive(Debug, Clone, PartialEq)]
pub struct JumpedLine {
    /// 每一段（断口之间）的笔画；弧形跨线只有一段。
    subpaths: Vec<Vec<Piece>>,
    dots: Vec<Point>,
    /// 两端的箭头：箭尖与朝外方向（文档坐标），照路线的头两个 / 末两个点算，与记号无关。
    begin: (Point, Point),
    end: (Point, Point),
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Piece {
    Line {
        from: Point,
        to: Point,
    },
    /// 跨线：从 `from` 沿这条线到 `to`，中间朝行进方向的左侧鼓起一个半椭圆——沿线方向的
    /// 半径 `along`、鼓起的高度 `bulge`（单处交叉时两者都是 [`JUMP_SIZE`]，是半圆）。
    Arc {
        from: Point,
        to: Point,
        along: f64,
        bulge: f64,
    },
}

impl JumpedLine {
    /// 把记号并进直角折线：`spans` 是每条线段上让给记号的区间（按线段、起点排好）。
    fn build(points: &[Point], spans: &[Span], style: LineJumpStyle) -> Self {
        let mut subpaths: Vec<Vec<Piece>> = vec![Vec::new()];
        let mut dots = Vec::new();
        let mut pending = spans.iter().peekable();
        for (index, pair) in points.windows(2).enumerate() {
            let (a, b) = (pair[0], pair[1]);
            let at = |distance: f64| a.lerp(b, (distance / a.dist(b)).clamp(0.0, 1.0));
            let mut cursor = a;
            while let Some(span) = pending.next_if(|span| span.segment == index) {
                let (from, to) = (at(span.from), at(span.to));
                push_line(&mut subpaths, cursor, from);
                match style {
                    LineJumpStyle::Arc => {
                        // 挨得近的几处交叉并成了一个较宽的记号：沿线拉长，高度不变
                        let half = (span.to - span.from) / 2.0;
                        subpaths.last_mut().expect("至少有一段").push(Piece::Arc {
                            from,
                            to,
                            along: half,
                            bulge: half.min(JUMP_SIZE),
                        });
                    }
                    // 断口：线在这里断开，后面的线另起一段
                    LineJumpStyle::Gap => subpaths.push(Vec::new()),
                    LineJumpStyle::Dot => {
                        dots.push(from.lerp(to, 0.5));
                        push_line(&mut subpaths, from, to);
                    }
                    LineJumpStyle::Square | LineJumpStyle::TwoSide | LineJumpStyle::ThreeSide => {
                        let direction = unit(from, to);
                        let lift = Point::new(direction.y, -direction.x).scale(JUMP_SIZE);
                        let inset = match style {
                            LineJumpStyle::Square => 0.0,
                            LineJumpStyle::TwoSide => 0.5,
                            _ => 0.25,
                        };
                        let left = from.lerp(to, inset).add(lift);
                        let right = from.lerp(to, 1.0 - inset).add(lift);
                        push_line(&mut subpaths, from, left);
                        push_line(&mut subpaths, left, right);
                        push_line(&mut subpaths, right, to);
                    }
                }
                cursor = to;
            }
            push_line(&mut subpaths, cursor, b);
        }
        subpaths.retain(|pieces| !pieces.is_empty());
        let (first, last) = (points[0], points[points.len() - 1]);
        Self {
            subpaths,
            dots,
            begin: (first, unit(points[1], first)),
            end: (last, unit(points[points.len() - 2], last)),
        }
    }

    /// 描边路径（断口处另起一段）与填充标记路径（箭头），都是减去 `origin` 的局部坐标。
    fn paths(&self, origin: Point, style: &LineStyle) -> (String, Option<String>) {
        let local =
            |point: Point| format!("{} {}", num(point.x - origin.x), num(point.y - origin.y));
        let mut line = String::new();
        let mut sizes = render::arrow_sizes(style);
        for (i, pieces) in self.subpaths.iter().enumerate() {
            if !line.is_empty() {
                line.push(' ');
            }
            line.push('M');
            let mut start = pieces[0].start();
            if i == 0 {
                start =
                    render::trim_marker(style.begin_arrow, &mut sizes[0], start, pieces[0].end());
            }
            line.push_str(&local(start));
            for (j, &piece) in pieces.iter().enumerate() {
                let mut output = piece;
                if i + 1 == self.subpaths.len() && j + 1 == pieces.len() {
                    if let Piece::Line { from, to } = piece {
                        output = Piece::Line {
                            from,
                            to: render::trim_marker(style.end_arrow, &mut sizes[1], to, from),
                        };
                    }
                }
                output.write(&mut line, origin);
            }
        }
        if let Some(r) = style.corner_radius {
            line = super::shapes::path::round_corners(&line, r);
        }
        let mut marker = String::new();
        render::append_arrows(
            &mut line,
            &mut marker,
            (style.begin_arrow, self.begin.0.sub(origin), self.begin.1),
            (style.end_arrow, self.end.0.sub(origin), self.end.1),
            sizes,
        );
        for dot in &self.dots {
            let offset = Point::new(JUMP_SIZE, 0.0);
            let left = local(dot.sub(offset));
            let right = local(dot.add(offset));
            let r = num(JUMP_SIZE);
            marker.push_str(&format!(
                " M{left} A{r} {r} 0 1 0 {right} A{r} {r} 0 1 0 {left} Z"
            ));
        }
        let marker = (!marker.is_empty()).then_some(marker);
        (line, marker)
    }

    /// 弧长中点（标注的锚点），以及它底下那条直线是不是竖着的。
    fn midpoint(&self) -> Option<(Point, bool)> {
        let pieces: Vec<Piece> = self.subpaths.iter().flatten().copied().collect();
        let total: f64 = pieces.iter().map(|piece| piece.length()).sum();
        if total <= 0.0 {
            return pieces.first().map(|piece| (piece.start(), false));
        }
        let half = total / 2.0;
        let mut walked = 0.0;
        for piece in pieces {
            let length = piece.length();
            if walked + length < half {
                walked += length;
                continue;
            }
            // 中点落在这笔墨迹里：沿着它摊平的弦按弧长取点
            let mut previous = piece.start();
            let mut at = 0.0;
            for point in piece.flat() {
                let step = previous.dist(point);
                if at + step >= half - walked {
                    let t = if step > 0.0 {
                        (half - walked - at) / step
                    } else {
                        0.0
                    };
                    return Some((previous.lerp(point, t.clamp(0.0, 1.0)), piece.vertical()));
                }
                at += step;
                previous = point;
            }
            return Some((previous, piece.vertical()));
        }
        None
    }

    /// 描边命中：点到任意一段画出来的线（弧按弦近似）不超过 `tolerance`。断口里没有线，点不中。
    fn hit(&self, point: Point, tolerance: f64) -> bool {
        self.dots
            .iter()
            .any(|center| center.dist(point) <= JUMP_SIZE + tolerance)
            || self.subpaths.iter().any(|pieces| {
                let mut points = vec![pieces[0].start()];
                points.extend(pieces.iter().flat_map(|piece| piece.flat()));
                hit::distance_to_polyline(point, &points) <= tolerance
            })
    }
}

/// 往当前这一段（断口之后另起的那一段）的末尾接一条直线；长度可以忽略的不画。
fn push_line(subpaths: &mut [Vec<Piece>], from: Point, to: Point) {
    if from.dist(to) > 1e-6 {
        subpaths
            .last_mut()
            .expect("至少有一段")
            .push(Piece::Line { from, to });
    }
}

/// 单位方向（a → b）；两点重合时退化为指向右。
fn unit(a: Point, b: Point) -> Point {
    let delta = b.sub(a);
    let length = delta.length();
    if length <= f64::EPSILON {
        Point::new(1.0, 0.0)
    } else {
        delta.scale(1.0 / length)
    }
}

impl Piece {
    fn start(self) -> Point {
        match self {
            Self::Line { from, .. } | Self::Arc { from, .. } => from,
        }
    }

    fn end(self) -> Point {
        match self {
            Self::Line { to, .. } | Self::Arc { to, .. } => to,
        }
    }

    /// 摊平：这一笔终点之前的点（不含起点）。弧按 [`ARC_CHORDS`] 段弦近似，直线只有终点。
    fn flat(self) -> Vec<Point> {
        let Self::Arc {
            from,
            to,
            along,
            bulge,
        } = self
        else {
            return vec![self.end()];
        };
        // 半椭圆：圆心在弦的中点；θ 从 0 到 π，从起点经左侧的顶点转到终点
        let direction = unit(from, to);
        let left = Point::new(direction.y, -direction.x);
        let center = from.lerp(to, 0.5);
        (1..=ARC_CHORDS)
            .map(|step| {
                let theta = std::f64::consts::PI * step as f64 / ARC_CHORDS as f64;
                center
                    .sub(direction.scale(along * theta.cos()))
                    .add(left.scale(bulge * theta.sin()))
            })
            .collect()
    }

    /// 画出来的长度（pt）：弧按弦长之和算。
    fn length(self) -> f64 {
        let mut previous = self.start();
        self.flat()
            .into_iter()
            .map(|point| {
                let step = previous.dist(point);
                previous = point;
                step
            })
            .sum()
    }

    /// 底下那条直线是不是竖着的（标注排在它的右侧）。
    fn vertical(self) -> bool {
        let (from, to) = (self.start(), self.end());
        (to.x - from.x).abs() < (to.y - from.y).abs()
    }

    fn write(self, out: &mut String, origin: Point) {
        let end = self.end();
        let (x, y) = (num(end.x - origin.x), num(end.y - origin.y));
        let Self::Arc {
            from,
            to,
            along,
            bulge,
        } = self
        else {
            out.push_str(&format!(" L{x} {y}"));
            return;
        };
        // 椭圆的两条轴与弦对齐：横着的弦沿线是 rx、鼓起是 ry，竖着的弦对调。sweep 取 1：
        // 从起点顺时针（屏幕坐标）转到终点，正好从行进方向的左侧绕过去
        let horizontal = (to.x - from.x).abs() >= (to.y - from.y).abs();
        let (rx, ry) = if horizontal {
            (along, bulge)
        } else {
            (bulge, along)
        };
        out.push_str(&format!(" A{} {} 0 0 1 {x} {y}", num(rx), num(ry)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{ElementBase, LineStyle, PageSize, ShapeElement};
    use crate::engine::render;
    use crate::engine::text::FakeMeasurer;

    /// 自由端的直角连接线。
    fn orthogonal(id: &str, start: (f64, f64), end: (f64, f64)) -> Element {
        connector(id, ConnectorKind::Orthogonal, start, end, Vec::new())
    }

    fn connector(
        id: &str,
        kind: ConnectorKind,
        start: (f64, f64),
        end: (f64, f64),
        waypoints: Vec<Point>,
    ) -> Element {
        let mut element = Element::Connector(ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: kind,
            start: Endpoint::Free {
                point: Point::new(start.0, start.1),
            },
            end: Endpoint::Free {
                point: Point::new(end.0, end.1),
            },
            waypoints,
            style: LineStyle::default(),
            text: None,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        });
        if let Element::Connector(connector) = &mut element {
            connector.base.id = id.to_string();
        }
        element
    }

    fn page_with(style: Option<LineJumpStyle>, elements: Vec<Element>) -> Page {
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.line_jump = style;
        page.elements = elements;
        page
    }

    /// 后画的竖线 (100,0)→(100,200) 与先画的横线 (0,50)→(200,50) 十字交叉在 (100,50)。
    fn crossed(style: Option<LineJumpStyle>) -> Page {
        page_with(
            style,
            vec![
                orthogonal("h", (0.0, 50.0), (200.0, 50.0)),
                orthogonal("v", (100.0, 0.0), (100.0, 200.0)),
            ],
        )
    }

    fn item_of(page: &Page, id: &str) -> crate::engine::render::RenderItem {
        render::render_page(
            page,
            &FakeMeasurer,
            &crate::engine::placeholders::TextEnv::bare(),
        )
        .into_iter()
        .find(|item| item.id == id)
        .expect("渲染项")
    }

    fn connector_of<'a>(page: &'a Page, id: &str) -> &'a ConnectorElement {
        page.elements
            .iter()
            .find_map(|element| match element {
                Element::Connector(connector) if connector.base.id == id => Some(connector),
                _ => None,
            })
            .expect("连接线")
    }

    /// 跳线记号参与命中：按画出来的线判。
    fn hits(page: &Page, id: &str, point: Point) -> Option<bool> {
        let connector = connector_of(page, id);
        let route = render::route_of(page, connector);
        hit_drawn(page, connector, &route, point, 3.0)
    }

    #[test]
    fn rounded_elbow_keeps_arrow_and_hits_only_the_arc() {
        let mut edge = connector(
            "bend",
            ConnectorKind::Straight,
            (0., 0.),
            (100., 100.),
            vec![Point::new(100., 0.)],
        );
        let Element::Connector(c) = &mut edge else {
            unreachable!()
        };
        c.style.corner_radius = Some(30.);
        let page = page_with(None, vec![edge]);
        let item = item_of(&page, "bend");
        assert!(item.path.as_ref().unwrap().contains('A'), "{:?}", item.path);
        assert_eq!(hits(&page, "bend", Point::new(100., 0.)), Some(false));
        assert_eq!(hits(&page, "bend", Point::new(91.2, 8.8)), Some(true));
        let mut sharp = page.clone();
        if let Element::Connector(c) = &mut sharp.elements[0] {
            c.style.corner_radius = None;
        }
        assert_eq!(item.marker_path, item_of(&sharp, "bend").marker_path);
    }

    #[test]
    fn jump_rules_follow_segments_and_creation_even_after_reorder() {
        let mut page = crossed(Some(LineJumpStyle::Arc));
        for (i, line) in page.elements.iter_mut().enumerate() {
            if let Element::Connector(c) = line {
                c.added = Some(i as u32 + 1);
            }
        }
        page.elements.reverse();
        for (rule, owner) in [
            (JumpRule::Earlier, "h"),
            (JumpRule::Later, "v"),
            (JumpRule::Horizontal, "h"),
            (JumpRule::Vertical, "v"),
        ] {
            page.setup = Some(crate::engine::model::PageSetup {
                scale: 1,
                rule,
                paper: None,
            });
            for id in ["h", "v"] {
                assert_eq!(
                    item_of(&page, id).path.unwrap().contains(" A4 4"),
                    id == owner
                );
            }
        }
    }

    #[test]
    fn polygon_jumps_and_dot_have_distinct_ink_and_hit_targets() {
        for (style, segments) in [
            (LineJumpStyle::TwoSide, 4),
            (LineJumpStyle::ThreeSide, 5),
            (LineJumpStyle::Square, 5),
        ] {
            let page = crossed(Some(style));
            let path = item_of(&page, "v").path.unwrap();
            assert_eq!(path.matches(" L").count(), segments);
            assert_eq!(hits(&page, "v", Point::new(104.0, 50.0)), Some(true));
            assert_eq!(path.contains("L4 46"), style == LineJumpStyle::Square);
        }
        let page = crossed(Some(LineJumpStyle::Dot));
        assert!(item_of(&page, "v").marker_path.unwrap().contains("A4 4"));
        assert_eq!(hits(&page, "v", Point::new(106.0, 50.0)), Some(true));
    }

    #[test]
    fn an_arc_jumps_on_the_topmost_line_of_a_crossing() {
        let page = crossed(Some(LineJumpStyle::Arc));
        // 后画的竖线（层级靠上）认领交叉：半圆弧朝行进方向（向下）的左侧 = 屏幕右侧鼓起，
        // 半径 4，交叉点 (100,50) 两侧各 4
        let path = item_of(&page, "v").path.expect("路径");
        assert!(path.contains(" A4 4 0 0 1 0 54"), "{path}");
        assert!(path.starts_with("M0 0 L0 46"), "{path}");
        assert!(path.contains("L0 200"), "{path}");
        // 先画的横线不画（一处交叉只画一次）
        assert_eq!(item_of(&page, "h").path.as_deref(), Some("M0 0 L200 0"));
    }

    #[test]
    fn a_gap_breaks_the_line_into_two_subpaths() {
        let page = crossed(Some(LineJumpStyle::Gap));
        let path = item_of(&page, "v").path.expect("路径");
        assert!(path.starts_with("M0 0 L0 46 M0 54 L0 200"), "{path}");
        assert!(!path.contains('A'), "断口不带弧：{path}");
        assert_eq!(item_of(&page, "h").path.as_deref(), Some("M0 0 L200 0"));
    }

    #[test]
    fn switching_the_style_changes_the_path() {
        // 同一个页面在三种设置下的竖线路径
        let arc = item_of(&crossed(Some(LineJumpStyle::Arc)), "v")
            .path
            .expect("路径");
        let gap = item_of(&crossed(Some(LineJumpStyle::Gap)), "v")
            .path
            .expect("路径");
        assert!(arc.contains('A') && !gap.contains('A'));
        // 关掉（None）：回到整条线
        assert_eq!(
            item_of(&crossed(None), "v").path.as_deref(),
            Some("M0 0 L0 200")
        );
    }

    #[test]
    fn shared_endpoints_touching_and_overlapping_segments_do_not_jump() {
        // 端点正好落在另一条线的线身上（T 形相接）
        let touching = page_with(
            Some(LineJumpStyle::Arc),
            vec![
                orthogonal("h", (0.0, 50.0), (200.0, 50.0)),
                orthogonal("v", (100.0, 50.0), (100.0, 200.0)),
            ],
        );
        assert_eq!(
            item_of(&touching, "v").path.as_deref(),
            Some("M0 0 L0 150"),
            "端点相触不算交叉：{path}",
            path = item_of(&touching, "v").path.expect("路径")
        );
        // 共端点
        let shared = page_with(
            Some(LineJumpStyle::Arc),
            vec![
                orthogonal("h", (0.0, 50.0), (200.0, 50.0)),
                orthogonal("v", (200.0, 50.0), (200.0, 250.0)),
            ],
        );
        for id in ["h", "v"] {
            let path = item_of(&shared, id).path.expect("路径");
            assert!(!path.contains(" A4 4"), "{id} 不该画记号：{path}");
        }
        // 共线重叠（两条横线叠在一起）
        let overlapped = page_with(
            Some(LineJumpStyle::Arc),
            vec![
                orthogonal("a", (0.0, 50.0), (200.0, 50.0)),
                orthogonal("b", (50.0, 50.0), (250.0, 50.0)),
            ],
        );
        for id in ["a", "b"] {
            let path = item_of(&overlapped, id).path.expect("路径");
            assert!(!path.contains(" A4 4"), "{id} 不该画记号：{path}");
        }
    }

    #[test]
    fn only_auto_routed_orthogonal_lines_jump() {
        // 直线不画记号（但可以被跨）：横线是 Orthogonal、竖线是 Straight → 记号归横线
        let straight_on_top = page_with(
            Some(LineJumpStyle::Arc),
            vec![
                orthogonal("h", (0.0, 50.0), (200.0, 50.0)),
                connector(
                    "s",
                    ConnectorKind::Straight,
                    (100.0, 0.0),
                    (100.0, 200.0),
                    Vec::new(),
                ),
            ],
        );
        assert!(
            !item_of(&straight_on_top, "s")
                .path
                .expect("路径")
                .contains('A'),
            "直线不画记号"
        );
        assert!(
            item_of(&straight_on_top, "h")
                .path
                .expect("路径")
                .contains(" A4 4 0 0 1"),
            "直线可以被跨：横线认领这处交叉"
        );

        // 带用户拐点的直角线：路线是用户定的，不画；直线照样可以被它跨
        let waypointed_on_top = page_with(
            Some(LineJumpStyle::Arc),
            vec![
                orthogonal("h", (0.0, 50.0), (200.0, 50.0)),
                connector(
                    "w",
                    ConnectorKind::Orthogonal,
                    (100.0, 0.0),
                    (100.0, 200.0),
                    vec![Point::new(100.0, 120.0)],
                ),
            ],
        );
        let w = item_of(&waypointed_on_top, "w").path.expect("路径");
        assert!(!w.contains(" A4 4"), "用户拖过拐点的线不画记号：{w}");
        assert!(
            item_of(&waypointed_on_top, "h")
                .path
                .expect("路径")
                .contains(" A4 4"),
            "交叉归先画的、能画的横线"
        );
    }

    #[test]
    fn crossings_too_close_to_an_end_are_left_alone() {
        // 交叉点 (2,50) 离横线起点只有 2pt：横线画不下；竖线是直线、本来就不画 → 谁都不画
        let page = page_with(
            Some(LineJumpStyle::Arc),
            vec![
                orthogonal("h", (0.0, 50.0), (200.0, 50.0)),
                connector(
                    "s",
                    ConnectorKind::Straight,
                    (2.0, 0.0),
                    (2.0, 200.0),
                    Vec::new(),
                ),
            ],
        );
        for id in ["h", "s"] {
            let path = item_of(&page, id).path.expect("路径");
            assert!(!path.contains(" A"), "{id} 不该画记号：{path}");
        }
        // 竖线换回直角（画得下，交叉点在它中间）：交叉归后画的竖线，横线照旧不画
        let page = page_with(
            Some(LineJumpStyle::Arc),
            vec![
                orthogonal("h", (0.0, 50.0), (200.0, 50.0)),
                orthogonal("v", (2.0, 0.0), (2.0, 200.0)),
            ],
        );
        assert!(!item_of(&page, "h").path.expect("路径").contains(" A"));
        assert!(item_of(&page, "v").path.expect("路径").contains(" A4 4"));
        // 两条都画不下（交叉点同时贴近两头的端点）：谁都不画
        let tight = page_with(
            Some(LineJumpStyle::Arc),
            vec![
                orthogonal("h", (98.0, 50.0), (104.0, 50.0)),
                orthogonal("v", (100.0, 47.0), (100.0, 53.0)),
            ],
        );
        for id in ["h", "v"] {
            let path = item_of(&tight, id).path.expect("路径");
            assert!(!path.contains(" A"), "{id} 不该画记号：{path}");
        }
    }

    #[test]
    fn nearby_crossings_on_one_segment_merge_into_one_wide_mark() {
        // 竖线连着跨过两条相距 2pt 的横线：两个记号叠在一起，并成一个沿线拉长的半椭圆（高度 4）
        let page = page_with(
            Some(LineJumpStyle::Arc),
            vec![
                orthogonal("h1", (0.0, 50.0), (200.0, 50.0)),
                orthogonal("h2", (0.0, 52.0), (200.0, 52.0)),
                orthogonal("v", (100.0, 0.0), (100.0, 200.0)),
            ],
        );
        let path = item_of(&page, "v").path.expect("路径");
        // 两处交叉并成 46..56 的一个记号：沿线半径 5、鼓起高度 4（竖直弦上 rx=4 ry=5）
        assert!(path.contains(" A4 5 0 0 1 0 56"), "{path}");
        assert_eq!(path.matches(" A").count(), 1, "只画一个记号：{path}");
    }

    #[test]
    fn the_arc_is_hit_but_the_gap_is_not() {
        // 弧顶在交叉点左侧 4pt（竖线向下走，弧朝屏幕右侧鼓）：文档坐标 (104,50)
        let arc = crossed(Some(LineJumpStyle::Arc));
        assert_eq!(hits(&arc, "v", Point::new(104.0, 50.0)), Some(true));
        // 弧心正中：这条线从上面跳过去，那里没有它的笔画（另一条线从这儿穿过来）
        assert_eq!(hits(&arc, "v", Point::new(100.0, 50.0)), Some(false));
        // 断口正中没有线：点不中（弧也不该替它命中——样式是断口）
        let gap = crossed(Some(LineJumpStyle::Gap));
        assert_eq!(hits(&gap, "v", Point::new(100.0, 50.0)), Some(false));
        // 断口的断缘照常命中
        assert_eq!(hits(&gap, "v", Point::new(100.0, 54.5)), Some(true));
        // 页面没开跳线样式：照旧按路线判（弧顶外 4pt 处只有断口之外的线在 …54 以后）
        let off = crossed(None);
        assert_eq!(hits(&off, "v", Point::new(104.0, 50.0)), None);
    }

    #[test]
    fn the_label_anchor_still_lands_on_the_drawn_line() {
        let page = crossed(Some(LineJumpStyle::Arc));
        let connector = connector_of(&page, "v");
        let route = render::route_of(&page, connector);
        let jumps = PageJumps::of(&page);
        let drawn = jumps.drawn(connector, &route);
        let (midpoint, vertical) = drawn.label_anchor(24).expect("锚点");
        // 线长 200 加上半圆弧多出的长度（4π - 8 ≈ 4.5）：弧长中点在 y ≈ 97.7，竖直段 → 标注排右侧
        assert!((midpoint.y - 97.7).abs() < 0.5, "{midpoint:?}");
        assert!(vertical);
    }

    #[test]
    fn curved_lines_neither_jump_nor_get_crossed() {
        let page = page_with(
            Some(LineJumpStyle::Arc),
            vec![
                orthogonal("h", (0.0, 50.0), (200.0, 50.0)),
                connector(
                    "c",
                    ConnectorKind::Curved,
                    (100.0, 0.0),
                    (100.0, 200.0),
                    Vec::new(),
                ),
            ],
        );
        for id in ["h", "c"] {
            let path = item_of(&page, id).path.expect("路径");
            assert!(!path.contains(" A4 4"), "{id} 不该画记号：{path}");
        }
    }

    #[test]
    fn a_self_loop_does_not_jump() {
        // 自环从图形上方绕一圈，与一条竖线交叉：自环不画（两头钉在同一个图形上），竖线画
        let mut page = page_with(Some(LineJumpStyle::Arc), Vec::new());
        let mut shape = ShapeElement::new(
            0.0,
            0.0,
            100.0,
            50.0,
            crate::engine::model::ShapeKind::Rectangle,
        );
        shape.base.id = "a".to_string();
        let mut looped = orthogonal("loop", (100.0, 25.0), (0.0, 25.0));
        let Element::Connector(loop_connector) = &mut looped else {
            unreachable!()
        };
        loop_connector.start = Endpoint::Port {
            element_id: "a".to_string(),
            port: crate::engine::model::PortRef::Index { index: 1 },
        };
        loop_connector.end = Endpoint::Port {
            element_id: "a".to_string(),
            port: crate::engine::model::PortRef::Index { index: 3 },
        };
        page.elements = vec![
            Element::Shape(shape),
            looped,
            // 自环从上方绕：顶边在 y = -30；这条竖线穿过去
            orthogonal("v", (50.0, -100.0), (50.0, 100.0)),
        ];
        let path = item_of(&page, "loop").path.expect("路径");
        assert!(!path.contains(" A4 4"), "自环不画记号：{path}");
        assert!(
            item_of(&page, "v").path.expect("路径").contains(" A4 4"),
            "与自环交叉的线照常画"
        );
    }

    #[test]
    fn crossing_a_page_of_fifty_lines_stays_quick() {
        // 25 横 × 25 竖全交叉：整页求一次交叉的耗时基准（打印出来看，只挡明显的退化）
        let mut elements = Vec::new();
        for row in 0..25 {
            elements.push(orthogonal(
                &format!("h{row}"),
                (0.0, 20.0 + row as f64 * 20.0),
                (1000.0, 20.0 + row as f64 * 20.0),
            ));
        }
        for column in 0..25 {
            elements.push(orthogonal(
                &format!("v{column}"),
                (20.0 + column as f64 * 40.0, 0.0),
                (20.0 + column as f64 * 40.0, 520.0),
            ));
        }
        let page = page_with(Some(LineJumpStyle::Arc), elements);
        let started = std::time::Instant::now();
        let jumps = PageJumps::of(&page);
        let elapsed = started.elapsed();
        // 625 处交叉，全归竖线（后画）
        let marks: usize = jumps.marks.values().map(|spans| spans.len()).sum();
        assert_eq!(marks, 625);
        println!("50 条线 625 处交叉求交耗时: {elapsed:?}");
        assert!(elapsed.as_secs_f64() < 2.0, "求交叉花了 {elapsed:?}");
        // 整页渲染（含每条线的记号路径）也要一遍
        let started = std::time::Instant::now();
        let items = render::render_page(
            &page,
            &FakeMeasurer,
            &crate::engine::placeholders::TextEnv::bare(),
        );
        let render_elapsed = started.elapsed();
        assert_eq!(items.len(), 50);
        assert_eq!(
            items
                .iter()
                .filter(|item| item
                    .path
                    .as_deref()
                    .is_some_and(|path| path.contains(" A4 4")))
                .count(),
            25,
            "只有 25 条竖线画记号"
        );
        println!("50 条线整页渲染耗时: {render_elapsed:?}");
        assert!(render_elapsed.as_secs_f64() < 2.0);
    }
}
