//! 命令契约（DTO）：Tauri 命令与浏览器联调桥共用的入参 / 返回类型。
//! 每个类型都导出 TS 绑定；字段改名等于同时改两端契约。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::decoration::{Decoration, PageFrame, Watermark};
use super::geom::handles::{Handle, SelectionGeometry};
use super::geom::{Bounds, Point};
use super::history_kind::HistoryKind;
use super::layers::LayerOrder;
use super::model::{
    Arrowhead, AutoFit, BackgroundFit, BackgroundImage, ConnectorKind, CustomPort, DashStyle,
    Element, Endpoint, Fill, LineJumpStyle, ListFormat, ListStyle, Page, Script, Shadow, ShapeKind,
    Stroke, TextAlign, TextStyle, VAlign,
};
use super::ops::{Alignment, DistributeAxis, DistributeBasis, Reorder, SameWhat};
use super::protection::ProtectionAspect;
use super::render::RenderItem;
use super::snap::GuideLine;

/// `doc_new` 入参。`template` 支持 `blank` 及 `blank/<模板标识>`（空白页，尺寸取「选项」里的默认页面）。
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
    /// 剪贴板里有没有东西（右键菜单的「粘贴」据此决定可用还是置灰）。
    #[serde(default)]
    pub can_paste: bool,
    /// 文档记住的当前主题（主题标识 + 配色方案下标）：主题画廊照它标出「当前」；没套过主题是 `None`。
    #[serde(default)]
    #[ts(optional)]
    pub theme: Option<super::model::AppliedTheme>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub workspace: Option<TemplateWorkspace>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/TemplateWorkspace.ts"
)]
pub struct TemplateWorkspace {
    pub category: String,
    pub subcategory: String,
    pub template: String,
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
    /// 页面的图层（自下而上，第一个是默认层）。
    #[serde(default)]
    pub layers: Vec<LayerSummary>,
    /// 当前层（新插入的元素进这一层）；`None` 是默认层。
    #[serde(default)]
    #[ts(optional)]
    pub active_layer: Option<String>,
    /// 跳线样式（直角连接线与别的连接线交叉处的跨线记号）；`None` 不画。旧场景没有这个字段时按不画。
    #[serde(default)]
    #[ts(optional)]
    pub line_jump: Option<LineJumpStyle>,
    /// 边框和标题；`None` 是没有。旧场景没有这个字段时按没有算。
    #[serde(default)]
    #[ts(optional)]
    pub frame: Option<PageFrame>,
    /// 文字水印；`None` 是没有。旧场景没有这个字段时按没有算。
    #[serde(default)]
    #[ts(optional)]
    pub watermark: Option<Watermark>,
    /// 页面装饰（水印 → 边框 → 标题），画页面的地方都要画：背景之后、元素之前。
    #[serde(default)]
    pub decorations: Vec<Decoration>,
    /// 背景图；`None` 是没有。旧场景没有这个字段时按没有算。
    #[serde(default)]
    #[ts(optional)]
    pub background_image: Option<BackgroundImageRef>,
    #[serde(default)]
    #[ts(optional)]
    pub setup: Option<super::model::PageSetup>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fields: Option<super::page_fields::PageFields>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub expansion_offset: Option<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ruler_guides: Option<Vec<super::snap::GuideLine>>,
    /// 页面级的样式规则；`None` 是没有。旧场景没有这个字段时按没有算。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub style_rules: Option<Vec<super::style_rules::StyleRule>>,
    /// 所属分节（`Document.sections` 里的 id）；`None` 是未分节。旧场景没有这个字段时按未分节算。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub section_id: Option<String>,
    /// 折叠起来的组（组 id + 占位框）：画布、右键菜单按它识别折叠状态。
    #[serde(default)]
    pub collapsed_groups: Vec<super::model::CollapsedGroup>,
    /// 当前页的动画分步（放映设置与幻灯片按它逐步显示）。
    #[serde(default)]
    pub steps: Vec<super::model::PageStep>,
}

/// 页面背景图（下发用）：资源引用与摆放方式；宽高是原始显示尺寸（pt）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/BackgroundImageRef.ts"
)]
pub struct BackgroundImageRef {
    /// 图片引用（`asset:<资源 id>`），与渲染项的图片引用同一套。
    pub href: String,
    pub fit: BackgroundFit,
    pub width: f64,
    pub height: f64,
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
    /// 撤销 / 重做历史摘要（每一步的种类与数量），快捷访问栏的撤销 / 重做下拉按它列步骤。
    /// 打开着文档时总有；缺这一字段（旧后端）按「没有历史」处理。
    #[serde(default)]
    #[ts(optional)]
    pub history: Option<HistorySummary>,
    /// 页面上全部图形的自定义连接点（文档坐标）：连接点工具激活时画布照它画标记。
    /// 反序列化缺省为空（ts-rs 的 `optional` 只认 `Option`，TS 侧是必填数组）。
    #[serde(default)]
    pub custom_ports: Vec<CustomPortDot>,
    /// 当前文档的自定义放映方案（视图 → 幻灯片），按保存先后。方案是文档级设置，不进撤销栈；
    /// 随场景一起下发，页面增删之后下标总是当下有效的。旧场景没有这一项时按「没有方案」算。
    #[serde(default)]
    pub slideshows: Vec<SlideshowSummary>,
    /// 套索手势中闭合的选区轮廓，文档坐标。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lasso: Option<Vec<Point>>,
    /// 打开文档时页面里有个别元素坏了、已经跳过或修好的记录（宽松恢复）；随场景下发给界面，
    /// 第一次修改之后就不再带。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub repair_report: Option<Vec<String>>,
    /// 连接线工具与设计菜单回显同一份应用默认值。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub connector_defaults: Option<DefaultConnectorSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub date_labels: Option<Vec<String>>,
    // 手势基准帧的代号。切页、收尾或放弃手势后失效。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub gesture_token: Option<String>,
    // 大图静止时的内容基准，允许拾取、缩放和非结构性手势复用图元表。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scene_key: Option<String>,
    // 大图打开时由客户端显式请求。存在时 items 为样本表，按实例顺序展开后再交给会话。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub instances: Option<Vec<SceneInstance>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub paper_preview: Option<Bounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub outline: Option<Vec<super::tree::OutlineRow>>,
    /// 页面导航：后退 / 前进栈里还有这一份文档里还在的页（状态栏的后退 / 前进按钮照它置灰）。
    /// 旧场景没有这个字段时按没有算。
    #[serde(default)]
    pub nav_back: bool,
    #[serde(default)]
    pub nav_forward: bool,
    /// 只读查看模式（会话级）：编辑都拦下，只能选择、缩放平移、切页与放映。旧场景按可写算。
    #[serde(default)]
    pub read_only: bool,
    /// 文档的页面分节（有序）：状态栏页面标签按它分段显示。旧场景没有这一项时按没有分节算。
    #[serde(default)]
    pub sections: Vec<super::model::DocumentSection>,
    /// 当前钻取的组（会话级视图状态）：只渲染 / 拾取该组成员与组内连接线；`None` 是不在钻取。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub drill: Option<String>,
}

/// `set_read_only` 入参：只读查看模式开关（会话级，换文档即恢复可写）与视口缩放。
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ReadOnlyRequest.ts")]
pub struct ReadOnlyRequest {
    pub on: bool,
    pub zoom: f64,
}

/// `view_drill` 入参：进入某个组的钻取视图（`group` 为 `None` 退出），以及视口缩放。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ViewDrillRequest.ts")]
pub struct ViewDrillRequest {
    #[serde(default)]
    #[ts(optional)]
    pub group: Option<String>,
    pub zoom: f64,
}

/// 样本下标、id、位置、绘制范围、页内编号、单行原文与排版结果。位置和文字宽度均由引擎提供。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SceneInstance.ts")]
#[serde(untagged)]
pub enum SceneInstance {
    Classic(
        u32,
        String,
        f64,
        f64,
        Option<Bounds>,
        Option<u32>,
        Option<(String, f64, f64, f64)>,
    ),
    // 有绘制范围时，把四个坐标直接放进同一行，保留全部浮点精度。
    Flat(
        u32,
        String,
        f64,
        f64,
        f64,
        f64,
        f64,
        f64,
        Option<u32>,
        Option<(String, f64, f64, f64)>,
    ),
}

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SceneInteraction.ts")]
pub struct SceneInteraction {
    pub key: String,
    pub doc_id: String,
    pub page_id: String,
    pub action: InteractionAction,
}

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", content = "request", rename_all = "snake_case")]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/InteractionAction.ts"
)]
pub enum InteractionAction {
    Pick(PickRequest),
    Zoom(SceneRequest),
    Begin(GestureBeginRequest),
    End(GesturePoint),
    Cancel(SceneRequest),
    Undo(SceneRequest),
    Redo(SceneRequest),
}

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/GestureFrameRequest.ts"
)]
pub struct GestureFrameRequest {
    pub token: String,
    pub point: GesturePoint,
}

/// 相对于起手快照的替换项。手势中途不增加、删除或重排图元。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/GestureFrame.ts")]
pub struct GestureFrame {
    pub token: String,
    pub doc_id: String,
    pub page_id: String,
    pub dirty: bool,
    pub items: Vec<RenderItem>,
    pub selection: Option<SelectionBox>,
    pub marquee: Option<Bounds>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lasso: Option<Vec<Point>>,
    pub guides: Vec<GuideLine>,
    pub glue_points: Vec<Point>,
    pub waypoints: Vec<Point>,
    pub custom_ports: Vec<CustomPortDot>,
    pub content_bounds: Option<Bounds>,
    // 只有成功落位或取消才携带新基准和历史。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scene_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub history: Option<HistorySummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub paper_preview: Option<Bounds>,
}

/// 画布上的一个自定义连接点：属于哪个图形的第几个自定义连接点。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CustomPortDot.ts")]
pub struct CustomPortDot {
    /// 图形 id。
    pub element: String,
    /// 第几个自定义连接点（从 0 数）；在固定端口表里是第 `base_count + index` 个。
    pub index: u32,
    pub x: f64,
    pub y: f64,
    // 图形未镜像与旋转时的比例坐标及名称，供精确编辑回显。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub port: Option<CustomPort>,
}

