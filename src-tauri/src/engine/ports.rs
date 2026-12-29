//! 连接点：固定端口表、周界投影、端点解析。
//!
//! 端点（[`Endpoint`]）钉在元素上时，坐标要随元素几何实时解析：
//! - `PortRef::Index`：固定端口表（[`PortTable`]）里的第 n 个。表只有一个来源：几何来源自带的
//!   端口在前——内置形状是四边中点（顺时针，0=上），符号包里声明了连接点的符号是第 n 个声明点；
//!   元素自己的自定义连接点（连接点工具加的）排在它们后面；
//! - `PortRef::Ratio`：元素局部坐标 0–1 的比例点（随旋转；元素镜像时挪到镜像过去的那一侧）；
//! - `PortRef::Auto`：朝另一端方向在周界上的投影（跟手，参考 mxPerimeter）。
//!
//! 胶点（[`glue_points`]）、端点解析、出线方向、按方向找端口（[`port_facing`]）都从同一张表取。
//!
//! 全部在元素局部坐标算好再转回文档坐标，旋转自然正确。镜像经 [`Geometry::flipped`] 的视图
//! 一并算进去：轮廓翻到哪一侧，胶点与周界投影就跟到哪一侧——不对称的符号翻转后，
//! 朝右的连接线落在翻转之后图形的右边，而不是镜像之前的那一边。

use crate::engine::geom::{element_center, rotate_vector, to_document, to_local, Point};
use crate::engine::model::{
    CustomPort, Element, ElementBase, Endpoint, Page, PortRef, ShapeElement, ShapeKind,
};
use crate::engine::shapes::{Flipped, Geometry};

/// 没声明连接点的符号的固定端口数：四边中点。符号包里声明了连接点的符号
/// 取声明数，自定义连接点再排在后面，见 [`port_count`]。
pub const DEFAULT_PORT_COUNT: u32 = 4;

/// 四个固定端口的方向：0=上，1=右，2=下，3=左（顺时针）。
const PORT_DIRECTIONS: [Point; 4] = [
    Point::new(0.0, -1.0),
    Point::new(1.0, 0.0),
    Point::new(0.0, 1.0),
    Point::new(-1.0, 0.0),
];

/// 判为重合的距离。
const EPS: f64 = 1e-6;
/// 自定义连接点离元素框的边不到这么远（pt）就算点在边上：存到边上，出线按边上的端口算。
const EDGE_SNAP: f64 = 1.0;

/// 元素的固定端口表：`PortRef::Index { index }` 按它数。几何来源自带的端口优先用声明点，
/// 未声明时使用四边中点；元素上的自定义连接点排在它们后面。胶点、端点解析、
/// 出线方向、按方向找端口都从这张表取——连接点只有这一个来源。
///
/// 由 `ShapeKind` / `Geometry` 转来的表不带自定义连接点（文本框这类没有自定义连接点的元素、
/// 只认几何来源的调用）；图形一律用 [`PortTable::of`]，自定义连接点才不会漏。
#[derive(Debug, Clone)]
pub struct PortTable {
    geometry: Geometry,
    custom: Vec<CustomPort>,
}

impl From<ShapeKind> for PortTable {
    fn from(kind: ShapeKind) -> Self {
        Self::of_geometry(Geometry::Builtin(kind))
    }
}

impl From<Geometry> for PortTable {
    /// 不带自定义连接点的表；元素上的端口走 [`PortTable::of`]。
    fn from(geometry: Geometry) -> Self {
        Self::of_geometry(geometry)
    }
}

impl From<&Geometry> for PortTable {
    fn from(geometry: &Geometry) -> Self {
        Self::of_geometry(geometry.clone())
    }
}

impl PortTable {
    /// 元素的端口表：它引用的几何来源（内置形状，或装载着的符号包符号连同声明点）加上它的自定义连接点。
    pub fn of(shape: &ShapeElement) -> Self {
        Self {
            geometry: Geometry::of(shape),
            custom: shape.ports.clone(),
        }
    }

    fn of_geometry(geometry: Geometry) -> Self {
        Self {
            geometry,
            custom: Vec::new(),
        }
    }

    /// 几何来源自带的端口数（不含自定义连接点）：符号包里声明了连接点的符号取声明数，
    /// 其余形状是四边中点（[`DEFAULT_PORT_COUNT`]）。自定义连接点的下标从它后面数起。
    pub fn base_count(&self) -> usize {
        match self.geometry.declared_ports().len() {
            0 => DEFAULT_PORT_COUNT as usize,
            count => count,
        }
    }

    /// 元素上的自定义连接点（第 i 个就是表里的第 `base_count() + i` 个）。
    pub fn custom(&self) -> &[CustomPort] {
        &self.custom
    }
}

/// 换图时，自定义点保持原来的次序，固定端口优先匹配同名引脚，再按原位置就近接入。
/// 只改涉及的线。两端同时替换时一条线只生成一次变更。
pub fn remap_replaced_ports(page: &Page, changed: &mut Vec<Element>) {
    use std::collections::HashMap;
    let targets: HashMap<_, _> = changed
        .iter()
        .filter_map(|e| match e {
            Element::Shape(s) => Some((s.base.id.as_str(), PortTable::of(s))),
            _ => None,
        })
        .collect();
    let mut maps = HashMap::new();
    for element in &page.elements {
        let Element::Shape(s) = element else { continue };
        let Some(new) = targets.get(s.base.id.as_str()) else {
            continue;
        };
        let old = PortTable::of(s);
        let labels = new.geometry.declared_ports();
        if old.geometry.declared_ports() == labels {
            continue;
        }
        let (w, h) = (s.base.width, s.base.height);
        let positions = new.geometry.declared_port_points(w, h);
        let remap = (0..old.base_count())
            .map(|i| {
                let label = old
                    .geometry
                    .declared_ports()
                    .get(i)
                    .map(|p| p.name.as_str())
                    .unwrap_or_default();
                let point = builtin_port(&old.geometry, w, h, i as u32).unwrap_or(Point::ZERO);
                (0..new.base_count())
                    .min_by_key(|&j| {
                        let pos = positions
                            .get(j)
                            .copied()
                            .or_else(|| builtin_port(&new.geometry, w, h, j as u32))
                            .unwrap_or(Point::ZERO);
                        let matched =
                            !label.is_empty() && labels.get(j).is_some_and(|p| p.name == label);
                        (!matched, point.dist(pos).to_bits())
                    })
                    .unwrap_or(0) as u32
            })
            .chain((0..s.ports.len()).map(|i| (new.base_count() + i) as u32))
            .collect::<Vec<_>>();
        maps.insert(s.base.id.as_str(), remap);
    }
    if maps.is_empty() {
        return;
    }
    changed.retain(|e| !matches!(e, Element::Connector(_)));
    for element in &page.elements {
        let Element::Connector(line) = element else {
            continue;
        };
        let map = |end: &Endpoint| {
            let Endpoint::Port {
                element_id,
                port: PortRef::Index { index },
            } = end
            else {
                return None;
            };
            let target = *maps.get(element_id.as_str())?.get(*index as usize)?;
            (target != *index).then(|| Endpoint::Port {
                element_id: element_id.clone(),
                port: PortRef::Index { index: target },
            })
        };
        let (start, end) = (map(&line.start), map(&line.end));
        if start.is_some() || end.is_some() {
            let mut next = line.clone();
            if let Some(start) = start {
                next.start = start
            }
            if let Some(end) = end {
                next.end = end
            }
            changed.push(Element::Connector(next));
        }
    }
}

/// 固定端口表里一共有多少端口（[`PortRef::Index`] 的合法下标个数）：几何来源自带的加上
/// 元素的自定义连接点。
pub fn port_count(table: impl Into<PortTable>) -> usize {
    let table = table.into();
    table.base_count() + table.custom().len()
}

