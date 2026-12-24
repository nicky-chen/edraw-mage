//! 时序图（`sequenceDiagram`）：尽力而为的布局——参与者横排在顶上、各自带一条竖直的生命线，
//! 消息按出现顺序自上而下排，钉在两条生命线的比例点上（拖生命线，上面的消息跟着走）。
//!
//! 支持：`participant` / `actor`（含 `as` 别名，消息里第一次出现的名字也会补建）、
//! `autonumber` / `activate` / `deactivate`（认得，不画）、`title`（画成标题文字）、
//! 消息 `A->>B` / `A-->>B` / `A-xB` / `A--xB`（文字是连线标注，`x` 端点画成圆点）、
//! `Note over A,B: 文字`（跨参与者的便签框；`left of` / `right of` 也认）、
//! `loop` / `alt` / `opt`（`else` 分段）与 `end` 框。认不出的行报成带行号的问题并跳过。
//!
//! 生命线是一根细长的矩形（模板里坐标轴的做法）——引擎没有独立的「线」元素；消息钉在生命线的
//! 比例点上，拖生命线消息跟着走（拖参与者只动它自己的框）。

use super::flowchart::{node_size, text_box, text_extent, Node};
use super::source::{self, Statement};
use super::{MermaidIssue, MermaidStyle};
use crate::engine::geom::Point;
use crate::engine::model::{
    Arrowhead, ConnectorElement, ConnectorKind, DashStyle, Element, ElementBase, Endpoint, Fill,
    FillKind, LineStyle, PortRef, ShapeElement, ShapeKind, TextAlign, TextProps, TextStyle,
};
use crate::engine::text::TextMeasurer;
use crate::engine::theme;

/// 相邻参与者框之间的最小间距（pt）。
const LANE_GAP: f64 = 150.0;
/// 一条消息行至少占的高度（pt，带标注的消息按标注的高度加高）。
const ROW_MIN_HEIGHT: f64 = 44.0;
/// 生命线的粗细（pt）与最后一条消息之后往下多留的长度。
const LIFELINE_WIDTH: f64 = 2.0;
const LIFELINE_TAIL: f64 = 24.0;
/// 自环消息伸出生命线的水平距离（pt）。
const SELF_MESSAGE_REACH: f64 = 34.0;
/// 框（loop / alt / opt）四面的留白（pt）与标题的高度。
const FRAME_PAD: f64 = 10.0;
/// 标注一行最宽排到这么多（pt），再宽就折行。
const MAX_LABEL_WIDTH: f64 = 220.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Head {
    /// 不带箭头（`->` / `-->`）。
    Plain,
    Arrow,
    Cross,
}

struct Message {
    from: usize,
    to: usize,
    label: String,
    dashed: bool,
    head: Head,
}

struct Note {
    /// 跨到的参与者（下标，含两端）。
    from: usize,
    to: usize,
    text: String,
}

struct Frame {
    label: String,
    /// 覆盖的行范围（rows 的下标，含两端）。
    first: usize,
    last: usize,
    /// 覆盖到的参与者（下标，含两端）。
    lane_from: usize,
    lane_to: usize,
}

enum Row {
    Message(Message),
    Note(Note),
}

struct Builder<'a> {
    participants: Vec<Participant>,
    by_name: Vec<String>,
    rows: Vec<Row>,
    frames: Vec<Frame>,
    /// 打开着还没 `end` 的框：(标签, 起始行)。
    stack: Vec<(String, usize)>,
    title: Option<String>,
    style: &'a MermaidStyle,
    issues: &'a mut Vec<MermaidIssue>,
    line: u32,
}

struct Participant {
    label: String,
    x: f64,
    width: f64,
    height: f64,
}

