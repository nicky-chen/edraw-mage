//! 渲染列表：把文档元素变成前端「只会照着画」的渲染项。
//!
//! 几何全部在这里算完（路径、变换、文字行位置、箭头多边形），前端只把渲染项设置到
//! SVG 节点上；导出也用同一份渲染项写 SVG（[`page_to_svg`]），保证界面与导出一致。
//!
//! 坐标约定：`path` / `marker_path` 与文字行都是「相对 (x, y) 的局部坐标」（未旋转）；
//! 前端对整个渲染项套 `translate(x, y) rotate(角度, w/2, h/2)`，镜像再加 scale。
//! 文字行不参与镜像——翻转图形时文字保持可读。

mod edge_move;
mod relation_markers;
pub(crate) use relation_markers::trim_marker;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::fill_tiles::{self, PatternPaint};
use super::geom::{element_center, Bounds, Point};
use super::groups;
use super::layers;
use super::line_jump;
use super::model::{
    Arrowhead, AutoFit, ConnectorElement, ConnectorKind, CropRect, DashStyle, Element, ElementBase,
    Endpoint, Fill, FillKind, Page, Shadow, ShadowKind, Stroke, TextAlign, TextProps, TextStyle,
    VAlign,
};
use super::placeholders::TextEnv;
use super::ports;
use super::protection::Protection;
use super::routing::{self, Route};
use super::shapes::ShapeKind;
use super::shapes::{num, shape_path, Geometry};
use super::text::{layout_text, TextMeasurer};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/RenderItemKind.ts")]
pub enum RenderItemKind {
    Shape,
    Connector,
    Text,
    Image,
}

/// 线性渐变的两个端点与颜色：端点是元素局部坐标（未旋转、未镜像）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LinearGradient.ts")]
pub struct LinearGradient {
    pub from: String,
    pub to: String,
    /// 角度（度，顺时针；0 = 自左向右，90 = 自上而下）。
    pub angle: f64,
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
}

/// 透视阴影：图形的剪影压扁、朝偏移方向错开后的那个副本，垫在图形下面画（画法见
/// [`perspective_shadow`]）。变换矩阵与渐变端点都在元素框内的局部坐标里（原点同 `path`，
/// 未旋转、未镜像）；外面套一层只平移的组挂模糊滤镜，投影方向不随图形旋转。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/PerspectiveShadow.ts"
)]
pub struct PerspectiveShadow {
    /// 剪影副本的变换：SVG `matrix(a b c d e f)` 的六个数（空格隔开），压扁与错开都在里面。
    pub matrix: String,
    /// 渐变淡出（副本自己的坐标系）：贴着图形的一端 `(x1, y1)` 是阴影色，伸得远的一端 `(x2, y2)` 透明。
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    /// 模糊滤镜的区域（外层平移组的坐标系，元素框左上角为原点）：包住压扁、错开后的剪影再加上
    /// 模糊的扩散。按外接框的百分比给的话，很扁的剪影会把模糊裁掉，所以给绝对坐标。
    pub region: Bounds,
}

/// 透视阴影的剪影竖向压到的比例（高度收到这么多，像躺在地上）。
const PERSPECTIVE_FLATTEN: f64 = 0.45;
/// 透视阴影伸出图形的量 = 阴影偏移的距离 × 这个倍数（同样的偏移，透视阴影比向外投影伸得远，
/// 才有「浮起来」的样子）。
const PERSPECTIVE_REACH: f64 = 3.0;
/// 剪影离地越远越朝偏移的横向分量斜过去：远端那条边比贴地的那条多挪「横向伸出量 × 这个倍数」。
const PERSPECTIVE_LEAN: f64 = 2.0;

/// 算透视阴影的副本（以元素框 `width` × `height` 为准，落在地上的影子那种画法）：
/// - 剪影贴着顺偏移方向的那条横边压扁：偏移朝下（或纯水平）时贴底边、朝上时贴顶边，
///   高度收到 [`PERSPECTIVE_FLATTEN`]；
/// - 顺着偏移的横向分量斜切：离地远的那条边多挪「横向伸出量 × [`PERSPECTIVE_LEAN`]」；
/// - 再朝偏移方向错开「距离 × [`PERSPECTIVE_REACH`]」。
///
/// 淡出从元素框沿偏移方向的前缘算起、再伸出一个错开量才淡尽，所以贴着图形的那一圈最浓。
/// 偏移为 0 时朝右下方、不伸出（副本整个藏在图形下面）。模糊越大，滤镜区域放得越宽。
fn perspective_shadow(base: &ElementBase, stroke_width: f64, shadow: &Shadow) -> PerspectiveShadow {
    // 先按局部旋转得到四角。剪影压扁时以画面上的上下缘为准，镜像不改变外接框。
    let frame = Bounds::from_rect(0., 0., base.width, base.height);
    let center = frame.center();
    let rotate = |p| super::geom::rotate_point(p, center, base.rotation);
    let corners = frame.corners().map(rotate);
    let bounds = Bounds::from_points(corners).expect("元素框四角");
    let (offset_x, offset_y) = (
        if shadow.offset_x.is_finite() {
            shadow.offset_x
        } else {
            0.0
        },
        if shadow.offset_y.is_finite() {
            shadow.offset_y
        } else {
            0.0
        },
    );
    let distance = offset_x.hypot(offset_y);
    let diagonal = 1.0 / 2f64.sqrt();
    let (ux, uy) = if distance > 1e-9 {
        (offset_x / distance, offset_y / distance)
    } else {
        (diagonal, diagonal)
    };
    let (shift_x, shift_y) = (
        ux * distance * PERSPECTIVE_REACH,
        uy * distance * PERSPECTIVE_REACH,
    );
    let height = bounds.height().max(1.0);
    let downward = uy >= 0.0;
    // 斜切：离地远的一边多挪 lean；除以高度得到每单位高度的横向偏移
    let lean = PERSPECTIVE_LEAN * shift_x;
    // SVG matrix(a b c d e f)：x' = a·x + c·y + e，y' = b·x + d·y + f
    let (c, d) = (
        if downward {
            -lean / height
        } else {
            lean / height
        },
        PERSPECTIVE_FLATTEN,
    );
    let edge = if downward { bounds.max_y } else { bounds.min_y };
    let (e, f) = (shift_x - c * edge, shift_y + (1. - d) * edge);
    // 淡出（先在变换后的坐标里算，再换回副本的坐标）：从元素框沿偏移方向的前缘起，
    // 伸出一个错开量才淡尽；没给偏移时留一小段，免得两端重合成全透明
    let along = corners
        .into_iter()
        .map(|p| ux * p.x + uy * p.y)
        .fold(f64::NEG_INFINITY, f64::max);
    let fade = if distance > 1e-9 {
        distance * PERSPECTIVE_REACH
    } else {
        1.0
    };
    let (nx, ny) = (ux * along, uy * along);
    let (fx, fy) = (nx + ux * fade, ny + uy * fade);
    // 副本坐标 → 变换后的坐标是上面的矩阵；这里要反过来
    let undo = |x: f64, y: f64| {
        let y = (y - f) / d;
        let p = super::geom::rotate_point(Point::new(x - e - c * y, y), center, -base.rotation);
        (
            if base.flip_h { base.width - p.x } else { p.x },
            if base.flip_v { base.height - p.y } else { p.y },
        )
    };
    let (x1, y1) = undo(nx, ny);
    let (x2, y2) = undo(fx, fy);
    let scale = shadow.scale();
    let e = e + (1. - scale) * (center.x + c * center.y);
    let f = f + (1. - scale) * d * center.y;
    let c = c * scale;
    let d = d * scale;
    let projected = frame
        .expand(stroke_width / 2.)
        .corners()
        .map(rotate)
        .map(|p| Point::new(scale * p.x + c * p.y + e, d * p.y + f));
    let region = Bounds::from_points(projected)
        .expect("剪影四角")
        .expand(shadow.blur.max(0.) * 1.5 + 1.);
    PerspectiveShadow {
        matrix: format!(
            "{} 0 {} {} {} {}",
            num(scale),
            num(c),
            num(d),
            num(e),
            num(f)
        ),
        x1,
        y1,
        x2,
        y2,
        region,
    }
    .tidied()
}

impl PerspectiveShadow {
    /// 端点取到 1e-6 pt：浮点噪声不会变成 -3e-15 这种坐标。
    fn tidied(self) -> Self {
        let tidy = |value: f64| {
            let rounded = (value * 1e6).round() / 1e6;
            if rounded == 0.0 {
                0.0
            } else {
                rounded
            }
        };
        Self {
            x1: tidy(self.x1),
            y1: tidy(self.y1),
            x2: tidy(self.x2),
            y2: tidy(self.y2),
            ..self
        }
    }
}

/// 不透明度字段的默认值（旧渲染项没有这些字段时按不透明）。
fn opaque() -> f64 {
    1.0
}

/// 一行文字：内容与位置（局部坐标），样式随行携带（同一元素可混排时无需拆项）。
/// `y` 是这一行的垂直中心（前端用 `dominant-baseline: central`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextLine.ts")]
pub struct TextLine {
    pub content: String,
    pub x: f64,
    pub y: f64,
    /// 行宽（已按字体度量算好，前端画选中背景等装饰用）。
    pub width: f64,
    /// 基线位移（pt，向上为正）：上标 / 下标用，普通文字为 0；前端照它设 `dy`。
    #[serde(default)]
    pub baseline_shift: f64,
    /// 高光色块（局部坐标）：铺在这一行文字的下面；没有高光为 `None`。
    #[serde(default)]
    pub highlight: Option<Bounds>,
    pub style: super::model::TextStyle,
    /// 局部坐标，以行首 (x, y) 为旋转中心。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rotation: Option<f64>,
}
impl TextLine {
    fn offset(&mut self, dx: f64, dy: f64) {
        self.x += dx;
        self.y += dy;
        if let Some(rect) = &mut self.highlight {
            rect.min_x += dx;
            rect.max_x += dx;
            rect.min_y += dy;
            rect.max_y += dy;
        }
    }
}

/// 断口间的连续线身。start / end 为 SVG 路径内的 ASCII 范围，
/// offset / length 按整条可见路线归一到 0..100，不把断口算成路程。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/FlowSection.ts")]
pub struct FlowSection {
    pub start: u32,
    pub end: u32,
    pub offset: f64,
    pub length: f64,
}

/// 单个元素的渲染项。路径与文字行是元素局部坐标（原点在左上角），
/// 位置与旋转通过 x / y / rotation 表达。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/RenderItem.ts")]
pub struct RenderItem {
    pub id: String,
    pub kind: RenderItemKind,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation: f64,
    /// 镜像（翻转）：只作用于图形路径与箭头，不作用于文字。
    pub flip_h: bool,
    pub flip_v: bool,
    /// 图形轮廓 / 连线路径（局部坐标）。
    pub path: Option<String>,
    /// 实心箭头等「填充绘制」的附加路径（局部坐标）。
    pub marker_path: Option<String>,
    /// 形状的细节线（局部坐标）：只描边、不填充——分隔线、折角、符号内部的线条。
    pub detail_path: Option<String>,
    /// 填充色；渐变时是起始色（画法看 `gradient`），无填充为 None。
    pub fill: Option<String>,
    /// 填充不透明度（0–1）。
    #[serde(default = "opaque")]
    pub fill_opacity: f64,
    /// 线性渐变填充（只有填充是渐变的图形 / 文本框有）。端点在元素局部坐标里（未旋转、未镜像），
    /// 前端与导出都用 `gradientUnits="userSpaceOnUse"` 照它画。
    #[serde(default)]
    pub gradient: Option<LinearGradient>,
    pub stroke: String,
    pub stroke_width: f64,
    /// 线条不透明度（0–1）。
    #[serde(default = "opaque")]
    pub stroke_opacity: f64,
    /// SVG `stroke-dasharray` 值；实线为 None。
    pub stroke_dasharray: Option<String>,
    /// 线型：给界面标出「当前值」用（画法仍看 `stroke_dasharray`）。
    pub dash: DashStyle,
    /// 阴影（只有形状有）：向外投影 / 内阴影 / 透视阴影，种类看 `shadow_kind`。界面照它画。
    pub shadow: Option<Shadow>,
    /// 锁定：不能拖动 / 缩放 / 删除；点一下能选中（用来解锁）。
    #[serde(default)]
    pub locked: bool,
    /// 所在的组；没成组为 None。
    #[serde(default)]
    pub group_id: Option<String>,
    /// 形状种类（只有形状有）：给界面标出「替换形状」的当前值用，画法仍看 `path`。
    /// 符号包里的符号不给（它的标识在 `stencil` 里）。
    pub shape: Option<ShapeKind>,
    /// 引用的符号包符号（`包/符号`，只有形状有）：同样给「替换形状」标当前值用。
    pub stencil: Option<String>,
    /// 连接线的线型（只有连接线有）：给界面标出当前值用。
    pub connector_kind: Option<ConnectorKind>,
    /// 两端的箭头（只有连接线有）：给界面标出当前值用，画法仍看 `marker_path`。
    pub begin_arrow: Option<Arrowhead>,
    pub end_arrow: Option<Arrowhead>,
    /// 文字行（图形内嵌文字、独立文本框、连接线标注）。
    pub text: Vec<TextLine>,
    /// 元素的文字样式，给界面回显字体 / 字号 / 加粗这些当前值：文字内容为空（设了样式
    /// 还没输入）也给，上下标这里是原字号（`text` 各行带的是缩小后排版用的）；元素确实
    /// 没有文字样式为 `None`。旧数据没有这个字段时按 `None`。
    #[serde(default)]
    pub text_style: Option<TextStyle>,
    /// 元素的原始文字（没排版前的内容，换行符只有用户敲的）。编辑框用它当初始内容——
    /// `text` 是排版后的视觉行，拿它拼回去会把折行写成真实换行。没有文字为 `None`。
    #[serde(default)]
    pub raw_text: Option<String>,
    /// 连接线两端的文档坐标 `[起点, 终点]`（钉在图形上时随图形变化）；其他元素为空。
    /// 前端照着画端点手柄。
    pub ends: Vec<Point>,
    /// 文字块（局部坐标，未旋转）：形状给文字区、文本框给自身、连接线给标注块——文字编辑框按它
    /// 定位与定宽。连接线没有标注时也按默认样式给一个一行高的空块，位置就是将来标注的位置。
    pub text_box: Bounds,
    /// 自动避障（只有连接线有）：给界面标出「自动避障」的当前值用。渲染项只从引擎出来，
    /// 旧场景没有这个字段时按开着算。
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub avoid: bool,
    /// 文字的自动换行（图形内嵌文字、文本框、连接线标注都有）：关掉时每段一行。编辑框照它决定
    /// 折不折行，界面照它标出「自动换行」的当前值；没有文字的元素按开。
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub text_wrap: bool,
    /// 文本框大小随不随文字走；没有文字的元素按不调整。
    #[serde(default, skip_serializing_if = "is_auto_fit_none")]
    pub auto_fit: AutoFit,
    /// 图片元素或组织图卡片照片的引用：`asset:<资源 id>`，不是能直接画的地址——前端第一次见到一个资源时
    /// 经 `asset_get` 取回字节，之后按这个 id 复用。渲染项里只带引用，手势帧就不必反复传图片数据。
    /// 旧数据没有这个字段时按 `None`。
    #[serde(default)]
    #[ts(optional)]
    pub href: Option<String>,
    /// 保护清单（「锁定」下拉里逐项的保护；`locked` 是它上面的一把全锁）：给界面回显保护清单、
    /// 决定哪些控件置灰用。一项都没开时不出现，旧场景没有这个字段时按全不保护。
    #[serde(default, skip_serializing_if = "Protection::is_empty")]
    pub protection: Protection,
    /// 透视阴影的副本（只有带透视阴影的形状有）：变换矩阵、渐变淡出与滤镜区域都算好了。
    /// 旧场景没有这个字段时为 `None`。
    #[serde(default)]
    #[ts(optional)]
    pub perspective: Option<PerspectiveShadow>,
    /// 图案 / 纹理填充（只有填充是图案 / 纹理的图形 / 文本框有）：`fill` 此时是背景色，
    /// 前景色与单元的画法在这里。旧场景没有这个字段时为 `None`。
    #[serde(default)]
    #[ts(optional)]
    pub pattern: Option<PatternPaint>,
    /// 元素超链接的地址（画布给带链接的元素画右下角角标；Cmd / Ctrl + 点击时打开）。没有为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub link: Option<String>,
    /// 链接动作（显示 / 隐藏图层、折叠 / 展开组）：点链接时由编辑器执行；没有为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub link_actions: Option<Vec<super::model::LinkAction>>,
    /// 元素注释的全文（画布给带注释的元素画左上角角标，悬浮显示它）。没有为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fill_tone: Option<super::model::FillTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fill_end_tone: Option<super::model::FillTone>,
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
    pub links: Option<Vec<super::model::LinkEntry>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note_content: Option<super::model::NoteContent>,
    /// 悬停提示（画布上指针停一会儿弹出的卡片）。没有为 `None`，不写出去。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tooltip: Option<String>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub task: Option<super::gantt::TaskView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub numbering: Option<super::topic_numbers::TopicNumbering>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lane_divider: Option<bool>,
    // 文档坐标下保守的绘制范围，仅供视口裁剪，不改变选区、吸附与自适应页面。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub paint_bounds: Option<Bounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub compound: Option<super::model::CompoundLine>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stroke_gradient: Option<LinearGradient>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stroke_outline: Option<String>,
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
    pub topic_relation: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub photo_rect: Option<[f64; 4]>,
    // 独立设置时优先于两端共用的倍率。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub begin_arrow_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub end_arrow_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub timeline_field: Option<Box<super::timeline::TimelineField>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub diagram_part: Option<Box<super::diagram_parts::DiagramPart>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub data_rule: Option<Box<super::shape_data::DataRule>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub segments: Option<Vec<routing::edit::SegmentHandle>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sketch: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub corner_radius: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub image_fill: Option<super::model::BackgroundImage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub image_fill_rect: Option<[f64; 4]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub shadow_transform: Option<String>,
    // 图层锁单独标明，界面不能用对象解锁去解除它。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub layer_locked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub map_part: Option<Box<super::data_map::MapPart>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub floor: Option<Box<super::floor::FloorPlan>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub link_click: Option<super::model::LinkClick>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flow_animation: Option<bool>,
    /// 开口箭头并入描边时，流向只用 path 的前缀。SVG 指令和数字均为 ASCII。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flow_path_end: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub flow_sections: Option<Vec<FlowSection>>,
    /// 图片的非破坏裁剪区（像素比例坐标，见 `model::CropRect`）：只画这一块、拉伸铺满元素框。
    /// 没有裁剪为 `None`；旧数据没有这个字段按整张图算。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub crop: Option<CropRect>,
    /// 折叠组的占位框（只有折叠组的占位代表有）：渲染项 `text` 为空，标签由界面按这里的组与
    /// 成员数自己写（走 i18n）。不是占位框为 `None`，不写出去；旧场景没有这个字段时按 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub placeholder: Option<PlaceholderTag>,
}

/// 折叠组占位框的标签数据（渲染项的 `placeholder`）：标签文字由界面翻译，引擎只给组与成员数。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PlaceholderTag.ts")]
pub struct PlaceholderTag {
    /// 折叠着的组。
    pub group: String,
    /// 组里的成员数。
    pub count: u32,
}

/// 渲染项里缺省为「真」的开关。这几个字段取缺省值时不出现在 JSON 里（前端按缺省值补），
/// 旧场景没有这些字段也读得回来。
fn default_true() -> bool {
    true
}

fn is_true(value: &bool) -> bool {
    *value
}

fn is_auto_fit_none(value: &AutoFit) -> bool {
    *value == AutoFit::None
}

/// 排版时可用的宽度：自动换行时就是容器内宽；不换行时无限宽——贪心折行对无限宽天然成立，
/// 每段排成一行。
fn wrap_width(text: &TextProps, inner_width: f64) -> f64 {
    if text.wrap {
        inner_width
    } else {
        f64::INFINITY
    }
}

/// 图片引用的前缀：渲染项的 `href` 是 `asset:<资源 id>`（见 [`asset_href`]）。
pub const ASSET_HREF_PREFIX: &str = "asset:";

/// 图片元素的引用（渲染项的 `href`）：`asset:<资源 id>`。
pub fn asset_href(asset_id: &str) -> String {
    format!("{ASSET_HREF_PREFIX}{asset_id}")
}

/// 文本框内边距（pt）。
pub const TEXT_PADDING: f64 = 4.0;
/// 高光色块比文字行左右各宽出这么多（pt）。
pub const HIGHLIGHT_PAD: f64 = 1.0;
/// 连接线标注的换行宽度下限（pt）：竖线自身的宽度是 0，不能按它折行。
const LABEL_MIN_WIDTH: f64 = 120.0;
/// 连接线普通标注的最小留白（pt）。
const LABEL_SIDE_GAP: f64 = 6.0;
/// 标注块之间至少隔开这么多（找空位时别的标注按外扩了它的框算）。
const LABEL_GAP: f64 = 4.0;
/// 连接线的路线按弧长取中点时的采样数（曲线）。
const CONNECTOR_LABEL_SAMPLES: usize = 24;

/// 渲染整页（按绘制顺序）。页面元素按层分段（见 [`super::layers`]），上层的自然盖住下层的；
/// 隐藏的层里的元素不画。
pub fn render_page(page: &Page, measurer: &dyn TextMeasurer, env: &TextEnv) -> Vec<RenderItem> {
    render_preview(page, measurer, None, None, env)
}

pub(crate) fn render_preview(
    page: &Page,
    measurer: &dyn TextMeasurer,
    plan: Option<&GestureRenderPlan>,
    before: Option<&[Element]>,
    env: &TextEnv,
) -> Vec<RenderItem> {
    let mut tasks = false;
    let mut items = render_elements(
        page,
        measurer,
        plan.and_then(|plan| plan.flow.as_ref()).zip(before),
        env,
        page.elements
            .iter()
            .filter(|e| groups::visible(page, e))
            .inspect(|e| tasks |= matches!(e,Element::Shape(s) if s.task.is_some())),
    );
    if tasks {
        super::gantt::annotate(&mut items);
    }
    items
}

/// 只保留上一次大图快照的呈现框，不复制页面、文字、路径或图片。
#[derive(Debug)]
pub(crate) struct SceneBase {
    pub key: String,
    pub bounds: Vec<Bounds>,
    pub content: Option<Bounds>,
}

impl SceneBase {
    // 只有图元数和顺序不变的手势可以复用。隐藏层不占可见下标。
    pub fn advance(&mut self, page: &Page, replacements: &[RenderItem], content: Option<Bounds>) {
        let visible = page.elements.iter().filter(|e| groups::visible(page, e));
        let mut changed = replacements.iter().peekable();
        for (element, slot) in visible.zip(&mut self.bounds) {
            let Some(item) = changed.peek() else {
                break;
            };
            if item.id == element.base().id {
                *slot = item.within_content(None);
                changed.next();
            }
        }
        debug_assert!(changed.next().is_none());
        self.key = super::model::new_id();
        self.content = content;
    }

    pub fn new(items: &[RenderItem], content: Option<Bounds>) -> Self {
        Self {
            key: super::model::new_id(),
            bounds: items.iter().map(|item| item.within_content(None)).collect(),
            content,
        }
    }
}

/// 手势期间只替换可能变化的图元。索引在复制、新建线之后生成，在手势落位前有效。
#[derive(Debug)]
pub(crate) struct GestureRenderPlan {
    edges: Option<edge_move::EdgeMove>,
    flow: Option<super::flow_routing::Preview>,
    pub linked: Vec<(usize, Element)>,
    pub indexed_move: Option<usize>,
    indices: Vec<usize>,
    fixed: Option<Bounds>,
    stationary: Vec<Bounds>,
    changing_edges: Vec<(usize, usize)>,
    pub source: Option<SceneBase>,
}

/// 随选区一起走的线不能吸回自己的上一帧。
pub(crate) fn follows_selection(e: &Element, moving: &std::collections::HashSet<&str>) -> bool {
    let Element::Connector(c) = e else {
        return false;
    };
    [&c.start, &c.end].into_iter().any(
        |end| matches!(end,Endpoint::Port {element_id,..} if moving.contains(element_id.as_str())),
    )
}

impl GestureRenderPlan {
    pub(crate) fn track_edges(
        &mut self,
        page: &Page,
        graph: &super::scene::SceneGraph,
        id: &str,
        base: &SceneBase,
    ) {
        if self.indexed_move.is_none() && self.linked.is_empty() {
            self.edges = edge_move::EdgeMove::new(page, graph, id, base);
        }
    }
    pub fn single_move(index: usize, fixed: Option<Bounds>) -> Self {
        Self {
            edges: None,
            flow: None,
            linked: vec![],
            indexed_move: Some(index),
            indices: vec![index],
            fixed,
            stationary: Vec::new(),
            changing_edges: Vec::new(),
            source: None,
        }
    }
    pub fn new(
        page: &Page,
        bounds: impl Iterator<Item = Bounds>,
        moving: &std::collections::HashSet<&str>,
    ) -> Self {
        let mut indices = Vec::new();
        let mut fixed = None;
        let mut stationary = Vec::new();
        let mut changing_edges = Vec::new();
        // 公式目标可能改变轮廓、端口和相邻线。保留起手快照，反向拖动时从原式重新求值。
        let mut affected_ids = moving.clone();
        let mut linked = Vec::new();
        if !moving.is_empty() {
            for (i, e) in page.elements.iter().enumerate() {
                if matches!(e,Element::Shape(s) if s.sheet_formulas.is_some()) {
                    affected_ids.insert(&e.base().id);
                    linked.push((i, e.clone()));
                }
            }
        }
        let moving = &affected_ids;
        // 编号随树的拓扑和兄弟顺序变化，断开分支时原来的编号也要消失。
        let numbered = page
            .elements
            .iter()
            .any(|e| matches!(e,Element::Shape(s) if s.numbering.is_some()));
        let obstacle = page
            .elements
            .iter()
            .any(|e| !matches!(e, Element::Connector(_)) && moving.contains(e.base().id.as_str()));
        let visible = page
            .elements
            .iter()
            .enumerate()
            .filter(|(_, e)| groups::visible(page, e));
        for ((index, element), extent) in visible.zip(bounds) {
            let direct = moving.contains(element.base().id.as_str());
            let follows = follows_selection(element, moving);
            let affected = !moving.is_empty()
                && (direct
                    || match element {
                        Element::Shape(shape) => numbered || shape.task.is_some(),
                        // 非相邻障碍也能改变直角线路径。跳线还依赖其他线的交叉位置。
                        Element::Connector(c) => {
                            page.line_jump.is_some()
                                || follows
                                || (obstacle && c.avoid && c.connector == ConnectorKind::Orthogonal)
                        }
                        _ => false,
                    });
            if !moving.is_empty() && !direct && !follows && !layers::is_locked(page, element) {
                if affected && matches!(element, Element::Connector(_)) {
                    changing_edges.push((stationary.len(), index));
                }
                stationary.push(extent);
            }
            if affected {
                indices.push(index);
            } else {
                fixed = Some(fixed.map_or(extent, |b: Bounds| b.union(extent)));
            }
        }
        Self {
            edges: None,
            linked,
            flow: super::flow_routing::Preview::new(page, moving),
            indexed_move: None,
            indices,
            fixed,
            stationary,
            changing_edges,
            source: None,
        }
    }

    // 静止图形共用起手时的呈现框；被障碍改道的其他线仍按当下的路线吸附。
    pub fn snap_bounds(&self, page: &Page) -> std::borrow::Cow<'_, [Bounds]> {
        if let Some(edges) = &self.edges {
            return std::borrow::Cow::Owned(edges.snap(
                page,
                &self.stationary,
                &self.changing_edges,
            ));
        }
        let mut bounds = std::borrow::Cow::Borrowed(self.stationary.as_slice());
        let routes = (!self.changing_edges.is_empty())
            .then(|| RouteIndex::build(page))
            .flatten();
        for &(slot, index) in &self.changing_edges {
            bounds.to_mut()[slot] = super::geom::element_bounds(&indexed_base(
                page,
                &page.elements[index],
                routes.as_ref(),
            ));
        }
        bounds
    }

    pub fn frame(
        &self,
        page: &Page,
        measurer: &dyn TextMeasurer,
        env: &TextEnv,
    ) -> (Vec<RenderItem>, Option<Bounds>) {
        self.preview_frame(page, measurer, None, env)
    }
    pub(crate) fn preview_frame(
        &self,
        page: &Page,
        measurer: &dyn TextMeasurer,
        before: Option<&[Element]>,
        env: &TextEnv,
    ) -> (Vec<RenderItem>, Option<Bounds>) {
        let preview = self.flow.as_ref().zip(before);
        if let Some(result) = self
            .edges
            .as_ref()
            .and_then(|edges| edges.frame(page, measurer, self, preview, env))
        {
            return result;
        }
        if self.indices.is_empty() {
            return (Vec::new(), self.fixed);
        }
        if let Some(i) = self.indexed_move {
            let item = render_index(page, i, measurer, &line_jump::PageJumps::of(page), env);
            let bounds = item.within_content(self.fixed);
            return (vec![item], Some(bounds));
        }
        let items = render_elements(
            page,
            measurer,
            preview,
            env,
            self.indices.iter().map(|&i| &page.elements[i]),
        );
        let bounds = content_extent(&items, self.fixed);
        (items, bounds)
    }
}

impl RenderItem {
    /// 透明图形的标签和偏离线身的标注仍是可见内容。反转两层旋转，沿真实行宽而非整个文字框命中。
    pub(crate) fn hits_text(&self, point: Point) -> bool {
        if self.text.is_empty() {
            return false;
        }
        let center = Point::new(self.width / 2., self.height / 2.);
        let local = super::geom::rotate_point(
            Point::new(point.x - self.x, point.y - self.y),
            center,
            -self.rotation,
        );
        self.text.iter().any(|line| {
            let p = if let Some(angle) = line.rotation {
                super::geom::rotate_point(local, Point::new(line.x, line.y), -angle)
            } else {
                local
            };
            let em = line.style.font_size;
            (line.width > 0.
                && p.x >= line.x
                && p.x <= line.x + line.width
                && (p.y - line.y + line.baseline_shift).abs() <= em * 0.55)
                || line.highlight.is_some_and(|h| h.contains_point(p))
        })
    }

    // 与 presented_base 相同的呈现框。连接线已布过线，不再为内容范围重新布线。
    pub(crate) fn within_content(&self, current: Option<Bounds>) -> Bounds {
        let bounds = rotate_bounds(
            Bounds::from_rect(self.x, self.y, self.width, self.height),
            Point::new(self.x + self.width / 2., self.y + self.height / 2.),
            self.rotation,
        );
        current.map_or(bounds, |b| b.union(bounds))
    }

