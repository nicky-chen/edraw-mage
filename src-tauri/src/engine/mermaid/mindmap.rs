//! 缩进定义关系。先由叶子向上量出分支高度，再从中心向两侧排版。
use super::{
    flowchart::{self, Node},
    source::{self, Statement},
    MermaidIssue, MermaidStyle,
};
use crate::engine::{
    branches::port,
    model::{
        Arrowhead, ConnectorElement, ConnectorKind, Element, ElementBase, LineStyle, ShapeElement,
        ShapeKind, TextProps,
    },
    text::TextMeasurer,
};

const GAP: f64 = 18.;
const REACH: f64 = 46.;

fn label(raw: &str) -> Result<(String, ShapeKind), &'static str> {
    use ShapeKind::*;
    if raw.starts_with("::") {
        return Err("暂不支持思维导图的图标或样式指令");
    }
    let id = raw.trim_start_matches(|c: char| c.is_alphanumeric() || matches!(c, '_' | '-'));
    let mut text = raw;
    let mut kind = RoundedRectangle;
    for (open, close, shape) in [
        ("((", "))", Circle),
        ("{{", "}}", Hexagon),
        ("))", "((", Star6),
        (")", "(", Cloud),
        ("[[", "]]", PredefinedProcess),
        ("[", "]", Rectangle),
        ("(", ")", RoundedRectangle),
    ] {
        if let Some(body) = id.strip_prefix(open) {
            text = body.strip_suffix(close).ok_or("思维导图主题的形状未闭合")?;
            kind = shape;
            break;
        }
    }
    let text = source::label(text.trim().trim_matches('"'));
    if text.is_empty() {
        return Err("主题文字不能为空");
    }
    Ok((text, kind))
}

struct Topic {
    shape: ShapeElement,
    children: Vec<usize>,
    span: f64,
}

