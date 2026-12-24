//! 双击绘图工具输入实际尺寸。使用可编辑的内置图形、路径和自由端直线。
use super::{
    geom::{Bounds, Point},
    layers,
    model::{
        Arrowhead, ConnectorElement, ConnectorKind, Element, ElementBase, Endpoint, Fill,
        LineStyle, Page, ShapeElement,
    },
    ops,
    shapes::{
        self,
        path::{self, PathCmd},
        ShapeKind,
    },
};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::f64::consts::TAU;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PrecisionTool.ts")]
pub enum PrecisionTool {
    Rectangle,
    RoundedRectangle,
    Ellipse,
    Pentagon,
    Star5,
    Line,
    QuarterArc,
    Spiral,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PrecisionDraw.ts")]
pub struct PrecisionDraw {
    pub tool: PrecisionTool,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
    pub inner: f64,
    pub count: u16,
    pub angle: f64,
    pub clockwise: bool,
    pub closed: bool,
}
fn invalid() -> AppError {
    AppError::InvalidInput("请检查绘图工具的参数".into())
}
impl PrecisionDraw {
    fn element(self, at: Point) -> AppResult<Element> {
        let Self {
            tool,
            width: w,
            height: h,
            radius: r,
            inner,
            count,
            angle,
            clockwise,
            closed,
        } = self;
        if ![at.x, at.y, w, h, r, inner, angle]
            .iter()
            .all(|n| n.is_finite() && n.abs() <= 1e6)
        {
            return Err(invalid());
        }
        let length = |v: f64| (1. ..=10000.).contains(&v);
        let direction = if clockwise { 1. } else { -1. };
        use PrecisionTool::*;
        let shape =
            |kind, w: f64, h: f64| ShapeElement::new(at.x - w / 2., at.y - h / 2., w, h, kind);
        let mut out = match tool {
            Line if length(w) => {
                let (s, c) = angle.to_radians().sin_cos();
                let half = Point::new(w * c / 2., w * s / 2.);
                return Ok(Element::Connector(ConnectorElement {
                    base: ElementBase::new(0., 0., 0., 0.),
                    start: Endpoint::Free {
                        point: at.sub(half),
                    },
                    end: Endpoint::Free {
                        point: at.add(half),
                    },
                    connector: ConnectorKind::Straight,
                    style: LineStyle {
                        end_arrow: Arrowhead::None,
                        ..Default::default()
                    },
                    waypoints: vec![],
                    text: None,
                    avoid: false,
                    samples: vec![],
                    added: None,
                    lane_divider: None,
                    topic_relation: None,
                    detached_dirs: None,
                    parallel: None,
                }));
            }
            Rectangle | Ellipse if length(w) && length(h) => shape(
                if tool == Rectangle {
                    ShapeKind::Rectangle
                } else {
                    ShapeKind::Ellipse
                },
                w,
                h,
            ),
            RoundedRectangle if length(w) && length(h) && (0.1..=w.min(h) / 2.).contains(&r) => {
                let mut s = shape(ShapeKind::RoundedRectangle, w, h);
                let path = path::parse(&shapes::round_rect_path(w, h, r));
                s.outline =
                    Some(path::emit(&path::scale_translate(&path, 1. / w, 1. / h, 0., 0.)).into());
                s
            }
            Pentagon | Star5
                if length(r)
                    && (3..=128).contains(&count)
                    && (tool == Pentagon || (inner >= 0.1 && inner < r)) =>
            {
                let n = if tool == Star5 { count * 2 } else { count };
                let points: Vec<_> = (0..n)
                    .map(|i| {
                        let radius = if tool == Star5 && i % 2 == 1 {
                            inner
                        } else {
                            r
                        };
                        let (sin, cos) = ((angle - 90.).to_radians()
                            + TAU * f64::from(i) / f64::from(n))
                        .sin_cos();
                        Point::new(radius * cos, radius * sin)
                    })
                    .collect();
                let bounds = Bounds::from_points(points.iter().copied()).ok_or_else(invalid)?;
                let (w, h) = (bounds.width(), bounds.height());
                let mut s = shape(ShapeKind::Rectangle, w, h);
                let mut cmds = vec![PathCmd::Move(points[0])];
                cmds.extend(points.into_iter().skip(1).map(PathCmd::Line));
                cmds.push(PathCmd::Close);
                s.outline = Some(
                    path::emit(&path::scale_translate(
                        &cmds,
                        1. / w,
                        1. / h,
                        -bounds.min_x / w,
                        -bounds.min_y / h,
                    ))
                    .into(),
                );
                s
            }
            QuarterArc if length(w) && length(h) && (1. ..=360.).contains(&angle) => {
                let mut s = shape(ShapeKind::Rectangle, w * 2., h * 2.);
                let mut cmds = vec![PathCmd::Move(Point::new(1., 0.5))];
                for step in [0.5, 1.] {
                    let (sn, cs) = (angle.to_radians() * direction * step).sin_cos();
                    cmds.push(PathCmd::Arc {
                        rx: 0.5,
                        ry: 0.5,
                        rotation: 0.,
                        large: false,
                        sweep: clockwise,
                        to: Point::new(0.5 + cs / 2., 0.5 + sn / 2.),
                    });
                }
                if closed {
                    cmds.push(PathCmd::Line(Point::new(0.5, 0.5)));
                    cmds.push(PathCmd::Close);
                } else {
                    s.style.fill = Fill::none();
                }
                s.outline = Some(path::emit(&cmds).into());
                s
            }
            Spiral if length(r) && (1..=32).contains(&count) && (0. ..r).contains(&inner) => {
                let n = usize::from(count) * 8;
                let step = direction * TAU / 8.;
                let delta = 0.5 * (1. - inner / r) / n as f64;
                let point = |i: usize, k: f64| {
                    let (sn, cs) = (angle.to_radians() + step * i as f64).sin_cos();
                    let rad = inner / (2. * r) + delta * i as f64;
                    Point::new(
                        0.5 + rad * cs + k * (delta * cs - step * rad * sn),
                        0.5 + rad * sn + k * (delta * sn + step * rad * cs),
                    )
                };
                let mut cmds = vec![PathCmd::Move(point(0, 0.))];
                for i in 1..=n {
                    cmds.push(PathCmd::Cubic(
                        point(i - 1, 1. / 3.),
                        point(i, -1. / 3.),
                        point(i, 0.),
                    ));
                }
                let mut s = shape(ShapeKind::Rectangle, r * 2., r * 2.);
                s.style.fill = Fill::none();
                s.outline = Some(path::emit(&cmds).into());
                s
            }
            _ => return Err(invalid()),
        };
        if matches!(tool, Rectangle | RoundedRectangle | Ellipse) {
            out.base.rotation = angle.rem_euclid(360.);
        }
        Ok(Element::Shape(out))
    }
}
pub fn plan(page: &Page, at: Point, data: PrecisionDraw) -> AppResult<ops::ChangeSet> {
    if !layers::is_usable(page, page.active_layer.as_deref()) {
        return Err(invalid());
    }
    let mut e = data.element(at)?;
    layers::assign_target(page, &mut e);
    Ok(ops::insert_elements(page, &[e]))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(tool: PrecisionTool) -> PrecisionDraw {
        PrecisionDraw {
            tool,
            width: 120.,
            height: 80.,
            radius: 30.,
            inner: 12.,
            count: 7,
            angle: 45.,
            clockwise: true,
            closed: false,
        }
    }
    #[test]
    fn independent_lengths_counts_and_directions() {
        let center = Point::new(90., 120.);
        let Element::Connector(line) = sample(PrecisionTool::Line).element(center).unwrap() else {
            panic!()
        };
        let (Endpoint::Free { point: a }, Endpoint::Free { point: b }) = (line.start, line.end)
        else {
            panic!()
        };
        assert!((a.sub(b).length() - 120.).abs() < 1e-6);
        assert_eq!(line.style.end_arrow, Arrowhead::None);
        let cmds = |draft: PrecisionDraw| {
            let Element::Shape(s) = draft.element(center).unwrap() else {
                panic!()
            };
            path::parse_strict(&s.outline.unwrap()).unwrap()
        };
        assert_eq!(cmds(sample(PrecisionTool::Pentagon)).len(), 8);
        assert_eq!(cmds(sample(PrecisionTool::Star5)).len(), 15);
        let mut d = sample(PrecisionTool::Spiral);
        assert_eq!(cmds(d).len(), 57);
        let before = cmds(d);
        d.clockwise = false;
        assert_ne!(cmds(d), before);
        d.tool = PrecisionTool::QuarterArc;
        assert!(!matches!(cmds(d).last(), Some(PathCmd::Close)));
        d.closed = true;
        assert!(matches!(cmds(d).last(), Some(PathCmd::Close)));
        d.angle = 361.;
        assert!(d.element(center).is_err());
        d.tool = PrecisionTool::RoundedRectangle;
        d.radius = 41.;
        assert!(d.element(center).is_err());
        d.tool = PrecisionTool::Star5;
        d.count = 2;
        assert!(d.element(center).is_err());
    }
}