/// 固定端口表里的第 index 个（元素局部坐标，模型坐标——没算镜像）。超界返回 `None`。
/// 几何来源自带的端口：符号包里声明了连接点的符号是第 index 个声明点（带周界投影标记的
/// 落在轮廓上）；矩形类的四种基本形状是四边中点；其他形状是从中心朝四个方向打到轮廓上的点，
/// 这样胶点始终落在图形的边上（三角形的上胶点在尖角、箭头的在箭杆边上）。同一个符号的四个
/// 胶点互不重合：框的中心恰好在轮廓上（直角三角形、蝴蝶结）或在图形外（V 形、折线箭头）时，
/// 从图形内部的重心沿同方向再打一次，实在没有轮廓可落就落在视觉框的边上。
/// 自定义连接点排在它们后面：比例坐标乘元素宽高。
pub fn fixed_port(
    table: impl Into<PortTable>,
    width: f64,
    height: f64,
    index: u32,
) -> Option<Point> {
    let table = table.into();
    if let Some(at) = (index as usize).checked_sub(table.base_count()) {
        return table
            .custom()
            .get(at)
            .map(|port| Point::new(port.x * width, port.y * height));
    }
    builtin_port(&table.geometry, width, height, index)
}

/// 几何来源自带的第 index 个端口（元素局部坐标，模型坐标）。
fn builtin_port(geometry: &Geometry, width: f64, height: f64, index: u32) -> Option<Point> {
    if !geometry.declared_ports().is_empty() {
        return geometry
            .declared_port_points(width, height)
            .get(index as usize)
            .copied();
    }
    let direction = PORT_DIRECTIONS.get(index as usize)?;
    match geometry.builtin() {
        Some(
            ShapeKind::Rectangle
            | ShapeKind::RoundedRectangle
            | ShapeKind::Ellipse
            | ShapeKind::Diamond,
        ) => Some(match index {
            0 => Point::new(width / 2.0, 0.0),
            1 => Point::new(width, height / 2.0),
            2 => Point::new(width / 2.0, height),
            _ => Point::new(0.0, height / 2.0),
        }),
        _ => Some(crate::engine::shapes::outline_hit(
            geometry.clone(),
            width,
            height,
            Point::new(width / 2.0, height / 2.0),
            *direction,
        )),
    }
}

/// 按翻转之后的图形取固定端口表里的第 index 个（元素局部坐标，也就是图形实际画出来的位置）。
fn port_of(
    view: &Flipped,
    custom: &[CustomPort],
    width: f64,
    height: f64,
    index: u32,
) -> Option<Point> {
    // 自定义连接点同比例点：按镜像之前的元素框记，图形翻过去，点跟着挪到镜像过去的那一侧
    let model = match (index as usize).checked_sub(base_count(view.geometry())) {
        Some(at) => custom
            .get(at)
            .map(|port| Point::new(port.x * width, port.y * height))?,
        None => builtin_port(view.geometry(), width, height, index)?,
    };
    Some(view.map(width, height, model))
}

/// 几何来源自带的端口数。
fn base_count(geometry: &Geometry) -> usize {
    PortTable::of_geometry(geometry.clone()).base_count()
}

/// 取最长子路径的等分点。模型坐标中计算，让已有的镜像、旋转和端点协议照常生效。
pub fn distribute_custom_ports(shape: &mut ShapeElement, count: u32) {
    let (w, h) = (shape.base.width, shape.base.height);
    if !(2..=128).contains(&count) || w <= 0. || h <= 0. {
        return;
    }
    let paths = super::shapes::outline_subpaths(Geometry::of(shape), w, h);
    let Some((path, length)) = paths
        .iter()
        .map(|path| {
            let length = path.segments().map(|(a, b)| a.dist(b)).sum::<f64>();
            (path, length)
        })
        .max_by(|a, b| a.1.total_cmp(&b.1))
    else {
        return;
    };
    if !length.is_finite() || length <= 1e-6 {
        return;
    }
    let table = PortTable::of(shape);
    let mut used: Vec<_> = (0..port_count(table.clone()) as u32)
        .filter_map(|i| fixed_port(table.clone(), w, h, i))
        .collect();
    let mut index = 0;
    let limit = if path.closed { count } else { count + 1 };
    let mut start = 0.;
    for (a, b) in path.segments() {
        let span = a.dist(b);
        if span <= 1e-9 {
            continue;
        }
        while index < limit {
            let at = length * index as f64 / count as f64;
            if at > start + span + 1e-7 {
                break;
            }
            index += 1;
            let pos = a.lerp(b, ((at - start) / span).clamp(0., 1.));
            let x = (pos.x / w).clamp(0., 1.);
            let y = (pos.y / h).clamp(0., 1.);
            let point = Point::new(x * w, y * h);
            if used.iter().any(|other| other.dist(point) < 1e-4) {
                continue;
            }
            used.push(point);
            shape.ports.push(CustomPort { x, y, name: None });
        }
        start += span;
    }
}

/// 元素的全部固定端口（文档坐标，随旋转与镜像；第 i 个就是 `PortRef::Index { index: i }`）。
/// 内置形状顺序固定为上、右、下、左；声明了连接点的符号包符号按声明顺序；元素的自定义连接点
/// 排在它们后面。拖连接线时前端画胶点标记用。
pub fn glue_points(base: &ElementBase, table: impl Into<PortTable>) -> Vec<Point> {
    let table = table.into();
    let view = table.geometry.clone().flipped(base.flip_h, base.flip_v);
    (0..port_count(table.clone()) as u32)
        .filter_map(|index| port_of(&view, table.custom(), base.width, base.height, index))
        .map(|local| to_document(base, local))
        .collect()
}

/// 从实际端口位置出发，按最近的框边向外放置拉线控件；数组下标始终是原端口号。
/// 自定义点和声明点保留沿边的位置，靠近框中心的内部端口仍在原位。
pub fn link_handles(base: &ElementBase, glue: &[Point], zoom: f64) -> Vec<Point> {
    let gap = 12.0
        / if zoom.is_finite() && zoom > 0.0 {
            zoom
        } else {
            1.0
        };
    glue.iter()
        .map(|&point| {
            let mut p = to_local(base, point);
            let distances = [p.y, base.width - p.x, base.height - p.y, p.x];
            let (side, distance) = distances
                .iter()
                .enumerate()
                .min_by(|a, b| a.1.total_cmp(b.1))
                .unwrap();
            if *distance > gap {
                return point;
            }
            match side {
                0 => p.y = -gap,
                1 => p.x = base.width + gap,
                2 => p.y = base.height + gap,
                _ => p.x = -gap,
            }
            to_document(base, p)
        })
        .collect()
}

/// 元素上自定义连接点的文档坐标（第 i 个就是表里的第 `base_count() + i` 个）：连接点工具画标记用。
pub fn custom_port_points(base: &ElementBase, ports: &[CustomPort]) -> Vec<Point> {
    let view = flip_view(base);
    ports
        .iter()
        .map(|port| {
            to_document(
                base,
                view.map(
                    base.width,
                    base.height,
                    Point::new(port.x * base.width, port.y * base.height),
                ),
            )
        })
        .collect()
}

/// 页面坐标 → 元素单位框的比例坐标（自定义连接点的存法）：抵消旋转，比例按镜像之前的元素框记
/// （图形翻过去，点跟着挪到镜像过去的那一侧）。夹在 0–1 之内；离元素框的边不到 1pt 就贴到边上
/// （连接点多半点在边上：贴上去，出线才按边上的端口算）。
pub fn ratio_of(base: &ElementBase, point: Point) -> Point {
    let model = flip_view(base).map(base.width, base.height, to_local(base, point));
    let axis = |value: f64, size: f64| {
        if value <= EDGE_SNAP {
            0.0
        } else if size.is_nan() || size <= 0.0 || size - value <= EDGE_SNAP {
            1.0
        } else {
            (value / size).clamp(0.0, 1.0)
        }
    };
    Point::new(axis(model.x, base.width), axis(model.y, base.height))
}

/// 只带翻转标记的视图：`map` 把显示坐标换回模型坐标（镜像之前的位置）。
fn flip_view(base: &ElementBase) -> Flipped {
    Geometry::Builtin(ShapeKind::Rectangle).flipped(base.flip_h, base.flip_v)
}