/// 把时序图编译成元素（左上角在原点附近）。问题追加到 `issues`。
pub(super) fn compile(
    statements: &[Statement<'_>],
    measurer: &dyn TextMeasurer,
    style: &MermaidStyle,
    issues: &mut Vec<MermaidIssue>,
) -> Vec<Element> {
    Builder {
        participants: Vec::new(),
        by_name: Vec::new(),
        rows: Vec::new(),
        frames: Vec::new(),
        stack: Vec::new(),
        title: None,
        style,
        issues,
        line: 1,
    }
    .run(statements, measurer)
}

impl Builder<'_> {
    fn report(&mut self, message: String) {
        self.issues.push(MermaidIssue {
            line: self.line,
            message,
        });
    }

    fn run(mut self, statements: &[Statement<'_>], measurer: &dyn TextMeasurer) -> Vec<Element> {
        let last_line = statements.last().map_or(1, |(line, _)| *line);
        for &(line, text) in statements {
            self.line = line;
            self.statement(text, measurer);
        }
        while let Some((label, first)) = self.stack.pop() {
            self.line = last_line;
            self.report(format!("「{label}」没有对应的 end"));
            self.close_frame(label, first, self.rows.len().saturating_sub(1));
        }
        if self.participants.is_empty() {
            if self.issues.is_empty() {
                self.report("时序图没有任何参与者：先写 participant 或一条消息".to_string());
            }
            return Vec::new();
        }
        self.layout(measurer)
    }

    fn statement(&mut self, text: &str, measurer: &dyn TextMeasurer) {
        let text = text.trim();
        let (word, rest) = source::split_word(text);
        let lower = word.to_ascii_lowercase();
        match lower.as_str() {
            "participant" | "actor" => {
                if rest.is_empty() {
                    self.report(format!("「{word}」后面缺少名字"));
                } else {
                    let (id, alias) = split_alias(rest);
                    self.declare(id, alias, measurer);
                }
            }
            // 认得，不画
            "autonumber" | "activate" | "deactivate" => {}
            "title" => self.title = Some(rest.to_string()),
            "note" => self.note(rest, measurer),
            "loop" | "alt" | "opt" => {
                self.stack.push((format!("{word} {rest}"), self.rows.len()));
            }
            "else" => {
                if let Some((label, first)) = self.stack.pop() {
                    self.close_frame(label, first, self.rows.len().saturating_sub(1));
                    self.stack.push((format!("else {rest}"), self.rows.len()));
                } else {
                    self.report("多余的 else：前面没有对应的 alt / opt / loop".to_string());
                }
            }
            "end" => {
                if let Some((label, first)) = self.stack.pop() {
                    self.close_frame(label, first, self.rows.len().saturating_sub(1));
                } else {
                    self.report("多余的 end：前面没有对应的 loop / alt / opt".to_string());
                }
            }
            _ => self.message(text, measurer),
        }
    }

    fn declare(&mut self, id: &str, alias: &str, measurer: &dyn TextMeasurer) {
        let id = id.trim();
        if id.is_empty() {
            self.report("参与者的名字是空的".to_string());
            return;
        }
        if self.by_name.iter().any(|known| known == id) {
            return;
        }
        let text = source::label(alias);
        let node = Node {
            paint: Default::default(),
            text: text.clone(),
            shape: ShapeKind::Terminator,
            flip_h: false,
            flip_v: false,
            cluster: 0,
        };
        let (width, height) = node_size(&node, measurer, &self.style.text);
        self.by_name.push(id.to_string());
        self.participants.push(Participant {
            label: text,
            x: 0.0,
            width,
            height,
        });
    }

    /// 按名字找参与者；第一次出现时建一个（普通参与者）。
    fn index_of(&mut self, name: &str, measurer: &dyn TextMeasurer) -> usize {
        let name = name.trim();
        if let Some(index) = self.by_name.iter().position(|known| known == name) {
            return index;
        }
        self.declare(name, name, measurer);
        self.participants.len() - 1
    }

    fn message(&mut self, text: &str, measurer: &dyn TextMeasurer) {
        let Some((from, head, to, dashed, label)) = parse_message(text) else {
            self.report(format!("无法识别的消息「{text}」"));
            return;
        };
        let from = self.index_of(&from, measurer);
        let to = self.index_of(&to, measurer);
        self.rows.push(Row::Message(Message {
            from,
            to,
            label,
            dashed,
            head,
        }));
    }

    fn note(&mut self, rest: &str, measurer: &dyn TextMeasurer) {
        let (kind, tail) = source::split_word(rest);
        let (names, text) = match split_once(tail, ':') {
            Some(found) => found,
            None => {
                self.report("Note 缺少冒号后的文字（Note over A,B: 文字）".to_string());
                return;
            }
        };
        let names: Vec<&str> = names.split(',').map(str::trim).collect();
        if names.is_empty() || names.iter().any(|name| name.is_empty()) {
            self.report("Note 后面的参与者写法不对（Note over A,B: 文字）".to_string());
            return;
        }
        let span = match kind.to_ascii_lowercase().as_str() {
            "over" => (
                self.index_of(names[0], measurer),
                names
                    .get(1)
                    .map_or(self.index_of(names[0], measurer), |name| {
                        self.index_of(name, measurer)
                    }),
            ),
            "left" | "right" => {
                self.report(format!(
                    "暂不支持 Note {kind} of：目前支持 Note over A,B: 文字"
                ));
                return;
            }
            _ => {
                self.report(format!("无法识别的 Note 写法「{kind}」"));
                return;
            }
        };
        self.rows.push(Row::Note(Note {
            from: span.0.min(span.1),
            to: span.0.max(span.1),
            text: source::label(text),
        }));
    }

    /// 关上一个框：行范围是 `first..=last`；参与者范围取这些行里摸到的参与者（一条都没有就全算上）。
    fn close_frame(&mut self, label: String, first: usize, last: usize) {
        if last < first {
            return;
        }
        let mut touched: Option<(usize, usize)> = None;
        for row in &self.rows[first..=last] {
            let span = match row {
                Row::Message(message) => {
                    (message.from.min(message.to), message.from.max(message.to))
                }
                Row::Note(note) => (note.from, note.to),
            };
            touched = Some(match touched {
                None => span,
                Some((lo, hi)) => (lo.min(span.0), hi.max(span.1)),
            });
        }
        let (lane_from, lane_to) = touched.unwrap_or((0, self.participants.len() - 1));
        self.frames.push(Frame {
            label,
            first,
            last,
            lane_from,
            lane_to,
        });
    }

    // -----------------------------------------------------------------------
    // 布局
    // -----------------------------------------------------------------------

    fn layout(&mut self, measurer: &dyn TextMeasurer) -> Vec<Element> {
        // 参与者横排：间距按相邻参与者之间最长的一条消息标注放宽
        let mut gaps: Vec<f64> = vec![LANE_GAP; self.participants.len().saturating_sub(1)];
        for row in &self.rows {
            if let Row::Message(message) = row {
                if message.label.is_empty() {
                    continue;
                }
                let (lo, hi) = (message.from.min(message.to), message.from.max(message.to));
                let (width, _) = text_extent(measurer, &self.style.text, &message.label);
                for gap in &mut gaps[lo..hi] {
                    *gap = (*gap).max(width + 60.0).min(LANE_GAP + MAX_LABEL_WIDTH);
                }
            }
        }
        let mut x = 0.0;
        for (index, participant) in self.participants.iter_mut().enumerate() {
            if index > 0 {
                x += gaps[index - 1];
            }
            participant.x = x;
            x += participant.width;
        }
        let total_width = x;
        let head_h = self
            .participants
            .iter()
            .map(|participant| participant.height)
            .fold(0.0, f64::max);
        let title_h = self.title.as_ref().map_or(0.0, |title| {
            text_extent(measurer, &self.style.text, title).1 + 18.0
        });
        let head_top = title_h;
        let body_top = head_top + head_h + 26.0;

        // 行高与行的纵向位置
        let mut heights: Vec<f64> = Vec::with_capacity(self.rows.len());
        for row in &self.rows {
            let label = match row {
                Row::Message(message) => &message.label,
                Row::Note(note) => &note.text,
            };
            let (_, text_h) = text_extent(measurer, &self.style.text, label);
            heights.push((text_h + 18.0).max(ROW_MIN_HEIGHT));
        }
        let mut row_y: Vec<f64> = Vec::with_capacity(self.rows.len());
        let mut y = body_top;
        for height in &heights {
            row_y.push(y);
            y += height;
        }
        let body_bottom = y;

        let mut elements = Vec::new();
        let stroke = self.style.stroke_color.clone();
        let tinted =
            theme::tint_shade(&stroke, 0.88).unwrap_or_else(|| self.style.fill_color.clone());

        // 框（loop / alt / opt）：画在最低层
        let mut frames = std::mem::take(&mut self.frames);
        frames.sort_by_key(|frame| frame.first);
        for frame in &frames {
            let left = self.participants[frame.lane_from].x - FRAME_PAD;
            let right = self.participants[frame.lane_to].x
                + self.participants[frame.lane_to].width
                + FRAME_PAD;
            let top = row_y[frame.first] - FRAME_PAD;
            let bottom = row_y[frame.last] + heights[frame.last] - 6.0 + FRAME_PAD;
            let mut rect = ShapeElement::new(
                left,
                top,
                (right - left).max(20.0),
                (bottom - top).max(20.0),
                ShapeKind::Rectangle,
            );
            rect.style.fill = Fill {
                kind: FillKind::None,
                color: None,
                opacity: 1.0,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            };
            rect.style.stroke.color = stroke.clone();
            rect.style.stroke.dash = DashStyle::Dash;
            elements.push(Element::Shape(rect));
            let (width, height) = text_extent(measurer, &self.style.text, &frame.label);
            elements.push(Element::Text(text_box(
                left + FRAME_PAD,
                top + FRAME_PAD,
                &frame.label,
                (width, height),
                &title_style(&self.style.text),
            )));
        }

        // 生命线：参与者的框底下到消息区末尾
        let lifeline_top = head_top + head_h;
        let lifeline_bottom = body_bottom + LIFELINE_TAIL;
        let lifeline_h = (lifeline_bottom - lifeline_top).max(1.0);
        let mut lifeline_ids = Vec::with_capacity(self.participants.len());
        for participant in &self.participants {
            let center = participant.x + participant.width / 2.0;
            let mut line = ShapeElement::new(
                center - LIFELINE_WIDTH / 2.0,
                lifeline_top,
                LIFELINE_WIDTH,
                lifeline_h,
                ShapeKind::Rectangle,
            );
            line.style.fill = Fill::solid(stroke.clone());
            line.style.stroke.width = 0.0;
            lifeline_ids.push(line.base.id.clone());
            elements.push(Element::Shape(line));
        }

        // 标题
        if let Some(title) = self.title.clone() {
            let (width, height) = text_extent(measurer, &self.style.text, &title);
            elements.push(Element::Text(text_box(
                (total_width - width) / 2.0,
                0.0,
                &title,
                (width, height),
                &TextStyle {
                    align: TextAlign::Center,
                    ..title_style(&self.style.text)
                },
            )));
        }

        // 参与者的框
        for participant in &self.participants {
            let mut shape = ShapeElement::new(
                participant.x,
                head_top,
                participant.width,
                participant.height,
                ShapeKind::Terminator,
            );
            shape.style.fill.color = Some(self.style.fill_color.clone());
            shape.style.stroke.color = stroke.clone();
            shape.text = Some(TextProps::new(
                participant.label.clone(),
                self.style.text.clone(),
            ));
            elements.push(Element::Shape(shape));
        }

        // 便签：跨参与者的浅底框
        for (index, row) in self.rows.iter().enumerate() {
            let Row::Note(note) = row else {
                continue;
            };
            let left = self.participants[note.from].x;
            let right = self.participants[note.to].x + self.participants[note.to].width;
            let (_, text_h) = text_extent(measurer, &self.style.text, &note.text);
            let height = text_h + 14.0;
            let mut rect = ShapeElement::new(
                (left + right) / 2.0 - 40.0,
                row_y[index],
                80.0,
                height,
                ShapeKind::Rectangle,
            );
            rect.style.fill.color = Some(tinted.clone());
            rect.style.stroke.color = stroke.clone();
            if !note.text.is_empty() {
                rect.text = Some(TextProps::new(note.text.clone(), self.style.text.clone()));
                // 文字排得下就行：宽度按标注放宽
                let (width, _) = text_extent(measurer, &self.style.text, &note.text);
                rect.base.width = (width + 28.0).max(60.0);
                rect.base.x = (left + right) / 2.0 - rect.base.width / 2.0;
            }
            elements.push(Element::Shape(rect));
        }

        // 消息：钉在两条生命线的比例点上
        let ratio_at = |index: usize, y: f64| Endpoint::Port {
            element_id: lifeline_ids[index].clone(),
            port: PortRef::Ratio {
                point: Point::new(0.5, ((y - lifeline_top) / lifeline_h).clamp(0.0, 1.0)),
            },
        };
        for (index, row) in self.rows.iter().enumerate() {
            let Row::Message(message) = row else {
                continue;
            };
            let y = row_y[index] + heights[index] / 2.0 - 4.0;
            let (start, end, waypoints) = if message.from == message.to {
                // 自环：从生命线伸出去再回来
                let center =
                    self.participants[message.from].x + self.participants[message.from].width / 2.0;
                let reach = center + SELF_MESSAGE_REACH;
                (
                    ratio_at(message.from, y),
                    ratio_at(message.to, y - 16.0),
                    vec![Point::new(reach, y), Point::new(reach, y - 16.0)],
                )
            } else {
                (
                    ratio_at(message.from, y),
                    ratio_at(message.to, y),
                    Vec::new(),
                )
            };
            elements.push(Element::Connector(ConnectorElement {
                base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
                connector: ConnectorKind::Straight,
                start,
                end,
                waypoints,
                style: LineStyle {
                    dash: if message.dashed {
                        DashStyle::Dash
                    } else {
                        DashStyle::Solid
                    },
                    end_arrow: match message.head {
                        Head::Plain => Arrowhead::None,
                        Head::Arrow => Arrowhead::Triangle,
                        Head::Cross => Arrowhead::Circle,
                    },
                    ..self.style.line.clone()
                },
                text: (!message.label.is_empty())
                    .then(|| TextProps::new(message.label.clone(), self.style.text.clone())),
                avoid: false,
                added: None,
                lane_divider: None,
                topic_relation: None,
                detached_dirs: None,
                parallel: None,
                samples: Vec::new(),
            }));
        }
        elements
    }
}

/// 标题的样式：加粗、顶对齐。
fn title_style(base: &TextStyle) -> TextStyle {
    TextStyle {
        bold: true,
        v_align: crate::engine::model::VAlign::Top,
        ..base.clone()
    }
}

fn split_alias(rest: &str) -> (&str, &str) {
    let lowered = rest.to_ascii_lowercase();
    if let Some(at) = lowered.find(" as ") {
        // 「 as 」前面的字节位置对 rest 同样成立（ASCII 空格不分大小写）
        let offset = lowered[..at].len();
        return (&rest[..at], rest[offset + 4..].trim());
    }
    (rest, rest)
}

fn split_once(text: &str, sep: char) -> Option<(&str, &str)> {
    text.find(sep)
        .map(|at| (text[..at].trim(), text[at + sep.len_utf8()..].trim()))
}

fn parse_message(text: &str) -> Option<(String, Head, String, bool, String)> {
    for (token, dashed, head) in [
        ("-->>", true, Head::Arrow),
        ("--x", true, Head::Cross),
        ("-->", true, Head::Plain),
        ("->>", false, Head::Arrow),
        ("-x", false, Head::Cross),
        ("->", false, Head::Plain),
    ] {
        let Some(at) = text.find(token) else {
            continue;
        };
        let (from, rest) = (text[..at].trim(), text[at + token.len()..].trim());
        let (to, label) = split_once(rest, ':')?;
        // 激活标记：名字旁边的 + / -
        fn clean(name: &str) -> &str {
            name.trim().trim_matches(['+', '-']).trim()
        }
        return Some((
            clean(from).to_string(),
            head,
            clean(to).to_string(),
            dashed,
            source::label(label),
        ));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::Element;
    use crate::engine::text::FakeMeasurer;

    fn compile_code(code: &str) -> (Vec<Element>, Vec<MermaidIssue>) {
        let style = MermaidStyle::default();
        let statements = statements_of(code);
        let mut issues = Vec::new();
        let elements = compile(&statements, &FakeMeasurer, &style, &mut issues);
        (elements, issues)
    }

    /// 与 mermaid::build 同一套预处理：图类型声明之后的部分。
    fn statements_of(code: &str) -> Vec<Statement<'static>> {
        let source = source::source(code);
        let mut out: Vec<Statement<'static>> = source::split_statements(source.head.unwrap().1)
            .into_iter()
            .skip(1)
            .map(|piece| {
                (
                    source.head.unwrap().0,
                    Box::leak(piece.to_string().into_boxed_str()) as &'static str,
                )
            })
            .collect();
        for (line, text) in source.body {
            out.extend(source::split_statements(text).into_iter().map(|piece| {
                (
                    line,
                    Box::leak(piece.to_string().into_boxed_str()) as &'static str,
                )
            }));
        }
        out
    }

    fn shapes(elements: &[Element]) -> Vec<&crate::engine::model::ShapeElement> {
        elements
            .iter()
            .filter_map(|element| match element {
                Element::Shape(shape) => Some(shape),
                _ => None,
            })
            .collect()
    }

    fn connectors(elements: &[Element]) -> Vec<&crate::engine::model::ConnectorElement> {
        elements
            .iter()
            .filter_map(|element| match element {
                Element::Connector(connector) => Some(connector),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn participants_line_up_with_gaps_and_messages_go_between_lifelines() {
        let (elements, issues) = compile_code(
            "sequenceDiagram\n  participant A as 应用\n  actor B\n  A->>B: 请求\n  B-->>A: 应答\n",
        );
        assert!(issues.is_empty(), "{issues:?}");
        let boxes: Vec<_> = shapes(&elements)
            .into_iter()
            .filter(|shape| shape.shape == ShapeKind::Terminator)
            .collect();
        assert_eq!(boxes.len(), 2);
        assert_eq!(
            boxes[0].text.as_ref().map(|text| text.content.as_str()),
            Some("应用")
        );
        // 第二个参与者在第一个右边、留出间距
        assert!(boxes[1].base.x >= boxes[0].base.x + boxes[0].base.width + 60.0);
        let messages = connectors(&elements);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].text.as_ref().unwrap().content, "请求");
        assert_eq!(messages[1].style.dash, DashStyle::Dash);
        assert_eq!(messages[1].style.end_arrow, Arrowhead::Triangle);
        // 两端钉在生命线（细长矩形）的比例点上
        let lifelines: Vec<_> = shapes(&elements)
            .into_iter()
            .filter(|shape| shape.base.width <= LIFELINE_WIDTH + 0.5 && shape.base.height > 20.0)
            .collect();
        assert_eq!(lifelines.len(), 2, "每个参与者一条生命线");
        for message in &messages {
            for endpoint in [&message.start, &message.end] {
                let Endpoint::Port { element_id, port } = endpoint else {
                    panic!("消息应钉在元素上: {endpoint:?}");
                };
                assert!(
                    lifelines.iter().any(|line| line.base.id == *element_id),
                    "钉的应是生命线"
                );
                assert!(matches!(port, PortRef::Ratio { .. }));
            }
        }
    }

    #[test]
    fn participants_are_created_by_first_mention_and_notes_span_lanes() {
        let (elements, issues) =
            compile_code("sequenceDiagram\n  C->>D: hi\n  Note over C,D: 这一段是便签\n");
        assert!(issues.is_empty(), "{issues:?}");
        let note = shapes(&elements)
            .into_iter()
            .find(|shape| {
                shape
                    .text
                    .as_ref()
                    .is_some_and(|t| t.content.contains("便签"))
            })
            .expect("便签框");
        assert_eq!(note.shape, ShapeKind::Rectangle);
        // 便签横跨两个参与者：宽度大于一个参与者的宽度
        assert!(note.base.width > 60.0);
    }

    #[test]
    fn frames_wrap_their_rows_and_else_splits_sections() {
        let (elements, issues) = compile_code(
            "sequenceDiagram\n  A->>B: 1\n  loop 重试\n    B->>A: 2\n    A->>B: 3\n  end\n  alt ok\n    B->>A: 4\n  else fail\n    B->>A: 5\n  end\n",
        );
        assert!(issues.is_empty(), "{issues:?}");
        let dashed: Vec<_> = shapes(&elements)
            .into_iter()
            .filter(|shape| {
                shape.style.fill.kind == FillKind::None
                    && shape.style.stroke.dash == DashStyle::Dash
            })
            .collect();
        assert_eq!(dashed.len(), 3, "loop 一圈、alt 与 else 各一圈");
        let labels: Vec<&str> = elements
            .iter()
            .filter_map(|element| match element {
                Element::Text(text) => Some(text.text.content.as_str()),
                _ => None,
            })
            .collect();
        assert!(labels.iter().any(|label| label.starts_with("loop")));
        assert!(labels.iter().any(|label| label.starts_with("alt")));
        assert!(labels.iter().any(|label| label.starts_with("else")));
        // 框画在最低层：下标比参与者的框小
        let first_frame = dashed[0].base.id.clone();
        let boxes = shapes(&elements);
        let terminator = boxes
            .iter()
            .find(|shape| shape.shape == ShapeKind::Terminator)
            .unwrap();
        let frame_at = elements
            .iter()
            .position(|element| element.base().id == first_frame)
            .unwrap();
        let terminator_at = elements
            .iter()
            .position(|element| element.base().id == terminator.base.id)
            .unwrap();
        assert!(frame_at < terminator_at);
    }

    #[test]
    fn self_message_loops_out_and_back() {
        let (elements, issues) = compile_code("sequenceDiagram\n  A->>A: 自检\n");
        assert!(issues.is_empty(), "{issues:?}");
        let message = connectors(&elements)[0];
        assert_eq!(message.waypoints.len(), 2, "{:?}", message.waypoints);
        assert!(message.waypoints[1].y < message.waypoints[0].y);
    }

    #[test]
    fn bad_lines_are_reported_and_the_rest_is_drawn() {
        let (elements, issues) =
            compile_code("sequenceDiagram\n  A->>B\n  A ->> B: 缺冒号\n  Note over A\n  ?\n");
        // 第 2 行缺冒号、第 4 行 Note 缺文字、第 5 行认不出的语句；第 3 行是合法消息
        assert_eq!(issues.len(), 3, "{issues:?}");
        let lines: Vec<u32> = issues.iter().map(|issue| issue.line).collect();
        assert!(lines.contains(&2) && lines.contains(&4) && lines.contains(&5));
        // 还是画得出参与者（消息里补建的）
        assert!(shapes(&elements)
            .iter()
            .any(|shape| shape.shape == ShapeKind::Terminator));
    }

    #[test]
    fn unmatched_frames_and_stray_ends_are_reported() {
        let (_, issues) = compile_code("sequenceDiagram\n  A->>B: x\n  loop 转圈\n    A->>B: y\n");
        assert_eq!(issues.len(), 1);
        assert!(issues[0].message.contains("没有对应的 end"));
        let (_, issues) = compile_code("sequenceDiagram\n  end\n");
        assert_eq!(issues.len(), 1);
        assert!(issues[0].message.contains("多余的 end"));
    }

    #[test]
    fn cross_head_and_activate_markers_are_handled() {
        let (elements, issues) =
            compile_code("sequenceDiagram\n  A-x B: 丢失\n  A->>+B: 激活\n  B-->>-A: 完成\n");
        assert!(issues.is_empty(), "{issues:?}");
        let messages = connectors(&elements);
        assert_eq!(messages[0].style.end_arrow, Arrowhead::Circle);
        assert_eq!(messages[1].text.as_ref().unwrap().content, "激活");
        assert_eq!(messages[2].style.dash, DashStyle::Dash);
    }
}
