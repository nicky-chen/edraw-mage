//! 文档模型：唯一事实源。所有类型都进 ts-rs 契约——字段改名等于同时改文件格式与 IPC 契约。
//!
//! 默认值取自参考软件的默认设置：填充白 `#ffffff`、线条与文字 `#191919`、
//! 线宽 1、字体「微软雅黑」10pt、连接线终点带箭头。

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

use super::geom::Point;
use super::protection::Protection;

/// `bool` 字段的缺省值「真」：旧文档没有这个字段时按开着算。
fn default_true() -> bool {
    true
}

/// 页面尺寸，单位 pt。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PageSize.ts")]
pub struct PageSize {
    pub width: f64,
    pub height: f64,
}

impl PageSize {
    /// 新建空白文档的默认页面：A4 横向。
    pub const A4_LANDSCAPE: Self = Self {
        width: 842.0,
        height: 595.0,
    };

    /// A4 纵向（内置模板里竖长、树形的图用它）。
    pub const A4_PORTRAIT: Self = Self {
        width: 595.0,
        height: 842.0,
    };
}

/// 文档记住的当前主题：主题标识 + 配色方案下标。套用主题时记下（与页面颜色同一步入撤销栈，
/// 撤销时跟着回去），随文档落库——重新打开后画廊照它标出「当前主题」。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/AppliedTheme.ts")]
pub struct AppliedTheme {
    /// 内置主题的标识（`engine::theme::THEMES` 里的 `id`）。
    pub id: String,
    /// 配色方案的下标（第一组是 0）。
    #[serde(default)]
    pub scheme: u32,
}

/// 文档的一个分节：页面标签按节分段显示。`id` 由文档自己分配（页面用 `section_id` 指过来）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DocumentSection.ts")]
pub struct DocumentSection {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Document.ts")]
pub struct Document {
    pub id: String,
    pub title: String,
    pub pages: Vec<Page>,
    pub active_page: usize,
    /// 最近套用的主题；没套过（旧文档）是 `None`。
    #[serde(default)]
    #[ts(optional)]
    pub theme: Option<AppliedTheme>,
    /// 页面分节（文档级）：页面用 `Page.section_id` 归到某一节，不在任何节里的算未分节。
    /// 旧文档没有这个字段时没有分节。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<DocumentSection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub template: Option<String>,
    /// 打开时页面里有个别元素坏了、已经跳过或修好的记录（每条一句话）。只在本次编辑期间有效，
    /// 不落库：随场景下发给界面，第一次修改之后就清掉。
    #[serde(default, skip)]
    #[ts(skip)]
    pub repair_notes: Vec<String>,
}

impl Document {
    pub fn new(title: impl Into<String>, size: PageSize) -> Self {
        Self {
            id: new_id(),
            title: title.into(),
            pages: vec![Page::new("页面-1", size)],
            active_page: 0,
            repair_notes: Vec::new(),
            theme: None,
            sections: Vec::new(),
            template: None,
        }
    }
}

/// 背景图的摆放方式。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/BackgroundFit.ts")]
pub enum BackgroundFit {
    /// 铺满整页（不管图片比例）。
    #[default]
    Stretch,
    /// 按原始显示尺寸平铺满页面。
    Tile,
    /// 原始显示尺寸居中放一张。
    Center,
}

/// 页面背景图：引用一个图片资源（库里 `assets` 表的 id）与摆放方式。`width` / `height` 是
/// 原始显示尺寸（pt，按 96 DPI 从像素换算），平铺与居中用它。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/BackgroundImage.ts")]
pub struct BackgroundImage {
    pub asset_id: String,
    #[serde(default)]
    pub fit: BackgroundFit,
    pub width: f64,
    pub height: f64,
}

impl BackgroundImage {
    pub(crate) fn valid_dimensions(&self) -> bool {
        !self.asset_id.is_empty()
            && [self.width, self.height]
                .into_iter()
                .all(|v| (0.01..=1_000_000.).contains(&v))
    }
    /// 内嵌填充只保存按 96 DPI 折算的原始尺寸，校验时无需取回图片字节。
    pub(crate) fn pixel_size(&self) -> (u32, u32) {
        (
            (self.width / 0.75).round() as u32,
            (self.height / 0.75).round() as u32,
        )
    }

    pub(crate) fn placement(&self, w: f64, h: f64) -> [f64; 4] {
        match self.fit {
            BackgroundFit::Stretch => [0., 0., w, h],
            BackgroundFit::Center => [
                (w - self.width) / 2.,
                (h - self.height) / 2.,
                self.width,
                self.height,
            ],
            BackgroundFit::Tile => [0., 0., self.width, self.height],
        }
    }
}

/// 折叠起来的组：成员不渲染、不参与拾取 / 吸附 / 全选 / 内容范围，只画一个占位框。
/// `bounds` 是折叠时成员的外接框（占位框的初始位置；成员移动后占位框按成员当下位置重算）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CollapsedGroup.ts")]
pub struct CollapsedGroup {
    pub group_id: String,
    pub bounds: super::geom::Bounds,
}

/// 动画分步里的一步：放映时一次显示的元素 id 清单（先显示不在任何步里的元素，再逐步显示）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PageStep.ts")]
pub struct PageStep {
    pub ids: Vec<String>,
}

/// 钻取子组：在钻取 `parent` 这个组时落进页面的编组（表格、粘贴进来的组），登记后它算在
/// `parent` 的钻取范围内（见 `engine::groups::in_drill`）。只影响钻取可见性，组与表格的语义不变。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/NestedGroup.ts")]
pub struct NestedGroup {
    pub group: String,
    pub parent: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Page.ts")]
pub struct Page {
    pub id: String,
    pub name: String,
    pub size: PageSize,
    /// 按绘制顺序（后画的在上）。
    pub elements: Vec<Element>,
    /// 页面背景色（十六进制）；`None` 是纸面白。
    #[serde(default)]
    pub background: Option<String>,
    /// 自动扩展：内容伸出页面时把页面撑大（只变大）。新页面默认开启（与参考软件的默认一致）；
    /// 旧文档没有这个字段时按关闭。
    #[serde(default)]
    pub auto_expand: bool,
    /// 图层，自下而上（后面的盖住前面的）。不含默认层：`layer_id` 为空的元素属于默认层，它始终在
    /// 最下面。旧文档没有这个字段时按没有图层——一切与从前一样。
    #[serde(default)]
    pub layers: Vec<Layer>,
    /// 默认层的状态（可见 / 锁定）。默认层没有标识与名字，删不掉、改不了名、挪不动，只有这两个开关。
    #[serde(default)]
    pub default_layer: DefaultLayer,
    /// 当前层：新插入的元素进这一层。`None` 是默认层；没有图层时就是它。
    #[serde(default)]
    #[ts(optional)]
    pub active_layer: Option<String>,
    /// 跳线样式：自动布线的直角连接线与别的连接线交叉处画「跨线」记号（见 `engine::line_jump`）；
    /// `None` 不画。旧文档没有这个字段时按不画。
    #[serde(default)]
    #[ts(optional)]
    pub line_jump: Option<LineJumpStyle>,
    /// 边框和标题（页面装饰，见 `engine/decoration.rs`）；`None` 是没有。
    /// 旧文档没有这个字段时按没有算。
    #[serde(default)]
    pub frame: Option<super::decoration::PageFrame>,
    /// 文字水印（页面装饰）；`None` 是没有。旧文档没有这个字段时按没有算。
    #[serde(default)]
    pub watermark: Option<super::decoration::Watermark>,
    /// 页面背景图：画在背景色之上、水印之前；`None` 是没有。旧文档没有这个字段时按没有算。
    #[serde(default)]
    #[ts(optional)]
    pub background_image: Option<BackgroundImage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub setup: Option<PageSetup>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fields: Option<super::page_fields::PageFields>,
    /// 本次打开后因向左、上扩展而累积的坐标平移，随历史恢复，重开时视口重新建立。
    #[serde(skip)]
    #[ts(skip)]
    pub expansion_offset: Option<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ruler_guides: Option<Vec<super::snap::GuideLine>>,
    /// 页面级的样式规则（见 `engine::style_rules`）：按图形属性的值在渲染时叠加样式，不回写元素。
    /// `None` 是没有；旧文档没有这个字段时按没有算。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub style_rules: Option<Vec<super::style_rules::StyleRule>>,
    /// 所属分节（`Document.sections` 里的 id）：`None` 是未分节，指向不存在的节也按未分节算。
    /// 旧文档没有这个字段时是未分节。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub section_id: Option<String>,
    /// 仅在本编辑视图里隐藏的图层（`None` 是默认层）：把 `Editor` 的会话级隐藏集合同步到这里，
    /// 渲染、拾取、吸附、全选、内容范围都照 `layers::is_hidden` 过滤。不进文档（序列化跳过）、
    /// 不进撤销、不落库；放映与导出按文档自己的图层可见性（先清掉这份集合）。
    #[serde(skip)]
    #[ts(skip)]
    pub view_hidden_layers: Vec<Option<String>>,
    /// 折叠起来的组（见 [`CollapsedGroup`]）：成员不渲染、不拾取，按占位框显示。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub collapsed_groups: Vec<CollapsedGroup>,
    /// 动画分步（见 [`PageStep`]）：放映时先逐步显示本页的元素再翻页。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<PageStep>,
    /// 仅在本编辑视图里钻取的组：只渲染 / 拾取该组成员与组内连接线（会话级，序列化跳过）。
    #[serde(skip)]
    #[ts(skip)]
    pub view_drill: Option<String>,
    /// 钻取子组（见 [`NestedGroup`]）：钻取时落进页面的编组，算在被钻取的组的范围内。随页面序列化，
    /// 旧页面没有这个字段时按没有算。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub nested_groups: Vec<NestedGroup>,
}

impl Page {
    pub fn new(name: impl Into<String>, size: PageSize) -> Self {
        Self {
            id: new_id(),
            name: name.into(),
            size,
            elements: Vec::new(),
            background: None,
            auto_expand: true,
            layers: Vec::new(),
            default_layer: DefaultLayer::default(),
            active_layer: None,
            line_jump: None,
            setup: None,
            fields: None,
            frame: None,
            watermark: None,
            background_image: None,
            expansion_offset: None,
            ruler_guides: None,
            style_rules: None,
            section_id: None,
            view_hidden_layers: Vec::new(),
            collapsed_groups: Vec::new(),
            steps: Vec::new(),
            view_drill: None,
            nested_groups: Vec::new(),
        }
    }
}

/// 页面上的一个图层：一组元素共用的「显示层级 + 可见 / 锁定」开关。图层顺序是显示层级的大顺序
/// （上层盖住下层），层内按元素原有顺序。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Layer.ts")]
pub struct Layer {
    pub id: String,
    pub name: String,
    /// 隐藏的层不渲染，也点不到、框不到、不进全选，不当吸附参照与连接线要绕开的障碍，不计入内容范围。
    pub visible: bool,
    /// 锁定的层里的元素与「锁定的元素」同等待遇，并且不能单独解锁——只能解锁图层。
    pub locked: bool,
    /// 未设置时参与打印。与画布上的可见性独立。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub printable: Option<bool>,
}

/// 默认层的状态。默认层每个页面都有、始终在最下面，元素的 `layer_id` 为空就属于它。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DefaultLayer.ts")]
pub struct DefaultLayer {
    pub visible: bool,
    pub locked: bool,
    /// 未设置时参与打印。与画布上的可见性独立。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub printable: Option<bool>,
}

impl Default for DefaultLayer {
    fn default() -> Self {
        Self {
            printable: None,
            visible: true,
            locked: false,
        }
    }
}

/// 跳线样式：直角连接线与别的连接线交叉处的「跨线」记号。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/LineJumpStyle.ts")]
pub enum LineJumpStyle {
    /// 半圆弧：交叉处朝这条线行进方向的左侧鼓起一个半圆。
    Arc,
    /// 断口：交叉处两侧各断开一段，线从这里让开。
    Gap,
    Square,
    TwoSide,
    ThreeSide,
    Dot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/JumpRule.ts")]
pub enum JumpRule {
    Horizontal,
    Vertical,
    Later,
    Earlier,
}

/// 比例尺分母与跳线归属。纸型标识区分尺寸相同的预设，实际宽高始终以页面为准。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PageSetup.ts")]
pub struct PageSetup {
    pub scale: u32,
    pub rule: JumpRule,
    pub paper: Option<String>,
}

impl LineJumpStyle {
    /// 落库时写进 `pages.line_jump` 的名字（与序列化同名）。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Arc => "arc",
            Self::Gap => "gap",
            Self::Dot => "dot",
            Self::ThreeSide => "three_side",
            Self::TwoSide => "two_side",
            Self::Square => "square",
        }
    }

    /// 从库里读回来；不认识的名字（手改过的库）按没有样式。
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "arc" => Some(Self::Arc),
            "gap" => Some(Self::Gap),
            "dot" => Some(Self::Dot),
            "three_side" => Some(Self::ThreeSide),
            "two_side" => Some(Self::TwoSide),
            "square" => Some(Self::Square),
            _ => None,
        }
    }
}

