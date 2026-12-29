//! 流程图（`flowchart` / `graph`）：解析成节点、连线与子图，再分层布局成图形与连接线。
//!
//! - 节点：形状写法映射到内置符号表，尺寸用引擎的文字度量算（见 [`node_size`]）；
//! - 连线：钉在两端元素的固定端口上（顺流向的从下游一侧出、进对面的那一侧），边文字是连线标注；
//! - 子图：当复合节点参与上一层的布局（排出来是一个整体，不与外面的节点交错），画成带标题的容器框；
//! - 解析不了的那一句报成带行号的问题并跳过，其余的照画。
//!
//! 先收集样式，节点注册完再应用。点击指令不执行。

use super::styles::{Paint, Rules};
use std::collections::HashMap;

use super::layout;
use super::source::{self, Direction, Statement};
use super::{MermaidIssue, MermaidStyle};
use crate::engine::geom::{element_center, Point};
use crate::engine::model::{
    Arrowhead, ConnectorElement, ConnectorKind, DashStyle, Element, ElementBase, Endpoint,
    FillKind, LineStyle, PortRef, ShapeElement, ShapeKind, TextAlign, TextElement, TextProps,
    TextStyle, VAlign,
};
use crate::engine::ports;
use crate::engine::render::TEXT_PADDING;
use crate::engine::shapes::Geometry;
use crate::engine::text::{layout_text, TextMeasurer};
use crate::engine::theme;

/// 节点的文字区在文字外留的余量（pt，含排版内边距）：左右 / 上下。
const LABEL_PAD_X: f64 = 14.0;
const LABEL_PAD_Y: f64 = 10.0;
/// 节点 / 标注一行最宽排到这么多（pt），再宽就折行。
const MAX_LABEL_WIDTH: f64 = 220.0;
/// 子图框里内容四周留的白（pt）、标题与内容之间的间距、标题离框角的距离。
const CLUSTER_PAD: f64 = 14.0;
const TITLE_GAP: f64 = 6.0;
const TITLE_PAD: f64 = 10.0;
/// 上限：再多就不排了（对话框里手写的图到不了这个量级，再大布局与布线都会卡）。
pub(super) const MAX_NODES: usize = 400;
pub(super) const MAX_EDGES: usize = 800;
pub(super) const MAX_CLUSTERS: usize = 60;

/// 一个节点。
pub(super) struct Node {
    /// 来源代码里的节点标识（`A`、`n1`…）：稳定键、局部改图对位用。
    pub id: String,
    pub paint: Paint,
    pub text: String,
    pub shape: ShapeKind,
    pub flip_h: bool,
    pub flip_v: bool,
    /// 挑的符号包符号（`包/符号`，来自 `A@{ stencil: … }`）；`shape` 是它没装载时的替身。
    pub stencil: Option<String>,
    /// 所在的子图（`clusters` 的下标；0 是顶层）。
    pub cluster: usize,
}

/// 一条连线。
pub(super) struct Edge {
    pub from: usize,
    pub to: usize,
    pub label: String,
    pub line: LineStyle,
}

pub(super) struct Cluster {
    pub title: String,
    /// 外面一层子图的下标（顶层是 0）。
    pub parent: usize,
    /// 子图自己声明的方向（`direction LR`）；没有就跟着外面的走。
    pub direction: Option<Direction>,
}

/// 解析出来的图。`clusters[0]` 是顶层（没有框、跟着图头的方向）。
pub(super) struct Graph {
    rules: Rules,
    pub direction: Direction,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub clusters: Vec<Cluster>,
    /// 具名子图与复合状态在父级是连线可引用的节点，绘制与排版时用对应的容器替代。
    pub frames: HashMap<usize, usize>,
}

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

struct Parser<'a> {
    graph: Graph,
    by_id: HashMap<String, usize>,
    /// 打开着还没 `end` 的子图。
    stack: Vec<(usize, u32)>,
    /// 显式形状不能被后续的同名子图吞掉。只在线端出现过的标识可以前向引用。
    explicit: std::collections::HashSet<usize>,
    base_line: &'a LineStyle,
    issues: &'a mut Vec<MermaidIssue>,
    /// 正在解析的语句的行号。
    line: u32,
    /// 已经报过「太多了」。
    over_limit: bool,
}

