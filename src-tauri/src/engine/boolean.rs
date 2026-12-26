//! 图形布尔运算。先在页面坐标中求交，再把每个结果的轮廓和孔洞写回同一个局部单位框。
use super::{
    geom::{self, Bounds, Point},
    layers,
    model::{Element, Endpoint, Page, PortRef, ShapeElement, ShapeKind},
    ops, render, routing,
    shapes::{self, path::PathCmd, Geometry},
    stencil,
};
use crate::error::{AppError, AppResult};
use i_overlay::{
    core::{fill_rule::FillRule, overlay_rule::OverlayRule},
    float::single::SingleFloatOverlay,
};
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/BooleanOp.ts")]
pub enum BooleanOp {
    Union,
    Combine,
    Intersect,
    Split,
    ClipTop,
    ClipBottom,
}

type Region = Vec<Vec<Vec<[f64; 2]>>>;
fn contours(shape: &ShapeElement) -> Vec<shapes::Subpath> {
    let b = &shape.base;
    shapes::outline_subpaths(Geometry::of(shape), b.width, b.height)
}

pub fn eligible(page: &Page, items: &[&Element]) -> bool {
    items.len() >= 2
        && items.iter().all(|item| {
            let Element::Shape(s) = item else {
                return false;
            };
            let b = &s.base;
            b.group_id.is_none()
                && b.layer_id == items[0].base().layer_id
                && b.protection.is_empty()
                && !layers::is_locked(page, item)
                && !layers::is_hidden(page, item)
                && b.width > 0.0
                && b.height > 0.0
                && {
                    let paths = contours(s);
                    !paths.is_empty() && paths.iter().all(|r| r.closed && r.points.len() >= 3)
                }
        })
}

fn polygon(s: &ShapeElement) -> Region {
    let b = &s.base;
    let view = Geometry::of(s).flipped(b.flip_h, b.flip_v);
    vec![contours(s)
        .into_iter()
        .map(|ring| {
            ring.points
                .into_iter()
                .map(|p| {
                    let world = geom::to_document(b, view.map(b.width, b.height, p));
                    [world.x, world.y]
                })
                .collect()
        })
        .collect()]
}

fn overlay(a: &Region, b: &Region, rule: OverlayRule) -> Region {
    a.overlay(b, rule, FillRule::NonZero)
}

fn compute(inputs: &[Region], op: BooleanOp) -> AppResult<Vec<Region>> {
    use OverlayRule::{Difference, Intersect, Union, Xor};
    let fold = |regions: &[Region], rule| {
        regions[1..]
            .iter()
            .fold(regions[0].clone(), |a, b| overlay(&a, b, rule))
    };
    let last = inputs.len() - 1;
    let result = match op {
        BooleanOp::Union => fold(inputs, Union),
        BooleanOp::Intersect => fold(inputs, Intersect),
        BooleanOp::Combine => fold(inputs, Xor),
        BooleanOp::ClipTop => overlay(&fold(&inputs[..last], Union), &inputs[last], Difference),
        BooleanOp::ClipBottom => overlay(&fold(&inputs[1..], Union), &inputs[0], Difference),
        BooleanOp::Split => {
            // 已分割的各块分别沿新轮廓再分割，外部仅补上从未覆盖过的部分。
            let mut seen = inputs[0].clone();
            let mut pieces = seen.clone();
            for next in &inputs[1..] {
                let mut parts = overlay(next, &seen, Difference);
                for piece in pieces {
                    let region = vec![piece];
                    parts.extend(overlay(&region, next, Difference));
                    parts.extend(overlay(&region, next, Intersect));
                }
                if parts.len() > 4096 {
                    return Err(AppError::InvalidInput("拆分结果过多，请分批处理".into()));
                }
                pieces = parts;
                seen = overlay(&seen, next, Union);
            }
            return Ok(pieces.into_iter().map(|part| vec![part]).collect());
        }
    };
    Ok(if result.is_empty() {
        vec![]
    } else {
        vec![result]
    })
}

