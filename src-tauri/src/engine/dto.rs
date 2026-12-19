//! 命令契约（DTO）：Tauri 命令与浏览器联调桥共用的入参 / 返回类型。
//! 每个类型都导出 TS 绑定；字段改名等于同时改两端契约。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::geom::handles::{Handle, SelectionGeometry};
use super::geom::{Bounds, Point};
use super::model::{
    Arrowhead, ConnectorKind, DashStyle, Endpoint, Fill, ListStyle, Script, Shadow, ShapeKind,
    TextAlign, TextStyle, VAlign,
};
use super::ops::{Alignment, DistributeAxis, Reorder};
use super::render::RenderItem;
use super::snap::GuideLine;

/// `doc_new` 入参。`template` 暂只支持 `blank`（空白 A4 横向）。
#[derive(Debug, Clone, PartialEq, Default, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/NewDocRequest.ts")]
pub struct NewDocRequest {
    pub template: Option<String>,
    pub title: Option<String>,
}

/// 文档摘要：给标题栏、页面标签栏、撤销重做按钮用的轻量信息。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DocSummary.ts")]
pub struct DocSummary {
    pub id: String,
    pub title: String,
    pub page_count: u32,
    pub active_page: u32,
    pub can_undo: bool,
    pub can_redo: bool,
    pub dirty: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PageSummary.ts")]
pub struct PageSummary {
    pub id: String,
    pub name: String,
    pub index: u32,
    pub width: f64,
    pub height: f64,
    /// 背景色（十六进制）；`None` 是纸面白。
    pub background: Option<String>,
    /// 自动扩展：内容伸出页面时把页面撑大。
    pub auto_expand: bool,
}

/// 场景快照 = 命令的统一返回值：每个编辑命令都返回它，前端照着画即可。
/// 内容是当前页全量渲染项、选择框、手势期间的橡皮筋与参考线。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SceneDto.ts")]
pub struct SceneDto {
    pub doc: DocSummary,
    pub page: PageSummary,
    pub items: Vec<RenderItem>,
    /// 当前选择集的选中框（单元素随元素旋转，多元素取包围盒）。空选区为 `None`。
    pub selection: Option<SelectionBox>,
    /// 框选拉出的橡皮筋矩形（文档坐标）；非框选手势为 `None`。
    pub marquee: Option<Bounds>,
    /// 吸附命中的参考线（拖动期间）。
    pub guides: Vec<GuideLine>,
    /// 全部页面（状态栏的页面标签）。
    pub pages: Vec<PageSummary>,
    /// 唯一选中的元素的四向胶点（文档坐标）；前端画 ✕ 标记、从胶点拉连接线。
    pub glue_points: Vec<Point>,
    /// 唯一选中的连接线的拐点（文档坐标）；前端画拐点手柄。
    pub waypoints: Vec<Point>,
    /// 新文字的默认样式：选中元素还没有文字时，功能区的字体 / 字号按它显示。
    pub text_defaults: TextStyle,
    /// 页面上全部内容的呈现外接框（文档坐标）；空页为 `None`。视图选项卡的「分页符」按它画。
    #[serde(default)]
    pub content_bounds: Option<Bounds>,
}

/// 选择集的可视化：几何给前端画虚线框与手柄，`ids` 标明作用对象。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SelectionBox.ts")]
pub struct SelectionBox {
    pub ids: Vec<String>,
    pub geometry: SelectionGeometry,
    /// 选区能不能拖手柄缩放：选中有锁定的元素、或只有连接线时为假（前端不画缩放手柄）。
    pub resizable: bool,
}

/// `element_insert` 入参：在页面坐标 (x, y) 插入一个给定尺寸的基础图形。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/InsertShapeRequest.ts"
)]
pub struct InsertShapeRequest {
    pub shape: ShapeKind,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// 视口缩放（选中框手柄间距按屏幕像素保持恒定）。
    pub zoom: f64,
    /// 当前可视区（页面坐标）。给了它，落点与已有元素重叠时就只在可视区里找空位，
    /// 新图形一定出现在用户看得见的地方；不给就不受限制。
    #[serde(default)]
    pub within: Option<Bounds>,
    /// 插入符号包里的符号时给 `包/符号`；内置形状为 `None`。
    #[serde(default)]
    pub stencil: Option<String>,
}

/// 指针拾取入参：命中最上层元素；`additive` = Shift 加选（再点一次取消）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PickRequest.ts")]
pub struct PickRequest {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
    pub additive: bool,
}

/// 框选入参。`mode` 决定「完全包住」还是「碰到即选」。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/MarqueeRequest.ts")]
pub struct MarqueeRequest {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub contains: bool,
    /// 视口缩放。
    pub zoom: f64,
}

/// 手势种类（`gesture_begin`）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/GestureKind.ts")]
pub enum GestureKind {
    Move,
    Resize {
        handle: Handle,
    },
    Rotate,
    Marquee,
    /// 新拉一条连接线：`start` 固定（胶点或自由点），终点跟指针。
    Connect {
        start: Endpoint,
    },
    /// 拖已有连接线的一端（`start_side` 为真是起点端），另一端不动。
    Endpoint {
        connector: String,
        #[serde(default)]
        start_side: bool,
    },
    /// 拖连接线的拐点：`index` 为空表示在按下处新增一个拐点。
    Bend {
        connector: String,
        index: Option<u32>,
    },
}