/// 所有元素变体共有的几何与状态字段。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ElementBase.ts")]
pub struct ElementBase {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// 旋转角，单位度，绕元素中心顺时针。
    pub rotation: f64,
    pub locked: bool,
    /// 水平镜像（翻转）。文字不跟随镜像，保持可读。
    #[serde(default)]
    pub flip_h: bool,
    /// 垂直镜像。文字不跟随镜像。
    #[serde(default)]
    pub flip_v: bool,
    pub group_id: Option<String>,
    /// 所属的图层（页面 `layers` 里的 id）；`None` 是默认层。指向的图层不在页面上时也按默认层算。
    /// 旧文档没有这个字段时一切都在默认层。
    #[serde(default)]
    #[ts(optional)]
    pub layer_id: Option<String>,
    /// 保护清单（「锁定」下拉里逐项的保护）：哪一方面不能被改，见 `engine::protection`。
    /// 旧文档没有这个字段时全不保护；一项都没开时不写出去（`locked` 是它上面的一把全锁）。
    /// `default` + `skip_serializing_if` 让它在 TS 契约里是可选字段（`protection?: Protection`）。
    #[serde(default, skip_serializing_if = "Protection::is_empty")]
    pub protection: Protection,
    /// 元素超链接（画布上 Cmd / Ctrl + 点击时打开）。旧文档没有这个字段时没有链接；
    /// 没设时不写出去（TS 契约里是 `link?: ElementLink`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub link: Option<ElementLink>,
    /// 元素注释（画布左上角的注释角标，悬浮显示全文）。旧文档没有这个字段时没有注释；
    /// 没设时不写出去（TS 契约里是 `note?: string`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note_content: Option<NoteContent>,
    /// 页内展示编号。链接、绑定和历史仍用 id。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub shape_number: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub attachments: Option<Vec<super::attachment::Attachment>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub properties: Option<Vec<super::shape_data::ShapeProperty>>,
    // 只存节点自己的收起方向。隐藏集合随连线、图层和历史重建。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fold: Option<super::tree::BranchFold>,
    #[serde(skip)]
    #[ts(skip)]
    pub branch_hidden: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub timeline: Option<Box<super::timeline::TimelineField>>,
    // 显式绑定的直接父容器。坐标仍在页面空间，成员可独立编辑。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub container_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mermaid: Option<Box<super::mermaid::MermaidMember>>,
    /// 悬停提示（指针停在元素上片刻后弹出的卡片，最多 500 字符）；没设时卡片退回显示属性
    /// 「名 = 值」。旧文档没有这个字段时没有提示；没设时不写出去（TS 契约里是 `tooltip?: string`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tooltip: Option<String>,
}

/// 悬停提示的长度上限（按字符计）。
pub const MAX_TOOLTIP_LENGTH: usize = 500;

/// 注释保留纯文本给角标。编辑器恢复时按受限格式解释排版片段，图片按下标取资源。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/NoteContent.ts")]
pub struct NoteContent {
    pub body: String,
    pub pictures: Vec<NotePicture>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/NotePicture.ts")]
pub struct NotePicture {
    pub asset_id: String,
}

/// 未配置时保留普通选取及修饰键打开链接。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/LinkClick.ts")]
pub enum LinkClick {
    Hyperlink,
    Shape,
}

/// 链接动作：点链接时对页面视图做的改动（由编辑器的 openLink 调现成的图层 / 组命令执行）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/LinkAction.ts")]
pub enum LinkAction {
    /// 显示 / 隐藏一个图层。
    ShowLayer { layer: String, visible: bool },
    /// 折叠 / 展开一个组。
    CollapseGroup { group: String, collapsed: bool },
}

/// 元素超链接：默认地址与可选清单，打开方式由界面决定（`link_open` 命令按平台交给系统浏览器）。
/// 带 `actions` 时地址可以为空——点链接只执行动作、不打开网页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ElementLink.ts")]
pub struct ElementLink {
    /// 地址：http / https / mailto，或相对链接。没有动作时非空、不超过 2000 字符；有动作时可为空。
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub links: Option<Vec<LinkEntry>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub link_click: Option<LinkClick>,
    /// 点击链接时执行的动作（显示图层 / 折叠组等）；为空按普通超链接处理。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub actions: Option<Vec<LinkAction>>,
}

/// 可选的链接清单；默认点击目标仍记在 link，兼容单地址文档。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LinkEntry.ts")]
pub struct LinkEntry {
    pub url: String,
    pub description: String,
}

impl ElementBase {
    /// 原地平移。
    pub fn translate(&mut self, dx: f64, dy: f64) {
        self.x += dx;
        self.y += dy;
    }

    pub fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            id: new_id(),
            x,
            y,
            width,
            height,
            rotation: 0.0,
            locked: false,
            flip_h: false,
            flip_v: false,
            group_id: None,
            layer_id: None,
            protection: Protection::default(),
            link: None,
            note: None,
            note_content: None,
            shape_number: None,
            attachments: None,
            properties: None,
            fold: None,
            branch_hidden: false,
            timeline: None,
            container_id: None,
            mermaid: None,
            tooltip: None,
        }
    }
}

/// 页面上的元素。`type` 标签取值：`shape` / `connector` / `text` / `image`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/Element.ts")]
pub enum Element {
    Shape(ShapeElement),
    Connector(ConnectorElement),
    Text(TextElement),
    Image(ImageElement),
}

impl Element {
    pub(crate) fn fill_image(&self) -> Option<&BackgroundImage> {
        let fill = match self {
            Self::Shape(s) => &s.style.fill,
            Self::Text(t) => &t.style.fill,
            _ => return None,
        };
        fill.image
            .as_deref()
            .filter(|_| fill.kind == FillKind::Image)
    }

    pub fn base(&self) -> &ElementBase {
        match self {
            Self::Shape(e) => &e.base,
            Self::Connector(e) => &e.base,
            Self::Text(e) => &e.base,
            Self::Image(e) => &e.base,
        }
    }
}

pub use super::shapes::ShapeKind;

/// 布局容器的子项排布：开着时成员增减、挪动、改大小之后自动按它重排，装不下时容器长大
/// （见 `containers::layout`）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ChildLayout.ts")]
pub enum ChildLayout {
    /// 横排：从左到右排成一行，成员之间留 `gap`，竖直居中。
    Row { gap: f64 },
    /// 竖排：从上到下排成一列，水平居中。
    Column { gap: f64 },
    /// 网格：每行 `columns` 个，格子里左上对齐。
    Grid { columns: u32, gap: f64 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ShapeElement.ts")]
pub struct ShapeElement {
    pub base: ElementBase,
    pub shape: ShapeKind,
    pub style: ShapeStyle,
    pub text: Option<TextProps>,
    /// 引用的符号包符号（`包/符号`）。有值时轮廓 / 细节线 / 文字区取自符号包，`shape` 只是
    /// 符号包没装载时的替身（照它画，内容不丢）。
    #[serde(default)]
    pub stencil: Option<String>,
    /// 自定义连接点（连接点工具加在图形上的）：单位框的比例坐标。排在内置 / 声明点之后，
    /// `PortRef::Index` 的下标从它们后面数起（见 `ports::PortTable`）。旧文档没有这个字段。
    /// （ts-rs 的 `#[ts(optional)]` 只能用在 `Option` 字段上，列表在 TS 侧是必填数组；
    /// 引擎下发的数据总带着它。）
    #[serde(default)]
    pub ports: Vec<CustomPort>,
    /// 自定义文字区，按未镜像的元素单位框保存。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text_frame: Option<Box<super::geom::Bounds>>,
    /// 图形自带的单位框路径，优先于库符号和内置替身。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub outline: Option<Box<str>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub task: Option<Box<super::gantt::TaskBar>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub numbering: Option<super::topic_numbers::TopicNumbering>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub smart: Option<Box<super::smart_shape::SmartMember>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub table_cell: Option<Box<super::table::CellSpan>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub vertical_lane: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub topic_mark: Option<super::topic_numbers::TopicMark>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub photo: Option<Box<super::org::CardPhoto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub part: Option<Box<super::diagram_parts::DiagramPart>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub branch_restore: Option<Box<super::structure::BranchRestore>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub data_rule: Option<Box<super::shape_data::DataRule>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub gantt_header: Option<super::gantt::GanttHeader>,
    // 旧图未设置时仅显式绑定。仅普通容器启用。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub auto_members: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    // 装箱不是为了上堆（映射本来就在堆上），是把图形里的句柄从 24 字节缩到 8 字节：
    // 元素枚举对变体大小的差别有门禁（`clippy::large_enum_variant`），图形正好在门槛上。
    #[allow(
        clippy::box_collection,
        reason = "装箱是为了缩小图形的内联体积，不是为了上堆"
    )]
    pub sheet_formulas: Option<std::boxed::Box<std::collections::BTreeMap<String, String>>>,
    /// 布局容器的子项排布；没开过就不带（旧文档读得回来）。装在箱子里：图形是页面里最多的
    /// 东西，元素枚举对大小差别有门禁。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub child_layout: Option<std::boxed::Box<ChildLayout>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub map_part: Option<Box<super::data_map::MapPart>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub floor: Option<Box<super::floor::FloorPlan>>,
}

/// 自定义连接点：落在元素单位框里的比例坐标（0–1，随元素的尺寸、旋转与镜像），可以带名称。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CustomPort.ts")]
pub struct CustomPort {
    pub x: f64,
    pub y: f64,
    /// 名称；没有为 `None`。
    #[serde(default)]
    #[ts(optional)]
    pub name: Option<String>,
}

impl ShapeElement {
    /// 新建图形：默认样式（白底、深灰线）；括号这类线形符号默认不填充。
    pub fn new(x: f64, y: f64, width: f64, height: f64, shape: ShapeKind) -> Self {
        let mut style = ShapeStyle::default();
        if !shape.def().filled {
            style.fill = Fill::none();
        }
        Self {
            base: ElementBase::new(x, y, width, height),
            shape,
            style,
            text: None,
            stencil: None,
            ports: Vec::new(),
            text_frame: None,
            outline: None,
            task: None,
            numbering: None,
            smart: None,
            table_cell: None,
            vertical_lane: None,
            topic_mark: None,
            photo: None,
            part: None,
            branch_restore: None,
            data_rule: None,
            map_part: None,
            floor: None,
            gantt_header: None,
            auto_members: None,
            sheet_formulas: None,
            child_layout: None,
        }
    }