/// 选择集的可视化：几何给前端画虚线框与手柄，`ids` 标明作用对象。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SelectionBox.ts")]
pub struct SelectionBox {
    pub ids: Vec<String>,
    pub geometry: SelectionGeometry,
    /// 选区能不能拖手柄缩放：选中有锁定的元素、或只有连接线时为假（前端不画缩放手柄）。
    pub resizable: bool,
    /// 选区里的元素全部锁定：剪切 / 删除 / 排列都动不了它，只有「解除锁定」有用。
    #[serde(default)]
    pub all_locked: bool,
    /// 选区里有成组的元素（「取消组合」可用）。
    #[serde(default)]
    pub grouped: bool,
    /// 选区能不能旋转（前端照它决定画不画旋转手柄）：选区里的元素全部锁定、或全部被保护清单
    /// 锁了旋转时为假。
    #[serde(default)]
    pub rotatable: bool,
    /// 当前层中还能上移或下移（组按一个块算）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub can_raise: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub can_lower: Option<bool>,
    /// 排列单元的相邻边界间距。不存在统一间距时省略。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub horizontal_gap: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub vertical_gap: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub can_boolean: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub smart: Option<super::smart_shape::SmartSelection>,
    // 选中时可拖出的连接控件。与真实端口同序，位置只作显示。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub link_handles: Option<Vec<Point>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fold_handles: Option<Vec<super::tree::FoldHandle>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bound_ends: Option<[bool; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bend_handle: Option<super::geom::Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub timeline: Option<super::timeline::TimelineData>,
    /// 与当前节点相关的连接线。第二项为是否直接相邻。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub related_lines: Option<Vec<(String, bool)>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tier: Option<(usize, usize)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub board_target: Option<super::diagram_parts::BoardTarget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub members: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub board_pair: Option<(String, String)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cause_preview: Option<super::geom::Bounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub branch_members: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub structure: Option<super::structure::Info>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parallel_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub can_reset_route: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bound_members: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub can_detach: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub auto_members: Option<bool>,
    /// 选中的布局容器的子项排布；不是布局容器就不带。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub child_layout: Option<super::model::ChildLayout>,
    // 各落点的正文范围及是否移出。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub container_hints: Option<Vec<(Bounds, bool)>>,
    // 大小面板的定位原点、焦点表格总宽和总高（pt）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub table_metrics: Option<(Point, f64, f64)>,
    // 按整组校验锁定、解组保护及表格结构后的可用性（组合、取消组合）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub group_actions: Option<(bool, bool)>,
    // 当前选择是否有可删除元素或可清空的单元格。剪切与删除共用。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub can_remove: Option<bool>,
    // 同一张代码图的来源图元和上次生成时的原文。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mermaid_source: Option<(String, String)>,
    // 可用于按符号批量换形的单选样本。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub match_symbol: Option<String>,
    // 位置框实际操作的中心。未扩组且全部可移动时沿用 geometry.center。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub arrange_center: Option<Point>,
    // 容器与跟随成员只占一个排列位置，不影响「组合」及其他工具。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub arrange_count: Option<u32>,
    // 加选时保留原主图形。ids 仍按绘制顺序排列。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub arrange_reference: Option<String>,
    // 普通换形不能破坏专用图元或容器关系。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub can_replace_shape: Option<bool>,
    // 选区可移入的图层，空列表表示没有可用目标。默认层为 null。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub layer_targets: Option<Vec<Option<String>>>,
    // 造成选区锁定的图层，按页面层序去重。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub locked_layers: Option<Vec<Option<String>>>,
    // 平移预览可使用的指针坐标范围，文档单位。起手时由实际参与移动的图形决定。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub move_pointer: Option<Bounds>,
    /// 绑定容器中其他成员造成的额外位置保护，依次为对象、横轴和纵轴。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub container_locks: Option<Vec<(String, bool, bool)>>,
    /// 选区能不能「按选区局部改图」：在流程图代码图里且全部可编辑为真、在代码图里但锁定 / 只有
    /// 连接线为假；选区不在代码图里、或那张图不是流程图（不支持）时不带。右键菜单与功能区照它置灰。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub local_edit: Option<bool>,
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
    /// 就按给定的矩形落：跳过级联偏移（绘图工具拖出来的图形落在拖出来的位置上）。不给就照常找空位。
    #[serde(default)]
    #[ts(optional)]
    pub exact: Option<bool>,
    /// 等比：把矩形归一成正方形 / 圆（按住 Shift 画）。宽高可以带负号（从按下点到当前指针的有向
    /// 距离），归一在引擎里做：取两条边里长的那条，朝指针所在的方向伸出。
    #[serde(default)]
    #[ts(optional)]
    pub square: Option<bool>,
    /// 落线插入：松开处落在一条连接线上时，图形就落在松开处（不找空位），那条线从图形这里断开、
    /// 图形接在中间。不给或没落在线上都照常插入。
    #[serde(default)]
    #[ts(optional)]
    pub onto: Option<bool>,
}

/// 指针拾取入参：命中最上层元素；`additive` = Shift 加选（再点一次取消）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PickRequest.ts")]
pub struct PickRequest {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
    pub additive: bool,
    /// 嵌套选择：点组成员只选这个成员，不扩成整组。不给按默认（点组成员等于选整组）。
    #[serde(default)]
    #[ts(optional)]
    pub nested: Option<bool>,
    // 原地再次单击时从这个单选对象往下找。若选区已变，丢弃这次延迟拾取。
    #[serde(default)]
    #[ts(optional)]
    pub cycle_after: Option<String>,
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
    /// 嵌套选择：框到组成员只选成员，不扩成整组。
    #[serde(default)]
    #[ts(optional)]
    pub nested: Option<bool>,
}

/// 手势种类（`gesture_begin`）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/GestureKind.ts")]
pub enum GestureKind {
    Move {
        #[serde(default)]
        #[ts(optional)]
        target: Option<ArrangeTarget>,
    },
    Resize {
        handle: Handle,
        #[serde(default)]
        #[ts(optional)]
        target: Option<ArrangeTarget>,
    },
    Rotate {
        #[serde(default)]
        #[ts(optional)]
        target: Option<ArrangeTarget>,
    },
    Marquee {
        /// 嵌套选择：框到组成员只选成员，不扩成整组。不给按默认。
        #[serde(default)]
        #[ts(optional)]
        nested: Option<bool>,
        #[serde(default)]
        #[ts(optional)]
        contains: Option<bool>,
    },
    /// 套索选择与框选共用加选、取消、嵌套和扩组规则。
    Lasso {
        #[serde(default)]
        #[ts(optional)]
        nested: Option<bool>,
    },
    /// 新拉一条连接线：`start` 固定（胶点或自由点），终点跟指针。
    Connect {
        start: Endpoint,
        /// 线型（直线 / 曲线 / 直角）；不给就是直角。
        #[serde(default)]
        #[ts(optional)]
        connector: Option<ConnectorKind>,
        /// 线条工具：两端不带箭头，也不钉到图形上（就是一条直线）。
        #[serde(default)]
        #[ts(optional)]
        plain: Option<bool>,
        /// 这条线的「自动避障」初值；不给按开。
        #[serde(default)]
        #[ts(optional)]
        avoid: Option<bool>,
        /// 自由曲线：为真时这条连接线按自由曲线画（采样指针经过的位置，连成平滑曲线）。
        /// 不给或为假按应用设置的「默认连接线」线型。旧调用不带这个字段。
        #[serde(default)]
        #[ts(optional)]
        freehand: Option<bool>,
    },
    /// 拖已有连接线的一端（`start_side` 为真是起点端），另一端不动。
    Endpoint {
        connector: String,
        #[serde(default)]
        start_side: bool,
    },
    /// 拖连接线的拐点：`index` 为空表示在按下处新增一个拐点。
    /// 连接线是自由曲线时作用在采样点上（`index` 为空同样表示新增一个）。
    Bend {
        connector: String,
        index: Option<u32>,
    },
    /// 直角线的某一段或转角。索引为空时从按下位置找最近的段。
    RouteEdit {
        connector: String,
        index: Option<u32>,
        corner: bool,
    },
    /// 拖动图形上第 `index` 个自定义连接点（连接点工具）：它跟着指针走。
    Port { element: String, index: u32 },
    TextBlock {
        element: String,
        create: bool,
        handle: Option<Handle>,
    },
    /// 拖图片的裁剪手柄：只改 `ImageElement.crop`（像素比例坐标），元素框不动。
    /// 整段裁剪模式是一步撤销——松手不落定，由 `image_crop` 收尾（应用 / 还原）。
    Crop { element: String, handle: Handle },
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
    /// 手绘识别：铅笔 / 自由曲线收尾时先试识别成图形（命中落图形、否则照旧落曲线）。
    #[serde(default)]
    #[ts(optional)]
    pub recognize: Option<bool>,
    /// 推挤移动：拖动时把被新外框压到的其他元素沿重叠较小的轴推开（与移动同一步撤销）。
    #[serde(default)]
    #[ts(optional)]
    pub spring: Option<bool>,
}

/// `eraser_hits` 入参：橡皮擦拖动收的那条路径（文档坐标折线，至少一个点）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/EraserHitsRequest.ts"
)]
pub struct EraserHitsRequest {
    pub path: Vec<Point>,
}

/// `bucket_fill` 入参：点在哪个面里（文档坐标）、填什么颜色与视口缩放。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/BucketFillRequest.ts"
)]
pub struct BucketFillRequest {
    pub x: f64,
    pub y: f64,
    pub fill: String,
    pub zoom: f64,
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
    /// 这一帧要不要吸附：关闭粘附或按住修饰键时为假；不传就是吸附。
    #[serde(default)]
    #[ts(optional)]
    pub snap: Option<bool>,
    // 隐藏标尺线时不吸附到它们，其他图形仍按粘附开关处理。
    #[serde(default)]
    #[ts(optional)]
    pub hide_ruler_guides: Option<bool>,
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
    #[serde(default)]
    #[ts(optional)]
    pub nested: Option<bool>,
}

/// `selection_neighbor` 入参：朝哪边找最近的元素（0 = 上，1 = 右，2 = 下，3 = 左，与快速添加同序）。
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SelectionNeighborRequest.ts"
)]
pub struct SelectionNeighborRequest {
    pub direction: u32,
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
    /// 新文本框的文字样式（左栏「文字」面板的预置样式）：插入时就带上，与插入同一步撤销；
    /// 缺省是默认样式。为 `None` 的字段取默认值。
    #[serde(default)]
    #[ts(optional)]
    pub style: Option<TextStylePatch>,
    #[serde(default)]
    #[ts(optional)]
    pub wrap: Option<bool>,
    #[serde(default)]
    #[ts(optional)]
    pub auto_fit: Option<AutoFit>,
    // 直接插入的初始文字，如字体符号。省略时仍创建空文本框。
    #[serde(default)]
    #[ts(optional)]
    pub content: Option<String>,
}