/// 解析流程图的语句（图类型声明之后的部分）。`base_line` 是连线的底样式（线宽、箭头取自
/// 「默认连接线」），虚线 / 粗线 / 两端箭头按写法在它上面改。出错的问题追加到 `issues`。
pub(super) fn parse(
    statements: &[Statement<'_>],
    direction: Direction,
    base_line: &LineStyle,
    issues: &mut Vec<MermaidIssue>,
) -> Graph {
    let mut parser = Parser {
        graph: Graph {
            rules: Rules::default(),
            direction,
            nodes: Vec::new(),
            edges: Vec::new(),
            frames: HashMap::new(),
            clusters: vec![Cluster {
                title: String::new(),
                parent: 0,
                direction: None,
            }],
        },
        by_id: HashMap::new(),
        stack: Vec::new(),
        explicit: Default::default(),
        base_line,
        issues,
        line: 1,
        over_limit: false,
    };
    for &(line, text) in statements {
        parser.line = line;
        parser.statement(text);
    }
    // 没关上的子图：报出来，到结尾算关上
    while let Some((index, line)) = parser.stack.pop() {
        parser.line = line;
        parser.report(format!(
            "subgraph「{}」没有对应的 end",
            parser.graph.clusters[index].title
        ));
    }
    for (id, index) in parser.by_id {
        parser.graph.nodes[index].paint = parser.graph.rules.node(&id);
    }
    parser.graph
}

impl<'a> Parser<'a> {
    fn report(&mut self, message: String) {
        self.issues.push(MermaidIssue {
            line: self.line,
            message,
        });
    }

    fn statement(&mut self, text: &str) {
        let text = text.trim();
        let (word, rest) = source::split_word(text);
        let keyword = word.to_ascii_lowercase();
        match keyword.as_str() {
            "subgraph" => {
                self.open_subgraph(rest);
                return;
            }
            "end" => {
                if rest.is_empty() {
                    if self.stack.pop().is_none() {
                        self.report("多余的 end：前面没有对应的 subgraph".to_string());
                    }
                } else {
                    self.report(format!("无法识别的语句「{text}」"));
                }
                return;
            }
            "direction" => {
                match Direction::parse(rest) {
                    // 子图里写的只管这个子图；顶层声明里的方向由图头定
                    Some(direction) => match self.stack.last().copied() {
                        Some((index, _)) => self.graph.clusters[index].direction = Some(direction),
                        None => self.graph.direction = direction,
                    },
                    None => self.report(format!("无法识别的方向「{rest}」")),
                }
                return;
            }
            // 后面跟的是连线就是名字恰好相同的节点
            "style" | "classdef" | "class" | "linkstyle" | "click"
                if !rest.starts_with(['-', '=', '<']) =>
            {
                if keyword != "click" {
                    self.graph.rules.read(&keyword, rest);
                }
                return;
            }
            _ => {}
        }
        if let Err(message) = self.chain(text) {
            self.report(message);
        }
    }

    fn open_subgraph(&mut self, rest: &str) {
        if self.graph.clusters.len() > MAX_CLUSTERS {
            self.too_many("子图", MAX_CLUSTERS);
            return;
        }
        if self.stack.len() >= 8 {
            self.report("子图最多嵌套 8 层".to_string());
            return;
        }
        let (id, title) = match subgraph_title(rest) {
            Ok(pair) => pair,
            Err(message) => {
                self.report(message.to_string());
                (None, String::new())
            }
        };
        let parent = self.stack.last().map_or(0, |&(index, _)| index);
        let index = self.graph.clusters.len();
        if let Some(id) = id {
            let node = self.register(id, None);
            if self.by_id.get(id) == Some(&node) {
                if self.graph.frames.contains_key(&node) || self.explicit.contains(&node) {
                    self.report(format!("子图「{id}」重复声明或与节点重名"));
                } else {
                    self.graph.nodes[node].cluster = parent;
                    self.graph.frames.insert(node, index);
                }
            }
        }
        self.graph.clusters.push(Cluster {
            title,
            parent,
            direction: None,
        });
        self.stack.push((index, self.line));
    }

    fn too_many(&mut self, name: &str, limit: usize) {
        if !self.over_limit {
            self.over_limit = true;
            self.report(format!("图太大：{name}超过 {limit} 个，多出来的没有排"));
        }
    }

    /// 一句「节点（与节点）连线 节点（与节点）连线 …」。
    fn chain(&mut self, text: &str) -> Result<(), String> {
        let mut at = 0;
        let mut left = self.node_list(text, &mut at)?;
        loop {
            at = skip_spaces(text, at);
            if at >= text.len() {
                return Ok(());
            }
            let start = at;
            let (spec, next) = match scan_edge(text, at) {
                Ok(Some(found)) => found,
                Ok(None) => return Err(format!("无法识别的语句「{text}」")),
                Err(message) => return Err(message),
            };
            at = next;
            let right = self.node_list(text, &mut at)?;
            if right.is_empty() {
                return Err(format!("连线「{}」后面缺少节点", text[start..next].trim()));
            }
            let line = spec.style(self.base_line);
            for from in &left {
                for to in &right {
                    if self.graph.edges.len() >= MAX_EDGES {
                        self.too_many("连线", MAX_EDGES);
                    } else {
                        self.graph.edges.push(Edge {
                            from: *from,
                            to: *to,
                            label: spec.label.clone(),
                            line: line.clone(),
                        });
                    }
                }
            }
            left = right;
        }
    }

    /// `A & B & C`：`&` 隔开的几个节点。到语句结尾是空表。
    fn node_list(&mut self, text: &str, at: &mut usize) -> Result<Vec<usize>, String> {
        let mut out = Vec::new();
        loop {
            *at = skip_spaces(text, *at);
            if !out.is_empty() {
                // 已经有一个节点了：只有 `&` 才接着数下一个
                if !text[*at..].starts_with('&') {
                    break;
                }
                *at = skip_spaces(text, *at + 1);
            }
            if *at >= text.len() {
                break;
            }
            out.push(self.node(text, at)?);
        }
        Ok(out)
    }

    /// 一个节点：标识、可选的 `:::类名`、可选的形状。`tidy` 从 `A@{ shape, stencil }` 改写出来的
    /// 两个类（`A["…"]:::shape-云形:::stencil-包-符号`）写在形状前后都认，挂在节点上而不当样式类记。
    fn node(&mut self, text: &str, at: &mut usize) -> Result<usize, String> {
        let start = *at;
        while !id_end_at(text, *at) {
            *at += char_at(text, *at).map_or(0, char::len_utf8);
        }
        let id = &text[start..*at];
        if id.is_empty() {
            return Err(format!("无法识别的语句「{text}」"));
        }
        let before = self.read_classes(text, id, at);
        let shape = if matches!(char_at(text, *at), Some('(' | '[' | '{' | '>')) {
            let Some(spec) = parse_shape(text, *at) else {
                return Err(format!("节点「{id}」的形状写法不对：{}", &text[start..]));
            };
            *at = spec.end;
            let after = self.read_classes(text, id, at);
            Some(ShapeSpec {
                kind: after.kind.unwrap_or(spec.kind),
                stencil: before.stencil.or(after.stencil),
                ..spec
            })
        } else if before.stencil.is_some() || before.kind.is_some() {
            // 只带了类、没写形状：文字就是标识，形状按类里的（没有就按内置替身矩形）
            Some(ShapeSpec {
                text: id.to_string(),
                kind: before.kind.unwrap_or(ShapeKind::Rectangle),
                flip_h: false,
                flip_v: false,
                stencil: before.stencil,
                end: *at,
            })
        } else {
            None
        };
        let explicit = shape.is_some();
        let index = self.register(id, shape);
        if explicit {
            if self.graph.frames.contains_key(&index) {
                return Err(format!("节点「{id}」与子图重名"));
            }
            if self.explicit.insert(index) {
                if let Some(&(parent, _)) = self.stack.last() {
                    self.graph.nodes[index].cluster = parent;
                }
            }
        }
        Ok(index)
    }

    /// 读标识后面的 `:::类名`（可以连着几个）。其中记形状 / 符号的两个不当样式类记，其余照旧。
    fn read_classes(&mut self, text: &str, id: &str, at: &mut usize) -> Tags {
        let mut tags = Tags::default();
        while text[*at..].starts_with(":::") {
            *at += 3;
            let start = *at;
            while !id_end_at(text, *at) {
                *at += char_at(text, *at).map_or(0, char::len_utf8);
            }
            let class = &text[start..*at];
            if let Some(key) = super::tidy::stencil_of_class(class) {
                tags.stencil = Some(key);
            } else if let Some(kind) = super::tidy::shape_of_class(class) {
                tags.kind = Some(kind);
            } else {
                self.graph.rules.assign(id, class);
            }
        }
        tags
    }

    /// 按标识找节点；第一次出现时建一个（文字就是标识、矩形、属于当前的子图）。带形状的写法
    /// 更新它的文字、形状与符号。
    fn register(&mut self, id: &str, shape: Option<ShapeSpec>) -> usize {
        if let Some(&index) = self.by_id.get(id) {
            if let Some(spec) = shape {
                let node = &mut self.graph.nodes[index];
                node.text = spec.text;
                node.shape = spec.kind;
                node.flip_h = spec.flip_h;
                node.flip_v = spec.flip_v;
                node.stencil = spec.stencil;
            }
            return index;
        }
        if self.graph.nodes.len() >= MAX_NODES {
            self.too_many("节点", MAX_NODES);
            // 多出来的节点并到最后一个上：连线仍有两头，只是指到同一个元素
            return self.graph.nodes.len() - 1;
        }
        let index = self.graph.nodes.len();
        let spec = shape.unwrap_or(ShapeSpec {
            text: id.to_string(),
            kind: ShapeKind::Rectangle,
            flip_h: false,
            flip_v: false,
            stencil: None,
            end: 0,
        });
        self.graph.nodes.push(Node {
            id: id.to_string(),
            paint: Paint::default(),
            text: spec.text,
            shape: spec.kind,
            flip_h: spec.flip_h,
            flip_v: spec.flip_v,
            stencil: spec.stencil,
            cluster: self.stack.last().map_or(0, |&(index, _)| index),
        });
        self.by_id.insert(id.to_string(), index);
        index
    }
}

// ---------------------------------------------------------------------------
// 扫描：标识、形状、连线
// ---------------------------------------------------------------------------

fn char_at(s: &str, at: usize) -> Option<char> {
    s[at..].chars().next()
}

fn skip_spaces(s: &str, mut at: usize) -> usize {
    while let Some(c) = char_at(s, at) {
        if c.is_whitespace() {
            at += c.len_utf8();
        } else {
            break;
        }
    }
    at
}

fn take_while(s: &str, from: usize, keep: impl Fn(char) -> bool) -> usize {
    let mut at = from;
    while let Some(c) = char_at(s, at) {
        if keep(c) {
            at += c.len_utf8();
        } else {
            break;
        }
    }
    at
}

/// 标识到这里为止：空白、`&`、形状的括号、连线的起笔（`--` `-.` `->` `==`）、样式类 `:::`。
fn id_end_at(s: &str, at: usize) -> bool {
    match char_at(s, at) {
        Some('-') => matches!(char_at(s, at + 1), Some('-' | '.' | '=' | '>')),
        Some(':') => s[at..].starts_with(":::"),
        Some(c) => c.is_whitespace() || "&([{>|=<".contains(c),
        None => true,
    }
}

/// 单个标识兼作标题，带空格的普通标题不隐式注册节点。
fn subgraph_title(rest: &str) -> Result<(Option<&str>, String), &'static str> {
    let rest = rest.trim();
    let error = "子图标题应为名称或 标识[标题]";
    if rest.is_empty() {
        return Err(error);
    }
    if let Some(quoted) = rest.strip_prefix('"') {
        return Ok((None, source::label(quoted.strip_suffix('"').ok_or(error)?)));
    }
    let mut at = 0;
    while !id_end_at(rest, at) {
        at += char_at(rest, at).unwrap().len_utf8();
    }
    let id = &rest[..at];
    let tail = skip_spaces(rest, at);
    if rest[tail..].starts_with('[') {
        let (_, first, last, end) = read_body(rest, tail + 1, "[").ok_or(error)?;
        if id.is_empty() || end != rest.len() {
            return Err(error);
        }
        return Ok((Some(id), source::label(&rest[first..last])));
    }
    Ok((
        (!id.is_empty() && at == rest.len()).then_some(id),
        source::label(rest),
    ))
}