/// 固定端口表里朝 `direction`（文档坐标的方向向量）最对得上的那一个：端口相对元素中心的方向与它
/// 夹角最小。声明了连接点的符号未必按「上右下左」排，镜像过的元素第 i 个端口也未必还在第 i 边，
/// 快速添加这类「按方向找端口」的地方用它。元素没有朝外的端口（或方向为零）返回 `None`。
pub fn port_facing(
    base: &ElementBase,
    table: impl Into<PortTable>,
    direction: Point,
) -> Option<u32> {
    let length = direction.length();
    if length <= f64::EPSILON {
        return None;
    }
    let toward = direction.scale(1.0 / length);
    let center = element_center(base);
    let mut best: Option<(f64, u32)> = None;
    for (index, glue) in glue_points(base, table).into_iter().enumerate() {
        let outward = glue.sub(center);
        let reach = outward.length();
        if reach <= f64::EPSILON {
            continue;
        }
        let facing = outward.scale(1.0 / reach).dot(toward);
        if best.is_none_or(|(best_facing, _)| facing > best_facing) {
            best = Some((facing, index as u32));
        }
    }
    best.map(|(_, index)| index)
}

/// 沿「元素中心 → direction」的射线与形状周界的交点（文档坐标）。
/// 圆角矩形落在圆弧上（不按直角矩形算，朝四角方向的连接线不会悬在圆角外面）。
pub fn perimeter_point(
    base: &ElementBase,
    geometry: impl Into<Geometry>,
    direction: Point,
) -> Point {
    let view = geometry.into().flipped(base.flip_h, base.flip_v);
    let center = element_center(base);
    // 方向向量转到元素坐标系（抵消旋转）；射线求交在「中心为原点」的坐标系里做
    let local_dir = rotate_vector(direction.sub(center), -base.rotation);
    let (half_w, half_h) = (base.width / 2.0, base.height / 2.0);
    // 这四种是对称形状，镜像不改变射线与它们的交点；其余形状的轮廓是任意路径（可能不对称）：
    // 经翻转视图从中心沿方向打到画出来的轮廓上
    let hit_centered = match view.geometry().analytic_kind() {
        Some(ShapeKind::Rectangle) => ray_box(local_dir, half_w, half_h),
        Some(ShapeKind::RoundedRectangle) => ray_rounded_rect(
            local_dir,
            half_w,
            half_h,
            view.corner_radius(base.width, base.height),
        ),
        Some(ShapeKind::Ellipse) => ray_ellipse(local_dir, half_w, half_h),
        Some(ShapeKind::Diamond) => ray_diamond(local_dir, half_w, half_h),
        _ => view
            .outline_hit(
                base.width,
                base.height,
                Point::new(half_w, half_h),
                local_dir,
            )
            .sub(Point::new(half_w, half_h)),
    };
    // 中心系 → 左上角系（模型坐标）；再转回文档坐标
    to_document(base, hit_centered.add(Point::new(half_w, half_h)))
}

/// 射线与以原点为中心的矩形（半宽 hx、半高 hy）的交点。方向为零向量时退化为上边中点。
fn ray_box(dir: Point, half_w: f64, half_h: f64) -> Point {
    if dir == Point::ZERO {
        return Point::new(0.0, -half_h);
    }
    let scale = (half_w / dir.x.abs()).min(half_h / dir.y.abs());
    Point::new(dir.x * scale, dir.y * scale)
}

/// 射线与以原点为中心的圆角矩形（半宽、半高、圆角半径）的交点。
///
/// 圆角矩形是「四边各缩进半径的内矩形」膨胀半径得到的：射线离开它的点要么在直边段上
/// （内矩形的那条边外推半径，且没越进圆角的范围），要么在四角之一的四分之一圆弧上。
/// 两类候选各算一次，取离中心最近的那个。
fn ray_rounded_rect(dir: Point, half_w: f64, half_h: f64, radius: f64) -> Point {
    if dir == Point::ZERO {
        return Point::new(0.0, -half_h);
    }
    // 尺寸不是正数时没有圆角可谈：上界取 0，不让 clamp 因为上界为负而 panic
    let radius = radius.clamp(0.0, half_w.min(half_h).max(0.0));
    // 内矩形的半宽、半高
    let (inner_w, inner_h) = (half_w - radius, half_h - radius);
    let mut best: Option<(f64, Point)> = None;
    let mut consider = |t: f64, point: Point| {
        if t >= 0.0 && best.is_none_or(|(best_t, _)| t < best_t) {
            best = Some((t, point));
        }
    };
    // 直边：右 / 左边 x = ±half_w，交点得留在上下两个圆角之间（|y| ≤ 内半高，再留一点余量）
    if dir.x != 0.0 {
        for sign in [-1.0, 1.0] {
            let t = sign * half_w / dir.x;
            let y = dir.y * t;
            if y.abs() <= inner_h + 1e-9 * half_h.max(1.0) {
                consider(t, Point::new(sign * half_w, y));
            }
        }
    }
    // 上 / 下边同理
    if dir.y != 0.0 {
        for sign in [-1.0, 1.0] {
            let t = sign * half_h / dir.y;
            let x = dir.x * t;
            if x.abs() <= inner_w + 1e-9 * half_w.max(1.0) {
                consider(t, Point::new(x, sign * half_h));
            }
        }
    }
    // 四个角的圆弧：圆心在内矩形的角上；射线从中心出发，离开圆弧是二次方程较大的那个根
    for sign_x in [-1.0, 1.0] {
        for sign_y in [-1.0, 1.0] {
            let corner = Point::new(sign_x * inner_w, sign_y * inner_h);
            let a = dir.dot(dir);
            let b = -2.0 * dir.dot(corner);
            let c = corner.dot(corner) - radius * radius;
            let discriminant = b * b - 4.0 * a * c;
            if discriminant < 0.0 {
                continue;
            }
            let t = (-b + discriminant.sqrt()) / (2.0 * a);
            let point = dir.scale(t);
            // 得落在这一角的范围里（越过内矩形的两条边）
            if point.x * sign_x >= inner_w - 1e-9 * half_w.max(1.0)
                && point.y * sign_y >= inner_h - 1e-9 * half_h.max(1.0)
            {
                consider(t, point);
            }
        }
    }
    best.map(|(_, point)| point)
        .unwrap_or_else(|| corner_fallback(dir, half_w, half_h, radius))
}

/// 数值上四个候选都没通过时（射线正好擦过直边与圆弧的接缝）：按 SDF 的符号把点收回轮廓。
fn corner_fallback(dir: Point, half_w: f64, half_h: f64, radius: f64) -> Point {
    let hit = ray_box(dir, half_w, half_h);
    let (inner_w, inner_h) = (half_w - radius, half_h - radius);
    let corner = Point::new(inner_w * hit.x.signum(), inner_h * hit.y.signum());
    let offset = hit.sub(corner);
    if radius > 0.0 && offset.length() > 0.0 {
        corner.add(offset.scale(radius / offset.length()))
    } else {
        hit
    }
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

/// 元素的端口表：图形带着它的自定义连接点；文本框、连接线按矩形算（没有自定义连接点）。
fn table_of(element: &Element) -> PortTable {
    match element {
        Element::Shape(shape) => PortTable::of(shape),
        _ => PortTable::from(ShapeKind::Rectangle),
    }
}

/// 钉在元素上的端点当前的文档坐标；下标超界返回 `None`。`toward` 是路线上的下一点，
/// `Auto` 端口朝它投影。
fn port_position(element: &Element, port: &PortRef, toward: Point) -> Option<Point> {
    let base = element.base();
    let table = table_of(element);
    let view = table.geometry.clone().flipped(base.flip_h, base.flip_v);
    Some(match port {
        PortRef::Auto => perimeter_point(base, table.geometry.clone(), toward),
        PortRef::Flow {
            index,
            lane: Some(side),
            ..
        } if *side != 0 => {
            // 模型坐标中沿边错开四分之一边长，投影回实际轮廓。镜像和旋转各应用一次。
            let normal = *PORT_DIRECTIONS.get(*index as usize)?;
            let center = Point::new(base.width / 2., base.height / 2.);
            let turn = f64::from(side.signum()) * 0.5;
            let ray = Point::new(
                center.x * (normal.x - normal.y * turn),
                center.y * (normal.y + normal.x * turn),
            );
            let hit = super::shapes::outline_hit(
                view.geometry().clone(),
                base.width,
                base.height,
                center,
                ray,
            );
            to_document(base, view.map(base.width, base.height, hit))
        }
        PortRef::Index { index } | PortRef::Flow { index, .. } => to_document(
            base,
            port_of(&view, table.custom(), base.width, base.height, *index)?,
        ),
        // 比例点是按镜像之前的元素框记的：图形翻过去，点跟着挪到镜像过去的那一侧
        PortRef::Ratio { point } => to_document(
            base,
            view.map(
                base.width,
                base.height,
                Point::new(point.x * base.width, point.y * base.height),
            ),
        ),
    })
}

/// 解析端点当前的文档坐标。
/// - `toward`：路线上的下一点（另一端或相邻的拐点），`Auto` 端口朝它投影；
/// - 元素（或表里的这个端口）找不到时返回 `None`，由布线层沿用上次位置。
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
    port_position(element, port, toward)
}