/// `gesture_begin` 入参。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/GestureBeginRequest.ts"
)]
pub struct GestureBeginRequest {
    pub kind: GestureKind,
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
    /// 拖动复制：按住 Ctrl / Cmd 在元素上拖动时为真——把选中的元素原地复制一份，拖的是副本。
    #[serde(default)]
    #[ts(optional)]
    pub copy: Option<bool>,
}

/// `gesture_update` / `gesture_end` 入参。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/GesturePoint.ts")]
pub struct GesturePoint {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
    /// 移动时锁住轴向（只走横 / 竖）；旋转时按 15° 步进。
    #[serde(default)]
    pub shift: bool,
    /// 拖手柄时以元素中心为锚点缩放（两端一起伸缩）；移动时临时关闭吸附。
    #[serde(default)]
    #[ts(optional)]
    pub alt: Option<bool>,
    /// 这一帧要不要吸附：关掉了参考线显示、或按住修饰键临时关闭吸附时为假；不传就是吸附。
    #[serde(default)]
    #[ts(optional)]
    pub snap: Option<bool>,
}

/// `scene_get` / `undo` / `redo` 的入参：视口缩放（选中框手柄的间距按屏幕像素保持恒定）。
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SceneRequest.ts")]
pub struct SceneRequest {
    pub zoom: f64,
}

/// `selection_set` 入参。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SelectionSetRequest.ts"
)]
pub struct SelectionSetRequest {
    pub ids: Vec<String>,
    pub zoom: f64,
}

/// `element_delete` 入参。
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DeleteRequest.ts")]
pub struct DeleteRequest {
    pub zoom: f64,
}

/// `text_insert` 入参：插入一个文本框（内容随后双击编辑）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/TextInsertRequest.ts"
)]
pub struct TextInsertRequest {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub zoom: f64,
}

/// 排列类操作（`arrange`）：对当前选择集的一次性修改，每种各落一步撤销（微调连续合并）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ArrangeAction.ts")]
pub enum ArrangeAction {
    /// 方向键微调（文档单位）。
    Nudge {
        dx: f64,
        dy: f64,
    },
    /// 调整层级。
    Reorder {
        order: Reorder,
    },
    /// 翻转：`horizontal` 为真左右翻，否则上下翻。
    Flip {
        horizontal: bool,
    },
    /// 绕选区中心旋转给定角度（度，顺时针为正）。
    Rotate {
        degrees: f64,
    },
    Lock,
    Unlock,
    Group,
    Ungroup,
    /// 对齐到选择集包围盒。
    Align {
        alignment: Alignment,
    },
    /// 等距分布。
    Distribute {
        axis: DistributeAxis,
    },
    /// 替换形状：选中的形状换成给定的形状，位置与尺寸不变。
    ReplaceShape {
        shape: ShapeKind,
        /// 换成符号包里的符号时给 `包/符号`；内置形状为 `None`。
        #[serde(default)]
        stencil: Option<String>,
    },
    /// 设置大小：选中的形状 / 文本设为给定宽高（pt）；旋转过的元素保持中心不动。
    SetSize {
        width: f64,
        height: f64,
    },
}

/// `arrange` 入参。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ArrangeRequest.ts")]
pub struct ArrangeRequest {
    pub action: ArrangeAction,
    pub zoom: f64,
}

/// 剪贴板动作（`clipboard`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ClipboardAction.ts")]
pub enum ClipboardAction {
    Copy,
    Cut,
    Paste,
    /// 再制：原位复制一份并错开（复制 + 粘贴并成一步）。
    Duplicate,
}

/// `clipboard` 入参。
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ClipboardRequest.ts")]
pub struct ClipboardRequest {
    pub action: ClipboardAction,
    pub zoom: f64,
}

/// 线条的字段级补丁：只改给出的字段。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/StrokePatch.ts")]
pub struct StrokePatch {
    pub color: Option<String>,
    pub width: Option<f64>,
    pub dash: Option<DashStyle>,
}

/// `element_style_set` 入参：对当前选择集改样式；为 `None` 的项不改。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/StyleRequest.ts")]
pub struct StyleRequest {
    /// 填充（只作用于形状）。
    pub fill: Option<Fill>,
    /// 线条：形状描边与连接线线型共用颜色 / 线宽 / 虚线。
    pub stroke: Option<StrokePatch>,
    /// 连接线两端的箭头。
    pub begin_arrow: Option<Arrowhead>,
    pub end_arrow: Option<Arrowhead>,
    /// 连接线线型（直线 / 曲线 / 直角）。
    pub connector_kind: Option<ConnectorKind>,
    /// 阴影（只作用于形状）：去掉或设为给定值；`None` 不改。
    pub shadow: Option<ShadowPatch>,
    pub zoom: f64,
}