    fn paint_extent(&self, element: &Element) -> Bounds {
        let origin = Point::new(self.x, self.y);
        let mut bounds = self.within_content(None).expand(self.stroke_width);
        if let Element::Connector(c) = element {
            let arrow =
                if c.style.begin_arrow != Arrowhead::None || c.style.end_arrow != Arrowhead::None {
                    arrow_sizes(&c.style).into_iter().fold(0., f64::max) * 1.2
                } else {
                    0.
                };
            bounds = bounds.expand(arrow.max(line_jump::JUMP_SIZE));
        }
        if let Some(shadow) = &self.shadow {
            if let Some(perspective) = &self.perspective {
                bounds = bounds.union(perspective.region.translate(origin));
            } else if shadow.shadow_kind == ShadowKind::Outer {
                let offset = Point::new(shadow.offset_x, shadow.offset_y);
                let center = Point::new(self.x + self.width / 2., self.y + self.height / 2.);
                let projection = bounds
                    .corners()
                    .map(|p| center.lerp(p, shadow.scale()).add(offset));
                bounds = bounds.union(
                    Bounds::from_points(projection)
                        .unwrap()
                        .expand(shadow.blur * 2.),
                );
            }
        }
        // 文字可能超出图形（关闭换行、路径标注、独立文字块）。先转行，再转整个元素。
        let center = Point::new(self.width / 2., self.height / 2.);
        for line in &self.text {
            let em = line.style.font_size;
            let mut rect = Bounds::from_rect(
                line.x - em,
                line.y - line.baseline_shift - em,
                line.width + 2. * em,
                2. * em,
            );
            if let Some(highlight) = line.highlight {
                rect = rect.union(highlight);
            }
            if let Some(rotation) = line.rotation {
                rect = rotate_bounds(rect, Point::new(line.x, line.y), rotation);
            }
            bounds = bounds.union(rotate_bounds(rect, center, self.rotation).translate(origin));
        }
        bounds
    }
}

fn rotate_bounds(bounds: Bounds, center: Point, rotation: f64) -> Bounds {
    if rotation == 0. {
        return bounds;
    }
    Bounds::from_points(
        bounds
            .corners()
            .map(|p| super::geom::rotate_point(p, center, rotation)),
    )
    .expect("四角构成包围盒")
}

pub(crate) fn content_extent(items: &[RenderItem], fixed: Option<Bounds>) -> Option<Bounds> {
    items
        .iter()
        .fold(fixed, |bounds, item| Some(item.within_content(bounds)))
}

fn render_elements<'a>(
    page: &Page,
    measurer: &dyn TextMeasurer,
    preview: Option<(&super::flow_routing::Preview, &[Element])>,
    env: &TextEnv,
    elements: impl Iterator<Item = &'a Element>,
) -> Vec<RenderItem> {
    // 跳线样式：整页只求一次交叉，每条连接线各取自己的跨线记号
    let jumps = line_jump::PageJumps::batch(page, preview);
    let labels = super::topic_numbers::labels(page);
    elements
        .map(|element| {
            if groups::is_placeholder(page, element) {
                render_placeholder(page, element, measurer, &jumps, env)
            } else {
                render_element(
                    page,
                    element,
                    measurer,
                    &jumps,
                    labels.get(element.base().id.as_str()).map(String::as_str),
                    env,
                )
            }
        })
        .collect()
}

/// 渲染页面上第 `i` 个元素；折叠组的占位代表画出占位框。
pub(crate) fn render_index(
    page: &Page,
    i: usize,
    measurer: &dyn TextMeasurer,
    jumps: &line_jump::PageJumps,
    env: &TextEnv,
) -> RenderItem {
    let element = &page.elements[i];
    if groups::is_placeholder(page, element) {
        render_placeholder(page, element, measurer, jumps, env)
    } else {
        render_element(page, element, measurer, jumps, None, env)
    }
}

/// 折叠组的占位框：按成员当下的外接框画一个虚线圆角框，不带文字——标签的数据（组、成员数）
/// 放在渲染项的 `placeholder` 里，文字由界面按语言写。渲染项的 id 用占位代表的元素 id
/// （拾取到它即整组）；锁定与保护清单按全组成员汇总；不参与跳线与避障。
fn render_placeholder(
    page: &Page,
    element: &Element,
    measurer: &dyn TextMeasurer,
    jumps: &line_jump::PageJumps,
    env: &TextEnv,
) -> RenderItem {
    let base = element.base();
    let group = base.group_id.as_deref().unwrap_or_default();
    let bounds = groups::placeholder_bounds(page, group)
        .unwrap_or_else(|| groups::placeholder_frame(super::geom::element_bounds(base)));
    let mut shape = super::model::ShapeElement::new(
        bounds.min_x,
        bounds.min_y,
        bounds.width(),
        bounds.height(),
        ShapeKind::RoundedRectangle,
    );
    shape.base.id = base.id.clone();
    shape.base.group_id = Some(group.to_string());
    shape.base.layer_id = base.layer_id.clone();
    let (locked, protection) = groups::placeholder_guard(page, group);
    shape.base.locked = locked;
    shape.base.protection = protection;
    shape.style.fill = Fill::none();
    shape.style.stroke.color = "#6b7280".to_string();
    shape.style.stroke.width = 1.2;
    shape.style.stroke.dash = DashStyle::Dash;
    let mut item = render_element(page, &Element::Shape(shape), measurer, jumps, None, env);
    item.placeholder = Some(PlaceholderTag {
        group: group.to_string(),
        count: groups::members(page, group).len() as u32,
    });
    item
}

/// 渲染单个元素（页面上别的元素照常参与：端点解析、避障、跨线记号都要看全页）。
/// `jumps` 是整页的跨线记号（[`line_jump::PageJumps::of`]）：渲染整页时只求一次、逐元素复用。
/// `env` 是占位符的展开环境（[`placeholders::TextEnv`]）：`raw_text` 是原文，`text` 里是展开后的。
pub fn render_element(
    page: &Page,
    element: &Element,
    measurer: &dyn TextMeasurer,
    jumps: &line_jump::PageJumps,
    prefix: Option<&str>,
    env: &TextEnv,
) -> RenderItem {
    let base = element.base();
    let mut item = match element {
        Element::Shape(shape) => {
            let mut item = base_item(base, RenderItemKind::Shape);
            // 轮廓 / 细节线 / 文字区取自元素的几何来源：内置符号，或它引用的符号包符号
            item.path = Some(shape_path(Geometry::of(shape), base.width, base.height));
            let details =
                crate::engine::shapes::shape_details(Geometry::of(shape), base.width, base.height);
            item.detail_path = (!details.is_empty()).then_some(details);
            // 文字排在形状的文字区里；没有文字（设了文字样式但还没输入）不排行
            item.data_rule = shape.data_rule.clone();
            item.map_part = shape.map_part.clone();
            item.floor = shape
                .floor
                .as_deref()
                .map(|plan| Box::new(plan.current(base.width, base.height)));
            // 页面的样式规则按属性值叠加填充 / 线条 / 文字样式（`page.style_rules`）；
            // 图形自己的条件填色盖在它上面
            let ruled =
                super::style_rules::apply(page.style_rules.as_deref().unwrap_or_default(), shape);
            let conditional = super::shape_data::conditional_fill(shape);
            paint_fill(
                &mut item,
                conditional
                    .as_ref()
                    .or(ruled.fill.as_ref())
                    .unwrap_or(&shape.style.fill),
                base.width,
                base.height,
            );
            item.corner_radius = shape.style.stroke.corner_radius;
            item.sketch = shape.style.stroke.sketch;
            if item.sketch == Some(true) {
                super::sketch::draw(&mut item.path);
                super::sketch::draw(&mut item.detail_path);
            }
            paint_stroke(
                &mut item,
                ruled.stroke.as_ref().unwrap_or(&shape.style.stroke),
            );
            if let Some(photo) = super::org::visible_photo(shape) {
                if super::timeline::photo_slot(shape) {
                    let (w, h) = (f64::from(photo.width), f64::from(photo.height));
                    let scale = (base.width / w).min(base.height / h);
                    let (w, h) = (w * scale, h * scale);
                    item.photo_rect = Some([(base.width - w) / 2., (base.height - h) / 2., w, h]);
                    item.href = Some(asset_href(&photo.asset_id));
                } else if let Some((rect, divider)) =
                    Geometry::of(shape).photo_slot(base.width, base.height, photo)
                {
                    item.photo_rect = Some([rect.min_x, rect.min_y, rect.width(), rect.height()]);
                    item.detail_path = Some(divider);
                    item.href = Some(asset_href(&photo.asset_id));
                }
            }
            item.vertical_lane = shape.vertical_lane;
            item.topic_mark = shape.topic_mark;
            item.diagram_part = shape.part.clone();
            item.table_cell = super::table::CellSpan::of(shape).map(Box::new);
            if let Some(span) = item.table_cell.as_ref().filter(|s| s.edges.is_some()) {
                let path = span.border_path(base.width, base.height);
                item.stroke_outline = if path.is_empty() || item.stroke_width <= 0. {
                    item.stroke_width = 0.;
                    None
                } else {
                    outline_with_pen(&item, &path, item.compound.unwrap_or_default())
                };
            }
            item.task = super::gantt::view(page, shape);
            item.numbering = shape.numbering;
            if item.task.is_some() {
                item.marker_path = super::gantt::marker(shape);
            } else if let Some(header) = shape.gantt_header {
                item.marker_path = header.ticks(base.width, base.height);
            }
            item.shadow = shape.style.shadow.clone();
            // 符号包里的符号不在内置形状里：当前值靠 `stencil` 标
            item.shape = if shape.stencil.is_some() || shape.outline.is_some() {
                None
            } else {
                Some(shape.shape)
            };
            item.stencil = shape.stencil.clone();
            item.raw_text = shape.text.as_ref().map(|text| text.content.clone());
            // 文字区跟着翻转：路径是镜像画的，不对称的形状翻过去后文字区还在它自己的那一侧
            let frame = super::shapes::shape_text_box(shape);
            let (x, y, width, height) = (frame.min_x, frame.min_y, frame.width(), frame.height());
            item.text_box = frame;
            // 空文字（设了文字样式但还没输入）不排行；文字排在形状的文字区里
            // 文字样式不论有没有内容都带出去：功能区回显靠它（设了样式还没输入文字时 `text` 是空的）
            item.text_style = shape
                .text
                .as_ref()
                .map(|text| ruled_text(text.style.clone(), &ruled));
            if let Some(text) = &shape.text {
                item.text_wrap = text.wrap;
                item.auto_fit = text.auto_fit;
            }
            let marker = shape.topic_mark.map(|m| m.prefix()).unwrap_or_default();
            let floor_label;
            let empty;
            let content = if let Some(plan) = &item.floor {
                let mut label = shape.text.clone().unwrap_or_else(|| {
                    TextProps::new(
                        "",
                        TextStyle {
                            font_size: 10.,
                            ..Default::default()
                        },
                    )
                });
                let caption = plan.caption();
                if !caption.is_empty() {
                    if !label.content.is_empty() {
                        label.content.push('\n');
                    }
                    label.content.push_str(&caption);
                }
                label.wrap = false;
                let limit = (base.width * 0.76
                    / (label
                        .content
                        .lines()
                        .map(|line| line.chars().count())
                        .max()
                        .unwrap_or(1)
                        .max(1) as f64
                        * 0.62))
                    .min(base.height * 0.48 / (label.content.lines().count().max(1) as f64 * 1.35));
                label.style.font_size = label.style.font_size.min(limit).max(1.);
                floor_label = label;
                Some(&floor_label)
            } else if !marker.is_empty() && shape.text.is_none() {
                empty = TextProps::new("", TextStyle::default());
                Some(&empty)
            } else {
                shape.text.as_ref()
            };
            if let Some(text) =
                content.filter(|text| !text.content.is_empty() || !marker.is_empty())
            {
                let mut display;
                let count = super::diagram_parts::count_in(page, element);
                // 占位符按显示文本展开（raw_text 在前面取的是原文，编辑框回显不受影响）
                let expanded = super::placeholders::expand(&text.content, base, page, env);
                let text = if expanded.is_some()
                    || prefix.is_some()
                    || !marker.is_empty()
                    || count.is_some()
                    || ruled.text_color.is_some()
                    || ruled.bold.is_some()
                {
                    display = text.clone();
                    display.content = format!(
                        "{marker}{}{}",
                        prefix.unwrap_or_default(),
                        expanded.as_deref().unwrap_or(&text.content)
                    );
                    // 页面规则改到的文字色 / 加粗：排版按改后的样式来（加粗会变宽）
                    display.style = ruled_text(display.style.clone(), &ruled);
                    if let Some(n) = count {
                        display.content.push_str(&format!("  ·  {n}"));
                    }
                    &display
                } else {
                    text
                };
                let mut lines = text_lines(width, height, text, measurer);
                for line in &mut lines {
                    line.offset(x, y);
                }
                item.text = lines;
            }
            item
        }
        Element::Text(text) => {
            let mut item = base_item(base, RenderItemKind::Text);
            // 文本框文字后面的底与边框：没有 `path`（命中与选中框仍按元素框算），画法靠这几个字段
            paint_fill(&mut item, &text.style.fill, base.width, base.height);
            paint_stroke(&mut item, &text.style.stroke);
            // 占位符在显示文本里展开；raw_text 保持原文
            let shown =
                super::placeholders::expand(&text.text.content, base, page, env).map(|content| {
                    TextProps {
                        content,
                        ..text.text.clone()
                    }
                });
            item.text = text_lines(
                base.width,
                base.height,
                shown.as_ref().unwrap_or(&text.text),
                measurer,
            );
            item.raw_text = Some(text.text.content.clone());
            item.text_style = Some(text.text.style.clone());
            item.text_wrap = text.text.wrap;
            item.auto_fit = text.text.auto_fit;
            item
        }
        Element::Image(image) => render_image(base, image),
        Element::Connector(connector) => {
            let mut item = render_connector(page, base, connector, measurer, jumps, env);
            item.lane_divider = connector.lane_divider;
            item.topic_relation = connector.topic_relation;
            item
        }
    };
    if layers::layer_locked(page, base.layer_id.as_deref()) {
        item.layer_locked = Some(true);
        item.locked = true;
    }
    // 图形和图片共用投影变换。先建副本再计算绘制范围，视口边缘不能裁掉渐隐部分。
    if let Some(shadow) = item
        .shadow
        .as_ref()
        .filter(|s| s.shadow_kind == ShadowKind::Perspective)
    {
        item.perspective = Some(perspective_shadow(base, item.stroke_width, shadow));
    }
    if let Some(s) = item
        .shadow
        .as_ref()
        .filter(|s| s.shadow_kind != ShadowKind::Perspective && s.scale() != 1.)
    {
        let k = s.scale();
        item.shadow_transform = Some(format!(
            "translate({} {}) scale({}) ",
            num((1. - k) * base.width / 2.),
            num((1. - k) * base.height / 2.),
            num(k)
        ));
    }
    item.paint_bounds = Some(item.paint_extent(element));
    item
}

/// 图片：外框的矩形路径当边框（线宽 0 就看不见），图片本身按 `href` 取；`fill` 为空（图片没有填充）。
fn render_image(base: &ElementBase, image: &super::model::ImageElement) -> RenderItem {
    let mut item = base_item(base, RenderItemKind::Image);
    item.path = Some(format!(
        "M0 0 H{} V{} H0 Z",
        num(base.width),
        num(base.height)
    ));
    paint_stroke(&mut item, &image.style.stroke);
    item.shadow = image.style.shadow.clone();
    item.href = Some(asset_href(&image.asset_id));
    // 坏数据（越界、非有限数）当作没有裁剪；整张图也算没有
    item.crop = image.crop.and_then(CropRect::sanitized);
    item
}

fn base_item(base: &ElementBase, kind: RenderItemKind) -> RenderItem {
    RenderItem {
        corner_radius: None,
        image_fill_rect: None,
        id: base.id.clone(),
        kind,
        x: base.x,
        y: base.y,
        width: base.width,
        height: base.height,
        rotation: base.rotation,
        flip_h: base.flip_h,
        flip_v: base.flip_v,
        path: None,
        marker_path: None,
        detail_path: None,
        fill: None,
        fill_opacity: 1.0,
        gradient: None,
        stroke: String::new(),
        stroke_width: 0.0,
        stroke_opacity: 1.0,
        stroke_dasharray: None,
        dash: DashStyle::Solid,
        shadow: None,
        locked: base.locked,
        group_id: base.group_id.clone(),
        shape: None,
        stencil: None,
        connector_kind: None,
        begin_arrow: None,
        end_arrow: None,
        text: Vec::new(),
        text_style: None,
        raw_text: None,
        ends: Vec::new(),
        avoid: true,
        text_wrap: true,
        auto_fit: AutoFit::None,
        text_box: Bounds::from_rect(0.0, 0.0, base.width, base.height),
        href: None,
        protection: base.protection,
        perspective: None,
        pattern: None,
        link: base
            .link
            .as_ref()
            .map(|link| link.url.clone())
            .filter(|url| !url.is_empty()),
        link_actions: base.link.as_ref().and_then(|link| link.actions.clone()),
        note: base.note.clone(),
        note_content: base.note_content.clone(),
        tooltip: base.tooltip.clone(),
        shape_number: base.shape_number,
        attachments: base.attachments.clone(),
        properties: base.properties.clone(),
        task: None,
        numbering: None,
        lane_divider: None,
        topic_relation: None,
        paint_bounds: None,
        link_click: base.link.as_ref().and_then(|link| link.link_click),
        links: base.link.as_ref().and_then(|link| link.links.clone()),
        line_cap: None,
        arrow_scale: None,
        begin_arrow_scale: None,
        end_arrow_scale: None,
        sketch: None,
        layer_locked: None,
        timeline_field: base.timeline.clone(),
        diagram_part: None,
        data_rule: None,
        map_part: None,
        floor: None,
        segments: None,
        compound: None,
        stroke_gradient: None,
        stroke_outline: None,
        table_cell: None,
        vertical_lane: None,
        topic_mark: None,
        photo_rect: None,
        fill_tone: None,
        fill_end_tone: None,
        shadow_transform: None,
        flow_animation: None,
        flow_path_end: None,
        flow_sections: None,
        image_fill: None,
        crop: None,
        placeholder: None,
    }
}

/// 把填充写进渲染项：颜色 / 不透明度，渐变再多给一份端点，图案 / 纹理给整份单元。
fn paint_fill(item: &mut RenderItem, fill: &Fill, width: f64, height: f64) {
    match fill.kind {
        FillKind::Pattern | FillKind::Texture => {
            // 前景色与单元都在才画图案；缺了数据（不该发生）退回单色，内容不丢
            if let (Some(foreground), Some(tile), Some(style)) =
                (fill.flat_color(), fill.tile.as_ref(), fill.tile_style())
            {
                item.fill = Some(tile.background.clone());
                item.pattern = Some(fill_tiles::paint(
                    fill.kind,
                    style,
                    foreground,
                    &tile.background,
                ));
            } else {
                item.fill = fill.flat_color().map(str::to_string);
            }
        }
        _ => item.fill = fill.flat_color().map(str::to_string),
    }
    if fill.kind == FillKind::Image {
        item.image_fill = fill
            .image
            .as_deref()
            .cloned()
            .filter(|i| i.valid_dimensions());
        item.image_fill_rect = item.image_fill.as_ref().map(|i| i.placement(width, height));
    }
    item.fill_tone.clone_from(&fill.tone);
    item.fill_end_tone.clone_from(&fill.end_tone);
    item.fill_opacity = fill.opacity.clamp(0.0, 1.0);
    // 只有渐变才带端点；渐变缺了数据（不该发生）就按起始色到起始色的渐变画，等于单色
    item.gradient = match fill.kind {
        FillKind::None
        | FillKind::Solid
        | FillKind::Pattern
        | FillKind::Texture
        | FillKind::Image => None,
        FillKind::Gradient => {
            let to = fill
                .gradient
                .as_ref()
                .map(|gradient| gradient.to.as_str())
                .or(fill.flat_color())
                .unwrap_or("#000000");
            let angle = fill
                .gradient
                .as_ref()
                .map_or(0.0, |gradient| gradient.angle);
            let (x1, y1, x2, y2) = gradient_endpoints(width, height, angle);
            Some(LinearGradient {
                from: fill.flat_color().unwrap_or(to).to_string(),
                to: to.to_string(),
                angle,
                x1,
                y1,
                x2,
                y2,
            })
        }
    };
}

/// 把线条写进渲染项：颜色 / 粗细 / 虚线 / 不透明度。无线条就是粗细 0（颜色照给：
/// 界面取色时顺手把线找回来要用）。
fn paint_stroke(item: &mut RenderItem, stroke: &Stroke) {
    item.stroke = stroke.color.clone();
    item.line_cap = stroke.line_cap;
    item.stroke_width = stroke.width.max(0.0);
    item.stroke_opacity = stroke.opacity.clamp(0.0, 1.0);
    item.stroke_dasharray = dasharray(stroke.dash, stroke.width);
    item.dash = stroke.dash;
    decorate_line(item, stroke.compound, stroke.line_gradient.as_ref());
}

// 同一条描边的多层轮廓用奇偶规则留出透明间隙。总宽和中心线不变，命中、箭头和选框沿用原路径。
fn decorate_line(
    item: &mut RenderItem,
    compound: Option<super::model::CompoundLine>,
    gradient: Option<&super::model::LinearGradientFill>,
) {
    item.compound = compound;
    item.stroke_gradient = gradient.map(|g| {
        let (x1, y1, x2, y2) = gradient_endpoints(item.width, item.height, g.angle);
        LinearGradient {
            from: item.stroke.clone(),
            to: g.to.clone(),
            angle: g.angle,
            x1,
            y1,
            x2,
            y2,
        }
    });
    if compound.unwrap_or_default() != super::model::CompoundLine::Single && item.stroke_width > 0.
    {
        item.stroke_outline = stroke_outline(item);
    }
}

pub(super) fn stroke_outline(item: &RenderItem) -> Option<String> {
    use kurbo::{BezPath, Rect, Shape};
    let path = if let Some(d) = &item.path {
        BezPath::from_svg(d).ok()?
    } else if item.kind == RenderItemKind::Text {
        Rect::new(0., 0., item.width, item.height).to_path(0.1)
    } else {
        return None;
    };
    outline_with_pen(item, &path, item.compound.unwrap_or_default())
}

pub(super) fn detail_outline(item: &RenderItem, d: &str) -> Option<String> {
    let path = kurbo::BezPath::from_svg(d).ok()?;
    outline_with_pen(item, &path, super::model::CompoundLine::Single)
}

fn outline_with_pen(
    item: &RenderItem,
    path: &kurbo::BezPath,
    compound: super::model::CompoundLine,
) -> Option<String> {
    use super::model::{CompoundLine, LineCap};
    use kurbo::{BezPath, Cap, Join, Stroke, StrokeOpts};
    let ratios: &[f64] = match compound {
        CompoundLine::Single => &[1.],
        CompoundLine::Double => &[1., 1. / 3.],
        CompoundLine::Triple => &[1., 0.6, 0.2],
    };
    let cap = match item.line_cap.unwrap_or_default() {
        LineCap::Butt => Cap::Butt,
        LineCap::Round => Cap::Round,
        LineCap::Square => Cap::Square,
    };
    let mut contours = BezPath::new();
    for ratio in ratios {
        let pen = Stroke::new(item.stroke_width * ratio)
            .with_join(Join::Round)
            .with_caps(cap)
            .with_dashes(
                0.,
                item.stroke_dasharray
                    .iter()
                    .flat_map(|s| s.split([',', ' ']))
                    .filter_map(|x| x.parse::<f64>().ok())
                    .filter(|x| *x > 0.),
            );
        contours.extend(kurbo::stroke(
            path.iter(),
            &pen,
            &StrokeOpts::default(),
            0.05,
        ));
    }
    (!contours.is_empty()).then(|| contours.to_svg())
}

/// 线性渐变两个端点的局部坐标：从元素中心沿 `angle` 方向各伸出一半渐变线。
/// 渐变线长 `|w·cos| + |h·sin|`，与 CSS 线性渐变一致——起始色 / 终止色的等色线正好经过元素
/// 的边（0° / 90°）或角点（斜向；正方形的对角线两端就是两个角）。结果取到 1e-6 pt。
pub fn gradient_endpoints(width: f64, height: f64, angle: f64) -> (f64, f64, f64, f64) {
    let theta = angle.to_radians();
    let (cos, sin) = (theta.cos(), theta.sin());
    let half = (width * cos.abs() + height * sin.abs()) / 2.0;
    let (cx, cy) = (width / 2.0, height / 2.0);
    // 取到 1e-6 pt：sin(90°) 的浮点噪声不会变成 -3e-15 这种端点
    let tidy = |value: f64| {
        let rounded = (value * 1e6).round() / 1e6;
        if rounded == 0.0 {
            0.0
        } else {
            rounded
        }
    };
    (
        tidy(cx - cos * half),
        tidy(cy - sin * half),
        tidy(cx + cos * half),
        tidy(cy + sin * half),
    )
}

/// 在给定盒子里排文字（图形内嵌文字与独立文本框共用）：内边距 + 对齐 + 垂直对齐。
// 复用横排的换行、缩进、列表和段落规则，竖排沿列按字素等距前进。
struct VerticalAdvance;
impl TextMeasurer for VerticalAdvance {
    fn measure(&self, font: &TextStyle, content: &str) -> f64 {
        use unicode_segmentation::UnicodeSegmentation;
        content.graphemes(true).count() as f64 * font.font_size
    }
}
pub(crate) fn vertical_width(text: &TextProps, height: f64) -> f64 {
    let (style, _) = super::text::script_adjusted(&text.style);
    let limit = wrap_width(text, (height - 2. * TEXT_PADDING).max(0.));
    layout_text(&VerticalAdvance, &style, &text.content, limit).height + 2. * TEXT_PADDING
}

fn vertical_lines(
    inner_w: f64,
    inner_h: f64,
    text: &TextProps,
    measurer: &dyn TextMeasurer,
) -> Vec<TextLine> {
    use unicode_segmentation::UnicodeSegmentation;
    let (style, shift) = super::text::script_adjusted(&text.style);
    let laid = layout_text(
        &VerticalAdvance,
        &style,
        &text.content,
        wrap_width(text, inner_h),
    );
    let left = TEXT_PADDING
        + match style.align {
            TextAlign::Left | TextAlign::Justify => 0.,
            TextAlign::Center => (inner_w - laid.height) / 2.,
            TextAlign::Right => inner_w - laid.height,
        };
    let mut result = Vec::new();
    for (i, col) in laid.lines.iter().enumerate() {
        let center = left + laid.height - laid.tops[i] - laid.line_height / 2. + shift;
        let extra =
            (inner_h - laid.widths[i] - laid.indents[i] - style.indent_right.unwrap_or_default())
                .max(0.);
        let mut y = TEXT_PADDING
            + laid.indents[i]
            + match style.v_align {
                VAlign::Top => 0.,
                VAlign::Middle => extra / 2.,
                VAlign::Bottom => extra,
            };
        super::text::visit_runs(&style, col, |run, part| {
            for glyph in part.graphemes(true) {
                let width = measurer.measure(run, glyph);
                result.push(TextLine {
                    content: glyph.into(),
                    x: center - width / 2.,
                    y: y + run.font_size / 2.,
                    width,
                    rotation: None,
                    baseline_shift: 0.,
                    highlight: style.highlight.as_ref().map(|_| Bounds {
                        min_x: center - laid.line_height / 2.,
                        max_x: center + laid.line_height / 2.,
                        min_y: y,
                        max_y: y + run.font_size,
                    }),
                    style: run.clone(),
                });
                y += run.font_size + style.tracking();
            }
        });
    }
    result
}

/// 页面规则改到的文字样式（文字色 / 加粗）套到排版与回显用的样式上；规则没管文字就原样返回。
fn ruled_text(mut style: TextStyle, ruled: &super::style_rules::Ruled) -> TextStyle {
    if let Some(color) = &ruled.text_color {
        style.color = color.clone();
    }
    if let Some(bold) = ruled.bold {
        style.bold = bold;
    }
    style
}

fn text_lines(
    box_width: f64,
    box_height: f64,
    text: &TextProps,
    measurer: &dyn TextMeasurer,
) -> Vec<TextLine> {
    let inner_w = (box_width - 2.0 * TEXT_PADDING).max(0.0);
    let inner_h = (box_height - 2.0 * TEXT_PADDING).max(0.0);
    if text.style.vertical() {
        return vertical_lines(inner_w, inner_h, text, measurer);
    }
    // 上下标：字号缩小、基线抬升 / 下沉；排版与渲染项都用缩小后的样式
    let (style, shift) = super::text::script_adjusted(&text.style);
    // 「缩小文字以适应」（AutoFit::ShrinkText）：装不下时缩小字号，盒子不变——高度跟随
    // 由 ResizeShape 负责，这里只缩不涨。竖排已在前面分流、不缩；连接线标注的块本来就
    // 按文字排（`render_connector` 先排版再定块），装得下、天然不触发。
    let style = (text.auto_fit == AutoFit::ShrinkText)
        .then(|| super::text::shrink_style_to_fit(measurer, text, inner_w, inner_h))
        .flatten()
        .unwrap_or(style);
    let laid = layout_text(measurer, &style, &text.content, wrap_width(text, inner_w));
    let top = TEXT_PADDING
        + match text.style.v_align {
            VAlign::Top => 0.0,
            VAlign::Middle => ((inner_h - laid.height) / 2.0).max(0.0),
            VAlign::Bottom => (inner_h - laid.height).max(0.0),
        };
    let rows = laid
        .lines
        .iter()
        .zip(&laid.widths)
        .zip(&laid.indents)
        .enumerate()
        .map(|(index, ((line, width), indent))| {
            // 列表续行先让出符号的位置，再在这个更窄的区域里对齐
            let room = inner_w - indent - style.indent_right.unwrap_or_default();
            let x = TEXT_PADDING
                + indent
                + match style.align {
                    TextAlign::Left | TextAlign::Justify => 0.0,
                    TextAlign::Center => (room - width) / 2.0,
                    TextAlign::Right => room - width,
                };
            let y = top + laid.tops[index] + laid.line_height * 0.5;
            TextLine {
                content: line.clone(),
                x,
                y,
                width: *width,
                rotation: None,
                baseline_shift: shift,
                highlight: text.style.highlight.as_ref().map(|_| {
                    // 色块跟着基线走：抬升 / 下沉多少，色块就挪多少
                    let half = laid.line_height / 2.0;
                    Bounds {
                        min_x: x - HIGHLIGHT_PAD,
                        min_y: y - shift - half,
                        max_x: x + width + HIGHLIGHT_PAD,
                        max_y: y - shift + half,
                    }
                }),
                style: style.clone(),
            }
        });
    if style.tracking() != 0. || style.align == TextAlign::Justify {
        use unicode_segmentation::UnicodeSegmentation;
        let mut result = Vec::new();
        for (index, row) in rows.enumerate() {
            let room = inner_w - laid.indents[index] - style.indent_right.unwrap_or_default();
            let spare = if style.align == TextAlign::Justify && laid.continued[index] {
                (room - row.width).max(0.)
            } else {
                0.
            };
            let spaces = row
                .content
                .graphemes(true)
                .filter(|s| s.trim().is_empty())
                .count();
            let count = if spaces > 0 {
                spaces
            } else {
                row.content.graphemes(true).count().saturating_sub(1)
            };
            let extra = spare / (count.max(1) as f64);
            let mut x = row.x;
            super::text::visit_runs(&style, &row.content, |run, part| {
                for g in part.graphemes(true) {
                    let width = measurer.measure(run, g);
                    let advance = width
                        + style.tracking()
                        + if spaces == 0 || g.trim().is_empty() {
                            extra
                        } else {
                            0.
                        };
                    result.push(TextLine {
                        content: g.into(),
                        x,
                        y: row.y,
                        width,
                        rotation: None,
                        style: run.clone(),
                        baseline_shift: shift,
                        highlight: row.highlight.map(|mut rect| {
                            rect.min_x = x - HIGHLIGHT_PAD;
                            rect.max_x =
                                (x + advance).min(row.x + row.width + spare).max(x + width)
                                    + HIGHLIGHT_PAD;
                            rect
                        }),
                    });
                    x += advance;
                }
            });
        }
        return result;
    }
    if style.western_font.is_none() {
        return rows.collect();
    }
    let mut result = Vec::new();
    for row in rows {
        let mut x = row.x;
        super::text::visit_runs(&style, &row.content, |run, part| {
            let width = measurer.measure(run, part);
            result.push(TextLine {
                x,
                width,
                content: part.to_owned(),
                style: run.clone(),
                highlight: row.highlight.map(|mut rect| {
                    rect.min_x = x - if x == row.x { HIGHLIGHT_PAD } else { 0.0 };
                    rect.max_x = x
                        + width
                        + if x + width >= row.x + row.width - 1e-6 {
                            HIGHLIGHT_PAD
                        } else {
                            0.0
                        };
                    rect
                }),
                y: row.y,
                rotation: None,
                baseline_shift: row.baseline_shift,
            });
            x += width;
        });
    }
    result
}

