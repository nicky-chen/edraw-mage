//! 内置模板的构造 DSL：节点、连接线、文字、泳道、表格，外加几套自动排布（纵向流程、横向流程、
//! 树形、泳道、中心辐射）。模板文件只用它搭图，不直接拼 [`Element`]。
//!
//! 约定：
//! - 节点按**中心点**定位，尺寸取符号表的默认尺寸；个别要缩放的用 [`NodeSpec::sized`]；
//! - 连接线一律钉在两端的端口上（[`Side::Auto`] 是周界投影，直线 / 曲线用它）；
//! - 颜色只从主题取：[`Paint`] 是「主题里从浅到深的第几档」，模板里不写色值；
//! - 文字是模板内容（中文），不走 i18n。

use crate::engine::geom::Point;
use crate::engine::model::{
    Arrowhead, ConnectorElement, ConnectorKind, DashStyle, Element, ElementBase, Endpoint, Fill,
    FillKind, LineStyle, ListStyle, Page, PageSize, PortRef, ShapeElement, ShapeKind, Stroke,
    TextAlign, TextElement, TextProps, TextStyle, VAlign,
};
use crate::engine::ops;
use crate::engine::theme::{self, Theme};

/// 内容离页边的距离（pt）：收尾时把内容挪到页边距之内。
pub(crate) const PAGE_MARGIN: f64 = 30.0;
/// 内容不够撑满页面时最多等比放大到这么多倍：再大，字号就与别的文档不协调了。
const MAX_SCALE: f64 = 1.4;

pub(crate) const A: Side = Side::Auto;
pub(crate) const T: Side = Side::Top;
pub(crate) const R: Side = Side::Right;
pub(crate) const B: Side = Side::Bottom;
pub(crate) const L: Side = Side::Left;

/// 节点句柄：`Sketch` 里的下标。图形、文字、泳道、表格格子都是节点。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Node(usize);

/// 连接线落在元素的哪一边：内置形状的四个固定端口（上、右、下、左）；
/// [`Side::Auto`] 是朝另一端的周界投影。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Side {
    Auto,
    Top,
    Right,
    Bottom,
    Left,
}

impl Side {
    fn port(self) -> PortRef {
        match self {
            Self::Auto => PortRef::Auto,
            Self::Top => PortRef::Index { index: 0 },
            Self::Right => PortRef::Index { index: 1 },
            Self::Bottom => PortRef::Index { index: 2 },
            Self::Left => PortRef::Index { index: 3 },
        }
    }

    /// 正对着的一边。
    fn opposite(self) -> Self {
        match self {
            Self::Top => Self::Bottom,
            Self::Right => Self::Left,
            Self::Bottom => Self::Top,
            Self::Left => Self::Right,
            Self::Auto => Self::Auto,
        }
    }
}

/// 填充取主题里的哪一档（从浅到深）。`Default` 是默认的纸面白（不随主题变），`None` 是不填充。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Paint {
    Default,
    Tint,
    Soft,
    Accent,
    Strong,
    Deep,
    None,
}

/// 一段文字：内容加样式。图形里的文字、独立文字框、表格格子共用。
#[derive(Debug, Clone)]
pub(crate) struct TextSpec {
    content: String,
    font_size: Option<f64>,
    bold: bool,
    align: Option<TextAlign>,
    v_align: Option<VAlign>,
    list: ListStyle,
}

/// 一段文字（默认样式：10 号、居中、主题的文字色）。
pub(crate) fn t(content: impl AsRef<str>) -> TextSpec {
    TextSpec {
        content: content.as_ref().to_string(),
        font_size: None,
        bold: false,
        align: None,
        v_align: None,
        list: ListStyle::None,
    }
}

impl TextSpec {
    pub(crate) fn size(mut self, font_size: f64) -> Self {
        self.font_size = Some(font_size);
        self
    }

    pub(crate) fn bold(mut self) -> Self {
        self.bold = true;
        self
    }

    pub(crate) fn left(mut self) -> Self {
        self.align = Some(TextAlign::Left);
        self
    }

    pub(crate) fn right(mut self) -> Self {
        self.align = Some(TextAlign::Right);
        self
    }

    /// 顶对齐（默认是垂直居中）。
    pub(crate) fn top(mut self) -> Self {
        self.v_align = Some(VAlign::Top);
        self
    }
}

/// 节点规格：形状、文字、尺寸、配色。是值，可以随便复制、链式改。
#[derive(Debug, Clone)]
pub(crate) struct NodeSpec {
    kind: ShapeKind,
    text: TextSpec,
    width: Option<f64>,
    height: Option<f64>,
    paint: Paint,
    /// 描边色取主题的哪一档；`None` 用主题的线条色。`Paint::None` 是不描边。
    stroke: Option<Paint>,
    stroke_width: f64,
    dashed: bool,
    /// 上下镜像（漏斗的梯形倒过来用）。文字不跟着镜像。
    flipped: bool,
}