struct ShapeSpec {
    text: String,
    kind: ShapeKind,
    flip_h: bool,
    flip_v: bool,
    /// 挑的符号包符号（`包/符号`，编在样式类里）；没有就 `None`。
    stencil: Option<String>,
    /// 收尾符之后的位置。
    end: usize,
}

/// 节点后面 `:::类名` 里记形状 / 符号的两个（见 [`super::tidy`]）。
#[derive(Default)]
struct Tags {
    kind: Option<ShapeKind>,
    stencil: Option<String>,
}

/// 形状写法表：(开头, 收尾, 形状, 左右镜像, 上下镜像)。
const SHAPES: &[(&str, &str, ShapeKind, bool, bool)] = &[
    ("([", "])", ShapeKind::Terminator, false, false),
    ("[[", "]]", ShapeKind::PredefinedProcess, false, false),
    ("[(", ")]", ShapeKind::Cylinder, false, false),
    ("((", "))", ShapeKind::Circle, false, false),
    ("{{", "}}", ShapeKind::Hexagon, false, false),
    ("[/", "/]", ShapeKind::Parallelogram, false, false),
    ("[/", "\\]", ShapeKind::Trapezoid, false, false),
    ("[\\", "\\]", ShapeKind::Parallelogram, true, false),
    ("[\\", "/]", ShapeKind::Trapezoid, false, true),
    ("[", "]", ShapeKind::Rectangle, false, false),
    ("(", ")", ShapeKind::RoundedRectangle, false, false),
    ("{", "}", ShapeKind::Diamond, false, false),
    (">", "]", ShapeKind::Flag, false, false),
];

/// `at` 指着形状的开头。读出文字与形状。
fn parse_shape(s: &str, at: usize) -> Option<ShapeSpec> {
    // 两个字符的开头排在前面：先按长的认
    let open = SHAPES
        .iter()
        .map(|(open, ..)| *open)
        .find(|open| s[at..].starts_with(open))?;
    let (closer, text_start, text_end, end) = read_body(s, at + open.len(), open)?;
    let (_, _, kind, flip_h, flip_v) = *SHAPES
        .iter()
        .find(|(o, c, ..)| *o == open && *c == closer)?;
    Some(ShapeSpec {
        text: source::label(&s[text_start..text_end]),
        kind,
        flip_h,
        flip_v,
        stencil: None,
        end,
    })
}