/// 排列类操作（`arrange`）：对当前选择集的一次性修改，每种各落一步撤销（微调连续合并）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ArrangeAction.ts")]
pub enum ArrangeAction {
    AutoLayout {
        plan: super::layout::LayoutPlan,
    },
    /// 方向键微调（文档单位）。
    Nudge {
        dx: f64,
        dy: f64,
        #[serde(default)]
        #[ts(optional)]
        target: Option<ArrangeTarget>,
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
    /// 折叠组：`group` 不给时按当前选择集里所在的组；成员不渲染 / 不拾取，只画占位框。
    CollapseGroup {
        #[serde(default)]
        #[ts(optional)]
        group: Option<String>,
    },
    /// 展开组：`group` 不给时按当前选择集里所在的折叠组。
    ExpandGroup {
        #[serde(default)]
        #[ts(optional)]
        group: Option<String>,
    },
    /// 对齐到选择集的包围盒；`target` 是 `page` 时对齐到页面（单选也能用）。
    /// 旧请求不带 `target`，按相对选区算。
    Align {
        alignment: Alignment,
        #[serde(default)]
        target: ArrangeTarget,
    },
    /// 等距分布（相对选区；`target` 是 `page` 时在页面范围内铺开）。
    /// `basis` 省略（旧请求、快捷键）= 单元之间等间隙；给了就按那条基准线等距。
    Distribute {
        axis: DistributeAxis,
        #[serde(default)]
        #[ts(optional)]
        basis: Option<DistributeBasis>,
        #[serde(default)]
        target: ArrangeTarget,
    },
    /// 指定排列单元之间的间距，第一组固定，单位 pt。
    SetGap {
        axis: DistributeAxis,
        gap: f64,
        #[serde(default)]
        #[ts(optional)]
        target: Option<ArrangeTarget>,
    },
    /// 替换形状：选中的形状换成给定的形状，位置与尺寸不变。选中的里有组合、连接线或文本框时拒绝。
    ReplaceShape {
        shape: ShapeKind,
        /// 换成符号包里的符号时给 `包/符号`；内置形状为 `None`。
        #[serde(default)]
        stencil: Option<String>,
    },
    /// 用当前单选的普通图形为样本，在本页替换所有同类图形。
    ReplaceMatching {
        source: String,
        shape: ShapeKind,
        #[serde(default)]
        stencil: Option<String>,
    },
    /// 设置大小：选中的形状 / 文本设为给定宽高（pt）；旋转过的元素保持中心不动。
    /// 单轴输入显式传 keep_ratio，保持中心，关时仅改该轴，开时按各自比例联动。
    /// 未指定开关的单轴旧请求沿用原等比缩放。
    SetSize {
        #[serde(default)]
        #[ts(optional)]
        width: Option<f64>,
        #[serde(default)]
        #[ts(optional)]
        height: Option<f64>,
        #[serde(default)]
        #[ts(optional)]
        keep_ratio: Option<bool>,
    },
    /// 将参与排列的选区中心移到指定坐标，没给的维度不动。
    SetCenter {
        #[serde(default)]
        #[ts(optional)]
        x: Option<f64>,
        #[serde(default)]
        #[ts(optional)]
        y: Option<f64>,
        #[serde(default)]
        #[ts(optional)]
        target: Option<ArrangeTarget>,
    },
    /// 设置位置：选区包围盒的左上角落到页面坐标 (x, y)；没给的维度不动。
    SetPosition {
        #[serde(default)]
        #[ts(optional)]
        x: Option<f64>,
        #[serde(default)]
        #[ts(optional)]
        y: Option<f64>,
    },
    /// 设置旋转：绝对角度（度，顺时针为正），每个元素绕自身中心转到位。
    SetRotation {
        degrees: f64,
    },
    /// 调整为一样：选区里其余元素向「最后选中的那个」看齐（宽 / 高 / 宽高 / 角度）。
    MakeSame {
        what: SameWhat,
    },
    /// 设置保护清单的一项（见 `engine::protection`）：`aspect` 是哪一项，`on` 是开还是关。
    /// 作用于当前选择集里的全部元素（对某类元素没有意义的项——连接线上的「锁定宽度」之类——
    /// 照样记上，只是不起作用），一步撤销。不给 `on` 时按「全开才关，否则开」切换：选区里
    /// 全部元素都开着就关，有一部分没开（含混合态）就开。
    SetProtection {
        aspect: ProtectionAspect,
        #[serde(default)]
        #[ts(optional)]
        on: Option<bool>,
    },
    /// 取消所有保护：清掉选择集里全部元素的保护清单（`locked` 不动）。
    ClearProtection,
    Boolean {
        operation: super::boolean::BooleanOp,
        #[serde(default)]
        #[ts(optional)]
        keep_originals: Option<bool>,
    },
    Lane {
        action: super::lanes::LaneAction,
    },
    Task {
        id: String,
        action: super::gantt::TaskAction,
    },
    Structure {
        action: super::structure::Action,
    },
    AddCause {
        title: String,
    },
    CheckItem {
        state: u8,
    },
    Pyramid {
        action: super::diagram_parts::TierAction,
    },
    Timeline {
        data: super::timeline::TimelineData,
    },
    SmartShape {
        source: String,
        rule: super::smart_shape::SmartRule,
        #[serde(default)]
        #[ts(optional)]
        repeated_symbol: Option<super::smart_shape::SmartSymbol>,
        #[serde(default)]
        #[ts(optional)]
        main_symbol: Option<super::smart_shape::SmartSymbol>,
    },
    TopicNumbers {
        rule: Option<super::topic_numbers::TopicNumbering>,
    },
    SetBranchFold {
        source: String,
        upstream: bool,
        folded: bool,
    },
    Table {
        group: String,
        action: super::table::TableAction,
    },
    TopicMark {
        mark: Option<super::topic_numbers::TopicMark>,
    },
    TopicRelation {
        target: String,
    },
    SetCardPhoto {
        id: String,
        photo: Option<super::org::CardPhoto>,
    },
    PackContainer {
        mode: Option<super::layout::LayoutMode>,
    },
    SetDataRule {
        rule: Option<super::shape_data::DataRule>,
    },
    MapCards {
        property: Option<String>,
        rows: Vec<super::org::CardUpdate>,
    },
    ReflowBranch {
        right: bool,
    },
    OutlineLevel {
        id: String,
        parent: String,
        promote: bool,
    },
    SeparateLines {
        spacing: u8,
    },
    ResetRoute,
    BindContents,
    ReleaseContents,
    DetachMember,
    SetAutoMembers {
        on: bool,
    },
    Precision {
        at: Point,
        data: super::precision::PrecisionDraw,
    },
    Floor {
        id: Option<String>,
        at: Point,
        data: super::floor::FloorPlan,
        #[serde(default)]
        #[ts(optional)]
        all: Option<bool>,
    },
    DataMap {
        data: super::data_map::MapDraft,
    },
    SmartInsert {
        at: Point,
        rule: super::smart_shape::SmartRule,
        repeated_symbol: super::smart_shape::SmartSymbol,
        main_symbol: Option<super::smart_shape::SmartSymbol>,
    },
    /// 分散重叠：把选区里互相压着的排列单元沿重叠少的那条轴推开，图形的大致布局不变。
    /// `gap` 是两两之间留出的间距，不给按 16。
    Spread {
        #[serde(default)]
        #[ts(optional)]
        gap: Option<f64>,
    },
    /// 布局容器的子项排布（横排 / 竖排 / 网格）；`None` 关掉。设上的同时就按它排一遍。
    SetChildLayout {
        layout: Option<super::model::ChildLayout>,
    },
}

/// 排列的参照物：选择集、整张纸，或当前视图的页边距框。
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ArrangeTarget.ts")]
pub enum ArrangeTarget {
    /// 选择集的包围盒。
    #[default]
    Selection,
    /// 未启用页边距的页面。
    Page,
    /// 视图中的页边距，以毫米为单位。
    PageMarginsMm {
        left: f64,
        right: f64,
        top: f64,
        bottom: f64,
    },
}

#[cfg(test)]
impl ArrangeAction {
    pub(crate) fn nudge(dx: f64, dy: f64) -> Self {
        Self::Nudge {
            dx,
            dy,
            target: None,
        }
    }
}

/// `arrange` 入参。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ArrangeRequest.ts")]
pub struct ArrangeRequest {
    pub action: ArrangeAction,
    pub zoom: f64,
    // 调整大小和角度时的边界。旧请求按页面的自动扩展开关处理。
    #[serde(default)]
    #[ts(optional)]
    pub transform_target: Option<ArrangeTarget>,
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
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ClipboardRequest.ts")]
pub struct ClipboardRequest {
    pub action: ClipboardAction,
    pub zoom: f64,
    /// 「粘贴到此处」：把剪贴板内容的包围盒中心放到这个点（文档坐标），不再逐次错位。
    /// 不给就按惯例在原件右下方错位粘贴。
    #[serde(default)]
    #[ts(optional)]
    pub at: Option<Point>,
    // 异步读取开始时的文档、页面。旧调用方可省略。
    #[serde(default)]
    #[ts(optional)]
    pub target: Option<(String, String)>,
}

/// 线条的字段级补丁：只改给出的字段。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/StrokePatch.ts")]
pub struct StrokePatch {
    pub color: Option<String>,
    pub width: Option<f64>,
    pub dash: Option<DashStyle>,
    /// 不透明度（0–1）；旧请求不带这个字段时不改。
    #[serde(default)]
    #[ts(optional)]
    pub opacity: Option<f64>,
    /// 线帽，缺省为圆头。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line_cap: Option<super::model::LineCap>,
    /// 连接线两端箭头的倍率，默认 1。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub arrow_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub compound: Option<super::model::CompoundLine>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line_gradient: Option<super::model::LinearGradientFill>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub clear_line_gradient: Option<bool>,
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
    // 仅编辑已有渐变，保留每个对象未指定的另一项。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line_gradient_angle: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line_gradient_to: Option<String>,
}

/// 按通道匹配页面或选区的原色，一次替换到目标色。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ColorReplacement.ts")]
pub struct ColorReplacement {
    pub page_id: String,
    pub selection_only: bool,
    pub fills: Vec<String>,
    pub strokes: Vec<String>,
    pub target: String,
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
    /// 连接线线型（直线 / 曲线 / 直角 / 自由曲线）。改成自由曲线按现有路线采样，
    /// 从自由曲线改出去重新布线。
    pub connector_kind: Option<ConnectorKind>,
    /// 连接线的自动避障：直角线绕开途中的图形与文字（只作用于连接线）。`None` 不改。
    #[serde(default)]
    #[ts(optional)]
    pub avoid: Option<bool>,
    /// 阴影（只作用于形状）：去掉或设为给定值；`None` 不改。
    pub shadow: Option<ShadowPatch>,
    /// 文字色：对选择集里带文字的元素（含还没输入文字、但记着文字样式的图形）生效。
    /// 快速样式靠它把填充、线条、文字色并成一步。旧请求不带这个字段时不改。
    #[serde(default)]
    #[ts(optional)]
    pub text_color: Option<String>,
    pub zoom: f64,
    /// 给出时独立执行批量换色，不套用普通选区样式。
    #[serde(default)]
    #[ts(optional)]
    pub replace_colors: Option<ColorReplacement>,
    // 只调整现有填充的不透明度，保留每个图形或文本框自己的颜色和渐变。
    #[serde(default)]
    #[ts(optional)]
    pub fill_opacity: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub shadow_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flow_animation: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub shadow_edit: Option<ShadowEdit>,
}

/// 单项调整。极坐标以每个对象原有的偏移为基准。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ShadowEdit.ts")]
pub enum ShadowEdit {
    Position(super::model::ShadowKind),
    Color(String),
    Opacity(f64),
    Size(f64),
    Blur(f64),
    OffsetX(f64),
    OffsetY(f64),
    Angle(f64),
    Distance(f64),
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
#[derive(Debug, Clone, PartialEq, Default, Deserialize, TS)]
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
    // ---- font & paragraph ----
    // 下面两个字段是后来加的：请求里可以不带（旧调用方不必改），所以序列化可缺、TS 侧可选。
    /// 删除线。
    #[serde(default)]
    #[ts(optional)]
    pub strike: Option<bool>,
    /// 列表标记的格式。只给它、不给 `list` 时列表的种类跟着格式走。
    #[serde(default)]
    #[ts(optional)]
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
    // 混合字号逐个增减（pt），显式指定字号时忽略。
    #[serde(default)]
    #[ts(optional)]
    pub font_size_delta: Option<f64>,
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
    /// 自动换行开关（文字块的属性，不在样式补丁里）；`None` 不改。
    #[serde(default)]
    #[ts(optional)]
    pub wrap: Option<bool>,
    /// 文本框大小随不随文字走；`None` 不改。
    #[serde(default)]
    #[ts(optional)]
    pub auto_fit: Option<AutoFit>,
    /// 画布内编辑时只格式化选区中正在输入的对象，保留同组选区。
    #[serde(default)]
    #[ts(optional)]
    pub editing_id: Option<String>,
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
    Transfer {
        source: String,
        pages: Vec<String>,
        target: Option<String>,
        title: Option<String>,
        keep: bool,
    },
    /// 起点为空时新增，终点为空时删除。页与原坐标共同校验，避免迟到的拖动影响别的线。
    EditGuide {
        page_id: String,
        axis: super::snap::Axis,
        from: Option<f64>,
        to: Option<f64>,
    },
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
    /// 复制页面：克隆第 `index` 页（新的页面 id，页内元素重编 id，连接线端点与组一并映射到副本），
    /// 副本插到源页之后并切过去。
    Duplicate {
        index: u32,
    },
    /// 移动页面：把第 `index` 页挪到下标 `to`（拖动标签排序、左移 / 右移）。
    Move {
        index: u32,
        to: u32,
    },
    /// 新建分节：从第 `index` 页起（它所在连续段到段尾）新建名为 `name` 的分节。
    NewSection {
        index: u32,
        name: String,
    },
    /// 重命名分节。
    RenameSection {
        section: String,
        name: String,
    },
    /// 把第 `index` 页移进某一节（`section` 为空是解除分节 / 移出分节）；`to` 是移动后的页面下标
    ///（不给就放到目标节末尾，移出分节时留在原位）。
    MoveToSection {
        index: u32,
        #[serde(default)]
        #[ts(optional)]
        section: Option<String>,
        #[serde(default)]
        #[ts(optional)]
        to: Option<u32>,
    },
    /// 设当前页的跳线样式：自动布线的直角连接线与别的连接线交叉处画跨线记号；`None` 不画。
    SetLineJump {
        style: Option<LineJumpStyle>,
    },
    /// 设置当前页的「边框和标题」；`None` 是没有（下拉里的「无边框和标题」）。
    /// `session` 是「边框和标题选项」对话框的会话标识：同一个会话里的连续调整并成一步撤销
    ///（不看时间窗），对话框取消 / Esc 由前端再撤销这一步收掉；缺省按普通提交。
    SetFrame {
        frame: Option<PageFrame>,
        #[serde(default)]
        #[ts(optional)]
        session: Option<String>,
    },
    /// 设置当前页的文字水印；`None` 是没有。`session` 的语义同 [`PageAction::SetFrame`]。
    SetWatermark {
        watermark: Option<Watermark>,
        #[serde(default)]
        #[ts(optional)]
        session: Option<String>,
    },
    /// 设置当前页的背景图；`None` 是去掉。
    SetBackgroundImage {
        image: Option<BackgroundImage>,
    },
    SetPageFields {
        fields: super::page_fields::PageFields,
    },
    Setup {
        width: f64,
        height: f64,
        auto_expand: bool,
        setup: super::model::PageSetup,
        line_jump: Option<LineJumpStyle>,
        all: bool,
    },
    /// 设置当前页的样式规则（按图形属性的值在渲染时叠加样式，见 `engine::style_rules`）；
    /// 空数组是清空。每条规则写进来之前校验，不合法整份不收。
    SetStyleRules {
        rules: Vec<super::style_rules::StyleRule>,
    },
    /// 设置当前页的动画分步：每步是一组要显示的元素 id（放映时逐步显示）。空数组是清空。
    SetSteps {
        steps: Vec<super::model::PageStep>,
    },
}

/// `theme_apply` 入参：给当前页套用内置主题的某一组配色方案。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ThemeRequest.ts")]
pub struct ThemeRequest {
    pub theme: String,
    pub zoom: f64,
    /// 配色方案的下标（第一组是 0）。不给时沿用文档当前记的方案，换了主题就用第 0 组。
    #[serde(default)]
    #[ts(optional)]
    pub scheme: Option<u32>,
    #[serde(default)]
    #[ts(optional)]
    pub extras: Option<ThemeExtras>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ThemeExtras.ts")]
pub struct ThemeExtras {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub font: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub connector: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub dash: Option<DashStyle>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SavedTheme.ts")]
pub struct SavedTheme {
    pub name: String,
    pub theme: String,
    pub scheme: u32,
    pub extras: ThemeExtras,
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SavedThemeRequest.ts"
)]
pub enum SavedThemeRequest {
    List,
    Save { preset: SavedTheme },
    Remove { name: String },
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
    /// 边框和标题；`None` 是没有。旧数据没有这个字段时按没有算。
    #[serde(default)]
    #[ts(optional)]
    pub frame: Option<PageFrame>,
    /// 文字水印；`None` 是没有。旧数据没有这个字段时按没有算。
    #[serde(default)]
    #[ts(optional)]
    pub watermark: Option<Watermark>,
    /// 页面装饰（水印 → 边框 → 标题），画在背景之后、元素之前。旧数据没有这个字段时按空算。
    #[serde(default)]
    pub decorations: Vec<Decoration>,
    pub items: Vec<RenderItem>,
    /// 背景图；`None` 是没有。
    #[serde(default)]
    #[ts(optional)]
    pub background_image: Option<BackgroundImageRef>,
    /// 动画分步：放映时先逐步显示本页的元素再翻页。
    #[serde(default)]
    pub steps: Vec<super::model::PageStep>,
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

/// 内置模板目录：分类 → 子分类 → 模板。分类、子分类、模板都只给标识，界面按标识翻译名称。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TemplateCatalog.ts")]
pub struct TemplateCatalog {
    pub categories: Vec<TemplateCategory>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TemplateCategory.ts")]
pub struct TemplateCategory {
    pub id: String,
    pub subcategories: Vec<TemplateSubcategory>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/TemplateSubcategory.ts"
)]
pub struct TemplateSubcategory {
    pub id: String,
    pub templates: Vec<TemplateSummary>,
}

/// 模板摘要：`thumbnail` 是首页缩略图用的 SVG 片段（没有外层 <svg>，坐标以 (0,0) 为左上角，画在 width × height 里），
/// 界面用 `<svg viewBox="0 0 width height" dangerouslySetInnerHTML>` 渲染。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TemplateSummary.ts")]
pub struct TemplateSummary {
    pub id: String,
    pub width: f64,
    pub height: f64,
    pub thumbnail: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/TemplateCatalogRequest.ts"
)]
pub struct TemplateCatalogRequest {
    pub zoom: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/NewFromTemplateRequest.ts"
)]
pub struct NewFromTemplateRequest {
    pub template: String,
    pub zoom: f64,
    /// 文档标题：首页按当前界面语言把模板名翻译好传进来。`None` 或空串时用引擎里的模板名。
    #[serde(default)]
    #[ts(optional)]
    pub title: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub chart_svg: Option<String>,
}

/// `doc_set_tags` 入参：给一份文档设置标签（文档级元数据，不进撤销栈）。返回最新的文档列表。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/DocSetTagsRequest.ts"
)]
pub struct DocSetTagsRequest {
    pub id: String,
    pub tags: Vec<String>,
}