/// 节点：符号表的默认尺寸、默认样式（纸面白、主题的线条色）。
pub(crate) fn n(kind: ShapeKind, text: impl AsRef<str>) -> NodeSpec {
    NodeSpec {
        kind,
        text: t(text),
        width: None,
        height: None,
        paint: Paint::Default,
        stroke: None,
        stroke_width: 1.0,
        dashed: false,
        flipped: false,
    }
}

impl NodeSpec {
    /// 实际尺寸：没指定就取符号表的默认尺寸。
    pub(crate) fn extent(&self) -> (f64, f64) {
        let def = self.kind.def();
        (
            self.width.unwrap_or(def.width),
            self.height.unwrap_or(def.height),
        )
    }

    /// 指定尺寸（pt）。
    pub(crate) fn sized(mut self, width: f64, height: f64) -> Self {
        self.width = Some(width);
        self.height = Some(height);
        self
    }

    /// 默认尺寸等比缩放。
    pub(crate) fn scale(self, factor: f64) -> Self {
        let (width, height) = self.extent();
        self.sized(width * factor, height * factor)
    }

    pub(crate) fn paint(mut self, paint: Paint) -> Self {
        self.paint = paint;
        self
    }

    /// 主题的强调色：起止框、关键节点。
    pub(crate) fn strong(self) -> Self {
        self.paint(Paint::Strong)
    }

    /// 主题的中间色：判断框、要突出的一档。
    pub(crate) fn accent(self) -> Self {
        self.paint(Paint::Accent)
    }

    /// 主题的浅色：次要节点。
    pub(crate) fn soft(self) -> Self {
        self.paint(Paint::Soft)
    }

    /// 主题的最浅色：泳道、分区底板。
    pub(crate) fn tint(self) -> Self {
        self.paint(Paint::Tint)
    }

    /// 主题的最深一档（文字反白）。
    pub(crate) fn deep(self) -> Self {
        self.paint(Paint::Deep)
    }

    /// 不填充。
    pub(crate) fn hollow(self) -> Self {
        self.paint(Paint::None)
    }

    /// 描边色取主题的某一档（泳道用浅一档的线，底板不描边）。
    pub(crate) fn stroke(mut self, paint: Paint) -> Self {
        self.stroke = Some(paint);
        self
    }

    /// 不描边。
    pub(crate) fn unstroked(self) -> Self {
        self.stroke(Paint::None)
    }

    /// 虚线描边（事件流程线、消息流、依赖关系）。
    pub(crate) fn dashed(mut self) -> Self {
        self.dashed = true;
        self
    }

    /// 上下镜像。
    pub(crate) fn flipped(mut self) -> Self {
        self.flipped = true;
        self
    }

    pub(crate) fn bold(mut self) -> Self {
        self.text = self.text.bold();
        self
    }

    pub(crate) fn font(mut self, font_size: f64) -> Self {
        self.text = self.text.size(font_size);
        self
    }

    pub(crate) fn left(mut self) -> Self {
        self.text = self.text.left();
        self
    }

    /// 文字顶对齐（分区底板的标题贴着左上角）。
    pub(crate) fn top(mut self) -> Self {
        self.text = self.text.top();
        self
    }
}

/// 连接线规格。
#[derive(Debug, Clone, Copy)]
pub(crate) struct LineSpec {
    label: &'static str,
    kind: ConnectorKind,
    dashed: bool,
    begin: Arrowhead,
    end: Arrowhead,
    width: f64,
}

impl Default for LineSpec {
    /// 没有标注的直角线（终点带箭头）。
    fn default() -> Self {
        l("")
    }
}

/// 带标注的直角连接线；`l("")` 就是没有标注。
pub(crate) fn l(label: &'static str) -> LineSpec {
    LineSpec {
        label,
        kind: ConnectorKind::Orthogonal,
        dashed: false,
        begin: Arrowhead::None,
        end: Arrowhead::Triangle,
        width: 1.0,
    }
}

impl LineSpec {
    pub(crate) fn straight(self) -> Self {
        self.of_kind(ConnectorKind::Straight)
    }

    pub(crate) fn curve(self) -> Self {
        self.of_kind(ConnectorKind::Curved)
    }

    /// 虚线（事件流程线、消息流、依赖关系）。
    pub(crate) fn dash(self) -> Self {
        Self {
            dashed: true,
            ..self
        }
    }

    /// 两头都不带箭头。
    pub(crate) fn plain(self) -> Self {
        Self {
            begin: Arrowhead::None,
            end: Arrowhead::None,
            ..self
        }
    }

    /// 两头都带箭头。
    pub(crate) fn both(self) -> Self {
        Self {
            begin: Arrowhead::Triangle,
            end: Arrowhead::Triangle,
            ..self
        }
    }