/// 阴影补丁：`None` 是外层「不改」，这里的 `none` 是「去掉阴影」。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ShadowPatch.ts")]
pub enum ShadowPatch {
    None,
    Set(Shadow),
}

/// `style_copy` 入参：格式刷——把 `source` 的样式套到 `targets`。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/StyleCopyRequest.ts")]
pub struct StyleCopyRequest {
    pub source: String,
    pub targets: Vec<String>,
    pub zoom: f64,
}

/// 文字样式的字段级补丁。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextStylePatch.ts")]
pub struct TextStylePatch {
    pub font_family: Option<String>,
    pub font_size: Option<f64>,
    pub color: Option<String>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub align: Option<TextAlign>,
    pub v_align: Option<VAlign>,
    /// 行距倍数（0.5–4）。
    pub line_height: Option<f64>,
    /// 列表样式。
    pub list: Option<ListStyle>,
    /// 上标 / 下标。
    pub script: Option<Script>,
    /// 文字高光：给颜色 = 设高光，颜色为空 = 取消高光。
    pub highlight: Option<HighlightPatch>,
}

/// 高光的改动（包一层才能区分「不改」与 `highlight: null` 的取消高光）。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/HighlightPatch.ts")]
pub struct HighlightPatch {
    pub color: Option<String>,
}

/// `text_style_set` 入参：对当前选择集里带文字的元素改文字样式。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextStyleRequest.ts")]
pub struct TextStyleRequest {
    pub style: TextStylePatch,
    pub zoom: f64,
}

/// `text_commit` 入参：提交某个元素的文字内容（双击编辑后）。空内容 = 清掉文字。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/TextCommitRequest.ts"
)]
pub struct TextCommitRequest {
    pub id: String,
    pub content: String,
    pub zoom: f64,
}

/// 页面操作（`page`）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PageAction.ts")]
pub enum PageAction {
    /// 在当前页之后插入新页并切过去。
    Add,
    Switch {
        index: u32,
    },
    Rename {
        index: u32,
        name: String,
    },
    Delete {
        index: u32,
    },
    /// 改当前页的尺寸（pt）。
    Resize {
        width: f64,
        height: f64,
    },
    /// 改当前页的背景色；`None` 回到纸面白。
    Background {
        color: Option<String>,
    },
    /// 开关当前页的「自动扩展」：内容伸出页面时把页面撑大。
    SetAutoExpand {
        enabled: bool,
    },
    /// 页面适应到绘图：当前页缩放到刚好装下全部内容，内容挪到页面左上角。
    FitToDrawing,
}

/// `theme_apply` 入参：给当前页套用内置主题。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ThemeRequest.ts")]
pub struct ThemeRequest {
    pub theme: String,
    pub zoom: f64,
}

/// 某一页的渲染结果（幻灯片演示 / 页面预览用）：不动文档状态、不切页，只读地渲染每一页。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PagePreview.ts")]
pub struct PagePreview {
    pub index: u32,
    pub id: String,
    pub name: String,
    pub width: f64,
    pub height: f64,
    /// 背景色（十六进制）；`None` 是纸面白。
    pub background: Option<String>,
    pub items: Vec<RenderItem>,
}

/// `glue_points_get` 入参：取某个元素的胶点（「极速连接」：悬浮到图形上就能直接拉线）。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ElementIdRequest.ts")]
pub struct ElementIdRequest {
    pub id: String,
}

/// `stencil_import` 入参：符号包文件的 JSON 文本（界面从文件选择框读进来）。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/StencilImportRequest.ts"
)]
pub struct StencilImportRequest {
    pub json: String,
}

/// 导入符号包的结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/StencilImportReport.ts"
)]
pub struct StencilImportReport {
    /// 包标识：符号目录里这一组的标识是 `pack/<id>`。
    pub id: String,
    /// 包名（符号库面板里分区的标题）。
    pub name: String,
    /// 装进去的符号数。
    pub stencils: usize,
    /// 有没有落盘：没配符号包目录时只在本次运行里有效，重启就没了。
    pub persisted: bool,
}

/// `page` 入参。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PageRequest.ts")]
pub struct PageRequest {
    pub action: PageAction,
    pub zoom: f64,
}

/// `connector_insert` 入参：按两端坐标插入连接线；端点落在元素上时钉到最近的胶点。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ConnectorInsertRequest.ts"
)]
pub struct ConnectorInsertRequest {
    pub start: Point,
    pub end: Point,
    pub connector: ConnectorKind,
    pub zoom: f64,
}

/// `connected_shape_insert` 入参：在 `source` 第 `port` 条边的外侧插入一个相连的新图形，并从来源
/// 朝这条边的端口连到新图形。悬浮「+」快速添加用。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ConnectedInsertRequest.ts"
)]
pub struct ConnectedInsertRequest {
    pub source: String,
    /// 「+」所在的边：0=上，1=右，2=下，3=左——按图形画出来的样子数（镜像、旋转都已算进去）。
    pub port: u32,
    pub shape: ShapeKind,
    pub zoom: f64,
}