/// `doc_thumbnail` 入参：要哪份文档的首页缩略图。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/DocThumbnailRequest.ts"
)]
pub struct DocThumbnailRequest {
    pub id: String,
}

/// 文档在库里的元信息（标签条 / 「打开」对话框用）：不含内容，列表一次取回。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DocumentMeta.ts")]
pub struct DocumentMeta {
    pub id: String,
    pub title: String,
    pub page_count: u32,
    /// 最近修改时间（Unix 毫秒）。
    pub updated_at: i64,
    /// 是不是开着（在标签条上）。
    pub open: bool,
    /// 文档标签（「打开」对话框按它筛选；文档级元数据，不进撤销栈）。旧后端没有这一项时按空数组算。
    #[serde(default)]
    pub tags: Vec<String>,
}

/// `doc_open` 入参：切到（或重新打开）一个文档。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DocOpenRequest.ts")]
pub struct DocOpenRequest {
    pub id: String,
    pub zoom: f64,
}

/// `doc_open` 的返回：切过去之后的场景 + 最新的文档列表。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DocOpenResult.ts")]
pub struct DocOpenResult {
    pub scene: SceneDto,
    pub docs: Vec<DocumentMeta>,
}

/// `doc_close` 入参：收起一个文档的标签。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DocCloseRequest.ts")]
pub struct DocCloseRequest {
    pub id: String,
    /// 关的是当前文档、后面还有别的开着时，引擎顺手切过去，按这个缩放下发场景。
    pub zoom: f64,
    /// 关闭当前标签后优先切换到的相邻标签。已关闭或未提供时按打开顺序选取。
    #[serde(default)]
    #[ts(optional)]
    pub successor_id: Option<String>,
}

/// `doc_close` 的返回：最新的文档列表 + 关完之后当前文档的场景（一个都没开着时为 `None`）。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DocCloseResult.ts")]
pub struct DocCloseResult {
    pub docs: Vec<DocumentMeta>,
    pub scene: Option<SceneDto>,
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
/// 朝这条边的端口连到新图形。悬浮「+」快速添加用。外侧的落点附近已经有一个能连的图形时，
/// 不新建、直接把来源连到它上面；`force_new` 为真才一定新建。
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
    #[serde(default)]
    #[ts(optional)]
    pub branch: Option<super::branches::BranchAction>,
    /// 一定新建图形：按住 Alt 点「+」时，外侧已有图形也不连过去。
    #[serde(default)]
    #[ts(optional)]
    pub force_new: Option<bool>,
    /// 悬空的线头上接图形（双击线头）：`source` 是连接线的 id，`port` 0 = 起点、1 = 终点。新图形顺着
    /// 线头的走向摆在前面，线头改钉在它上面；线头钉在图形上时什么都不做。
    #[serde(default)]
    #[ts(optional)]
    pub free_end: Option<bool>,
}

// ---- 连接点工具（自定义连接点） ----

/// 连接点工具对某个图形的自定义连接点做的一次修改（`ports_edit`）。每种各是一步撤销。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PortsAction.ts")]
pub enum PortsAction {
    /// 在图形里加一个连接点，落在页面坐标 `point` 上（引擎换算成比例坐标，夹在图形的框里）。
    Add { id: String, point: Point },
    /// 把第 `index` 个自定义连接点挪到页面坐标 `point`。
    Move {
        id: String,
        index: u32,
        point: Point,
    },
    /// 删掉第 `index` 个自定义连接点。钉在它上面的连接线不跳到别的点上：那一端留在原地，
    /// 改成按比例坐标记（仍跟着图形走）；钉在后面的自定义连接点上的连接线跟着改下标。
    Remove { id: String, index: u32 },
    /// 重置连接点：清空这个图形的全部自定义连接点（钉在它们上面的连接线同样留在原地）。
    Reset { id: String },
    /// 沿最长轮廓等分添加，不替换已经存在的点。
    Distribute { id: String, count: u32 },
    /// 指定比例坐标和名称，没有下标时追加，已有点保留原端点引用。
    Define {
        id: String,
        #[serde(default)]
        #[ts(optional)]
        index: Option<u32>,
        port: CustomPort,
    },
}

