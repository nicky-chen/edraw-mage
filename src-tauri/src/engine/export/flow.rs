//! GIF 的同一时刻快照。底图只输出一次，每帧只附上沿实际连线路径运动的短引线。
//! 断口分段保留，开放箭头附加的两个子路径不参与运动。
use super::{
    local_matrix, page_svg_with_options, path, render_page, Affine, FieldContext, Page, Point,
    TextMeasurer,
};
use crate::engine::{model::Arrowhead, render::RenderItemKind, shapes::num};
use std::fmt::Write;

const FRAMES: usize = 20;
const MAX_OVERLAY_BYTES: usize = 16 * 1024 * 1024;

fn trail(frames: &mut [String], segments: &[(Point, Point)], width: f64) {
    let length: f64 = segments.iter().map(|(a, b)| a.dist(*b)).sum();
    if !length.is_finite() || length < 0.01 {
        return;
    }
    let count = frames.len() as f64;
    for (i, frame) in frames.iter_mut().enumerate() {
        let end = length * (i + 1) as f64 / count;
        let start = (end - length * 0.12).max(0.);
        let mut walked = 0.;
        let mut head = None;
        let mut d = String::new();
        for &(a, b) in segments {
            let size = a.dist(b);
            let next = walked + size;
            if size > 0. && next > start {
                let from = a.lerp(b, ((start - walked) / size).max(0.));
                let to = a.lerp(b, ((end - walked) / size).min(1.));
                if head != Some(from) {
                    write!(d, "M{} {}", num(from.x), num(from.y)).unwrap();
                }
                write!(d, "L{} {}", num(to.x), num(to.y)).unwrap();
                head = Some(to);
            }
            if next >= end {
                break;
            }
            walked = next;
        }
        if let Some(point) = head {
            write!(frame,r#"<path d="{d}" stroke-width="{}"/><circle cx="{}" cy="{}" r="2.1" fill="currentColor" stroke="white" stroke-width="0.8"/>"#,num(width.min(1.25)),num(point.x),num(point.y)).unwrap();
        }
    }
}

/// 返回空帧集表示当前页无可用连线；超过附加数据预算则放弃整次导出。
pub fn flow_svg(
    page: &Page,
    measurer: &dyn TextMeasurer,
    context: FieldContext,
    req: &crate::engine::dto::ExportSvgRequest,
) -> Option<String> {
    let mut frames = vec![String::new(); FRAMES];
    for item in render_page(page, measurer) {
        if item.kind != RenderItemKind::Connector
            || item.stroke_width <= 0.
            || item.stroke_opacity <= 0.
        {
            continue;
        }
        let Some(d) = item.path.as_deref() else {
            continue;
        };
        let mut parts = path::flatten_subpaths(&path::parse(d));
        let arrows = [item.begin_arrow, item.end_arrow];
        let extra = arrows
            .iter()
            .filter(|a| **a == Some(Arrowhead::Open))
            .count()
            * 2;
        parts.truncate(parts.len().saturating_sub(extra));
        let transform = local_matrix(&item, true).then(&Affine::translate(item.x, item.y));
        let mut segments: Vec<_> = parts
            .iter()
            .flat_map(|part| part.segments())
            .map(|(a, b)| (transform.apply(a), transform.apply(b)))
            .collect();
        if !matches!(item.begin_arrow, None | Some(Arrowhead::None))
            && matches!(item.end_arrow, None | Some(Arrowhead::None))
        {
            segments.reverse();
            for (a, b) in &mut segments {
                std::mem::swap(a, b);
            }
        }
        trail(&mut frames, &segments, item.stroke_width);
        if frames.iter().map(String::len).sum::<usize>() > MAX_OVERLAY_BYTES {
            return None;
        }
    }
    let mut svg = page_svg_with_options(page, measurer, context, req);
    if !frames[0].is_empty() {
        svg.truncate(svg.strip_suffix("</svg>")?.len());
        svg.push_str("<defs data-flow-frames=\"1\">");
        for frame in frames {
            write!(svg,r#"<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">{frame}</g>"#).unwrap();
        }
        svg.push_str("</defs></svg>");
    }
    Some(svg)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn flow_preserves_gaps_speed_direction_and_width() {
        let p = |x| Point::new(x, 20.);
        let mut frames = vec![String::new(); FRAMES];
        trail(&mut frames, &[(p(110.), p(60.)), (p(50.), p(0.))], 0.5);
        assert!(frames[0].contains(r#"cx="105" cy="20""#));
        assert!(frames[10].contains(r#"d="M67 20L60 20M50 20L45 20" stroke-width="0.5""#));
        assert!(frames[19].contains(r#"cx="0" cy="20""#));
        let mut empty = vec![String::new(); FRAMES];
        trail(&mut empty, &[(p(0.), p(0.))], 2.);
        assert!(empty.iter().all(String::is_empty));
    }
}
