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
    #[serde(default)]
    #[ts(optional)]
    pub inset_percent: Option<f64>,
    #[serde(default)]
    #[ts(optional)]
    pub decay_percent: Option<f64>,
    #[serde(default)]
    #[ts(optional)]
    pub quarters: Option<u16>,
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
            inset_percent,
            decay_percent,
            quarters,
        } = self;
        use PrecisionTool::*;
        let inner = match inset_percent {
            Some(v) if tool == Star5 && (0.1..=99.).contains(&v) => r * (1. - v / 100.),
            Some(_) => return Err(invalid()),
            None => inner,
        };
        let decay = match (decay_percent, quarters) {
            (Some(v), Some(q))
                if tool == Spiral && (0.1..=99.).contains(&v) && (1..=128).contains(&q) =>
            {
                let rate = (-v / 100.).ln_1p() / 8.;
                let n = usize::from(q) * 2;
                // 末端过小会使多个控制点在路径输出精度下重合。
                if (rate * n as f64).exp() * r.min(500.) < 0.1 {
                    return Err(invalid());
                }
                Some((rate, n))
            }
            (None, None) => None,
            _ => return Err(invalid()),
        };
        if ![at.x, at.y, w, h, r, inner, angle]
            .iter()
            .all(|n| n.is_finite() && n.abs() <= 1e6)
        {
            return Err(invalid());
        }
        let length = |v: f64| (1. ..=10000.).contains(&v);
        let direction = if clockwise { 1. } else { -1. };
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
                    flow_animation: None,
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
            Spiral
                if length(r)
                    && (decay.is_some()
                        || ((1..=32).contains(&count) && (0. ..r).contains(&inner))) =>
            {
                let n = decay.map_or(usize::from(count) * 8, |(_, n)| n);
                let step = direction * TAU / 8.;
                let delta = 0.5 * (1. - inner / r) / n as f64;
                let point = |i: usize, k: f64| {
                    let (sn, cs) = (angle.to_radians() + step * i as f64).sin_cos();
                    // 极径和一阶导数共同确定每段三次曲线的切线。
                    let (rad, delta) = if let Some((rate, _)) = decay {
                        let radius = 0.5 * (rate * i as f64).exp();
                        (radius, rate * radius)
                    } else {
                        (inner / (2. * r) + delta * i as f64, delta)
                    };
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
    if !page.auto_expand {
        // 精确尺寸不可缩放。按旋转后的外框或直线的实际端点平移，预览和落图共用。
        let paper = Bounds::from_rect(0., 0., page.size.width, page.size.height);
        let bounds = match &e {
            Element::Connector(line) => super::render::connector_bounds(page, line),
            _ => super::geom::element_bounds(e.base()),
        };
        let shift =
            ops::transform_shift(paper, bounds, paper, std::iter::once(&e)).ok_or_else(|| {
                AppError::InvalidInput("绘图尺寸超出固定纸张，请减小尺寸或开启自动扩展".into())
            })?;
        if shift != Point::ZERO {
            e = ops::translate_element(&e, shift.x, shift.y);
        }
    }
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
            inset_percent: None,
            decay_percent: None,
            quarters: None,
        }
    }
    #[test]
    fn fixed_sheet_keeps_exact_geometry_inside_or_rejects_oversize() {
        use super::super::{geom::element_bounds, model::PageSize, render::connector_bounds};
        use PrecisionTool::*;
        let mut page = Page::new(
            "精确绘图",
            PageSize {
                width: 300.,
                height: 200.,
            },
        );
        page.auto_expand = false;
        let paper = Bounds::from_rect(0., 0., 300., 200.).expand(1e-8);
        for tool in [
            Rectangle,
            RoundedRectangle,
            Ellipse,
            Pentagon,
            Star5,
            Line,
            QuarterArc,
            Spiral,
        ] {
            let data = sample(tool);
            let bounds = |e: &Element| match e {
                Element::Connector(line) => connector_bounds(&page, line),
                _ => element_bounds(e.base()),
            };
            for at in [Point::new(1., 199.), Point::new(299., 1.)] {
                let orig = bounds(&data.element(at).unwrap());
                let plan = plan(&page, at, data).unwrap();
                let actual = bounds(plan.elements[0].after.as_ref().unwrap());
                assert!(paper.contains(actual), "{tool:?} {actual:?}");
                assert!((orig.width() - actual.width()).abs() < 1e-8);
                assert!((orig.height() - actual.height()).abs() < 1e-8);
            }
        }
        let mut rect = sample(Rectangle);
        rect.width = 600.;
        assert!(plan(&page, Point::ZERO, rect).is_err());
        page.auto_expand = true;
        assert!(plan(&page, Point::ZERO, rect).is_ok());
    }

    #[test]
    fn star_depth_and_spiral_quarters() {
        let center = Point::new(120., 120.);
        let mut star = sample(PrecisionTool::Star5);
        let outline = |data: PrecisionDraw| {
            let Element::Shape(s) = data.element(center).unwrap() else {
                panic!()
            };
            path::parse_strict(&s.outline.unwrap()).unwrap()
        };
        let exact = outline(star);
        star.inset_percent = Some(60.);
        assert_eq!(outline(star), exact);
        star.inset_percent = Some(100.);
        assert!(star.element(center).is_err());
        let mut spiral = sample(PrecisionTool::Spiral);
        spiral.angle = 0.;
        spiral.decay_percent = Some(50.);
        assert!(spiral.element(center).is_err());
        spiral.quarters = Some(5);
        let commands = outline(spiral);
        assert_eq!(commands.len(), 11);
        let PathCmd::Cubic(_, _, one) = commands[8] else {
            panic!()
        };
        assert!((one.x - 0.75).abs() < 1e-6 && (one.y - 0.5).abs() < 1e-6);
        spiral.clockwise = false;
        assert_ne!(commands, outline(spiral));
        spiral.quarters = Some(128);
        assert!(spiral.element(center).is_err());
        spiral.quarters = Some(0);
        assert!(spiral.element(center).is_err());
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