/// `ports_edit` 入参。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PortsEditRequest.ts")]
pub struct PortsEditRequest {
    pub action: PortsAction,
    pub zoom: f64,
}

// ---- my library ----

/// `symbol_save` 入参：把画布上选中的一个图形存成「我的库」里的符号。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SymbolSaveRequest.ts"
)]
pub struct SymbolSaveRequest {
    /// 选中的元素。只认恰好一个图形：多选、连接线、文本框、组合里的图形都拒收。
    pub ids: Vec<String>,
    /// 符号名称：用户填的，原样用（首尾空白去掉）。与「我的库」里已有的符号同名时替换它。
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub library: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/LibraryEdit.ts")]
pub enum LibraryEdit {
    EditSymbol {
        id: String,
        symbol: String,
        name: String,
        width: f64,
        height: f64,
    },
    Export {
        id: String,
        symbol: Option<String>,
    },
    Create {
        name: String,
    },
    Rename {
        id: String,
        name: String,
    },
    RemoveEmpty {
        id: String,
    },
    Import {
        id: String,
        json: String,
    },
}

/// 存符号的结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SymbolSaveReport.ts")]
pub struct SymbolSaveReport {
    /// 符号标识（`my_library/<符号>`）：符号目录与插入请求里都用它。
    pub id: String,
    /// 显示名称。
    pub name: String,
    /// 替换了「我的库」里的同名符号。
    pub replaced: bool,
    /// 有没有落盘：没配符号包目录时只在本次运行里有效，重启就没了。
    pub persisted: bool,
}

/// `symbol_remove` 入参：从「我的库」里删掉一个符号。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SymbolRemoveRequest.ts"
)]
pub struct SymbolRemoveRequest {
    /// 符号标识 `my_library/<符号>`。不在「我的库」里报 `not_found`。
    pub symbol: String,
}

// ---- 查找和替换 / 形状统计 ----

/// `text_find` 入参：在全部页面、全部带文字的元素里查找。空的查找内容返回空结果。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextFindRequest.ts")]
pub struct TextFindRequest {
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
    /// 全字匹配：匹配的前后不能是单词字符（字母 / 数字 / 下划线）。
    #[serde(default)]
    pub whole_word: bool,
}

/// 一处查找命中：第 `page_index` 页上 `element_id` 的文字里，从第 `start` 个字符起、长 `len` 个字符。
/// 偏移按 Unicode 字符数（不是字节）；把它原样回传给 `text_replace` 就能定位到这一处。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextHit.ts")]
pub struct TextHit {
    pub page_index: u32,
    pub element_id: String,
    pub start: u32,
    pub len: u32,
}

/// `text_replace` 的替换范围。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ReplaceScope.ts")]
pub enum ReplaceScope {
    /// 只替换 `element_id` + `start` 指定的那一处（当前命中）。
    Current,
    /// 当前活动页里的全部匹配。
    Page,
    /// 全部页面的全部匹配。
    All,
}

/// `text_replace` 入参：一次替换是一步撤销。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/TextReplaceRequest.ts"
)]
pub struct TextReplaceRequest {
    pub query: String,
    pub replacement: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    pub scope: ReplaceScope,
    /// `scope` 为 `current` 时必填：命中所在的元素。
    #[serde(default)]
    #[ts(optional)]
    pub element_id: Option<String>,
    /// `scope` 为 `current` 时必填：命中在文字里的起始字符（`TextHit.start`）。
    #[serde(default)]
    #[ts(optional)]
    pub start: Option<u32>,
    pub zoom: f64,
}

/// 某一页的元素计数（高级选项卡的「形状统计」）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PageStats.ts")]
pub struct PageStats {
    pub index: u32,
    pub name: String,
    /// 图形的个数（含符号包里的符号）。
    pub shapes: u32,
    pub connectors: u32,
    /// 文本框的个数；图形 / 连接线自带的文字不单算。
    pub texts: u32,
    /// 图片的个数。
    #[serde(default)]
    pub images: u32,
}

// ---- app settings ----
//
// 应用级设置（「选项」对话框）：不是文档状态，落在数据库的 `app_settings` 表
// （读写见 `database/dao/settings.rs`）。这里只回答两件事——有哪些设置项、默认值是什么；
// 各处取默认值时经 `EngineState::settings` 读当前生效的那一份。
// 默认值直接取自模型里写死的初始值（`TextStyle::default()` 等）：没改过设置时，行为与从前一致。

use super::model::{LineStyle, PageSize};

/// 常用页面尺寸（pt，一律写成纵向的宽 × 高，横向就是两者对调）。与前端 `src/lib/pageSizes.ts`
/// 的预设是同一张表（有测试钉着两边一致）；名称是纸型代号，不翻译。
/// 设置的出厂默认值另有一份给前端「恢复默认」用（`src/lib/defaultSettings.json`），同样有测试钉着。
pub const PAGE_PRESETS: &[(&str, f64, f64)] = &[
    ("A0", 2384.0, 3370.0),
    ("A1", 1684.0, 2384.0),
    ("A2", 1191.0, 1684.0),
    ("A3", 842.0, 1191.0),
    ("A4", 595.0, 842.0),
    ("A5", 420.0, 595.0),
    ("A6", 297.0, 420.0),
    ("B0", 2920.0, 4127.0),
    ("B1", 2064.0, 2920.0),
    ("B2", 1459.0, 2064.0),
    ("B3", 1032.0, 1459.0),
    ("B4", 729.0, 1032.0),
    ("B5", 516.0, 729.0),
    ("B6", 363.0, 516.0),
    ("Letter", 612.0, 792.0),
    ("Legal", 612.0, 1008.0),
    ("Tabloid", 792.0, 1224.0),
];

/// 撤销层数的可设范围：至少留一步，最多一千步（再多是内存里白占着整页快照）。
pub const MIN_HISTORY_LIMIT: u32 = 1;
pub const MAX_HISTORY_LIMIT: u32 = 1000;

/// 默认文字：新建的文本框、给还没有文字的图形第一次设字体时的底样式，也是场景下发的
/// `text_defaults`。对齐、行距这些不在这里设的项取模型的默认值。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/DefaultTextSettings.ts"
)]
pub struct DefaultTextSettings {
    pub font_family: String,
    pub font_size: f64,
    pub color: String,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
}

impl Default for DefaultTextSettings {
    fn default() -> Self {
        let style = TextStyle::default();
        Self {
            font_family: "Microsoft YaHei UI".to_string(),
            font_size: 10.5,
            color: style.color,
            bold: style.bold,
            italic: style.italic,
            underline: style.underline,
        }
    }
}

impl DefaultTextSettings {
    /// 夹到合法范围：字号至少 1；字体名去掉首尾空白，空了回到默认字体；不是 `#rrggbb` 的颜色回到默认值。
    fn normalized(mut self) -> Self {
        let defaults = Self::default();
        if !self.font_size.is_finite() || self.font_size < 1.0 {
            self.font_size = defaults.font_size;
        }
        self.font_family = self.font_family.trim().to_string();
        if self.font_family.is_empty() {
            self.font_family = defaults.font_family;
        }
        if !is_hex_color(&self.color) {
            self.color = defaults.color;
        }
        self
    }

    /// 对应的完整文字样式。
    pub fn text_style(&self) -> TextStyle {
        TextStyle {
            font_family: self.font_family.clone(),
            font_size: self.font_size,
            color: self.color.clone(),
            bold: self.bold,
            italic: self.italic,
            underline: self.underline,
            ..TextStyle::default()
        }
    }
}

/// 默认形状：新建图形的填充色与线条色。线宽、虚线仍是模型的初始值。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/DefaultShapeSettings.ts"
)]
pub struct DefaultShapeSettings {
    pub fill_color: String,
    pub stroke_color: String,
}

impl Default for DefaultShapeSettings {
    fn default() -> Self {
        let style = super::model::ShapeStyle::default();
        Self {
            fill_color: style.fill.color.unwrap_or_default(),
            stroke_color: style.stroke.color,
        }
    }
}

/// 默认连接线：新拉的连接线（连接线工具的手势、`connector_insert`）的线型、终点箭头、线宽与虚线。
/// 线条颜色仍是模型的初始值。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/DefaultConnectorSettings.ts"
)]
pub struct DefaultConnectorSettings {
    pub kind: ConnectorKind,
    pub end_arrow: Arrowhead,
    pub width: f64,
    pub dash: DashStyle,
}

/// 设计菜单只覆盖一个设置分组，保留选项对话框中的其他值。
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/StyleDefaultRequest.ts"
)]
pub enum StyleDefaultRequest {
    Connector { style: DefaultConnectorSettings },
    Font { family: String },
}

impl Default for DefaultConnectorSettings {
    fn default() -> Self {
        let style = LineStyle::default();
        Self {
            kind: ConnectorKind::Orthogonal,
            end_arrow: style.end_arrow,
            width: style.width,
            dash: style.dash,
        }
    }
}

impl DefaultConnectorSettings {
    /// 对应的连接线线型：起点没有箭头，颜色取模型的初始值，其余取这里的设置。
    pub fn line_style(&self) -> LineStyle {
        LineStyle {
            width: self.width.max(0.0),
            dash: self.dash,
            begin_arrow: Arrowhead::None,
            end_arrow: self.end_arrow,
            ..LineStyle::default()
        }
    }
}

/// 页面方向。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PageOrientation.ts")]
pub enum PageOrientation {
    /// 横向：长边在上边。
    #[default]
    Landscape,
    /// 纵向：长边在两侧。
    Portrait,
}

/// 默认页面：新文档与「加页」的新页面尺寸。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/DefaultPageSettings.ts"
)]
pub struct DefaultPageSettings {
    /// 纸型代号（`PAGE_PRESETS` 里的名称）。
    pub size: String,
    pub orientation: PageOrientation,
}

impl Default for DefaultPageSettings {
    fn default() -> Self {
        Self {
            size: "A4".to_string(),
            orientation: PageOrientation::Landscape,
        }
    }
}

impl DefaultPageSettings {
    /// 对应的页面尺寸；纸型对不上任何预设时退回模型的默认页面（A4 横向）。
    pub fn page_size(&self) -> PageSize {
        let Some((_, short, long)) = PAGE_PRESETS.iter().find(|(id, _, _)| *id == self.size) else {
            return PageSize::A4_LANDSCAPE;
        };
        match self.orientation {
            PageOrientation::Landscape => PageSize {
                width: *long,
                height: *short,
            },
            PageOrientation::Portrait => PageSize {
                width: *short,
                height: *long,
            },
        }
    }
}