pub(super) fn compile(
    code: &str,
    header: u32,
    lines: &[Statement<'_>],
    measurer: &dyn TextMeasurer,
    style: &MermaidStyle,
    issues: &mut Vec<MermaidIssue>,
) -> Vec<Element> {
    let indents: Vec<usize> = code
        .lines()
        .map(|line| {
            line.chars()
                .take_while(|c| c.is_whitespace())
                .map(|c| if c == '\t' { 4 } else { 1 })
                .sum()
        })
        .collect();
    let mut topics = Vec::<Topic>::new();
    let mut stack = Vec::<(usize, usize)>::new();
    for &(line, raw) in lines {
        let indent = indents[line as usize - 1];
        let index = topics.len();
        if index >= flowchart::MAX_NODES {
            issues.push(MermaidIssue {
                line,
                message: "思维导图最多 400 个主题".into(),
            });
            break;
        }
        let (text, shape) = match label(raw) {
            Ok(value) => value,
            Err(message) => {
                issues.push(MermaidIssue {
                    line,
                    message: message.into(),
                });
                break;
            }
        };
        while stack.last().is_some_and(|&(level, _)| level >= indent) {
            stack.pop();
        }
        if let Some(&(_, parent)) = stack.last() {
            topics[parent].children.push(index);
        } else if index != 0 {
            issues.push(MermaidIssue {
                line,
                message: "只能有一个中心主题，请缩进子主题".into(),
            });
            break;
        }
        let mut font = style.text.clone();
        if index == 0 {
            font.bold = true;
            font.font_size = (font.font_size * 1.25).min(400.);
        }
        let node = Node {
            id: format!("m{index}"),
            paint: Default::default(),
            shape,
            text,
            flip_h: false,
            flip_v: false,
            stencil: None,
            cluster: 0,
        };
        let (w, h) = flowchart::node_size(&node, measurer, &font);
        let mut shape = ShapeElement::new(0., 0., w, h, shape);
        shape.style.stroke.color = style.stroke_color.clone();
        shape.style.fill.color = Some(style.fill_color.clone());
        shape.text = Some(TextProps::new(node.text, font));
        topics.push(Topic {
            shape,
            children: Vec::new(),
            span: h,
        });
        stack.push((indent, index));
    }
    if topics.is_empty() {
        if issues.is_empty() {
            issues.push(MermaidIssue {
                line: header,
                message: "请在 mindmap 下添加中心主题".into(),
            });
        }
        return Vec::new();
    }
    let mut heights = vec![0.; topics.len()];
    for i in (1..topics.len()).rev() {
        let height = topics[i]
            .children
            .iter()
            .map(|&child| topics[child].span + GAP)
            .sum::<f64>()
            - GAP;
        heights[i] = height.max(0.);
        topics[i].span = topics[i].span.max(height);
    }
    let mut sides = vec![0; topics.len()];
    let mut totals = [0., 0.];
    for &child in &topics[0].children {
        let side = usize::from(totals[0] > totals[1]);
        sides[child] = side;
        totals[side] += topics[child].span + GAP;
    }
    let mut cursors = totals.map(|h| (GAP - h) / 2.);
    topics[0].shape.base.y = -topics[0].span / 2.;
    let mut lines = Vec::new();
    for i in 0..topics.len() {
        let b = &topics[i].shape.base;
        let (left, right) = (b.x - REACH, b.x + b.width + REACH);
        let mut top = b.y + (b.height - heights[i]) / 2.;
        for child in topics[i].children.clone() {
            let span = topics[child].span;
            if i != 0 {
                sides[child] = sides[i];
            }
            let side = sides[child];
            let y = if i == 0 { &mut cursors[side] } else { &mut top };
            let b = &mut topics[child].shape.base;
            b.x = if side == 0 { right } else { left - b.width };
            b.y = *y + (span - b.height) / 2.;
            *y += span + GAP;
            let out = if side == 0 { 1 } else { 3 };
            lines.push(Element::Connector(ConnectorElement {
                base: ElementBase::new(0., 0., 0., 0.),
                connector: ConnectorKind::Curved,
                start: port(&topics[i].shape, out),
                end: port(&topics[child].shape, 4 - out),
                style: LineStyle {
                    begin_arrow: Arrowhead::None,
                    end_arrow: Arrowhead::None,
                    ..style.line.clone()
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
    }
    topics
        .into_iter()
        .map(|node| Element::Shape(node.shape))
        .chain(lines)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{mermaid::build, text::FakeMeasurer};
    #[test]
    fn branches_on_both_sides_keep_their_children_and_repeated_names() {
        let code="---\ntitle: X\n---\nmindmap\n  root((计划))\n    a[开发]\n      检查\n      %% ignore\n      db{{发布}}\n    b)验收(\n      检查";
        let graph = build(code, &FakeMeasurer, &MermaidStyle::default());
        assert!(graph.issues.is_empty(), "{:?}", graph.issues);
        assert_eq!(graph.elements.len(), 11);
        let nodes = &graph.elements[..6];
        let b = |i: usize| nodes[i].base();
        assert!(b(1).x > b(0).x && b(2).x > b(1).x && b(4).x < b(0).x && b(5).x < b(4).x);
        assert!(b(2).y + b(2).height < b(3).y);
        assert_ne!(b(2).id, b(5).id);
        assert!(graph.elements[6..].iter().all(|e|matches!(e,Element::Connector(c) if c.connector==ConnectorKind::Curved && c.style.end_arrow==Arrowhead::None)));
    }
    #[test]
    fn invalid_topics_keep_source_line_numbers() {
        for (body, line) in [
            ("", 1),
            ("Root\nSecond", 3),
            ("Root\n  n[broken", 3),
            ("root(())", 2),
            ("Root\n  ::icon(fa)", 3),
        ] {
            let graph = build(
                &format!("mindmap\n{body}"),
                &FakeMeasurer,
                &MermaidStyle::default(),
            );
            assert_eq!(graph.issues[0].line, line);
        }
    }
}
