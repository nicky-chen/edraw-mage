//! mxGraph 比例、偏移与周界投影在镜像和旋转之前的局部坐标系中解释。
use crate::engine::{
    geom::Point,
    model::{CustomPort, Element, ElementBase, PortRef, ShapeElement, ShapeKind},
    ports::{self, PortTable},
    shapes::Geometry,
};

#[derive(Clone, Copy)]
pub(super) struct Constraint {
    pub ratio: Point,
    pub offset: Point,
    pub perimeter: bool,
}

fn frame(base: &ElementBase) -> ElementBase {
    ElementBase::new(0., 0., base.width, base.height)
}

fn same(a: Point, b: Point) -> bool {
    (a.x - b.x).abs() < 1e-6 && (a.y - b.y).abs() < 1e-6
}

impl Constraint {
    fn local(self, base: &ElementBase, geometry: &Geometry) -> Point {
        let p = Point::new(self.ratio.x * base.width, self.ratio.y * base.height).add(self.offset);
        if self.perimeter && !same(p, Point::new(base.width / 2., base.height / 2.)) {
            ports::perimeter_point(base, geometry.clone(), p)
        } else {
            p
        }
    }

    pub fn bind(self, element: &Element) -> PortRef {
        let base = frame(element.base());
        let geometry = if let Element::Shape(s) = element {
            Geometry::of(s)
        } else {
            Geometry::Builtin(ShapeKind::Rectangle)
        };
        let point = self.local(&base, &geometry);
        let point = Point::new(
            (point.x / base.width).clamp(0., 1.),
            (point.y / base.height).clamp(0., 1.),
        );
        if let Element::Shape(shape) = element {
            if let Some(at) = shape
                .ports
                .iter()
                .position(|p| same(Point::new(p.x, p.y), point))
            {
                return PortRef::Index {
                    index: (PortTable::of(shape).base_count() + at) as u32,
                };
            }
        }
        PortRef::Ratio { point }
    }
}

/// 保留符号定义的固定端口。不能解析的声明不影响其他连接点或页面。
pub(super) fn append(shape: &mut ShapeElement, json: &str) -> bool {
    let Ok(serde_json::Value::Array(rows)) = serde_json::from_str(json) else {
        return false;
    };
    let base = frame(&shape.base);
    let geometry = Geometry::of(shape);
    let mut points = ports::glue_points(&base, &geometry);
    let mut complete = !rows.is_empty() && rows.len() <= 256;
    for row in rows.iter().take(256) {
        let Some(values) = row.as_array().filter(|v| (2..=5).contains(&v.len())) else {
            complete = false;
            continue;
        };
        let mut fields = [0., 0., 1., 0., 0.];
        let mut valid = true;
        for (target, value) in fields.iter_mut().zip(values) {
            match value.as_f64() {
                Some(n) if n.is_finite() && n.abs() <= 1_000_000. => *target = n,
                _ => valid = false,
            }
        }
        let [x, y, perimeter, dx, dy] = fields;
        if !valid
            || !(0.0..=1.0).contains(&x)
            || !(0.0..=1.0).contains(&y)
            || !matches!(perimeter, 0. | 1.)
        {
            complete = false;
            continue;
        }
        let point = Constraint {
            ratio: Point::new(x, y),
            offset: Point::new(dx * super::graph::PT, dy * super::graph::PT),
            perimeter: perimeter != 0.,
        }
        .local(&base, &geometry);
        if points.iter().any(|p| same(*p, point)) {
            continue;
        }
        let (x, y) = (point.x / base.width, point.y / base.height);
        if !(-1e-6..=1.000001).contains(&x) || !(-1e-6..=1.000001).contains(&y) {
            complete = false;
            continue;
        }
        points.push(point);
        shape.ports.push(CustomPort {
            x: x.clamp(0., 1.),
            y: y.clamp(0., 1.),
            name: None,
        });
    }
    complete
}