/// 应用级设置（「选项」对话框）的整体。落库时按字段摊成 `app_settings` 表里的键值行，
/// 读的时候缺的键取默认值——给这个结构加字段，设置项就自动多出来，不用再改读写。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/AppSettings.ts")]
pub struct AppSettings {
    /// 默认文字。
    pub text: DefaultTextSettings,
    /// 默认形状。
    pub shape: DefaultShapeSettings,
    /// 默认连接线。
    pub connector: DefaultConnectorSettings,
    /// 默认页面。
    pub page: DefaultPageSettings,
    /// 撤销层数：撤销栈最多留多少步，超出的旧步骤丢掉（1–1000，见 `MIN_HISTORY_LIMIT` / `MAX_HISTORY_LIMIT`）。
    pub history_limit: u32,
    /// 可选快捷键，存命令标识与按键组合。未绑定时兼容旧设置。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub key_bindings: Option<Vec<(String, String)>>,
    // 个人词条按词典语言分开记录。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub dictionary: Option<Vec<(String, String)>>,
    /// 手绘笔迹平滑：自由曲线收尾时对采样点做一遍高斯平滑（默认开）。
    #[serde(default = "default_true")]
    pub freehand_smoothing: bool,
    /// 桌面端「外部 agent（MCP）」开关：打开后另起一个只挂 /mcp 的本机监听（默认关）。
    #[serde(default)]
    pub mcp_enabled: bool,
    /// 外部 agent 的访问令牌（固定回归测试可注入；缺省 / 太短时打开开关会随机生成，关闭时清掉）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mcp_token: Option<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            text: DefaultTextSettings::default(),
            shape: DefaultShapeSettings::default(),
            connector: DefaultConnectorSettings::default(),
            page: DefaultPageSettings::default(),
            history_limit: super::history::DEFAULT_HISTORY_LIMIT as u32,
            key_bindings: None,
            dictionary: None,
            freehand_smoothing: true,
            mcp_enabled: false,
            mcp_token: None,
        }
    }
}

/// 缺省为真的开关（旧设置里没有这一项时按开）。
fn default_true() -> bool {
    true
}

impl AppSettings {
    /// 夹到合法范围：界面与手改过的库都可能送来越界的值，进引擎之前先收一遍。
    /// 颜色不是 `#rrggbb`、线宽是负数、纸型对不上、撤销层数越界，都回到默认值。
    pub fn normalized(mut self) -> Self {
        let defaults = Self::default();
        self.text = self.text.normalized();
        if let Some(entries) = &mut self.dictionary {
            entries.retain(|(lang, word)| {
                matches!(lang.as_str(), "en" | "en-gb" | "fr" | "it" | "es" | "de")
                    && !word.is_empty()
                    && word.chars().count() <= 64
                    && !word.chars().any(char::is_whitespace)
            });
            entries.sort();
            entries.dedup();
            entries.truncate(5000);
        }
        self.dictionary = self.dictionary.filter(|v| !v.is_empty());
        self.key_bindings = self.key_bindings.filter(|keys| {
            !keys.is_empty()
                && keys.len() <= 256
                && keys
                    .iter()
                    .all(|(id, combo)| id.len() <= 64 && combo.len() <= 48)
        });
        if !is_hex_color(&self.shape.fill_color) {
            self.shape.fill_color = defaults.shape.fill_color;
        }
        if !is_hex_color(&self.shape.stroke_color) {
            self.shape.stroke_color = defaults.shape.stroke_color;
        }
        if !self.connector.width.is_finite() || self.connector.width < 0.0 {
            self.connector.width = defaults.connector.width;
        }
        if !PAGE_PRESETS.iter().any(|(id, _, _)| *id == self.page.size) {
            self.page.size = defaults.page.size;
        }
        self.history_limit = self
            .history_limit
            .clamp(MIN_HISTORY_LIMIT, MAX_HISTORY_LIMIT);
        self
    }
}

/// 是不是 `#rrggbb` 形式的颜色（六位十六进制）。
fn is_hex_color(color: &str) -> bool {
    match color.strip_prefix('#') {
        Some(digits) => digits.len() == 6 && digits.chars().all(|c| c.is_ascii_hexdigit()),
        None => false,
    }
}

// ---- 撤销 / 重做历史 ----

/// 历史下拉里的一步：做了什么（种类键，界面按 `history.<键>` 翻译）与涉及了几个元素。
/// 页面自身的增删改不涉及元素，数量是 0。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/HistoryEntry.ts")]
pub struct HistoryEntry {
    pub kind: HistoryKind,
    pub count: u32,
}

/// 撤销栈摘要（随场景下发）：只给每一步的种类与数量，不带快照。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/HistorySummary.ts")]
pub struct HistorySummary {
    /// 可撤销的步骤，从最近到最早。
    pub undo: Vec<HistoryEntry>,
    /// 可重做的步骤，从下一步到最远。
    pub redo: Vec<HistoryEntry>,
    /// 撤销步数上限（「选项」里的撤销层数）。
    pub limit: u32,
}

/// `undo_to` / `redo_to` 入参：一次撤销 / 重做多步（历史下拉里点某一行）。
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/HistoryJumpRequest.ts"
)]
pub struct HistoryJumpRequest {
    /// 跳几步（至少 1）。比栈里有的步数多就到头为止；没有可跳的步骤时什么都不做，不报错。
    pub steps: u32,
    /// 视口缩放（选中框手柄间距按屏幕像素保持恒定）。
    pub zoom: f64,
    /// 栈顶校验：给了就先核对撤销栈（深度、栈顶那一步的种类与数量，见 [`HistoryTop`]），对不上
    /// 说明调用方看到的那一步已经不是栈顶（慢命令在「引擎已提交、场景还没回包」期间又落了一步），
    /// 什么都不做：不动文档、不落库、不入重做栈。旧请求不带这一项，照旧不校验。
    #[serde(default)]
    #[ts(optional)]
    pub expect_top: Option<HistoryTop>,
}

/// 撤销栈顶那一步的「是什么」（[`HistoryJumpRequest::expect_top`]）：撤销提示条按场景摘要算出来、
/// 随「撤销」交回来，引擎核对栈顶还是不是这一步。三样都对得上才跳。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/HistoryTop.ts")]
pub struct HistoryTop {
    /// 撤销栈的深度（已入栈的步数）：1 就是只有栈顶那一步。
    pub depth: u32,
    /// 栈顶那一步的种类。
    pub kind: HistoryKind,
    /// 栈顶那一步涉及了几个元素。
    pub count: u32,
}

// ---------------------------------------------------------------------------
// 图层
// ---------------------------------------------------------------------------

/// 场景里随页面下发的图层（自下而上，第一个永远是默认层）。默认层没有标识（`id` 为 `None`）、
/// 名字是空串（界面按语言包叫它「默认图层」），始终排在最下面，删不掉、改不了名、挪不动。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LayerSummary.ts")]
pub struct LayerSummary {
    /// 图层标识；默认层为 `None`。
    pub id: Option<String>,
    /// 图层名字；默认层是空串。
    pub name: String,
    /// 隐藏的层不渲染，也点不到。
    pub visible: bool,
    /// 锁定的层里的元素不能动，只能解锁图层。
    pub locked: bool,
    /// 是不是当前层（新插入的元素进这一层）。
    pub active: bool,
    /// 未设置时参与打印。与画布上的可见性独立。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub printable: Option<bool>,
    /// 本层图元总数，隐藏或锁定不影响计数。
    #[serde(default)]
    #[ts(optional)]
    pub count: Option<u32>,
    /// 仅在本编辑视图里被隐藏（会话级，不写进文档）；文档层面的 `visible` 另算。
    #[serde(default)]
    pub view_hidden: bool,
}

impl LayerSummary {
    /// 页面的图层列表（自下而上，默认层在前）。
    pub fn of_page(page: &Page) -> Vec<Self> {
        let view_hidden = |id: Option<&str>| {
            page.view_hidden_layers
                .iter()
                .any(|hidden| hidden.as_deref() == id)
        };
        let mut out = vec![Self {
            id: None,
            name: String::new(),
            visible: page.default_layer.visible,
            locked: page.default_layer.locked,
            active: page.active_layer.is_none(),
            printable: page.default_layer.printable,
            count: Some(0),
            view_hidden: view_hidden(None),
        }];
        out.extend(page.layers.iter().map(|layer| Self {
            id: Some(layer.id.clone()),
            name: layer.name.clone(),
            visible: layer.visible,
            locked: layer.locked,
            active: page.active_layer.as_deref() == Some(layer.id.as_str()),
            printable: layer.printable,
            count: Some(0),
            view_hidden: view_hidden(Some(layer.id.as_str())),
        }));
        if page.layers.is_empty() {
            out[0].count = Some(page.elements.len() as u32);
        } else {
            let ranks: std::collections::HashMap<_, _> = page
                .layers
                .iter()
                .enumerate()
                .map(|(i, layer)| (layer.id.as_str(), i + 1))
                .collect();
            for element in &page.elements {
                let index = element
                    .base()
                    .layer_id
                    .as_deref()
                    .and_then(|id| ranks.get(id))
                    .copied()
                    .unwrap_or(0);
                *out[index].count.get_or_insert(0) += 1;
            }
        }
        out
    }
}

/// `layer_add` 入参：加一个图层（放在最上面，并设为当前层）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LayerAddRequest.ts")]
pub struct LayerAddRequest {
    /// 新图层的名字；不给（或 `None`）就用「图层-N」。
    #[serde(default)]
    #[ts(optional)]
    pub name: Option<String>,
    pub zoom: f64,
}

/// `layer_remove` 入参：删掉一个图层，未指定处理方式时保留图元并转到默认层。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LayerIdRequest.ts")]
pub struct LayerIdRequest {
    /// 要删的图层；`None`（或不给）是默认层——删不掉，引擎会报错。
    #[serde(default)]
    #[ts(optional)]
    pub id: Option<String>,
    pub zoom: f64,
    /// 转入图层，缺省为默认层。
    #[serde(default)]
    #[ts(optional)]
    pub destination: Option<String>,
    /// 仅在明确选择同时删除图元时传入已确认的数量，数量不符则取消整步。
    #[serde(default)]
    #[ts(optional)]
    pub delete_count: Option<u32>,
}

/// `layer_rename` 入参。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/LayerRenameRequest.ts"
)]
pub struct LayerRenameRequest {
    /// 要改名的图层；`None` 是默认层——没有名字可改，引擎会报错。
    #[serde(default)]
    #[ts(optional)]
    pub id: Option<String>,
    pub name: String,
    pub zoom: f64,
}

/// `layer_reorder` 入参：上移 / 下移 / 移到某个位置。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/LayerReorderRequest.ts"
)]
pub struct LayerReorderRequest {
    /// 要挪的图层；`None` 是默认层——挪不动，引擎会报错。
    #[serde(default)]
    #[ts(optional)]
    pub id: Option<String>,
    pub order: LayerOrder,
    pub zoom: f64,
}

/// `layer_set` 入参：改某一层的可见 / 锁定，或把它设为当前层。为 `None` 的项不改。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LayerSetRequest.ts")]
pub struct LayerSetRequest {
    /// 目标图层；`None`（不给）是默认层。
    #[serde(default)]
    #[ts(optional)]
    pub id: Option<String>,
    pub visible: Option<bool>,
    pub locked: Option<bool>,
    /// 给 `true` 是设为当前层；给 `false` 或 `None` 都不改当前层。
    pub active: Option<bool>,
    pub zoom: f64,
    /// 不给时保留原有打印设置。
    #[serde(default)]
    #[ts(optional)]
    pub printable: Option<bool>,
    /// 仅在本视图隐藏 / 恢复这一层（会话级，不改文档、不入撤销、不落库）；与其它字段分开使用。
    #[serde(default)]
    #[ts(optional)]
    pub view_only: Option<bool>,
}