fn shape_for(result: Region, source: &ShapeElement, with_text: bool) -> Option<ShapeElement> {
    let frame = Bounds::from_points(
        result
            .iter()
            .flatten()
            .flatten()
            .map(|p| Point::new(p[0], p[1])),
    )?;
    let (w, h) = (frame.width(), frame.height());
    if w <= 1e-7 || h <= 1e-7 {
        return None;
    }
    let mut cmds = Vec::new();
    for ring in result.into_iter().flatten() {
        for (i, [x, y]) in ring.into_iter().enumerate() {
            let pt = Point::new((x - frame.min_x) / w, (y - frame.min_y) / h);
            cmds.push(if i == 0 {
                PathCmd::Move(pt)
            } else {
                PathCmd::Line(pt)
            });
        }
        cmds.push(PathCmd::Close);
    }
    let mut shape = ShapeElement::new(frame.min_x, frame.min_y, w, h, ShapeKind::Rectangle);
    shape.base.layer_id = source.base.layer_id.clone();
    shape.style = source.style.clone();
    if with_text {
        shape.text = source.text.clone();
        shape.base.link = source.base.link.clone();
        shape.base.note = source.base.note.clone();
        shape.base.note_content = source.base.note_content.clone();
        shape.base.attachments = source.base.attachments.clone();
    }
    shape.outline = Some(stencil::emit_unit(&cmds).into_boxed_str());
    Some(shape)
}

/// 旧端口编号对新轮廓无效。以原端点选择最近的结果，交给自动端口重新求交。
fn rebind(endpoint: &mut Endpoint, at: Point, ids: &HashSet<&str>, results: &[ShapeElement]) {
    if !matches!(endpoint,Endpoint::Port{element_id,..} if ids.contains(element_id.as_str())) {
        return;
    }
    let distance = |s: &ShapeElement| {
        let b = &s.base;
        Geometry::of(s)
            .flipped(false, false)
            .signed_distance(b.width, b.height, geom::to_local(b, at))
            .abs()
    };
    if let Some(s) = results
        .iter()
        .min_by(|a, b| distance(a).total_cmp(&distance(b)))
    {
        *endpoint = Endpoint::Port {
            element_id: s.base.id.clone(),
            port: PortRef::Auto,
        };
    }
}

pub fn apply(
    page: &Page,
    selection: &[String],
    op: BooleanOp,
    keep_originals: bool,
) -> AppResult<ops::ChangeSet> {
    let ids: HashSet<_> = selection.iter().map(String::as_str).collect();
    let selected: Vec<_> = page
        .elements
        .iter()
        .filter(|e| ids.contains(e.base().id.as_str()))
        .collect();
    if selected.len() != ids.len() || !eligible(page, &selected) {
        return Ok(ops::ChangeSet::default());
    }
    let shapes: Vec<_> = selected
        .iter()
        .filter_map(|e| {
            if let Element::Shape(s) = e {
                Some(s)
            } else {
                None
            }
        })
        .collect();
    let source = if op == BooleanOp::ClipBottom {
        shapes[shapes.len() - 1]
    } else {
        shapes[0]
    };
    let inputs: Vec<_> = shapes.iter().map(|s| polygon(s)).collect();
    let results: Vec<_> = compute(&inputs, op)?
        .into_iter()
        .enumerate()
        .filter_map(|(index, r)| shape_for(r, source, index == 0))
        .collect();
    if results.is_empty() {
        return Ok(ops::ChangeSet::default());
    }
    if keep_originals {
        // 只记新增的轮廓。原件与连线无需重排、复制或重新绑定。
        let first = page
            .elements
            .iter()
            .rposition(|e| ids.contains(e.base().id.as_str()))
            .expect("eligible selection contains at least two shapes")
            + 1;
        return Ok(ops::ChangeSet {
            page_id: Some(page.id.clone()),
            elements: results
                .into_iter()
                .enumerate()
                .map(|(i, shape)| ops::ElementChange {
                    id: shape.base.id.clone(),
                    before: None,
                    before_index: None,
                    after: Some(Element::Shape(shape)),
                    after_index: Some(first + i),
                })
                .collect(),
            pages: Vec::new(),
        });
    }
    let mut after = Vec::new();
    for e in &page.elements {
        if ids.contains(e.base().id.as_str()) {
            if e.base().id == source.base.id {
                after.extend(results.iter().cloned().map(Element::Shape));
            }
            continue;
        }
        let mut next = e.clone();
        if let Element::Connector(c) = &mut next {
            let affected = |ep: &Endpoint| matches!(ep,Endpoint::Port { element_id, .. } if ids.contains(element_id.as_str()));
            if affected(&c.start) || affected(&c.end) {
                let points = routing::flatten(&render::route_of(page, c), 8);
                rebind(
                    &mut c.start,
                    points.first().copied().unwrap_or_default(),
                    &ids,
                    &results,
                );
                rebind(
                    &mut c.end,
                    points.last().copied().unwrap_or_default(),
                    &ids,
                    &results,
                );
            }
        }
        after.push(next);
    }
    Ok(ops::diff_elements(&page.id, &page.elements, &after))
}