/// 解析端点离开元素的方向（单位向量），布线用它决定出线方向。
/// - 几何来源自带的固定端口用法线方向（朝外）；`Auto` 用投影射线方向；
/// - 自定义连接点与比例点是图形里的点，没有法线：朝路线上的下一点出线（见
///   [`point_exit_direction`]）。
///
/// 找不到元素返回 `None`。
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
    let hit = port_position(element, port, toward)?;
    match port {
        PortRef::Ratio { .. } => Some(point_exit_direction(base, hit, toward)),
        PortRef::Index { index } if (*index as usize) >= table_of(element).base_count() => {
            Some(point_exit_direction(base, hit, toward))
        }
        _ => Some(outward(element_center(base), hit)),
    }
}

/// 图形里的点（自定义连接点、比例点）的出线方向：朝路线上的下一点 `toward`——线从这一点直接
/// 走向它要去的地方。点落在元素框的边上、下一点却在框后面时（照直走会穿进自己的图形）改用
/// 朝外的法线方向（同固定端口）；`toward` 与端口重合时也一样。
fn point_exit_direction(base: &ElementBase, port: Point, toward: Point) -> Point {
    let to_next = toward.sub(port);
    let local = to_local(base, port);
    let on_edge = |value: f64, size: f64| value.abs() <= EPS || (value - size).abs() <= EPS;
    if on_edge(local.x, base.width) || on_edge(local.y, base.height) {
        let next_local = to_local(base, toward);
        let span = next_local.sub(local);
        let length = span.length();
        if length <= f64::EPSILON {
            return outward(element_center(base), port);
        }
        // 照直走一小步：落回了框里，说明下一点在这条边的背后
        let step = local.add(span.scale(1e-3 / length));
        if step.x > 0.0 && step.x < base.width && step.y > 0.0 && step.y < base.height {
            return outward(element_center(base), port);
        }
    }
    let length = to_next.length();
    if length <= f64::EPSILON {
        return outward(element_center(base), port);
    }
    to_next.scale(1.0 / length)
}

/// 朝外的法线方向（元素中心 → 端口）；点恰好在中心上时朝上。
fn outward(center: Point, point: Point) -> Point {
    let direction = point.sub(center);
    let length = direction.length();
    if length <= f64::EPSILON {
        Point::new(0.0, -1.0)
    } else {
        direction.scale(1.0 / length)
    }
}

