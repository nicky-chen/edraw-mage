//! 路径编辑。锚点和曲柄使用页面坐标，提交时回到图形自身坐标。
use super::{
    geom::{self, Bounds, Point},
    model::{Fill, ShapeElement, ShapeKind},
    shapes::{
        self,
        path::{self, PathCmd},
        Geometry,
    },
    stencil,
};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PathNode.ts")]
pub struct PathNode {
    pub point: Point,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub incoming: Option<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub outgoing: Option<Point>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PathOp.ts")]
pub enum PathOp {
    Draw {
        nodes: Vec<PathNode>,
        closed: bool,
    },
    Inspect,
    Move {
        index: u32,
        part: HandlePart,
        point: Point,
        origin: Point,
    },
    Convert {
        index: u32,
    },
    Remove {
        index: u32,
    },
    Add {
        point: Point,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/HandlePart.ts")]
pub enum HandlePart {
    Anchor,
    Incoming,
    Outgoing,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PathPreview.ts")]
pub struct PathPreview {
    pub path: String,
    pub nodes: Vec<PathNode>,
}

#[derive(Clone, PartialEq)]
struct Curve {
    nodes: Vec<PathNode>,
    closed: bool,
}

fn invalid() -> AppError {
    AppError::InvalidInput("不能修改此路径或锚点".into())
}
fn corner(point: Point) -> PathNode {
    PathNode {
        point,
        incoming: None,
        outgoing: None,
    }
}
fn reflect(center: Point, point: Point) -> Point {
    center.scale(2.0).sub(point)
}
fn read(shape: &ShapeElement) -> Vec<Curve> {
    let b = &shape.base;
    // 编辑原顶点，显示用的圆弧不写回轮廓，避免每次编辑都多出切点。
    let geo = Geometry::original(shape);
    let view = geo.flipped(b.flip_h, b.flip_v);
    let world = |p| geom::to_document(b, view.map(b.width, b.height, p));
    let commands = match &geo {
        Geometry::Path(d) => path::scale_translate(&path::parse(d), b.width, b.height, 0., 0.),
        _ => path::parse(&shapes::shape_path(geo.clone(), b.width, b.height)),
    };
    let mut curves = Vec::new();
    let mut nodes: Vec<PathNode> = Vec::new();
    let mut pos = Point::ZERO;
    for cmd in commands {
        match cmd {
            PathCmd::Move(p) => {
                if !nodes.is_empty() {
                    curves.push(Curve {
                        nodes: std::mem::take(&mut nodes),
                        closed: false,
                    })
                }
                nodes.push(corner(world(p)));
                pos = p;
            }
            PathCmd::Line(p) => {
                nodes.push(corner(world(p)));
                pos = p;
            }
            PathCmd::Quad(c, p) => {
                if let Some(prev) = nodes.last_mut() {
                    prev.outgoing = Some(world(pos.lerp(c, 2. / 3.)));
                }
                let mut n = corner(world(p));
                n.incoming = Some(world(p.lerp(c, 2. / 3.)));
                nodes.push(n);
                pos = p;
            }
            PathCmd::Cubic(c, d, p) => {
                if let Some(prev) = nodes.last_mut() {
                    prev.outgoing = (pos != c).then(|| world(c));
                }
                let mut n = corner(world(p));
                n.incoming = (p != d).then(|| world(d));
                nodes.push(n);
                pos = p;
            }
            PathCmd::Arc { to, .. } => {
                for part in path::flatten_subpaths(&[PathCmd::Move(pos), cmd]) {
                    nodes.extend(part.points.into_iter().skip(1).map(|p| corner(world(p))));
                }
                pos = to;
            }
            PathCmd::Close => {
                if nodes.len() > 1
                    && (nodes[0].point.sub(nodes.last().unwrap().point)).length() < 1e-5
                {
                    nodes[0].incoming = nodes.pop().unwrap().incoming;
                }
                if !nodes.is_empty() {
                    curves.push(Curve {
                        nodes: std::mem::take(&mut nodes),
                        closed: true,
                    });
                }
            }
        }
    }
    if !nodes.is_empty() {
        curves.push(Curve {
            nodes,
            closed: false,
        });
    }
    curves
}

// de Casteljau 拆分：依次取左段末曲柄、分割点、右段首曲柄。
fn cubic(a: PathNode, b: PathNode, t: f64) -> (Point, Point, Point) {
    if a.outgoing.is_none() && b.incoming.is_none() {
        return (a.point, a.point.lerp(b.point, t), b.point);
    }
    let left = a.outgoing.unwrap_or(a.point);
    let right = b.incoming.unwrap_or(b.point);
    let middle = left.lerp(right, t);
    let x = a.point.lerp(left, t).lerp(middle, t);
    let y = middle.lerp(right.lerp(b.point, t), t);
    (x, x.lerp(y, t), y)
}
fn add(curves: &mut [Curve], point: Point) -> AppResult<()> {
    let mut best = f64::INFINITY;
    let mut target = None;
    for (k, c) in curves.iter().enumerate() {
        let n = c.nodes.len();
        for i in 0..n.saturating_sub(usize::from(!c.closed)) {
            let j = (i + 1) % n;
            let (a, b) = (c.nodes[i], c.nodes[j]);
            let distance = |t| cubic(a, b, t).1.sub(point).length();
            let samples = 32;
            let step = 1. / samples as f64;
            let sample = (0..=samples)
                .map(|s| s as f64 * step)
                .min_by(|a, b| distance(*a).total_cmp(&distance(*b)))
                .unwrap();
            let (mut lo, mut hi) = ((sample - step).max(0.), (sample + step).min(1.));
            for _ in 0..24 {
                let d = (hi - lo) / 3.;
                if distance(lo + d) < distance(hi - d) {
                    hi -= d;
                } else {
                    lo += d;
                }
            }
            let t = (lo + hi) / 2.;
            if distance(t) < best {
                best = distance(t);
                target = Some((k, i, j, t));
            }
        }
    }
    let (k, i, j, t) = target.ok_or_else(invalid)?;
    if !(0.0001..0.9999).contains(&t) {
        return Ok(());
    }
    let nodes = &mut curves[k].nodes;
    let (a, b) = (nodes[i], nodes[j]);
    let (x, p, y) = cubic(a, b, t);
    let mut mid = corner(p);
    if a.outgoing.is_some() || b.incoming.is_some() {
        let left = a.outgoing.unwrap_or(a.point);
        let right = b.incoming.unwrap_or(b.point);
        nodes[i].outgoing = Some(a.point.lerp(left, t));
        nodes[j].incoming = Some(right.lerp(b.point, t));
        mid.incoming = Some(x);
        mid.outgoing = Some(y);
    }
    nodes.insert(i + 1, mid);
    Ok(())
}

fn change(curves: &mut [Curve], op: &PathOp) -> AppResult<()> {
    let mut index = match *op {
        PathOp::Move { index, .. } | PathOp::Remove { index } | PathOp::Convert { index } => {
            index as usize
        }
        PathOp::Add { point } => return add(curves, point),
        _ => return Ok(()),
    };
    for curve in curves {
        let n = curve.nodes.len();
        if index >= n {
            index -= n;
            continue;
        }
        let a = curve.nodes[index];
        match *op {
            PathOp::Move {
                point,
                part,
                origin,
                ..
            } => {
                if origin == point {
                    return Ok(());
                }
                let original = match part {
                    HandlePart::Anchor => a.point,
                    HandlePart::Incoming => a.incoming.ok_or_else(invalid)?,
                    HandlePart::Outgoing => a.outgoing.ok_or_else(invalid)?,
                };
                let point = original.add(point.sub(origin));
                let node = &mut curve.nodes[index];
                match part {
                    HandlePart::Anchor => {
                        let d = point.sub(node.point);
                        node.point = point;
                        node.incoming = node.incoming.map(|p| p.add(d));
                        node.outgoing = node.outgoing.map(|p| p.add(d));
                    }
                    HandlePart::Incoming => node.incoming = Some(point),
                    HandlePart::Outgoing => node.outgoing = Some(point),
                }
            }
            PathOp::Remove { .. } => {
                if n > if curve.closed { 3 } else { 2 } {
                    curve.nodes.remove(index);
                }
            }
            PathOp::Convert { .. } => {
                if a.incoming.is_some() || a.outgoing.is_some() {
                    curve.nodes[index] = corner(a.point);
                } else {
                    let prev = if index == 0 && !curve.closed {
                        a.point
                    } else {
                        curve.nodes[(index + n - 1) % n].point
                    };
                    let next = if index + 1 == n && !curve.closed {
                        a.point
                    } else {
                        curve.nodes[(index + 1) % n].point
                    };
                    let tangent = next.sub(prev);
                    let dir = if prev == a.point || next == a.point {
                        Point::new(-tangent.y, tangent.x)
                    } else {
                        tangent
                    };
                    let unit = dir.scale(1. / dir.length().max(1e-8) / 3.);
                    let node = &mut curve.nodes[index];
                    if prev != a.point {
                        node.incoming = Some(a.point.sub(unit.scale(a.point.sub(prev).length())));
                    }
                    if next != a.point {
                        node.outgoing = Some(a.point.add(unit.scale(a.point.sub(next).length())));
                    }
                }
            }
            _ => {}
        }
        return Ok(());
    }
    Err(invalid())
}

fn emit(curves: &[Curve], convert: impl Fn(Point) -> Point) -> Vec<PathCmd> {
    let mut out = vec![];
    for c in curves {
        let n = c.nodes.len();
        if n == 0 {
            continue;
        }
        out.push(PathCmd::Move(convert(c.nodes[0].point)));
        for i in 0..n - 1 + usize::from(c.closed) {
            let (a, b) = (c.nodes[i], c.nodes[(i + 1) % n]);
            if a.outgoing.is_some() || b.incoming.is_some() {
                out.push(PathCmd::Cubic(
                    convert(a.outgoing.unwrap_or(a.point)),
                    convert(b.incoming.unwrap_or(b.point)),
                    convert(b.point),
                ));
            } else if i + 1 < n {
                out.push(PathCmd::Line(convert(b.point)));
            }
        }
        if c.closed {
            out.push(PathCmd::Close);
        }
    }
    out
}

pub fn plan(
    shape: Option<&ShapeElement>,
    op: &PathOp,
    commit: bool,
) -> AppResult<(PathPreview, Option<ShapeElement>)> {
    let mut curves = match (shape, op) {
        (None, PathOp::Draw { nodes, closed }) => {
            if nodes.len() > 4096 || (*closed && nodes.len() < 3) {
                return Err(invalid());
            }
            let mut nodes = nodes.clone();
            for node in &mut nodes {
                node.incoming = node.outgoing.map(|p| reflect(node.point, p));
            }
            vec![Curve {
                nodes,
                closed: *closed,
            }]
        }
        (Some(_), PathOp::Draw { .. }) | (None, _) => return Err(invalid()),
        (Some(s), _) => read(s),
    };
    if matches!(op, PathOp::Add { .. })
        && curves.iter().map(|c| c.nodes.len()).sum::<usize>() >= 4096
    {
        return Err(invalid());
    }
    let before = if commit && shape.is_some() {
        Some(curves.clone())
    } else {
        None
    };
    change(&mut curves, op)?;
    if let (None, Some(c)) = (shape, curves.first_mut()) {
        if !c.closed {
            if let Some(n) = c.nodes.first_mut() {
                n.incoming = None;
            }
            if commit {
                if let Some(n) = c.nodes.last_mut() {
                    n.outgoing = None;
                }
            }
        }
    }
    let world = emit(&curves, |p| p);
    let preview = PathPreview {
        path: path::emit(&world),
        nodes: curves
            .iter()
            .flat_map(|c| c.nodes.iter().copied())
            .collect(),
    };
    if !commit
        || before.as_ref() == Some(&curves)
        || matches!(op, PathOp::Inspect)
        || curves.is_empty()
        || curves
            .iter()
            .any(|c| c.nodes.len() < if c.closed { 3 } else { 2 })
    {
        return Ok((preview, None));
    }
    let local = emit(&curves, |p| {
        shape.map(|s| geom::to_local(&s.base, p)).unwrap_or(p)
    });
    let bounds = Bounds::from_points(
        path::flatten_subpaths(&local)
            .into_iter()
            .flat_map(|c| c.points),
    )
    .ok_or_else(invalid)?;
    if bounds.width().max(bounds.height()) < 0.01 {
        return Ok((preview, None));
    }
    let center = shape
        .map(|s| geom::to_document(&s.base, bounds.center()))
        .unwrap_or_else(|| bounds.center());
    let (w, h) = (bounds.width().max(1.), bounds.height().max(1.));
    let mut result = shape
        .cloned()
        .unwrap_or_else(|| ShapeElement::new(0., 0., w, h, ShapeKind::Rectangle));
    if shape.is_none() && !curves[0].closed {
        result.style.fill = Fill::none();
    }
    let b = &mut result.base;
    b.width = w;
    b.height = h;
    b.x = center.x - w / 2.;
    b.y = center.y - h / 2.;
    let view = Geometry::Builtin(ShapeKind::Rectangle).flipped(b.flip_h, b.flip_v);
    let normalized = emit(&curves, |p| {
        let local = view.map(w, h, geom::to_local(b, p));
        Point::new(local.x / w, local.y / h)
    });
    result.outline = Some(stencil::emit_unit(&normalized).into_boxed_str());
    result.stencil = None;
    result.shape = ShapeKind::Rectangle;
    Ok((preview, Some(result)))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn p(x: f64, y: f64) -> Point {
        Point::new(x, y)
    }
    fn close(a: Point, b: Point) {
        assert!(a.sub(b).length() < 0.002, "{a:?} != {b:?}");
    }

    #[test]
    fn splitting_a_cubic_preserves_both_halves() {
        let mut a = corner(p(1., 20.));
        a.outgoing = Some(p(40., -47.));
        let mut b = corner(p(93., 42.));
        b.incoming = Some(p(75., 80.));
        let mut curves = [Curve {
            nodes: vec![a, b],
            closed: false,
        }];
        add(&mut curves, cubic(a, b, 0.5).1).unwrap();
        let nodes = &curves[0].nodes;
        assert_eq!(nodes.len(), 3);
        for i in 0..=20 {
            let t = f64::from(i) / 20.;
            close(cubic(nodes[0], nodes[1], t).1, cubic(a, b, t / 2.).1);
            close(cubic(nodes[1], nodes[2], t).1, cubic(a, b, 0.5 + t / 2.).1);
        }
    }
    #[test]
    fn mirrored_rotated_move_keeps_grab_offset_and_other_nodes() {
        let mut s = ShapeElement::new(30., 40., 100., 60., ShapeKind::Rectangle);
        s.base.flip_h = true;
        s.base.rotation = 37.;
        let points = read(&s).remove(0).nodes;
        let origin = points[1].point.add(p(2., -1.));
        let delta = p(22., 14.);
        let op = PathOp::Move {
            index: 1,
            part: HandlePart::Anchor,
            origin,
            point: origin.add(delta),
        };
        let (preview, dry) = plan(Some(&s), &op, false).unwrap();
        assert!(dry.is_none());
        let result = plan(Some(&s), &op, true).unwrap().1.unwrap();
        let updated = read(&result).remove(0).nodes;
        assert_eq!(points.len(), updated.len());
        for (i, n) in updated.iter().enumerate() {
            close(n.point, preview.nodes[i].point);
            close(
                n.point,
                points[i]
                    .point
                    .add(if i == 1 { delta } else { Point::ZERO }),
            );
        }
    }
    #[test]
    fn no_op_and_minimum_vertices_do_not_replace_the_shape() {
        let s = ShapeElement::new(20., 35., 60., 40., ShapeKind::Rectangle);
        let op = PathOp::Move {
            index: 1,
            part: HandlePart::Anchor,
            origin: p(79., 37.),
            point: p(79., 37.),
        };
        assert!(plan(Some(&s), &op, true).unwrap().1.is_none());
        let remove = PathOp::Remove { index: 1 };
        let triangle = plan(Some(&s), &remove, true).unwrap().1.unwrap();
        assert!(plan(Some(&triangle), &remove, true).unwrap().1.is_none());
        let open = PathOp::Draw {
            nodes: vec![corner(p(2., 3.)), corner(p(100., 3.))],
            closed: false,
        };
        let line = plan(None, &open, true).unwrap().1.unwrap();
        assert!(plan(Some(&line), &remove, true).unwrap().1.is_none());
        assert!(plan(Some(&line), &PathOp::Convert { index: 2 }, true).is_err());
    }
    #[test]
    fn add_on_the_inner_closing_edge_keeps_the_hole() {
        let mut s = ShapeElement::new(0., 0., 100., 100., ShapeKind::Rectangle);
        s.outline = Some("M0 0 L1 0 L1 1 L0 1 Z M0.2 0.2 L0.2 0.8 L0.8 0.8 L0.8 0.2 Z".into());
        let result = plan(Some(&s), &PathOp::Add { point: p(51., 20.) }, true)
            .unwrap()
            .1
            .unwrap();
        let curves = read(&result);
        assert_eq!(curves.len(), 2);
        assert!(curves.iter().all(|c| c.closed));
        assert_eq!(curves[0].nodes.len(), 4);
        assert_eq!(curves[1].nodes.len(), 5);
        close(curves[1].nodes[4].point, p(51., 20.));
    }
}
