//! 时序图（`sequenceDiagram`）：尽力而为的布局——参与者横排在顶上、各自带一条竖直的生命线，
//! 消息按出现顺序自上而下排，钉在两条生命线的比例点上（拖生命线，上面的消息跟着走）。
//!
//! 支持：`participant` / `actor`（含 `as` 别名，消息里第一次出现的名字也会补建）、
//! `autonumber`、`activate` / `deactivate`（含消息内的 +/- 和嵌套激活条）、`title`（画成标题文字）、
//! 消息 `A->>B` / `A-->>B` / `A-xB` / `A--xB`（文字是连线标注，`x` 端点画成圆点）、
//! `Note over A,B: 文字`（跨参与者的便签框；`left of` / `right of` 也认）、
//! `loop`、`alt/else`、`opt`、`par/and`、`critical/option`、`break` 与 `end` 框。认不出的行报成带行号的问题并跳过。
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

const ACTIVATION_WIDTH: f64 = 10.;
struct Activation {
    lane: usize,
    depth: usize,
    // None 分别表示从第一条消息之前开始、持续到生命线末尾。
    first: Option<usize>,
    last: Option<usize>,
}

#[derive(PartialEq)]
enum Action {
    Start,
    Stop,
    Plain,
}

struct ParsedMessage<'a> {
    sender: &'a str,
    receiver: &'a str,
    label: String,
    head: Head,
    dashed: bool,
    action: Action,
}

struct Message {
    from: usize,
    to: usize,
    label: String,
    dashed: bool,
    head: Head,
}

#[derive(Clone, Copy)]
enum Placement {
    Over,
    Left,
    Right,
}

struct Note {
    placement: Placement,
    /// 跨到的参与者（下标，含两端）。
    from: usize,
    to: usize,
    text: String,
}

struct OpenFrame {
    branch: &'static str,
    label: String,
    first: usize,
    line: u32,
}