/// 页面辅助：按 id 找元素（命令层与测试用）。
pub fn find_element<'a>(page: &'a Page, id: &str) -> Option<&'a Element> {
    page.elements.iter().find(|element| element.base().id == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{ElementBase, Page, PageSize, ShapeElement};
    use crate::engine::stencil::StencilPort;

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
            },
            shape: kind,
            style: Default::default(),
            text: None,
            stencil: None,
            ports: Vec::new(),
            text_frame: None,
            outline: None,
            task: None,
            numbering: None,
            smart: None,
            table_cell: None,
            vertical_lane: None,
            topic_mark: None,
            photo: None,
            part: None,
            branch_restore: None,
            data_rule: None,
            map_part: None,
            floor: None,
            gantt_header: None,
            auto_members: None,
            sheet_formulas: None,
            child_layout: None,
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
    fn link_handles_keep_model_order_and_screen_distance() {
        let mut b = element_base(10., 10., 68., 38., 90.);
        b.flip_h = true;
        let glue = glue_points(&b, ShapeKind::Rectangle);
        let controls = link_handles(&b, &glue, 2.);
        assert_eq!(controls.len(), 4);
        for (i, p) in controls.iter().enumerate() {
            assert!((p.dist(glue[i]) - 6.).abs() < EPS);
        }
        assert_point(controls[0], 69., 29.);
        assert_point(controls[1], 44., -11.);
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

    #[test]
    fn ports_of_arbitrary_outlines_land_on_the_outline() {
        let base_of = |id: &str, w: f64, h: f64, kind: ShapeKind| {
            let element = shape_element(id, 0.0, 0.0, w, h, 0.0, kind);
            element.base().clone()
        };
        // 三角形：上胶点在尖角，左右胶点在两条斜边的中点
        let triangle = base_of("t", 120.0, 80.0, ShapeKind::Triangle);
        let points = glue_points(&triangle, ShapeKind::Triangle);
        assert_point(points[0], 60.0, 0.0);
        assert_point(points[1], 90.0, 40.0);
        assert_point(points[2], 60.0, 80.0);
        assert_point(points[3], 30.0, 40.0);
        // 向右的箭头：上胶点在箭杆上边，右胶点在箭头尖，左胶点在箭杆尾
        let arrow = base_of("a", 120.0, 60.0, ShapeKind::ArrowRight);
        let points = glue_points(&arrow, ShapeKind::ArrowRight);
        assert_point(points[0], 60.0, 15.0);
        assert_point(points[1], 120.0, 30.0);
        assert_point(points[2], 60.0, 45.0);
        assert_point(points[3], 0.0, 30.0);
        // 水平镜像后箭头朝左：尖端胶点挪到左边，上下两个胶点跟着翻过去
        let mut left_arrow = arrow.clone();
        left_arrow.flip_h = true;
        let points = glue_points(&left_arrow, ShapeKind::ArrowRight);
        assert_point(points[0], 60.0, 15.0);
        assert_point(points[1], 0.0, 30.0);
        assert_point(points[3], 120.0, 30.0);
        // 镜像时端口的下标不变、位置跟着图形翻过去：1 号（原本在右）落到左边
        let mut flipped_triangle = triangle.clone();
        flipped_triangle.flip_h = true;
        let points = glue_points(&flipped_triangle, ShapeKind::Triangle);
        assert_point(points[1], 30.0, 40.0);
        assert_point(points[3], 90.0, 40.0);
        // 朝任意方向的周界投影也落在轮廓上：从中心偏右上方打过去，落在箭杆上边
        let toward = element_center(&arrow).add(Point::new(10.0, -40.0));
        let hit = perimeter_point(&arrow, ShapeKind::ArrowRight, toward);
        assert_point(hit, 63.75, 15.0);
        // 元素转了 90°：返回的是文档坐标——局部的 (56.25, 15) 绕中心 (60, 30) 转到 (75, 26.25)
        let mut rotated = arrow.clone();
        rotated.rotation = 90.0;
        let toward = element_center(&rotated).add(Point::new(40.0, -10.0));
        let hit = perimeter_point(&rotated, ShapeKind::ArrowRight, toward);
        assert_point(hit, 75.0, 26.25);
    }

    fn element_base(x: f64, y: f64, w: f64, h: f64, rotation: f64) -> ElementBase {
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

    /// 等比的符号包符号（蝴蝶结：默认 80×100，路径写在单位框里；放进别的框时等比缩放后居中）。
    fn bow_tie() -> Geometry {
        Geometry::from(std::sync::Arc::new(crate::engine::stencil::StencilDef {
            text_frame: None,
            id: "bow".to_string(),
            name: "bow".to_string(),
            width: 80.0,
            height: 100.0,
            aspect: crate::engine::stencil::PackAspect::Fixed,
            outline: "M0 0 L1 0 L0.5 0.5 L1 1 L0 1 L0.5 0.5 Z".to_string(),
            details: String::new(),
            filled: true,
        }))
    }

    #[test]
    fn perimeter_projection_follows_mirroring() {
        // 向右的箭头水平翻转后朝左：轮廓翻到了另一侧，周界投影要跟着翻过去。
        // 从右边来的连接线落在翻转之后图形的右边（箭杆尾部），不能落在镜像之前右边的尖角上
        let mut arrow = element_base(0.0, 0.0, 120.0, 60.0, 0.0);
        arrow.flip_h = true;
        assert_point(
            perimeter_point(&arrow, ShapeKind::ArrowRight, Point::new(200.0, 30.0)),
            120.0,
            30.0,
        );
        assert_point(
            perimeter_point(&arrow, ShapeKind::ArrowRight, Point::new(-80.0, 30.0)),
            0.0,
            30.0,
        );
        // 斜向：目标在中心右上方 (70, -10)。连接线穿过翻转之后仍在原位的箭杆上沿，落在 (63.75, 15)。
        // 旧实现不镜像方向：按镜像之前的轮廓求交再翻回来，给出 (56.25, 15)，偏离连接线 7.5
        let toward = Point::new(70.0, -10.0);
        assert_point(
            perimeter_point(&arrow, ShapeKind::ArrowRight, toward),
            63.75,
            15.0,
        );
        // 水平翻转的 V 形（尖角朝左、缺口朝右）：从右下方来的连接线从下臂的角 (60, 60) 进去
        let mut chevron = element_base(0.0, 0.0, 100.0, 60.0, 0.0);
        chevron.flip_h = true;
        assert_point(
            perimeter_point(&chevron, ShapeKind::ChevronRight, Point::new(80.0, 120.0)),
            60.0,
            60.0,
        );
        // 没翻转时（尖角朝右）同一条线落在下臂外侧的斜边上
        assert_point(
            perimeter_point(
                &plain_chevron(),
                ShapeKind::ChevronRight,
                Point::new(80.0, 120.0),
            ),
            400.0 / 7.0,
            360.0 / 7.0,
        );
        // 翻转叠加旋转：朝左的箭头再顺时针转 90°（箭头朝上），从下方来的连接线落在转了以后的箭杆尾部
        let mut rotated = element_base(0.0, 0.0, 120.0, 60.0, 90.0);
        rotated.flip_h = true;
        assert_point(
            perimeter_point(&rotated, ShapeKind::ArrowRight, Point::new(60.0, 120.0)),
            60.0,
            90.0,
        );
    }

    fn plain_chevron() -> ElementBase {
        element_base(0.0, 0.0, 100.0, 60.0, 0.0)
    }

    #[test]
    fn endpoints_resolve_on_the_flipped_figure() {
        let mut element = shape_element("a", 0.0, 0.0, 120.0, 60.0, 0.0, ShapeKind::ArrowRight);
        if let Element::Shape(shape) = &mut element {
            shape.base.flip_h = true;
        }
        let elements = vec![element];
        // Auto 端点朝右：落在翻转之后图形的右边
        let auto = Endpoint::Port {
            element_id: "a".to_string(),
            port: PortRef::Auto,
        };
        assert_point(
            resolve_endpoint(&elements, &auto, Point::new(300.0, 30.0)).unwrap(),
            120.0,
            30.0,
        );
        // 出线方向朝右（离开图形）
        let dir = endpoint_direction(&elements, &auto, Point::new(300.0, 30.0)).unwrap();
        assert_point(dir, 1.0, 0.0);
    }

    #[test]
    fn rounded_rect_perimeter_lands_on_the_arc() {
        // 160×100、圆角 16：从中心朝各个方向打，交点都落在圆角矩形的轮廓上（有符号距离为 0），
        // 而不是按直角矩形算、悬在圆角外面
        let base = element_base(0.0, 0.0, 160.0, 100.0, 0.0);
        let center = Point::new(80.0, 50.0);
        for direction in [
            Point::new(100.0, 60.0),
            Point::new(50.0, 50.0),
            Point::new(100.0, 50.0),
            Point::new(30.0, 100.0),
            Point::new(-70.0, 100.0),
            Point::new(-100.0, -20.0),
            Point::new(20.0, -100.0),
            Point::new(120.0, 119.0),
        ] {
            let hit = perimeter_point(&base, ShapeKind::RoundedRectangle, center.add(direction));
            // 在射线上
            let offset = hit.sub(center);
            assert!(
                offset.cross(direction).abs() < 1e-6,
                "{direction:?} → {hit:?} 不在射线上"
            );
            // 在轮廓上
            let distance =
                crate::engine::geom::hit::rounded_rect_sdf(hit.x, hit.y, 160.0, 100.0, 16.0);
            assert!(
                distance.abs() < 1e-6,
                "{direction:?} → {hit:?} 离轮廓 {distance}"
            );
        }
        // 具体：朝右下 45° 打落在下边 (130, 100)（直角矩形会给出角 (160, 100)，离圆弧 6.6）
        assert_point(
            perimeter_point(
                &base,
                ShapeKind::RoundedRectangle,
                center.add(Point::new(50.0, 50.0)),
            ),
            130.0,
            100.0,
        );
        // 尺寸退化成 0 或为负（不该出现，但文档里可能有）：不 panic，给得出有限的点
        for (w, h) in [(0.0, 0.0), (-160.0, -100.0), (f64::NAN, 100.0)] {
            let degenerate = element_base(0.0, 0.0, w, h, 0.0);
            for direction in PORT_DIRECTIONS {
                let hit = perimeter_point(&degenerate, ShapeKind::RoundedRectangle, direction);
                assert!(
                    !hit.x.is_nan() && !hit.y.is_nan() || w.is_nan(),
                    "{w}×{h} 朝 {direction:?} 打出 {hit:?}"
                );
            }
        }
        // 朝 (100, 60) 打落在右下角的圆弧上：圆弧的圆心 (144, 84)、半径 16
        let hit = perimeter_point(
            &base,
            ShapeKind::RoundedRectangle,
            center.add(Point::new(100.0, 60.0)),
        );
        assert!(
            (hit.dist(Point::new(144.0, 84.0)) - 16.0).abs() < 1e-6,
            "{hit:?}"
        );
        // 直边中点不受影响；半径按短边成比例（320×200 是 32），斜着打落在圆弧上
        assert_point(
            perimeter_point(&base, ShapeKind::RoundedRectangle, Point::new(500.0, 50.0)),
            160.0,
            50.0,
        );
        let big = element_base(0.0, 0.0, 320.0, 200.0, 0.0);
        let hit = perimeter_point(&big, ShapeKind::RoundedRectangle, Point::new(260.0, 200.0));
        assert_point(hit, 260.0, 200.0);
        let hit = perimeter_point(&big, ShapeKind::RoundedRectangle, Point::new(1000.0, 620.0));
        let distance = crate::engine::geom::hit::rounded_rect_sdf(hit.x, hit.y, 320.0, 200.0, 32.0);
        assert!(
            distance.abs() < 1e-6 && hit.x > 320.0 - 32.0 && hit.y > 200.0 - 32.0,
            "{hit:?} {distance}"
        );
        // 终止框是胶囊：朝右略偏下打落在右边的半圆上（圆心 (115, 25)、半径 25；轮廓是展平的折线，弦高 0.1 以内）
        let terminator = element_base(0.0, 0.0, 140.0, 50.0, 0.0);
        let hit = perimeter_point(&terminator, ShapeKind::Terminator, Point::new(300.0, 60.0));
        assert!(
            (hit.dist(Point::new(115.0, 25.0)) - 25.0).abs() < 0.15,
            "{hit:?}"
        );
        assert!(hit.x > 140.0 - 25.0 && hit.y > 25.0, "{hit:?}");
    }

    #[test]
    fn degenerate_centers_still_get_four_distinct_glue_points() {
        let distinct = |points: &[Point]| {
            for (index, point) in points.iter().enumerate() {
                for other in &points[..index] {
                    assert!(point.dist(*other) > 1e-6, "{points:?} 里有重合的胶点");
                }
            }
        };
        // 直角三角形：框中心恰好在斜边上。旧实现把「起点自己落在轮廓上」当成命中，四个胶点全落在中心
        let points = glue_points(
            &element_base(0.0, 0.0, 120.0, 100.0, 0.0),
            ShapeKind::RightTriangle,
        );
        distinct(&points);
        assert_point(points[0], 40.0, 100.0 / 3.0);
        assert_point(points[1], 80.0, 200.0 / 3.0);
        assert_point(points[2], 60.0, 100.0);
        assert_point(points[3], 0.0, 50.0);
        // 蝴蝶结（整理）：中心是两个三角形相触的腰。上下落在两个三角形的边上，左右落在视觉框的边上
        let points = glue_points(
            &element_base(0.0, 0.0, 80.0, 100.0, 0.0),
            ShapeKind::Collate,
        );
        assert_point(points[0], 40.0, 0.0);
        assert_point(points[1], 80.0, 50.0);
        assert_point(points[2], 40.0, 100.0);
        assert_point(points[3], 0.0, 50.0);
        // 排序：两个三角形相触，同理
        let points = glue_points(&element_base(0.0, 0.0, 120.0, 80.0, 0.0), ShapeKind::Sort);
        assert_point(points[0], 60.0, 0.0);
        assert_point(points[1], 120.0, 40.0);
        assert_point(points[2], 60.0, 80.0);
        assert_point(points[3], 0.0, 40.0);
        // V 形：框中心在缺口里。右胶点在尖角上（不是缺口的顶点），左胶点在缺口开口处
        let points = glue_points(
            &element_base(0.0, 0.0, 100.0, 60.0, 0.0),
            ShapeKind::ChevronRight,
        );
        assert_point(points[0], 50.0, 5.0);
        assert_point(points[1], 100.0, 30.0);
        assert_point(points[2], 50.0, 55.0);
        assert_point(points[3], 0.0, 30.0);
        // 折线箭头：框中心在图形外面的空当里，四个胶点都落在图形上且互不重合
        let points = glue_points(
            &element_base(0.0, 0.0, 80.0, 80.0, 0.0),
            ShapeKind::BentArrow,
        );
        distinct(&points);
        assert_point(points[0], 40.0, 5.0);
        assert_point(points[1], 50.0, 40.0);
        // 朝左取最外侧的边（箭杆左边），不是对着空当的箭杆右边
        assert_point(points[3], 0.0, 40.0);
        assert!(
            close_at(points[2].y, 80.0) && points[2].x > 0.0 && points[2].x < 30.0,
            "{points:?}"
        );
        // 全部内置符号：胶点两两不重合（含翻转之后）
        for kind in crate::engine::shapes::ALL {
            let (w, h) = (kind.width, kind.height);
            for (flip_h, flip_v) in [(false, false), (true, false), (false, true), (true, true)] {
                let mut base = element_base(0.0, 0.0, w, h, 0.0);
                base.flip_h = flip_h;
                base.flip_v = flip_v;
                let points = glue_points(&base, kind.kind);
                assert_eq!(points.len(), port_count(kind.kind), "{}", kind.kind.id());
                for (index, point) in points.iter().enumerate() {
                    for (other_index, other) in points.iter().enumerate().skip(index + 1) {
                        assert!(
                            point.dist(*other) > 1e-6,
                            "{} 翻转 ({flip_h}, {flip_v}) 的 {index} 号与 {other_index} 号胶点重合",
                            kind.kind.id()
                        );
                    }
                }
            }
        }
    }

    fn close_at(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-6
    }

    #[test]
    fn fixed_aspect_symbols_fall_back_on_their_own_box() {
        // 等比的蝴蝶结塞进 300×100：图形只占居中的 110–190，框中心正好是它的腰（在轮廓上）。
        // 左右没有轮廓可打：胶点落在图形实际占的框的边上（190 / 110），不是元素框的边（300 / 0），
        // 也不是腰本身（旧实现取离起点最近的顶点，左右两个胶点都落在中心、互相重合）
        let base = element_base(0.0, 0.0, 300.0, 100.0, 0.0);
        let points = glue_points(&base, bow_tie());
        assert_point(points[0], 150.0, 0.0);
        assert_point(points[1], 190.0, 50.0);
        assert_point(points[2], 150.0, 100.0);
        assert_point(points[3], 110.0, 50.0);
        // 上下两个方向打得中轮廓：三角形的底边
        assert_point(
            perimeter_point(&base, bow_tie(), Point::new(150.0, -40.0)),
            150.0,
            0.0,
        );
        // 朝右：同样落在图形的右边
        assert_point(
            perimeter_point(&base, bow_tie(), Point::new(260.0, 50.0)),
            190.0,
            50.0,
        );
        // 旋转 90° 以后：图形的右边在文档坐标的下方（绕中心 (150,50) 顺时针转 90°）
        let rotated = element_base(0.0, 0.0, 300.0, 100.0, 90.0);
        assert_point(
            perimeter_point(&rotated, bow_tie(), Point::new(150.0, 300.0)),
            150.0,
            90.0,
        );
    }

    #[test]
    fn ratio_ports_follow_flips() {
        // 比例点是按镜像之前的元素框记的：元素翻转后图形挪到另一侧，比例点跟着挪过去。
        // 旧实现不镜像比例点：图形翻过去了，点还留在原来那一侧
        let mut element = shape_element("r", 100.0, 100.0, 120.0, 60.0, 0.0, ShapeKind::Rectangle);
        if let Element::Shape(shape) = &mut element {
            shape.base.flip_h = true;
            shape.base.flip_v = true;
        }
        let elements = vec![element];
        let ratio = |x: f64, y: f64| Endpoint::Port {
            element_id: "r".to_string(),
            port: PortRef::Ratio {
                point: Point::new(x, y),
            },
        };
        // (0.25, 0.5)：没翻转在 (130, 130)；上下左右都翻转后挪到 (190, 130)
        assert_point(
            resolve_endpoint(&elements, &ratio(0.25, 0.5), Point::new(0.0, 0.0)).unwrap(),
            190.0,
            130.0,
        );
        // (0.5, 0.2)：没翻转在 (160, 112)；翻转后 (160, 148)
        assert_point(
            resolve_endpoint(&elements, &ratio(0.5, 0.2), Point::new(0.0, 0.0)).unwrap(),
            160.0,
            148.0,
        );
        // 出线方向朝路线上的下一点（与自定义连接点同一条规则）：点在 (190,130)，朝 (0,0) 去
        let toward = Point::new(0.0, 0.0);
        let direction = endpoint_direction(&elements, &ratio(0.25, 0.5), toward).unwrap();
        let reach = toward.sub(Point::new(190.0, 130.0)).length();
        assert_point(direction, -190.0 / reach, -130.0 / reach);
        // 没翻转时不变：仍在镜像之前的元素框上
        let plain = vec![shape_element(
            "r",
            100.0,
            100.0,
            120.0,
            60.0,
            0.0,
            ShapeKind::Rectangle,
        )];
        assert_point(
            resolve_endpoint(&plain, &ratio(0.25, 0.5), Point::new(0.0, 0.0)).unwrap(),
            130.0,
            130.0,
        );
    }

    /// 声明了连接点的符号包符号：可拉伸的方框，五个声明点（四个角的方向外加一个带绝对偏移的点）。
    fn declared_box() -> Geometry {
        let stencil = std::sync::Arc::new(crate::engine::stencil::StencilDef {
            text_frame: None,
            id: "box".to_string(),
            name: "box".to_string(),
            width: 100.0,
            height: 100.0,
            aspect: crate::engine::stencil::PackAspect::Variable,
            outline: "M0 0 H1 V1 H0 Z".to_string(),
            details: String::new(),
            filled: true,
        });
        let port = |x: f64, y: f64, name: &str, dx: f64, dy: f64| StencilPort {
            x,
            y,
            perimeter: false,
            name: name.to_string(),
            dx,
            dy,
        };
        Geometry::Stencil(
            stencil,
            std::sync::Arc::from(vec![
                port(0.0, 0.0, "NW", 0.0, 0.0),
                port(1.0, 0.0, "NE", 0.0, 0.0),
                port(1.0, 1.0, "SE", 0.0, 0.0),
                port(0.0, 1.0, "SW", 0.0, 0.0),
                port(0.5, 0.5, "mid", 10.0, -6.0),
            ]),
        )
    }

    #[test]
    fn declared_ports_replace_the_four_sides() {
        let geometry = declared_box();
        // 端口数取声明数：第五个声明点也是合法下标
        assert_eq!(port_count(&geometry), 5);
        assert_eq!(port_count(bow_tie()), 4, "没声明连接点的符号仍是四边中点");
        assert_eq!(port_count(Geometry::from(ShapeKind::Rectangle)), 4);

        let base = element_base(100.0, 100.0, 200.0, 100.0, 0.0);
        let points = glue_points(&base, geometry.clone());
        assert_eq!(points.len(), 5);
        // 比例坐标乘元素宽高；绝对偏移原样加上，不随元素大小缩放
        assert_point(points[0], 100.0, 100.0);
        assert_point(points[1], 300.0, 100.0);
        assert_point(points[2], 300.0, 200.0);
        assert_point(points[3], 100.0, 200.0);
        assert_point(points[4], 210.0, 144.0);
        assert!(fixed_port(geometry.clone(), 200.0, 100.0, 5).is_none());

        // 声明点跟着图形镜像：水平翻转后 NW 落到右上，带偏移的点挪到中线左侧
        let mut flipped = element_base(100.0, 100.0, 200.0, 100.0, 0.0);
        flipped.flip_h = true;
        let points = glue_points(&flipped, geometry.clone());
        assert_point(points[0], 300.0, 100.0);
        assert_point(points[4], 190.0, 144.0);

        // 也跟着旋转：绕中心 (200,150) 顺时针转 90°，左上角 (100,100) 转到 (250,50)
        let rotated = element_base(100.0, 100.0, 200.0, 100.0, 90.0);
        assert_point(glue_points(&rotated, geometry)[0], 250.0, 50.0);
    }

    #[test]
    fn port_facing_picks_the_port_that_faces_a_direction() {
        let base = element_base(0.0, 0.0, 120.0, 60.0, 0.0);
        // 没翻转的矩形：朝右就是右边的 1 号
        assert_eq!(
            port_facing(&base, ShapeKind::Rectangle, Point::new(1.0, 0.0)),
            Some(1)
        );
        // 零方向找不到端口
        assert_eq!(port_facing(&base, ShapeKind::Rectangle, Point::ZERO), None);

        // 水平翻转的右箭头：尖角朝左，朝右的是箭杆尾部——没翻转时的左胶点（3 号）翻到了右边
        let mut arrow = element_base(0.0, 0.0, 120.0, 60.0, 0.0);
        arrow.flip_h = true;
        assert_eq!(
            port_facing(&arrow, ShapeKind::ArrowRight, Point::new(1.0, 0.0)),
            Some(3)
        );
        assert_eq!(
            port_facing(&arrow, ShapeKind::ArrowRight, Point::new(-1.0, 0.0)),
            Some(1)
        );
        // 顺时针转 90°：元素自己的上边（0 号）转到了屏幕的右侧
        let rotated = element_base(0.0, 0.0, 120.0, 60.0, 90.0);
        assert_eq!(
            port_facing(&rotated, ShapeKind::Rectangle, Point::new(1.0, 0.0)),
            Some(0)
        );

        // 声明了连接点的符号：朝右下的是 SE 那个声明点（按声明顺序是 2 号）
        assert_eq!(
            port_facing(&base, declared_box(), Point::new(1.0, 1.0)),
            Some(2)
        );
    }

    // ---- 自定义连接点 ----

    /// 带两个自定义连接点的矩形：元素框 (100,100) 200×100，自定义点 (0.25, 0) 与 (1, 0.3)。
    fn shape_with_custom_ports(rotation: f64, flip_h: bool, flip_v: bool) -> Element {
        let mut element = shape_element(
            "r",
            100.0,
            100.0,
            200.0,
            100.0,
            rotation,
            ShapeKind::Rectangle,
        );
        if let Element::Shape(shape) = &mut element {
            shape.base.flip_h = flip_h;
            shape.base.flip_v = flip_v;
            shape.ports = vec![
                CustomPort {
                    x: 0.25,
                    y: 0.0,
                    name: None,
                },
                CustomPort {
                    x: 1.0,
                    y: 0.3,
                    name: Some("出".to_string()),
                },
            ];
        }
        element
    }

    fn index_port(element: &str, index: u32) -> Endpoint {
        Endpoint::Port {
            element_id: element.to_string(),
            port: PortRef::Index { index },
        }
    }

    /// 单位方向：`from` → `to`。
    fn heading(from: Point, to: Point) -> Point {
        let span = to.sub(from);
        span.scale(1.0 / span.length())
    }

    #[test]
    fn custom_ports_follow_the_geometry_ports_in_the_table() {
        let element = shape_with_custom_ports(0.0, false, false);
        let Element::Shape(shape) = &element else {
            panic!("应是图形")
        };
        let table = PortTable::of(shape);
        assert_eq!(table.base_count(), 4, "矩形没有声明点：四边中点");
        assert_eq!(table.custom().len(), 2);
        assert_eq!(port_count(PortTable::of(shape)), 6);
        // 自定义连接点是表里的第 4、5 个（局部坐标）；第 6 个不存在
        assert_point(
            fixed_port(PortTable::of(shape), 200.0, 100.0, 4).expect("第 4 个"),
            50.0,
            0.0,
        );
        assert_point(
            fixed_port(PortTable::of(shape), 200.0, 100.0, 5).expect("第 5 个"),
            200.0,
            30.0,
        );
        assert!(fixed_port(PortTable::of(shape), 200.0, 100.0, 6).is_none());
        // 不带自定义连接点的表照旧是四个
        assert_eq!(port_count(ShapeKind::Rectangle), 4);
        let glue = glue_points(&shape.base, PortTable::of(shape));
        assert_eq!(glue.len(), 6);
        assert_point(glue[4], 150.0, 100.0);
        assert_point(glue[5], 300.0, 130.0);
        // 端点按同一个下标解析到同一个位置
        let elements = vec![element];
        assert_point(
            resolve_endpoint(&elements, &index_port("r", 5), Point::ZERO).expect("解析"),
            300.0,
            130.0,
        );
    }

    #[test]
    fn custom_ports_mirror_and_rotate_with_the_shape() {
        // 水平翻转：比例点是按镜像之前的框记的，(0.25, 0) 挪到 0.75 处 → (250,100)；
        // (1, 0.3) 挪到左边 → (100,130)
        let element = shape_with_custom_ports(0.0, true, false);
        let Element::Shape(shape) = &element else {
            panic!("应是图形")
        };
        let glue = glue_points(&shape.base, PortTable::of(shape));
        assert_point(glue[4], 250.0, 100.0);
        assert_point(glue[5], 100.0, 130.0);
        // 镜像之上再顺时针转 90°（绕中心 (200,150)）：(250,100) → (250,200)，(100,130) → (220,50)
        let element = shape_with_custom_ports(90.0, true, false);
        let Element::Shape(shape) = &element else {
            panic!("应是图形")
        };
        let glue = glue_points(&shape.base, PortTable::of(shape));
        assert_point(glue[4], 250.0, 200.0);
        assert_point(glue[5], 220.0, 50.0);
        // 画标记用的文档坐标、胶点、端点解析是同一个位置
        let dots = custom_port_points(&shape.base, &shape.ports);
        let elements = vec![element];
        for (index, dot) in dots.into_iter().enumerate() {
            let resolved =
                resolve_endpoint(&elements, &index_port("r", index as u32 + 4), Point::ZERO)
                    .expect("解析");
            assert_point(resolved, dot.x, dot.y);
            assert_point(glue[index + 4], dot.x, dot.y);
        }
    }

    #[test]
    fn ratio_of_is_the_inverse_of_custom_port_points() {
        // 页面坐标 → 比例坐标：旋转、镜像都抵消掉，存回去的仍是原来的比例
        for (rotation, flip_h, flip_v) in
            [(0.0, false, false), (30.0, true, false), (90.0, true, true)]
        {
            let element = shape_with_custom_ports(rotation, flip_h, flip_v);
            let Element::Shape(shape) = &element else {
                panic!("应是图形")
            };
            for (index, at) in custom_port_points(&shape.base, &shape.ports)
                .into_iter()
                .enumerate()
            {
                let ratio = ratio_of(&shape.base, at);
                assert!(
                    (ratio.x - shape.ports[index].x).abs() < 1e-9
                        && (ratio.y - shape.ports[index].y).abs() < 1e-9,
                    "{rotation}° {flip_h}/{flip_v}：{at:?} → {ratio:?}，应是 {:?}",
                    shape.ports[index]
                );
            }
        }
    }

    #[test]
    fn ratio_of_snaps_to_the_edges_and_stays_inside_the_box() {
        let base = element_base(100.0, 100.0, 200.0, 100.0, 0.0);
        let ratio = ratio_of(&base, Point::new(140.0, 100.6));
        assert_eq!((ratio.x, ratio.y), (0.2, 0.0), "离上边不到 1pt：贴到边上");
        let ratio = ratio_of(&base, Point::new(299.5, 150.0));
        assert_eq!((ratio.x, ratio.y), (1.0, 0.5), "离右边不到 1pt：贴到边上");
        // 框外的点夹回框里
        let ratio = ratio_of(&base, Point::new(900.0, -50.0));
        assert_eq!((ratio.x, ratio.y), (1.0, 0.0));
        let ratio = ratio_of(&base, Point::new(50.0, 300.0));
        assert_eq!((ratio.x, ratio.y), (0.0, 1.0));
        // 框里的点按比例记
        let ratio = ratio_of(&base, Point::new(190.0, 180.0));
        assert!((ratio.x - 0.45).abs() < 1e-9 && (ratio.y - 0.8).abs() < 1e-9);
    }

    #[test]
    fn custom_ports_exit_toward_the_next_route_point() {
        let elements = vec![shape_with_custom_ports(0.0, false, false)];
        // 右边上的自定义连接点 (300,130)：下一点在右下方，线就直接朝它去
        let right = Point::new(300.0, 130.0);
        let next = Point::new(400.0, 200.0);
        let exit = endpoint_direction(&elements, &index_port("r", 5), next).expect("出线方向");
        assert_point(exit, heading(right, next).x, heading(right, next).y);
        // 下一点在这条边的背后（照直走会穿进自己的图形）：改用朝外的法线（元素中心 → 端口）
        let out = heading(Point::new(200.0, 150.0), right);
        let exit = endpoint_direction(&elements, &index_port("r", 5), Point::new(50.0, 130.0))
            .expect("出线方向");
        assert_point(exit, out.x, out.y);
        // 上边上的 (150,100)：朝上去是朝下一点；朝下（框后面）是朝上的法线
        let top = Point::new(150.0, 100.0);
        let up = heading(top, Point::new(170.0, 40.0));
        let exit = endpoint_direction(&elements, &index_port("r", 4), Point::new(170.0, 40.0))
            .expect("出线方向");
        assert_point(exit, up.x, up.y);
        let out = heading(Point::new(200.0, 150.0), top);
        let exit = endpoint_direction(&elements, &index_port("r", 4), Point::new(160.0, 140.0))
            .expect("出线方向");
        assert_point(exit, out.x, out.y);
    }

    #[test]
    fn a_port_in_the_middle_of_the_shape_exits_toward_the_next_point() {
        let mut element = shape_with_custom_ports(0.0, false, false);
        if let Element::Shape(shape) = &mut element {
            shape.ports.push(CustomPort {
                x: 0.5,
                y: 0.5,
                name: None,
            });
        }
        let elements = vec![element];
        // 正中的点 (200,150) 恰好是元素中心：「离开中心」是零向量，出线只能朝下一点
        let exit = endpoint_direction(&elements, &index_port("r", 6), Point::new(260.0, 150.0))
            .expect("出线方向");
        assert_point(exit, 1.0, 0.0);
        // 下一点与它重合：没有方向可朝，退回朝上
        let exit = endpoint_direction(&elements, &index_port("r", 6), Point::new(200.0, 150.0))
            .expect("出线方向");
        assert_point(exit, 0.0, -1.0);
    }

    #[test]
    fn a_ratio_point_and_a_custom_port_at_the_same_place_behave_the_same() {
        // 删掉自定义连接点时，钉在它上面的端点改成同位置的比例点：位置、出线方向都要一样，
        // 连接线才不会跳
        let ratio_port = |x: f64, y: f64| Endpoint::Port {
            element_id: "r".to_string(),
            port: PortRef::Ratio {
                point: Point::new(x, y),
            },
        };
        let nexts = [
            Point::new(400.0, 200.0),
            Point::new(50.0, 130.0),
            Point::new(170.0, 40.0),
            Point::new(60.0, 400.0),
        ];
        for (rotation, flip_h, flip_v) in [(0.0, false, false), (35.0, true, false)] {
            let elements = vec![shape_with_custom_ports(rotation, flip_h, flip_v)];
            for (custom, x, y) in [(4u32, 0.25, 0.0), (5, 1.0, 0.3)] {
                for next in nexts {
                    let as_custom = resolve_endpoint(&elements, &index_port("r", custom), next);
                    let as_ratio = resolve_endpoint(&elements, &ratio_port(x, y), next);
                    assert_point(
                        as_custom.expect("位置"),
                        as_ratio.expect("位置").x,
                        as_ratio.expect("位置").y,
                    );
                    let as_custom = endpoint_direction(&elements, &index_port("r", custom), next)
                        .expect("出线方向");
                    let as_ratio =
                        endpoint_direction(&elements, &ratio_port(x, y), next).expect("出线方向");
                    assert_point(as_custom, as_ratio.x, as_ratio.y);
                }
            }
        }
    }

    #[test]
    fn port_facing_sees_custom_ports() {
        let element = shape_with_custom_ports(0.0, false, false);
        let Element::Shape(shape) = &element else {
            panic!("应是图形")
        };
        // 正右方：右边中点最对得上
        assert_eq!(
            port_facing(&shape.base, PortTable::of(shape), Point::new(1.0, 0.0)),
            Some(1)
        );
        // 右上方向：右上的自定义连接点 (300,130) 比上边中点、右边中点都对得准
        assert_eq!(
            port_facing(&shape.base, PortTable::of(shape), Point::new(2.0, -1.0)),
            Some(5)
        );
        // 左上：左上的自定义连接点 (150,100)
        assert_eq!(
            port_facing(&shape.base, PortTable::of(shape), Point::new(-1.0, -2.0)),
            Some(4)
        );
        // 镜像之后下标不变（还是那两个自定义连接点），位置挪到镜像过去的那一侧
        let element = shape_with_custom_ports(0.0, true, false);
        let Element::Shape(shape) = &element else {
            panic!("应是图形")
        };
        assert_eq!(
            port_facing(&shape.base, PortTable::of(shape), Point::new(1.0, -2.0)),
            Some(4)
        );
    }
}