    /// 终点换成开口箭头。
    pub(crate) fn open(self) -> Self {
        Self {
            end: Arrowhead::Open,
            ..self
        }
    }

    fn of_kind(self, kind: ConnectorKind) -> Self {
        Self { kind, ..self }
    }
}

/// 树形规格：叶子，或带一层子节点的节点。
#[derive(Debug, Clone)]
pub(crate) struct Tree {
    spec: NodeSpec,
    children: Vec<Tree>,
}

pub(crate) fn leaf(spec: NodeSpec) -> Tree {
    branch(spec, [])
}

pub(crate) fn branch(spec: NodeSpec, children: impl IntoIterator<Item = Tree>) -> Tree {
    Tree {
        spec,
        children: children.into_iter().collect(),
    }
}

/// 树往哪个方向长。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Dir {
    /// 自上而下（组织结构图）。
    Down,
    /// 自左而右（思维导图的主干）。
    Right,
    /// 自右而左。
    Left,
}

/// 树形排布的间距：兄弟节点之间、相邻两层之间各留多少（pt）。
#[derive(Debug, Clone, Copy)]
pub(crate) struct Spacing {
    pub(crate) cross: f64,
    pub(crate) depth: f64,
}

pub(crate) fn spacing(cross: f64, depth: f64) -> Spacing {
    Spacing { cross, depth }
}

/// 已放进画布的一个节点：连接时按 id 找元素，排布时按中心点与尺寸算位置。
struct Placed {
    id: String,
    cx: f64,
    cy: f64,
    width: f64,
    height: f64,
    /// 旋转角（度）：算内容外接框时要把角转过去。
    rotation: f64,
}

/// 树形排布的参数。
struct TreePlan {
    dir: Dir,
    /// 同层相邻节点的中心距、相邻两层的中心距。
    cross_pitch: f64,
    depth_pitch: f64,
    origin: Point,
    line: LineSpec,
}

/// 模板画布。节点按绘制顺序进页面：底板、泳道要先放，再放上面的节点。
pub(crate) struct Sketch {
    size: PageSize,
    theme: &'static Theme,
    elements: Vec<Element>,
    placed: Vec<Placed>,
}

impl Sketch {
    /// 空画布：A4 横向。
    pub(crate) fn landscape(theme: &'static str) -> Self {
        Self::new(PageSize::A4_LANDSCAPE, theme)
    }

    /// 空画布：A4 纵向。
    pub(crate) fn portrait(theme: &'static str) -> Self {
        Self::new(PageSize::A4_PORTRAIT, theme)
    }

    fn new(size: PageSize, theme: &'static str) -> Self {
        Self {
            size,
            theme: theme::find(theme).expect("内置模板要用内置主题"),
            elements: Vec::new(),
            placed: Vec::new(),
        }
    }

    /// 这一档的颜色。`Default` 是默认的纸面白（与 `ShapeStyle::default` 一致，不随主题变）；
    /// 主题的色档不够多时取最深的一档。
    fn color_of(&self, paint: Paint) -> String {
        let level = match paint {
            Paint::Default => return theme::THEMES[0].default_scheme().fills[0].to_string(),
            Paint::Tint => 0,
            Paint::Soft => 1,
            Paint::Accent => 2,
            Paint::Strong => 3,
            Paint::Deep => 4,
            Paint::None => return String::new(),
        };
        // 模板用的是主题的默认方案（第一组配色）
        let fills = self.theme.default_scheme().fills;
        fills[level.min(fills.len() - 1)].to_string()
    }

    fn text_style(&self, spec: &TextSpec, background: Paint) -> TextStyle {
        let mut style = TextStyle::default();
        if let Some(font_size) = spec.font_size {
            style.font_size = font_size;
        }
        style.bold = spec.bold;
        if let Some(align) = spec.align {
            style.align = align;
        }
        if let Some(v_align) = spec.v_align {
            style.v_align = v_align;
        }
        style.list = spec.list;
        let paper = match background {
            Paint::None => self.color_of(Paint::Default),
            _ => self.color_of(background),
        };
        style.color = theme::readable_ink(self.theme.default_scheme().text, &paper).to_owned();
        style
    }

    fn push(&mut self, element: Element, cx: f64, cy: f64) -> Node {
        let base = element.base();
        let placed = Placed {
            id: base.id.clone(),
            cx,
            cy,
            width: base.width,
            height: base.height,
            rotation: base.rotation,
        };
        self.elements.push(element);
        self.placed.push(placed);
        Node(self.placed.len() - 1)
    }

    pub(super) fn part(
        &mut self,
        node: Node,
        series: &str,
        role: crate::engine::diagram_parts::PartRole,
        group: Option<String>,
    ) {
        let id = self.id(node);
        if let Some(Element::Shape(shape)) = self.elements.iter_mut().find(|e| e.base().id == id) {
            shape.part = Some(Box::new(crate::engine::diagram_parts::DiagramPart {
                series: series.into(),
                role,
            }));
            shape.base.group_id = group;
        }
    }