/// 文本框装下全部文字需要的高度（pt）：按给定宽度排版后的行高总和 + 上下内边距。
/// 至少是一行（空内容也是一行）。与 [`text_lines`] 用同一个排版，提交文字后按它定高度。
pub(crate) fn text_block_height(measurer: &dyn TextMeasurer, text: &TextProps, width: f64) -> f64 {
    let (style, _) = super::text::script_adjusted(&text.style);
    if style.vertical() {
        return layout_text(&VerticalAdvance, &style, &text.content, f64::INFINITY).width
            + 2. * TEXT_PADDING;
    }
    let inner_w = (width - 2.0 * TEXT_PADDING).max(0.0);
    layout_text(measurer, &style, &text.content, wrap_width(text, inner_w)).height
        + 2.0 * TEXT_PADDING
}

/// 连接线：解析端点（钉在元素上会随几何变化）→ 布线 → 局部路径 + 箭头。
fn render_connector(
    page: &Page,
    base: &ElementBase,
    connector: &super::model::ConnectorElement,
    measurer: &dyn TextMeasurer,
    jumps: &line_jump::PageJumps,
    env: &TextEnv,
) -> RenderItem {
    // 自动线在预览时只替换绘制路线，端点和标注也必须跟随这条路线。
    let route = jumps.route_of(page, connector);
    let (start, end) = match &route {
        Route::Polyline(points) if points.len() >= 2 => (points[0], points[points.len() - 1]),
        _ => {
            let (start, end, _, _) = match &jumps.index {
                Some(idx) => resolve_ends(
                    idx.targets(page, &connector.start),
                    idx.targets(page, &connector.end),
                    connector,
                ),
                None => connector_ends(&page.elements, connector),
            };
            (start, end)
        }
    };
    // 跳线样式：页面开了，自动布线的直角折线就在与别的连接线交叉处画跨线记号（弧 / 断口）。
    // 路径与标注位置都按画出来的线（`line_jump`）；位置与尺寸仍取路线的包围盒——记号最多探出
    // 路线一点，选中框、框选、吸附照旧按不带记号的路线算
    let bounds = route_bounds(&route);
    let origin = Point::new(bounds.min_x, bounds.min_y);
    let drawn = jumps.drawn(connector, &route);
    let (line, marker) = drawn.paths(origin, &connector.style);

    let mut item = base_item(base, RenderItemKind::Connector);
    // 连接线的位置与尺寸取路线的包围盒（模型里的 base 几何对连线只是占位）
    item.x = origin.x;
    item.y = origin.y;
    item.width = bounds.width().max(1.0);
    item.height = bounds.height().max(1.0);
    item.rotation = 0.0;
    item.path = (!line.is_empty()).then_some(line);
    item.corner_radius = connector.style.corner_radius;
    item.sketch = connector.style.sketch;
    if item.sketch == Some(true) {
        super::sketch::draw(&mut item.path);
    }
    item.flow_path_end = flow_path_end(
        item.path.as_deref(),
        connector.style.begin_arrow,
        connector.style.end_arrow,
    );
    item.flow_sections = flow_sections(item.path.as_deref(), item.flow_path_end);
    item.marker_path = marker;
    item.stroke = connector.style.color.clone();
    item.line_cap = connector.style.line_cap;
    item.arrow_scale = connector.style.arrow_scale;
    item.flow_animation = connector.flow_animation;
    item.begin_arrow_scale = connector.style.begin_arrow_scale;
    item.end_arrow_scale = connector.style.end_arrow_scale;
    item.stroke_width = connector.style.width;
    item.stroke_opacity = connector.style.opacity.clamp(0.0, 1.0);
    item.stroke_dasharray = dasharray(connector.style.dash, connector.style.width);
    item.dash = connector.style.dash;
    decorate_line(
        &mut item,
        connector.style.compound,
        connector.style.line_gradient.as_ref(),
    );
    item.connector_kind = Some(connector.connector);
    item.begin_arrow = Some(connector.style.begin_arrow);
    item.end_arrow = Some(connector.style.end_arrow);
    item.ends = vec![start, end];
    if let (ConnectorKind::Orthogonal, Route::Polyline(points)) = (connector.connector, &route) {
        item.segments = Some(routing::edit::handles(points));
    }
    item.avoid = connector.avoid;

    item.raw_text = connector.text.as_ref().map(|text| text.content.clone());
    item.text_style = connector.text.as_ref().map(|text| text.style.clone());
    if let Some(text) = &connector.text {
        item.text_wrap = text.wrap;
        item.auto_fit = text.auto_fit;
    }
    // 标注块：文字编辑框按它定位。有标注按标注的样式排；没有标注按默认样式给一个一行高的空块，
    // 位置就是将来标注的位置。宽度取排版宽度（不小于 LABEL_MIN_WIDTH：竖线自身的宽度是 0），
    // 左缘贴着标注块的左缘——编辑框从这里往右长、长到这个宽度折行，输完的字不用再挪位置。
    // 标注的占位符按显示文本展开（`%length%` 是这条线的路线长度），`raw_text` 保持原文。
    let flat = routing::flatten(&route, CONNECTOR_LABEL_SAMPLES);
    let env = env.with_length(flat.windows(2).map(|pair| pair[0].dist(pair[1])).sum());
    let expanded = connector
        .text
        .as_ref()
        .filter(|text| !text.content.is_empty())
        .and_then(|text| {
            super::placeholders::expand(&text.content, base, page, &env).map(|content| TextProps {
                content,
                ..text.clone()
            })
        });
    let label = expanded.as_ref().or_else(|| {
        connector
            .text
            .as_ref()
            .filter(|text| !text.content.is_empty())
    });
    let label_style = label.map(|text| text.style.clone()).unwrap_or_default();
    let label_width = bounds.width().max(LABEL_MIN_WIDTH);
    // 沿实际路线取弧长中点。横段上方和竖段右侧留出线宽，空编辑框也用同一侧。
    let (center, vertical) = drawn
        .label_anchor(CONNECTOR_LABEL_SAMPLES)
        .unwrap_or_else(|| (bounds.center(), false));
    let upright = label_style.vertical();
    let laid = layout_text(
        if upright { &VerticalAdvance } else { measurer },
        &label_style,
        label.map(|text| text.content.as_str()).unwrap_or(""),
        // 关了自动换行的标注每段一行（宽度无限）；开着就在标注块的宽度里折行
        label
            .map(|text| wrap_width(text, label_width))
            .unwrap_or(label_width),
    );
    let block_w = (if upright { laid.height } else { laid.width }) + 2.0 * TEXT_PADDING;
    let block_h = (if upright { laid.width } else { laid.height }) + 2.0 * TEXT_PADDING;
    let gap = LABEL_SIDE_GAP.max(item.stroke_width * 0.5);
    let anchor = center.sub(origin);
    // 标注找空位（[`label_place`]）：有字、不沿线排的标注在路线上找一段放得下的地方（不骑拐角、
    // 不压箭头），横段先上方、竖段先右侧，那一侧被图形、别的标注或别的线挡住就换边；空的编辑框
    // 与沿线排的字照旧在中点上。落位的块登记回 `jumps`，同一轮里后面渲染的标注躲开它。
    let size = super::label_place::LabelSize {
        width: block_w,
        height: block_h,
    };
    let placed = (label.is_some() && label_style.text_path.is_none()).then(|| {
        let arrows = arrow_sizes(&connector.style);
        let labels = jumps.labels();
        let blocked = |area: Bounds| {
            shape_blocks(page, jumps.index.as_deref(), area)
                || labels
                    .iter()
                    .any(|block| block.expand(LABEL_GAP).intersects(area))
                || jumps.line_blocked(page, base.id.as_str(), area)
        };
        // 曲线摊平后的顶点不是拐角：只在弧长中点上定锚点，不挪
        let curve = matches!(route, Route::Cubic(_));
        // 从两个端点左侧绕行时，文字放在外侧，给框内文字和内侧的并行线留出空间。
        let mut preferred = super::label_place::Side::Right;
        if !curve {
            let at =
                super::label_place::seek(&flat, size, gap, arrows, preferred, curve, &|_| false);
            let outside = at.anchor.point.x < start.x.min(end.x) - 1e-6
                && matches!(
                    connector.start,
                    Endpoint::Port {
                        port: super::model::PortRef::Flow { .. },
                        ..
                    }
                );
            if outside {
                preferred = super::label_place::Side::Left;
            }
        }
        super::label_place::seek(&flat, size, gap, arrows, preferred, curve, &blocked)
    });
    let (block_x, block_y) = match placed {
        Some(placed) => {
            let block = placed.block(size, gap);
            jumps.place_label(&base.id, block);
            (block.min_x - origin.x, block.min_y - origin.y)
        }
        // 没有标注（空编辑框）或沿线排的字：弧长中点，横段上方、竖段右侧
        _ if vertical => {
            // 从两个端点左侧绕行时，文字放在外侧，给框内文字和内侧的并行线留出空间。
            let outside = center.x < start.x.min(end.x) - 1e-6
                && matches!(
                    connector.start,
                    Endpoint::Port {
                        port: super::model::PortRef::Flow { .. },
                        ..
                    }
                );
            let x = if outside && center.x >= block_w + gap {
                anchor.x - gap - block_w
            } else {
                anchor.x + gap
            };
            (x, anchor.y - block_h / 2.0)
        }
        _ => (anchor.x - block_w / 2.0, anchor.y - block_h - gap),
    };
    item.text_box = Bounds {
        min_x: block_x,
        min_y: block_y,
        max_x: block_x
            + if upright {
                block_w
            } else {
                label_width + 2.0 * TEXT_PADDING
            },
        max_y: block_y + block_h,
    };
    if let Some(text) = label {
        let mut lines = text_lines(block_w, block_h, text, measurer);
        for line in &mut lines {
            line.offset(block_x, block_y);
        }
        item.text = text
            .style
            .text_path
            .and_then(|mode| path_label(&route, origin, mode, text, measurer))
            .unwrap_or(lines);
    }
    item
}

fn path_label(
    route: &Route,
    origin: Point,
    mode: super::model::TextPath,
    text: &TextProps,
    measurer: &dyn TextMeasurer,
) -> Option<Vec<TextLine>> {
    use super::model::TextPath;
    use unicode_segmentation::UnicodeSegmentation;
    let mut points = routing::flatten(route, CONNECTOR_LABEL_SAMPLES);
    let delta = points.last()?.sub(*points.first()?);
    if (delta.x < 0. || (delta.x == 0. && delta.y < 0.)) != (mode == TextPath::Reverse) {
        points.reverse();
    }
    let mut length = 0.;
    let mut segments = Vec::new();
    for pair in points.windows(2) {
        let v = pair[1].sub(pair[0]);
        let span = v.length();
        if span > 1e-8 {
            segments.push((length, pair[0].sub(origin), v.scale(1. / span)));
            length += span;
        }
    }
    if segments.is_empty() {
        return None;
    }
    let (style, shift) = super::text::script_adjusted(&text.style);
    let laid = layout_text(
        measurer,
        &style,
        &text.content,
        if text.wrap {
            length.max(style.font_size)
        } else {
            f64::INFINITY
        },
    );
    let top = match mode {
        TextPath::Flat => return None,
        TextPath::Center | TextPath::Reverse => -laid.height / 2.,
        TextPath::Above => -laid.height - LABEL_SIDE_GAP,
        TextPath::Below => LABEL_SIDE_GAP,
    };
    let mut lines = Vec::new();
    for (i, row) in laid.lines.iter().enumerate() {
        let mut glyphs = Vec::new();
        let mut width = 0.;
        super::text::visit_runs(&style, row, |run, part| {
            for g in part.graphemes(true) {
                let advance = measurer.measure(run, g);
                width += advance;
                glyphs.push((g.to_owned(), advance, run.clone()));
            }
        });
        width += style.tracking() * glyphs.len().saturating_sub(1) as f64;
        let gap = length - width - laid.indents[i] - style.indent_right.unwrap_or_default();
        let mut cursor = laid.indents[i]
            + match style.align {
                TextAlign::Left | TextAlign::Justify => 0.,
                TextAlign::Center => gap / 2.,
                TextAlign::Right => gap,
            };
        let offset = top + laid.tops[i] + laid.line_height / 2.;
        for (content, width, style) in glyphs {
            let mid = cursor + width / 2.;
            let index = segments
                .partition_point(|(start, _, _)| *start <= mid)
                .saturating_sub(1);
            let (start, base, tangent) = segments[index];
            let normal = Point::new(-tangent.y, tangent.x);
            let Point { x, y } = base
                .add(tangent.scale(cursor - start))
                .add(normal.scale(offset));
            let half = laid.line_height / 2.;
            lines.push(TextLine {
                x,
                y,
                width,
                content,
                baseline_shift: shift,
                rotation: Some(super::geom::rad_to_deg(tangent.y.atan2(tangent.x))),
                highlight: style.highlight.as_ref().map(|_| Bounds {
                    min_x: x,
                    max_x: x + width,
                    min_y: y - shift - half,
                    max_y: y - shift + half,
                }),
                style,
            });
            cursor += width + text.style.tracking();
        }
    }
    Some(lines)
}

/// 同一批线路共用端点表和可见障碍。表只在该页不可变期间有效。
#[derive(Debug)]
pub(super) struct RouteIndex {
    moving: Option<usize>,
    ids: std::collections::HashMap<String, usize>,
    obstacles: super::geom::spatial::BoxIndex,
}
impl RouteIndex {
    pub(super) fn build(page: &Page) -> Option<Self> {
        if page.elements.len() < 128
            || !page
                .elements
                .iter()
                .any(|e| matches!(e, Element::Connector(_)))
        {
            return None;
        }
        let mut ids = std::collections::HashMap::with_capacity(page.elements.len());
        let mut boxes = Vec::new();
        for (i, e) in page.elements.iter().enumerate() {
            ids.entry(e.base().id.clone()).or_insert(i);
            if !matches!(e, Element::Connector(_)) && groups::visible(page, e) {
                if let Some(b) = Bounds::from_points(super::geom::element_corners(e.base())) {
                    boxes.push((i, b));
                }
            }
        }
        Some(Self {
            ids,
            moving: None,
            obstacles: super::geom::spatial::BoxIndex::new(boxes),
        })
    }
    pub(super) fn targets<'a>(&self, page: &'a Page, end: &Endpoint) -> &'a [Element] {
        if let Endpoint::Port { element_id, .. } = end {
            if let Some(&slot) = self.ids.get(element_id) {
                return &page.elements[slot..=slot];
            }
        }
        &[]
    }
    /// `area` 附近的障碍框（图形 / 文本 / 图片的外接框），标注找空位用；正在挪的那个元素按它
    /// 现在的位置算。
    pub(super) fn shapes_near(&self, page: &Page, area: Bounds) -> Vec<Bounds> {
        let mut found: Vec<Bounds> = self
            .obstacles
            .query(area)
            .into_iter()
            .filter(|(slot, _)| Some(*slot) != self.moving)
            .map(|(_, bounds)| bounds)
            .collect();
        if let Some(slot) = self.moving {
            let bounds = super::geom::element_bounds(page.elements[slot].base());
            if bounds.intersects(area) {
                found.push(bounds);
            }
        }
        found
    }
    fn near(&self, page: &Page, c: &ConnectorElement, a: Point, b: Point) -> Vec<Bounds> {
        let mut candidates =
            if let (Some(&first), Some(&last)) = (c.waypoints.first(), c.waypoints.last()) {
                let mut both = self.obstacles.query(routing::corridor(a, first));
                both.extend(self.obstacles.query(routing::corridor(last, b)));
                both.sort_unstable_by_key(|e| e.0);
                both.dedup_by_key(|e| e.0);
                both
            } else {
                self.obstacles.query(routing::corridor(a, b))
            };
        if let Some(slot) = self.moving {
            candidates.retain(|e| e.0 != slot);
            let b = super::geom::element_bounds(page.elements[slot].base());
            let at = candidates.partition_point(|e| e.0 < slot);
            candidates.insert(at, (slot, b));
        }
        candidates.retain(|(i,_)|![&c.start,&c.end].iter().any(|e|matches!(e,Endpoint::Port{element_id,..} if element_id==&page.elements[*i].base().id)));
        candidates.into_iter().map(|(_, b)| b).collect()
    }
}

/// 标注块 `area`（已收边）是不是压在图形 / 文本 / 图片上：页面大有空间索引（[`RouteIndex`]）就只
/// 查附近的，没有就挨个看。
fn shape_blocks(page: &Page, index: Option<&RouteIndex>, area: Bounds) -> bool {
    match index {
        Some(index) => index
            .shapes_near(page, area)
            .iter()
            .any(|b| b.intersects(area)),
        None => page.elements.iter().any(|element| {
            !matches!(element, Element::Connector(_))
                && groups::visible(page, element)
                && Bounds::from_points(super::geom::element_corners(element.base()))
                    .is_some_and(|bounds| bounds.intersects(area))
        }),
    }
}

/// 连接线的布线：端点解析 + 绕开两端所在元素与途中障碍的呈现外接框（直角线用；自由端不带框）。
/// 连接线关了自动避障（[`ConnectorElement::avoid`]）就只是普通的肘形折线。
pub(crate) fn route_of(page: &Page, connector: &ConnectorElement) -> routing::Route {
    indexed_route(page, connector, None)
}

pub(super) fn indexed_route(
    page: &Page,
    connector: &ConnectorElement,
    index: Option<&RouteIndex>,
) -> Route {
    let targets =
        |end: &Endpoint| index.map_or(page.elements.as_slice(), |idx| idx.targets(page, end));
    let (a, b) = (targets(&connector.start), targets(&connector.end));
    let (start, end, mut start_dir, mut end_dir) = resolve_ends(a, b, connector);
    if connector.connector == ConnectorKind::Orthogonal && connector.waypoints.is_empty() {
        let style = &connector.style;
        match (&connector.start, &connector.end, start_dir, end_dir) {
            (Endpoint::Port { .. }, Endpoint::Free { .. }, Some(dir), _)
                if style.end_arrow != Arrowhead::None =>
            {
                end_dir = routing::free_tip_direction(start, dir, end, arrow_sizes(style)[1]);
            }
            (Endpoint::Free { .. }, Endpoint::Port { .. }, _, Some(dir))
                if style.begin_arrow != Arrowhead::None =>
            {
                start_dir = routing::free_tip_direction(end, dir, start, arrow_sizes(style)[0]);
            }
            _ => {}
        }
    }
    if let (Some([first, last]), Endpoint::Free { .. }, Endpoint::Free { .. }) =
        (connector.detached_dirs, &connector.start, &connector.end)
    {
        match connector.connector {
            ConnectorKind::Curved => {
                return routing::route(
                    ConnectorKind::Curved,
                    start,
                    first,
                    end,
                    last,
                    &connector.waypoints,
                )
            }
            ConnectorKind::Orthogonal => {
                return routing::route(
                    ConnectorKind::Orthogonal,
                    start,
                    None,
                    end,
                    None,
                    &connector.waypoints,
                )
            }
            _ => {}
        }
    }
    // 自由曲线：经过采样点的平滑曲线，不布线也不避障（当作关闭）
    if connector.connector == ConnectorKind::Freehand {
        return Route::Cubic(super::freehand::segments(start, end, &connector.samples));
    }
    // 自环：两头钉在同一个元素上，从外面绕一圈，不从这个元素中间穿过去
    let same_element = matches!(
        (&connector.start, &connector.end),
        (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) if a == b
    );
    if same_element
        && connector.connector == ConnectorKind::Orthogonal
        && connector.waypoints.is_empty()
    {
        if let (Some(a), Some(b), Some(bounds)) =
            (start_dir, end_dir, endpoint_box(page, a, &connector.start))
        {
            return routing::Route::Polyline(routing::self_loop(start, a, end, b, bounds));
        }
    }
    // 关了自动避障：普通的肘形折线，不绕两端所在的元素、也不绕途中的图形
    if !connector.avoid || connector.connector != ConnectorKind::Orthogonal {
        return routing::route(
            connector.connector,
            start,
            start_dir,
            end,
            end_dir,
            &connector.waypoints,
        );
    }
    let obstacles = match index {
        Some(idx) => idx.near(page, connector, start, end),
        None => routing_obstacles(page, connector),
    };
    routing::route_around_boxes(
        connector.connector,
        routing::RouteEnd {
            point: start,
            dir: start_dir,
            obstacle: endpoint_box(page, a, &connector.start),
        },
        routing::RouteEnd {
            point: end,
            dir: end_dir,
            obstacle: endpoint_box(page, b, &connector.end),
        },
        &connector.waypoints,
        &obstacles,
        (!page.auto_expand).then(|| {
            let paper = Bounds::from_rect(0., 0., page.size.width, page.size.height);
            let ink = paper.expand(-connector.style.width / 2.);
            if ink.contains_point(start) && ink.contains_point(end) {
                ink
            } else {
                paper
            }
        }),
    )
}

/// 直角布线要绕开的途中障碍：页面上除两端元素以外的图形与文本的呈现外接框（连接线不算）。
/// 隐藏的层里的东西不挡路。
fn routing_obstacles(page: &Page, connector: &ConnectorElement) -> Vec<Bounds> {
    let is_attached = |element_id: &str| {
        [&connector.start, &connector.end].iter().any(|endpoint| {
            matches!(endpoint, Endpoint::Port { element_id: id, .. } if id == element_id)
        })
    };
    page.elements
        .iter()
        .filter(|element| groups::visible(page, element))
        .filter_map(|element| {
            match element {
                Element::Shape(_) | Element::Text(_) | Element::Image(_) => {}
                Element::Connector(_) => return None,
            }
            if is_attached(element.base().id.as_str()) {
                return None;
            }
            Bounds::from_points(crate::engine::geom::element_corners(element.base()))
        })
        .collect()
}

/// 端点所在形状 / 文本的呈现外接框（随旋转）；自由端、钉在连接线上、元素不存在或藏着时为 `None`
/// （藏着的元素看不见，线不必绕开它的框；端点的位置与出线方向照旧从它解析）。
fn endpoint_box(page: &Page, elements: &[Element], endpoint: &Endpoint) -> Option<Bounds> {
    let Endpoint::Port { element_id, .. } = endpoint else {
        return None;
    };
    let element = elements
        .iter()
        .find(|element| element.base().id == *element_id)?;
    if !groups::visible(page, element) {
        return None;
    }
    match element {
        Element::Shape(_) | Element::Text(_) | Element::Image(_) => {
            Bounds::from_points(crate::engine::geom::element_corners(element.base()))
        }
        Element::Connector(_) => None,
    }
}

/// 解析连接线两端：坐标 + 出线方向（钉在元素上时为端口法向）。
/// 元素不存在时退回另一端的中心，保证布线总有输入。自动端口的位置与出线方向都朝着
/// 路线上的下一点（有拐点就是相邻的拐点，否则是另一端；自由曲线是相邻的采样点）——
/// 两边各算各的，出线方向才不会和端口所在的那条边对不上。
pub(crate) fn connector_ends(
    elements: &[Element],
    connector: &super::model::ConnectorElement,
) -> (Point, Point, Option<Point>, Option<Point>) {
    resolve_ends(elements, elements, connector)
}

fn resolve_ends(
    a: &[Element],
    b: &[Element],
    connector: &ConnectorElement,
) -> (Point, Point, Option<Point>, Option<Point>) {
    let path: &[Point] = if connector.connector == ConnectorKind::Freehand {
        &connector.samples
    } else {
        &connector.waypoints
    };
    let start_toward = path
        .first()
        .copied()
        .unwrap_or_else(|| endpoint_or_center(b, &connector.end));
    let end_toward = path
        .last()
        .copied()
        .unwrap_or_else(|| endpoint_or_center(a, &connector.start));
    let start = ports::resolve_endpoint(a, &connector.start, start_toward).unwrap_or(start_toward);
    let end = ports::resolve_endpoint(b, &connector.end, end_toward).unwrap_or(end_toward);
    let start_dir = ports::endpoint_direction(a, &connector.start, start_toward);
    let end_dir = ports::endpoint_direction(b, &connector.end, end_toward);
    (start, end, start_dir, end_dir)
}

/// 连接线的路线包围盒（文档坐标）。模型里连线的 base 只是占位：选中框、框选、吸附
/// 都按它算，与 [`render_connector`] 用的几何同源。
pub fn connector_bounds(page: &Page, connector: &ConnectorElement) -> Bounds {
    route_bounds(&route_of(page, connector))
}

/// 元素的呈现几何：形状 / 文本就是 base；连接线取路线包围盒（不旋转、不翻转）。
/// 位置 / 尺寸类的判定一律用它，而不是 `base()`。
pub fn presented_base(page: &Page, element: &Element) -> ElementBase {
    indexed_base(page, element, None)
}

pub(super) fn indexed_base(
    page: &Page,
    element: &Element,
    index: Option<&RouteIndex>,
) -> ElementBase {
    let Element::Connector(connector) = element else {
        return element.base().clone();
    };
    let bounds = match index {
        Some(idx) => route_bounds(&indexed_route(page, connector, Some(idx))),
        None => connector_bounds(page, connector),
    };
    ElementBase {
        x: bounds.min_x,
        y: bounds.min_y,
        width: bounds.width().max(1.0),
        height: bounds.height().max(1.0),
        rotation: 0.0,
        flip_h: false,
        flip_v: false,
        ..element.base().clone()
    }
}

fn endpoint_or_center(elements: &[Element], endpoint: &Endpoint) -> Point {
    match endpoint {
        Endpoint::Free { point } => *point,
        Endpoint::Port { element_id, .. } => elements
            .iter()
            .find(|element| element.base().id == *element_id)
            .map(|element| element_center(element.base()))
            .unwrap_or(Point::ZERO),
    }
}

/// 路线（含曲线控制点）的包围盒。
pub(crate) fn route_bounds(route: &Route) -> Bounds {
    let points: Vec<Point> = match route {
        Route::Polyline(points) => points.clone(),
        Route::Cubic(segments) => segments
            .iter()
            .flat_map(|segment| segment.iter().copied())
            .collect(),
    };
    Bounds::from_points(points).unwrap_or_else(|| Bounds::from_rect(0.0, 0.0, 0.0, 0.0))
}

/// 路线 → 描边路径与填充标记路径（箭头），全部减去原点转成局部坐标。
pub(crate) fn route_paths(
    route: &Route,
    origin: Point,
    style: &super::model::LineStyle,
) -> (String, Option<String>) {
    let mut line = String::new();
    let mut marker = String::new();
    let mut size = arrow_sizes(style);
    match route {
        Route::Polyline(points) => {
            if points.len() == 1 {
                // 两端重合的退化路线：仍产出单点路径，渲染项不缺位
                let p = points[0].sub(origin);
                line.push_str(&format!("M{} {}", num(p.x), num(p.y)));
            }
            if points.len() >= 2 {
                let last = *points.last().expect("已检查长度");
                let end_dir = direction(points[points.len() - 2], last);
                let begin_dir = direction(points[1], points[0]);
                let start = trim_marker(style.begin_arrow, &mut size[0], points[0], points[1]);
                let end = trim_marker(
                    style.end_arrow,
                    &mut size[1],
                    last,
                    points[points.len() - 2],
                );
                for (index, point) in points.iter().enumerate() {
                    let p = if index == 0 {
                        start
                    } else if index + 1 == points.len() {
                        end
                    } else {
                        *point
                    };
                    let p = p.sub(origin);
                    if index == 0 {
                        line.push_str(&format!("M{} {}", num(p.x), num(p.y)));
                    } else {
                        line.push_str(&format!(" L{} {}", num(p.x), num(p.y)));
                    }
                }
                if let Some(r) = style.corner_radius {
                    line = super::shapes::path::round_corners(&line, r);
                }
                append_arrows(
                    &mut line,
                    &mut marker,
                    (style.begin_arrow, points[0].sub(origin), begin_dir),
                    (style.end_arrow, last.sub(origin), end_dir),
                    size,
                );
            }
        }
        Route::Cubic(segments) => {
            // 单段曲线（两个图形直连）是最常见的情况，不能漏画
            if let Some(first) = segments.first() {
                let s =
                    trim_marker(style.begin_arrow, &mut size[0], first[0], first[1]).sub(origin);
                line.push_str(&format!("M{} {}", num(s.x), num(s.y)));
                for (index, segment) in segments.iter().enumerate() {
                    let c1 = segment[1].sub(origin);
                    let c2 = segment[2].sub(origin);
                    let e = if index + 1 == segments.len() {
                        trim_marker(style.end_arrow, &mut size[1], segment[3], segment[2])
                    } else {
                        segment[3]
                    }
                    .sub(origin);
                    line.push_str(&format!(
                        " C{} {} {} {} {} {}",
                        num(c1.x),
                        num(c1.y),
                        num(c2.x),
                        num(c2.y),
                        num(e.x),
                        num(e.y)
                    ));
                }
                let last = segments.last().expect("上面已确认非空");
                let begin_tip = first[0].sub(origin);
                let begin_dir = direction(first[1], first[0]);
                let end_tip = last[3].sub(origin);
                let end_dir = direction(last[2], last[3]);
                append_arrows(
                    &mut line,
                    &mut marker,
                    (style.begin_arrow, begin_tip, begin_dir),
                    (style.end_arrow, end_tip, end_dir),
                    size,
                );
            }
        }
    }
    let marker = (!marker.is_empty()).then_some(marker);
    (line, marker)
}

/// 单位方向（a → b）；两点重合时退化为指向右。
fn direction(a: Point, b: Point) -> Point {
    let d = b.sub(a);
    let length = d.length();
    if length <= f64::EPSILON {
        Point::new(1.0, 0.0)
    } else {
        d.scale(1.0 / length)
    }
}

/// 箭头尺寸随线宽微调（pt）。
pub(crate) fn arrow_sizes(style: &super::model::LineStyle) -> [f64; 2] {
    let base = (style.width * 3.0).clamp(6.0, 12.0);
    let [a, b] = style.arrow_scales();
    [
        a * base * relation_markers::scale(style.begin_arrow),
        b * base * relation_markers::scale(style.end_arrow),
    ]
}

/// SVG 虚线在每个 M 处重新计数，动效头却按全长前进。仅对有断口的线
/// 下发分段相位，使用和 GIF 相同的最终路径（包含圆角和手绘曲线）。
fn flow_sections(path: Option<&str>, end: Option<u32>) -> Option<Vec<FlowSection>> {
    use super::shapes::path::{flatten_subpaths, parse};
    let d = path?;
    let body = end.map_or(d, |n| &d[..n as usize]);
    if !body.get(1..)?.contains('M') {
        return None;
    }
    let mut starts = body.match_indices('M').map(|(i, _)| i).peekable();
    let mut sections = Vec::new();
    let mut total = 0.;
    while let Some(start) = starts.next() {
        let end = starts.peek().copied().unwrap_or(body.len());
        let length: f64 = flatten_subpaths(&parse(&body[start..end]))
            .iter()
            .flat_map(|sub| sub.segments())
            .map(|(a, b)| a.dist(b))
            .sum();
        if length > 0. {
            sections.push(FlowSection {
                start: start as u32,
                end: end as u32,
                offset: total,
                length,
            });
            total += length;
        }
    }
    if sections.len() < 2 || !total.is_finite() {
        return None;
    }
    for section in &mut sections {
        section.offset *= 100. / total;
        section.length *= 100. / total;
    }
    Some(sections)
}