    /// 新建符号包里的符号：`filled` 取符号自己的声明；符号包装不到时按矩形画。
    pub fn from_stencil(
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        key: impl Into<String>,
        filled: bool,
    ) -> Self {
        let mut shape = Self::new(x, y, width, height, ShapeKind::Rectangle);
        shape.stencil = Some(key.into());
        shape.style.fill = if filled {
            ShapeStyle::default().fill
        } else {
            Fill::none()
        };
        shape
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ConnectorKind.ts")]
pub enum ConnectorKind {
    Straight,
    Curved,
    Orthogonal,
    /// 自由曲线：经过指针拖动经过的采样点（`ConnectorElement::samples`），以平滑曲线连起来。
    Freehand,
    /// 两个 waypoints 分别是三次贝塞尔曲线的控制点。
    Bezier,
}

/// 连接线的端点：要么钉在某个图形的连接点上，要么是自由坐标点。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/Endpoint.ts")]
pub enum Endpoint {
    Free { point: Point },
    Port { element_id: String, port: PortRef },
}

/// 连接点引用：自动投影、固定端口、局部比例点或流程图自动选边。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PortRef.ts")]
pub enum PortRef {
    Auto,
    Index {
        index: u32,
    },
    Ratio {
        point: Point,
    },
    /// 当前连接点与模板偏好都引用同一张端口表。手工重接后改回固定端口。
    Flow {
        index: u32,
        preferred: u32,
        /// 同侧分流时取中点两侧的轮廓点，旧文档仍用中点。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        lane: Option<i8>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ConnectorElement.ts")]
pub struct ConnectorElement {
    pub base: ElementBase,
    pub connector: ConnectorKind,
    pub start: Endpoint,
    pub end: Endpoint,
    /// 用户拖出来的拐点；自动布线时为空。
    pub waypoints: Vec<Point>,
    pub style: LineStyle,
    pub text: Option<TextProps>,
    /// 自动避障：直角线绕开途中的图形与文字。旧文档没有这个字段时按开着算（一直是这样）。
    #[serde(default = "default_true")]
    pub avoid: bool,
    /// 自由曲线（`ConnectorKind::Freehand`）的采样点：指针拖动经过的位置（文档坐标，按经过的
    /// 顺序），两端之间；其他线型为空。旧文档没有这个字段（`ports` 同理，TS 侧是必填数组）。
    #[serde(default)]
    pub samples: Vec<Point>,
    /// 新插入的连接线在页面上的添加次序。旧线没有次序时按绘制顺序。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub added: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lane_divider: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub topic_relation: Option<bool>,
    // 整线平移后的自由线保留原有布线。曲线保存原端口切向，折线的转角放在 waypoints。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detached_dirs: Option<[Option<Point>; 2]>,
    // 仅显式分线时写入。普通手工折点没有自动布局关系。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parallel: Option<ParallelLane>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flow_animation: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ParallelLane.ts")]
pub struct ParallelLane {
    pub bundle: String,
    pub order: u32,
    pub spacing: u8,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextElement.ts")]
pub struct TextElement {
    pub base: ElementBase,
    /// 文本框的文字。旧文档没写 `auto_fit` 时按「根据文字调整文本框大小」——文本框的高度
    /// 一直是跟着内容走的（见下面的 `Deserialize`）；图形里的文字缺省不调整（见 [`TextProps::new`]）。
    pub text: TextProps,
    /// 文本框文字后面的底与边框；旧文档没有这个字段时无填充、无边框。
    #[serde(default)]
    pub style: TextBoxStyle,
}

/// 文本框的底与边框：填充与描边和图形共用同一套类型（填充透明度、渐变、虚线都可用）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextBoxStyle.ts")]
pub struct TextBoxStyle {
    pub fill: Fill,
    /// 边框；线宽 0 就是没有边框（与「无线条」的约定一致）。
    pub stroke: Stroke,
}

impl Default for TextBoxStyle {
    fn default() -> Self {
        Self {
            fill: Fill::none(),
            stroke: Stroke {
                corner_radius: None,
                line_cap: None,
                arrow_scale: None,
                begin_arrow_scale: None,
                end_arrow_scale: None,
                sketch: None,
                compound: None,
                line_gradient: None,
                color: "#191919".to_string(),
                width: 0.0,
                dash: DashStyle::Solid,
                opacity: 1.0,
            },
        }
    }
}

/// [`TextElement`] 反序列化的中间形态。
#[derive(Deserialize)]
struct TextElementRaw {
    base: ElementBase,
    text: TextProps,
    #[serde(default)]
    style: TextBoxStyle,
}

impl<'de> Deserialize<'de> for TextElement {
    /// 旧文档没写 `auto_fit` 时补上 `ResizeShape`：文本框的高度一直跟着内容走，读进来还是这样。
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let mut value = serde_json::Value::deserialize(deserializer)?;
        if let Some(text) = value
            .get_mut("text")
            .and_then(serde_json::Value::as_object_mut)
        {
            text.entry("auto_fit")
                .or_insert_with(|| serde_json::Value::String("resize_shape".to_string()));
        }
        let raw: TextElementRaw =
            serde_json::from_value(value).map_err(serde::de::Error::custom)?;
        Ok(Self {
            base: raw.base,
            text: raw.text,
            style: raw.style,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextProps.ts")]
pub struct TextProps {
    pub content: String,
    pub style: TextStyle,
    /// 自动换行：文字排到容器宽度就折行。关掉时每段一行、不折行（排版的可用宽度无限）。
    /// 旧文档没有这个字段时按开着算。
    #[serde(default = "default_true")]
    pub wrap: bool,
    /// 文本框大小随不随文字走。旧文档缺省：文本框按「根据文字调整」（见 [`TextElement`] 的反序列化），
    /// 图形里的文字按不调整（见 [`TextProps::new`]）。
    #[serde(default)]
    pub auto_fit: AutoFit,
}

impl TextProps {
    /// 图形里的文字 / 连接线标注用的缺省：自动换行，图形大小不随文字变。
    pub fn new(content: impl Into<String>, style: TextStyle) -> Self {
        Self {
            content: content.into(),
            style,
            wrap: true,
            auto_fit: AutoFit::None,
        }
    }

    /// 新文本框的文字：自动换行，高度跟着内容走。
    pub fn for_text_box(content: impl Into<String>, style: TextStyle) -> Self {
        Self {
            auto_fit: AutoFit::ResizeShape,
            ..Self::new(content, style)
        }
    }
}

/// 文本框大小随不随文字走。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/AutoFit.ts")]
pub enum AutoFit {
    /// 不自动调整文本框大小。
    #[default]
    None,
    /// 根据文字调整文本框大小：文本框的高度跟着文字块走；图形只在文字装不下时长高。
    ResizeShape,
    /// 缩小文字以适应容器：文字装不下时缩小字号（见 [`crate::engine::text::shrink_style_to_fit`]），
    /// 容器大小不变。图形文字与「不自动调整」的文本框都可以用。
    ShrinkText,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/WritingMode.ts")]
pub enum WritingMode {
    Horizontal,
    VerticalRl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TextPath.ts")]
pub enum TextPath {
    Flat,
    Center,
    Above,
    Below,
    Reverse,
}

impl TextStyle {
    pub fn tracking(&self) -> f64 {
        self.letter_spacing
            .unwrap_or_default()
            .clamp(-0.2 * self.font_size.max(0.), 100.)
    }

    pub fn vertical(&self) -> bool {
        self.writing_mode == Some(WritingMode::VerticalRl)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextStyle.ts")]
pub struct TextStyle {
    pub font_family: String,
    pub font_size: f64,
    pub color: String,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub align: TextAlign,
    pub v_align: VAlign,
    /// 行距倍数（1 = 单倍）。旧文档没有这个字段时按单倍。
    #[serde(default = "default_line_height")]
    pub line_height: f64,
    /// 列表样式（项目符号 / 编号）。
    #[serde(default)]
    pub list: ListStyle,
    /// 上标 / 下标：整段文字统一（文字没有行内样式），字号缩小并把基线抬升 / 下沉。
    #[serde(default)]
    pub script: Script,
    /// 文字高光色（十六进制），铺在文字行的下面；`None` 是没有高光。
    #[serde(default)]
    pub highlight: Option<String>,
    /// 删除线。旧文档没有这个字段时按没有删除线。
    #[serde(default)]
    pub strike: bool,
    /// 列表标记的格式（项目符号用哪种符号、编号用哪种数字写法）；`None` 按列表种类
    /// （`list`）取默认格式。旧文档没有这个字段。
    #[serde(default)]
    pub list_format: Option<ListFormat>,
    /// 西文字体（空字符串恢复跟随主字体）。缩进和段间距用 pt，首行为相对左缩进。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub western_font: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub overline: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub indent_left: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub indent_right: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub indent_first: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub space_before: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub space_after: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub writing_mode: Option<super::model::WritingMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text_path: Option<super::model::TextPath>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub letter_spacing: Option<f64>,
}

impl Default for TextStyle {
    fn default() -> Self {
        Self {
            font_family: "Microsoft YaHei".to_string(),
            font_size: 10.0,
            color: "#191919".to_string(),
            bold: false,
            italic: false,
            underline: false,
            align: TextAlign::Center,
            v_align: VAlign::Middle,
            line_height: 1.0,
            list: ListStyle::None,
            script: Script::None,
            highlight: None,
            strike: false,
            list_format: None,
            western_font: None,
            overline: None,
            indent_left: None,
            indent_right: None,
            indent_first: None,
            space_before: None,
            space_after: None,
            writing_mode: None,
            text_path: None,
            letter_spacing: None,
        }
    }
}

/// 上标 / 下标。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/Script.ts")]
pub enum Script {
    #[default]
    None,
    Superscript,
    Subscript,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TextAlign.ts")]
pub enum TextAlign {
    Left,
    Center,
    Right,
    Justify,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/VAlign.ts")]
pub enum VAlign {
    Top,
    Middle,
    Bottom,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ShapeStyle.ts")]
pub struct ShapeStyle {
    pub fill: Fill,
    pub stroke: Stroke,
    /// 阴影（向外投影 / 内阴影 / 透视阴影，见 [`ShadowKind`]）；旧文档没有这个字段时按无阴影。
    #[serde(default)]
    pub shadow: Option<Shadow>,
}

impl Default for ShapeStyle {
    fn default() -> Self {
        Self {
            fill: Fill::solid("#ffffff"),
            stroke: Stroke {
                corner_radius: None,
                line_cap: None,
                arrow_scale: None,
                begin_arrow_scale: None,
                end_arrow_scale: None,
                sketch: None,
                compound: None,
                line_gradient: None,
                color: "#191919".to_string(),
                width: 1.0,
                dash: DashStyle::Solid,
                opacity: 1.0,
            },
            shadow: None,
        }
    }
}

/// 阴影：颜色、不透明度（0–1）、模糊半径与偏移（pt）；种类见 [`ShadowKind`]。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Shadow.ts")]
pub struct Shadow {
    pub color: String,
    pub opacity: f64,
    pub blur: f64,
    pub offset_x: f64,
    pub offset_y: f64,
    /// 阴影的种类。旧文档没有这个字段时是向外投影（从前只有这一种）。
    /// 字段名没叫 `kind`：阴影补丁 `ShadowPatch` 拿 `kind` 当「去掉 / 设为」的标签，重名会撞。
    #[serde(default)]
    #[ts(optional = nullable)]
    pub shadow_kind: ShadowKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size: Option<f32>,
}

impl Shadow {
    pub(crate) fn scale(&self) -> f64 {
        self.size
            .map(f64::from)
            .filter(|s| s.is_finite())
            .unwrap_or(100.)
            .clamp(1., 200.)
            / 100.
    }
}

impl Default for Shadow {
    fn default() -> Self {
        Self {
            color: "#000000".to_string(),
            opacity: 0.3,
            blur: 6.0,
            offset_x: 3.0,
            offset_y: 3.0,
            shadow_kind: ShadowKind::Outer,
            size: None,
        }
    }
}

/// 阴影的种类。偏移、模糊、颜色、不透明度四种参数各个种类共用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ShadowKind.ts")]
pub enum ShadowKind {
    /// 向外投影：图形的剪影偏移、模糊后垫在图形下面。
    #[default]
    Outer,
    /// 内阴影：图形内侧贴边的一圈暗边，出现在偏移方向的反侧。
    Inner,
    /// 透视阴影：图形的剪影压扁、朝偏移方向错开，越远越淡，垫在图形下面。
    Perspective,
}

/// 列表样式：整段文字统一，按换行分段；编号按段落序号。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ListStyle.ts")]
pub enum ListStyle {
    #[default]
    None,
    Bullet,
    Decimal,
}

/// 列表标记的格式：项目符号用哪一种符号、编号用哪一种数字写法。与列表种类
/// （`TextStyle` 的 `list`）配合使用——标记按种类取：不成列表的文字没有标记，给的格式与种类对不上时按种类的默认格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ListFormat.ts")]
pub enum ListFormat {
    /// 实心圆点 •
    Dot,
    /// 空心圆点 ◦
    Circle,
    /// 实心方块 ▪
    Square,
    /// 1. 2. 3.
    Decimal,
    /// 1) 2) 3)
    DecimalParen,
    /// ① ② ③
    DecimalCircle,
    /// a. b. c.
    LowerAlpha,
    /// i. ii. iii.
    LowerRoman,
    /// 一、二、三、
    Cjk,
}

impl ListFormat {
    /// 这个格式属于哪一类列表。
    pub fn kind(self) -> ListStyle {
        match self {
            Self::Dot | Self::Circle | Self::Square => ListStyle::Bullet,
            Self::Decimal
            | Self::DecimalParen
            | Self::DecimalCircle
            | Self::LowerAlpha
            | Self::LowerRoman
            | Self::Cjk => ListStyle::Decimal,
        }
    }

    /// 某一类列表的默认格式；不成列表的文字没有。
    pub fn default_for(kind: ListStyle) -> Option<Self> {
        match kind {
            ListStyle::None => None,
            ListStyle::Bullet => Some(Self::Dot),
            ListStyle::Decimal => Some(Self::Decimal),
        }
    }

    /// 实际用来画标记的格式：不成列表为 `None`；给了与种类对得上的格式就用它，
    /// 没给或对不上按种类的默认格式。
    pub fn effective(kind: ListStyle, format: Option<Self>) -> Option<Self> {
        match format {
            Some(format) if format.kind() == kind => Some(format),
            _ => Self::default_for(kind),
        }
    }

    /// 第 `number` 项（从 1 数起）的标记文本，末尾带一个空格与正文隔开。带圈数字、罗马数字、
    /// 中文数字各有一种写法写不出来的范围（51 项以后 / 4000 项以后 / 10000 项以后），
    /// 出了范围退回 `1.` 这样的写法。
    pub fn marker(self, number: usize) -> String {
        let mut marker = match self {
            Self::Dot => "•".to_string(),
            Self::Circle => "◦".to_string(),
            Self::Square => "▪".to_string(),
            Self::Decimal => format!("{number}."),
            Self::DecimalParen => format!("{number})"),
            Self::DecimalCircle => circled_number(number),
            Self::LowerAlpha => format!("{}.", lower_alpha(number)),
            Self::LowerRoman => format!("{}.", lower_roman(number)),
            Self::Cjk => format!("{}、", cjk_number(number)),
        };
        // 中文序号自带顿号；其余标记后补一个空格
        if !matches!(self, Self::Cjk) {
            marker.push(' ');
        }
        marker
    }
}

/// 带圈数字 ①–⑳、㉑–㉟、㊱–㊿；出了这三段范围退回 `1.` 的写法。
fn circled_number(number: usize) -> String {
    let code = match number {
        1..=20 => Some(0x2460 + u32::try_from(number - 1).expect("20 以内")),
        21..=35 => Some(0x3250 + u32::try_from(number - 20).expect("35 以内")),
        36..=50 => Some(0x32B0 + u32::try_from(number - 35).expect("50 以内")),
        _ => None,
    };
    code.and_then(char::from_u32)
        .map(|digit| digit.to_string())
        .unwrap_or_else(|| format!("{number}."))
}

/// 字母序号：a–z，之后 aa、ab……
fn lower_alpha(number: usize) -> String {
    let mut rest = number.saturating_sub(1);
    let mut letters = Vec::new();
    loop {
        letters.push(char::from(b'a' + u8::try_from(rest % 26).expect("26 以内")));
        rest /= 26;
        if rest == 0 {
            break;
        }
        rest -= 1;
    }
    letters.into_iter().rev().collect()
}

/// 小写罗马数字（i–mmmcmxcix）；4000 起没有写法，给回阿拉伯数字（句点由调用方补）。
fn lower_roman(number: usize) -> String {
    const TABLE: [(usize, &str); 13] = [
        (1000, "m"),
        (900, "cm"),
        (500, "d"),
        (400, "cd"),
        (100, "c"),
        (90, "xc"),
        (50, "l"),
        (40, "xl"),
        (10, "x"),
        (9, "ix"),
        (5, "v"),
        (4, "iv"),
        (1, "i"),
    ];
    if number == 0 || number > 3999 {
        return number.to_string();
    }
    let mut rest = number;
    let mut out = String::new();
    for (value, symbol) in TABLE {
        while rest >= value {
            out.push_str(symbol);
            rest -= value;
        }
    }
    out
}

/// 中文数字（一、十、十一、二十、一百零一、一千零一十……到九千九百九十九）；10000 起退回
/// 阿拉伯数字（顿号由调用方补）。
fn cjk_number(number: usize) -> String {
    const DIGITS: [&str; 10] = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    const UNITS: [(usize, &str); 4] = [(1000, "千"), (100, "百"), (10, "十"), (1, "")];
    if number == 0 || number > 9999 {
        return number.to_string();
    }
    let mut rest = number;
    let mut out = String::new();
    // 中间跳过的位补一个「零」（一百零一）；连续跳过只补一个
    let mut skipped = false;
    let mut leading = true;
    for (unit, name) in UNITS {
        let digit = rest / unit;
        rest %= unit;
        if digit == 0 {
            if !leading {
                skipped = true;
            }
            continue;
        }
        if skipped {
            out.push('零');
            skipped = false;
        }
        // 最高位是「一十」时只读「十」（十、十二、十五）；后面的十位照常带「一」（一百一十）
        if !(unit == 10 && digit == 1 && leading) {
            out.push_str(DIGITS[digit]);
        }
        out.push_str(name);
        leading = false;
    }
    out
}

fn default_line_height() -> f64 {
    1.0
}

/// 透明度的默认值：完全不透明。旧文档没有透明度字段时按它算。
fn default_opacity() -> f64 {
    1.0
}

/// 保留亮度调整前的颜色，反复拖动时始终相对这个颜色计算。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/FillTone.ts")]
pub struct FillTone {
    pub base: String,
    pub percent: i16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Fill.ts")]
pub struct Fill {
    pub kind: FillKind,
    /// 单色填充的颜色；渐变时是起始色（缩略图之类只认一个颜色的地方退回它）；无填充为 `None`。
    pub color: Option<String>,
    /// 不透明度（0–1，1 = 不透明）。旧文档没有这个字段时按不透明。
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    /// 线性渐变的终止色与角度；只有 `kind` 是 `gradient` 时有意义（起始色就是 `color`）。
    /// 旧文档没有这个字段时为 `None`。
    #[serde(default)]
    pub gradient: Option<LinearGradientFill>,
    /// 图案 / 纹理的样式与背景色；只有 `kind` 是 `pattern` / `texture` 时有意义（前景色就是 `color`）。
    /// 旧文档没有这个字段时为 `None`。
    #[serde(default)]
    #[ts(optional)]
    pub tile: Option<TileFill>,
    /// 主色、渐变起点或图案前景的亮度。color 保留最终颜色，旧版与导出照常读取。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tone: Option<FillTone>,
    /// 渐变终点或图案背景独立调节。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end_tone: Option<FillTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub image: Option<Box<BackgroundImage>>,
}

impl Fill {
    /// 无填充。
    pub fn none() -> Self {
        Self {
            image: None,
            kind: FillKind::None,
            color: None,
            opacity: 1.0,
            gradient: None,
            tone: None,
            end_tone: None,
            tile: None,
        }
    }

    /// 单色填充（不透明）。
    pub fn solid(color: impl Into<String>) -> Self {
        Self {
            image: None,
            kind: FillKind::Solid,
            color: Some(color.into()),
            opacity: 1.0,
            gradient: None,
            tone: None,
            end_tone: None,
            tile: None,
        }
    }

    /// 线性渐变（不透明）：自 `from` 向 `to`，角度见 [`LinearGradientFill::angle`]。
    pub fn gradient(from: impl Into<String>, to: impl Into<String>, angle: f64) -> Self {
        Self {
            image: None,
            kind: FillKind::Gradient,
            color: Some(from.into()),
            opacity: 1.0,
            gradient: Some(LinearGradientFill {
                to: to.into(),
                angle,
            }),
            tone: None,
            end_tone: None,
            tile: None,
        }
    }

    /// 图案填充（不透明）：`style` 的平铺单元用前景色 `foreground` 画在背景色 `background` 上。
    /// 产品代码里的填充都来自界面请求（`commands::style::normalize_fill` 补齐单元数据）与文档反序列化，
    /// 这两个构造是给测试拼字面量用的。
    #[cfg(test)]
    pub fn pattern(
        style: TileStyle,
        foreground: impl Into<String>,
        background: impl Into<String>,
    ) -> Self {
        Self::tiled(FillKind::Pattern, style, foreground, background)
    }

    /// 纹理填充（不透明）：与图案同一种画法，单元更大更复杂（编织、颗粒……）。
    #[cfg(test)]
    pub fn texture(
        style: TileStyle,
        foreground: impl Into<String>,
        background: impl Into<String>,
    ) -> Self {
        Self::tiled(FillKind::Texture, style, foreground, background)
    }

    #[cfg(test)]
    fn tiled(
        kind: FillKind,
        style: TileStyle,
        foreground: impl Into<String>,
        background: impl Into<String>,
    ) -> Self {
        Self {
            image: None,
            kind,
            color: Some(foreground.into()),
            opacity: 1.0,
            gradient: None,
            tone: None,
            end_tone: None,
            tile: Some(TileFill {
                style: TileStyle::effective(kind, style),
                background: background.into(),
            }),
        }
    }

    /// 填充在界面上呈现的那个颜色（渐变取起始色，图案 / 纹理取前景色）；无填充为 `None`。
    pub fn flat_color(&self) -> Option<&str> {
        match self.kind {
            FillKind::None => None,
            FillKind::Image => Some("#ffffff"),
            FillKind::Solid | FillKind::Gradient | FillKind::Pattern | FillKind::Texture => {
                self.color.as_deref()
            }
        }
    }

    /// 是不是图案 / 纹理填充。
    pub fn is_tiled(&self) -> bool {
        matches!(self.kind, FillKind::Pattern | FillKind::Texture)
    }

    /// 图案 / 纹理实际使用的样式：不是图案 / 纹理、或缺了数据时为 `None`。样式与种类对不上族
    /// （纹理填充给了图案的样式）时按种类的默认样式。
    pub fn tile_style(&self) -> Option<TileStyle> {
        if !self.is_tiled() {
            return None;
        }
        self.tile
            .as_ref()
            .map(|tile| TileStyle::effective(self.kind, tile.style))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/FillKind.ts")]
pub enum FillKind {
    None,
    Solid,
    /// 线性渐变：起始色是 [`Fill::color`]，终止色与角度在 [`Fill::gradient`]。
    Gradient,
    /// 图案：前景色（[`Fill::color`]）画成的小单元在背景色上平铺，样式与背景色在 [`Fill::tile`]。
    Pattern,
    /// 纹理：与图案同一种画法，单元更大更复杂。
    Texture,
    Image,
}

/// 图案 / 纹理填充的数据：样式与背景色；前景色是 [`Fill::color`]。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TileFill.ts")]
pub struct TileFill {
    pub style: TileStyle,
    /// 背景色（十六进制）。
    pub background: String,
}

/// 图案 / 纹理的样式。前一半是图案（细线、点之类的小单元），后一半是纹理（编织、颗粒之类的复杂单元）；
/// 单元的画法在 `engine::fill_tiles`，两边靠 [`TileStyle::family`] 对应到填充的种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TileStyle.ts")]
pub enum TileStyle {
    // ---- 图案 ----
    /// 斜线。
    Diagonal,
    /// 反斜线。
    ReverseDiagonal,
    /// 交叉线。
    CrossHatch,
    /// 横线。
    Horizontal,
    /// 竖线。
    Vertical,
    /// 方格。
    Grid,
    /// 点阵。
    Dots,
    /// 砖纹。
    Brick,
    // ---- 纹理 ----
    /// 编织。
    Weave,
    /// 席纹。
    Basket,
    /// 亚麻。
    Linen,
    /// 颗粒。
    Grain,
    /// 波浪。
    Wave,
    /// 蜂巢。
    Honeycomb,
    /// 鳞纹。
    Scales,
    /// 锯齿。
    Zigzag,
}

impl TileStyle {
    /// 这个样式属于哪一类填充：图案还是纹理。
    pub fn family(self) -> FillKind {
        match self {
            Self::Diagonal
            | Self::ReverseDiagonal
            | Self::CrossHatch
            | Self::Horizontal
            | Self::Vertical
            | Self::Grid
            | Self::Dots
            | Self::Brick => FillKind::Pattern,
            Self::Weave
            | Self::Basket
            | Self::Linen
            | Self::Grain
            | Self::Wave
            | Self::Honeycomb
            | Self::Scales
            | Self::Zigzag => FillKind::Texture,
        }
    }

    /// 某一类填充的默认样式。
    pub fn default_for(kind: FillKind) -> Self {
        match kind {
            FillKind::Texture => Self::Weave,
            _ => Self::Diagonal,
        }
    }

    /// 实际用来画的样式：对得上种类就用它，没给或对不上（纹理填充给了图案的样式）按种类的默认样式。
    pub fn effective(kind: FillKind, style: Self) -> Self {
        if style.family() == kind {
            style
        } else {
            Self::default_for(kind)
        }
    }
}

/// 线性渐变的终止色与角度。角度单位是度、顺时针：0 = 自左向右，90 = 自上而下。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/LinearGradientFill.ts"
)]
pub struct LinearGradientFill {
    pub to: String,
    /// 旧数据没写角度时按 0。
    #[serde(default)]
    pub angle: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Stroke.ts")]
pub struct Stroke {
    pub color: String,
    pub width: f64,
    pub dash: DashStyle,
    /// 不透明度（0–1，1 = 不透明）。旧文档没有这个字段时按不透明。
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    /// 线帽，缺省为圆头。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line_cap: Option<LineCap>,
    /// 连接线两端箭头的倍率，默认 1。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub arrow_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub compound: Option<CompoundLine>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line_gradient: Option<LinearGradientFill>,
    // 独立设置时优先于两端共用的倍率。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub begin_arrow_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end_arrow_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sketch: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub corner_radius: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, Default)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/CompoundLine.ts")]
pub enum CompoundLine {
    #[default]
    Single,
    Double,
    Triple,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, Default)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/LineCap.ts")]
pub enum LineCap {
    Butt,
    #[default]
    Round,
    Square,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/DashStyle.ts")]
pub enum DashStyle {
    Solid,
    Dash,
    Dot,
    DashDot,
    /// 长划线。
    LongDash,
    /// 双点划线。
    DashDotDot,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LineStyle.ts")]
pub struct LineStyle {
    pub color: String,
    pub width: f64,
    pub dash: DashStyle,
    pub begin_arrow: Arrowhead,
    pub end_arrow: Arrowhead,
    /// 不透明度（0–1，1 = 不透明）。旧文档没有这个字段时按不透明。
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    /// 线帽，缺省为圆头。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line_cap: Option<LineCap>,
    /// 连接线两端箭头的倍率，默认 1。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub arrow_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub compound: Option<CompoundLine>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line_gradient: Option<LinearGradientFill>,
    // 独立设置时优先于两端共用的倍率。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub begin_arrow_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end_arrow_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sketch: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub corner_radius: Option<f64>,
}

impl LineStyle {
    pub(crate) fn arrow_scales(&self) -> [f64; 2] {
        [self.begin_arrow_scale, self.end_arrow_scale]
            .map(|scale| scale.or(self.arrow_scale).unwrap_or(1.).clamp(0.5, 3.))
    }
}

impl Default for LineStyle {
    fn default() -> Self {
        Self {
            corner_radius: None,
            line_cap: None,
            arrow_scale: None,
            begin_arrow_scale: None,
            end_arrow_scale: None,
            sketch: None,
            compound: None,
            line_gradient: None,
            color: "#191919".to_string(),
            width: 1.0,
            dash: DashStyle::Solid,
            begin_arrow: Arrowhead::None,
            end_arrow: Arrowhead::Triangle,
            opacity: 1.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/Arrowhead.ts")]
pub enum Arrowhead {
    None,
    Triangle,
    Open,
    Stealth,
    Diamond,
    Circle,
    HollowTriangle,
    HollowDiamond,
    ErOne,
    ErOptional,
    ErOneMany,
    ErMany,
}

/// 32 位十六进制 id（无连字符），短且对 SVG 的 id 选择器友好。
pub fn new_id() -> String {
    Uuid::new_v4().simple().to_string()
}

// ---------------------------------------------------------------------------
// 图片元素
// ---------------------------------------------------------------------------

/// 图片的非破坏裁剪区：图片像素上的比例坐标（0–1），`(x, y)` 是左上角，`width` / `height` 是
/// 占整张图的比例。元素框不动，裁剪区拉伸铺满框；整张图（0, 0, 1, 1）不记，当作没有裁剪。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CropRect.ts")]
pub struct CropRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl CropRect {
    /// 整张图。
    pub const FULL: Self = Self {
        x: 0.0,
        y: 0.0,
        width: 1.0,
        height: 1.0,
    };
    /// 裁剪区的最小边长（占整张图的比例）：再小就拖不回来了。
    pub const MIN: f64 = 0.01;

    /// 夹回 0–1 并收口：越界的边收回来，短于 `MIN` 的边长往还有余量的一侧撑到 `MIN`；
    /// 整张图算没有裁剪（`None`）。不是有限数（坏数据）也当作没有裁剪。
    pub fn sanitized(self) -> Option<Self> {
        if ![self.x, self.y, self.width, self.height]
            .iter()
            .all(|v| v.is_finite())
        {
            return None;
        }
        let (x0, x1) = clamp_span(self.x, self.x + self.width);
        let (y0, y1) = clamp_span(self.y, self.y + self.height);
        let rect = Self {
            x: x0,
            y: y0,
            width: x1 - x0,
            height: y1 - y0,
        };
        (rect != Self::FULL).then_some(rect)
    }
}

/// 一段区间夹回 0–1：至少 `CropRect::MIN` 长，贴边时向里撑。
fn clamp_span(start: f64, end: f64) -> (f64, f64) {
    let mut a = start.min(end).clamp(0.0, 1.0);
    let mut b = start.max(end).clamp(0.0, 1.0);
    if b - a < CropRect::MIN {
        if a + CropRect::MIN <= 1.0 {
            b = a + CropRect::MIN;
        } else {
            a = 1.0 - CropRect::MIN;
            b = 1.0;
        }
    }
    (a, b)
}

/// 图片元素：位置、尺寸、旋转、镜像在 `base`；图片字节存在库里的资源表，这里只引用它的 id
///（复制 / 粘贴 / 再制的副本引用同一个资源，不重复占空间）。图片没有填充，只有边框与阴影。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ImageElement.ts")]
pub struct ImageElement {
    pub base: ElementBase,
    /// 引用的图片资源（库里 `assets` 表的 id）。
    pub asset_id: String,
    /// 图片的 MIME 类型（`image/png` …）：入库时按文件头认定的。
    pub mime: String,
    /// 图片的像素尺寸（入库时量的）：界面显示原始大小用；元素画多大在 `base`。
    pub pixel_width: u32,
    pub pixel_height: u32,
    /// 原始文件名（只给界面显示）；没有就是空串。
    #[serde(default)]
    pub name: String,
    pub style: ImageStyle,
    /// 非破坏裁剪：只显示图片里的这一块（比例坐标），`None` 是整张图。替换图片时保留。
    /// 旧文档没有这个字段时按整张图算。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub crop: Option<CropRect>,
}

impl ImageElement {
    /// 新建图片元素：没有边框、没有阴影。
    pub fn new(
        base: ElementBase,
        asset_id: impl Into<String>,
        mime: impl Into<String>,
        pixel_width: u32,
        pixel_height: u32,
        name: impl Into<String>,
    ) -> Self {
        Self {
            base,
            asset_id: asset_id.into(),
            mime: mime.into(),
            pixel_width,
            pixel_height,
            name: name.into(),
            style: ImageStyle::default(),
            crop: None,
        }
    }

    /// 换成另一个资源的内容（替换图片）：几何、样式、裁剪都不动。
    pub fn rebind(
        &mut self,
        asset_id: impl Into<String>,
        mime: impl Into<String>,
        pixel_width: u32,
        pixel_height: u32,
        name: impl Into<String>,
    ) {
        self.asset_id = asset_id.into();
        self.mime = mime.into();
        self.pixel_width = pixel_width;
        self.pixel_height = pixel_height;
        self.name = name.into();
    }
}

/// 图片的样式：边框与阴影。没有填充——图片本身就是内容。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ImageStyle.ts")]
pub struct ImageStyle {
    /// 边框；线宽 0 就是没有边框。
    pub stroke: Stroke,
    /// 外阴影；没有为 `None`。
    #[serde(default)]
    pub shadow: Option<Shadow>,
}

impl Default for ImageStyle {
    /// 刚插进来的图片：没有边框、没有阴影。
    fn default() -> Self {
        Self {
            stroke: Stroke {
                corner_radius: None,
                line_cap: None,
                arrow_scale: None,
                begin_arrow_scale: None,
                end_arrow_scale: None,
                sketch: None,
                compound: None,
                line_gradient: None,
                color: "#191919".to_string(),
                width: 0.0,
                dash: DashStyle::Solid,
                opacity: 1.0,
            },
            shadow: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_document_has_one_default_page() {
        let doc = Document::new("未命名", PageSize::A4_LANDSCAPE);
        assert_eq!(doc.title, "未命名");
        assert_eq!(doc.pages.len(), 1);
        assert_eq!(doc.active_page, 0);
        let page = doc.pages.get(doc.active_page).expect("active page");
        assert_eq!(page.name, "页面-1");
        assert_eq!(page.size, PageSize::A4_LANDSCAPE);
        assert!(page.elements.is_empty());
        assert!(page.auto_expand, "新页面默认开着自动扩展");
    }

    #[test]
    fn ids_are_unique_and_hex() {
        let a = new_id();
        let b = new_id();
        assert_ne!(a, b);
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn element_json_uses_snake_case_type_tags() {
        let shape = Element::Shape(ShapeElement::new(
            0.0,
            0.0,
            100.0,
            22.0,
            ShapeKind::Rectangle,
        ));
        let json = serde_json::to_value(&shape).expect("serialize");
        assert_eq!(json["type"], "shape");
        assert_eq!(json["base"]["width"], 100.0);
        assert_eq!(json["style"]["fill"]["color"], "#ffffff");

        let text = Element::Text(TextElement {
            base: ElementBase::new(0.0, 0.0, 120.0, 40.0),
            text: TextProps::new("你好", TextStyle::default()),
            style: TextBoxStyle::default(),
        });
        assert_eq!(
            serde_json::to_value(&text).expect("serialize")["type"],
            "text"
        );
    }

    #[test]
    fn old_json_without_opacity_defaults_to_opaque() {
        // 旧文档的填充没有 opacity：读进来是不透明
        let old_fill = serde_json::json!({ "kind": "solid", "color": "#ffffff" });
        let fill: Fill = serde_json::from_value(old_fill).expect("deserialize fill");
        assert_eq!(fill.opacity, 1.0);
        let old_stroke = serde_json::json!({ "color": "#191919", "width": 1.0, "dash": "solid" });
        let stroke: Stroke = serde_json::from_value(old_stroke).expect("deserialize stroke");
        assert_eq!(stroke.opacity, 1.0);
        let old_line = serde_json::json!({
            "color": "#191919", "width": 1.0, "dash": "dash",
            "begin_arrow": "none", "end_arrow": "triangle"
        });
        let line: LineStyle = serde_json::from_value(old_line).expect("deserialize line");
        assert_eq!(line.opacity, 1.0);
        assert_eq!(line.dash, DashStyle::Dash);
        // 序列化时带上 opacity：新写出的文档与旧文档的区别只在这一项
        assert_eq!(
            serde_json::to_value(&fill).expect("serialize")["opacity"],
            1.0
        );
    }

    #[test]
    fn old_json_text_without_box_style_has_no_fill_and_no_border() {
        let mut json = serde_json::to_value(Element::Text(TextElement {
            base: ElementBase::new(0.0, 0.0, 120.0, 40.0),
            text: TextProps {
                content: "旧文档".to_string(),
                style: TextStyle::default(),
                auto_fit: AutoFit::None,
                wrap: true,
            },
            style: TextBoxStyle {
                fill: Fill::solid("#ff0000"),
                stroke: Stroke {
                    corner_radius: None,
                    line_cap: None,
                    arrow_scale: None,
                    begin_arrow_scale: None,
                    end_arrow_scale: None,
                    sketch: None,
                    compound: None,
                    line_gradient: None,
                    color: "#00ff00".to_string(),
                    width: 2.0,
                    dash: DashStyle::Dash,
                    opacity: 0.5,
                },
            },
        }))
        .expect("serialize");
        json.as_object_mut().expect("object").remove("style");
        let Element::Text(back) = serde_json::from_value::<Element>(json).expect("deserialize")
        else {
            panic!("应是文本框");
        };
        assert_eq!(back.style, TextBoxStyle::default());
        assert_eq!(back.style.fill.kind, FillKind::None);
        assert_eq!(back.style.stroke.width, 0.0);
    }

    #[test]
    fn gradient_fill_and_new_dash_styles_roundtrip_through_json() {
        let fill = Fill::gradient("#ffffff", "#0b5ed7", 90.0);
        let json = serde_json::to_value(&fill).expect("serialize");
        // `kind` 仍是字符串，渐变的数据平铺在填充里：旧文档、旧请求照常读得进来
        assert_eq!(json["kind"], "gradient");
        assert_eq!(json["color"], "#ffffff");
        assert_eq!(json["gradient"]["to"], "#0b5ed7");
        assert_eq!(json["gradient"]["angle"], 90.0);
        assert_eq!(fill.flat_color(), Some("#ffffff"));
        let back: Fill = serde_json::from_value(json).expect("deserialize");
        assert_eq!(back, fill);
        assert_eq!(Fill::none().flat_color(), None);
        // 渐变没写角度（旧数据）按 0
        let flat: Fill = serde_json::from_value(serde_json::json!({
            "kind": "gradient", "color": "#ffffff",
            "gradient": { "to": "#000000" }, "opacity": 0.5
        }))
        .expect("deserialize");
        assert_eq!(
            flat,
            Fill {
                image: None,
                kind: FillKind::Gradient,
                color: Some("#ffffff".to_string()),
                opacity: 0.5,
                gradient: Some(LinearGradientFill {
                    to: "#000000".to_string(),
                    angle: 0.0
                }),
                tone: None,
                end_tone: None,
                tile: None,
            }
        );
        // 单色与无填充没有渐变数据
        let json = serde_json::to_value(Fill::solid("#ffffff")).expect("serialize");
        assert_eq!(json["gradient"], serde_json::Value::Null);
        for (dash, name) in [
            (DashStyle::LongDash, "long_dash"),
            (DashStyle::DashDotDot, "dash_dot_dot"),
            (DashStyle::DashDot, "dash_dot"),
        ] {
            let json = serde_json::to_value(dash).expect("serialize");
            assert_eq!(json, name);
            assert_eq!(
                serde_json::from_value::<DashStyle>(json).expect("deserialize"),
                dash
            );
        }
    }

    #[test]
    fn old_json_without_strike_and_list_format_defaults_to_plain_text() {
        let mut json = serde_json::to_value(TextStyle::default()).expect("serialize");
        let object = json.as_object_mut().expect("object");
        object.remove("strike");
        object.remove("list_format");
        let back: TextStyle = serde_json::from_value(json).expect("deserialize");
        assert!(!back.strike);
        assert_eq!(back.list_format, None);
    }

    #[test]
    fn old_json_with_the_string_list_kind_still_reads_and_gets_the_default_format() {
        // 旧文档里列表只有种类一个字符串（`"list": "bullet"`）；没有格式字段，按种类取默认格式
        let mut legacy = {
            let mut json = serde_json::to_value(TextStyle::default()).expect("serialize");
            let object = json.as_object_mut().expect("object");
            object.remove("strike");
            object.remove("list_format");
            json
        };
        legacy["list"] = serde_json::json!("bullet");
        let back: TextStyle = serde_json::from_value(legacy.clone()).expect("deserialize");
        assert_eq!(back.list, ListStyle::Bullet);
        assert_eq!(
            ListFormat::effective(back.list, back.list_format),
            Some(ListFormat::Dot)
        );
        // 写回去仍是字符串种类；没设格式的文档里这个字段是空值
        let written = serde_json::to_value(&back).expect("serialize");
        assert_eq!(written["list"], "bullet");
        assert_eq!(written["list_format"], serde_json::Value::Null);

        legacy["list"] = serde_json::json!("decimal");
        let back: TextStyle = serde_json::from_value(legacy).expect("deserialize");
        assert_eq!(back.list, ListStyle::Decimal);
        assert_eq!(
            ListFormat::effective(back.list, back.list_format),
            Some(ListFormat::Decimal)
        );
    }

    #[test]
    fn list_format_belongs_to_a_kind_and_falls_back_to_the_kind_default() {
        assert_eq!(ListFormat::Dot.kind(), ListStyle::Bullet);
        assert_eq!(ListFormat::Square.kind(), ListStyle::Bullet);
        assert_eq!(ListFormat::Cjk.kind(), ListStyle::Decimal);
        assert_eq!(ListFormat::default_for(ListStyle::None), None);
        assert_eq!(
            ListFormat::default_for(ListStyle::Bullet),
            Some(ListFormat::Dot)
        );
        assert_eq!(
            ListFormat::default_for(ListStyle::Decimal),
            Some(ListFormat::Decimal)
        );
        // 对得上的格式照用；没给或对不上按种类的默认格式；不成列表没有标记
        assert_eq!(
            ListFormat::effective(ListStyle::Bullet, Some(ListFormat::Circle)),
            Some(ListFormat::Circle)
        );
        assert_eq!(
            ListFormat::effective(ListStyle::Bullet, Some(ListFormat::LowerRoman)),
            Some(ListFormat::Dot)
        );
        assert_eq!(
            ListFormat::effective(ListStyle::Decimal, None),
            Some(ListFormat::Decimal)
        );
        assert_eq!(
            ListFormat::effective(ListStyle::None, Some(ListFormat::Dot)),
            None
        );
    }

    #[test]
    fn list_format_markers_follow_each_numbering_style() {
        assert_eq!(ListFormat::Dot.marker(1), "• ");
        assert_eq!(ListFormat::Circle.marker(3), "◦ ");
        assert_eq!(ListFormat::Square.marker(2), "▪ ");
        assert_eq!(ListFormat::Decimal.marker(12), "12. ");
        assert_eq!(ListFormat::DecimalParen.marker(3), "3) ");
        // 带圈数字 ①–⑳、㉑–㉟、㊱–㊿，之后退回 `1.`
        assert_eq!(ListFormat::DecimalCircle.marker(1), "① ");
        assert_eq!(ListFormat::DecimalCircle.marker(20), "⑳ ");
        assert_eq!(ListFormat::DecimalCircle.marker(21), "㉑ ");
        assert_eq!(ListFormat::DecimalCircle.marker(35), "㉟ ");
        assert_eq!(ListFormat::DecimalCircle.marker(36), "㊱ ");
        assert_eq!(ListFormat::DecimalCircle.marker(50), "㊿ ");
        assert_eq!(ListFormat::DecimalCircle.marker(51), "51. ");
        // 字母序号 a–z 之后是 aa、ab
        assert_eq!(ListFormat::LowerAlpha.marker(1), "a. ");
        assert_eq!(ListFormat::LowerAlpha.marker(26), "z. ");
        assert_eq!(ListFormat::LowerAlpha.marker(27), "aa. ");
        assert_eq!(ListFormat::LowerAlpha.marker(28), "ab. ");
        assert_eq!(ListFormat::LowerAlpha.marker(53), "ba. ");
        // 罗马数字
        assert_eq!(ListFormat::LowerRoman.marker(4), "iv. ");
        assert_eq!(ListFormat::LowerRoman.marker(9), "ix. ");
        assert_eq!(ListFormat::LowerRoman.marker(14), "xiv. ");
        assert_eq!(ListFormat::LowerRoman.marker(40), "xl. ");
        assert_eq!(ListFormat::LowerRoman.marker(90), "xc. ");
        assert_eq!(ListFormat::LowerRoman.marker(400), "cd. ");
        assert_eq!(ListFormat::LowerRoman.marker(3999), "mmmcmxcix. ");
        assert_eq!(ListFormat::LowerRoman.marker(4000), "4000. ");
        // 中文数字：自带顿号，后面不再补空格；「一十」只读「十」
        assert_eq!(ListFormat::Cjk.marker(1), "一、");
        assert_eq!(ListFormat::Cjk.marker(10), "十、");
        assert_eq!(ListFormat::Cjk.marker(11), "十一、");
        assert_eq!(ListFormat::Cjk.marker(20), "二十、");
        assert_eq!(ListFormat::Cjk.marker(101), "一百零一、");
        assert_eq!(ListFormat::Cjk.marker(110), "一百一十、");
        assert_eq!(ListFormat::Cjk.marker(1001), "一千零一、");
        assert_eq!(ListFormat::Cjk.marker(1010), "一千零一十、");
        assert_eq!(ListFormat::Cjk.marker(9999), "九千九百九十九、");
        assert_eq!(ListFormat::Cjk.marker(10000), "10000、");
    }

    #[test]
    fn element_roundtrips_through_json() {
        let connector = Element::Connector(ConnectorElement {
            base: ElementBase::new(10.0, 20.0, 30.0, 40.0),
            connector: ConnectorKind::Orthogonal,
            start: Endpoint::Port {
                element_id: "abc".to_string(),
                port: PortRef::Ratio {
                    point: Point { x: 0.5, y: 1.0 },
                },
            },
            end: Endpoint::Free {
                point: Point { x: 300.0, y: 400.0 },
            },
            waypoints: vec![Point { x: 150.0, y: 60.0 }],
            style: LineStyle::default(),
            text: None,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        });
        let json = serde_json::to_string(&connector).expect("serialize");
        assert!(json.contains(r#""kind":"port""#), "{json}");
        assert!(json.contains(r#""kind":"ratio""#), "{json}");
        let back: Element = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, connector);
    }

    #[test]
    fn text_style_with_strike_and_list_format_roundtrips_through_json() {
        // 文档整份以 JSON 落库：新字段原样写出去，再原样读回来
        let style = TextStyle {
            strike: true,
            list: ListStyle::Decimal,
            list_format: Some(ListFormat::LowerRoman),
            ..TextStyle::default()
        };
        let json = serde_json::to_string(&style).expect("serialize");
        assert!(json.contains(r#""strike":true"#), "{json}");
        assert!(json.contains(r#""list_format":"lower_roman"#), "{json}");
        let back: TextStyle = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, style);
    }

    /// 去掉对象里的几个字段，模拟这些字段出现之前存下的旧文档。
    fn without_fields(mut json: serde_json::Value, fields: &[&str]) -> serde_json::Value {
        let object = json.as_object_mut().expect("object");
        for field in fields {
            object.remove(*field);
        }
        json
    }

    /// 去掉嵌套一层（`inner`）里的几个字段。
    fn without_inner_fields(
        mut json: serde_json::Value,
        inner: &str,
        fields: &[&str],
    ) -> serde_json::Value {
        json[inner] = without_fields(json[inner].take(), fields);
        json
    }

    #[test]
    fn old_json_without_avoid_keeps_routing_around_obstacles() {
        let connector = ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Orthogonal,
            start: Endpoint::Free { point: Point::ZERO },
            end: Endpoint::Free {
                point: Point::new(100.0, 0.0),
            },
            waypoints: Vec::new(),
            style: LineStyle::default(),
            text: None,
            avoid: false,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        };
        let json = serde_json::to_value(&connector).expect("serialize");
        assert_eq!(json["avoid"], false);
        let old = without_fields(json, &["avoid"]);
        let back: ConnectorElement = serde_json::from_value(old).expect("deserialize");
        assert!(
            back.avoid,
            "旧文档的连接线没有 avoid 字段：按自动避障开着算"
        );
    }

    #[test]
    fn old_json_without_wrap_and_auto_fit_keeps_the_old_behaviour() {
        let text = TextProps::for_text_box("你好", TextStyle::default());
        assert!(text.wrap);
        assert_eq!(text.auto_fit, AutoFit::ResizeShape);
        assert_eq!(
            TextProps::new("", TextStyle::default()).auto_fit,
            AutoFit::None
        );

        let box_json = serde_json::to_value(TextElement {
            base: ElementBase::new(0.0, 0.0, 120.0, 40.0),
            text: TextProps {
                wrap: false,
                ..text.clone()
            },
            style: Default::default(),
        })
        .expect("serialize");
        let back: TextElement = serde_json::from_value(without_inner_fields(
            box_json,
            "text",
            &["wrap", "auto_fit"],
        ))
        .expect("deserialize");
        assert!(back.text.wrap, "旧文本框没有 wrap 字段：按自动换行算");
        assert_eq!(
            back.text.auto_fit,
            AutoFit::ResizeShape,
            "旧文本框的高度一直跟着内容走"
        );

        let shape_json = serde_json::to_value(ShapeElement {
            text: Some(TextProps {
                wrap: false,
                auto_fit: AutoFit::ResizeShape,
                ..text
            }),
            ..ShapeElement::new(0.0, 0.0, 100.0, 50.0, ShapeKind::Rectangle)
        })
        .expect("serialize");
        let back: ShapeElement = serde_json::from_value(without_inner_fields(
            shape_json,
            "text",
            &["wrap", "auto_fit"],
        ))
        .expect("deserialize");
        let shape_text = back.text.expect("带文字");
        assert!(shape_text.wrap);
        assert_eq!(shape_text.auto_fit, AutoFit::None, "图形的大小不随文字变");
    }

    #[test]
    fn image_element_roundtrips_through_json() {
        let image = Element::Image(ImageElement::new(
            ElementBase::new(10.0, 20.0, 300.0, 200.0),
            "asset-1",
            "image/png",
            600,
            400,
            "照片.png",
        ));
        let json = serde_json::to_value(&image).expect("serialize");
        assert_eq!(json["type"], "image");
        assert_eq!(json["asset_id"], "asset-1");
        assert_eq!(json["mime"], "image/png");
        assert_eq!(json["pixel_width"], 600);
        // 文档里只有引用：图片字节不进文档 JSON
        assert!(json.get("data").is_none(), "{json}");
        // 新插入的图片没有边框、没有阴影
        assert_eq!(json["style"]["stroke"]["width"], 0.0);
        assert_eq!(json["style"]["shadow"], serde_json::Value::Null);
        let back: Element = serde_json::from_value(json).expect("deserialize");
        assert_eq!(back, image);
        assert_eq!(back.base().width, 300.0);
    }

    #[test]
    fn image_json_without_name_still_reads() {
        // `name` 是后来加的字段：没有它的旧数据读回来是空串
        let mut json = serde_json::to_value(Element::Image(ImageElement::new(
            ElementBase::new(0.0, 0.0, 10.0, 10.0),
            "a",
            "image/png",
            10,
            10,
            "x.png",
        )))
        .expect("serialize");
        json.as_object_mut().expect("object").remove("name");
        let back: Element = serde_json::from_value(json).expect("deserialize");
        let Element::Image(image) = back else {
            panic!("应是图片");
        };
        assert_eq!(image.name, "");
    }

    #[test]
    fn documents_without_images_serialize_exactly_as_before() {
        // 加图片元素之前写下的文档：三种元素的 JSON 一个字节都不变，读回来也原样
        let page = Page {
            elements: vec![
                Element::Shape(ShapeElement::new(
                    0.0,
                    0.0,
                    100.0,
                    50.0,
                    ShapeKind::Rectangle,
                )),
                Element::Text(TextElement {
                    base: ElementBase::new(0.0, 60.0, 120.0, 40.0),
                    text: TextProps {
                        content: "你好".to_string(),
                        style: TextStyle::default(),
                        auto_fit: AutoFit::None,
                        wrap: true,
                    },
                    style: crate::engine::model::TextBoxStyle::default(),
                }),
                Element::Connector(ConnectorElement {
                    base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
                    connector: ConnectorKind::Straight,
                    start: Endpoint::Free { point: Point::ZERO },
                    end: Endpoint::Free {
                        point: Point { x: 50.0, y: 50.0 },
                    },
                    waypoints: Vec::new(),
                    style: LineStyle::default(),
                    text: None,
                    avoid: true,
                    added: None,
                    lane_divider: None,
                    topic_relation: None,
                    detached_dirs: None,
                    parallel: None,
                    flow_animation: None,
                    samples: Vec::new(),
                }),
            ],
            ..Page::new("页面-1", PageSize::A4_LANDSCAPE)
        };
        let json = serde_json::to_string(&page.elements).expect("serialize");
        assert_eq!(json.matches(r#""type":"shape""#).count(), 1);
        assert_eq!(json.matches(r#""type":"text""#).count(), 1);
        assert_eq!(json.matches(r#""type":"connector""#).count(), 1);
        assert!(!json.contains("image"), "{json}");
        assert!(!json.contains("asset_id"), "{json}");
        let back: Vec<Element> = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, page.elements);
        assert_eq!(serde_json::to_string(&back).expect("serialize"), json);
    }

    /// 一份带图层的文档：两个图层，元素分别在默认层、图层 a、图层 b 里。
    fn layered_document() -> Document {
        let mut doc = Document::new("带图层", PageSize::A4_LANDSCAPE);
        let page = &mut doc.pages[0];
        page.layers = vec![
            Layer {
                printable: None,
                id: "a".to_string(),
                name: "注释".to_string(),
                visible: true,
                locked: false,
            },
            Layer {
                printable: None,
                id: "b".to_string(),
                name: "底图".to_string(),
                visible: false,
                locked: true,
            },
        ];
        page.default_layer = DefaultLayer {
            printable: None,
            visible: true,
            locked: true,
        };
        page.active_layer = Some("a".to_string());
        for layer in [None, Some("a"), Some("b")] {
            let mut shape = ShapeElement::new(0.0, 0.0, 10.0, 10.0, ShapeKind::Rectangle);
            shape.base.layer_id = layer.map(str::to_string);
            page.elements.push(Element::Shape(shape));
        }
        doc
    }

    #[test]
    fn layers_roundtrip_through_json() {
        let doc = layered_document();
        let json = serde_json::to_string(&doc).expect("serialize");
        assert!(json.contains(r#""layer_id":"a""#), "{json}");
        assert!(json.contains(r#""layer_id":null"#), "{json}");
        assert!(json.contains(r#""active_layer":"a""#), "{json}");
        let back: Document = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, doc);
    }

    #[test]
    fn old_json_without_background_image_loads_without_one() {
        let page: Page = serde_json::from_str(
            r#"{"id":"p1","name":"页面-1","size":{"width":842,"height":595},"elements":[]}"#,
        )
        .expect("缺 background_image 的旧文档");
        assert!(page.background_image.is_none());
        // 有背景图时整份往返
        let page = Page {
            background_image: Some(BackgroundImage {
                asset_id: "a1".to_string(),
                fit: BackgroundFit::Center,
                width: 100.0,
                height: 80.0,
            }),
            ..Page::new("页面-1", PageSize::A4_LANDSCAPE)
        };
        let json = serde_json::to_string(&page).expect("serialize");
        let back: Page = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back.background_image, page.background_image);
    }

    #[test]
    fn old_json_without_sections_and_section_id_loads_with_none() {
        let page: Page = serde_json::from_str(
            r#"{"id":"p1","name":"页面-1","size":{"width":842,"height":595},"elements":[]}"#,
        )
        .expect("缺 section_id 的旧页面");
        assert_eq!(page.section_id, None);
        let json = serde_json::to_string(&page).expect("serialize");
        assert!(!json.contains("section_id"), "未分节时不写这个键：{json}");
        let doc: Document =
            serde_json::from_str(r#"{"id":"d1","title":"文档","pages":[],"active_page":0}"#)
                .expect("缺 sections 的旧文档");
        assert!(doc.sections.is_empty());
        let json = serde_json::to_string(&doc).expect("serialize");
        assert!(!json.contains("sections"), "没有分节时不写这个键：{json}");
        // 有分节时整份往返
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.section_id = Some("s1".to_string());
        let mut doc = Document::new("文档", PageSize::A4_LANDSCAPE);
        doc.pages = vec![page];
        doc.sections.push(DocumentSection {
            id: "s1".to_string(),
            name: "第一节".to_string(),
        });
        let back: Document = serde_json::from_str(&serde_json::to_string(&doc).expect("serialize"))
            .expect("deserialize");
        assert_eq!(back.sections, doc.sections);
        assert_eq!(back.pages[0].section_id.as_deref(), Some("s1"));
    }

    #[test]
    fn old_json_without_collapsed_groups_steps_and_link_actions_loads_empty() {
        let page: Page = serde_json::from_str(
            r#"{"id":"p1","name":"页面-1","size":{"width":842,"height":595},"elements":[]}"#,
        )
        .expect("缺折叠组 / 分步的旧页面");
        assert!(page.collapsed_groups.is_empty());
        assert!(page.steps.is_empty());
        assert!(page.nested_groups.is_empty());
        let json = serde_json::to_string(&page).expect("serialize");
        assert!(!json.contains("collapsed_groups"));
        assert!(!json.contains("steps"));
        assert!(!json.contains("nested_groups"));
        let link: ElementLink =
            serde_json::from_str(r#"{"url":"https://example.com"}"#).expect("旧链接");
        assert_eq!(link.actions, None);
        // 有值时整份往返
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.collapsed_groups.push(CollapsedGroup {
            group_id: "g1".to_string(),
            bounds: crate::engine::geom::Bounds::from_rect(10.0, 20.0, 100.0, 50.0),
        });
        page.steps.push(PageStep {
            ids: vec!["e1".to_string(), "e2".to_string()],
        });
        page.nested_groups.push(NestedGroup {
            group: "table1".to_string(),
            parent: "g1".to_string(),
        });
        let back: Page =
            serde_json::from_str(&serde_json::to_string(&page).expect("serialize")).expect("back");
        assert_eq!(back.collapsed_groups, page.collapsed_groups);
        assert_eq!(back.steps, page.steps);
        assert_eq!(back.nested_groups, page.nested_groups);
        let link = ElementLink {
            url: String::new(),
            links: None,
            link_click: None,
            actions: Some(vec![LinkAction::CollapseGroup {
                group: "g1".to_string(),
                collapsed: true,
            }]),
        };
        let back: ElementLink =
            serde_json::from_str(&serde_json::to_string(&link).expect("serialize")).expect("back");
        assert_eq!(back, link);
    }

    #[test]
    fn old_json_without_style_rules_loads_with_none_and_none_is_not_written() {
        use crate::engine::style_rules::{RuleOperator, RuleStyle, StyleRule};
        let page: Page = serde_json::from_str(
            r#"{"id":"p1","name":"页面-1","size":{"width":842,"height":595},"elements":[]}"#,
        )
        .expect("缺 style_rules 的旧文档");
        assert_eq!(page.style_rules, None);
        let json = serde_json::to_string(&page).expect("serialize");
        assert!(
            !json.contains("style_rules"),
            "没有规则时不写这个键：{json}"
        );
        // 有规则时整份往返；规则里没设的样式项不写
        let page = Page {
            style_rules: Some(vec![StyleRule {
                field: "load".into(),
                op: RuleOperator::Greater,
                value: "80".into(),
                style: RuleStyle {
                    fill: Some("#d32f2f".into()),
                    ..Default::default()
                },
                scale: None,
            }]),
            ..page
        };
        let json = serde_json::to_string(&page).expect("serialize");
        assert!(
            !json.contains("\"line\"") && !json.contains("\"bold\""),
            "{json}"
        );
        let back: Page = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back.style_rules, page.style_rules);
        // 缺 value / style / scale 的写法读得回来：各自按没有算
        let loose: StyleRule =
            serde_json::from_str(r#"{"field":"a","op":"not_empty"}"#).expect("缺省字段");
        assert!(
            loose.value.is_empty() && loose.style == RuleStyle::default() && loose.scale.is_none()
        );
    }

    #[test]
    fn old_json_without_layer_fields_loads_with_everything_in_the_default_layer() {
        // 旧文档没有图层：页面不带 layers / default_layer / active_layer，元素不带 layer_id
        let mut json = serde_json::to_value(layered_document()).expect("serialize");
        let page = json["pages"][0].as_object_mut().expect("page");
        for key in ["layers", "default_layer", "active_layer"] {
            page.remove(key);
        }
        for element in page["elements"].as_array_mut().expect("elements") {
            element["base"]
                .as_object_mut()
                .expect("base")
                .remove("layer_id");
        }
        let back: Document = serde_json::from_value(json).expect("deserialize");
        let page = &back.pages[0];
        assert!(page.layers.is_empty(), "旧文档没有图层");
        assert_eq!(page.default_layer, DefaultLayer::default());
        assert_eq!(page.active_layer, None);
        assert!(page
            .elements
            .iter()
            .all(|element| element.base().layer_id.is_none()));
        // 读进来再写出去、再读回来，还是同一份：加字段不改旧文档的内容
        let again: Document =
            serde_json::from_value(serde_json::to_value(&back).expect("serialize"))
                .expect("deserialize");
        assert_eq!(again, back);
    }

    #[test]
    fn old_json_without_protection_defaults_to_unprotected_and_empty_is_not_written() {
        // 没设保护的元素：写出去的 JSON 里没有 protection（与加这个字段之前的文档一字不差）
        let element = Element::Shape(ShapeElement::new(
            0.0,
            0.0,
            100.0,
            50.0,
            ShapeKind::Rectangle,
        ));
        let json = serde_json::to_value(&element).expect("serialize");
        assert!(json["base"].get("protection").is_none(), "{json}");
        // 模拟保护清单出现之前存下的旧文档：base 里没有这个字段
        let mut old = json.clone();
        old["base"]
            .as_object_mut()
            .expect("base 是对象")
            .remove("protection");
        let back: Element = serde_json::from_value(old).expect("旧文档读得回来");
        assert_eq!(back.base().protection, Protection::default());
        assert!(back.base().protection.is_empty(), "旧文档默认全不保护");
        for aspect in crate::engine::protection::ProtectionAspect::ALL {
            assert!(!back.base().protects(aspect));
        }
        // 逐项缺省：只写了一部分的保护对象读进来，没写的按关
        let partial: Protection =
            serde_json::from_value(serde_json::json!({ "width": true })).expect("缺字段按关");
        assert!(partial.width && !partial.is_empty());
        assert!(!partial.height && !partial.theme);
    }

    #[test]
    fn protection_roundtrips_through_json_on_every_kind() {
        let everything = Protection {
            width: true,
            height: true,
            aspect: true,
            x: true,
            y: true,
            rotation: true,
            start: true,
            end: true,
            ungroup: true,
            text: true,
            select: true,
            delete: true,
            connect: true,
            style: true,
            group_style: true,
            group_fill: true,
            theme: true,
            edge_pick: true,
        };
        for element in [
            Element::Shape(ShapeElement::new(
                0.0,
                0.0,
                100.0,
                50.0,
                ShapeKind::Rectangle,
            )),
            Element::Text(TextElement {
                base: ElementBase::new(0.0, 0.0, 120.0, 40.0),
                text: TextProps::new("你好", TextStyle::default()),
                style: TextBoxStyle::default(),
            }),
            Element::Connector(ConnectorElement {
                base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
                connector: ConnectorKind::Straight,
                start: Endpoint::Free { point: Point::ZERO },
                end: Endpoint::Free {
                    point: Point::new(10.0, 0.0),
                },
                waypoints: Vec::new(),
                style: LineStyle::default(),
                text: None,
                avoid: true,
                added: None,
                lane_divider: None,
                topic_relation: None,
                detached_dirs: None,
                parallel: None,
                flow_animation: None,
                samples: Vec::new(),
            }),
        ] {
            let mut element = element;
            match &mut element {
                Element::Shape(shape) => shape.base.protection = everything,
                Element::Text(text) => text.base.protection = everything,
                Element::Connector(connector) => connector.base.protection = everything,
                Element::Image(image) => image.base.protection = everything,
            }
            let json = serde_json::to_value(&element).expect("serialize");
            assert_eq!(json["base"]["protection"]["edge_pick"], true);
            assert_eq!(json["base"]["protection"]["group_fill"], true);
            let back: Element = serde_json::from_value(json).expect("deserialize");
            assert_eq!(back.base().protection, everything);
            assert_eq!(back, element);
        }
    }
    // ---- 跳线样式 ----

    #[test]
    fn line_jump_style_round_trips_through_json_and_the_database_names() {
        for (style, name) in [(LineJumpStyle::Arc, "arc"), (LineJumpStyle::Gap, "gap")] {
            // 文档里的写法、库里的写法与命令契约是同一个名字
            assert_eq!(serde_json::to_value(style).expect("serialize"), name);
            assert_eq!(style.as_str(), name);
            assert_eq!(LineJumpStyle::parse(name), Some(style));
        }
        assert_eq!(LineJumpStyle::parse("bogus"), None);
    }

    #[test]
    fn old_page_without_line_jump_reads_back_as_none() {
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.line_jump = Some(LineJumpStyle::Gap);
        let json = serde_json::to_value(&page).expect("serialize");
        assert_eq!(json["line_jump"], "gap");
        let back = without_fields(json, &["line_jump"]);
        let page: Page = serde_json::from_value(back).expect("deserialize");
        assert_eq!(page.line_jump, None, "旧页面没有 line_jump 字段：按不画算");
        assert_eq!(Page::new("新页面", PageSize::A4_LANDSCAPE).line_jump, None);
    }

    #[test]
    fn old_document_json_without_theme_reads_as_no_theme() {
        // 旧文档没有 theme 字段：读进来是「没套过主题」
        let json = serde_json::to_value(Document::new("旧文档", PageSize::A4_LANDSCAPE))
            .expect("serialize");
        let back: Document =
            serde_json::from_value(without_fields(json, &["theme"])).expect("旧文档要能读");
        assert_eq!(back.theme, None);
        // 带主题的文档往返不丢：主题标识与方案下标都在
        let mut doc = Document::new("新文档", PageSize::A4_LANDSCAPE);
        doc.theme = Some(AppliedTheme {
            id: "business".to_string(),
            scheme: 1,
        });
        let back: Document = serde_json::from_str(&serde_json::to_string(&doc).expect("serialize"))
            .expect("deserialize");
        assert_eq!(
            back.theme
                .as_ref()
                .map(|theme| (theme.id.as_str(), theme.scheme)),
            Some(("business", 1))
        );
        // 主题记录里缺方案下标（旧数据）：按第 0 组
        let theme: AppliedTheme = serde_json::from_str(r#"{"id":"warm"}"#).expect("缺 scheme");
        assert_eq!(theme.scheme, 0);
    }

    // ---- 阴影与填充的种类扩展（内阴影 / 透视阴影、图案 / 纹理填充）----

    #[test]
    fn old_json_without_the_shadow_kind_reads_as_an_outer_shadow() {
        // 旧文档的阴影没有 shadow_kind 字段：读进来是向外投影
        let old = serde_json::json!({
            "color": "#000000", "opacity": 0.3, "blur": 6.0, "offset_x": 3.0, "offset_y": 3.0
        });
        let back: Shadow = serde_json::from_value(old).expect("deserialize shadow");
        assert_eq!(back, Shadow::default());
        assert_eq!(back.shadow_kind, ShadowKind::Outer);
        // 新种类原样写出去、再原样读回来
        for kind in [ShadowKind::Inner, ShadowKind::Perspective] {
            let shadow = Shadow {
                shadow_kind: kind,
                ..Shadow::default()
            };
            let json = serde_json::to_value(&shadow).expect("serialize");
            assert_eq!(
                json["shadow_kind"],
                serde_json::to_value(kind).expect("kind")
            );
            let back: Shadow = serde_json::from_value(json).expect("deserialize");
            assert_eq!(back, shadow);
        }
        for (kind, name) in [
            (ShadowKind::Outer, "outer"),
            (ShadowKind::Inner, "inner"),
            (ShadowKind::Perspective, "perspective"),
        ] {
            assert_eq!(serde_json::to_value(kind).expect("kind"), name);
        }
    }

    #[test]
    fn shadow_patch_keeps_its_own_tag_next_to_the_shadow_kind() {
        // 阴影补丁拿 `kind` 当「去掉 / 设为」的标签，阴影自己的种类叫 `shadow_kind`：写出去不重名
        use super::super::dto::ShadowPatch;
        let set = ShadowPatch::Set(Shadow {
            shadow_kind: ShadowKind::Inner,
            ..Shadow::default()
        });
        let json = serde_json::to_string(&set).expect("serialize");
        assert!(json.contains(r#""kind":"set""#), "{json}");
        assert!(json.contains(r#""shadow_kind":"inner""#), "{json}");
        assert_eq!(
            json.matches(r#""kind":"#).count(),
            1,
            "只有一个 kind：{json}"
        );
        let back: ShadowPatch = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, set);
        // 不带种类的旧请求：设为的就是向外投影
        let old: ShadowPatch = serde_json::from_str(
            r##"{"kind":"set","color":"#000000","opacity":0.3,"blur":6.0,"offset_x":3.0,"offset_y":3.0}"##,
        )
        .expect("deserialize");
        assert_eq!(
            old,
            ShadowPatch::Set(Shadow {
                shadow_kind: ShadowKind::Outer,
                size: None,
                ..Shadow::default()
            })
        );
        let ShadowPatch::Set(old_shadow) = old else {
            panic!("应是设为");
        };
        assert_eq!(old_shadow.shadow_kind, ShadowKind::Outer);
    }

    #[test]
    fn pattern_and_texture_fills_roundtrip_and_old_fills_have_no_tile() {
        // 旧文档的填充没有 tile 字段：无填充 / 单色 / 渐变照常读得进来，单元数据是空的
        for (kind, json) in [
            (
                FillKind::None,
                serde_json::json!({ "kind": "none", "color": null, "opacity": 1.0, "gradient": null }),
            ),
            (
                FillKind::Solid,
                serde_json::json!({ "kind": "solid", "color": "#ffffff", "opacity": 1.0, "gradient": null }),
            ),
            (
                FillKind::Gradient,
                serde_json::json!({ "kind": "gradient", "color": "#ffffff", "opacity": 1.0,
                    "gradient": { "to": "#000000", "angle": 0.0 } }),
            ),
        ] {
            let back: Fill = serde_json::from_value(json.clone()).expect("deserialize");
            assert_eq!(back.kind, kind);
            assert!(back.tile.is_none(), "{}", json["kind"]);
            assert!(!back.is_tiled());
        }
        let pattern = Fill::pattern(TileStyle::Brick, "#191919", "#ffffff");
        let json = serde_json::to_value(&pattern).expect("serialize");
        assert_eq!(json["kind"], "pattern");
        assert_eq!(json["color"], "#191919", "前景色仍在 color 上");
        assert_eq!(json["tile"]["style"], "brick");
        assert_eq!(json["tile"]["background"], "#ffffff");
        assert_eq!(json["gradient"], serde_json::Value::Null);
        let back: Fill = serde_json::from_value(json).expect("deserialize");
        assert_eq!(back, pattern);
        assert_eq!(back.tile_style(), Some(TileStyle::Brick));
        assert_eq!(back.flat_color(), Some("#191919"));

        let texture = Fill::texture(TileStyle::Weave, "#515a6e", "#f4f4f4");
        let json = serde_json::to_value(&texture).expect("serialize");
        assert_eq!(json["kind"], "texture");
        assert_eq!(json["tile"]["style"], "weave");
        assert_eq!(
            serde_json::from_value::<Fill>(json).expect("deserialize"),
            texture
        );
        assert_eq!(texture.tile_style(), Some(TileStyle::Weave));

        // 单色 / 渐变 / 无填充不带单元数据
        for plain in [
            Fill::none(),
            Fill::solid("#ffffff"),
            Fill::gradient("#ffffff", "#0b5ed7", 90.0),
        ] {
            assert_eq!(plain.tile, None);
            assert_eq!(plain.tile_style(), None);
        }
    }

    #[test]
    fn a_tile_style_outside_the_fill_family_falls_back_to_the_family_default() {
        assert_eq!(TileStyle::Brick.family(), FillKind::Pattern);
        assert_eq!(TileStyle::Honeycomb.family(), FillKind::Texture);
        assert_eq!(
            TileStyle::default_for(FillKind::Pattern),
            TileStyle::Diagonal
        );
        assert_eq!(TileStyle::default_for(FillKind::Texture), TileStyle::Weave);
        // 对得上族的样式照用
        assert_eq!(
            TileStyle::effective(FillKind::Pattern, TileStyle::Dots),
            TileStyle::Dots
        );
        assert_eq!(
            TileStyle::effective(FillKind::Texture, TileStyle::Grain),
            TileStyle::Grain
        );
        // 对不上族：按种类的默认样式（构造函数就把这事办了）
        assert_eq!(
            TileStyle::effective(FillKind::Texture, TileStyle::Dots),
            TileStyle::Weave
        );
        assert_eq!(
            TileStyle::effective(FillKind::Pattern, TileStyle::Grain),
            TileStyle::Diagonal
        );
        let mixed = Fill::pattern(TileStyle::Grain, "#191919", "#ffffff");
        assert_eq!(mixed.tile_style(), Some(TileStyle::Diagonal));
        // 手写的文档里样式与种类对不上：渲染按种类的默认样式
        let hand_written: Fill = serde_json::from_value(serde_json::json!({
            "kind": "texture", "color": "#191919", "opacity": 1.0,
            "gradient": null, "tile": { "style": "brick", "background": "#ffffff" }
        }))
        .expect("deserialize");
        assert_eq!(hand_written.tile_style(), Some(TileStyle::Weave));
        // 图案 / 纹理缺了单元数据：没有可画的样式（渲染退回单色）
        let missing: Fill = serde_json::from_value(serde_json::json!({
            "kind": "pattern", "color": "#191919", "opacity": 1.0, "gradient": null
        }))
        .expect("deserialize");
        assert!(missing.is_tiled());
        assert_eq!(missing.tile_style(), None);
    }

    #[test]
    fn old_json_without_link_and_note_loads_and_empty_values_are_not_written() {
        // 没有链接 / 注释的元素：写出去的 JSON 里没有这两个字段，与加它们之前的文档一字不差
        let element = Element::Shape(ShapeElement::new(
            0.0,
            0.0,
            100.0,
            50.0,
            ShapeKind::Rectangle,
        ));
        let json = serde_json::to_value(&element).expect("serialize");
        assert!(json["base"].get("link").is_none(), "{json}");
        assert!(json["base"].get("note").is_none(), "{json}");
        // 模拟这两个字段出现之前存下的旧文档：base 里没有它们
        let mut old = json.clone();
        let base = old["base"].as_object_mut().expect("base 是对象");
        base.remove("link");
        base.remove("note");
        let back: Element = serde_json::from_value(old).expect("旧文档读得回来");
        assert_eq!(back.base().link, None);
        assert_eq!(back.base().note, None);
        // 设上去之后写出来、读回来原样；清掉之后又不再写这两个字段
        let mut linked = element.clone();
        let linked_base = crate::engine::protection::base_mut(&mut linked);
        linked_base.link.replace(ElementLink {
            link_click: None,
            links: None,
            url: "https://example.com/a?b=1".to_string(),
            actions: None,
        });
        linked_base.note.replace("先看需求文档".to_string());
        let json = serde_json::to_value(&linked).expect("serialize");
        assert_eq!(json["base"]["link"]["url"], "https://example.com/a?b=1");
        assert_eq!(json["base"]["note"], "先看需求文档");
        let back: Element = serde_json::from_value(json).expect("deserialize");
        assert_eq!(back, linked);
        let mut cleared = back;
        let cleared_base = crate::engine::protection::base_mut(&mut cleared);
        cleared_base.link = None;
        cleared_base.note = Some(String::new());
        let json = serde_json::to_value(&cleared).expect("serialize");
        assert!(json["base"].get("link").is_none(), "{json}");
        // 空注释不是「没设」：命令层负责把空白注释写成 None，模型本身原样保存
        assert_eq!(json["base"]["note"], "");
    }

    #[test]
    fn old_json_without_tooltip_loads_with_none_and_none_is_not_written() {
        let element = Element::Shape(ShapeElement::new(
            0.0,
            0.0,
            100.0,
            50.0,
            ShapeKind::Rectangle,
        ));
        let json = serde_json::to_value(&element).expect("serialize");
        assert!(json["base"].get("tooltip").is_none(), "{json}");
        // 字段出现之前存下的文档：base 里没有它
        let mut old = json.clone();
        old["base"]
            .as_object_mut()
            .expect("base 是对象")
            .remove("tooltip");
        let back: Element = serde_json::from_value(old).expect("旧文档读得回来");
        assert_eq!(back.base().tooltip, None);
        // 设上去原样往返；清掉之后又不再写这个字段
        let mut tipped = element.clone();
        crate::engine::protection::base_mut(&mut tipped)
            .tooltip
            .replace("这是服务器".to_string());
        let json = serde_json::to_value(&tipped).expect("serialize");
        assert_eq!(json["base"]["tooltip"], "这是服务器");
        let mut back: Element = serde_json::from_value(json).expect("deserialize");
        assert_eq!(back, tipped);
        crate::engine::protection::base_mut(&mut back).tooltip = None;
        let json = serde_json::to_value(&back).expect("serialize");
        assert!(json["base"].get("tooltip").is_none(), "{json}");
    }

    #[test]
    fn old_json_without_image_crop_loads_without_one_and_none_is_not_written() {
        let element = Element::Image(ImageElement::new(
            ElementBase::new(0.0, 0.0, 120.0, 80.0),
            "asset1",
            "image/png",
            240,
            160,
            "a.png",
        ));
        let json = serde_json::to_value(&element).expect("serialize");
        assert!(json.get("crop").is_none(), "没裁剪时不写 crop：{json}");
        // 字段出现之前存下的图片：整张图
        let mut old = json.clone();
        old.as_object_mut().expect("图片是对象").remove("crop");
        let back: Element = serde_json::from_value(old).expect("旧文档读得回来");
        assert_eq!(back.base().width, 120.0);
        let Element::Image(image) = &back else {
            panic!("还是图片")
        };
        assert_eq!(image.crop, None);
        // 设上去原样往返；清掉之后又不再写这个字段
        let mut cropped = element.clone();
        if let Element::Image(image) = &mut cropped {
            image.crop = Some(CropRect {
                x: 0.25,
                y: 0.0,
                width: 0.5,
                height: 1.0,
            });
        }
        let json = serde_json::to_value(&cropped).expect("serialize");
        assert_eq!(json["crop"]["x"], 0.25);
        let mut back: Element = serde_json::from_value(json).expect("deserialize");
        assert_eq!(back, cropped);
        if let Element::Image(image) = &mut back {
            image.crop = None;
        }
        let json = serde_json::to_value(&back).expect("serialize");
        assert!(json.get("crop").is_none(), "{json}");
    }

    #[test]
    fn crop_rect_clamps_to_unit_square_keeps_a_minimum_and_drops_full_or_bad_rects() {
        // 整张图、越界、坏数据都当作没有裁剪
        assert_eq!(CropRect::FULL.sanitized(), None);
        assert_eq!(
            CropRect {
                x: -0.5,
                y: -1.0,
                width: 2.0,
                height: 2.0
            }
            .sanitized(),
            None,
            "出界的整张图归一之后就是整张"
        );
        assert_eq!(
            CropRect {
                x: f64::NAN,
                y: 0.0,
                width: 0.5,
                height: 0.5
            }
            .sanitized(),
            None
        );
        // 越界的边收回来
        assert_eq!(
            CropRect {
                x: 0.2,
                y: 0.1,
                width: 1.5,
                height: 2.0
            }
            .sanitized(),
            Some(CropRect {
                x: 0.2,
                y: 0.1,
                width: 0.8,
                height: 0.9
            })
        );
        // 太小（负数也算）撑到最小边长，贴着右下角时往左 / 往上撑
        let close = |rect: CropRect, want: CropRect| {
            let near = |a: f64, b: f64| (a - b).abs() < 1e-9;
            near(rect.x, want.x)
                && near(rect.y, want.y)
                && near(rect.width, want.width)
                && near(rect.height, want.height)
        };
        let thin = CropRect {
            x: 0.5,
            y: 0.5,
            width: 0.001,
            height: 0.0,
        }
        .sanitized()
        .unwrap();
        assert!(close(
            thin,
            CropRect {
                x: 0.5,
                y: 0.5,
                width: CropRect::MIN,
                height: CropRect::MIN
            }
        ));
        let corner = CropRect {
            x: 0.995,
            y: 0.995,
            width: 0.0,
            height: 0.0,
        }
        .sanitized()
        .unwrap();
        assert!(close(
            corner,
            CropRect {
                x: 1.0 - CropRect::MIN,
                y: 1.0 - CropRect::MIN,
                width: CropRect::MIN,
                height: CropRect::MIN
            }
        ));
    }
}