    pub(super) fn chart_mark(&mut self, index: usize, outline: Option<String>) {
        let palette = self.theme.default_scheme().accents;
        let color = palette[index % palette.len()];
        let Some(Element::Shape(shape)) = self.elements.last_mut() else {
            unreachable!("色标须紧随图形创建")
        };
        shape.style.fill.color = if index < palette.len() {
            Some(color.to_owned())
        } else {
            theme::tint_shade(color, 0.4)
        };
        shape.style.stroke.width = 0.;
        shape.outline = outline.map(String::into_boxed_str);
    }

    pub(super) fn group_last(&mut self, group: String) {
        let e = self.elements.last_mut().expect("组成员须紧随元素创建");
        ops::set_group(e, Some(group));
    }

    pub(super) fn timeline_field(
        &mut self,
        series: &str,
        index: usize,
        count: usize,
        role: crate::engine::timeline::TimelineRole,
    ) {
        let element = self.elements.last_mut().expect("时间线字段紧随节点创建");
        crate::engine::protection::base_mut(element).timeline =
            Some(Box::new(crate::engine::timeline::TimelineField {
                series: series.to_owned(),
                index: index as u8,
                count: count as u8,
                role,
            }));
    }

    fn placed(&self, node: Node) -> &Placed {
        self.placed
            .get(node.0)
            .expect("节点句柄只能来自同一个 Sketch")
    }

    pub(crate) fn id(&self, node: Node) -> String {
        self.placed(node).id.clone()
    }

    /// 节点中心的横坐标。
    pub(crate) fn x(&self, node: Node) -> f64 {
        self.placed(node).cx
    }

    /// 节点中心的纵坐标。
    pub(crate) fn y(&self, node: Node) -> f64 {
        self.placed(node).cy
    }

    pub(crate) fn width(&self, node: Node) -> f64 {
        self.placed(node).width
    }

    pub(crate) fn height(&self, node: Node) -> f64 {
        self.placed(node).height
    }

    /// 节点右边缘的横坐标。
    pub(crate) fn right(&self, node: Node) -> f64 {
        self.x(node) + self.width(node) / 2.0
    }

    /// 节点下边缘的纵坐标。
    pub(crate) fn bottom(&self, node: Node) -> f64 {
        self.y(node) + self.height(node) / 2.0
    }

    /// 放一个节点，`(cx, cy)` 是它的中心。
    pub(crate) fn put(&mut self, spec: NodeSpec, cx: f64, cy: f64) -> Node {
        let (width, height) = spec.extent();
        self.put_at(spec, cx - width / 2.0, cy - height / 2.0)
    }

    /// 放一个节点，`(x, y)` 是它的左上角。
    pub(crate) fn put_at(&mut self, spec: NodeSpec, x: f64, y: f64) -> Node {
        let (width, height) = spec.extent();
        let mut shape = ShapeElement::new(x, y, width, height, spec.kind);
        shape.style.fill = match spec.paint {
            // 默认样式：纸面白；括号这类线形符号本来就不填充
            Paint::Default => shape.style.fill,
            Paint::None => Fill {
                image: None,
                kind: FillKind::None,
                color: None,
                opacity: 1.0,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            },
            paint => Fill {
                image: None,
                kind: FillKind::Solid,
                color: Some(self.color_of(paint)),
                opacity: 1.0,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            },
        };
        shape.style.stroke = Stroke {
            corner_radius: None,
            line_cap: None,
            arrow_scale: None,
            begin_arrow_scale: None,
            end_arrow_scale: None,
            sketch: None,
            compound: None,
            line_gradient: None,
            color: spec
                .stroke
                .map(|paint| self.color_of(paint))
                .unwrap_or_else(|| self.theme.default_scheme().line.to_string()),
            width: if spec.stroke == Some(Paint::None) {
                0.0
            } else {
                spec.stroke_width
            },
            dash: if spec.dashed {
                DashStyle::Dash
            } else {
                DashStyle::Solid
            },
            opacity: 1.0,
        };
        shape.base.flip_v = spec.flipped;
        if !spec.text.content.is_empty() {
            shape.text = Some(TextProps::new(
                spec.text.content.clone(),
                self.text_style(&spec.text, spec.paint),
            ));
        }
        self.push(Element::Shape(shape), x + width / 2.0, y + height / 2.0)
    }

    /// 把节点贴在 `anchor` 的 `side` 外侧：两条边之间留 `gap`，垂直于这一边的方向上居中对齐。
    pub(crate) fn beside(&mut self, spec: NodeSpec, anchor: Node, side: Side, gap: f64) -> Node {
        let (width, height) = spec.extent();
        let (x, y) = match side {
            Side::Top => (
                self.x(anchor),
                self.y(anchor) - self.height(anchor) / 2.0 - gap - height / 2.0,
            ),
            Side::Right => (self.right(anchor) + gap + width / 2.0, self.y(anchor)),
            Side::Bottom => (self.x(anchor), self.bottom(anchor) + gap + height / 2.0),
            Side::Left | Side::Auto => (
                self.x(anchor) - self.width(anchor) / 2.0 - gap - width / 2.0,
                self.y(anchor),
            ),
        };
        self.put(spec, x, y)
    }