/// 形状里的文字：整段带引号时到收引号为止（里面什么字符都可以），否则到第一个收尾符为止。
/// 同一个开头可能有几种收尾（`[/…/]` 与 `[/…\]`），先出现的那个算。返回命中的收尾符、
/// 文字的起止位置、收尾符之后的位置。
fn read_body(s: &str, from: usize, open: &str) -> Option<(&'static str, usize, usize, usize)> {
    let closers: Vec<&'static str> = SHAPES
        .iter()
        .filter(|(o, ..)| *o == open)
        .map(|(_, closer, ..)| *closer)
        .collect();
    if s[from..].starts_with('"') {
        let close = from + 1 + s[from + 1..].find('"')?;
        let after = skip_spaces(s, close + 1);
        let closer = closers
            .iter()
            .find(|closer| s[after..].starts_with(*closer))?;
        return Some((closer, from + 1, close, after + closer.len()));
    }
    let mut best: Option<(usize, &'static str)> = None;
    for closer in closers {
        if let Some(offset) = s[from..].find(closer) {
            if best.is_none_or(|(position, _)| from + offset < position) {
                best = Some((from + offset, closer));
            }
        }
    }
    let (position, closer) = best?;
    Some((closer, from, position, position + closer.len()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum End {
    None,
    Arrow,
    Circle,
}

struct EdgeSpec {
    label: String,
    dotted: bool,
    thick: bool,
    /// 起点也带箭头（`<-->`）。
    begin: bool,
    end: End,
}

impl EdgeSpec {
    /// 读连线收尾的记号：`>` 箭头、`o` 圆点、`x` 叉（暂不支持）。没有记号就是不带箭头。
    fn finish(&mut self, s: &str, at: usize) -> Result<usize, String> {
        match char_at(s, at) {
            Some('>') => {
                self.end = End::Arrow;
                Ok(at + 1)
            }
            Some('o') => {
                self.end = End::Circle;
                Ok(at + 1)
            }
            Some('x') => Err("暂不支持带「x」端点的连线（--x）".to_string()),
            _ => Ok(at),
        }
    }

    /// 在底样式上改出这条连线的线型：点线是虚线、粗线加倍、箭头按写法。
    fn style(&self, base: &LineStyle) -> LineStyle {
        LineStyle {
            dash: if self.dotted {
                DashStyle::Dash
            } else {
                DashStyle::Solid
            },
            width: if self.thick {
                (base.width * 2.0).max(2.0)
            } else {
                base.width
            },
            // 默认连接线不带箭头时，写了箭头的连线也要看得出箭头
            begin_arrow: if self.begin {
                arrow_of(base.end_arrow)
            } else {
                Arrowhead::None
            },
            end_arrow: match self.end {
                End::None => Arrowhead::None,
                End::Arrow => arrow_of(base.end_arrow),
                End::Circle => Arrowhead::Circle,
            },
            ..base.clone()
        }
    }
}

fn arrow_of(default: Arrowhead) -> Arrowhead {
    match default {
        Arrowhead::None => Arrowhead::Triangle,
        arrow => arrow,
    }
}

/// `at` 指着连线的起笔（或双向箭头的 `<`）。这里不是连线返回 `Ok(None)`；写法不对返回原因。
///
/// 线符是一串 `-` `.` `=`：带点的是点线（`-.->`），带等号的是粗线（`==>`），其余是实线；长度不限。
/// 两格的起笔（`--` `-.` `==`）后面跟文字：`-- 文字 -->`、`== 文字 ==>`、`-. 文字 .->`；
/// 三格及以上（`---` `===` `-.-`）本身就是不带箭头的连线。箭头之后可以用管道写标注：`-->|文字|`。
fn scan_edge(s: &str, at: usize) -> Result<Option<(EdgeSpec, usize)>, String> {
    let mut p = at;
    let begin = s[p..].starts_with('<');
    if begin {
        p += 1;
    }
    if !matches!(char_at(s, p), Some('-' | '=')) {
        return Ok(None);
    }
    let run = take_while(s, p, |c| matches!(c, '-' | '.' | '='));
    if run - p < 2 {
        return Err(format!(
            "连线「{}」不完整：至少要有两个减号（如 -->）",
            &s[at..run]
        ));
    }
    let short = run - p == 2;
    let mut spec = EdgeSpec {
        label: String::new(),
        dotted: s[p..run].contains('.'),
        thick: s[p..run].contains('='),
        begin,
        end: End::None,
    };
    p = spec.finish(s, run)?;
    // 管道标注：`-->|文字|`，或紧跟在不带箭头的连线之后（`---|文字|`）
    let pipe = skip_spaces(s, p);
    if s[pipe..].starts_with('|') {
        let Some(len) = s[pipe + 1..].find('|') else {
            return Err("连线的标注缺少右边的「|」".to_string());
        };
        spec.label = source::label(&s[pipe + 1..pipe + 1 + len]);
        return Ok(Some((spec, pipe + len + 2)));
    }
    // 行内标注：只有两格的起笔后面才跟文字（`-- 文字 -->`）
    if spec.end == End::None && short && !s[p..].trim().is_empty() {
        let Some(q) = inline_run(s, p) else {
            return Err(format!("连线「{}」缺少收尾（如 -- 文字 -->）", &s[at..]));
        };
        spec.label = source::label(&s[p..q]);
        let run = take_while(s, q, |c| matches!(c, '-' | '.' | '='));
        spec.dotted |= s[q..run].contains('.');
        spec.thick |= s[q..run].contains('=');
        p = spec.finish(s, run)?;
    }
    Ok(Some((spec, p)))
}

/// 从 `from` 起第一处「线符的起笔」：两个相连的 `-` `.` `=`。
fn inline_run(s: &str, from: usize) -> Option<usize> {
    let mut at = from;
    while let Some(c) = char_at(s, at) {
        if matches!(c, '-' | '.' | '=') && matches!(char_at(s, at + 1), Some('-' | '.' | '=')) {
            return Some(at);
        }
        at += c.len_utf8();
    }
    None
}

// ---------------------------------------------------------------------------
// 布局：子图当复合节点
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Child {
    Node(usize),
    Cluster(usize),
}

/// 一个作用域（顶层或一个子图）排出来的结果：整体尺寸，以及每个直接成员相对框左上角的位置。
struct ScopeLayout {
    width: f64,
    height: f64,
    content: Vec<(Child, f64, f64)>,
}

/// 一段文字的尺寸（pt）。
pub(super) fn text_extent(
    measurer: &dyn TextMeasurer,
    style: &TextStyle,
    text: &str,
) -> (f64, f64) {
    let laid = layout_text(measurer, style, text, MAX_LABEL_WIDTH);
    (laid.width, laid.height)
}

/// 节点的尺寸：文字的尺寸加上余量，再按形状的文字区内缩比例放大回去（文字刚好落在文字区里）；
/// 不小于符号默认尺寸的一半。圆形取正方形，菱形保持扁宽。挂了符号包符号的按符号自己的默认
/// 尺寸与文字区算（符号没装载时 `stencil` 已经是 `None`，照内置替身算）。取整到 pt。
pub(super) fn node_size(node: &Node, measurer: &dyn TextMeasurer, style: &TextStyle) -> (f64, f64) {
    let (text_w, text_h) = text_extent(measurer, style, &node.text);
    if let Some(stencil) = node
        .stencil
        .as_deref()
        .and_then(crate::engine::stencil::lookup_with_ports)
        .map(|(stencil, _)| stencil)
    {
        // 符号的文字区是单位框的比例（没有就与 `shapes::text_rect` 一样四周各让一成）
        let frame = stencil.text_frame.map_or([0.1, 0.1, 0.1, 0.1], |f| {
            [f.min_x, f.min_y, 1.0 - f.max_x, 1.0 - f.max_y]
        });
        let width = ((text_w + 2.0 * LABEL_PAD_X) / (1.0 - frame[0] - frame[2])).max(stencil.width);
        let height =
            ((text_h + 2.0 * LABEL_PAD_Y) / (1.0 - frame[1] - frame[3])).max(stencil.height);
        return (width.round().max(1.0), height.round().max(1.0));
    }
    let def = node.shape.def();
    let [left, top, right, bottom] = def.text_inset;
    let mut width = ((text_w + 2.0 * LABEL_PAD_X) / (1.0 - left - right)).max(def.width / 2.0);
    let mut height = ((text_h + 2.0 * LABEL_PAD_Y) / (1.0 - top - bottom)).max(def.height / 2.0);
    match node.shape {
        ShapeKind::Circle => {
            let side = width.max(height);
            width = side;
            height = side;
        }
        ShapeKind::Diamond | ShapeKind::Decision => width = width.max(height * 1.5),
        _ => {}
    }
    (width.round().max(1.0), height.round().max(1.0))
}

/// 把图排开，产出图形与连接线（左上角在原点附近）。绘制顺序：子图的框与标题、节点、连线。
/// 同 [`compile`]，另外返回与元素一一对应的稳定来源键（节点按源码标识、子图 / 标题 / 连线按序号）。
pub(super) fn compile_with_keys(
    graph: &Graph,
    measurer: &dyn TextMeasurer,
    style: &MermaidStyle,
) -> (Vec<Element>, Vec<Option<String>>) {
    let sizes: Vec<(f64, f64)> = graph
        .nodes
        .iter()
        .map(|node| node_size(node, measurer, &node.paint.text(&style.text)))
        .collect();
    let mut paints = vec![Paint::default(); graph.clusters.len()];
    for (&node, &index) in &graph.frames {
        paints[index] = graph.nodes[node].paint.clone();
    }
    let titles: Vec<_> = graph
        .clusters
        .iter()
        .zip(&paints)
        .map(|(cluster, paint)| text_extent(measurer, &paint.text(&style.text), &cluster.title))
        .collect();
    // 每个子图里的直接成员
    let mut children: Vec<Vec<Child>> = vec![Vec::new(); graph.clusters.len()];
    for (index, node) in graph.nodes.iter().enumerate() {
        if !graph.frames.contains_key(&index) {
            children[node.cluster].push(Child::Node(index));
        }
    }
    for (index, cluster) in graph.clusters.iter().enumerate().skip(1) {
        children[cluster.parent].push(Child::Cluster(index));
    }
    // 每条线在哪一层排：两端所在的子图的最近公共祖先
    let scopes: Vec<usize> = graph
        .edges
        .iter()
        .map(|edge| {
            common_ancestor(
                graph,
                graph.nodes[edge.from].cluster,
                graph.nodes[edge.to].cluster,
            )
        })
        .collect();

    // 下标大的子图在里面：倒着排，排到一层时它的子图都已经排好了
    let mut layouts: Vec<ScopeLayout> = (0..graph.clusters.len())
        .map(|_| ScopeLayout {
            width: 0.0,
            height: 0.0,
            content: Vec::new(),
        })
        .collect();
    for index in (0..graph.clusters.len()).rev() {
        layouts[index] = scope_layout(graph, index, &children, &sizes, &titles, &scopes, &layouts);
    }
    let mut node_at = vec![(0.0, 0.0); graph.nodes.len()];
    let mut cluster_at = vec![(0.0, 0.0); graph.clusters.len()];
    place_children(0, &layouts, &mut node_at, &mut cluster_at);

    let mut elements = Vec::new();
    let mut keys: Vec<Option<String>> = Vec::new();
    let mut frames = vec![None; graph.clusters.len()];
    // 子图的框与标题：外层在前（画在下面）
    for (index, cluster) in graph.clusters.iter().enumerate().skip(1) {
        let (x, y) = cluster_at[index];
        let mut frame = ShapeElement::new(
            x,
            y,
            layouts[index].width,
            layouts[index].height,
            ShapeKind::Container,
        );
        frame.base.container_id = frames[cluster.parent]
            .as_ref()
            .map(|f: &ShapeElement| f.base.id.clone());
        // 子图的底是线条色调淡的颜色（线条色本身很浅时就用节点的填充色），描边用同一个线条色
        frame.style.fill.color = Some(
            theme::tint_shade(&style.stroke_color, 0.88)
                .unwrap_or_else(|| style.fill_color.clone()),
        );
        frame.style.stroke.color = style.stroke_color.clone();
        paints[index].shape(&mut frame);
        frames[index] = Some(frame.clone());
        elements.push(Element::Shape(frame));
        keys.push(Some(format!("cluster:{index}")));
        if !cluster.title.is_empty() {
            let mut title = text_box(
                x + TITLE_PAD,
                y + TITLE_PAD,
                &cluster.title,
                titles[index],
                &title_style(&paints[index].text(&style.text)),
            );
            if let Some(frame) = &frames[index] {
                title.base.container_id = Some(frame.base.id.clone());
                title.base.y = y
                    + (frame.base.height * crate::engine::shapes::HEADER_RATIO - title.base.height)
                        / 2.;
            }
            elements.push(Element::Text(title));
            keys.push(Some(format!("title:{index}")));
        }
    }
    // 节点
    let shapes: Vec<ShapeElement> = graph
        .nodes
        .iter()
        .zip(&sizes)
        .zip(&node_at)
        .enumerate()
        .map(|(i, ((node, &(width, height)), &(x, y)))| {
            if let Some(&index) = graph.frames.get(&i) {
                return frames[index].clone().expect("容器已经按父级顺序生成");
            }
            let mut shape = ShapeElement::new(x, y, width, height, node.shape);
            shape.base.container_id = frames[node.cluster].as_ref().map(|f| f.base.id.clone());
            shape.base.flip_h = node.flip_h;
            shape.base.flip_v = node.flip_v;
            // 挑的符号包符号：装载了才挂上；没装载照内置替身画（与手写代码引用没装载的包同一规则）
            shape.stencil = node
                .stencil
                .as_deref()
                .filter(|key| super::stencil_lookup(key))
                .map(str::to_string);
            if shape.style.fill.kind != FillKind::None {
                shape.style.fill.color = Some(style.fill_color.clone());
            }
            shape.style.stroke.color = style.stroke_color.clone();
            node.paint.shape(&mut shape);
            shape.text = (!node.text.is_empty())
                .then(|| TextProps::new(node.text.clone(), node.paint.text(&style.text)));
            shape
        })
        .collect();
    let ids: Vec<String> = shapes.iter().map(|shape| shape.base.id.clone()).collect();
    for (i, shape) in shapes.iter().enumerate() {
        if !graph.frames.contains_key(&i) {
            elements.push(Element::Shape(shape.clone()));
            keys.push(Some(format!("node:{}", graph.nodes[i].id)));
        }
    }
    // 连线最后：压在节点与子图的框上面，标注不被盖住
    for (index, (edge, &scope)) in graph.edges.iter().zip(&scopes).enumerate() {
        let paint = graph.rules.link(index);
        let (from, to) = (&shapes[edge.from], &shapes[edge.to]);
        let direction = effective_direction(graph, scope).unwrap_or(graph.direction);
        let (start, end) = choose_ports(from, to, direction);
        elements.push(Element::Connector(ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Orthogonal,
            start: Endpoint::Port {
                element_id: ids[edge.from].clone(),
                port: PortRef::Index { index: start },
            },
            end: Endpoint::Port {
                element_id: ids[edge.to].clone(),
                port: PortRef::Index { index: end },
            },
            waypoints: Vec::new(),
            style: paint.line(&edge.line),
            text: (!edge.label.is_empty())
                .then(|| TextProps::new(edge.label.clone(), paint.text(&style.text))),
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        }));
        keys.push(Some(format!("edge:{index}")));
    }
    (elements, keys)
}

/// 自上而下把每个子图的内容摆到绝对位置上。
fn place_children(
    index: usize,
    layouts: &[ScopeLayout],
    node_at: &mut [(f64, f64)],
    cluster_at: &mut [(f64, f64)],
) {
    let (ox, oy) = cluster_at[index];
    for &(child, dx, dy) in &layouts[index].content {
        let spot = (ox + dx, oy + dy);
        match child {
            Child::Node(node) => node_at[node] = spot,
            Child::Cluster(cluster) => {
                cluster_at[cluster] = spot;
                place_children(cluster, layouts, node_at, cluster_at);
            }
        }
    }
}

/// 这个子图实际用的方向：自己声明的，没有就跟着外面一层（顶层的来自图头）。
fn effective_direction(graph: &Graph, index: usize) -> Option<Direction> {
    let cluster = graph.clusters.get(index)?;
    match cluster.direction {
        Some(direction) => Some(direction),
        None if cluster.parent != index => effective_direction(graph, cluster.parent),
        None => None,
    }
}

/// 两个子图的最近公共祖先（顶层是 0）。
fn common_ancestor(graph: &Graph, mut a: usize, mut b: usize) -> usize {
    let depth = |mut index: usize| {
        let mut depth = 0;
        while graph.clusters[index].parent != index {
            index = graph.clusters[index].parent;
            depth += 1;
        }
        depth
    };
    let (mut da, mut db) = (depth(a), depth(b));
    while da > db {
        a = graph.clusters[a].parent;
        da -= 1;
    }
    while db > da {
        b = graph.clusters[b].parent;
        db -= 1;
    }
    while a != b {
        a = graph.clusters[a].parent;
        b = graph.clusters[b].parent;
    }
    a
}

/// 节点在作用域 `scope` 里对应的那一项：节点本身，或包着它的那层子图。
fn member_of(graph: &Graph, node: usize, scope: usize) -> Child {
    let mut index = graph.nodes[node].cluster;
    // 节点就在这一层里：节点自己
    if index == scope {
        return graph
            .frames
            .get(&node)
            .copied()
            .map_or(Child::Node(node), Child::Cluster);
    }
    // 往上走到「父级正好是这个作用域」的那一层子图
    while graph.clusters[index].parent != scope {
        index = graph.clusters[index].parent;
    }
    Child::Cluster(index)
}

/// 排一个作用域：子图当成一个整块参与分层布局（尺寸是它自己排出来的大小），连线的两端
/// 换成本层的成员；再把规范坐标按这个作用域的方向映射回去，四周留白、顶上给标题。
fn scope_layout(
    graph: &Graph,
    index: usize,
    children: &[Vec<Child>],
    sizes: &[(f64, f64)],
    titles: &[(f64, f64)],
    scopes: &[usize],
    layouts: &[ScopeLayout],
) -> ScopeLayout {
    let direction = effective_direction(graph, index).unwrap_or(graph.direction);
    let vertical = matches!(direction, Direction::Down | Direction::Up);
    let items = &children[index];
    let mut index_of: HashMap<Child, usize> = HashMap::new();
    for (position, &child) in items.iter().enumerate() {
        index_of.insert(child, position);
    }
    // 规范坐标里的尺寸：(横向, 沿流向)。横着流的图里两者对调
    let canonical: Vec<(f64, f64)> = items
        .iter()
        .map(|&child| {
            let (width, height) = match child {
                Child::Node(node) => sizes[node],
                Child::Cluster(cluster) => {
                    let layout = &layouts[cluster];
                    (layout.width, layout.height)
                }
            };
            if vertical {
                (width, height)
            } else {
                (height, width)
            }
        })
        .collect();
    let edges: Vec<(usize, usize)> = graph
        .edges
        .iter()
        .enumerate()
        .filter(|(edge, _)| scopes[*edge] == index)
        .filter_map(|(edge, _)| {
            let from = *index_of.get(&member_of(graph, graph.edges[edge].from, index))?;
            let to = *index_of.get(&member_of(graph, graph.edges[edge].to, index))?;
            // 两头落回本层同一项的连线不参与排布
            (from != to).then_some((from, to))
        })
        .collect();
    let laid = layout::layered(&canonical, &edges);
    let (content_w, content_h) = if vertical {
        (laid.size.0, laid.size.1)
    } else {
        (laid.size.1, laid.size.0)
    };
    let title = graph.clusters[index].title.as_str();
    let pad = if index == 0 { 0.0 } else { CLUSTER_PAD };
    let title_w = if title.is_empty() {
        0.
    } else {
        titles[index].0.ceil() + 2. * (TITLE_PAD + TEXT_PADDING)
    };
    let width = (content_w + 2. * pad).max(title_w);
    let (height, offset_y) = if index != 0 {
        let ratio = crate::engine::shapes::HEADER_RATIO;
        let header = titles[index].1.ceil() + 2. * TEXT_PADDING + TITLE_GAP;
        let height = ((content_h + 2. * pad) / (1. - ratio)).max(header / ratio);
        (height, height * ratio + pad)
    } else {
        (content_h, 0.)
    };
    let content = items
        .iter()
        .enumerate()
        .map(|(position, &child)| {
            let (x, y, _w, h) = laid.boxes[position];
            let (dx, dy) = match direction {
                Direction::Down => (x, y),
                Direction::Up => (x, laid.size.1 - (y + h)),
                Direction::Right => (y, x),
                Direction::Left => (laid.size.1 - (y + h), x),
            };
            (child, dx + (width - content_w) / 2., dy + offset_y)
        })
        .collect();
    ScopeLayout {
        width,
        height,
        content,
    }
}

// ---------------------------------------------------------------------------
// 连线的端口
// ---------------------------------------------------------------------------

/// 主轴（流向）与横轴（层内方向）上的单位向量。
fn axes(direction: Direction) -> (Point, Point) {
    match direction {
        Direction::Down => (Point::new(0.0, 1.0), Point::new(1.0, 0.0)),
        Direction::Up => (Point::new(0.0, -1.0), Point::new(1.0, 0.0)),
        Direction::Right => (Point::new(1.0, 0.0), Point::new(0.0, 1.0)),
        Direction::Left => (Point::new(-1.0, 0.0), Point::new(0.0, 1.0)),
    }
}

/// 这条连线的两端各钉在哪个固定端口上：
/// - 顺流向的（终点在前方、两个框沿流向不重叠）：从下游一侧出，进到终点上游那一侧；
/// - 自环：从横轴的正方向出去，从上游那一侧回来；
/// - 回头 / 并排的：两头都从同一侧出，绕到离得近的那一边。
///
/// 端口按「朝这个方向最对得上的固定端口」找：镜像过的形状（反向平行四边形）也落在画出来的那一侧。
fn choose_ports(from: &ShapeElement, to: &ShapeElement, direction: Direction) -> (u32, u32) {
    let (main, cross) = axes(direction);
    let back = Point::new(-main.x, -main.y);
    let (a, b) = (element_center(&from.base), element_center(&to.base));
    let along = (b.x - a.x) * main.x + (b.y - a.y) * main.y;
    let side = (b.x - a.x) * cross.x + (b.y - a.y) * cross.y;
    let half = |base: &ElementBase| {
        if main.x != 0.0 {
            base.width / 2.0
        } else {
            base.height / 2.0
        }
    };
    let port = |shape: &ShapeElement, way: Point| {
        ports::port_facing(&shape.base, Geometry::of(shape), way).unwrap_or(0)
    };
    if from.base.id == to.base.id {
        (port(from, cross), port(to, back))
    } else if along > half(&from.base) + half(&to.base) {
        (port(from, main), port(to, back))
    } else {
        let way = if side >= 0.0 {
            cross
        } else {
            Point::new(-cross.x, -cross.y)
        };
        (port(from, way), port(to, way))
    }
}

// ---------------------------------------------------------------------------
// 文字
// ---------------------------------------------------------------------------

fn title_style(base: &TextStyle) -> TextStyle {
    TextStyle {
        align: TextAlign::Left,
        v_align: VAlign::Top,
        ..base.clone()
    }
}

/// 独立的文字框（子图标题）：左对齐、顶对齐，尺寸刚好装下这段文字。
pub(super) fn text_box(
    x: f64,
    y: f64,
    text: &str,
    extent: (f64, f64),
    style: &TextStyle,
) -> TextElement {
    TextElement {
        base: ElementBase::new(
            x,
            y,
            (extent.0 + 2.0 * TEXT_PADDING).ceil().max(1.0),
            (extent.1 + 2.0 * TEXT_PADDING).ceil().max(1.0),
        ),
        text: TextProps::for_text_box(text.to_string(), style.clone()),
        style: Default::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::source::Header;
    use super::*;
    use crate::engine::text::FakeMeasurer;

    /// 解析 + 排版，返回（元素、问题）。
    fn build(code: &str) -> (Vec<Element>, Vec<MermaidIssue>) {
        let mut issues = Vec::new();
        let source = source::source(code);
        let (line, head) = source.head.expect("有图类型声明");
        let Header::Flowchart(direction, unknown) = source::header(head) else {
            panic!("应是流程图");
        };
        if let Some(unknown) = unknown {
            issues.push(MermaidIssue {
                line,
                message: format!("无法识别的方向「{unknown}」"),
            });
        }
        let mut statements: Vec<Statement<'_>> = source::split_statements(head)
            .into_iter()
            .skip(1)
            .map(|piece| (line, piece))
            .collect();
        for &(number, text) in &source.body {
            statements.extend(
                source::split_statements(text)
                    .into_iter()
                    .map(|piece| (number, piece)),
            );
        }
        let style = MermaidStyle::default();
        let graph = parse(&statements, direction, &style.line, &mut issues);
        (compile_with_keys(&graph, &FakeMeasurer, &style).0, issues)
    }

    fn shapes(elements: &[Element]) -> Vec<ShapeElement> {
        elements
            .iter()
            .filter_map(|element| match element {
                Element::Shape(shape) => Some(shape.clone()),
                _ => None,
            })
            .collect()
    }

    fn connectors(elements: &[Element]) -> Vec<ConnectorElement> {
        elements
            .iter()
            .filter_map(|element| match element {
                Element::Connector(connector) => Some(connector.clone()),
                _ => None,
            })
            .collect()
    }

    /// 节点按文字找（克隆出来：还要比它的位置与尺寸）。
    fn node_of(elements: &[Element], text: &str) -> ShapeElement {
        shapes(elements)
            .into_iter()
            .find(|shape| shape.text.as_ref().is_some_and(|t| t.content == text))
            .unwrap_or_else(|| panic!("没有文字为「{text}」的节点"))
    }

    fn overlaps(a: &ShapeElement, b: &ShapeElement) -> bool {
        let (x, y, w, h) = (a.base.x, a.base.y, a.base.width, a.base.height);
        let (bx, by, bw, bh) = (b.base.x, b.base.y, b.base.width, b.base.height);
        x < bx + bw && bx < x + w && y < by + bh && by < y + h
    }

    // ---- 解析：形状与文字 ----

    #[test]
    fn every_shape_syntax_maps_to_a_builtin_symbol() {
        let (elements, issues) = build(
            "flowchart TD\n\
             a[矩形]\n\
             b(圆角)\n\
             c([体育场])\n\
             d[[子程序]]\n\
             e[(数据库)]\n\
             f((圆形))\n\
             g{菱形}\n\
             h{{六边形}}\n\
             i[/平行四边形/]\n\
             j[\\反向\\]\n\
             k>旗帜]\n",
        );
        assert!(issues.is_empty(), "{issues:?}");
        let expect = [
            ("矩形", ShapeKind::Rectangle),
            ("圆角", ShapeKind::RoundedRectangle),
            ("体育场", ShapeKind::Terminator),
            ("子程序", ShapeKind::PredefinedProcess),
            ("数据库", ShapeKind::Cylinder),
            ("圆形", ShapeKind::Circle),
            ("菱形", ShapeKind::Diamond),
            ("六边形", ShapeKind::Hexagon),
            ("平行四边形", ShapeKind::Parallelogram),
            ("反向", ShapeKind::Parallelogram),
            ("旗帜", ShapeKind::Flag),
        ];
        for (text, kind) in expect {
            assert_eq!(node_of(&elements, text).shape, kind, "{text}");
        }
        // 反向平行四边形左右镜像
        assert!(node_of(&elements, "反向").base.flip_h);
        assert!(!node_of(&elements, "平行四边形").base.flip_h);
        // 引号里的内容可以有任何字符（包括换行的记号）
        let (elements, issues) = build("flowchart TD\n  q[\"A ] B\"] --> r\n");
        assert!(issues.is_empty(), "{issues:?}");
        assert_eq!(node_of(&elements, "A ] B").shape, ShapeKind::Rectangle);
    }

    #[test]
    fn node_labels_break_lines_and_decode_entities() {
        let (elements, issues) =
            build("flowchart TD\n  a[两行<br/>文字] --> b[#quot;引号#quot;]\n");
        assert!(issues.is_empty(), "{issues:?}");
        assert_eq!(
            node_of(&elements, "两行\n文字")
                .text
                .as_ref()
                .unwrap()
                .content,
            "两行\n文字"
        );
        assert!(elements
            .iter()
            .any(|element| matches!(element, Element::Shape(shape) if shape
                .text.as_ref().is_some_and(|t| t.content == "\"引号\""))));
    }

    // ---- 解析：连线 ----

    #[test]
    fn edge_syntax_covers_lengths_kinds_labels_and_both_ends() {
        let (elements, issues) = build(
            "flowchart LR\n\
             A --> B\n\
             B --- C\n\
             C -.-> D\n\
             D ==> E\n\
             A ----> F\n\
             A -- 文字一 --> G\n\
             A -->|文字二| H\n\
             A -. 文字三 .-> I\n\
             A == 文字四 ==> J\n\
             A <--> K\n",
        );
        assert!(issues.is_empty(), "{issues:?}");
        let edges = connectors(&elements);
        assert_eq!(edges.len(), 10);
        // 三种线型
        assert_eq!(edges[0].style.dash, DashStyle::Solid);
        assert_eq!(edges[1].style.end_arrow, Arrowhead::None, "--- 不带箭头");
        assert_eq!(edges[2].style.dash, DashStyle::Dash, "-.-> 点线");
        assert_eq!(edges[3].style.width, 2.0, "==> 粗线");
        // 四种标注写法
        for (index, label) in [(5, "文字一"), (6, "文字二"), (7, "文字三"), (8, "文字四")]
        {
            assert_eq!(
                edges[index].text.as_ref().map(|t| t.content.as_str()),
                Some(label),
                "{label}"
            );
        }
        // 两端箭头
        assert_eq!(edges[9].style.begin_arrow, Arrowhead::Triangle);
        assert_eq!(edges[9].style.end_arrow, Arrowhead::Triangle);
    }

    #[test]
    fn first_seen_node_ids_keep_their_id_as_label() {
        let (elements, issues) = build("flowchart TD\n  A --> B\n");
        assert!(issues.is_empty(), "{issues:?}");
        assert!(elements.iter().any(|element| matches!(element,
            Element::Shape(shape) if shape.text.as_ref().is_some_and(|t| t.content == "A"))));
    }

    #[test]
    fn a_and_groups_expand_into_multiple_edges() {
        let (elements, issues) = build("flowchart TD\n  A & B --> C & D\n");
        assert!(issues.is_empty(), "{issues:?}");
        assert_eq!(connectors(&elements).len(), 4);
    }

    #[test]
    fn edge_to_itself_is_a_self_loop_on_two_ports() {
        let (elements, issues) = build("flowchart TD\n  A[开始] --> A[开始]\n");
        assert!(issues.is_empty(), "{issues:?}");
        let edge = &connectors(&elements)[0];
        let (
            Endpoint::Port {
                element_id: from,
                port: start,
            },
            Endpoint::Port {
                element_id: to,
                port: end,
            },
        ) = (&edge.start, &edge.end)
        else {
            panic!("两端都应钉在元素上");
        };
        assert_eq!(from, to);
        assert_ne!(start, end, "自环从两个不同的端口进出");
    }

    #[test]
    fn style_directives_bind_even_before_the_nodes_and_links() {
        let (elements, issues) = build(
            "flowchart TD\n  classDef red fill:#f00\n  style A fill:#f00\n  class A red\n  click A \"alert('x')\"\n  linkStyle 0 stroke:#f00\n  A --> B\n",
        );
        assert!(issues.is_empty(), "{issues:?}");
        assert_eq!(connectors(&elements).len(), 1);
        assert_eq!(
            node_of(&elements, "A").style.fill.color.as_deref(),
            Some("#ff0000")
        );
        assert_eq!(connectors(&elements)[0].style.color, "#ff0000");
        // 名字恰好叫 classDef / style 的节点照常解析
        let (elements, issues) = build("flowchart TD\n  style[样式] --> B\n");
        assert!(issues.is_empty(), "{issues:?}");
        assert_eq!(shapes(&elements).len(), 2);
    }

    #[test]
    fn classes_and_direct_overrides_are_applied_before_measuring() {
        let (elements, issues) = build(
            "flowchart LR\nstyle A fill:#FAC,stroke-width:4px\nA[订单]:::is-new-->B:::is-new[发货]-->C[收货]\nclass B,C active\nclassDef default fill:#def,stroke:#258,color:#123\nclassDef is-new font-size:32px,font-weight:bold,fill:#ffeedd\nclassDef active font-style:italic\nstyle C fill:none",
        );
        assert!(issues.is_empty(), "{issues:?}");
        let a = node_of(&elements, "订单");
        let b = node_of(&elements, "发货");
        let c = node_of(&elements, "收货");
        assert_eq!(a.style.fill.color.as_deref(), Some("#ffaacc"));
        assert_eq!(a.style.stroke.width, 3.0);
        assert_eq!(a.style.stroke.color, "#225588");
        assert_eq!(b.style.fill.color.as_deref(), Some("#ffeedd"));
        assert_eq!(c.style.fill.kind, FillKind::None);
        assert!(b.base.height > c.base.height);
        let text = b.text.unwrap().style;
        assert_eq!(text.font_size, 24.0);
        assert_eq!(text.color, "#112233");
        assert!(text.bold && text.italic);
    }

    #[test]
    fn link_indices_follow_declaration_order_and_keep_endpoints() {
        let (elements,issues) = build(
            "graph TD\nA -->|出库| B --> C --> D\nlinkStyle default stroke:#999,stroke-width:2pt\nlinkStyle 0,2 stroke:#017,stroke-dasharray:5 3,color:#235\nlinkStyle 2 stroke-width:4px",
        );
        assert!(issues.is_empty(), "{issues:?}");
        let lines = connectors(&elements);
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].style.dash, DashStyle::Dash);
        assert_eq!(lines[0].text.as_ref().unwrap().style.color, "#223355");
        assert_eq!(lines[0].style.width, 2.0);
        assert_eq!(lines[1].style.color, "#999999");
        assert_eq!(lines[2].style.width, 3.0);
        assert_eq!(lines[2].style.color, "#001177");
        assert!(lines
            .iter()
            .all(|c| matches!(c.start, Endpoint::Port { .. })
                && matches!(c.end, Endpoint::Port { .. })));
    }

    #[test]
    fn invalid_values_do_not_replace_valid_class_defaults() {
        let (elements,issues)=build("flowchart TD\nA-->B\nclassDef default fill:#abc,stroke-width:3pt\nstyle A fill:url(x),stroke-width:NaN,font-size:1e40pt\nlinkStyle 9 stroke:#123");
        assert!(issues.is_empty(), "{issues:?}");
        let a = node_of(&elements, "A");
        assert_eq!(a.style.fill.color.as_deref(), Some("#aabbcc"));
        assert_eq!(a.style.stroke.width, 3.0);
        assert_eq!(
            a.text.unwrap().style.font_size,
            MermaidStyle::default().text.font_size
        );
        assert_eq!(connectors(&elements).len(), 1);
    }

    #[test]
    fn parse_problems_report_the_line_and_skip_the_statement() {
        let (_, issues) = build("flowchart TD\n  A --> B\n  A[没关上 --> B\n  C --> D\n");
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].line, 3);
        assert!(
            issues[0].message.contains("形状写法不对"),
            "{}",
            issues[0].message
        );
        let (_elements, issues) = build("flowchart TD\n  A -> B\n  B -->|没关上 C\n");
        assert_eq!(issues.len(), 2);
        assert!(
            issues[0].message.contains("不完整"),
            "{}",
            issues[0].message
        );
        assert!(issues[1].message.contains("「|」"), "{}", issues[1].message);
        // 语法指令的行号
        let (_, issues) = build("flowchart TD\n  A --> B\n  end\n");
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].line, 3);
        assert!(issues[0].message.contains("多余的 end"));
    }

    // ---- 子图 ----

    #[test]
    fn named_frames_bind_forward_references_and_receive_styles() {
        let (elements, issues) = build(
            "flowchart LR\nX --> g\nsubgraph g [\"服务 [一]\"]\ndirection TB\nA --> h\nsubgraph h[缓存]\nB --> C\nend\nend\ng --> Y\nstyle g fill:#def,stroke:#036,font-size:18pt",
        );
        assert!(issues.is_empty(), "{issues:?}");
        let nodes = shapes(&elements);
        assert_eq!(nodes.len(), 7);
        let (g, h) = (&nodes[0], &nodes[1]);
        assert_eq!(g.shape, ShapeKind::Container);
        assert_eq!(g.style.fill.color.as_deref(), Some("#ddeeff"));
        assert_eq!(g.style.stroke.color, "#003366");
        assert_eq!(h.base.container_id.as_ref(), Some(&g.base.id));
        assert!(node_of(&elements, "A").base.y < h.base.y);
        assert!(node_of(&elements, "X").base.x < g.base.x);
        assert!(node_of(&elements, "Y").base.x > g.base.x);
        let Element::Text(title) = &elements[1] else {
            panic!("缺子图标题")
        };
        assert_eq!(title.text.content, "服务 [一]");
        assert_eq!(title.text.style.font_size, 18.);
        assert_eq!(title.base.container_id.as_ref(), Some(&g.base.id));
        assert!(
            title.base.y + title.base.height
                <= g.base.y + g.base.height * crate::engine::shapes::HEADER_RATIO
        );
        let lines = connectors(&elements);
        assert_eq!(lines.len(), 4);
        for (end, frame) in [(&lines[0].end, g), (&lines[1].end, h), (&lines[3].start, g)] {
            assert!(matches!(end, Endpoint::Port {element_id,..} if *element_id == frame.base.id));
        }
    }

    #[test]
    fn standalone_titles_have_no_dummy_node_and_bad_frames_report_declarations() {
        for title in ["My service", "\"My service\""] {
            let (elements, issues) = build(&format!("graph LR\nsubgraph {title}\nA\nend"));
            assert!(issues.is_empty());
            assert_eq!(shapes(&elements).len(), 2);
            assert_eq!(
                node_of(&elements, "A").base.container_id.as_ref(),
                Some(&elements[0].base().id)
            );
        }
        for (body, line) in [
            ("subgraph g [错\nA\nend", 2),
            ("subgraph g\nA", 2),
            ("subgraph g\nend\nsubgraph g\nend", 4),
            ("g[节点]\nsubgraph g\nend", 3),
            ("subgraph g\nend\ng(节点)", 4),
        ] {
            let (_, issues) = build(&format!("flowchart LR\n{body}"));
            assert_eq!(issues.len(), 1, "{issues:?}");
            assert_eq!(issues[0].line, line);
        }
        let mut deep = String::from("flowchart TD\n");
        for n in 0..9 {
            deep.push_str(&format!("subgraph g{n}\n"));
        }
        let (_, issues) = build(&(deep + "A\n" + &"end\n".repeat(9)));
        assert_eq!(issues[0].line, 10);
    }

    #[test]
    fn subgraphs_are_drawn_as_titled_frames_and_clustered_in_the_layout() {
        let (elements, issues) = build(
            "flowchart TD\n\
             subgraph 分组一\n\
               A --> B\n\
             end\n\
             subgraph 分组二\n\
               C --> D\n\
             end\n\
             A --> C\n",
        );
        assert!(issues.is_empty(), "{issues:?}");
        let frames: Vec<_> = shapes(&elements)
            .into_iter()
            .filter(|shape| shape.text.is_none() && shape.style.fill.color.is_some())
            .collect();
        assert_eq!(frames.len(), 2);
        let titles: Vec<String> = elements
            .iter()
            .filter_map(|element| match element {
                Element::Text(text) => Some(text.text.content.clone()),
                _ => None,
            })
            .collect();
        assert!(titles.contains(&"分组一".to_string()));
        assert!(titles.contains(&"分组二".to_string()));
        // 两个子图整块分开：框与框不重叠（自上而下的图里一上一下）
        let (a, b) = (&frames[0], &frames[1]);
        let apart = a.base.x + a.base.width <= b.base.x + 1.0
            || b.base.x + b.base.width <= a.base.x + 1.0
            || a.base.y + a.base.height <= b.base.y + 1.0
            || b.base.y + b.base.height <= a.base.y + 1.0;
        assert!(apart, "两个子图的框不该重叠: {a:?} {b:?}");
        // 框在最低层：z 序在节点前面
        let frame_at = elements
            .iter()
            .position(|element| element.base().id == a.base.id)
            .unwrap();
        let node_at = elements
            .iter()
            .position(|element| element.base().id == node_of(&elements, "A").base.id)
            .unwrap();
        assert!(frame_at < node_at);
    }

    #[test]
    fn subgraphs_can_nest_and_have_their_own_direction() {
        let (elements, issues) = build(
            "flowchart LR\n\
             subgraph 外\n\
               A --> B\n\
               subgraph 内\n\
                 direction TB\n\
                 B --> C\n\
               end\n\
             end\n\
             A --> D\n",
        );
        assert!(issues.is_empty(), "{issues:?}");
        // 两个框：内层画在外层的框里面
        let frames: Vec<_> = shapes(&elements)
            .into_iter()
            .filter(|shape| shape.text.is_none() && shape.style.fill.color.is_some())
            .collect();
        assert_eq!(frames.len(), 2);
        let (outer, inner) = if frames[0].base.width > frames[1].base.width {
            (&frames[0], &frames[1])
        } else {
            (&frames[1], &frames[0])
        };
        assert!(
            outer.base.x <= inner.base.x
                && inner.base.x + inner.base.width <= outer.base.x + outer.base.width
                && outer.base.y <= inner.base.y
                && inner.base.y + inner.base.height <= outer.base.y + outer.base.height,
            "内层的框应在外层的框里: {outer:?} {inner:?}"
        );
        // 外层横着排：D 在外层框的旁边
        let d = node_of(&elements, "D");
        assert!(
            d.base.x >= outer.base.x + outer.base.width,
            "外层图 LR：D 应排在子图右侧 {d:?} / {outer:?}"
        );
    }

    // ---- 布局 ----

    #[test]
    fn td_flows_down_and_lr_flows_right() {
        let (elements, issues) = build("flowchart TD\n  A --> B --> C\n");
        assert!(issues.is_empty(), "{issues:?}");
        let (a, b, c) = (
            node_of(&elements, "A"),
            node_of(&elements, "B"),
            node_of(&elements, "C"),
        );
        assert!(b.base.y > a.base.y + a.base.height, "TD：B 在 A 下面");
        assert!(c.base.y > b.base.y + b.base.height);
        let (elements, _) = build("flowchart LR\n  A --> B --> C\n");
        let (a, b, c) = (
            node_of(&elements, "A"),
            node_of(&elements, "B"),
            node_of(&elements, "C"),
        );
        assert!(b.base.x > a.base.x + a.base.width, "LR：B 在 A 右边");
        assert!(c.base.x > b.base.x + b.base.width);
    }

    #[test]
    fn siblings_in_one_layer_do_not_overlap() {
        let (elements, issues) = build("flowchart TD\n  A --> B\n  A --> C\n  A --> D\n");
        assert!(issues.is_empty(), "{issues:?}");
        let nodes: Vec<_> = ["B", "C", "D"]
            .iter()
            .map(|text| node_of(&elements, text))
            .collect();
        for i in 0..nodes.len() {
            for j in i + 1..nodes.len() {
                assert!(
                    !overlaps(&nodes[i], &nodes[j]),
                    "{:?} 与 {:?} 重叠",
                    nodes[i].text,
                    nodes[j].text
                );
            }
        }
    }

    #[test]
    fn long_text_wraps_into_a_taller_narrower_node() {
        let long_text = "很长很长很长很长很长很长很长很长很长很长很长很长很长很长的文字";
        let (short, _) = build("flowchart TD\n  A[短]\n");
        let (long, _) = build(&format!("flowchart TD\n  B[{long_text}]\n"));
        let (short, long) = (node_of(&short, "短"), node_of(&long, long_text));
        assert!(long.base.height > short.base.height, "折成两行：{long:?}");
        assert!(
            long.base.width <= MAX_LABEL_WIDTH + 2.0 * LABEL_PAD_X + 1.0,
            "一行最宽 {MAX_LABEL_WIDTH}pt 再加余量：{long:?}"
        );
    }

    #[test]
    fn cycle_back_edge_lays_out_without_overlap() {
        let (elements, issues) = build("flowchart TD\n  A --> B\n  B --> C\n  C --> A\n");
        assert!(issues.is_empty(), "{issues:?}");
        let nodes: Vec<_> = ["A", "B", "C"]
            .iter()
            .map(|text| node_of(&elements, text))
            .collect();
        for i in 0..3 {
            for j in i + 1..3 {
                assert!(!overlaps(&nodes[i], &nodes[j]));
            }
        }
        assert_eq!(connectors(&elements).len(), 3);
    }

    #[test]
    fn connector_ends_are_pinned_to_ports_and_follow_the_flow_direction() {
        let (elements, issues) = build("flowchart TD\n  A --> B\n");
        assert!(issues.is_empty(), "{issues:?}");
        let edge = &connectors(&elements)[0];
        let (
            Endpoint::Port {
                element_id: from,
                port: start,
            },
            Endpoint::Port {
                element_id: to,
                port: end,
            },
        ) = (&edge.start, &edge.end)
        else {
            panic!("两端都应钉在元素上");
        };
        assert_eq!(*from, node_of(&elements, "A").base.id);
        assert_eq!(*to, node_of(&elements, "B").base.id);
        // TD 顺流向：A 的下端口 → B 的上端口
        assert_eq!(*start, PortRef::Index { index: 2 }, "下端口");
        assert_eq!(*end, PortRef::Index { index: 0 }, "上端口");
        // LR 顺流向：右端口 → 左端口
        let (elements, _) = build("flowchart LR\n  A --> B\n");
        let edge = &connectors(&elements)[0];
        let (Endpoint::Port { port: start, .. }, Endpoint::Port { port: end, .. }) =
            (&edge.start, &edge.end)
        else {
            panic!()
        };
        assert_eq!(*start, PortRef::Index { index: 1 }, "右端口");
        assert_eq!(*end, PortRef::Index { index: 3 }, "左端口");
    }

    #[test]
    fn back_and_lateral_edges_leave_from_the_same_side() {
        // 回边：两头都从同一侧（离得近的那一边）出
        let (elements, issues) = build("flowchart TD\n  A --> B\n  B --> A\n");
        assert!(issues.is_empty(), "{issues:?}");
        let back = &connectors(&elements)[1];
        let (Endpoint::Port { port: start, .. }, Endpoint::Port { port: end, .. }) =
            (&back.start, &back.end)
        else {
            panic!()
        };
        assert_eq!(start, end, "回头线从同一侧出: {start:?} {end:?}");
    }

    #[test]
    fn node_dimensions_follow_the_text_extent() {
        // FakeMeasurer：半角 0.5em、全角 1em。10pt 字号下「AAAA」宽 20pt。
        let (elements, _) = build("flowchart TD\n  A[AAAA] --> B[名字更长一些的节点]\n");
        let (a, b) = (
            node_of(&elements, "AAAA"),
            node_of(&elements, "名字更长一些的节点"),
        );
        assert!(b.base.width > a.base.width, "{a:?} {b:?}");
        // 圆形是正方形
        let (elements, _) = build("flowchart TD\n  A((文字文字文字文字))\n");
        let circle = node_of(&elements, "文字文字文字文字");
        assert!(
            (circle.base.width - circle.base.height).abs() <= 1.0,
            "{circle:?}"
        );
    }
}