/// 每个开口箭头由 append_arrows 在末尾另起两笔。手绘会改写指令长度，
/// 故在最终路径中从后往前数，只排除箭翼，保留跨线断口的所有子路径。
fn flow_path_end(path: Option<&str>, begin: Arrowhead, end: Arrowhead) -> Option<u32> {
    let wings = match (begin, end) {
        (Arrowhead::Open, Arrowhead::Open) => 4,
        (Arrowhead::Open, _) | (_, Arrowhead::Open) => 2,
        _ => return None,
    };
    let path = path?;
    let (offset, _) = path.rmatch_indices('M').nth(wings - 1)?;
    let len = path[..offset].trim_end().len();
    (len > 0).then_some(len as u32)
}

/// 追加两端的箭头：实心的进 marker（填充绘制），开口的并入 line（描边绘制）。
pub(crate) fn append_arrows(
    line: &mut String,
    marker: &mut String,
    begin: (Arrowhead, Point, Point),
    end: (Arrowhead, Point, Point),
    sizes: [f64; 2],
) {
    for ((kind, tip, dir), size) in [begin, end].into_iter().zip(sizes) {
        match kind {
            Arrowhead::None => {}
            Arrowhead::Open => {
                let perp = Point::new(-dir.y, dir.x);
                let base = tip.sub(dir.scale(size));
                let c1 = base.add(perp.scale(size * 0.4));
                let c2 = base.sub(perp.scale(size * 0.4));
                line.push_str(&format!(
                    " M{} {} L{} {} M{} {} L{} {}",
                    num(c1.x),
                    num(c1.y),
                    num(tip.x),
                    num(tip.y),
                    num(c2.x),
                    num(c2.y),
                    num(tip.x),
                    num(tip.y)
                ));
            }
            filled => {
                marker.push_str(&filled_arrow(filled, tip, dir, size));
                marker.push(' ');
            }
        }
    }
}

/// 实心箭头多边形（局部坐标）：tip 在端点上，箭身沿线反方向伸展。
fn filled_arrow(kind: Arrowhead, tip: Point, dir: Point, size: f64) -> String {
    let perp = Point::new(-dir.y, dir.x);
    let width = size * 0.8;
    let polygon = |points: &[Point]| {
        points
            .iter()
            .map(|p| format!("{} {}", num(p.x), num(p.y)))
            .collect::<Vec<_>>()
            .join(" L")
    };
    match kind {
        Arrowhead::Triangle => {
            let base = tip.sub(dir.scale(size));
            format!(
                "M{} Z",
                polygon(&[
                    tip,
                    base.add(perp.scale(width / 2.0)),
                    base.sub(perp.scale(width / 2.0))
                ])
            )
        }
        Arrowhead::Stealth => {
            let base = tip.sub(dir.scale(size));
            let notch = tip.sub(dir.scale(size * 0.55));
            format!(
                "M{} Z",
                polygon(&[
                    tip,
                    base.add(perp.scale(width / 2.0)),
                    notch,
                    base.sub(perp.scale(width / 2.0)),
                ])
            )
        }
        Arrowhead::Diamond => {
            let side = tip.sub(dir.scale(size / 2.0));
            let tail = tip.sub(dir.scale(size));
            format!(
                "M{} Z",
                polygon(&[
                    tip,
                    side.add(perp.scale(width / 2.0)),
                    tail,
                    side.sub(perp.scale(width / 2.0)),
                ])
            )
        }
        Arrowhead::Circle => {
            let center = tip.sub(dir.scale(size / 2.0));
            let r = size / 2.0;
            format!(
                "M{} {} A{} {} 0 1 1 {} {} A{} {} 0 1 1 {} {} Z",
                num(center.x - r),
                num(center.y),
                num(r),
                num(r),
                num(center.x + r),
                num(center.y),
                num(r),
                num(r),
                num(center.x - r),
                num(center.y)
            )
        }
        Arrowhead::None | Arrowhead::Open => String::new(),
        _ => relation_markers::path(kind, tip, dir, size),
    }
}

/// 虚线样式 → SVG `stroke-dasharray`：段长与间隔都是线宽的倍数，线加粗时虚线跟着变大
/// （不然粗线上的虚线会被描成近似实线）。线宽非法（≤ 0 或非有限）按 1 算。
pub(crate) fn dasharray(dash: DashStyle, stroke_width: f64) -> Option<String> {
    let unit = if stroke_width.is_finite() && stroke_width > 0.0 {
        stroke_width
    } else {
        1.0
    };
    let pattern = |lengths: &[f64]| -> String {
        lengths
            .iter()
            .map(|length| num(length * unit))
            .collect::<Vec<_>>()
            .join(" ")
    };
    match dash {
        DashStyle::Solid => None,
        DashStyle::Dash => Some(pattern(&[4.0, 3.0])),
        DashStyle::Dot => Some(pattern(&[1.0, 3.0])),
        DashStyle::DashDot => Some(pattern(&[4.0, 3.0, 1.0, 3.0])),
        DashStyle::LongDash => Some(pattern(&[8.0, 3.0])),
        DashStyle::DashDotDot => Some(pattern(&[4.0, 3.0, 1.0, 3.0, 1.0, 3.0])),
    }
}

/// 阴影的 SVG 滤镜（整页导出用；界面在 `<defs>` 里照同样的结构画）。三种种类各一块：
/// - 向外投影：独立的轮廓副本使用偏移和模糊。模糊半径是高斯标准差的两倍（与 CSS 的 `blur` 一致，界面同理）。
///   滤镜区域默认只比图形大一成，大阴影会被裁掉：按图形包围盒放宽。
/// - 内阴影：见 [`inner_shadow_primitives`]。暗边只在图形里面，区域不用放宽。
/// - 透视阴影：只做模糊（见 [`blur_primitive`]），压扁与错开在副本的变换上；区域按绝对坐标给
///   （见 [`PerspectiveShadow::region`]）。
fn shadow_filter(id: usize, item: &RenderItem) -> String {
    let shadow = item.shadow.as_ref().expect("只有带阴影的渲染项才定义滤镜");
    if let (ShadowKind::Inner, Some(transform), Some(path)) =
        (shadow.shadow_kind, &item.shadow_transform, &item.path)
    {
        return format!(
            r##"<filter id="shadow-{id}" x="-100%" y="-100%" width="300%" height="300%"><feOffset dx="{}" dy="{}"/>{}</filter><mask id="rim-{id}" maskUnits="userSpaceOnUse" x="-100%" y="-100%" width="300%" height="300%"><rect x="-100%" y="-100%" width="300%" height="300%" fill="white"/><g filter="url(#shadow-{id})"><path fill="black" d="{}" transform="{transform}{}"/></g></mask>"##,
            num(shadow.offset_x),
            num(shadow.offset_y),
            blur_primitive(shadow),
            escape_xml(path),
            item_local_transform(item, true)
        );
    }
    match shadow.shadow_kind {
        ShadowKind::Outer => format!(
            "<filter id=\"shadow-{id}\" x=\"-100%\" y=\"-100%\" width=\"300%\" height=\"300%\">\
             <feOffset dx=\"{}\" dy=\"{}\"/>{}</filter>",
            num(shadow.offset_x),
            num(shadow.offset_y),
            blur_primitive(shadow),
        ),
        ShadowKind::Inner => format!(
            "<filter id=\"shadow-{id}\" x=\"-50%\" y=\"-50%\" width=\"200%\" height=\"200%\" color-interpolation-filters=\"sRGB\">{}</filter>",
            inner_shadow_primitives(shadow)
        ),
        ShadowKind::Perspective => {
            // 算不出副本时（不该发生）退回一个足够大的区域，模糊至少不会被裁光
            let region = item
                .perspective
                .as_ref()
                .map_or_else(
                    || Bounds::from_rect(-100.0, -100.0, item.width + 200.0, item.height + 200.0),
                    |perspective| perspective.region,
                );
            format!(
                "<filter id=\"shadow-{id}\" filterUnits=\"userSpaceOnUse\" x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\">{}</filter>",
                num(region.min_x),
                num(region.min_y),
                num(region.width()),
                num(region.height()),
                blur_primitive(shadow)
            )
        }
    }
}

/// 内阴影的滤镜原语（`<filter>` 里面那一串）：图形的剪影（`SourceAlpha`）模糊、朝偏移方向挪开，
/// 再用原图形减去它——剩下的就是贴着内侧、在偏移反侧的一圈；染上阴影色、裁回图形里面，
/// 最后叠在图形自己（`SourceGraphic`）上面。与界面画的是同一串，改这里要同步改画布。
fn inner_shadow_primitives(shadow: &Shadow) -> String {
    format!(
        "<feGaussianBlur in=\"SourceAlpha\" stdDeviation=\"{}\" result=\"blur\"/>\
         <feOffset in=\"blur\" dx=\"{}\" dy=\"{}\" result=\"shift\"/>\
         <feComposite in=\"SourceAlpha\" in2=\"shift\" operator=\"arithmetic\" k1=\"0\" k2=\"1\" k3=\"-1\" k4=\"0\" result=\"rim\"/>\
         <feFlood flood-color=\"{}\" flood-opacity=\"{}\" result=\"ink\"/>\
         <feComposite in=\"ink\" in2=\"rim\" operator=\"in\" result=\"shade\"/>\
         <feComposite in=\"shade\" in2=\"SourceGraphic\" operator=\"over\"/>",
        num(shadow.blur / 2.0),
        num(shadow.offset_x),
        num(shadow.offset_y),
        escape_xml(&shadow.color),
        num(shadow.opacity),
    )
}

/// 只做高斯模糊的滤镜原语（透视阴影的副本用）。标准差是模糊半径的一半。
fn blur_primitive(shadow: &Shadow) -> String {
    format!(
        "<feGaussianBlur stdDeviation=\"{}\"/>",
        num(shadow.blur / 2.0)
    )
}

/// 透视阴影副本的淡出渐变：贴着图形的一端是阴影色（带阴影的不透明度），伸得远的一端透明。
/// 端点在副本自己的坐标系里（[`PerspectiveShadow`]）。
fn fade_def(id: usize, perspective: &PerspectiveShadow, shadow: &Shadow) -> String {
    format!(
        "<linearGradient id=\"fade-{id}\" gradientUnits=\"userSpaceOnUse\" x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\">\
         <stop offset=\"0\" stop-color=\"{}\" stop-opacity=\"{}\"/><stop offset=\"1\" stop-color=\"{}\" stop-opacity=\"0\"/></linearGradient>",
        num(perspective.x1),
        num(perspective.y1),
        num(perspective.x2),
        num(perspective.y2),
        escape_xml(&shadow.color),
        num(shadow.opacity),
        escape_xml(&shadow.color),
    )
}