    /// 独立文字（标题、说明、图例），`(x, y)` 是文字框的左上角。
    pub(crate) fn text(&mut self, x: f64, y: f64, width: f64, height: f64, spec: TextSpec) -> Node {
        let style = self.text_style(&spec, Paint::Default);
        // 模板里的独立文字按版面定好了框，不随文字调整大小
        let text = TextProps::new(spec.content, style);
        self.push(
            Element::Text(TextElement {
                base: ElementBase::new(x, y, width, height),
                text,
                style: Default::default(),
            }),
            x + width / 2.0,
            y + height / 2.0,
        )
    }

    /// 不连节点的直线（坐标轴、鱼骨图的骨线）：一根转到角度上的细长矩形，两头是它的端点。
    pub(crate) fn line(
        &mut self,
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
        width: f64,
        paint: Paint,
    ) -> Node {
        let (dx, dy) = (x2 - x1, y2 - y1);
        let spec = n(ShapeKind::Rectangle, "")
            .sized(dx.hypot(dy), width)
            .paint(paint)
            .unstroked();
        let node = self.put(spec, (x1 + x2) / 2.0, (y1 + y2) / 2.0);
        self.rotate(node, dy.atan2(dx).to_degrees());
        node
    }

    /// 绕中心旋转（度，顺时针为正）。文字跟着转：竖排的说明条这么写。
    pub(crate) fn rotate(&mut self, node: Node, degrees: f64) {
        let id = self.id(node);
        if let Some(Element::Shape(shape)) = self
            .elements
            .iter_mut()
            .find(|element| element.base().id == id)
        {
            shape.base.rotation = degrees;
        }
        self.placed
            .get_mut(node.0)
            .expect("节点句柄只能来自同一个 Sketch")
            .rotation = degrees;
    }

    /// 挪到最底层（当底板）。
    pub(crate) fn move_to_back(&mut self, node: Node) {
        let id = self.id(node);
        let Some(index) = self
            .elements
            .iter()
            .position(|element| element.base().id == id)
        else {
            return;
        };
        let element = self.elements.remove(index);
        self.elements.insert(0, element);
    }