struct Frame {
    depth: usize,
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
    stack: Vec<OpenFrame>,
    activations: Vec<Activation>,
    number: Option<usize>,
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
        activations: Vec::new(),
        number: None,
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
        for &(line, text) in statements {
            self.line = line;
            if self.rows.len() >= 800 || self.participants.len() >= 400 || self.stack.len() >= 32 {
                self.report("时序图过大，请减少行数、参与者或嵌套层数".into());
                return Vec::new();
            }
            self.statement(text, measurer);
            if self.issues.len() >= 50 {
                return Vec::new();
            }
        }
        while let Some(frame) = self.stack.pop() {
            self.line = frame.line;
            self.report(format!("「{}」没有对应的 end", frame.label));
            if frame.first < self.rows.len() {
                self.close_frame(frame);
            }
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
            "autonumber" => match rest {
                "" => self.number = Some(1),
                "off" => self.number = None,
                _ => self.report("此处支持 autonumber 或 autonumber off".into()),
            },
            "activate" | "deactivate" => {
                if rest.is_empty() {
                    self.report(format!("「{word}」后面缺少参与者"));
                    return;
                }
                let lane = self.index_of(rest, measurer);
                self.activation(lane, lower == "activate", self.rows.len().checked_sub(1));
            }
            "title" => self.title = Some(rest.to_string()),
            "note" => self.note(rest, measurer),
            "loop" | "alt" | "opt" | "par" | "critical" | "break" => {
                let branch = match lower.as_str() {
                    "alt" => "else",
                    "par" => "and",
                    "critical" => "option",
                    _ => "",
                };
                self.stack.push(OpenFrame {
                    branch,
                    label: source::label(text),
                    first: self.rows.len(),
                    line: self.line,
                });
            }
            "else" | "and" | "option" => {
                if self.stack.last().is_some_and(|frame| frame.branch == lower) {
                    let previous = self.stack.pop().unwrap();
                    let branch = previous.branch;
                    self.close_frame(previous);
                    self.stack.push(OpenFrame {
                        branch,
                        label: source::label(text),
                        first: self.rows.len(),
                        line: self.line,
                    });
                } else {
                    self.report(format!("「{word}」与当前分支不匹配"));
                }
            }
            "end" => {
                if let Some(frame) = self.stack.pop() {
                    self.close_frame(frame);
                } else {
                    self.report("多余的 end：前面没有对应的时序区块".to_string());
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
            id: id.to_string(),
            paint: Default::default(),
            text: text.clone(),
            shape: ShapeKind::Terminator,
            flip_h: false,
            flip_v: false,
            stencil: None,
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

    fn activation(&mut self, lane: usize, start: bool, row: Option<usize>) {
        let mut active = self
            .activations
            .iter_mut()
            .rev()
            .filter(|a| a.lane == lane && a.last.is_none());
        if start {
            let depth = active.count();
            if depth >= 8 || self.activations.len() >= 800 {
                self.report("激活条最多嵌套 8 层，总数不超过 800 个".into());
                return;
            }
            self.activations.push(Activation {
                lane,
                depth,
                first: row,
                last: None,
            });
        } else if let (Some(bar), Some(index)) = (active.next(), row) {
            bar.last = Some(index);
        } else {
            self.report(format!("「{}」没有可结束的激活区间", self.by_name[lane]));
        }
    }

    fn message(&mut self, text: &str, measurer: &dyn TextMeasurer) {
        let Some(ParsedMessage {
            sender,
            receiver,
            head,
            dashed,
            label,
            action,
        }) = parse_message(text)
        else {
            self.report(format!("无法识别的消息「{text}」"));
            return;
        };
        let from = self.index_of(sender, measurer);
        let to = self.index_of(receiver, measurer);
        match action {
            Action::Start => self.activation(to, true, Some(self.rows.len())),
            Action::Stop => self.activation(from, false, Some(self.rows.len())),
            Action::Plain => {}
        }
        let label = if let Some(n) = &mut self.number {
            let value = format!("{n}. {label}");
            *n += 1;
            value
        } else {
            label
        };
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
        let placement = match kind.to_ascii_lowercase().as_str() {
            "over" => Placement::Over,
            "left" => Placement::Left,
            "right" => Placement::Right,
            _ => {
                self.report(format!("无法识别的 Note 写法「{kind}」"));
                return;
            }
        };
        let span = match placement {
            Placement::Over => {
                let (first, last) = split_once(names, ',').unwrap_or((names, names));
                if first.is_empty() || last.is_empty() || last.contains(',') {
                    self.report("Note over 需要一到两个参与者".into());
                    return;
                }
                (
                    self.index_of(first, measurer),
                    self.index_of(last, measurer),
                )
            }
            _ => {
                let (of, id) = source::split_word(names);
                if !of.eq_ignore_ascii_case("of") || id.is_empty() || id.contains(',') {
                    self.report(format!("Note {kind} of 需要一个参与者"));
                    return;
                }
                let i = self.index_of(id, measurer);
                (i, i)
            }
        };
        self.rows.push(Row::Note(Note {
            placement,
            from: span.0.min(span.1),
            to: span.0.max(span.1),
            text: source::label(text),
        }));
    }

    fn close_frame(&mut self, frame: OpenFrame) {
        let OpenFrame {
            first, label, line, ..
        } = frame;
        if first >= self.rows.len() {
            self.issues.push(MermaidIssue {
                line,
                message: format!("「{label}」中需要一条消息或便签"),
            });
            return;
        }
        let last = self.rows.len() - 1;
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
        let (lane_from, lane_to) = touched.expect("非空区块中至少有一行");
        self.frames.push(Frame {
            depth: self.stack.len(),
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
        for row in &self.rows {
            let Row::Note(note) = row else { continue };
            let adjacent = match note.placement {
                Placement::Left => note.from.checked_sub(1),
                Placement::Right => Some(note.to),
                Placement::Over => None,
            };
            if let Some(gap) = adjacent.and_then(|i| gaps.get_mut(i)) {
                *gap = gap.max(text_extent(measurer, &self.style.text, &note.text).0 + 56.);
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

        // 便签外接框与绘制位置共用这份结果，边缘的旁注也要留在分支框内。
        let notes: Vec<_> = self
            .rows
            .iter()
            .map(|row| {
                let Row::Note(note) = row else {
                    return None;
                };
                let first = &self.participants[note.from];
                let last = &self.participants[note.to];
                let (w, h) = text_extent(measurer, &self.style.text, &note.text);
                let width = (w + 28.).max(60.);
                let x = match note.placement {
                    Placement::Over => (first.x + last.x + last.width - width) / 2.,
                    Placement::Left => first.x + first.width / 2. - 14. - width,
                    Placement::Right => last.x + last.width / 2. + 14.,
                };
                Some((x, width, h + 14.))
            })
            .collect();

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
        // 同一行开始的框由外向内留出标题，结束时由内向外留出边距。
        let mut frames = std::mem::take(&mut self.frames);
        frames.sort_by_key(|frame| (frame.first, frame.depth));
        let mut starts = vec![Vec::new(); heights.len()];
        let mut ends = starts.clone();
        for (i, frame) in frames.iter().enumerate() {
            starts[frame.first].push(i);
            ends[frame.last].push(i);
        }
        let mut titles = Vec::with_capacity(frames.len());
        let mut bounds = vec![(0., 0.); frames.len()];
        let mut row_y = Vec::with_capacity(self.rows.len());
        let mut y = body_top;
        for (row, height) in heights.iter().enumerate() {
            for &i in &starts[row] {
                bounds[i].0 = y;
                let label = &frames[i].label;
                let extent = text_extent(measurer, &title_style(&self.style.text), label);
                let mut title = text_box(0., y + 5., label, extent, &title_style(&self.style.text));
                title.style.fill = Fill::solid(self.style.fill_color.clone());
                y += title.base.height + FRAME_PAD;
                titles.push(title);
            }
            row_y.push(y);
            y += height;
            for &i in ends[row].iter().rev() {
                bounds[i].1 = y;
                y += FRAME_PAD;
            }
        }
        let body_bottom = y;

        let mut elements = Vec::new();
        let stroke = self.style.stroke_color.clone();
        let tinted =
            theme::tint_shade(&stroke, 0.88).unwrap_or_else(|| self.style.fill_color.clone());

        // 子框在父框之内。长标题或跨泳道便签也应完整包含。
        let mut spans = Vec::with_capacity(frames.len());
        for (frame, title) in frames.iter().zip(&titles) {
            let mut left = self.participants[frame.lane_from].x - FRAME_PAD;
            let lane = &self.participants[frame.lane_to];
            let mut right = lane.x + lane.width + FRAME_PAD;
            for (x, w, _) in notes[frame.first..=frame.last].iter().flatten() {
                left = left.min(x - FRAME_PAD);
                right = right.max(x + w + FRAME_PAD);
            }
            right = right.max(left + title.base.width + 2. * FRAME_PAD);
            spans.push((left, right));
        }
        let mut parents = Vec::<usize>::new();
        let mut parent = Vec::new();
        for (i, frame) in frames.iter().enumerate() {
            parents.truncate(frame.depth);
            parent.push(parents.last().copied());
            parents.push(i);
        }
        for (i, &owner) in parent.iter().enumerate().rev() {
            if let Some(j) = owner {
                spans[j].0 = spans[j].0.min(spans[i].0 - FRAME_PAD);
                spans[j].1 = spans[j].1.max(spans[i].1 + FRAME_PAD);
            }
        }
        for (i, title) in titles.iter_mut().enumerate() {
            let (left, right) = spans[i];
            title.base.x = left + FRAME_PAD;
            let (top, bottom) = bounds[i];
            let mut rect = ShapeElement::new(
                left,
                top,
                (right - left).max(20.0),
                (bottom - top).max(20.0),
                ShapeKind::Rectangle,
            );
            rect.style.fill = Fill {
                image: None,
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
        }

        // 生命线：参与者的框底下到消息区末尾
        let lifeline_top = head_top + head_h;
        let lifeline_bottom = body_bottom + LIFELINE_TAIL;
        let lifeline_h = (lifeline_bottom - lifeline_top).max(1.0);
        let mut lifeline_ids = Vec::with_capacity(self.participants.len());
        let mut groups = vec![None; self.participants.len()];
        for a in &self.activations {
            groups[a.lane].get_or_insert_with(crate::engine::model::new_id);
        }
        for (participant, group) in self.participants.iter().zip(&groups) {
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
            line.base.group_id.clone_from(group);
            lifeline_ids.push(line.base.id.clone());
            elements.push(Element::Shape(line));
        }

        let message_y = |row: usize| row_y[row] + heights[row] / 2. - 4.;
        let mut bars = Vec::with_capacity(self.activations.len());
        for a in &self.activations {
            let participant = &self.participants[a.lane];
            let center = participant.x + participant.width / 2.;
            let left = center + (a.depth as f64 - 1.) * ACTIVATION_WIDTH / 2.;
            let top = a.first.map_or(lifeline_top, |row| {
                let y = message_y(row);
                if matches!(&self.rows[row], Row::Message(m) if m.from == m.to && m.to == a.lane) {
                    y - 16.
                } else {
                    y
                }
            });
            let bottom = a.last.map_or(lifeline_bottom, message_y);
            let mut bar = ShapeElement::new(
                left,
                top,
                ACTIVATION_WIDTH,
                (bottom - top).max(10.),
                ShapeKind::Rectangle,
            );
            bar.base.group_id.clone_from(&groups[a.lane]);
            bar.style.fill = Fill::solid(self.style.fill_color.clone());
            bar.style.stroke.color = stroke.clone();
            bars.push(bar.base.clone());
            elements.push(Element::Shape(bar));
        }
        elements.extend(titles.into_iter().map(Element::Text));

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
        for (participant, group) in self.participants.iter().zip(&groups) {
            let mut shape = ShapeElement::new(
                participant.x,
                head_top,
                participant.width,
                participant.height,
                ShapeKind::Terminator,
            );
            shape.base.group_id.clone_from(group);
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
            let (left, width, height) = notes[index].expect("已经量过便签");
            let mut rect =
                ShapeElement::new(left, row_y[index], width, height, ShapeKind::Rectangle);
            rect.style.fill.color = Some(tinted.clone());
            rect.style.stroke.color = stroke.clone();
            if !note.text.is_empty() {
                rect.text = Some(TextProps::new(note.text.clone(), self.style.text.clone()));
            }
            elements.push(Element::Shape(rect));
        }

        // 连接最上层激活条的近侧。未激活的端点仍绑定生命线。
        let ratio_at = |lane: usize, y: f64, right: bool| {
            let active = self
                .activations
                .iter()
                .zip(&bars)
                .rev()
                .find(|(a, b)| a.lane == lane && y >= b.y && y <= b.y + b.height + 1e-6);
            let (id, x, top, height) = match active {
                Some((_, b)) => (&b.id, if right { 1. } else { 0. }, b.y, b.height),
                None => (&lifeline_ids[lane], 0.5, lifeline_top, lifeline_h),
            };
            Endpoint::Port {
                element_id: id.clone(),
                port: PortRef::Ratio {
                    point: Point::new(x, ((y - top) / height).clamp(0., 1.)),
                },
            }
        };
        for (index, row) in self.rows.iter().enumerate() {
            let Row::Message(message) = row else {
                continue;
            };
            let y = message_y(index);
            let (start, end, waypoints) = if message.from == message.to {
                // 自环：从生命线伸出去再回来
                let center =
                    self.participants[message.from].x + self.participants[message.from].width / 2.0;
                let reach = center
                    + SELF_MESSAGE_REACH
                    + self
                        .activations
                        .iter()
                        .zip(&bars)
                        .filter(|(a, b)| a.lane == message.from && y >= b.y && y <= b.y + b.height)
                        .map(|(_, b)| b.x + b.width - center)
                        .fold(0., f64::max);
                (
                    ratio_at(message.from, y, message.from <= message.to),
                    ratio_at(message.to, y - 16.0, true),
                    vec![Point::new(reach, y), Point::new(reach, y - 16.0)],
                )
            } else {
                (
                    ratio_at(message.from, y, message.from <= message.to),
                    ratio_at(message.to, y, message.to < message.from),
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
                flow_animation: None,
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

fn parse_message(text: &str) -> Option<ParsedMessage<'_>> {
    let (text, label) = split_once(text, ':')?;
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
        let (action, to) = match rest.as_bytes().first() {
            Some(b'+') => (Action::Start, rest[1..].trim()),
            Some(b'-') => (Action::Stop, rest[1..].trim()),
            _ => (Action::Plain, rest),
        };
        if from.is_empty() || to.is_empty() || to.starts_with(['+', '-']) {
            return None;
        }
        return Some(ParsedMessage {
            sender: from,
            receiver: to,
            head,
            dashed,
            label: source::label(label),
            action,
        });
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
    fn notes_sit_beside_the_lifeline_and_missing_names_are_errors() {
        let (elements, issues) = compile_code(
            "sequenceDiagram\nA->>B: A -->> B\nNote left of A: start\nNote right of B: end",
        );
        assert!(issues.is_empty());
        let boxes = shapes(&elements);
        let lanes: Vec<_> = boxes
            .iter()
            .filter(|e| e.base.width == LIFELINE_WIDTH)
            .collect();
        assert_eq!(lanes.len(), 2);
        let note = |label: &str| {
            &boxes
                .iter()
                .find(|s| s.text.as_ref().is_some_and(|t| t.content == label))
                .unwrap()
                .base
        };
        assert!(note("start").x + note("start").width < lanes[0].base.x);
        assert!(note("end").x > lanes[1].base.x);
        for bad in ["->>B: missing", "A->>+: missing", "Note right of : missing"] {
            let (_, issues) = compile_code(&format!("sequenceDiagram\n{bad}"));
            assert_eq!(issues[0].line, 2);
        }
    }

    #[test]
    fn empty_and_mismatched_sequence_blocks_report_source_lines() {
        for (code, at) in [
            ("sequenceDiagram\nloop retry\nend", 2),
            (
                "sequenceDiagram\nparticipant A\nalt ok\nelse skip\nA->>B: ok\nend",
                3,
            ),
            ("sequenceDiagram\nloop retry\nA->>B: msg\nelse skip\nend", 4),
            ("sequenceDiagram\npar jobs\nA->>B: run\noption stop\nend", 4),
            ("sequenceDiagram\ncritical lock\nA->>B: run", 2),
        ] {
            let (_, errors) = compile_code(code);
            assert_eq!(errors[0].line, at, "{code}");
        }
    }

    #[test]
    fn parallel_and_critical_frames_reserve_separate_headers_and_number_only_messages() {
        let (elements, issues) = compile_code("sequenceDiagram\nautonumber\npar work\ncritical lock\nA->>B: save\noption retry\nNote over A,B: busy\nB-->>A: retry\nend\nand notify\nbreak stop\nA->>B: cancel\nend\nend");
        assert!(issues.is_empty(), "{issues:?}");
        let labels = elements
            .iter()
            .filter_map(|e| {
                if let Element::Text(t) = e {
                    Some(t)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>();
        assert_eq!(labels.len(), 5);
        for (i, label) in labels.iter().enumerate() {
            for next in labels.iter().skip(i + 1) {
                assert!(
                    next.base.y >= label.base.y + label.base.height
                        || label.base.y >= next.base.y + next.base.height
                );
            }
        }
        let messages = connectors(&elements);
        assert_eq!(
            messages
                .iter()
                .map(|m| m.text.as_ref().unwrap().content.as_str())
                .collect::<Vec<_>>(),
            ["1. save", "2. retry", "3. cancel"]
        );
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
    fn activation_bars_stack_and_bind_the_message_to_the_visible_edge() {
        let (elements,issues) = compile_code("sequenceDiagram\nA->>+B: open\nB->>C: call\nactivate B\nC-->>B: result\ndeactivate B\nB-->>-A: done\nA->>B: idle");
        assert!(issues.is_empty(), "{issues:?}");
        let all = shapes(&elements);
        let bars: Vec<_> = all
            .iter()
            .filter(|s| s.base.width == ACTIVATION_WIDTH)
            .collect();
        assert_eq!(bars.len(), 2);
        let (outer, inner) = (&bars[0].base, &bars[1].base);
        assert!(outer.y < inner.y && outer.y + outer.height > inner.y + inner.height);
        assert_eq!(inner.x - outer.x, ACTIVATION_WIDTH / 2.);
        assert!(outer.group_id.is_some());
        assert_eq!(
            all.iter()
                .filter(|s| s.base.group_id == outer.group_id)
                .count(),
            4
        );
        let lines = connectors(&elements);
        for (end, bar, x, y) in [
            (&lines[0].end, outer, 0., 0.),
            (&lines[1].start, inner, 1., 0.),
            (&lines[2].end, inner, 1., 1.),
            (&lines[3].start, outer, 0., 1.),
        ] {
            let Endpoint::Port {
                element_id,
                port: PortRef::Ratio { point },
            } = end
            else {
                panic!("未绑定激活条")
            };
            assert_eq!(element_id, &bar.id);
            assert_eq!(*point, Point::new(x, y));
        }
        assert!(
            matches!(&lines[4].end, Endpoint::Port {element_id,..} if all.iter().any(|s| s.base.width == LIFELINE_WIDTH && s.base.id == *element_id))
        );
    }

    #[test]
    fn inactive_ends_are_rejected_and_unclosed_bars_reach_the_tail() {
        for input in ["deactivate B", "A-->>-B: bad", "activate", "A->>++B: bad"] {
            let (_, issues) = compile_code(&format!("sequenceDiagram\n{input}"));
            assert_eq!(issues[0].line, 2);
        }
        let (_, issues) = compile_code(&format!("sequenceDiagram\n{}", "activate B\n".repeat(9)));
        assert_eq!(issues[0].line, 10);
        let (elements, issues) = compile_code("sequenceDiagram\nactivate B\nB->>A: go");
        assert!(issues.is_empty());
        let all = shapes(&elements);
        let line = all.iter().find(|s| s.base.width == LIFELINE_WIDTH).unwrap();
        let bar = all
            .iter()
            .find(|s| s.base.width == ACTIVATION_WIDTH)
            .unwrap();
        assert_eq!(
            (line.base.y, line.base.height),
            (bar.base.y, bar.base.height)
        );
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