/// 图案 / 纹理的平铺单元：背景色铺一块矩形，前景的描边按线宽归并成几条路径、填充并成一条
/// （单元坐标，`userSpaceOnUse`：跟着引用它的图形走，旋转、镜像、平移都不串位）。
fn pattern_def(id: usize, pattern: &PatternPaint) -> String {
    let mut out = format!(
        "<pattern id=\"pattern-{id}\" patternUnits=\"userSpaceOnUse\" width=\"{}\" height=\"{}\">\
         <rect width=\"{}\" height=\"{}\" fill=\"{}\"/>",
        num(pattern.width),
        num(pattern.height),
        num(pattern.width),
        num(pattern.height),
        escape_xml(&pattern.background)
    );
    for shape in pattern.paint_paths() {
        let d = escape_xml(&shape.d);
        let ink = escape_xml(&pattern.foreground);
        if let Some(width) = shape.stroke {
            out.push_str(&format!(
                r#"<path d="{d}" fill="none" stroke="{ink}" stroke-width="{}" stroke-linecap="round" stroke-linejoin="round"/>"#,
                num(width)
            ));
        } else {
            out.push_str(&format!(r#"<path d="{d}" fill="{ink}"/>"#));
        }
    }
    out.push_str("</pattern>");
    out
}

/// 预演使用正式绘制的轮廓、内部记号及旋转镜像，省去文字排版和样式计算。
pub(super) fn preview_outline(shape: &super::model::ShapeElement) -> (String, String) {
    let item = base_item(&shape.base, RenderItemKind::Shape);
    let path = shape_path(Geometry::of(shape), item.width, item.height);
    let details = super::shapes::shape_details(Geometry::of(shape), item.width, item.height);
    (format!("{path} {details}"), item_transform(&item, true))
}

/// 渲染项元素框内的变换串：绕中心旋转 + 镜像，不含位移。
fn item_local_transform(item: &RenderItem, with_flip: bool) -> String {
    let mut transform = String::new();
    if item.rotation != 0.0 {
        transform.push_str(&format!(
            "rotate({} {} {})",
            num(item.rotation),
            num(item.width / 2.0),
            num(item.height / 2.0)
        ));
    }
    if with_flip {
        if item.flip_h {
            transform.push_str(&format!(
                "{}translate({} 0) scale(-1 1)",
                if transform.is_empty() { "" } else { " " },
                num(item.width)
            ));
        }
        if item.flip_v {
            transform.push_str(&format!(
                "{}translate(0 {}) scale(1 -1)",
                if transform.is_empty() { "" } else { " " },
                num(item.height)
            ));
        }
    }
    transform
}

/// 渲染项的变换串：位移 + 元素框内的变换。文字行不镜像（翻转图形时文字保持可读），与界面画法一致。
fn item_transform(item: &RenderItem, with_flip: bool) -> String {
    let local = item_local_transform(item, with_flip);
    let head = format!("translate({} {})", num(item.x), num(item.y));
    if local.is_empty() {
        head
    } else {
        format!("{head} {local}")
    }
}

/// 把整页写成 SVG（与界面同一份渲染项：位置、旋转、镜像、阴影、页面背景都带上）。
/// 「导出为 SVG」与模板缩略图走它；导出文件的外壳（XML 声明、透明背景）见 `engine::export`。
#[cfg(test)]
pub fn page_to_svg(page: &Page, measurer: &dyn TextMeasurer) -> String {
    page_to_svg_at(page, measurer, Default::default(), None, false)
}
pub(super) fn export_extent(items: &[RenderItem]) -> Option<Bounds> {
    items
        .iter()
        .filter_map(|item| item.paint_bounds)
        .reduce(|a, b| a.union(b))
        .map(|bounds| bounds.expand(2.))
}

/// 以设计页原点为锚，向四周扩纸。只在最外沿裁白，不把接缝附近的内容重复算入下一张。
pub fn export_sheets(page: &Page, measurer: &dyn TextMeasurer, crop: bool) -> Option<Vec<Bounds>> {
    let (w, h) = (page.size.width, page.size.height);
    if !(w >= 1. && h >= 1.) {
        return None;
    }
    let base = Bounds::from_rect(0., 0., w, h);
    // 裁切范围按渲染项算：占位符也展开（页码类取默认上下文，只是范围计算的输入）
    let context = super::page_fields::FieldContext::default();
    let env = TextEnv::of(page, &context);
    let items = render_page(page, measurer, &env);
    let Some(ink) = items
        .iter()
        .filter_map(|i| i.paint_bounds)
        .reduce(|a, b| a.union(b))
    else {
        return Some(vec![base]);
    };
    let extent = if crop { ink } else { base.union(ink) };
    let (left, top) = ((extent.min_x / w).floor(), (extent.min_y / h).floor());
    let cols = ((extent.max_x / w).ceil() - left).max(1.);
    let rows = ((extent.max_y / h).ceil() - top).max(1.);
    if !(1. ..=256.).contains(&(rows * cols)) {
        return None;
    }
    let mut sheets = Vec::new();
    let margin = ink.expand(2.);
    for row in 0..rows as usize {
        for col in 0..cols as usize {
            let mut b = Bounds::from_rect((left + col as f64) * w, (top + row as f64) * h, w, h);
            if crop {
                b.min_x = b.min_x.max(margin.min_x);
                b.min_y = b.min_y.max(margin.min_y);
                b.max_x = b.max_x.min(margin.max_x);
                b.max_y = b.max_y.min(margin.max_y);
            }
            sheets.push(b);
        }
    }
    Some(sheets)
}

pub(super) fn page_to_svg_at(
    page: &Page,
    measurer: &dyn TextMeasurer,
    context: super::page_fields::FieldContext,
    grid: Option<Point>,
    crop: bool,
) -> String {
    let env = TextEnv::of(page, &context);
    let items = render_page(page, measurer, &env);
    let ink = if crop { export_extent(&items) } else { None };
    let (x, y, width, height) = ink.map_or((0., 0., page.size.width, page.size.height), |b| {
        (b.min_x, b.min_y, b.width(), b.height())
    });
    let (x, y, w, h) = (num(x), num(y), num(width), num(height));
    let mut out = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="{x} {y} {w} {h}">"#
    );
    out.push('\n');
    out.push_str(&svg_layers(page, measurer, context, items, grid));
    out.push_str("</svg>");
    out
}

/// 整页的 SVG 片段（与 [`page_to_svg`] 同一份内容，只是不带外层 `<svg>`）：坐标以页面左上角
/// 为原点、单位是页面单位（pt），调用方套上自己的 `<svg viewBox="0 0 宽 高">` 就能画——
/// 内置模板的缩略图这样嵌进首页。带阴影 / 渐变 / 图案的图形会在片段里写 `<defs>`，id 是
/// `shadow-<序号>` / `gradient-<序号>` / `fade-<序号>` / `pattern-<序号>`：同一个页面里嵌多段
/// 这样的片段会撞 id，缩略图这类要反复嵌的场景别用阴影。
/// 页面背景图的 SVG：平铺用 pattern，其余按页面坐标摆放。
fn background_image_svg(image: &super::model::BackgroundImage, page: &Page) -> String {
    use super::model::BackgroundFit;
    let href = escape_xml(&asset_href(&image.asset_id));
    let (width, height) = (page.size.width, page.size.height);
    let (natural_width, natural_height) = (image.width, image.height);
    if natural_width <= 0.0 || natural_height <= 0.0 {
        return String::new();
    }
    match image.fit {
        BackgroundFit::Stretch => format!(
            "<image href=\"{href}\" x=\"0\" y=\"0\" width=\"{}\" height=\"{}\" preserveAspectRatio=\"none\"/>\n",
            num(width),
            num(height)
        ),
        BackgroundFit::Center => format!(
            "<image href=\"{href}\" x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" preserveAspectRatio=\"none\"/>\n",
            num((width - natural_width) / 2.0),
            num((height - natural_height) / 2.0),
            num(natural_width),
            num(natural_height)
        ),
        BackgroundFit::Tile => format!(
            "<defs><pattern id=\"page-background\" patternUnits=\"userSpaceOnUse\" width=\"{}\" height=\"{}\">             <image href=\"{href}\" width=\"{}\" height=\"{}\" preserveAspectRatio=\"none\"/></pattern></defs>\
             <rect width=\"{}\" height=\"{}\" fill=\"url(#page-background)\"/>\n",
            num(natural_width),
            num(natural_height),
            num(natural_width),
            num(natural_height),
            num(width),
            num(height)
        ),
    }
}

pub fn page_svg_fragment(page: &Page, measurer: &dyn TextMeasurer) -> String {
    // 贴纸 / 矢量艺术的片段：占位符按默认上下文展开（页码类极少出现在这里）
    let context = super::page_fields::FieldContext::default();
    let env = TextEnv::of(page, &context);
    svg_layers(
        page,
        measurer,
        Default::default(),
        render_page(page, measurer, &env),
        None,
    )
}
fn svg_layers(
    page: &Page,
    measurer: &dyn TextMeasurer,
    context: super::page_fields::FieldContext,
    items: Vec<RenderItem>,
    grid: Option<Point>,
) -> String {
    let mut out = String::new();
    if let Some(background) = &page.background {
        out.push_str(&format!(
            "<rect width=\"{}\" height=\"{}\" fill=\"{}\"/>\n",
            num(page.size.width),
            num(page.size.height),
            escape_xml(background)
        ));
    }
    // 页面背景图：背景色之上、水印之前
    if let Some(image) = &page.background_image {
        out.push_str(&background_image_svg(image, page));
    }
    if let Some(step) = grid {
        let (w, h) = (num(step.x), num(step.y));
        out.push_str(&format!(r##"<defs><pattern id="paper-grid" width="{w}" height="{h}" patternUnits="userSpaceOnUse"><path d="M0 {h}V0H{w}" fill="none" stroke="#94a3b8" stroke-width="0.7" stroke-opacity="0.6"/></pattern></defs><rect width="{}" height="{}" fill="url(#paper-grid)"/>"##,num(page.size.width),num(page.size.height)));
    }
    // 页面装饰（水印 → 边框与标题）：背景之上、元素之下
    out.push_str(&super::decoration::decorations_svg(
        &context.decorations(page, measurer),
    ));
    items_svg(items, out)
}

/// 先解析整页让选中的连线保留原端点、避障、跨线和标签，再按显示顺序取出目标。
pub fn selection_svg(
    page: &Page,
    measurer: &dyn TextMeasurer,
    ids: &[String],
    transparent: bool,
    env: &TextEnv,
) -> Option<String> {
    let targets: std::collections::HashSet<_> = ids.iter().map(String::as_str).collect();
    if targets.is_empty() || targets.len() != ids.len() {
        return None;
    }
    let visible = page.elements.iter().filter(|e| groups::visible(page, e));
    let mut items = Vec::with_capacity(ids.len());
    let mut extent: Option<Bounds> = None;
    for (item, element) in render_page(page, measurer, env).into_iter().zip(visible) {
        if targets.contains(item.id.as_str()) {
            let ink = item.paint_extent(element);
            extent = Some(extent.map_or(ink, |old| old.union(ink)));
            items.push(item);
        }
    }
    if items.len() != targets.len() {
        return None;
    }
    let bounds = extent?.expand(2.);
    let (x, y, w, h) = (
        num(bounds.min_x),
        num(bounds.min_y),
        num(bounds.width()),
        num(bounds.height()),
    );
    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="{x} {y} {w} {h}">"#
    );
    if !transparent {
        svg.push_str(&format!(
            r##"<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="#ffffff"/>"##
        ));
    }
    Some(items_svg(items, svg) + "</svg>")
}

/// 属性表的图片列。按呈现外框留出描边空间，长宽比由 SVG 自身保持。
pub fn item_thumbnail(
    page: &Page,
    measurer: &dyn TextMeasurer,
    id: &str,
    env: &TextEnv,
) -> Option<String> {
    let element = page
        .elements
        .iter()
        .find(|e| e.base().id == id && groups::visible(page, e))?;
    let item = render_element(
        page,
        element,
        measurer,
        &line_jump::PageJumps::of(page),
        super::topic_numbers::labels(page)
            .get(id)
            .map(String::as_str),
        env,
    );
    let bounds =
        super::geom::element_bounds(&presented_base(page, element)).expand(item.stroke_width + 4.);
    let svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="128" height="80" viewBox="{} {} {} {}">"#,
        num(bounds.min_x),
        num(bounds.min_y),
        num(bounds.width()),
        num(bounds.height())
    );
    Some(items_svg(vec![item], svg) + "</svg>")
}

pub(crate) fn items_svg(items: Vec<RenderItem>, mut out: String) -> String {
    // 定义和引用按相同次序编号，避免每个图形都在整页特效表里回查 id。
    let mut defs = String::new();
    let (mut shadows, mut gradients, mut fades, mut patterns) = (0.., 0.., 0.., 0..);
    for item in &items {
        if item.shadow.is_some() {
            defs.push_str(&shadow_filter(shadows.next().unwrap(), item));
        }
        for g in [&item.gradient, &item.stroke_gradient]
            .into_iter()
            .flatten()
        {
            defs.push_str(&gradient_def(gradients.next().unwrap(), g));
        }
        if let (Some(p), Some(shadow)) = (&item.perspective, &item.shadow) {
            defs.push_str(&fade_def(fades.next().unwrap(), p, shadow));
        }
        if let (Some(pic), Some([x, y, w, h])) = (&item.image_fill, item.image_fill_rect) {
            let index = patterns.next().unwrap();
            let (pw, ph) = if pic.fit == super::model::BackgroundFit::Tile {
                (w, h)
            } else {
                (item.width, item.height)
            };
            defs.push_str(&format!(r#"<pattern id="pattern-{index}" patternUnits="userSpaceOnUse" width="{}" height="{}"><image href="{}" x="{}" y="{}" width="{}" height="{}" preserveAspectRatio="none"/></pattern>"#,num(pw),num(ph),escape_xml(&asset_href(&pic.asset_id)),num(x),num(y),num(w),num(h)));
        }
        if let Some(p) = &item.pattern {
            defs.push_str(&pattern_def(patterns.next().unwrap(), p));
        }
    }
    if !defs.is_empty() {
        out.push_str("<defs>");
        out.push_str(&defs);
        out.push_str("</defs>\n");
    }
    let (mut shadows, mut gradients, mut fades, mut patterns) = (0.., 0.., 0.., 0..);
    for item in &items {
        let shadow_index = item.shadow.as_ref().and_then(|_| shadows.next());
        let gradient_index = item.gradient.as_ref().and_then(|_| gradients.next());
        let stroke = item
            .stroke_gradient
            .as_ref()
            .and_then(|_| gradients.next())
            .map(|index| format!("url(#gradient-{index})"))
            .unwrap_or_else(|| escape_xml(&item.stroke));
        let border = if item.stroke_outline.is_some() {
            "none"
        } else {
            &stroke
        };
        let fade_index = item
            .perspective
            .as_ref()
            .and(item.shadow.as_ref())
            .and_then(|_| fades.next());
        let pattern_index =
            (item.pattern.is_some() || item.image_fill.is_some()).then(|| patterns.next().unwrap());
        let local = item_local_transform(item, true);
        // 渐变 / 图案的填充写 `url(#…)`，其余写颜色；不透明度不是 1 时带上
        let fill = match (gradient_index, pattern_index) {
            (Some(index), _) => format!("url(#gradient-{index})"),
            (None, Some(index)) => format!("url(#pattern-{index})"),
            (None, None) => item.fill.as_deref().unwrap_or("none").to_string(),
        };
        let paint = paint_attrs(item);
        // 透视阴影的副本垫在图形下面：外层组只平移并挂模糊滤镜，里面一层套压扁、错开的矩阵；
        // 剪影用淡出渐变填、描（描边一并算进剪影）
        if let (Some(shadow_index), Some(fade_index), Some(perspective)) =
            (shadow_index, fade_index, item.perspective.as_ref())
        {
            if let Some(path) = &item.path {
                out.push_str(&format!(
                    "<g transform=\"translate({} {})\" filter=\"url(#shadow-{shadow_index})\">\
                     <g transform=\"matrix({})\">\
                     <path d=\"{}\" fill=\"url(#fade-{fade_index})\" stroke=\"url(#fade-{fade_index})\" stroke-width=\"{}\" stroke-linejoin=\"round\" stroke-linecap=\"round\" transform=\"{}\"/>\
                     </g></g>\n",
                    num(item.x),
                    num(item.y),
                    perspective.matrix,
                    escape_xml(path),
                    num(item.stroke_width),
                    local,
                ));
            }
        }
        // 与 GPU、PDF 共用轮廓语义。若直接从绘制后的 SourceAlpha 取外阴影，
        // 半透明填充和图片的透明像素会再次衰减阴影，描边还会改变投影边界。
        if let (Some(index), Some(shadow), Some(path)) = (shadow_index, &item.shadow, &item.path) {
            if shadow.shadow_kind == ShadowKind::Outer {
                out.push_str(&format!(
                    "<g transform=\"translate({} {})\" filter=\"url(#shadow-{index})\">\
                     <path d=\"{}\" fill=\"{}\" fill-opacity=\"{}\" stroke=\"none\" transform=\"{}\"/></g>\n",
                    num(item.x),
                    num(item.y),
                    escape_xml(path),
                    escape_xml(&shadow.color),
                    num(shadow.opacity),
                    format_args!("{}{}",item.shadow_transform.as_deref().unwrap_or_default(),local),
                ));
            }
        }
        // 只有内阴影直接在原图上合成。
        let shadowed = item
            .shadow
            .as_ref()
            .is_some_and(|s| s.shadow_kind == ShadowKind::Inner);
        let shape_transform = if shadowed && item.shadow_transform.is_none() {
            out.push_str(&format!(
                "<g transform=\"translate({} {})\" filter=\"url(#shadow-{})\">",
                num(item.x),
                num(item.y),
                shadow_index.expect("带阴影")
            ));
            local.clone()
        } else {
            item_transform(item, true)
        };
        if item.kind == RenderItemKind::Image {
            // 图片：`href` 得是能直接用的地址（data URL）——`asset:` 引用由调用方先换成它
            if let Some(href) = &item.href {
                if let Some(crop) = item.crop {
                    // 非破坏裁剪：嵌套的 `<svg>` 只露出裁剪区（单位框里的比例坐标），拉伸铺满元素框
                    out.push_str(&format!(
                        "<g transform=\"{}\"><svg x=\"0\" y=\"0\" width=\"{}\" height=\"{}\" viewBox=\"{} {} {} {}\" preserveAspectRatio=\"none\"><image href=\"{}\" x=\"0\" y=\"0\" width=\"1\" height=\"1\" preserveAspectRatio=\"none\"/></svg></g>\n",
                        shape_transform,
                        num(item.width),
                        num(item.height),
                        num(crop.x),
                        num(crop.y),
                        num(crop.width),
                        num(crop.height),
                        escape_xml(href),
                    ));
                } else {
                    out.push_str(&format!(
                        "<image href=\"{}\" width=\"{}\" height=\"{}\" preserveAspectRatio=\"none\" transform=\"{}\"/>\n",
                        escape_xml(href),
                        num(item.width),
                        num(item.height),
                        shape_transform,
                    ));
                }
            }
        }
        if let Some(path) = &item.path {
            out.push_str(&format!(
                "<path d=\"{}\" fill=\"{}\" stroke=\"{}\" stroke-width=\"{}\"{}{}{} transform=\"{}\"/>\n",
                escape_xml(path),
                escape_xml(&fill),
                border,
                num(item.stroke_width),
                paint,
                stroke_joins(item),
                dash_attr(item),
                shape_transform,
            ));
        }
        // 文本框的底与边框：垫在文字下面，不镜像（文字也不镜像）
        if item.kind == RenderItemKind::Text && (item.fill.is_some() || item.stroke_width > 0.0) {
            out.push_str(&format!(
                "<rect x=\"0\" y=\"0\" width=\"{}\" height=\"{}\" fill=\"{}\" stroke=\"{}\" stroke-width=\"{}\"{}{}{} transform=\"{}\"/>\n",
                num(item.width),
                num(item.height),
                escape_xml(&fill),
                border,
                num(item.stroke_width),
                paint,
                if item.line_cap.is_some() {stroke_joins(item)} else {""},
                dash_attr(item),
                item_transform(item, false),
            ));
        }
        if let Some(outline) = &item.stroke_outline {
            out.push_str(&format!(r#"<path d="{}" fill="{}" fill-rule="evenodd" fill-opacity="{}" stroke="none" transform="{}"/>"#,escape_xml(outline),stroke,num(item.stroke_opacity),shape_transform));
        }
        if let Some(marker) = &item.marker_path {
            out.push_str(&format!(
                "<path d=\"{}\" fill=\"{}\" stroke=\"none\"{} transform=\"{}\"/>\n",
                escape_xml(marker),
                stroke,
                if item.stroke_opacity == 1.0 {
                    String::new()
                } else {
                    format!(r#" fill-opacity="{}""#, num(item.stroke_opacity))
                },
                shape_transform,
            ));
        }
        if let (Some([x, y, w, h]), Some(href)) = (item.photo_rect, &item.href) {
            out.push_str(&format!(
                r#"<image href="{}" x="{}" y="{}" width="{}" height="{}" transform="{}"/>"#,
                escape_xml(href),
                num(x),
                num(y),
                num(w),
                num(h),
                shape_transform
            ));
        }
        if let Some(details) = &item.detail_path {
            out.push_str(&format!(
                "<path d=\"{}\" fill=\"none\" stroke=\"{}\" stroke-width=\"{}\"{}{}{} transform=\"{}\"/>\n",
                escape_xml(details),
                stroke,
                num(item.stroke_width),
                paint,
                stroke_joins(item),
                dash_attr(item),
                shape_transform,
            ));
        }
        if shadowed {
            if item.shadow_transform.is_some() {
                if let (Some(path), Some(s), Some(id)) = (&item.path, &item.shadow, shadow_index) {
                    out.push_str(&format!(r##"<g transform="translate({} {})" mask="url(#rim-{id})"><path d="{}" transform="{local}" fill="{}" fill-opacity="{}"/></g>"##,num(item.x),num(item.y),escape_xml(path),escape_xml(&s.color),num(s.opacity)));
                }
            } else {
                out.push_str("</g>\n");
            }
        }
        if !item.text.is_empty() {
            out.push_str(&format!(
                "<g transform=\"{}\">",
                item_transform(item, false)
            ));
            for line in &item.text {
                out.push_str(&text_svg(line));
            }
            out.push_str("</g>\n");
        }
    }
    out
}

fn gradient_def(id: usize, gradient: &LinearGradient) -> String {
    format!(
        "<linearGradient id=\"gradient-{id}\" gradientUnits=\"userSpaceOnUse\" x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\">\
         <stop offset=\"0\" stop-color=\"{}\"/><stop offset=\"1\" stop-color=\"{}\"/></linearGradient>",
        num(gradient.x1),
        num(gradient.y1),
        num(gradient.x2),
        num(gradient.y2),
        escape_xml(&gradient.from),
        escape_xml(&gradient.to),
    )
}

/// 填充 / 线条的不透明度属性：不是 1 时才写（完全透明的填充写 `fill-opacity=\"0\"`，
/// 不能省成 `fill=\"none\"`——界面要能取回这个颜色）。
fn paint_attrs(item: &RenderItem) -> String {
    let mut attrs = String::new();
    if item.fill.is_some() && item.fill_opacity != 1.0 {
        attrs.push_str(&format!(" fill-opacity=\"{}\"", num(item.fill_opacity)));
    }
    if item.stroke_width > 0.0 && item.stroke_opacity != 1.0 {
        attrs.push_str(&format!(" stroke-opacity=\"{}\"", num(item.stroke_opacity)));
    }
    attrs
}

fn dash_attr(item: &RenderItem) -> String {
    item.stroke_dasharray
        .as_deref()
        .map(|dash| format!(" stroke-dasharray=\"{dash}\""))
        .unwrap_or_default()
}

fn stroke_joins(item: &RenderItem) -> &'static str {
    use super::model::LineCap;
    if item.stroke_width <= 0.0 {
        return "";
    }
    match item.line_cap.unwrap_or_default() {
        LineCap::Butt => " stroke-linejoin=\"round\" stroke-linecap=\"butt\"",
        LineCap::Round => " stroke-linejoin=\"round\" stroke-linecap=\"round\"",
        LineCap::Square => " stroke-linejoin=\"round\" stroke-linecap=\"square\"",
    }
}

pub(super) fn text_svg(line: &TextLine) -> String {
    // TextLine.x 已是排版后的行首。再次居中会多减去半行宽。
    let mut attrs = format!(
        "<text x=\"{}\" y=\"{}\" font-family=\"{}\" font-size=\"{}\" fill=\"{}\" text-anchor=\"start\" dominant-baseline=\"central\"",
        num(line.x),
        num(line.y),
        escape_xml(&line.style.font_family),
        num(line.style.font_size),
        escape_xml(&line.style.color),
    );
    if line.style.bold {
        attrs.push_str(" font-weight=\"bold\"");
    }
    if line.style.italic {
        attrs.push_str(" font-style=\"italic\"");
    }
    let decoration = [
        line.style.underline.then_some("underline"),
        line.style.strike.then_some("line-through"),
        line.style
            .overline
            .unwrap_or_default()
            .then_some("overline"),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" ");
    if !decoration.is_empty() {
        attrs.push_str(&format!(" text-decoration=\"{decoration}\""));
    }
    // SVG 的 dy 向下为正，与 `baseline_shift` 相反
    if line.baseline_shift != 0.0 {
        attrs.push_str(&format!(" dy=\"{}\"", num(-line.baseline_shift)));
    }
    let mut out = String::new();
    if let Some(rect) = &line.highlight {
        out.push_str(&format!(
            "<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>\n",
            num(rect.min_x),
            num(rect.min_y),
            num(rect.width()),
            num(rect.height()),
            escape_xml(line.style.highlight.as_deref().unwrap_or("none")),
        ));
    }
    out.push_str(&format!("{attrs}>{}</text>\n", escape_xml(&line.content)));
    if let Some(angle) = line.rotation {
        return format!(
            r#"<g transform="rotate({} {} {})">{out}</g>"#,
            num(angle),
            num(line.x),
            num(line.y)
        );
    }
    out
}

pub(crate) fn escape_xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{
        AutoFit, ConnectorElement, ConnectorKind, ElementBase, Endpoint, LineStyle, Page, PageSize,
        PortRef, Script, ShapeElement, ShapeKind, TextElement, TextProps, TextStyle,
    };
    use crate::engine::text::FakeMeasurer;

    fn shape(id: &str, x: f64, y: f64, w: f64, h: f64) -> Element {
        let mut element =
            Element::Shape(ShapeElement::new(x, y, w, h, ShapeKind::RoundedRectangle));
        if let Element::Shape(shape) = &mut element {
            shape.base.id = id.to_string();
        }
        element
    }

    fn page_with(elements: Vec<Element>) -> Page {
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.elements = elements;
        page
    }

    fn centered_text(content: &str) -> TextProps {
        TextProps::new(content, TextStyle::default())
    }

    fn assert_close(actual: f64, expected: f64) {
        assert!((actual - expected).abs() < 1e-9, "{actual} ≠ {expected}");
    }

    #[test]
    fn paint_extent_keeps_overflow_text_and_rotation_out_of_page_sizing() {
        let mut e = shape("a", 100., 100., 100., 40.);
        if let Element::Shape(shape) = &mut e {
            let mut text = centered_text("Outside the frame ".repeat(20).as_str());
            text.wrap = false;
            shape.text = Some(text);
            shape.base.rotation = 90.;
        }
        let page = page_with(vec![e]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let frame = content_extent(&items, None).unwrap();
        assert_eq!(Some(frame), super::super::ops::content_bounds(&page));
        let paint = items[0].paint_bounds.unwrap();
        assert!(paint.contains(frame));
        assert!(paint.height() > frame.height() * 2.);
    }

    #[test]
    fn shape_renders_with_local_path_and_document_position() {
        let element = shape("a", 100.0, 50.0, 120.0, 60.0);
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let item = &items[0];
        assert_eq!(item.kind, RenderItemKind::Shape);
        assert_eq!(
            (item.x, item.y, item.width, item.height),
            (100.0, 50.0, 120.0, 60.0)
        );
        assert_eq!(item.rotation, 0.0);
        assert!(!item.flip_h && !item.flip_v);
        assert!(item.path.as_deref().unwrap().starts_with("M9.6 0"));
        assert_eq!(item.fill.as_deref(), Some("#ffffff"));
        assert_eq!(item.stroke, "#191919");
        assert_eq!(item.stroke_width, 1.0);
        assert!(item.text.is_empty());
        assert!(item.marker_path.is_none());
    }

    #[test]
    fn dashed_stroke_maps_to_dasharray() {
        let mut element = shape("a", 0.0, 0.0, 10.0, 10.0);
        if let Element::Shape(shape) = &mut element {
            shape.style.stroke.dash = DashStyle::Dash;
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        assert_eq!(items[0].stroke_dasharray.as_deref(), Some("4 3"));
    }

    #[test]
    fn dashes_grow_with_the_stroke_width() {
        // 线宽 2.5 的虚线：段长与间隔都是线宽的倍数
        let mut element = shape("a", 0.0, 0.0, 10.0, 10.0);
        if let Element::Shape(shape) = &mut element {
            shape.style.stroke.dash = DashStyle::DashDot;
            shape.style.stroke.width = 2.5;
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        assert_eq!(items[0].stroke_dasharray.as_deref(), Some("10 7.5 2.5 7.5"));
        // 连接线同理；线宽非法时按 1 算
        let mut connector = connector_between(
            Endpoint::Free {
                point: Point::new(0.0, 0.0),
            },
            Endpoint::Free {
                point: Point::new(50.0, 0.0),
            },
        );
        connector.style.dash = DashStyle::Dot;
        connector.style.width = 3.0;
        let items = render_page(
            &page_with(vec![Element::Connector(connector)]),
            &FakeMeasurer,
            &TextEnv::bare(),
        );
        assert_eq!(items[0].stroke_dasharray.as_deref(), Some("3 9"));
        assert_eq!(dasharray(DashStyle::Dot, 0.0).as_deref(), Some("1 3"));
    }

    #[test]
    fn render_page_keeps_draw_order() {
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 10.0, 10.0),
            shape("b", 20.0, 0.0, 10.0, 10.0),
        ]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "a");
        assert_eq!(items[1].id, "b");
    }

    #[test]
    fn shape_text_is_aligned_inside_the_inner_box() {
        let mut element = shape("a", 0.0, 0.0, 100.0, 50.0);
        if let Element::Shape(shape) = &mut element {
            shape.text = Some(centered_text("流程图"));
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let lines = &items[0].text;
        assert_eq!(lines.len(), 1);
        // 内边距 4：内宽 92；三字 30pt 居中 → x = 4 + 31 = 35；行高 12，垂直居中 y = 25
        assert_close(lines[0].x, 35.0);
        assert_close(lines[0].y, 25.0);
        assert_close(lines[0].width, 30.0);
        assert_eq!(lines[0].content, "流程图");
    }

    #[test]
    fn shape_text_follows_the_flip_into_the_mirror_image() {
        // 便签的文字区给右下的折角让位（右、下内缩）。水平翻转后折角在左上，文字区挪到左侧内缩；
        // 旧实现不认镜像，文字还排在翻转之前的那一侧、压在折角上
        let mut element = shape("a", 0.0, 0.0, 200.0, 100.0);
        if let Element::Shape(shape) = &mut element {
            shape.shape = ShapeKind::Note;
            shape.base.flip_h = true;
            shape.text = Some(centered_text("流程图"));
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let lines = &items[0].text;
        assert_eq!(lines.len(), 1);
        // 文字区 x = 0.1 × 200 = 20、宽 180；内边距 4：内宽 172；三字 30pt 居中 → x = 20 + 4 + 71
        assert_close(lines[0].x, 95.0);
    }

    #[test]
    fn shape_text_wraps_when_narrow() {
        let mut element = shape("a", 0.0, 0.0, 20.0, 50.0);
        if let Element::Shape(shape) = &mut element {
            shape.text = Some(centered_text("流程图"));
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let lines = &items[0].text;
        assert_eq!(lines.len(), 3, "内宽 12 只装得下一个字");
        assert_eq!(lines[0].content, "流");
        // 顶对齐（默认 Middle：内高 42，块高 36 → top = 4 + 3 = 7；首行中心 y = 13）
        assert_close(lines[0].y, 13.0);
    }

    #[test]
    fn standalone_text_element_renders_lines_only() {
        let mut element = Element::Text(crate::engine::model::TextElement {
            base: ElementBase::new(10.0, 20.0, 60.0, 20.0),
            text: centered_text("abcdefg"),
            style: Default::default(),
        });
        if let Element::Text(text) = &mut element {
            text.base.id = "t".to_string();
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let item = &items[0];
        assert_eq!(item.kind, RenderItemKind::Text);
        assert!(item.path.is_none() && item.fill.is_none());
        // 内宽 52，7 个半角字符 35pt，居中 → x = 4 + 8.5 = 12.5
        assert_eq!(item.text.len(), 1);
        assert_close(item.text[0].x, 12.5);
        assert_close(item.text[0].y, 10.0);
    }

    fn connector_between(start: Endpoint, end: Endpoint) -> ConnectorElement {
        ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Straight,
            start,
            end,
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
        }
    }

    fn port_endpoint(id: &str, index: u32) -> Endpoint {
        Endpoint::Port {
            element_id: id.to_string(),
            port: PortRef::Index { index },
        }
    }

    #[test]
    fn connector_renders_between_the_two_shapes() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.base.id = "c".to_string();
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 50.0),
            shape("b", 200.0, 0.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let item = items
            .iter()
            .find(|item| item.kind == RenderItemKind::Connector)
            .expect("连接线渲染项");
        // 起点 a 的右中 (100,25)，终点 b 的左中 (200,25)
        assert_eq!((item.x, item.y), (100.0, 25.0));
        assert_close(item.width, 100.0);
        assert_eq!(item.path.as_deref(), Some("M0 0 L100 0"));
        // 默认终点箭头是实心三角：tip 在局部 (100, 0)
        let marker = item.marker_path.as_deref().expect("箭头");
        assert!(marker.starts_with("M100 0 L"), "{marker}");
    }

    #[test]
    fn presented_base_follows_the_route_for_connectors() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        // 模型里的 base 只是占位
        connector.base = ElementBase::new(999.0, 999.0, 1.0, 1.0);
        connector.base.id = "c".to_string();
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 50.0),
            shape("b", 200.0, 0.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let line = presented_base(&page, &page.elements[2]);
        // 路线从 (100,25) 到 (200,25)：高度退化成最小 1
        assert_eq!((line.x, line.y, line.width), (100.0, 25.0, 100.0));
        assert_close(line.height, 1.0);
        assert_eq!(line.rotation, 0.0);
        assert_eq!(line.id, "c");
        // 形状原样返回 base
        let rect = presented_base(&page, &page.elements[0]);
        assert_eq!(
            (rect.x, rect.y, rect.width, rect.height),
            (0.0, 0.0, 100.0, 50.0)
        );
    }

    fn connector_of(page: &Page) -> &ConnectorElement {
        match page.elements.last().expect("页面里有元素") {
            Element::Connector(connector) => connector,
            _ => panic!("最后一个元素应是连接线"),
        }
    }

    #[test]
    fn label_on_a_vertical_line_is_one_line_to_the_right_of_it() {
        // 上下两个图形之间的竖直连接线：标注排成一行（不按线的宽度 0 去折行），放在线的右侧，
        // 不让线从字中间穿过去
        let mut connector = connector_between(port_endpoint("a", 2), port_endpoint("b", 0));
        connector.connector = ConnectorKind::Orthogonal;
        connector.text = Some(centered_text("是的"));
        let page = page_with(vec![
            shape("a", 100.0, 0.0, 100.0, 60.0),
            shape("b", 100.0, 200.0, 100.0, 60.0),
            Element::Connector(connector),
        ]);
        let item = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[2];
        assert_eq!(item.text.len(), 1, "{:?}", item.text);
        let line = &item.text[0];
        // 竖线在 x = 150：文字整体在它右边，垂直方向居中在线段的中点
        assert!(item.x + line.x > 150.0 + LABEL_SIDE_GAP, "{item:?}");
        assert_close(item.y + line.y, 130.0);
    }

    #[test]
    fn label_above_a_horizontal_line_keeps_its_editing_anchor() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        let blank = render_page(
            &page_with(vec![
                shape("a", 0., 0., 100., 50.),
                shape("b", 200., 0., 100., 50.),
                Element::Connector(connector.clone()),
            ]),
            &FakeMeasurer,
            &TextEnv::bare(),
        )
        .remove(2);
        connector.text = Some(centered_text("关联"));
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 50.0),
            shape("b", 200.0, 0.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let item = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[2];
        assert_eq!(item.text.len(), 1, "{:?}", item.text);
        let line = &item.text[0];
        // 编辑前后文字块下缘稳定，不会压住中点折线手柄。
        assert_close(item.x + line.x + line.width / 2.0, 150.0);
        assert_close(item.y + item.text_box.max_y, 25. - LABEL_SIDE_GAP);
        assert_close(blank.y + blank.text_box.max_y, item.y + item.text_box.max_y);
        assert!(item.y + line.y < 25. - LABEL_SIDE_GAP);
    }

    #[test]
    fn path_labels_use_local_tangents_and_preserve_graphemes() {
        use super::super::model::TextPath;
        let mut c = connector_between(free_endpoint(240., 280.), free_endpoint(140., 180.));
        let mut text = centered_text("中e\u{301}");
        text.style.text_path = Some(TextPath::Above);
        text.style.highlight = Some("#ffeeee".into());
        c.text = Some(text);
        let render = |c| {
            render_page(
                &page_with(vec![Element::Connector(c)]),
                &FakeMeasurer,
                &TextEnv::bare(),
            )
            .remove(0)
        };
        let a = render(c.clone());
        assert_eq!(a.text.len(), 2);
        assert_eq!(a.text[1].content, "e\u{301}");
        assert_close(a.text[0].rotation.unwrap(), 45.);
        assert!(a.text[0].y < a.text[0].x);
        assert!(text_svg(&a.text[0]).starts_with(r#"<g transform="rotate(45 "#));
        c.text.as_mut().unwrap().style.text_path = Some(TextPath::Reverse);
        assert_close(render(c.clone()).text[0].rotation.unwrap(), -135.);
        c.end = c.start.clone();
        assert!(render(c).text[0].rotation.is_none());
    }

    #[test]
    fn justify_only_expands_continuations_and_tracking_changes_wrapping() {
        let mut text = centered_text("甲乙丙丁\n戊己");
        text.style.font_size = 10.;
        text.style.align = TextAlign::Justify;
        let lines = text_lines(35., 90., &text, &FakeMeasurer);
        assert_eq!(lines.len(), 6);
        assert_close(lines[1].x - lines[0].x, 17.);
        assert_close(lines[3].x - lines[2].x, 10.);
        assert_close(lines[5].x - lines[4].x, 10.);
        text.style.letter_spacing = Some(3.);
        text.style.align = TextAlign::Left;
        let lines = text_lines(40., 90., &text, &FakeMeasurer);
        assert_close(lines[1].x - lines[0].x, 13.);
        assert!(lines[2].y > lines[1].y);
        assert_close(lines[2].x, lines[0].x);
    }

    fn vertical_label(connector_text: Option<&str>) -> RenderItem {
        // 上下两个图形之间的竖直连接线：竖线在 x = 150，从 y = 60 到 y = 200
        let mut connector = connector_between(port_endpoint("a", 2), port_endpoint("b", 0));
        connector.connector = ConnectorKind::Orthogonal;
        connector.text = connector_text.map(centered_text);
        let page = page_with(vec![
            shape("a", 100.0, 0.0, 100.0, 60.0),
            shape("b", 100.0, 200.0, 100.0, 60.0),
            Element::Connector(connector),
        ]);
        render_page(&page, &FakeMeasurer, &TextEnv::bare()).remove(2)
    }

    #[test]
    fn text_box_of_a_vertical_label_sits_to_the_right_of_the_line() {
        // 没有标注：按默认样式给一行高的空块，左缘贴着线右侧 LABEL_SIDE_GAP，宽不小于换行宽度
        let empty = vertical_label(None);
        let box_of = |item: &RenderItem| {
            (
                item.x + item.text_box.min_x,
                item.y + item.text_box.min_y,
                item.text_box.width(),
                item.text_box.height(),
            )
        };
        let (left, top, width, height) = box_of(&empty);
        assert_close(left, 150.0 + LABEL_SIDE_GAP);
        assert_close(top + height / 2.0, 130.0);
        assert!(width >= LABEL_MIN_WIDTH, "宽 {width}");
        // 一行（12）+ 上下内边距
        assert_close(height, 12.0 + 2.0 * TEXT_PADDING);
        assert!(empty.text.is_empty(), "没有标注就不排行");

        // 有了标注：块的左缘不变（编辑框从这里往右长，输完的字不挪位），字在线的右侧、垂直居中
        let labelled = vertical_label(Some("是的"));
        let (left, top, _, _) = box_of(&labelled);
        assert_close(left, 150.0 + LABEL_SIDE_GAP);
        assert_close(top, 130.0 - (12.0 + 2.0 * TEXT_PADDING) / 2.0);
        let line = &labelled.text[0];
        assert_close(labelled.x + line.x, 150.0 + LABEL_SIDE_GAP + TEXT_PADDING);
        assert_close(labelled.y + line.y, 130.0);
    }

    #[test]
    fn text_box_of_a_label_starts_at_the_label_and_spans_the_wrap_width() {
        // 折线：从 a 的右边出来，沿用户定的路向右、再向下进到 b 的顶边——弧长中点落在横段上，
        // 标注放在横段上方（渲染项的包围盒中心不在弧长中点上，旧实现把编辑框摆在包围盒上）
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 0));
        connector.connector = ConnectorKind::Orthogonal;
        connector.waypoints = vec![Point::new(300.0, 25.0), Point::new(350.0, 25.0)];
        connector.text = Some(centered_text("否"));
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 50.0),
            shape("b", 300.0, 60.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let item = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[2];
        let route = route_of(&page, connector_of(&page));
        let flat = routing::flatten(&route, CONNECTOR_LABEL_SAMPLES);
        let (midpoint, vertical) = routing::polyline_midpoint(&flat).expect("路线有中点");
        assert!(!vertical, "弧长中点在横段上");
        let line = &item.text[0];
        // 文字块的左缘就是标注块的左缘（编辑框从这里往右长）；标注横向居中，整块在线上方
        let label_left = item.x + item.text_box.min_x + TEXT_PADDING;
        assert_close(label_left, item.x + line.x);
        assert_close(label_left + line.width / 2.0, midpoint.x);
        assert!(item.y + line.y < midpoint.y - LABEL_SIDE_GAP);
        // 块的宽度是排版宽度（路线包围盒的宽度，不小于换行下限）——编辑框在这里面折行
        assert_close(
            item.text_box.width(),
            item.width.max(LABEL_MIN_WIDTH) + 2.0 * TEXT_PADDING,
        );
        assert_close(item.y + item.text_box.max_y, midpoint.y - LABEL_SIDE_GAP);
    }

    #[test]
    fn a_label_goes_below_the_line_where_a_shape_sits_above_it() {
        // 甲 → 乙的横线在 y = 30 上：平时标注在线上方；线上方压着一个图形就换到下方
        let horizontal = |text: &str| {
            let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
            connector.connector = ConnectorKind::Orthogonal;
            connector.text = Some(centered_text(text));
            connector
        };
        let centre = |item: &RenderItem| {
            (
                item.x + item.text[0].x + item.text[0].width / 2.0,
                item.y + item.text[0].y,
            )
        };
        let open = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 60.0),
            shape("b", 300.0, 0.0, 100.0, 60.0),
            Element::Connector(horizontal("否")),
        ]);
        let (x, y) = centre(&render_page(&open, &FakeMeasurer, &TextEnv::bare())[2]);
        assert!(
            (x - 200.0).abs() < 0.01 && y < 30.0 - LABEL_SIDE_GAP,
            "({x}, {y})"
        );
        let blocked = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 60.0),
            shape("b", 300.0, 0.0, 100.0, 60.0),
            shape("c", 150.0, 0.0, 100.0, 20.0),
            Element::Connector(horizontal("否")),
        ]);
        let (x, y) = centre(&render_page(&blocked, &FakeMeasurer, &TextEnv::bare())[3]);
        assert!(
            (x - 200.0).abs() < 0.01 && y > 30.0 + LABEL_SIDE_GAP,
            "({x}, {y})"
        );
        // 藏在层里的图形不挡
        let mut hidden = blocked.clone();
        let Element::Shape(c) = &mut hidden.elements[2] else {
            unreachable!()
        };
        c.base.layer_id = Some("away".into());
        hidden.layers.push(super::super::model::Layer {
            id: "away".into(),
            name: "藏".into(),
            visible: false,
            locked: false,
            printable: None,
        });
        let (x, y) = centre(&render_page(&hidden, &FakeMeasurer, &TextEnv::bare())[2]);
        assert!(
            (x - 200.0).abs() < 0.01 && y < 30.0 - LABEL_SIDE_GAP,
            "({x}, {y})"
        );
    }

    #[test]
    fn labels_of_two_connectors_between_the_same_pair_go_to_opposite_sides() {
        // 甲 → 乙与乙 → 甲的两条线重叠在同一横段上：两个标注原本都落在线上方的中点，后渲染的躲到下方
        let mut there = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        there.text = Some(centered_text("是"));
        let mut back = connector_between(port_endpoint("b", 3), port_endpoint("a", 1));
        back.text = Some(centered_text("否"));
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 60.0),
            shape("b", 300.0, 0.0, 100.0, 60.0),
            Element::Connector(there),
            Element::Connector(back),
        ]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        assert!(items[2].y + items[2].text[0].y < 30.0, "先渲染的在上方");
        assert!(items[3].y + items[3].text[0].y > 30.0, "后渲染的在下方");
    }

    #[test]
    fn a_label_keeps_clear_of_a_bend_and_slides_away_from_a_crossing_line() {
        // 折线 50 / 100 / 150：弧长中点正落在第一个拐角 (150,230) 上——标注沿着竖段往上退，
        // 不骑在拐角上
        let mut bent = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        bent.connector = ConnectorKind::Orthogonal;
        bent.waypoints = vec![Point::new(150.0, 130.0), Point::new(150.0, 230.0)];
        bent.text = Some(centered_text("否"));
        let page = page_with(vec![
            shape("a", 0.0, 100.0, 100.0, 60.0),
            shape("b", 300.0, 200.0, 100.0, 60.0),
            Element::Connector(bent),
        ]);
        let item = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[2];
        let (x, y) = (item.x + item.text[0].x, item.y + item.text[0].y);
        assert!(
            x > 150.0 + LABEL_SIDE_GAP && y < 230.0 - crate::engine::label_place::BEND_MARGIN,
            "({x}, {y})"
        );

        // 甲 → 乙的横线中点处被一条竖线穿过：两侧都被穿过的落点不用，沿横段挪到最近的空位
        let mut labelled = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        labelled.connector = ConnectorKind::Orthogonal;
        labelled.text = Some(centered_text("否"));
        let crossing = connector_between(port_endpoint("d", 0), free_endpoint(200.0, -40.0));
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 60.0),
            shape("b", 300.0, 0.0, 100.0, 60.0),
            shape("d", 180.0, 100.0, 40.0, 40.0),
            Element::Connector(labelled),
            Element::Connector(crossing),
        ]);
        let item = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[3];
        let x = item.x + item.text[0].x + item.text[0].width / 2.0;
        assert!(x < 200.0 - 20.0, "挪开了交叉点：{x}");
        assert!(item.y + item.text[0].y < 30.0, "仍在上方");
    }

    #[test]
    fn text_box_follows_the_text_area_of_each_kind() {
        // 形状：文字区（菱形四边各收 1/4）；文本框：自身
        let mut diamond = shape("a", 0.0, 0.0, 120.0, 80.0);
        if let Element::Shape(shape) = &mut diamond {
            shape.shape = ShapeKind::Diamond;
        }
        let mut text = Element::Text(crate::engine::model::TextElement {
            base: ElementBase::new(10.0, 20.0, 60.0, 20.0),
            text: centered_text("abcdefg"),
            style: Default::default(),
        });
        if let Element::Text(text) = &mut text {
            text.base.id = "t".to_string();
        }
        let items = render_page(
            &page_with(vec![diamond, text]),
            &FakeMeasurer,
            &TextEnv::bare(),
        );
        assert_eq!(
            (
                items[0].text_box.min_x,
                items[0].text_box.min_y,
                items[0].text_box.width(),
                items[0].text_box.height(),
            ),
            (30.0, 20.0, 60.0, 40.0)
        );
        assert_eq!(
            (
                items[1].text_box.min_x,
                items[1].text_box.min_y,
                items[1].text_box.max_x,
                items[1].text_box.max_y,
            ),
            (0.0, 0.0, 60.0, 20.0)
        );
        // 文字区跟着翻转：翻过去的便签，文字区与文字行在同一侧
        let mut note = shape("a", 0.0, 0.0, 200.0, 100.0);
        if let Element::Shape(shape) = &mut note {
            shape.shape = ShapeKind::Note;
            shape.base.flip_h = true;
            shape.text = Some(centered_text("流程图"));
        }
        let item = &render_page(&page_with(vec![note]), &FakeMeasurer, &TextEnv::bare())[0];
        assert_close(item.text_box.min_x, 20.0);
        assert!(item.text[0].x >= item.text_box.min_x);
    }

    #[test]
    fn auto_port_position_and_direction_face_the_adjacent_waypoint() {
        // 起点是自动端口：有拐点时，端口落在朝向第一个拐点的那条边上，出线方向也是那条边的外法向
        // （另一端在正下方，但线先去右边的拐点：不能端口在右边、出线方向却朝下）
        let mut connector = connector_between(
            Endpoint::Port {
                element_id: "a".to_string(),
                port: PortRef::Auto,
            },
            Endpoint::Free {
                point: Point::new(50.0, 300.0),
            },
        );
        connector.connector = ConnectorKind::Orthogonal;
        connector.waypoints = vec![Point::new(300.0, 50.0)];
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 100.0),
            Element::Connector(connector),
        ]);
        let (start, end, start_dir, end_dir) = connector_ends(&page.elements, connector_of(&page));
        assert_eq!((start.x, start.y), (100.0, 50.0));
        assert_eq!((end.x, end.y), (50.0, 300.0));
        let dir = start_dir.expect("钉在元素上的端点有出线方向");
        assert!(dir.x > 0.999 && dir.y.abs() < 1e-6, "{dir:?}");
        // 自由端没有出线方向
        assert_eq!(end_dir, None);
    }

    #[test]
    fn a_self_loop_routes_around_the_outside_of_its_shape() {
        // 两头钉在同一个图形的左右端口上：从图形上方绕一圈，不横穿图形
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("a", 3));
        connector.connector = ConnectorKind::Orthogonal;
        connector.base.id = "c".to_string();
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let routing::Route::Polyline(points) = route_of(&page, connector_of(&page)) else {
            panic!("自环应是折线");
        };
        let actual: Vec<(f64, f64)> = points.iter().map(|p| (p.x, p.y)).collect();
        assert_eq!(
            actual,
            vec![
                (100.0, 25.0),
                (130.0, 25.0),
                (130.0, -30.0),
                (-30.0, -30.0),
                (-30.0, 25.0),
                (0.0, 25.0),
            ]
        );
        let item = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[1];
        // 选中框跟着路线走：包住自环伸到图形上方的那一圈（路线的纵向范围是 -30..25）
        assert_eq!((item.x, item.y), (-30.0, -30.0));
        assert_close(item.width, 160.0);
        assert_close(item.height, 55.0);
        assert_eq!(
            item.ends,
            vec![Point::new(100.0, 25.0), Point::new(0.0, 25.0)]
        );
    }

    #[test]
    fn single_segment_curve_renders_its_cubic() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.connector = ConnectorKind::Curved;
        connector.base.id = "c".to_string();
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 50.0),
            shape("b", 200.0, 0.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let item = render_page(&page, &FakeMeasurer, &TextEnv::bare())
            .into_iter()
            .find(|item| item.kind == RenderItemKind::Connector)
            .expect("连接线渲染项");
        // 一段三次贝塞尔：控制点在段长的 1/3 与 2/3 处
        assert_eq!(item.path.as_deref(), Some("M0 0 C33.333 0 66.667 0 100 0"));
        assert!(item.marker_path.is_some(), "默认终点箭头还在");
    }

    #[test]
    fn open_arrowhead_joins_the_stroked_path() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.style.begin_arrow = Arrowhead::Open;
        connector.style.end_arrow = Arrowhead::None;
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 50.0),
            shape("b", 200.0, 0.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let item = items
            .iter()
            .find(|item| item.kind == RenderItemKind::Connector)
            .expect("连接线渲染项");
        assert!(item.marker_path.is_none());
        // 开口箭头是主路径上的两段折线（起点在局部 (0,0)）
        let path = item.path.as_deref().expect("路径");
        assert!(path.contains(" M6 -2.4 L0 0"), "{path}");
        assert!(path.contains(" M6 2.4 L0 0"), "{path}");
        assert_eq!(&path[..item.flow_path_end.unwrap() as usize], "M0 0 L100 0");
    }

    #[test]
    fn flow_sections_share_one_phase_across_unequal_gaps() {
        let d = "M0 0 L20 0 M30 0 L40 0 L40 20 M50 20 L100 20 M94 18 L100 20 M94 22 L100 20";
        let end = flow_path_end(Some(d), Arrowhead::None, Arrowhead::Open);
        let slices = flow_sections(Some(d), end).unwrap();
        assert_eq!(slices.len(), 3);
        for (part, expected) in slices.iter().zip([(0., 20.), (20., 30.), (50., 50.)]) {
            assert_eq!((part.offset, part.length), expected);
            assert_eq!(
                d[part.start as usize..part.end as usize]
                    .matches('M')
                    .count(),
                1
            );
        }
        assert_eq!(slices[2].end, end.unwrap());
        assert!(flow_sections(Some("M0 0 L20 0"), None).is_none());
    }

    #[test]
    fn flow_preserves_jump_gaps_and_sketch_curves_but_skips_both_open_heads() {
        let mut path = Some(
            "M0 0 L40 0 M60 0 L100 0 M6 -2 L0 0 M6 2 L0 0 M94 -2 L100 0 M94 2 L100 0".to_string(),
        );
        super::super::sketch::draw(&mut path);
        let d = path.as_deref().unwrap();
        let stop = flow_path_end(Some(d), Arrowhead::Open, Arrowhead::Open).unwrap();
        let body = &d[..stop as usize];
        assert_eq!(body.matches('M').count(), 2);
        assert_eq!(body.matches('C').count(), 2);
        let pieces = flow_sections(Some(d), Some(stop)).unwrap();
        assert_eq!(pieces.len(), 2);
        assert_eq!(pieces[1].offset, pieces[0].length);
        assert!((pieces[1].offset + pieces[1].length - 100.).abs() < 1e-8);
        assert!(body.ends_with("100,0") || body.ends_with("100 0"), "{body}");
        assert_eq!(
            flow_path_end(Some(d), Arrowhead::None, Arrowhead::Triangle),
            None
        );
        assert_eq!(
            flow_path_end(Some("M0 0"), Arrowhead::Open, Arrowhead::None),
            None
        );
    }

    #[test]
    fn connector_with_missing_element_still_renders() {
        let mut connector = connector_between(
            port_endpoint("ghost", 1),
            Endpoint::Free {
                point: Point::new(300.0, 100.0),
            },
        );
        connector.style.end_arrow = Arrowhead::None;
        let page = page_with(vec![Element::Connector(connector)]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        // 不 panic，路径存在（起点退化为原点）
        let item = &items[0];
        assert!(item.path.is_some());
    }

    #[test]
    fn orthogonal_connector_renders_an_elbow() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 0));
        connector.connector = ConnectorKind::Orthogonal;
        connector.style.end_arrow = Arrowhead::None;
        // b 放在 a 的右下方：a 右中 (100,25) 水平出线；b 上中 (150,150) 竖直到达 → 单拐 (150,25)
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 50.0),
            shape("b", 100.0, 150.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let item = items
            .iter()
            .find(|item| item.kind == RenderItemKind::Connector)
            .expect("连接线渲染项");
        let path = item.path.as_deref().expect("路径");
        // 局部坐标：起点 (100,25) → 拐点 (150,25) → 终点 (150,150)
        assert_eq!(path, "M0 0 L50 0 L50 125");
    }

    fn polyline_of(page: &Page, index: usize) -> Vec<Point> {
        let Element::Connector(connector) = &page.elements[index] else {
            panic!("应是连接线");
        };
        match route_of(page, connector) {
            Route::Polyline(points) => points,
            Route::Cubic(_) => panic!("直角线应是折线"),
        }
    }

    #[test]
    fn orthogonal_connector_routes_around_a_shape_in_between() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.connector = ConnectorKind::Orthogonal;
        connector.base.id = "c".to_string();
        // a → b 之间隔着 c（两头一样远，取先直走再拐的那条）：直角线从 c 下方绕过去，离它的边 8pt
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 60.0),
            shape("b", 260.0, 0.0, 100.0, 60.0),
            shape("mid", 140.0, -10.0, 80.0, 80.0),
            Element::Connector(connector),
        ]);
        let points = polyline_of(&page, 3);
        let got: Vec<(f64, f64)> = points.iter().map(|p| (p.x, p.y)).collect();
        assert_eq!(
            got,
            vec![
                (100.0, 30.0),
                (132.0, 30.0),
                (132.0, 78.0),
                (228.0, 78.0),
                (228.0, 30.0),
                (260.0, 30.0)
            ]
        );
        // 选中框（呈现几何）跟着路线走：底边到了 c 下方
        let bounds = presented_base(&page, &page.elements[3]);
        assert_close(bounds.y, 30.0);
        assert_close(bounds.height, 48.0);
    }

    #[test]
    fn text_elements_are_obstacles_too() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.connector = ConnectorKind::Orthogonal;
        connector.base.id = "c".to_string();
        let mut note = Element::Text(crate::engine::model::TextElement {
            base: ElementBase::new(150.0, -10.0, 60.0, 80.0),
            text: centered_text("注"),
            style: Default::default(),
        });
        if let Element::Text(inner) = &mut note {
            inner.base.id = "note".to_string();
        }
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 60.0),
            shape("b", 260.0, 0.0, 100.0, 60.0),
            note,
            Element::Connector(connector),
        ]);
        let points = polyline_of(&page, 3);
        // 文本框 (150,-10)-(210,70)（外扩 8 后 142..218 × -18..78）：路线贴着它的上边或下边绕
        assert!(
            points.iter().any(|p| p.y == -18.0) || points.iter().any(|p| p.y == 78.0),
            "{points:?}"
        );
        assert!(points.len() >= 4 && points.len() <= 6, "{points:?}");
        let blocked = Bounds::from_rect(150.0, -10.0, 60.0, 80.0).expand(7.0);
        for segment in points.windows(2) {
            let (a, b) = (segment[0], segment[1]);
            let penetrates = if (a.y - b.y).abs() < 1e-6 {
                a.y > blocked.min_y
                    && a.y < blocked.max_y
                    && a.x.max(b.x) > blocked.min_x
                    && a.x.min(b.x) < blocked.max_x
            } else {
                a.x > blocked.min_x
                    && a.x < blocked.max_x
                    && a.y.max(b.y) > blocked.min_y
                    && a.y.min(b.y) < blocked.max_y
            };
            assert!(!penetrates, "线段 {a:?}→{b:?} 穿过了文本框 {blocked:?}");
        }
    }

    #[test]
    fn shapes_on_a_container_connect_straight_across_it() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.connector = ConnectorKind::Orthogonal;
        connector.base.id = "c".to_string();
        // 两个图形都在一块大底板上：底板是背景，不绕
        let page = page_with(vec![
            shape("bg", -200.0, -150.0, 900.0, 400.0),
            shape("a", 0.0, 0.0, 100.0, 60.0),
            shape("b", 260.0, 0.0, 100.0, 60.0),
            Element::Connector(connector),
        ]);
        let points = polyline_of(&page, 3);
        assert_eq!(points.len(), 2, "{points:?}");
        assert_eq!((points[0].x, points[0].y), (100.0, 30.0));
        assert_eq!((points[1].x, points[1].y), (260.0, 30.0));
    }

    #[test]
    fn flip_flags_pass_through() {
        let mut element = shape("a", 0.0, 0.0, 10.0, 10.0);
        if let Element::Shape(shape) = &mut element {
            shape.base.flip_h = true;
            shape.base.flip_v = true;
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        assert!(items[0].flip_h && items[0].flip_v);
    }

    #[test]
    fn detail_lines_ride_along_in_render_items_and_export() {
        let mut element = shape("a", 10.0, 20.0, 100.0, 140.0);
        if let Element::Shape(inner) = &mut element {
            inner.shape = ShapeKind::Cylinder;
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        // 圆柱：顶面椭圆的下半圈是细节线；矩形这类没有细节线的形状是 None
        let details = items[0].detail_path.as_deref().expect("圆柱有细节线");
        assert!(
            details.starts_with("M0 20 A50 20 0 0 0 100 20"),
            "{details}"
        );
        let svg = page_to_svg(&page, &FakeMeasurer);
        assert!(
            svg.contains(&format!(
                "<path d=\"{details}\" fill=\"none\" stroke=\"#191919\""
            )),
            "导出里也要带上细节线：{svg}"
        );
        let plain = page_with(vec![shape("b", 0.0, 0.0, 100.0, 50.0)]);
        assert_eq!(
            render_page(&plain, &FakeMeasurer, &TextEnv::bare())[0].detail_path,
            None
        );
    }

    #[test]
    fn text_of_pointed_shapes_stays_inside_the_text_area() {
        // 菱形：文字区是四边各收 1/4 的矩形，再留内边距 4
        let mut element = shape("a", 0.0, 0.0, 120.0, 80.0);
        if let Element::Shape(inner) = &mut element {
            inner.shape = ShapeKind::Diamond;
            inner.text = Some(centered_text("流程图"));
        }
        let page = page_with(vec![element]);
        let lines = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[0].text;
        // 文字区 (30,20,60,40)：内宽 52、内高 32 → 三字 30pt 居中 x = 30 + 4 + 11 = 45，y = 20 + 20
        assert_close(lines[0].x, 45.0);
        assert_close(lines[0].y, 40.0);
        // 向右的箭头：文字只在箭杆（上 1/4 到下 3/4）里垂直居中
        let mut element = shape("b", 0.0, 0.0, 120.0, 60.0);
        if let Element::Shape(inner) = &mut element {
            inner.shape = ShapeKind::ArrowRight;
            inner.text = Some(centered_text("流程图"));
        }
        let page = page_with(vec![element]);
        let lines = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[0].text;
        assert_close(lines[0].y, 30.0);
        assert_close(lines[0].x, 6.0 + 4.0 + (66.0 - 8.0 - 30.0) / 2.0);
    }

    fn shape_with_text(content: &str, style: TextStyle) -> Page {
        let mut element = shape("a", 0.0, 0.0, 120.0, 60.0);
        if let Element::Shape(shape) = &mut element {
            shape.text = Some(TextProps::new(content, style));
        }
        page_with(vec![element])
    }

    #[test]
    fn superscript_and_subscript_shrink_the_text_and_shift_the_baseline() {
        let style = TextStyle {
            script: Script::Superscript,
            ..TextStyle::default()
        };
        let lines = &render_page(
            &shape_with_text("x2", style),
            &FakeMeasurer,
            &TextEnv::bare(),
        )[0]
        .text;
        // 字号缩到 60%，基线抬升原字号的 33%；位移记在行上，样式里只剩缩小后的字号
        assert_close(lines[0].style.font_size, 6.0);
        assert_close(lines[0].baseline_shift, 3.3);
        // 宽度按缩小后的字号量：2 个半角 × 0.5 × 6
        assert_close(lines[0].width, 6.0);
        assert_eq!(lines[0].highlight, None);

        let style = TextStyle {
            script: Script::Subscript,
            ..TextStyle::default()
        };
        let lines = &render_page(
            &shape_with_text("x2", style),
            &FakeMeasurer,
            &TextEnv::bare(),
        )[0]
        .text;
        assert_close(lines[0].style.font_size, 6.0);
        assert_close(lines[0].baseline_shift, -2.0);
        // 普通文字：原字号、不位移
        let lines = &render_page(
            &shape_with_text("x2", TextStyle::default()),
            &FakeMeasurer,
            &TextEnv::bare(),
        )[0]
        .text;
        assert_close(lines[0].style.font_size, 10.0);
        assert_close(lines[0].baseline_shift, 0.0);
    }

    #[test]
    fn highlight_lays_a_coloured_block_under_every_line() {
        let style = TextStyle {
            highlight: Some("#ffff00".to_string()),
            ..TextStyle::default()
        };
        let page = shape_with_text("一\n二", style);
        let lines = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[0].text;
        assert_eq!(lines.len(), 2);
        for line in lines {
            let rect = line.highlight.expect("高光色块");
            // 行高 12：色块上下各到行盒的边，左右比文字各宽 1
            assert_close(rect.min_y, line.y - 6.0);
            assert_close(rect.max_y, line.y + 6.0);
            assert_close(rect.min_x, line.x - 1.0);
            assert_close(rect.max_x, line.x + line.width + 1.0);
        }
        assert_ne!(lines[0].highlight, lines[1].highlight, "两行各有一块");
        // 导出：色块在文字前面（垫在下面）
        let svg = page_to_svg(&page, &FakeMeasurer);
        let rect_at = svg.find("<rect x=\"").expect("色块");
        let text_at = svg.find("<text ").expect("文字");
        assert!(rect_at < text_at, "{svg}");
        assert!(svg.contains("fill=\"#ffff00\"/>"), "{svg}");
        // 上下标的导出带 dy（向下为正，所以取反）
        let style = TextStyle {
            script: Script::Superscript,
            ..TextStyle::default()
        };
        let svg = page_to_svg(&shape_with_text("x", style), &FakeMeasurer);
        assert!(svg.contains(" dy=\"-3.3\""), "{svg}");
    }

    #[test]
    fn page_background_image_is_drawn_before_decorations_and_elements() {
        use super::super::model::{BackgroundFit, BackgroundImage};
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.background_image = Some(BackgroundImage {
            asset_id: "bg-1".to_string(),
            fit: BackgroundFit::Tile,
            width: 100.0,
            height: 80.0,
        });
        let tile = page_svg_fragment(&page, &FakeMeasurer);
        assert!(tile.contains("id=\"page-background\""), "{tile}");
        assert!(tile.contains("href=\"asset:bg-1\""), "{tile}");

        page.background_image = Some(BackgroundImage {
            asset_id: "bg-1".to_string(),
            fit: BackgroundFit::Stretch,
            width: 100.0,
            height: 80.0,
        });
        let stretch = page_svg_fragment(&page, &FakeMeasurer);
        assert!(
            stretch.contains("href=\"asset:bg-1\" x=\"0\" y=\"0\" width=\"842\" height=\"595\""),
            "{stretch}"
        );
    }

    #[test]
    fn page_to_svg_writes_page_size_paths_and_text() {
        let mut element = shape("a", 0.0, 0.0, 120.0, 60.0);
        if let Element::Shape(shape) = &mut element {
            shape.text = Some(TextProps::new("流程&图", TextStyle::default()));
        }
        let page = page_with(vec![element]);
        let svg = page_to_svg(&page, &FakeMeasurer);
        assert!(svg
            .starts_with("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"842\" height=\"595\""));
        assert!(svg.contains("viewBox=\"0 0 842 595\""));
        assert!(svg.contains("d=\"M9.6 0"), "{svg}");
        // 文字内容要做 XML 转义
        assert!(svg.contains(">流程&amp;图</text>"), "{svg}");
        assert!(svg.contains("font-family=\"Microsoft YaHei\""));
        // 描边的线帽与转角是圆角：与画布上的画法一致（导出的图片就是照这份 SVG 栅格化的）
        assert!(
            svg.contains(
                " stroke-width=\"1\" stroke-linejoin=\"round\" stroke-linecap=\"round\" transform="
            ),
            "{svg}"
        );
        assert!(svg.ends_with("</svg>"));
    }

    #[test]
    fn exported_svg_carries_position_rotation_flip_and_background() {
        let mut element = shape("a", 100.0, 50.0, 120.0, 60.0);
        if let Element::Shape(shape) = &mut element {
            shape.base.rotation = 90.0;
            shape.base.flip_h = true;
            shape.text = Some(centered_text("标题"));
        }
        let mut page = page_with(vec![element]);
        page.background = Some("#fff8ef".to_string());
        let svg = page_to_svg(&page, &FakeMeasurer);
        // 页面背景铺在最底下
        assert!(svg.contains("<rect width=\"842\" height=\"595\" fill=\"#fff8ef\"/>"));
        // 路径带位移、旋转与镜像；文字带位移与旋转但不镜像
        assert!(
            svg.contains(
                "transform=\"translate(100 50) rotate(90 60 30) translate(120 0) scale(-1 1)\""
            ),
            "{svg}"
        );
        assert!(
            svg.contains("<g transform=\"translate(100 50) rotate(90 60 30)\">"),
            "{svg}"
        );
        assert!(!svg.contains("scale(-1 1)\">"), "文字不镜像：{svg}");
    }

    #[test]
    fn exported_svg_draws_shadows_with_filters() {
        let mut element = shape("a", 10.0, 20.0, 120.0, 60.0);
        if let Element::Shape(shape) = &mut element {
            shape.base.rotation = 45.0;
            shape.style.shadow = Some(Shadow::default());
        }
        let page = page_with(vec![element, shape("b", 0.0, 0.0, 20.0, 20.0)]);
        let svg = page_to_svg(&page, &FakeMeasurer);
        // 滤镜定义在 defs 里：模糊是高斯标准差（默认阴影模糊半径 6 → 标准差 3）
        assert!(
            svg.contains("<defs><filter id=\"shadow-0\" x=\"-100%\" y=\"-100%\""),
            "{svg}"
        );
        assert!(
            svg.contains("<feOffset dx=\"3\" dy=\"3\"/><feGaussianBlur stdDeviation=\"3\"/>"),
            "{svg}"
        );
        // 带阴影的元素：外层组只平移并挂滤镜，旋转留给里面的路径（投影方向不随图形旋转）
        assert!(
            svg.contains("<g transform=\"translate(10 20)\" filter=\"url(#shadow-0)\"><path"),
            "{svg}"
        );
        assert!(svg.contains("fill=\"#000000\" fill-opacity=\"0.3\" stroke=\"none\" transform=\"rotate(45 60 30)\"/></g>"), "{svg}");
        assert!(
            svg.contains("transform=\"translate(10 20) rotate(45 60 30)\""),
            "{svg}"
        );
        // 没有阴影的元素照旧把位移写在路径上，且不引用滤镜
        assert!(svg.contains("transform=\"translate(0 0)\""), "{svg}");
        assert_eq!(
            svg.matches("<filter id=").count(),
            1,
            "只给带阴影的元素定义滤镜：{svg}"
        );
    }

    #[test]
    fn render_items_expose_style_identity_for_the_ui() {
        let mut shape_element = shape("a", 0.0, 0.0, 10.0, 10.0);
        if let Element::Shape(inner) = &mut shape_element {
            inner.shape = ShapeKind::Diamond;
        }
        let mut connector = ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Orthogonal,
            start: Endpoint::Free {
                point: Point::new(0.0, 0.0),
            },
            end: Endpoint::Free {
                point: Point::new(50.0, 50.0),
            },
            waypoints: Vec::new(),
            style: LineStyle {
                begin_arrow: Arrowhead::Diamond,
                end_arrow: Arrowhead::Stealth,
                ..LineStyle::default()
            },
            text: None,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        };
        connector.base.id = "c".to_string();
        let page = page_with(vec![
            shape_element,
            Element::Connector(connector),
            Element::Text(TextElement {
                base: ElementBase::new(0.0, 0.0, 100.0, 20.0),
                text: centered_text("x"),
                style: Default::default(),
            }),
        ]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        assert_eq!(items[0].shape, Some(ShapeKind::Diamond));
        assert_eq!(items[0].connector_kind, None);
        assert_eq!(
            (
                items[1].connector_kind,
                items[1].begin_arrow,
                items[1].end_arrow
            ),
            (
                Some(ConnectorKind::Orthogonal),
                Some(Arrowhead::Diamond),
                Some(Arrowhead::Stealth)
            )
        );
        assert_eq!(items[1].shape, None);
        assert_eq!((items[2].shape, items[2].connector_kind), (None, None));
    }

    #[test]
    fn render_items_carry_the_text_style_even_when_there_is_no_text() {
        let items = render_page(
            &page_with(vec![shape("a", 0.0, 0.0, 120.0, 60.0)]),
            &FakeMeasurer,
            &TextEnv::bare(),
        );
        // 图形从来没有文字：没有文字样式
        assert_eq!(items[0].text_style, None);

        // 设了样式还没输入：挂的是一段空文字。没有行可画，样式照样带给界面回显；
        // 上下标在这里是原字号（行里带的才是缩小后排版用的）
        let styled = TextStyle {
            font_size: 18.0,
            bold: true,
            strike: true,
            script: Script::Superscript,
            ..TextStyle::default()
        };
        let mut pending = shape("a", 0.0, 0.0, 120.0, 60.0);
        if let Element::Shape(inner) = &mut pending {
            inner.text = Some(TextProps {
                content: String::new(),
                style: styled.clone(),
                auto_fit: AutoFit::None,
                wrap: true,
            });
        }
        let items = render_page(&page_with(vec![pending]), &FakeMeasurer, &TextEnv::bare());
        assert!(items[0].text.is_empty());
        assert_eq!(items[0].text_style.as_ref(), Some(&styled));

        // 有文字：带出去的还是原样式
        let written = &render_page(
            &shape_with_text("x", styled.clone()),
            &FakeMeasurer,
            &TextEnv::bare(),
        )[0];
        assert_eq!(written.text_style.as_ref(), Some(&styled));
        assert_close(
            written.text[0].style.font_size,
            18.0 * crate::engine::text::SCRIPT_SCALE,
        );

        // 文本框总是带样式；连接线有标注才带
        let mut connector = ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Straight,
            start: Endpoint::Free {
                point: Point::new(0.0, 0.0),
            },
            end: Endpoint::Free {
                point: Point::new(50.0, 0.0),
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
        };
        connector.base.id = "c".to_string();
        let text_box = TextElement {
            base: ElementBase::new(0.0, 100.0, 100.0, 20.0),
            text: centered_text("x"),
            style: Default::default(),
        };
        let items = render_page(
            &page_with(vec![
                Element::Connector(connector.clone()),
                Element::Text(text_box),
            ]),
            &FakeMeasurer,
            &TextEnv::bare(),
        );
        assert_eq!(items[0].text_style, None);
        assert_eq!(items[1].text_style, Some(TextStyle::default()));

        // 连接线挂了空标注（选中后改文字样式会这样）：带样式、不排行
        connector.text = Some(TextProps {
            content: String::new(),
            style: styled.clone(),
            auto_fit: AutoFit::None,
            wrap: true,
        });
        let items = render_page(
            &page_with(vec![Element::Connector(connector)]),
            &FakeMeasurer,
            &TextEnv::bare(),
        );
        assert!(items[0].text.is_empty());
        assert_eq!(items[0].text_style.as_ref(), Some(&styled));
    }

    #[test]
    fn svg_uses_both_families_and_combines_all_decorations() {
        let style = TextStyle {
            font_family: "Primary".into(),
            western_font: Some("Alt".into()),
            overline: Some(true),
            underline: true,
            strike: true,
            ..TextStyle::default()
        };
        let svg = page_to_svg(&shape_with_text("甲A", style), &FakeMeasurer);
        assert!(svg.contains("font-family=\"Primary\"") && svg.contains("font-family=\"Alt\""));
        assert_eq!(
            svg.matches("text-decoration=\"underline line-through overline\"")
                .count(),
            2
        );
    }

    #[test]
    fn strike_and_underline_are_written_to_the_exported_svg() {
        let both = TextStyle {
            underline: true,
            strike: true,
            ..TextStyle::default()
        };
        let svg = page_to_svg(&shape_with_text("x", both), &FakeMeasurer);
        assert!(
            svg.contains(" text-decoration=\"underline line-through\""),
            "{svg}"
        );
        let strike_only = TextStyle {
            strike: true,
            ..TextStyle::default()
        };
        let svg = page_to_svg(&shape_with_text("x", strike_only), &FakeMeasurer);
        assert!(svg.contains(" text-decoration=\"line-through\""), "{svg}");
        let svg = page_to_svg(&shape_with_text("x", TextStyle::default()), &FakeMeasurer);
        assert!(!svg.contains("text-decoration"), "{svg}");
    }

    #[test]
    fn old_render_items_without_text_style_read_back_as_none() {
        // 渲染项也走序列化（页面预览的往返）：旧数据里没有 text_style 字段
        let items = render_page(
            &page_with(vec![shape("a", 0.0, 0.0, 10.0, 10.0)]),
            &FakeMeasurer,
            &TextEnv::bare(),
        );
        let mut json = serde_json::to_value(&items[0]).expect("serialize");
        json.as_object_mut().expect("object").remove("text_style");
        let back: RenderItem = serde_json::from_value(json).expect("deserialize");
        assert_eq!(back.text_style, None);
    }

    // ---- 虚线新档位、透明度、渐变与文本框底 / 边框的渲染 ----

    #[test]
    fn new_dash_styles_map_to_dasharray() {
        assert_eq!(dasharray(DashStyle::LongDash, 1.0).as_deref(), Some("8 3"));
        assert_eq!(
            dasharray(DashStyle::DashDotDot, 1.0).as_deref(),
            Some("4 3 1 3 1 3")
        );
        // 与其余档位一样按线宽放大
        assert_eq!(dasharray(DashStyle::LongDash, 2.0).as_deref(), Some("16 6"));
        assert_eq!(
            dasharray(DashStyle::DashDotDot, 0.5).as_deref(),
            Some("2 1.5 0.5 1.5 0.5 1.5")
        );
    }

    // ---- 自动避障开关 / 文字块属性在渲染项里 ----

    #[test]
    fn orthogonal_connector_without_avoidance_is_the_plain_elbow() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.connector = ConnectorKind::Orthogonal;
        connector.base.id = "c".to_string();
        connector.avoid = false;
        // a → b 之间隔着 mid：开着自动避障时从它下方绕（见上面的用例）；关掉就是一条直线穿过去
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 60.0),
            shape("b", 260.0, 0.0, 100.0, 60.0),
            shape("mid", 140.0, -10.0, 80.0, 80.0),
            Element::Connector(connector),
        ]);
        let points = polyline_of(&page, 3);
        let got: Vec<(f64, f64)> = points.iter().map(|p| (p.x, p.y)).collect();
        assert_eq!(got, vec![(100.0, 30.0), (260.0, 30.0)]);
        // 出线方向与到达方向照旧管用：b 在 a 的右下方，单拐的肘形折线
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 0));
        connector.connector = ConnectorKind::Orthogonal;
        connector.avoid = false;
        connector.base.id = "c".to_string();
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 50.0),
            shape("b", 100.0, 150.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let points = polyline_of(&page, 2);
        let got: Vec<(f64, f64)> = points.iter().map(|p| (p.x, p.y)).collect();
        assert_eq!(got, vec![(100.0, 25.0), (150.0, 25.0), (150.0, 150.0)]);
    }

    #[test]
    fn a_self_loop_stays_a_loop_when_avoidance_is_off() {
        // 自环不是「避障」：关了自动避障，两头钉在同一个图形上的线照样从外面绕，不横穿图形
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("a", 3));
        connector.connector = ConnectorKind::Orthogonal;
        connector.avoid = false;
        connector.base.id = "c".to_string();
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let points = polyline_of(&page, 1);
        assert!(points.len() >= 3, "{points:?}");
        assert!(
            points
                .iter()
                .all(|p| !(p.x > 0.0 && p.x < 100.0 && p.y > 0.0 && p.y < 50.0)),
            "路线不穿过图形：{points:?}"
        );
    }

    #[test]
    fn render_items_carry_fill_and_stroke_opacity() {
        let mut element = shape("a", 0.0, 0.0, 100.0, 50.0);
        if let Element::Shape(shape) = &mut element {
            shape.style.fill.opacity = 0.4;
            shape.style.stroke.opacity = 0.25;
        }
        let items = render_page(&page_with(vec![element]), &FakeMeasurer, &TextEnv::bare());
        assert_eq!(
            (items[0].fill_opacity, items[0].stroke_opacity),
            (0.4, 0.25)
        );
        // 越界的透明度收到 0–1；默认不透明
        let mut element = shape("a", 0.0, 0.0, 100.0, 50.0);
        if let Element::Shape(shape) = &mut element {
            shape.style.fill.opacity = 7.0;
            shape.style.stroke.opacity = -1.0;
        }
        let items = render_page(&page_with(vec![element]), &FakeMeasurer, &TextEnv::bare());
        assert_eq!((items[0].fill_opacity, items[0].stroke_opacity), (1.0, 0.0));
        // 文本框默认没有底也没有边框：透明度仍是不透明
        let text = Element::Text(TextElement {
            base: ElementBase::new(0.0, 0.0, 120.0, 40.0),
            text: centered_text("说明"),
            style: Default::default(),
        });
        let items = render_page(&page_with(vec![text]), &FakeMeasurer, &TextEnv::bare());
        assert_eq!(items[0].fill, None);
        assert_eq!(items[0].stroke_width, 0.0);
        assert_eq!(items[0].stroke, "#191919", "无线条也把颜色给出去");
        assert_eq!(items[0].gradient, None);
        // 没有这些字段的旧渲染项（反序列化）按不透明、未锁定、不成组
        let mut json = serde_json::to_value(&items[0]).expect("serialize");
        for field in [
            "fill_opacity",
            "stroke_opacity",
            "gradient",
            "locked",
            "group_id",
        ] {
            json.as_object_mut().expect("object").remove(field);
        }
        let back: RenderItem = serde_json::from_value(json).expect("deserialize");
        assert_eq!((back.fill_opacity, back.stroke_opacity), (1.0, 1.0));
        assert!(!back.locked && back.group_id.is_none() && back.gradient.is_none());
    }

    #[test]
    fn gradient_fill_renders_endpoints_and_an_svg_definition() {
        let mut element = shape("a", 0.0, 0.0, 100.0, 50.0);
        if let Element::Shape(shape) = &mut element {
            shape.style.fill = Fill::gradient("#ffffff", "#0b5ed7", 90.0);
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let gradient = items[0].gradient.as_ref().expect("渐变");
        assert_eq!(
            (gradient.x1, gradient.y1, gradient.x2, gradient.y2),
            (50.0, 0.0, 50.0, 50.0)
        );
        // 平铺色是起始色：只认一个颜色的地方（缩略图）退回它
        assert_eq!(items[0].fill.as_deref(), Some("#ffffff"));
        let svg = page_to_svg(&page, &FakeMeasurer);
        assert!(
            svg.contains(
                "<linearGradient id=\"gradient-0\" gradientUnits=\"userSpaceOnUse\" x1=\"50\" y1=\"0\" x2=\"50\" y2=\"50\">\
                 <stop offset=\"0\" stop-color=\"#ffffff\"/><stop offset=\"1\" stop-color=\"#0b5ed7\"/></linearGradient>"
            ),
            "{svg}"
        );
        assert!(svg.contains("fill=\"url(#gradient-0)\""), "{svg}");
        assert!(!svg.contains("fill-opacity"), "不透明时不写透明度属性");
        // 端点取到 1e-6 pt：不会出现 -3e-15 这种坐标
        assert_eq!(
            gradient_endpoints(100.0, 50.0, 90.0),
            (50.0, 0.0, 50.0, 50.0)
        );
        assert_eq!(
            gradient_endpoints(100.0, 50.0, 0.0),
            (0.0, 25.0, 100.0, 25.0)
        );
        assert_eq!(
            gradient_endpoints(100.0, 50.0, 180.0),
            (100.0, 25.0, 0.0, 25.0)
        );
    }

    #[test]
    fn page_rules_overlay_shapes_unless_the_shape_has_its_own_rule_or_is_locked() {
        use crate::engine::placeholders::TextEnv;
        use crate::engine::shape_data::{
            DataCompare, DataRule, NumberFormat, PropertyType, ShapeProperty,
        };
        use crate::engine::style_rules::{RuleOperator, RuleStyle, StyleRule};
        let field = |value: &str| ShapeProperty {
            name: "state".into(),
            kind: PropertyType::List,
            value: value.into(),
            prompt: String::new(),
            choices: vec!["doing".into(), "done".into()],
            format: NumberFormat::Decimal,
            decimals: 0,
            grouping: false,
            unit: String::new(),
            uppercase: None,
        };
        let with_state = |id: &str, y: f64| {
            let mut element = shape(id, 0.0, y, 100.0, 50.0);
            if let Element::Shape(s) = &mut element {
                s.base.properties = Some(vec![field("done")]);
            }
            element
        };
        let plain = with_state("plain", 0.0);
        // 自己带「条件填色」的图形：盖在页面规则之上
        let mut own = with_state("own", 100.0);
        if let Element::Shape(s) = &mut own {
            s.data_rule = Some(Box::new(DataRule {
                field: "state".into(),
                compare: DataCompare::Equals,
                value: "done".into(),
                color: "#0000ff".into(),
            }));
        }
        // 锁定的图形：样式受保护，页面规则不碰
        let mut locked = with_state("locked", 200.0);
        if let Element::Shape(s) = &mut locked {
            s.base.locked = true;
        }
        // 属性不是 done 的图形：规则不命中
        let mut other = shape("other", 0.0, 300.0, 100.0, 50.0);
        if let Element::Shape(s) = &mut other {
            s.base.properties = Some(vec![field("doing")]);
        }
        let mut page = page_with(vec![plain, own, locked, other]);
        page.style_rules = Some(vec![StyleRule {
            field: "state".into(),
            op: RuleOperator::Equals,
            value: "done".into(),
            style: RuleStyle {
                fill: Some("#2e7d32".into()),
                ..Default::default()
            },
            scale: None,
        }]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let fill_of = |id: &str| {
            items
                .iter()
                .find(|item| item.id == id)
                .unwrap_or_else(|| panic!("元素 {id} 应当渲染"))
                .fill
                .clone()
        };
        assert_eq!(fill_of("plain"), Some("#2e7d32".into()));
        assert_eq!(
            fill_of("own"),
            Some("#0000ff".into()),
            "图形自己的条件填色优先"
        );
        assert_ne!(
            fill_of("locked"),
            Some("#2e7d32".into()),
            "锁定的图形不被规则改动"
        );
        assert_ne!(fill_of("other"), Some("#2e7d32".into()), "属性不命中");
        // 导出走同一条渲染链：SVG 里是规则色
        let svg = page_svg_fragment(&page, &FakeMeasurer);
        assert!(svg.contains("#2e7d32"), "SVG 里是规则色");
        assert!(svg.contains("#0000ff"), "图形自己的条件填色照画");
        // 元素本身没被改写：规则只在渲染时叠加
        let Element::Shape(plain) = &page.elements[0] else {
            unreachable!()
        };
        assert_eq!(plain.style.fill.color.as_deref(), Some("#ffffff"));
    }

    #[test]
    fn placeholders_expand_in_the_displayed_text_but_raw_text_keeps_the_source() {
        // 占位符只在显示文本里展开：图形文字、文本框、连接线标注三处都一样，
        // `raw_text` 保持原文（编辑框回显、查找替换、拼写、AI 看到的都是 `%name%`）。
        use crate::engine::placeholders::TextEnv;
        let context = crate::engine::page_fields::FieldContext {
            index: 2,
            count: 5,
            title: "订单流程".to_string(),
            now: 1_767_000_000,
            ..Default::default()
        };
        // 宽 144pt = 50.8mm；盒子够宽，文字不折行（折行点的空格会被排版丢掉，这里不测排版）
        let mut labelled = shape("part", 0.0, 0.0, 144.0, 36.0);
        let Element::Shape(cell) = &mut labelled else {
            unreachable!()
        };
        cell.text = Some(centered_text("件号 %id% 宽 %width_mm%mm"));
        let boxed = Element::Text(TextElement {
            base: {
                let mut base = ElementBase::new(0.0, 100.0, 220.0, 40.0);
                base.id = "note".to_string();
                base
            },
            text: centered_text("第 %page% 页 / 共 %pagecount% 页 / %title%"),
            style: Default::default(),
        });
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.base.id = "c".to_string();
        connector.text = Some(centered_text("长 %length%"));
        let page = page_with(vec![
            labelled,
            boxed,
            shape("a", 300.0, 0.0, 100.0, 50.0),
            shape("b", 500.0, 0.0, 100.0, 50.0),
            Element::Connector(connector),
        ]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::of(&page, &context));
        let text_of = |id: &str| -> String {
            items
                .iter()
                .find(|item| item.id == id)
                .unwrap_or_else(|| panic!("元素 {id} 应当渲染"))
                .text
                .iter()
                .map(|line| line.content.as_str())
                .collect()
        };
        assert_eq!(text_of("part"), "件号 part 宽 50.8mm");
        assert_eq!(text_of("note"), "第 3 页 / 共 5 页 / 订单流程");
        // 连接线：a 右端口 (400, 25) 到 b 左端口 (500, 25)，路线长 100
        assert_eq!(text_of("c"), "长 100.0");
        // 原文不动
        let raw = |id: &str| {
            items
                .iter()
                .find(|item| item.id == id)
                .unwrap()
                .raw_text
                .clone()
        };
        assert_eq!(raw("part").as_deref(), Some("件号 %id% 宽 %width_mm%mm"));
        assert_eq!(
            raw("note").as_deref(),
            Some("第 %page% 页 / 共 %pagecount% 页 / %title%")
        );
        assert_eq!(raw("c").as_deref(), Some("长 %length%"));
        // 没有页面环境（缩略图、孤立预览）：页面量原样保留，元素量照常展开
        let bare = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let note = bare.iter().find(|item| item.id == "note").unwrap();
        let shown: String = note.text.iter().map(|line| line.content.as_str()).collect();
        assert_eq!(shown, "第 %page% 页 / 共 %pagecount% 页 / %title%");
        let part: String = bare
            .iter()
            .find(|item| item.id == "part")
            .unwrap()
            .text
            .iter()
            .map(|line| line.content.as_str())
            .collect();
        assert!(part.contains("件号 part"), "{part}");
    }

    #[test]
    fn render_items_expose_avoidance_wrapping_and_auto_fit() {
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.base.id = "c".to_string();
        connector.text = Some(TextProps {
            wrap: false,
            ..centered_text("标注")
        });
        let mut element = shape("a", 0.0, 0.0, 100.0, 50.0);
        if let Element::Shape(shape) = &mut element {
            shape.text = Some(TextProps {
                auto_fit: AutoFit::ResizeShape,
                ..centered_text("字")
            });
        }
        let page = page_with(vec![
            element,
            shape("b", 200.0, 0.0, 100.0, 50.0),
            Element::Connector(connector),
            Element::Text(TextElement {
                base: ElementBase::new(0.0, 100.0, 60.0, 20.0),
                text: TextProps {
                    wrap: false,
                    auto_fit: AutoFit::ResizeShape,
                    ..centered_text("x")
                },
                style: Default::default(),
            }),
        ]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        assert_eq!(
            (items[0].avoid, items[0].text_wrap, items[0].auto_fit),
            (true, true, AutoFit::ResizeShape)
        );
        assert_eq!(
            (items[1].avoid, items[1].text_wrap, items[1].auto_fit),
            (true, true, AutoFit::None)
        );
        assert_eq!(
            (items[2].avoid, items[2].text_wrap, items[2].auto_fit),
            (true, false, AutoFit::None)
        );
        assert_eq!(
            (items[3].avoid, items[3].text_wrap, items[3].auto_fit),
            (true, false, AutoFit::ResizeShape)
        );
        // 取缺省值的字段不进 JSON：旧场景、别的消费者都按缺省值补
        let json = serde_json::to_value(&items[1]).expect("序列化");
        assert!(
            json.get("avoid").is_none()
                && json.get("text_wrap").is_none()
                && json.get("auto_fit").is_none()
        );
        let json = serde_json::to_value(&items[3]).expect("序列化");
        assert_eq!(json["text_wrap"], false);
        assert_eq!(json["auto_fit"], "resize_shape");
        let back: RenderItem = serde_json::from_value(json).expect("反序列化");
        assert_eq!(
            (back.avoid, back.text_wrap, back.auto_fit),
            (true, false, AutoFit::ResizeShape)
        );
    }

    #[test]
    fn shrink_text_scales_the_font_into_fixed_boxes_but_not_labels() {
        // 「缩小文字以适应」：固定的盒子装不下时渲染行用缩小后的字号。
        // 小图形（文字区装不下 "AAAAAA"）与窄文本框都缩；装得下的不缩；
        // 连接线的标注块本来就按文字排（render_connector 先排版再定块），不缩。
        let mut small = shape("small", 0.0, 0.0, 24.0, 14.0);
        let Element::Shape(cell) = &mut small else {
            unreachable!()
        };
        cell.text = Some(TextProps {
            auto_fit: AutoFit::ShrinkText,
            ..centered_text("AAAAAA")
        });
        let mut roomy = shape("roomy", 0.0, 100.0, 200.0, 60.0);
        let Element::Shape(cell) = &mut roomy else {
            unreachable!()
        };
        cell.text = Some(TextProps {
            auto_fit: AutoFit::ShrinkText,
            ..centered_text("字")
        });
        let narrow = Element::Text(TextElement {
            base: {
                let mut base = ElementBase::new(0.0, 200.0, 30.0, 20.0);
                base.id = "narrow".to_string();
                base
            },
            text: TextProps {
                wrap: false,
                auto_fit: AutoFit::ShrinkText,
                ..centered_text("AAAAA")
            },
            style: Default::default(),
        });
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.base.id = "c".to_string();
        connector.text = Some(TextProps {
            wrap: false,
            auto_fit: AutoFit::ShrinkText,
            ..centered_text("标注")
        });
        let connector = Element::Connector(connector);
        let page = page_with(vec![
            small,
            shape("a", 300.0, 0.0, 100.0, 50.0),
            shape("b", 500.0, 0.0, 100.0, 50.0),
            connector,
            narrow,
            roomy,
        ]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let sizes = |id: &str| -> Vec<f64> {
            items
                .iter()
                .find(|item| item.id == id)
                .unwrap_or_else(|| {
                    panic!(
                        "元素 {id} 应当渲染：{:?}",
                        items.iter().map(|item| &item.id).collect::<Vec<_>>()
                    )
                })
                .text
                .iter()
                .map(|line| line.style.font_size)
                .collect()
        };
        let shrunk = sizes("small");
        assert!(!shrunk.is_empty(), "小图形的文字应当排出行");
        assert!(
            shrunk
                .iter()
                .all(|s| (crate::engine::text::MIN_SHRINK_FONT..10.0).contains(s)),
            "小图形装不下应当缩小字号：{shrunk:?}"
        );
        assert_eq!(sizes("roomy"), vec![10.0], "装得下不缩");
        let boxed = sizes("narrow");
        assert!(
            boxed
                .iter()
                .all(|s| (crate::engine::text::MIN_SHRINK_FONT..10.0).contains(s)),
            "窄文本框不换行、最宽行放不下应当缩小：{boxed:?}"
        );
        assert_eq!(sizes("c"), vec![10.0], "标注块随文字排、天然装得下，不缩");
        // 标注块的 `auto_fit` 原样带出去：界面回显与这项测试的语义都靠它。
        let label = items.iter().find(|item| item.id == "c").unwrap();
        assert_eq!(label.auto_fit, AutoFit::ShrinkText);
    }

    #[test]
    fn exported_svg_writes_opacity_and_text_box_fill_and_border() {
        let mut base = ElementBase::new(100.0, 100.0, 120.0, 40.0);
        base.locked = true;
        base.group_id = Some("g1".to_string());
        let text = Element::Text(TextElement {
            base,
            text: centered_text("标题"),
            style: crate::engine::model::TextBoxStyle {
                fill: Fill {
                    image: None,
                    kind: FillKind::Solid,
                    color: Some("#d9ecff".to_string()),
                    opacity: 0.5,
                    gradient: None,
                    tone: None,
                    end_tone: None,
                    tile: None,
                },
                stroke: Stroke {
                    corner_radius: None,
                    line_cap: None,
                    arrow_scale: None,
                    begin_arrow_scale: None,
                    end_arrow_scale: None,
                    sketch: None,
                    compound: None,
                    line_gradient: None,
                    color: "#0b5ed7".to_string(),
                    width: 1.5,
                    dash: DashStyle::Dash,
                    opacity: 0.8,
                },
            },
        });
        let mut rect = shape("b", 0.0, 0.0, 80.0, 80.0);
        if let Element::Shape(rect) = &mut rect {
            rect.style.fill.opacity = 0.3;
            rect.style.stroke.opacity = 0.6;
        }
        let page = page_with(vec![text, rect]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        assert!(items[0].locked && items[0].group_id.as_deref() == Some("g1"));
        assert_eq!((items[0].fill_opacity, items[0].stroke_opacity), (0.5, 0.8));
        assert_eq!(items[0].stroke_dasharray.as_deref(), Some("6 4.5"));
        let svg = page_to_svg(&page, &FakeMeasurer);
        // 文本框的底与边框：垫在文字下面，不镜像
        assert!(
            svg.contains(
                "<rect x=\"0\" y=\"0\" width=\"120\" height=\"40\" fill=\"#d9ecff\" stroke=\"#0b5ed7\" stroke-width=\"1.5\" fill-opacity=\"0.5\" stroke-opacity=\"0.8\" stroke-dasharray=\"6 4.5\" transform=\"translate(100 100)\"/>"
            ),
            "{svg}"
        );
        assert!(svg.find("<rect x=\"0\"").expect("底") < svg.find("<text ").expect("文字"));
        assert!(
            svg.contains("fill=\"#ffffff\" stroke=\"#191919\" stroke-width=\"1\" fill-opacity=\"0.3\" stroke-opacity=\"0.6\""),
            "{svg}"
        );
        // 没有底也没有边框的文本框不画矩形
        let plain = Element::Text(TextElement {
            base: ElementBase::new(0.0, 0.0, 120.0, 40.0),
            text: centered_text("说明"),
            style: Default::default(),
        });
        let svg = page_to_svg(&page_with(vec![plain]), &FakeMeasurer);
        assert!(!svg.contains("<rect x=\"0\""), "{svg}");
    }

    #[test]
    fn vertical_text_keeps_graphemes_upright_and_wraps_right_to_left() {
        let mut text = centered_text("甲e\u{301}乙\n丙");
        text.style.writing_mode = Some(super::super::model::WritingMode::VerticalRl);
        text.style.highlight = Some("#ababab".into());
        let height = 20. + 2. * TEXT_PADDING;
        let width = vertical_width(&text, height);
        let lines = text_lines(width, height, &text, &FakeMeasurer);
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[1].content, "e\u{301}");
        let center = |i: usize| lines[i].x + lines[i].width / 2.;
        assert_eq!(center(0), center(1));
        assert!(lines[0].y < lines[1].y && center(1) > center(2) && center(2) > center(3));
        assert!(lines.iter().all(|line| line.highlight.is_some()));
        text.wrap = false;
        assert!(vertical_width(&text, height) < width);
    }

    #[test]
    fn text_without_wrapping_puts_each_paragraph_on_one_line() {
        let mut element = Element::Text(TextElement {
            base: ElementBase::new(10.0, 20.0, 20.0, 50.0),
            text: TextProps {
                wrap: false,
                ..centered_text("流程图\n第二段")
            },
            style: Default::default(),
        });
        if let Element::Text(text) = &mut element {
            text.base.id = "t".to_string();
        }
        let items = render_page(&page_with(vec![element]), &FakeMeasurer, &TextEnv::bare());
        // 开着换行时 20 宽的框每行只装得下一个字；关掉后一段一行，行比框宽
        assert_eq!(items[0].text.len(), 2);
        assert_eq!(items[0].text[0].content, "流程图");
        assert_eq!(items[0].text[1].content, "第二段");
        assert_eq!(items[0].text[0].width, 30.0);
        // 文字块的高按「每段一行」算
        let wrapped = text_block_height(&FakeMeasurer, &centered_text("ab\ncd"), 10.0);
        let unwrapped = text_block_height(
            &FakeMeasurer,
            &TextProps {
                wrap: false,
                ..centered_text("ab\ncd")
            },
            10.0,
        );
        assert_eq!(wrapped, 56.0, "内宽 2：每段拆成两行，共 4 行");
        assert_eq!(unwrapped, 32.0, "两段两行");
    }

    // ---- 图片元素 ----

    fn image(id: &str, asset: &str, x: f64, y: f64, w: f64, h: f64) -> Element {
        let mut base = ElementBase::new(x, y, w, h);
        base.id = id.to_string();
        Element::Image(crate::engine::model::ImageElement::new(
            base,
            asset,
            "image/png",
            600,
            400,
            "照片.png",
        ))
    }

    #[test]
    fn image_renders_as_a_border_rectangle_plus_an_asset_reference() {
        let mut element = image("img", "a1", 100.0, 50.0, 300.0, 200.0);
        if let Element::Image(inner) = &mut element {
            inner.style.stroke.width = 2.0;
            inner.style.stroke.dash = DashStyle::Dash;
            inner.style.shadow = Some(Shadow::default());
            inner.base.flip_h = true;
            inner.base.rotation = 30.0;
        }
        let page = page_with(vec![element]);
        let item = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[0];
        assert_eq!(item.kind, RenderItemKind::Image);
        assert_eq!(
            (item.x, item.y, item.width, item.height, item.rotation),
            (100.0, 50.0, 300.0, 200.0, 30.0)
        );
        assert!(item.flip_h);
        // 外框是矩形路径，只当边框用：没有填充
        assert_eq!(item.path.as_deref(), Some("M0 0 H300 V200 H0 Z"));
        assert_eq!(item.fill, None);
        assert_eq!(item.stroke, "#191919");
        assert_eq!(item.stroke_width, 2.0);
        assert_eq!(item.stroke_dasharray.as_deref(), Some("8 6"));
        assert!(item.shadow.is_some());
        // 引用是 `asset:<id>`，不带图片数据
        assert_eq!(item.href.as_deref(), Some("asset:a1"));
        assert!(item.text.is_empty() && item.text_style.is_none() && item.raw_text.is_none());
        assert_eq!((item.shape, item.stencil.as_deref()), (None, None));

        // 刚插入的图片：线宽 0（没有边框）、没有阴影，虚线属性为空
        let fresh = &render_page(
            &page_with(vec![image("img", "a2", 0.0, 0.0, 10.0, 10.0)]),
            &FakeMeasurer,
            &TextEnv::bare(),
        )[0];
        assert_eq!(fresh.stroke_width, 0.0);
        assert_eq!(fresh.stroke_dasharray, None);
        assert_eq!(fresh.shadow, None);
        // 其他元素的渲染项没有引用
        let plain = &render_page(
            &page_with(vec![shape("a", 0.0, 0.0, 10.0, 10.0)]),
            &FakeMeasurer,
            &TextEnv::bare(),
        )[0];
        assert_eq!(plain.href, None);
    }

    #[test]
    fn old_render_items_without_href_read_back_as_none() {
        let items = render_page(
            &page_with(vec![shape("a", 0.0, 0.0, 10.0, 10.0)]),
            &FakeMeasurer,
            &TextEnv::bare(),
        );
        let mut json = serde_json::to_value(&items[0]).expect("serialize");
        json.as_object_mut().expect("object").remove("href");
        let back: RenderItem = serde_json::from_value(json).expect("deserialize");
        assert_eq!(back.href, None);
        // 图片渲染项序列化往返（页面预览走这条路）不丢引用
        let items = render_page(
            &page_with(vec![image("img", "a1", 0.0, 0.0, 10.0, 10.0)]),
            &FakeMeasurer,
            &TextEnv::bare(),
        );
        let json = serde_json::to_string(&items[0]).expect("serialize");
        assert!(json.contains(r#""kind":"image""#), "{json}");
        assert!(json.contains(r#""href":"asset:a1""#), "{json}");
        let back: RenderItem = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, items[0]);
    }

    #[test]
    fn images_are_obstacles_for_routing() {
        // a → b 之间隔着一张图片：直角线从它上方或下方绕过去，不横穿图片
        let mut connector = connector_between(port_endpoint("a", 1), port_endpoint("b", 3));
        connector.connector = ConnectorKind::Orthogonal;
        connector.base.id = "c".to_string();
        let page = page_with(vec![
            shape("a", 0.0, 0.0, 100.0, 60.0),
            shape("b", 260.0, 0.0, 100.0, 60.0),
            image("pic", "a1", 140.0, -10.0, 80.0, 80.0),
            Element::Connector(connector),
        ]);
        let points = polyline_of(&page, 3);
        assert!(
            points.iter().any(|p| p.y == -18.0) || points.iter().any(|p| p.y == 78.0),
            "{points:?}"
        );
        assert!(points.len() >= 4 && points.len() <= 6, "{points:?}");
        let blocked = Bounds::from_rect(140.0, -10.0, 80.0, 80.0).expand(7.0);
        for segment in points.windows(2) {
            let (a, b) = (segment[0], segment[1]);
            let horizontal = (a.y - b.y).abs() < 1e-6;
            let crosses = if horizontal {
                a.y > blocked.min_y
                    && a.y < blocked.max_y
                    && a.x.max(b.x) > blocked.min_x
                    && a.x.min(b.x) < blocked.max_x
            } else {
                a.x > blocked.min_x
                    && a.x < blocked.max_x
                    && a.y.max(b.y) > blocked.min_y
                    && a.y.min(b.y) < blocked.max_y
            };
            assert!(!crosses, "线段 {a:?}→{b:?} 穿过了图片 {blocked:?}");
        }
    }

    #[test]
    fn a_connector_can_land_on_an_image() {
        // 连接线钉在图片上：自动端口落在图片的边（矩形周界）上，出线方向朝外
        let mut connector = connector_between(
            Endpoint::Port {
                element_id: "pic".to_string(),
                port: PortRef::Auto,
            },
            Endpoint::Free {
                point: Point::new(600.0, 100.0),
            },
        );
        connector.connector = ConnectorKind::Orthogonal;
        connector.base.id = "c".to_string();
        let page = page_with(vec![
            image("pic", "a1", 100.0, 100.0, 200.0, 100.0),
            Element::Connector(connector),
        ]);
        let (start, end, start_dir, _) = connector_ends(&page.elements, connector_of(&page));
        // 自动端口：从图片中心 (200,150) 朝另一端 (600,100) 打到右边上 → (300,137.5)
        assert_close(start.x, 300.0);
        assert_close(start.y, 137.5);
        assert_eq!((end.x, end.y), (600.0, 100.0));
        // 出线方向沿这条射线朝外（单位向量）
        let dir = start_dir.expect("钉在元素上的端点有出线方向");
        let length = (100.0f64 * 100.0 + 12.5 * 12.5).sqrt();
        assert_close(dir.x, 100.0 / length);
        assert_close(dir.y, -12.5 / length);
    }

    #[test]
    fn perspective_image_keeps_the_original_clear_and_filters_only_the_shadow() {
        let mut element = image("img", "a1", 100.0, 50.0, 300.0, 200.0);
        let Element::Image(inner) = &mut element else {
            unreachable!()
        };
        inner.style.shadow = Some(Shadow {
            shadow_kind: ShadowKind::Perspective,
            offset_y: 12.,
            ..Shadow::default()
        });
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let projection = items[0].perspective.as_ref().unwrap();
        assert!(items[0].paint_bounds.unwrap().max_y >= projection.region.max_y + 50.);
        let svg = page_to_svg(&page, &FakeMeasurer);
        let (before, _) = svg.split_once("<image href=").unwrap();
        assert!(before.contains("url(#fade-0)") && before.trim_end().ends_with("</g></g>"));
        assert_eq!(svg.matches("asset:a1").count(), 1);
    }

    #[test]
    fn exported_svg_embeds_the_image_with_its_transform() {
        let mut element = image("img", "a1", 100.0, 50.0, 300.0, 200.0);
        if let Element::Image(inner) = &mut element {
            inner.base.rotation = 90.0;
            inner.style.stroke.width = 3.0;
            inner.style.shadow = Some(Shadow::default());
        }
        let page = page_with(vec![element]);
        let svg = page_to_svg(&page, &FakeMeasurer);
        // 图片和边框不套投影滤镜，副本按图片的轮廓旋转。
        assert!(svg.contains("filter=\"url(#shadow-0)\"><path"), "{svg}");
        assert!(
            svg.contains(
                "<image href=\"asset:a1\" width=\"300\" height=\"200\" preserveAspectRatio=\"none\" transform=\"translate(100 50) rotate(90 150 100)\"/>"
            ),
            "{svg}"
        );
        assert!(svg.contains("stroke-width=\"3\""), "{svg}");
        // 不带阴影：位移直接写在图片上。`asset:` 是资源引用——导出那一方取回字节后换成 data URL
        let svg = page_to_svg(
            &page_with(vec![image("img", "a1", 20.0, 30.0, 10.0, 10.0)]),
            &FakeMeasurer,
        );
        assert!(
            svg.contains("<image href=\"asset:a1\" width=\"10\" height=\"10\" preserveAspectRatio=\"none\" transform=\"translate(20 30)\"/>"),
            "{svg}"
        );
    }

    #[test]
    fn a_cropped_image_renders_and_exports_only_its_crop_window() {
        let mut element = image("img", "a1", 100.0, 50.0, 300.0, 200.0);
        if let Element::Image(inner) = &mut element {
            inner.crop = Some(CropRect {
                x: 0.25,
                y: 0.1,
                width: 0.5,
                height: 0.8,
            });
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        assert_eq!(
            items[0].crop,
            Some(CropRect {
                x: 0.25,
                y: 0.1,
                width: 0.5,
                height: 0.8
            })
        );
        // 导出的 SVG：嵌套的 `<svg>` 只露裁剪区（单位框里的比例坐标），里面是整张图
        let svg = page_to_svg(&page, &FakeMeasurer);
        assert!(
            svg.contains(
                "<g transform=\"translate(100 50)\"><svg x=\"0\" y=\"0\" width=\"300\" height=\"200\" viewBox=\"0.25 0.1 0.5 0.8\" preserveAspectRatio=\"none\"><image href=\"asset:a1\" x=\"0\" y=\"0\" width=\"1\" height=\"1\" preserveAspectRatio=\"none\"/></svg></g>"
            ),
            "{svg}"
        );
        // 整张图（或越界坏数据）当没有裁剪：渲染项不带，导出照旧直接画 `<image>`
        for crop in [
            CropRect::FULL,
            CropRect {
                x: -1.0,
                y: 0.0,
                width: 3.0,
                height: 2.0,
            },
        ] {
            let mut element = image("img", "a1", 100.0, 50.0, 300.0, 200.0);
            if let Element::Image(inner) = &mut element {
                inner.crop = Some(crop);
            }
            let page = page_with(vec![element]);
            let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
            assert_eq!(items[0].crop, None, "{crop:?}");
            let svg = page_to_svg(&page, &FakeMeasurer);
            assert!(
                svg.contains("<image href=\"asset:a1\" width=\"300\" height=\"200\""),
                "{svg}"
            );
            assert!(!svg.contains("viewBox=\"0 0 1 1\""), "{svg}");
        }
    }

    // ---- 自由曲线连接线 ----

    fn free_endpoint(x: f64, y: f64) -> Endpoint {
        Endpoint::Free {
            point: Point::new(x, y),
        }
    }

    #[test]
    fn a_freehand_connector_renders_a_curve_through_its_samples() {
        let mut connector =
            connector_between(free_endpoint(100.0, 200.0), free_endpoint(300.0, 200.0));
        connector.connector = ConnectorKind::Freehand;
        connector.base.id = "c".to_string();
        connector.samples = vec![Point::new(160.0, 100.0), Point::new(240.0, 100.0)];
        let page = page_with(vec![Element::Connector(connector)]);
        let connector = connector_of(&page);
        // 起点 → 两个采样点 → 终点：三段贝塞尔首尾相接，曲线经过每个采样点
        let Route::Cubic(segments) = route_of(&page, connector) else {
            panic!("自由曲线是贝塞尔链")
        };
        assert_eq!(segments.len(), 3);
        assert_eq!(segments[0][0], Point::new(100.0, 200.0));
        assert_eq!(segments[0][3], Point::new(160.0, 100.0));
        assert_eq!(segments[1][0], Point::new(160.0, 100.0));
        assert_eq!(segments[1][3], Point::new(240.0, 100.0));
        assert_eq!(segments[2][3], Point::new(300.0, 200.0));
        // 自由端没有出线方向；两头是自动端口时朝着相邻的采样点
        let (_, _, start_dir, end_dir) = connector_ends(&page.elements, connector);
        assert!(start_dir.is_none() && end_dir.is_none());
        let mut auto = connector.clone();
        auto.start = Endpoint::Port {
            element_id: "a".to_string(),
            port: PortRef::Auto,
        };
        let page = page_with(vec![
            shape("a", 0.0, 175.0, 100.0, 50.0),
            Element::Connector(auto),
        ]);
        let (start, _, start_dir, _) = connector_ends(&page.elements, connector_of(&page));
        // 起点落在矩形周界朝第一个采样点 (160,100) 的方向上：中心 (50,200) 朝它打上去，
        // 落在上边 (77.5,175)；出线方向也是它
        assert_point(start, 77.5, 175.0);
        let toward = Point::new(160.0, 100.0).sub(Point::new(50.0, 200.0));
        let start_dir = start_dir.expect("自动端口有出线方向");
        assert_close(start_dir.x * toward.y - start_dir.y * toward.x, 0.0);
        assert!(start_dir.x > 0.0);
        // 渲染项：路径是贝塞尔命令，包围盒包住拱起的曲线
        let item = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[1];
        assert_eq!(item.connector_kind, Some(ConnectorKind::Freehand));
        let path = item.path.as_deref().expect("路径");
        assert!(path.starts_with('M') && path.contains(" C"), "{path}");
        assert!(!path.contains('L'), "自由曲线不用直线命令：{path}");
        assert!(item.y <= 100.0 && item.y + item.height >= 200.0, "{item:?}");
        assert!(item.marker_path.is_some(), "箭头照画");
    }

    /// 近似相等（渲染项的坐标带舍入）。
    fn assert_point(actual: Point, x: f64, y: f64) {
        assert!(
            (actual.x - x).abs() < 1e-6 && (actual.y - y).abs() < 1e-6,
            "{actual:?} ≠ ({x}, {y})"
        );
    }

    #[test]
    fn a_freehand_connector_without_samples_is_a_plain_curve() {
        // 只是切到了自由曲线、还没画出采样点：两端一连
        let mut connector =
            connector_between(free_endpoint(100.0, 200.0), free_endpoint(300.0, 200.0));
        connector.connector = ConnectorKind::Freehand;
        connector.base.id = "c".to_string();
        let page = page_with(vec![Element::Connector(connector)]);
        let item = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[0];
        assert_eq!(item.path.as_deref(), Some("M0 0 C66.667 0 133.333 0 200 0"));
    }

    #[test]
    fn freehand_label_clears_the_curve_at_its_arc_midpoint() {
        // 标注放在曲线的弧长中点：曲线拱到 y = 100 附近，标注跟着上去，不留在两端的连线 (y = 200) 上
        let mut connector =
            connector_between(free_endpoint(100.0, 200.0), free_endpoint(300.0, 200.0));
        connector.connector = ConnectorKind::Freehand;
        connector.base.id = "c".to_string();
        connector.samples = vec![Point::new(160.0, 100.0), Point::new(240.0, 100.0)];
        connector.text = Some(centered_text("关联"));
        let page = page_with(vec![Element::Connector(connector)]);
        let item = &render_page(&page, &FakeMeasurer, &TextEnv::bare())[0];
        let line = &item.text[0];
        // 曲线左右对称：弧长中点在 x = 200 附近（摊平成折线有舍入），y 拱顶附近
        assert!(
            (item.x + line.x + line.width / 2.0 - 200.0).abs() < 0.5,
            "{item:?} {:?}",
            (item.x, item.y, line.x, line.y, line.width)
        );
        assert!(item.y + line.y < 130.0, "{item:?}");
        // 用高采样率的曲线复核标注块下缘与实际曲线的间距。
        let Route::Cubic(segments) = route_of(&page, connector_of(&page)) else {
            panic!("自由曲线是贝塞尔链")
        };
        let flat = routing::flatten(&Route::Cubic(segments), 400);
        let bottom = Point::new(
            item.x + line.x + line.width / 2.0,
            item.y + item.text_box.max_y,
        );
        assert!(item.y + line.y < bottom.y);
        let nearest = flat
            .windows(2)
            .map(|segment| crate::engine::geom::hit::distance_to_polyline(bottom, segment))
            .fold(f64::INFINITY, f64::min);
        assert!((nearest - LABEL_SIDE_GAP).abs() < 0.5, "{nearest}");
    }

    #[test]
    fn render_items_carry_the_protection_list() {
        use crate::engine::protection::ProtectionAspect;
        let mut element = shape("a", 0.0, 0.0, 100.0, 50.0);
        // 没设保护的元素：渲染项里不带这个字段（场景数据与从前一字不差）
        let items = render_page(
            &page_with(vec![element.clone()]),
            &FakeMeasurer,
            &TextEnv::bare(),
        );
        assert!(items[0].protection.is_empty());
        let json = serde_json::to_value(&items[0]).expect("serialize");
        assert!(json.get("protection").is_none(), "{json}");
        if let Element::Shape(shape) = &mut element {
            shape.base.protection.width = true;
            shape.base.protection.connect = true;
        }
        let items = render_page(&page_with(vec![element]), &FakeMeasurer, &TextEnv::bare());
        assert!(items[0].protection.has(ProtectionAspect::Width));
        assert!(items[0].protection.has(ProtectionAspect::Connect));
        assert!(!items[0].protection.has(ProtectionAspect::Height));
        assert!(!items[0].locked, "保护清单不是锁定");
        // 旧场景数据没有这个字段：读回来按全不保护
        let mut json = serde_json::to_value(&items[0]).expect("serialize");
        json.as_object_mut().expect("object").remove("protection");
        let back: RenderItem = serde_json::from_value(json).expect("deserialize");
        assert!(back.protection.is_empty());
    }

    // ---- 阴影与填充的种类扩展：内阴影 / 透视阴影、图案 / 纹理填充 ----

    use crate::engine::model::TileStyle;

    fn assert_near(actual: f64, expected: f64, what: &str) {
        assert!(
            (actual - expected).abs() < 1e-3,
            "{what}: {actual} ≠ {expected}"
        );
    }

    #[test]
    fn inner_shadow_only_carries_parameters_and_renders_its_filter_in_the_export() {
        let mut element = shape("a", 10.0, 20.0, 120.0, 60.0);
        if let Element::Shape(shape) = &mut element {
            shape.style.shadow = Some(Shadow {
                shadow_kind: ShadowKind::Inner,
                blur: 8.0,
                ..Shadow::default()
            });
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        // 内阴影只带参数：没有副本，其余与向外投影一样
        let shadow = items[0].shadow.as_ref().expect("有阴影");
        assert_eq!(shadow.shadow_kind, ShadowKind::Inner);
        assert_eq!(
            (shadow.blur, shadow.offset_x, shadow.offset_y),
            (8.0, 3.0, 3.0)
        );
        assert!(items[0].perspective.is_none());
        assert!(items[0].pattern.is_none());
        // 导出：滤镜是「剪影模糊 → 挪开 → 原剪影减去它 → 染色 → 裁回图形 → 叠在图形上」这一串
        let svg = page_to_svg(&page, &FakeMeasurer);
        let primitives = "<feGaussianBlur in=\"SourceAlpha\" stdDeviation=\"4\" result=\"blur\"/>\
             <feOffset in=\"blur\" dx=\"3\" dy=\"3\" result=\"shift\"/>\
             <feComposite in=\"SourceAlpha\" in2=\"shift\" operator=\"arithmetic\" k1=\"0\" k2=\"1\" k3=\"-1\" k4=\"0\" result=\"rim\"/>\
             <feFlood flood-color=\"#000000\" flood-opacity=\"0.3\" result=\"ink\"/>\
             <feComposite in=\"ink\" in2=\"rim\" operator=\"in\" result=\"shade\"/>\
             <feComposite in=\"shade\" in2=\"SourceGraphic\" operator=\"over\"/>";
        assert_eq!(inner_shadow_primitives(shadow), primitives);
        assert!(
            svg.contains(&format!(
                "<defs><filter id=\"shadow-0\" x=\"-50%\" y=\"-50%\" width=\"200%\" height=\"200%\" color-interpolation-filters=\"sRGB\">{primitives}</filter></defs>"
            )),
            "{svg}"
        );
        // 与向外投影一样挂在只平移的外层组上：暗边的方向不随图形旋转
        assert!(
            svg.contains("<g transform=\"translate(10 20)\" filter=\"url(#shadow-0)\"><path"),
            "{svg}"
        );
        assert!(!svg.contains("feDropShadow"), "{svg}");
        // 连接线与文本框照旧没有阴影
        let mut text = Element::Text(TextElement {
            base: ElementBase::new(0.0, 0.0, 120.0, 40.0),
            text: centered_text("x"),
            style: Default::default(),
        });
        if let Element::Text(text) = &mut text {
            text.base.id = "t".to_string();
        }
        let items = render_page(&page_with(vec![text]), &FakeMeasurer, &TextEnv::bare());
        assert!(items[0].shadow.is_none() && items[0].perspective.is_none());
    }

    #[test]
    fn perspective_shadow_is_a_flattened_leaning_silhouette_under_the_shape() {
        let mut element = shape("a", 10.0, 20.0, 100.0, 50.0);
        if let Element::Shape(shape) = &mut element {
            shape.style.shadow = Some(Shadow {
                shadow_kind: ShadowKind::Perspective,
                ..Shadow::default()
            });
        }
        let page = page_with(vec![element]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        let item = &items[0];
        assert_eq!(
            item.shadow.as_ref().expect("有阴影").shadow_kind,
            ShadowKind::Perspective
        );
        let perspective = item.perspective.as_ref().expect("透视阴影带副本");
        // 默认偏移 (3, 3)：错开量是距离的 3 倍 → (9, 9)。剪影贴底边压到 45%，顶边比底边多挪
        // 横向伸出量的 2 倍（18）：x' = x − 0.36·y + 27，y' = 0.45·y + 36.5
        assert_eq!(perspective.matrix, "1 0 -0.36 0.45 27 36.5");
        // 副本的四个角：(27, 36.5) (127, 36.5) (9, 59) (109, 59)：从图形右边与下边探出来
        let (c, d, e, f) = (-0.36, 0.45, 27.0, 36.5);
        let corner = |x: f64, y: f64| (x + c * y + e, d * y + f);
        assert_eq!(corner(0.0, 0.0), (27.0, 36.5));
        assert_eq!(corner(100.0, 0.0), (127.0, 36.5));
        assert_eq!(corner(0.0, 50.0), (9.0, 59.0));
        assert_eq!(corner(100.0, 50.0), (109.0, 59.0));
        // 淡出：从元素框沿偏移方向的前缘（前角在偏移方向上的投影 (75, 75)）到再伸出一个错开量
        // (84, 84)，换回副本的坐标
        let undo = |x: f64, y: f64| (x - e - c * ((y - f) / d), (y - f) / d);
        let (nx, ny) = undo(75.0, 75.0);
        let (fx, fy) = undo(84.0, 84.0);
        assert_near(perspective.x1, nx, "x1");
        assert_near(perspective.y1, ny, "y1");
        assert_near(perspective.x2, fx, "x2");
        assert_near(perspective.y2, fy, "y2");
        // 滤镜区域：副本的外接框 (8.32, 36.28)–(127.68, 59.23) 四周再留 6 × 1.5 + 1
        let region = perspective.region;
        assert_near(region.min_x, 8.32 - 10.0, "min_x");
        assert_near(region.min_y, 36.275 - 10.0, "min_y");
        assert_near(region.max_x, 127.68 + 10.0, "max_x");
        assert_near(region.max_y, 59.225 + 10.0, "max_y");

        // 导出：滤镜只做模糊、区域按绝对坐标；副本垫在图形下面（外层组只平移，里面套矩阵）；
        // 图形自己照常把位移写在路径上，排在副本后面
        let svg = page_to_svg(&page, &FakeMeasurer);
        assert!(
            svg.contains(&format!(
                "<defs><filter id=\"shadow-0\" filterUnits=\"userSpaceOnUse\" x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\">\
                 <feGaussianBlur stdDeviation=\"3\"/></filter>",
                num(region.min_x),
                num(region.min_y),
                num(region.width()),
                num(region.height())
            )),
            "{svg}"
        );
        assert!(
            svg.contains(&format!(
                "<linearGradient id=\"fade-0\" gradientUnits=\"userSpaceOnUse\" x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\">\
                 <stop offset=\"0\" stop-color=\"#000000\" stop-opacity=\"0.3\"/>\
                 <stop offset=\"1\" stop-color=\"#000000\" stop-opacity=\"0\"/></linearGradient></defs>",
                num(perspective.x1),
                num(perspective.y1),
                num(perspective.x2),
                num(perspective.y2)
            )),
            "{svg}"
        );
        let copy = format!(
            "<g transform=\"translate(10 20)\" filter=\"url(#shadow-0)\">\
             <g transform=\"matrix(1 0 -0.36 0.45 27 36.5)\">\
             <path d=\"{}\" fill=\"url(#fade-0)\" stroke=\"url(#fade-0)\" stroke-width=\"1\" stroke-linejoin=\"round\" stroke-linecap=\"round\" transform=\"{}\"/>\
             </g></g>\n",
            item.path.as_deref().expect("轮廓"),
            item_local_transform(item, true)
        );
        let copy_at = svg
            .find(&copy)
            .unwrap_or_else(|| panic!("副本垫在图形下面：{svg}"));
        let own_at = svg
            .find(
                "fill=\"#ffffff\" stroke=\"#191919\" stroke-width=\"1\" \
                 stroke-linejoin=\"round\" stroke-linecap=\"round\" transform=\"translate(10 20)\"/>",
            )
            .expect("图形自己照常把位移写在路径上");
        assert!(own_at > copy_at, "{svg}");
        assert!(!svg.contains("feDropShadow"), "{svg}");

        // 旋转改变贴地边和滤镜范围，但前缘到透明端的投影向量仍为页面上的 (9, 9)。
        let mut rotated = shape("b", 10.0, 20.0, 100.0, 50.0);
        if let Element::Shape(shape) = &mut rotated {
            shape.base.rotation = 45.0;
            shape.style.shadow = Some(Shadow {
                shadow_kind: ShadowKind::Perspective,
                ..Shadow::default()
            });
        }
        let rotated = &render_page(&page_with(vec![rotated]), &FakeMeasurer, &TextEnv::bare())[0];
        let projection = rotated.perspective.as_ref().unwrap();
        let axis = super::super::geom::rotate_vector(
            Point::new(projection.x2 - projection.x1, projection.y2 - projection.y1),
            rotated.rotation,
        );
        let coefficients: Vec<f64> = projection
            .matrix
            .split_whitespace()
            .map(|v| v.parse().unwrap())
            .collect();
        // SVG 的矩阵系数只写三位小数。
        assert!((axis.x + coefficients[2] * axis.y - 9.).abs() < 0.01);
        assert!((coefficients[3] * axis.y - 9.).abs() < 0.01);
        assert!(projection.region.max_y > region.max_y);
    }

    #[test]
    fn projected_fade_and_filter_follow_the_visible_edge_after_rotation_and_flip() {
        let mut base = ElementBase::new(500., 40., 140., 100.);
        base.rotation = 90.;
        base.flip_h = true;
        let shadow = Shadow {
            shadow_kind: ShadowKind::Perspective,
            offset_x: 0.,
            offset_y: 12.,
            blur: 0.,
            ..Shadow::default()
        };
        let p = perspective_shadow(&base, 0., &shadow);
        // 旋转后局部底边 y=120。再向下伸出 36 pt，滤镜留 1 pt。
        assert_near(p.region.max_y, 157., "阴影外缘");
        assert_near(p.region.min_x, 19., "旋转后左边");
        assert_near(p.region.max_x, 121., "旋转后右边");
        assert_near(p.x2, 0., "镜像后的透明端");
        assert_near(p.x1, 80., "36pt ÷ 压缩比例");
        base.flip_h = false;
        let direct = perspective_shadow(&base, 0., &shadow);
        assert_eq!(direct.region, p.region);
        assert_near(direct.x2, 140., "未镜像的透明端");
    }

    #[test]
    fn perspective_shadow_follows_the_offset_direction_and_distance() {
        let item_of = |offset_x: f64, offset_y: f64| {
            let mut element = shape("a", 0.0, 0.0, 100.0, 50.0);
            if let Element::Shape(shape) = &mut element {
                shape.style.shadow = Some(Shadow {
                    shadow_kind: ShadowKind::Perspective,
                    offset_x,
                    offset_y,
                    ..Shadow::default()
                });
            }
            render_page(&page_with(vec![element]), &FakeMeasurer, &TextEnv::bare()).remove(0)
        };
        let corners_of = |matrix: &str| {
            let numbers: Vec<f64> = matrix
                .split(' ')
                .map(|number| number.parse().expect("矩阵里的数"))
                .collect();
            let (c, d, e, f) = (numbers[2], numbers[3], numbers[4], numbers[5]);
            [(0.0, 0.0), (100.0, 0.0), (0.0, 50.0), (100.0, 50.0)]
                .map(|(x, y)| (x + c * y + e, d * y + f))
        };
        // 偏移朝左上：副本贴顶边、探到上边与左边（与朝右下的那个关于中心对称）
        let up = item_of(-3.0, -3.0).perspective.expect("副本");
        assert_eq!(up.matrix, "1 0 -0.36 0.45 -9 -9");
        assert_eq!(
            corners_of(&up.matrix),
            [(-9.0, -9.0), (91.0, -9.0), (-27.0, 13.5), (73.0, 13.5)]
        );
        let (nx, ny) = ((0.0 - -9.0) - (-0.36) * 20.0, 20.0);
        assert_near(up.x1, nx, "x1");
        assert_near(up.y1, ny, "y1");
        assert_near(up.x2, 0.0, "x2");
        assert_near(up.y2, 0.0, "y2");
        // 纯竖直的偏移：不斜切，副本在正下方（伸出量 4 × 3 = 12）
        let down = item_of(0.0, 4.0).perspective.expect("副本");
        assert_eq!(down.matrix, "1 0 0 0.45 0 39.5");
        assert_eq!(
            corners_of(&down.matrix),
            [(0.0, 39.5), (100.0, 39.5), (0.0, 62.0), (100.0, 62.0)]
        );
        // 纯水平的偏移：贴底边压扁、往右挪，没有竖向的伸出
        let right = item_of(4.0, 0.0).perspective.expect("副本");
        assert_eq!(right.matrix, "1 0 -0.48 0.45 36 27.5");
        // 距离越大伸得越远：偏移翻倍，矩阵的平移部分跟着翻倍
        let far = item_of(6.0, 6.0).perspective.expect("副本");
        assert_eq!(far.matrix, "1 0 -0.72 0.45 54 45.5");
        // 没给偏移：朝右下方、不伸出（副本整个藏在图形下面）
        let zero = item_of(0.0, 0.0).perspective.expect("副本");
        assert_eq!(zero.matrix, "1 0 0 0.45 0 27.5");
        assert_eq!(
            corners_of(&zero.matrix),
            [(0.0, 27.5), (100.0, 27.5), (0.0, 50.0), (100.0, 50.0)]
        );
        // 非法的偏移 / 模糊（NaN）按 0 算，不出 NaN 坐标
        let broken = Shadow {
            shadow_kind: ShadowKind::Perspective,
            offset_x: f64::NAN,
            offset_y: f64::NAN,
            blur: f64::NAN,
            ..Shadow::default()
        };
        let sane = perspective_shadow(&ElementBase::new(0., 0., 100., 50.), 1.0, &broken);
        assert_eq!(sane.matrix, "1 0 0 0.45 0 27.5");
        assert!(
            [
                sane.x1,
                sane.y1,
                sane.x2,
                sane.y2,
                sane.region.min_x,
                sane.region.max_y
            ]
            .iter()
            .all(|value| value.is_finite()),
            "{sane:?}"
        );
    }

    #[test]
    fn pattern_and_texture_fills_carry_their_tile_and_render_an_svg_pattern() {
        let mut element = shape("a", 10.0, 20.0, 100.0, 50.0);
        if let Element::Shape(shape) = &mut element {
            shape.style.fill = Fill::pattern(TileStyle::Brick, "#191919", "#ffffff");
            shape.style.fill.opacity = 0.6;
        }
        let mut weave = shape("b", 0.0, 200.0, 80.0, 80.0);
        if let Element::Shape(shape) = &mut weave {
            shape.style.fill = Fill::texture(TileStyle::Weave, "#515a6e", "#f4f4f4");
        }
        let mut text = Element::Text(TextElement {
            base: ElementBase::new(300.0, 0.0, 120.0, 40.0),
            text: centered_text("图案底"),
            style: crate::engine::model::TextBoxStyle {
                fill: Fill::pattern(TileStyle::Dots, "#c0392b", "#fff8ef"),
                ..Default::default()
            },
        });
        if let Element::Text(text) = &mut text {
            text.base.id = "t".to_string();
        }
        let page = page_with(vec![element, weave, text]);
        let items = render_page(&page, &FakeMeasurer, &TextEnv::bare());
        // 图案：平铺色是背景色，前景与单元的画法在 pattern 里；不带渐变
        let pattern = items[0].pattern.as_ref().expect("图案");
        assert_eq!(items[0].fill.as_deref(), Some("#ffffff"));
        assert_eq!(items[0].fill_opacity, 0.6);
        assert!(items[0].gradient.is_none());
        assert_eq!(
            (
                pattern.kind,
                pattern.style,
                pattern.foreground.as_str(),
                pattern.background.as_str(),
                pattern.width,
                pattern.height
            ),
            (
                FillKind::Pattern,
                TileStyle::Brick,
                "#191919",
                "#ffffff",
                16.0,
                8.0
            )
        );
        assert_eq!(pattern.shapes, fill_tiles::tile_of(TileStyle::Brick).shapes);
        // 纹理同理；文本框的底也能用图案
        let texture = items[1].pattern.as_ref().expect("纹理");
        assert_eq!(
            (texture.kind, texture.style, items[1].fill.as_deref()),
            (FillKind::Texture, TileStyle::Weave, Some("#f4f4f4"))
        );
        let box_pattern = items[2].pattern.as_ref().expect("文本框的图案");
        assert_eq!(
            (
                box_pattern.kind,
                box_pattern.style,
                box_pattern.background.as_str()
            ),
            (FillKind::Pattern, TileStyle::Dots, "#fff8ef")
        );
        // 导出：<defs> 里的单元是「背景矩形 + 前景图形」，填充引用它，透明度照带
        let svg = page_to_svg(&page, &FakeMeasurer);
        assert!(
            svg.contains(
                "<defs><pattern id=\"pattern-0\" patternUnits=\"userSpaceOnUse\" width=\"16\" height=\"8\">\
                 <rect width=\"16\" height=\"8\" fill=\"#ffffff\"/>\
                 <path d=\"M-1 0H17M-1 4H17M0 -1V5M8 -1V5M4 3V9M12 3V9\" fill=\"none\" stroke=\"#191919\" stroke-width=\"1\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></pattern>"
            ),
            "{svg}"
        );
        assert!(
            svg.contains("<pattern id=\"pattern-1\" patternUnits=\"userSpaceOnUse\" width=\"16\" height=\"16\">\
                 <rect width=\"16\" height=\"16\" fill=\"#f4f4f4\"/>\
                 <path d=\"M-1 2H1V6H-1ZM7 2H17V6H7ZM-1 10H9V14H-1ZM15 10H17V14H15ZM2 -1H6V9H2ZM2 15H6V17H2ZM10 -1H14V1H10ZM10 7H14V17H10Z\" fill=\"#515a6e\"/></pattern>"),
            "{svg}"
        );
        // 点阵：圆是填充的前景图形
        assert!(
            svg.contains("<pattern id=\"pattern-2\" patternUnits=\"userSpaceOnUse\" width=\"8\" height=\"8\">\
                 <rect width=\"8\" height=\"8\" fill=\"#fff8ef\"/>\
                 <path d=\"M1 2A1 1 0 1 1 3 2A1 1 0 1 1 1 2ZM5 6A1 1 0 1 1 7 6A1 1 0 1 1 5 6Z\" fill=\"#c0392b\"/></pattern></defs>"),
            "{svg}"
        );
        assert!(
            svg.contains("fill=\"url(#pattern-0)\" stroke=\"#191919\" stroke-width=\"1\" fill-opacity=\"0.6\""),
            "{svg}"
        );
        assert!(svg.contains("fill=\"url(#pattern-1)\""), "{svg}");
        assert!(
            svg.contains(
                "<rect x=\"0\" y=\"0\" width=\"120\" height=\"40\" fill=\"url(#pattern-2)\""
            ),
            "{svg}"
        );
        assert!(!svg.contains("<linearGradient"), "{svg}");
        // 单色 / 渐变 / 无填充不带单元
        for plain in [
            Fill::none(),
            Fill::solid("#ffffff"),
            Fill::gradient("#ffffff", "#0b5ed7", 90.0),
        ] {
            let mut element = shape("c", 0.0, 0.0, 10.0, 10.0);
            if let Element::Shape(shape) = &mut element {
                shape.style.fill = plain;
            }
            let item = &render_page(&page_with(vec![element]), &FakeMeasurer, &TextEnv::bare())[0];
            assert!(item.pattern.is_none());
        }
        // 图案缺了单元数据（不该发生）：退回前景色的单色，内容不丢
        let mut missing = shape("d", 0.0, 0.0, 10.0, 10.0);
        if let Element::Shape(shape) = &mut missing {
            shape.style.fill = Fill {
                tone: None,
                end_tone: None,
                tile: None,
                ..Fill::pattern(TileStyle::Brick, "#191919", "#ffffff")
            };
        }
        let item = &render_page(&page_with(vec![missing]), &FakeMeasurer, &TextEnv::bare())[0];
        assert_eq!(
            (item.fill.as_deref(), item.pattern.is_none()),
            (Some("#191919"), true)
        );
    }

    #[test]
    fn a_page_with_every_new_kind_exports_one_defs_block_in_draw_order() {
        let shadow_of = |shadow_kind| Shadow {
            shadow_kind,
            ..Shadow::default()
        };
        let mut inner = shape("inner", 10.0, 20.0, 120.0, 60.0);
        if let Element::Shape(shape) = &mut inner {
            shape.style.shadow = Some(shadow_of(ShadowKind::Inner));
        }
        let mut cast = shape("cast", 10.0, 120.0, 120.0, 60.0);
        if let Element::Shape(shape) = &mut cast {
            shape.style.shadow = Some(shadow_of(ShadowKind::Perspective));
            shape.style.fill = Fill::pattern(TileStyle::Grid, "#0b5ed7", "#e8f1fd");
        }
        let mut outer = shape("outer", 10.0, 220.0, 120.0, 60.0);
        if let Element::Shape(shape) = &mut outer {
            shape.style.shadow = Some(shadow_of(ShadowKind::Outer));
        }
        let mut plain = shape("plain", 10.0, 320.0, 120.0, 60.0);
        if let Element::Shape(shape) = &mut plain {
            shape.style.fill = Fill::gradient("#ffffff", "#0b5ed7", 90.0);
        }
        let page = page_with(vec![inner, cast, outer, plain]);
        let svg = page_to_svg(&page, &FakeMeasurer);
        // 只有一个 <defs>；每种定义按各自的序号编号，不重不漏
        assert_eq!(svg.matches("<defs>").count(), 1, "{svg}");
        assert_eq!(svg.matches("</defs>").count(), 1, "{svg}");
        assert_eq!(svg.matches("id=\"shadow-").count(), 3, "{svg}");
        assert_eq!(svg.matches("id=\"fade-").count(), 1, "{svg}");
        assert_eq!(svg.matches("id=\"pattern-").count(), 1, "{svg}");
        assert_eq!(svg.matches("id=\"gradient-").count(), 1, "{svg}");
        // 标签配平：每个挂滤镜的组都收了尾
        assert_eq!(
            svg.matches("<g ").count(),
            svg.matches("</g>").count(),
            "{svg}"
        );
        // 绘制顺序照旧：内阴影、透视阴影、向外投影、渐变依次出现
        let order = [
            svg.find("translate(10 20)").expect("内阴影"),
            svg.find("translate(10 120)").expect("透视阴影"),
            svg.find("translate(10 220)").expect("向外投影"),
            svg.find("url(#gradient-0)").expect("渐变"),
        ];
        assert!(order.windows(2).all(|pair| pair[0] < pair[1]), "{order:?}");
        // 三块滤镜各是各的样子
        assert!(svg.contains("feOffset"), "{svg}");
        assert!(
            svg.contains("<feGaussianBlur stdDeviation=\"3\"/></filter>"),
            "{svg}"
        );
        assert!(svg.contains("<feOffset dx=\"3\" dy=\"3\"/>"), "{svg}");
        // 缩略图走的也是这个片段：带新种类的页面照样出一段完整的片段
        let fragment = page_svg_fragment(&page, &FakeMeasurer);
        assert!(
            fragment.starts_with("<defs>") && svg.contains(&fragment),
            "{fragment}"
        );
    }

    #[test]
    fn old_render_items_and_old_shadows_read_back_with_the_old_behaviour() {
        let mut element = shape("a", 0.0, 0.0, 10.0, 10.0);
        if let Element::Shape(shape) = &mut element {
            shape.style.shadow = Some(Shadow::default());
        }
        let item = &render_page(&page_with(vec![element]), &FakeMeasurer, &TextEnv::bare())[0];
        // 旧场景的渲染项没有 perspective / pattern 两个字段
        let mut json = serde_json::to_value(item).expect("serialize");
        let object = json.as_object_mut().expect("object");
        assert!(object.contains_key("perspective") && object.contains_key("pattern"));
        object.remove("perspective");
        object.remove("pattern");
        let back: RenderItem = serde_json::from_value(json).expect("deserialize");
        assert!(back.perspective.is_none() && back.pattern.is_none());
        assert_eq!(back.shadow, item.shadow);
        // 旧场景的阴影没有 shadow_kind：按向外投影，于是没有副本
        let mut legacy = serde_json::to_value(item).expect("serialize");
        legacy["shadow"]
            .as_object_mut()
            .expect("object")
            .remove("shadow_kind");
        let back: RenderItem = serde_json::from_value(legacy).expect("deserialize");
        assert_eq!(
            back.shadow.as_ref().map(|shadow| shadow.shadow_kind),
            Some(ShadowKind::Outer)
        );
        assert!(back.perspective.is_none());
        // 旧文档里的图形只有原先那几种填充：没有单元数据，渲染项也不带
        let old_fill = serde_json::json!({ "kind": "solid", "color": "#ffffff", "opacity": 1.0, "gradient": null });
        let fill: Fill = serde_json::from_value(old_fill).expect("deserialize");
        let mut element = shape("b", 0.0, 0.0, 10.0, 10.0);
        if let Element::Shape(shape) = &mut element {
            shape.style.fill = fill;
        }
        let item = &render_page(&page_with(vec![element]), &FakeMeasurer, &TextEnv::bare())[0];
        assert_eq!(item.fill.as_deref(), Some("#ffffff"));
        assert!(item.pattern.is_none());
    }

    #[test]
    fn exported_svg_fragment_draws_page_decorations_between_background_and_items() {
        // 页面装饰（水印 → 边框与标题）画在背景之后、元素之前：导出 / 模板缩略图与界面同一份
        let mut page = page_with(vec![shape("a", 10.0, 10.0, 40.0, 30.0)]);
        page.background = Some("#fff8ef".to_string());
        page.watermark = Some(crate::engine::decoration::Watermark {
            text: "草稿".to_string(),
            ..Default::default()
        });
        page.frame = Some(crate::engine::decoration::PageFrame {
            border: Some(crate::engine::decoration::FrameBorder::default()),
            title: Some(crate::engine::decoration::FrameTitle {
                text: "标题".to_string(),
                ..Default::default()
            }),
        });
        let svg = page_to_svg(&page, &FakeMeasurer);
        let background = svg.find("fill=\"#fff8ef\"").expect("背景");
        let watermark = svg.find("<g opacity=\"0.15\">").expect("水印");
        let frame = svg.find("M12 12 H830 V583 H12 Z").expect("边框");
        let title = svg.find(">标题</text>").expect("标题");
        let item_path = render_page(&page, &FakeMeasurer, &TextEnv::bare())[0]
            .path
            .clone()
            .expect("元素路径");
        let item = svg.find(item_path.as_str()).expect("元素");
        assert!(
            background < watermark && watermark < frame && frame < title && title < item,
            "顺序应为 背景 → 水印 → 边框 → 标题 → 元素: {svg}"
        );
    }

    #[test]
    fn render_items_carry_link_and_note() {
        let mut element = shape("a", 0.0, 0.0, 100.0, 50.0);
        // 没设链接 / 注释的元素：渲染项里不带这两个字段（场景数据与从前一字不差）
        let items = render_page(
            &page_with(vec![element.clone()]),
            &FakeMeasurer,
            &TextEnv::bare(),
        );
        assert!(items[0].link.is_none());
        assert!(items[0].note.is_none());
        let json = serde_json::to_value(&items[0]).expect("serialize");
        assert!(json.get("link").is_none(), "{json}");
        assert!(json.get("note").is_none(), "{json}");
        if let Element::Shape(shape) = &mut element {
            shape.base.link = Some(crate::engine::model::ElementLink {
                link_click: None,
                links: None,
                url: "https://example.com/docs".to_string(),
                actions: None,
            });
            shape.base.note = Some("评审前先看这一段".to_string());
        }
        let items = render_page(&page_with(vec![element]), &FakeMeasurer, &TextEnv::bare());
        assert_eq!(items[0].link.as_deref(), Some("https://example.com/docs"));
        assert_eq!(items[0].note.as_deref(), Some("评审前先看这一段"));
        // 旧场景数据没有这两个字段：读回来是 None
        let mut json = serde_json::to_value(&items[0]).expect("serialize");
        let object = json.as_object_mut().expect("object");
        object.remove("link");
        object.remove("note");
        let back: RenderItem = serde_json::from_value(json).expect("deserialize");
        assert!(back.link.is_none() && back.note.is_none());
    }
}