    /// 连接线：从 `from` 的 `from_side` 连到 `to` 的 `to_side`。
    pub(crate) fn link(
        &mut self,
        from: Node,
        from_side: Side,
        to: Node,
        to_side: Side,
        line: LineSpec,
    ) {
        let text = (!line.label.is_empty()).then(|| {
            TextProps::new(
                line.label.to_string(),
                self.text_style(&t(""), Paint::Default),
            )
        });
        self.elements.push(Element::Connector(ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: line.kind,
            start: Endpoint::Port {
                element_id: self.id(from),
                port: from_side.port(),
            },
            end: Endpoint::Port {
                element_id: self.id(to),
                port: to_side.port(),
            },
            waypoints: Vec::new(),
            style: LineStyle {
                corner_radius: None,
                line_cap: None,
                arrow_scale: None,
                begin_arrow_scale: None,
                end_arrow_scale: None,
                sketch: None,
                compound: None,
                line_gradient: None,
                color: self.theme.default_scheme().connector.to_string(),
                width: line.width,
                dash: if line.dashed {
                    DashStyle::Dash
                } else {
                    DashStyle::Solid
                },
                begin_arrow: line.begin,
                end_arrow: line.end,
                opacity: 1.0,
            },
            text,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        }));
    }

    /// 竖着一列：节点上下排开、水平居中对齐，逐个用直角线连起来（下 → 上）。
    pub(crate) fn vflow<const N: usize>(
        &mut self,
        cx: f64,
        top: f64,
        gap: f64,
        specs: [NodeSpec; N],
    ) -> [Node; N] {
        let nodes = self.column(cx, top, gap, specs);
        for pair in nodes.windows(2) {
            self.link(pair[0], B, pair[1], T, LineSpec::default());
        }
        nodes
    }

    /// 竖着一列：只排位置，不连线。
    pub(crate) fn column<const N: usize>(
        &mut self,
        cx: f64,
        top: f64,
        gap: f64,
        specs: [NodeSpec; N],
    ) -> [Node; N] {
        let mut y = top;
        let mut nodes = [Node(0); N];
        for (slot, spec) in nodes.iter_mut().zip(specs) {
            let height = spec.extent().1;
            *slot = self.put(spec, cx, y + height / 2.0);
            y += height + gap;
        }
        nodes
    }

    /// 横着一排：节点左右排开、垂直居中对齐，逐个用直角线连起来（右 → 左）。
    pub(crate) fn hflow<const N: usize>(
        &mut self,
        cy: f64,
        left: f64,
        gap: f64,
        specs: [NodeSpec; N],
    ) -> [Node; N] {
        let nodes = self.row(cy, left, gap, specs);
        for pair in nodes.windows(2) {
            self.link(pair[0], R, pair[1], L, LineSpec::default());
        }
        nodes
    }

    /// 横着一排：只排位置，不连线。
    pub(crate) fn row<const N: usize>(
        &mut self,
        cy: f64,
        left: f64,
        gap: f64,
        specs: [NodeSpec; N],
    ) -> [Node; N] {
        let mut x = left;
        let mut nodes = [Node(0); N];
        for (slot, spec) in nodes.iter_mut().zip(specs) {
            let width = spec.extent().0;
            *slot = self.put(spec, x + width / 2.0, cy);
            x += width + gap;
        }
        nodes
    }

    pub(crate) fn task(&mut self, node: Node, task: crate::engine::gantt::TaskBar) {
        let id = self.id(node);
        let stroke = self.color_of(Paint::Deep);
        if let Some(Element::Shape(shape)) = self.elements.iter_mut().find(|e| e.base().id == id) {
            shape.task = Some(Box::new(task));
            shape.style.stroke.color = stroke;
        }
    }

    /// 泳道标题带占泳道高度的这么些（与容器符号的细节线位置一致）。
    const LANE_HEADER: f64 = 0.15;

    /// 泳道：一行一条，标题带在上边。返回每条泳道**正文区**（标题带以下）的垂直中心，
    /// 这一行里的节点就放在这个高度上。
    pub(crate) fn lanes(
        &mut self,
        x: f64,
        y: f64,
        width: f64,
        lane_height: f64,
        titles: &[&str],
    ) -> Vec<f64> {
        titles
            .iter()
            .enumerate()
            .map(|(index, title)| {
                let top = y + lane_height * index as f64;
                let spec = n(ShapeKind::Container, title)
                    .sized(width, lane_height)
                    .tint()
                    .stroke(Paint::Accent);
                self.put_at(spec, x, top);
                if let Some(Element::Shape(shape)) = self.elements.last_mut() {
                    shape.text_frame = Some(Box::new(crate::engine::geom::Bounds::from_rect(
                        0.,
                        0.,
                        1.,
                        Self::LANE_HEADER,
                    )));
                }
                top + lane_height * (Self::LANE_HEADER + 1.0) / 2.0
            })
            .collect()
    }

    /// 中心辐射：其余节点均匀落在一个椭圆上，用直线（周界投影）连到 `center`。返回这些节点。
    pub(crate) fn radial(
        &mut self,
        center: Node,
        rx: f64,
        ry: f64,
        specs: &[NodeSpec],
    ) -> Vec<Node> {
        let (cx, cy) = (self.x(center), self.y(center));
        let count = specs.len().max(1);
        let mut nodes = Vec::new();
        for (index, spec) in specs.iter().enumerate() {
            let angle = (-90.0 + 360.0 * index as f64 / count as f64).to_radians();
            let node = self.put(spec.clone(), cx + rx * angle.cos(), cy + ry * angle.sin());
            self.link(
                center,
                A,
                node,
                A,
                LineSpec {
                    kind: ConnectorKind::Straight,
                    ..LineSpec::default()
                },
            );
            nodes.push(node);
        }
        nodes
    }

    /// 把节点放在 `anchor` 外面：相对 `anchor` 中心偏离 `(dx, dy)`（画布坐标，向下为正），
    /// 并用直线（周界投影）连到 `anchor`。气泡图的卫星节点、散点式概念图用它。
    pub(crate) fn around(
        &mut self,
        spec: NodeSpec,
        anchor: Node,
        dx: f64,
        dy: f64,
        line: LineSpec,
    ) -> Node {
        let node = self.put(spec, self.x(anchor) + dx, self.y(anchor) + dy);
        self.link(anchor, A, node, A, line);
        node
    }

    /// 表格：`col_widths` / `row_heights` 定格子大小，`cells` 按行优先；前 `header_rows` 行
    /// 是表头（主题的中间色、加粗）。返回格子（按行优先）。
    pub(crate) fn table(
        &mut self,
        x: f64,
        y: f64,
        col_widths: &[f64],
        row_heights: &[f64],
        header_rows: usize,
        cells: &[TextSpec],
    ) -> Vec<Node> {
        let columns = col_widths.len();
        // 单行的月份轴属于甘特任务，不能当普通表格编辑。
        let group = (row_heights.len() > 1).then(crate::engine::model::new_id);
        assert_eq!(
            cells.len(),
            columns * row_heights.len(),
            "表格格子的数量要对得上行列数"
        );
        let mut out = Vec::new();
        let mut top = y;
        for (row, &height) in row_heights.iter().enumerate() {
            let mut left = x;
            for (column, &width) in col_widths.iter().enumerate() {
                let mut spec = n(ShapeKind::Rectangle, "").sized(width, height);
                spec.text = cells[row * columns + column].clone();
                if row < header_rows {
                    spec.paint = Paint::Accent;
                    spec.text.bold = true;
                }
                out.push(self.put_at(spec, left, top));
                if let (Some(group), Some(Element::Shape(shape))) =
                    (&group, self.elements.last_mut())
                {
                    shape.base.group_id = Some(group.clone());
                    shape.table_cell = Some(crate::engine::table::CellSpan::single(row, column));
                }
                left += width;
            }
            top += height;
        }
        out
    }

    /// 树形排布：`children` 长在 `root` 的 `dir` 一侧，逐层用 `line` 连起来，返回下一层的节点。
    /// 整棵树对着根居中；同层节点等距（节距取子树里最大的那个），父节点居中对着自己的子节点。
    pub(crate) fn tree_from(
        &mut self,
        root: Node,
        dir: Dir,
        children: impl IntoIterator<Item = Tree>,
        gap: Spacing,
        line: LineSpec,
    ) -> Vec<Node> {
        let children: Vec<Tree> = children.into_iter().collect();
        // 纵深方向的节距把根节点也算进去：根比子节点宽时，两层之间仍留得住 gap
        let (root_w, root_h) = (self.width(root), self.height(root));
        let root_depth = match dir {
            Dir::Down => root_h,
            Dir::Right | Dir::Left => root_w,
        };
        let mut cross = 0.0f64;
        let mut depth = root_depth;
        for tree in &children {
            walk_tree(tree, &mut |spec| {
                let (w, h) = footprint(spec, dir);
                cross = cross.max(w);
                depth = depth.max(h);
            });
        }
        let plan = TreePlan {
            dir,
            cross_pitch: cross + gap.cross,
            depth_pitch: depth + gap.depth,
            origin: Point::new(self.x(root), self.y(root)),
            line,
        };
        // 叶子槽位从根的正前方铺开：整棵树对着根居中
        let leaves: usize = children.iter().map(count_leaves).sum();
        let mut cursor = -(leaves as f64) / 2.0;
        let nodes: Vec<_> = children
            .iter()
            .map(|tree| self.place_tree(tree, 1, &mut cursor, &plan))
            .collect();
        self.link_children(root, &nodes, &plan);
        nodes
    }

    fn link_children(&mut self, parent: Node, children: &[Node], plan: &TreePlan) {
        let from = match plan.dir {
            Dir::Down => B,
            Dir::Right => R,
            Dir::Left => L,
        };
        for &kid in children {
            self.link(parent, from, kid, from.opposite(), plan.line)
        }
    }

    fn place_tree(&mut self, tree: &Tree, depth: usize, cursor: &mut f64, plan: &TreePlan) -> Node {
        let along = plan.depth_pitch * depth as f64;
        // `cross` 是垂直于生长方向上的位置；根节点在原点上
        let spot = |cross: f64| match plan.dir {
            Dir::Down => Point::new(plan.origin.x + cross, plan.origin.y + along),
            Dir::Right => Point::new(plan.origin.x + along, plan.origin.y + cross),
            Dir::Left => Point::new(plan.origin.x - along, plan.origin.y + cross),
        };
        if tree.children.is_empty() {
            let point = spot((*cursor + 0.5) * plan.cross_pitch);
            *cursor += 1.0;
            return self.put(tree.spec.clone(), point.x, point.y);
        }
        let first = *cursor;
        let mut kids = Vec::new();
        for child in &tree.children {
            kids.push(self.place_tree(child, depth + 1, cursor, plan));
        }
        // 叶子槽位 first..=last 的中点
        let last = *cursor - 1.0;
        let point = spot((first + last + 1.0) / 2.0 * plan.cross_pitch);
        let node = self.put(tree.spec.clone(), point.x, point.y);
        self.link_children(node, &kids, plan);
        node
    }

    /// 用户指定的时间线可以长于一页。先扩充临时页面，再复用模板的居中逻辑。
    pub(super) fn finish_expanded(mut self) -> Page {
        if let Some(bounds) = self.content_box() {
            self.size.width = self.size.width.max(bounds.width + 2. * PAGE_MARGIN);
            self.size.height = self.size.height.max(bounds.height + 2. * PAGE_MARGIN);
        }
        self.finish()
    }

    /// 收尾：内容不够撑满页面的先等比放大（最多 [`MAX_SCALE`] 倍），再整体平移到页边距之内
    /// （水平、垂直都居中），返回页面。内容超出页面是模板写错了：调试构建里直接报出来。
    pub(crate) fn finish(mut self) -> Page {
        if let Some(content) = self.content_box() {
            let free_w = self.size.width - 2.0 * PAGE_MARGIN;
            let free_h = self.size.height - 2.0 * PAGE_MARGIN;
            debug_assert!(
                content.width <= free_w + 0.5 && content.height <= free_h + 0.5,
                "模板内容超出页面：{}×{}，页面可用 {free_w}×{free_h}",
                content.width,
                content.height
            );
            // 按 5% 一档向下取：放大后四周仍留着页边距
            let scale = (free_w / content.width)
                .min(free_h / content.height)
                .clamp(1.0, MAX_SCALE);
            let scale = ((scale * 20.0).floor() / 20.0).max(1.0);
            let content = if scale > 1.0 {
                self.scale_by(scale);
                self.content_box().expect("缩放前有内容，缩放后也有")
            } else {
                content
            };
            // 两个方向都居中：图示页不是文稿，内容悬在页面上半截、下面空一大片反而难看
            let dx = ((self.size.width - content.width) / 2.0).max(PAGE_MARGIN) - content.min_x;
            let dy = ((self.size.height - content.height) / 2.0).max(PAGE_MARGIN) - content.min_y;
            if dx != 0.0 || dy != 0.0 {
                self.elements = self
                    .elements
                    .iter()
                    .map(|element| ops::translate_element(element, dx, dy))
                    .collect();
            }
        }
        let mut page = Page::new("页面-1", self.size);
        page.elements = self.elements;
        crate::engine::diagram_parts::sync_status(&mut page);
        page
    }

    /// 内容的外接框（只数图形与文字：连接线都钉在它们之间）；没有内容返回 `None`。
    fn content_box(&self) -> Option<Content> {
        let mut content = Content {
            min_x: f64::INFINITY,
            min_y: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            max_y: f64::NEG_INFINITY,
            width: 0.0,
            height: 0.0,
        };
        for placed in &self.placed {
            // 转过角度的节点按它四个角转过去之后的外接框算
            let (cos, sin) = (
                placed.rotation.to_radians().cos(),
                placed.rotation.to_radians().sin(),
            );
            for (x, y) in [
                (-placed.width / 2.0, -placed.height / 2.0),
                (placed.width / 2.0, -placed.height / 2.0),
                (placed.width / 2.0, placed.height / 2.0),
                (-placed.width / 2.0, placed.height / 2.0),
            ] {
                let corner =
                    Point::new(placed.cx + x * cos - y * sin, placed.cy + x * sin + y * cos);
                content.min_x = content.min_x.min(corner.x);
                content.min_y = content.min_y.min(corner.y);
                content.max_x = content.max_x.max(corner.x);
                content.max_y = content.max_y.max(corner.y);
            }
        }
        content.width = content.max_x - content.min_x;
        content.height = content.max_y - content.min_y;
        (content.min_x.is_finite()).then_some(content)
    }

    /// 整体等比缩放：位置、尺寸、字号、线宽一起放大，文字的折行不变。
    fn scale_by(&mut self, factor: f64) {
        let base = |base: &mut ElementBase| {
            base.x *= factor;
            base.y *= factor;
            base.width *= factor;
            base.height *= factor;
        };
        for element in &mut self.elements {
            match element {
                Element::Shape(shape) => {
                    base(&mut shape.base);
                    shape.style.stroke.width *= factor;
                    if let Some(text) = &mut shape.text {
                        text.style.font_size *= factor;
                    }
                }
                Element::Text(text) => {
                    base(&mut text.base);
                    text.text.style.font_size *= factor;
                }
                Element::Connector(connector) => {
                    connector.style.width *= factor;
                    if let Some(text) = &mut connector.text {
                        text.style.font_size *= factor;
                    }
                }
                // 模板里没有图片；万一有，也跟着整体缩放
                Element::Image(image) => base(&mut image.base),
            }
        }
        for placed in &mut self.placed {
            placed.cx *= factor;
            placed.cy *= factor;
            placed.width *= factor;
            placed.height *= factor;
        }
    }
}

/// 画布上全部内容的外接框。
struct Content {
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    width: f64,
    height: f64,
}

/// 节点在生长方向上的两个尺寸：（垂直于生长方向的，沿生长方向的）。
fn footprint(spec: &NodeSpec, dir: Dir) -> (f64, f64) {
    let (width, height) = spec.extent();
    match dir {
        Dir::Down => (width, height),
        Dir::Right | Dir::Left => (height, width),
    }
}

/// 一棵树有几个叶子（决定它在垂直于生长方向上占多宽）。
fn count_leaves(tree: &Tree) -> usize {
    if tree.children.is_empty() {
        1
    } else {
        tree.children.iter().map(count_leaves).sum()
    }
}

/// 走访一棵树里的全部节点规格。
fn walk_tree(tree: &Tree, visit: &mut dyn FnMut(&NodeSpec)) {
    visit(&tree.spec);
    for child in &tree.children {
        walk_tree(child, visit);
    }
}