/// `layer_move_elements` 入参：把元素移到某一层（落在新层的最上面）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/LayerMoveElementsRequest.ts"
)]
pub struct LayerMoveElementsRequest {
    /// 目标图层；`None`（不给）是默认层。
    #[serde(default)]
    #[ts(optional)]
    pub layer: Option<String>,
    /// 要移的元素；不给（`None`）就是当前选择集。成组的整组一起走；藏着的、锁定的元素不动。
    #[serde(default)]
    #[ts(optional)]
    pub ids: Option<Vec<String>>,
    pub zoom: f64,
    /// 界面只允许移入可见层。旧请求仍可向未锁定的隐藏层归档。
    #[serde(default)]
    #[ts(optional)]
    pub require_visible: Option<bool>,
}

/// `export_svg` 入参：把一页写成 SVG 文件（不给 `page` 是当前页）。
/// 指定 `thumbnail` 时仅导出对应元素的透明缩略图，仍按整页解析连接线。
#[derive(Debug, Clone, PartialEq, Default, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ExportSvgRequest.ts")]
pub struct ExportSvgRequest {
    /// 去掉页面底色（「透明背景」的图片就是照它栅格化的）。
    #[serde(default)]
    pub transparent: bool,
    /// 导出哪一页（从 0 起）；不给是当前页。「全部页」的图片逐页取它，不用来回切页。
    #[serde(default)]
    #[ts(optional)]
    pub page: Option<u32>,
    #[serde(default)]
    #[ts(optional)]
    pub thumbnail: Option<String>,
    // 只导出当前选区。调用时的目标必须与当前选区一致，不能与缩略图共用。
    #[serde(default)]
    #[ts(optional)]
    pub selection: Option<Vec<String>>,
    /// 去掉底色和背景图，不改原页。
    #[serde(default)]
    #[ts(optional)]
    pub omit_background: Option<bool>,
    /// 裁到可见图元的绘制范围。
    #[serde(default)]
    #[ts(optional)]
    pub crop: Option<bool>,
    /// 纸面网格间距，单位为 pt。
    #[serde(default)]
    #[ts(optional)]
    pub grid: Option<Point>,
    /// 按设计页宽高平铺超出纸面的内容。
    #[serde(default)]
    #[ts(optional)]
    pub paginate: Option<bool>,
    /// 把整份文档（.emage）内嵌进 SVG 的 `<metadata>`，打开这个文件就能还原。
    /// 只给单文件导出用：多页、打包、缩略图、选区都不要，免得每份各塞一遍。
    #[serde(default)]
    #[ts(optional)]
    pub embed_source: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ExportPdfRequest.ts")]
pub struct ExportPdfRequest {
    /// 源文档中的页下标，缺省导出全部页面。
    #[serde(default)]
    #[ts(optional)]
    pub pages: Option<Vec<u32>>,
    #[serde(default)]
    #[ts(optional)]
    pub omit_background: Option<bool>,
    #[serde(default)]
    #[ts(optional)]
    pub crop: Option<bool>,
    /// 按源页下标查找各页网格，保留不同的绘图比例。
    #[serde(default)]
    #[ts(optional)]
    pub grids: Option<Vec<Point>>,
    /// 按设计页宽高平铺超出纸面的内容。
    #[serde(default)]
    #[ts(optional)]
    pub paginate: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ExportDxfRequest.ts")]
pub struct ExportDxfRequest {
    /// 仅输出当前选区，缺省输出当前页。
    #[serde(default)]
    #[ts(optional)]
    pub selection: Option<Vec<String>>,
}

/// `file_save` 入参：另存为对话框 + 写文件。桌面端才有对话框；浏览器联调桥下界面走下载、不调它。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/FileSaveRequest.ts")]
pub struct FileSaveRequest {
    /// 对话框里预填的文件名；没带扩展名的话保存时补上。
    pub file_name: String,
    /// 扩展名（不带点，如 `png`）。
    pub extension: String,
    /// 文件类型过滤器的名字（如「PNG 图片」）：界面按当前语言给。
    pub filter_name: String,
    /// 要写进文件的字节。
    pub data: Vec<u8>,
    /// 直接写到这个路径、不开对话框（脚本化用；多页图片的后续文件也走它，不再逐页弹框）。
    #[serde(default)]
    pub path: Option<String>,
}

/// `file_save` 返回：有没有真的写盘、写到了哪。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/FileSaveResult.ts")]
pub struct FileSaveResult {
    pub saved: bool,
    /// 文件的完整路径；用户取消时为 `None`。
    pub path: Option<String>,
}

/// `element_link_set` 入参：给选中的元素设超链接（`link` 为 `None` 是去掉链接）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ElementLinkSetRequest.ts"
)]
pub struct ElementLinkSetRequest {
    /// 目标元素；不给（`None`）就是当前选择集。成组的不自动扩组（选择集本身已经扩过）。
    #[serde(default)]
    #[ts(optional)]
    pub ids: Option<Vec<String>>,
    /// 链接地址（http / https / mailto 或相对链接）。`None` 去掉链接。
    #[serde(default)]
    #[ts(optional)]
    pub link: Option<String>,
    pub zoom: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub links: Option<Vec<super::model::LinkEntry>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub link_click: Option<super::model::LinkClick>,
    /// 链接动作（显示 / 隐藏图层、折叠 / 展开组）。给了动作时地址可以为空。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub actions: Option<Vec<super::model::LinkAction>>,
}

/// `element_note_set` 入参：给一个元素设注释（`note` 为 `None` 或空白是删除注释）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ElementNoteSetRequest.ts"
)]
pub struct ElementNoteSetRequest {
    /// 目标元素。
    pub id: String,
    /// 注释全文（最多 2000 字符）；`None` 或清空是删除注释。
    #[serde(default)]
    #[ts(optional)]
    pub note: Option<String>,
    pub zoom: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note_content: Option<super::model::NoteContent>,
}

/// `element_tooltip_set` 入参：给一个元素设悬停提示（`tooltip` 为 `None` 或空白是删除）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ElementTooltipSetRequest.ts"
)]
pub struct ElementTooltipSetRequest {
    /// 目标元素。
    pub id: String,
    /// 提示全文（最多 500 字符，可以多行）；`None` 或清空是删除提示。
    #[serde(default)]
    #[ts(optional)]
    pub tooltip: Option<String>,
    pub zoom: f64,
}

/// `link_open` 入参：交给系统的默认浏览器打开。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LinkOpenRequest.ts")]
pub struct LinkOpenRequest {
    /// 要打开的地址：只认 http / https / mailto。
    pub url: String,
}

#[cfg(test)]
mod app_settings_tests {
    use super::*;
    use crate::engine::{
        history::DEFAULT_HISTORY_LIMIT,
        model::{PageSize, ShapeStyle},
    };

    #[test]
    fn defaults_match_the_hard_coded_initial_values() {
        // 新建用当前字体设置；模板与旧数据保留模型原有的缺省样式。
        let settings = AppSettings::default();
        assert_eq!(
            settings.text.text_style(),
            TextStyle {
                font_family: "Microsoft YaHei UI".into(),
                font_size: 10.5,
                ..TextStyle::default()
            }
        );
        assert_eq!(settings.connector.line_style(), LineStyle::default());
        assert_eq!(settings.connector.kind, ConnectorKind::Orthogonal);
        assert_eq!(settings.page.page_size(), PageSize::A4_LANDSCAPE);
        assert_eq!(
            settings.shape,
            DefaultShapeSettings {
                fill_color: ShapeStyle::default().fill.color.unwrap_or_default(),
                stroke_color: ShapeStyle::default().stroke.color,
            }
        );
        assert_eq!(settings.history_limit as usize, DEFAULT_HISTORY_LIMIT);
    }

    #[test]
    fn page_size_follows_preset_and_orientation() {
        let size = |name: &str, orientation: PageOrientation| {
            DefaultPageSettings {
                size: name.to_string(),
                orientation,
            }
            .page_size()
        };
        let a4_landscape = PageSize {
            width: 842.0,
            height: 595.0,
        };
        // A4 横向 842×595，纵向就是两者对调
        assert_eq!(size("A4", PageOrientation::Landscape), a4_landscape);
        assert_eq!(
            size("A4", PageOrientation::Portrait),
            PageSize {
                width: 595.0,
                height: 842.0
            }
        );
        assert_eq!(
            size("Letter", PageOrientation::Portrait),
            PageSize {
                width: 612.0,
                height: 792.0
            }
        );
        // 纸型对不上：退回模型的默认页面 A4 横向，不报错
        assert_eq!(size("nope", PageOrientation::Landscape), a4_landscape);
        assert_eq!(size("nope", PageOrientation::Portrait), a4_landscape);
    }

    #[test]
    fn out_of_range_values_fall_back_to_defaults() {
        let settings = AppSettings {
            text: DefaultTextSettings {
                font_family: "  ".to_string(),
                font_size: 0.0,
                color: "red".to_string(),
                bold: true,
                italic: false,
                underline: false,
            },
            shape: DefaultShapeSettings {
                fill_color: "#12".to_string(),
                stroke_color: "#191919".to_string(),
            },
            connector: DefaultConnectorSettings {
                width: -2.0,
                ..DefaultConnectorSettings::default()
            },
            page: DefaultPageSettings {
                size: "F4".to_string(),
                orientation: PageOrientation::Portrait,
            },
            history_limit: 99_999,
            key_bindings: None,
            dictionary: None,
            freehand_smoothing: false,
            mcp_enabled: false,
            mcp_token: None,
        };
        let defaults = AppSettings::default();
        let normalized = settings.normalized();
        assert_eq!(normalized.text.font_family, defaults.text.font_family);
        assert_eq!(normalized.text.font_size, defaults.text.font_size);
        assert_eq!(normalized.text.color, defaults.text.color);
        assert!(normalized.text.bold, "合法的值原样保留");
        assert_eq!(normalized.shape.fill_color, defaults.shape.fill_color);
        assert_eq!(normalized.shape.stroke_color, "#191919");
        assert_eq!(normalized.connector.width, defaults.connector.width);
        assert_eq!(normalized.page.size, "A4");
        assert_eq!(normalized.page.orientation, PageOrientation::Portrait);
        assert_eq!(normalized.history_limit, MAX_HISTORY_LIMIT);
        assert_eq!(
            AppSettings {
                history_limit: 0,
                ..AppSettings::default()
            }
            .normalized()
            .history_limit,
            MIN_HISTORY_LIMIT
        );
        // 本来就合法的设置：原样不动
        let untouched = AppSettings::default().normalized();
        assert_eq!(untouched, AppSettings::default());
    }

    /// 从 `pageSizes.ts` 里抠出 `{ id: "A4", width: 595, height: 842 }` 这样的预设行。
    fn frontend_presets(source: &str) -> Vec<(String, f64, f64)> {
        source
            .lines()
            .filter(|line| line.trim_start().starts_with("{ id:"))
            .map(|line| {
                let id = line
                    .split('"')
                    .nth(1)
                    .expect("纸型代号在引号里")
                    .to_string();
                let number = |field: &str| -> f64 {
                    let rest = line.split(&format!("{field}: ")).nth(1).expect(field);
                    rest.split(|c: char| !(c.is_ascii_digit() || c == '.'))
                        .next()
                        .expect("数字")
                        .parse()
                        .expect("尺寸是数字")
                };
                (id, number("width"), number("height"))
            })
            .collect()
    }

    #[test]
    fn frontend_default_settings_file_matches_the_engine_defaults() {
        // 前端「恢复默认」用的是 `src/lib/defaultSettings.json`：它必须与引擎的默认值一模一样，
        // 否则「恢复默认」恢复出来的是另一组值。多一个设置项、改一个默认值都要同步这个文件。
        let mut value: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/lib/defaultSettings.json"))
                .expect("defaultSettings.json 是合法 JSON");
        value.as_object_mut().expect("对象").remove("_doc");
        let frontend: AppSettings =
            serde_json::from_value(value).expect("文件的结构与 AppSettings 一致");
        assert_eq!(frontend, AppSettings::default());
    }

    #[test]
    fn old_json_without_freehand_smoothing_defaults_to_on() {
        // 旧的完整 JSON 里没有这一项：缺省按开（旧库读设置也是从默认值叠加的）
        let mut value = serde_json::to_value(AppSettings::default()).expect("序列化");
        value
            .as_object_mut()
            .expect("对象")
            .remove("freehand_smoothing");
        let missing: AppSettings = serde_json::from_value(value).expect("缺字段可读");
        assert!(missing.freehand_smoothing, "旧设置缺省为开");
        // 显式关掉的读回来还是关的
        let mut off = serde_json::to_value(AppSettings::default()).expect("序列化");
        off["freehand_smoothing"] = serde_json::Value::Bool(false);
        let kept: AppSettings = serde_json::from_value(off).expect("读回");
        assert!(!kept.freehand_smoothing);
    }

    #[test]
    fn old_json_without_recognize_reads_as_no_sketch_recognition() {
        let request: GestureBeginRequest = serde_json::from_value(serde_json::json!({
            "kind": { "kind": "connect", "start": { "kind": "free", "point": { "x": 0.0, "y": 0.0 } } },
            "x": 0.0,
            "y": 0.0,
            "zoom": 1.0
        }))
        .expect("缺 recognize 的旧请求可读");
        assert_eq!(request.recognize, None);
    }

    #[test]
    fn preset_table_matches_the_frontend_page_sizes() {
        // 两边是同一张表：前端 `src/lib/pageSizes.ts` 改了纸型，这里必须跟着改
        let source = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../src/lib/pageSizes.ts"
        ))
        .expect("读取 pageSizes.ts");
        let frontend = frontend_presets(&source);
        assert_eq!(
            frontend.len(),
            PAGE_PRESETS.len(),
            "前端预设的条数变了，同步 Rust 这边的表"
        );
        for ((id, width, height), (front_id, front_width, front_height)) in
            PAGE_PRESETS.iter().zip(frontend)
        {
            assert_eq!(
                ((*id).to_string(), *width, *height),
                (front_id, front_width, front_height)
            );
        }
    }
}

// ---- style & arrange ----

/// `quick_style_catalog` 入参：给哪个主题的快速样式；`None` 或没给时是默认主题。
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/QuickStyleRequest.ts"
)]
pub struct QuickStyleRequest {
    pub theme: Option<String>,
    /// 配色方案的下标（第一组是 0）；不给就是第 0 组。
    #[serde(default)]
    #[ts(optional)]
    pub scheme: Option<u32>,
}

/// 一套快速样式：填充、线条、文字色的组合。连接线类只管线条（没有填充面）并带两端的箭头；
/// 文本框类是文字后面的底、边框与文字色。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/QuickStyle.ts")]
pub struct QuickStyle {
    /// 主题内唯一的标识（界面高亮当前套用的那一套）。
    pub id: String,
    pub fill: Fill,
    pub stroke: Stroke,
    /// 文字色。
    pub text: String,
    /// 两端的箭头（只有连接线类给）。
    pub begin_arrow: Option<Arrowhead>,
    pub end_arrow: Option<Arrowhead>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
}

/// 当前主题的快速样式：按选择集的类型取其中一类（图形 / 连接线 / 文本框）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/QuickStyleCatalog.ts"
)]
pub struct QuickStyleCatalog {
    pub shape: Vec<QuickStyle>,
    pub connector: Vec<QuickStyle>,
    pub text: Vec<QuickStyle>,
}

#[derive(Debug, Deserialize, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SavedStyleRequest.ts"
)]
pub enum SavedStyleRequest {
    List,
    Save { element: String },
    Rename { id: String, name: String },
    Remove { id: String },
}

// ---- draw tools / clipboard ----

/// 元素种类（「按类型选择」用）：与渲染项的 `kind` 同一组取值。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ElementKindTag.ts")]
pub enum ElementKindTag {
    Shape,
    Connector,
    Text,
    Image,
}

impl ElementKindTag {
    /// 元素所属的种类。
    pub fn of(element: &Element) -> Self {
        match element {
            Element::Shape(_) => Self::Shape,
            Element::Connector(_) => Self::Connector,
            Element::Text(_) => Self::Text,
            Element::Image(_) => Self::Image,
        }
    }
}

/// `selection_by_kind` 入参：选中当前页上指定种类的未锁定元素（成组的按整组选）。给出图层列表时改为按层选择。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SelectionKindRequest.ts"
)]
pub struct SelectionKindRequest {
    pub kinds: Vec<ElementKindTag>,
    pub zoom: f64,
    /// 给了列表只按层选，列表里的 null 表示默认图层。
    #[serde(default)]
    #[ts(optional)]
    pub layer_ids: Option<Vec<Option<String>>>,
    #[serde(default)]
    #[ts(optional)]
    pub scope: Option<super::tree::TreeScope>,
    /// 仅移除选区中对应类型，保留其余项目及选择顺序。
    #[serde(default)]
    #[ts(optional)]
    pub subtract: Option<bool>,
    #[serde(default)]
    #[ts(optional)]
    pub nested: Option<bool>,
}

/// 便签簿里的一条片段（`scratch_list` / `scratch_add` / `scratch_remove` 返回的列表项）。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ScratchItem.ts")]
pub struct ScratchItem {
    pub id: String,
    /// 存入时间（Unix 毫秒）。
    pub created_at: i64,
    /// 片段里有几个元素。
    pub count: u32,
}

/// `scratch_add` 入参：把当前选中的图形存进便签簿。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ScratchAddRequest.ts"
)]
pub struct ScratchAddRequest {
    #[serde(default)]
    #[ts(optional)]
    pub zoom: Option<f64>,
}

/// `scratch_remove` 入参：删掉一条便签。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ScratchRemoveRequest.ts"
)]
pub struct ScratchRemoveRequest {
    pub id: String,
}

/// `scratch_put` 入参：把一条便签贴进当前页（`x` / `y` 给了就落到这个点，不给按默认粘贴位置）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ScratchPutRequest.ts"
)]
pub struct ScratchPutRequest {
    pub id: String,
    #[serde(default)]
    #[ts(optional)]
    pub x: Option<f64>,
    #[serde(default)]
    #[ts(optional)]
    pub y: Option<f64>,
    pub zoom: f64,
}

/// 富文本（网页等处复制的 HTML）按顺序抽出来的一块：一段文字，或一张图（data URL）。
/// 只记内容与先后，位置由引擎排。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PasteBlock.ts")]
pub enum PasteBlock {
    Text { text: String },
    Image { data_url: String },
}

/// `clipboard_import` 入参：把系统剪贴板上的内容交给引擎的剪贴板，随后等价于一次粘贴。
/// `json` 是 `clipboard_export` 导出的图形数据；`text` 是纯文本——按行拆成文本框（每个非空行一个，
/// 空行留出一行的间隔），落在 `within`（当前可视区，页面坐标）的左上角，没给可视区就落在页面左上角，
/// 宽度取它那一行的宽度。`rich` 是带图的 HTML：文字块与图片按原来的先后从落点往下排。
/// 三者给一个即可。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ClipboardImportRequest.ts"
)]
pub struct ClipboardImportRequest {
    #[serde(default)]
    pub json: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub within: Option<Bounds>,
    pub zoom: f64,
    // 异步读取开始时的文档、页面。旧调用方可省略。
    #[serde(default)]
    #[ts(optional)]
    pub target: Option<(String, String)>,
    /// 富文本块（见 [`PasteBlock`]）：给了就按它排，`json` / `text` 不看。
    #[serde(default)]
    #[ts(optional)]
    pub rich: Option<Vec<PasteBlock>>,
}

// ---- 自定义放映方案 ----

/// 手动截取的幻灯片。输入为从 (x,y) 开始的有向框，返回为正宽高的纸面区域（pt）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SlideRegion.ts")]
pub struct SlideRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub wide: bool,
}

/// 一套自定义放映方案（下发用）：名字 + 此刻要播放的页面下标，按播放顺序（同一页可以重复）。
/// 方案里存的是页面 id，这里是按当前页面顺序换算过的：已经删掉的页面不在其中。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SlideshowSummary.ts")]
pub struct SlideshowSummary {
    pub id: String,
    pub name: String,
    pub pages: Vec<u32>,
    /// 侧栏放映序列与页面一一对应，空项表示整页。旧版普通方案无此字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub regions: Option<Vec<Option<SlideRegion>>>,
}

/// `slideshow_save` 入参：新建或更新一套方案。`id` 没给是新建（追加到列表末尾）；
/// 给了就改那一套的名字与页面（重命名、改顺序都走这里）。`pages` 是页面下标，按播放顺序，
/// 越界的下标拒收；一页都没给也拒收。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SlideshowSaveRequest.ts"
)]
pub struct SlideshowSaveRequest {
    #[serde(default)]
    #[ts(optional)]
    pub id: Option<String>,
    pub name: String,
    pub pages: Vec<u32>,
    /// 保存后下发的场景按这个缩放画选中框（与其它编辑命令一致）。
    pub zoom: f64,
    /// 侧栏放映序列与页面一一对应，空项表示整页。旧版普通方案无此字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub regions: Option<Vec<Option<SlideRegion>>>,
}

/// `slideshow_remove` 入参：按 id 删掉一套方案。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/SlideshowRemoveRequest.ts"
)]
pub struct SlideshowRemoveRequest {
    pub id: String,
    /// 删除后下发的场景按这个缩放画选中框。
    pub zoom: f64,
}

// ---- fill tiles ----

/// 一种图案 / 纹理样式的平铺单元（`fill_tile_catalog` 返回）：给界面画样式网格的预览。
/// 颜色不带：预览用界面当前的前景 / 背景色，文档里的填充另有一份带颜色的（渲染项的 `pattern`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TileSummary.ts")]
pub struct TileSummary {
    /// 属于图案还是纹理。
    pub kind: super::model::FillKind,
    pub style: super::model::TileStyle,
    /// 单元的大小（pt）。
    pub width: f64,
    pub height: f64,
    /// 单元里的图形（单元坐标，只用前景色）。
    pub shapes: Vec<super::fill_tiles::TileShape>,
}
