//! 内置符号（形状）表：每一种形状的分类、默认尺寸、轮廓路径、细节线与文字区。
//!
//! 坐标是元素局部坐标：左上角为原点，宽 `w` 高 `h`；元素的位置与旋转由渲染项的
//! transform 负责，路径本身不含位移。轮廓一律写成 SVG 路径（单一事实来源）：渲染直接用
//! 路径串，命中判定与周界求交靠 [`path::flatten`] 把它展平成多边形；左右 / 上下的镜像
//! 变体靠改写命令得到。全部是自绘的基础图形与标准符号，不取自任何产品。

pub mod path;

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::geom::Point;
use super::model::ShapeElement;
use super::stencil::StencilDef;

/// 圆角矩形默认圆角半径（pt），与参考软件的默认矩形一致。
pub const DEFAULT_CORNER_RADIUS: f64 = 16.0;

/// 内置形状（符号）。顺序即下标：[`ShapeKind::def`] 靠它查表。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ShapeKind.ts")]
pub enum ShapeKind {
    Rectangle,
    Square,
    RoundedRectangle,
    Ellipse,
    Circle,
    Diamond,
    Parallelogram,
    ParallelogramVertical,
    Trapezoid,
    Triangle,
    TriangleDown,
    RightTriangle,
    Pentagon,
    Hexagon,
    Heptagon,
    Octagon,
    Cross,
    Star4,
    Star5,
    Star6,
    Cloud,
    Cylinder,
    Semicircle,
    Sector,
    ChamferedRectangle,
    Note,
    Drop,
    Shield,
    Flag,
    ArrowRight,
    ArrowLeft,
    ArrowUp,
    ArrowDown,
    DoubleArrow,
    DoubleArrowVertical,
    ChevronRight,
    ChevronLeft,
    ChevronUp,
    ChevronDown,
    NotchedArrow,
    StripedArrow,
    BentArrow,
    QuadArrow,
    Process,
    Decision,
    Terminator,
    Data,
    Document,
    MultiDocument,
    PredefinedProcess,
    ManualInput,
    StoredData,
    Display,
    ManualOperation,
    Connector,
    OffPageConnector,
    Delay,
    Merge,
    Or,
    SummingJunction,
    Collate,
    Card,
    PunchedTape,
    LoopLimit,
    Sort,
    CalloutRectangle,
    CalloutRounded,
    CalloutEllipse,
    CalloutWedge,
    BracketLeft,
    BracketRight,
    BraceLeft,
    BraceRight,
    TitleBlock,
    Container,
    ListBlock,
    Grid,
}

/// 符号分类：符号库面板按它分组，界面按 `library.cat.<id>` 取名。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/SymbolCategory.ts")]
pub enum SymbolCategory {
    /// 基本形状
    Basic,
    /// 箭头
    Arrow,
    /// 流程图
    Flowchart,
    /// 标注
    Callout,
    /// 标题栏、容器、表格框
    Frame,
}

impl SymbolCategory {
    /// 分类标识（同 serde 的名字）：界面按 `library.cat.<id>` 取名。
    pub fn id(self) -> &'static str {
        match self {
            SymbolCategory::Basic => "basic",
            SymbolCategory::Arrow => "arrow",
            SymbolCategory::Flowchart => "flowchart",
            SymbolCategory::Callout => "callout",
            SymbolCategory::Frame => "frame",
        }
    }
}

/// 图形的几何来源：内置符号，或符号包里的符号。凡是按形状取轮廓的函数都收它。
#[derive(Debug, Clone)]
pub enum Geometry {
    Builtin(ShapeKind),
    Stencil(Arc<StencilDef>),
}

impl From<ShapeKind> for Geometry {
    fn from(kind: ShapeKind) -> Self {
        Self::Builtin(kind)
    }
}

impl From<Arc<StencilDef>> for Geometry {
    fn from(stencil: Arc<StencilDef>) -> Self {
        Self::Stencil(stencil)
    }
}

impl Geometry {
    /// 元素的几何来源：元素引用的符号包符号（已装载）优先；装载不到时退回内置的 `shape`
    /// （按替身画，内容不丢）。没引用符号包的元素就是它自己的 `shape`。
    pub fn of(shape: &ShapeElement) -> Self {
        match shape.stencil.as_deref().and_then(super::stencil::lookup) {
            Some(stencil) => Self::Stencil(stencil),
            None => Self::Builtin(shape.shape),
        }
    }

    pub(crate) fn builtin(&self) -> Option<ShapeKind> {
        match self {
            Self::Builtin(kind) => Some(*kind),
            Self::Stencil(_) => None,
        }
    }
}

/// 一个形状在符号表里的定义。
pub struct ShapeDef {
    pub kind: ShapeKind,
    pub category: SymbolCategory,
    /// 默认尺寸（pt）。
    pub width: f64,
    pub height: f64,
    /// 轮廓（填充 + 描边），入参是元素宽高。
    pub outline: fn(f64, f64) -> String,
    /// 细节线（只描边、不填充）：分隔线、折角、符号内部的线条。
    pub details: fn(f64, f64) -> String,
    /// 文字区相对元素框的内缩比例：左、上、右、下。
    pub text_inset: [f64; 4],
    /// 默认有没有填充：括号、大括号这类线形符号没有。
    pub filled: bool,
}

macro_rules! symbol_table {
    ($($variant:ident => ($category:ident, $width:expr, $height:expr, $outline:expr, $details:expr, [$l:expr, $t:expr, $r:expr, $b:expr], $filled:expr)),* $(,)?) => {
        /// 全部内置符号：顺序即符号表下标，也是符号库面板里的顺序。
        pub const ALL: &[ShapeDef] = &[
            $(ShapeDef {
                kind: ShapeKind::$variant,
                category: SymbolCategory::$category,
                width: $width,
                height: $height,
                outline: $outline,
                details: $details,
                text_inset: [$l, $t, $r, $b],
                filled: $filled,
            }),*
        ];

        impl ShapeKind {
            /// 全部内置形状，顺序同 [`ALL`]。
            #[cfg(test)]
            pub const ALL_KINDS: &'static [ShapeKind] = &[$(ShapeKind::$variant,)*];

            /// 这个形状在符号表里的定义（按下标直查）。
            pub fn def(self) -> &'static ShapeDef {
                &ALL[self as usize]
            }
        }
    };
}

// 文字区默认只留内边距；尖角、带箭头头部、带尾巴的形状再把文字收进放得下的区域。
symbol_table! {
    Rectangle => (Basic, 120.0, 80.0, rect_path, no_details, [0.0, 0.0, 0.0, 0.0], true),
    Square => (Basic, 100.0, 100.0, rect_path, no_details, [0.0, 0.0, 0.0, 0.0], true),
    RoundedRectangle => (Basic, 160.0, 100.0, |w, h| round_rect_path(w, h, DEFAULT_CORNER_RADIUS), no_details, [0.0, 0.0, 0.0, 0.0], true),
    Ellipse => (Basic, 120.0, 80.0, ellipse_path, no_details, [0.1, 0.12, 0.1, 0.12], true),
    Circle => (Basic, 120.0, 120.0, ellipse_path, no_details, [0.15, 0.15, 0.15, 0.15], true),
    Diamond => (Basic, 140.0, 90.0, diamond_path, no_details, [0.25, 0.25, 0.25, 0.25], true),
    Parallelogram => (Basic, 140.0, 80.0, |w, h| rel(w, h, &[(0.25, 0.0), (1.0, 0.0), (0.75, 1.0), (0.0, 1.0)]), no_details, [0.2, 0.05, 0.2, 0.05], true),
    ParallelogramVertical => (Basic, 100.0, 120.0, |w, h| rel(w, h, &[(0.0, 0.25), (1.0, 0.0), (1.0, 0.75), (0.0, 1.0)]), no_details, [0.05, 0.2, 0.05, 0.2], true),
    Trapezoid => (Basic, 140.0, 80.0, |w, h| rel(w, h, &[(0.2, 0.0), (0.8, 0.0), (1.0, 1.0), (0.0, 1.0)]), no_details, [0.15, 0.05, 0.15, 0.05], true),
    Triangle => (Basic, 120.0, 100.0, |w, h| rel(w, h, &[(0.5, 0.0), (1.0, 1.0), (0.0, 1.0)]), no_details, [0.25, 0.35, 0.25, 0.05], true),
    TriangleDown => (Basic, 120.0, 100.0, |w, h| rel(w, h, &[(0.0, 0.0), (1.0, 0.0), (0.5, 1.0)]), no_details, [0.25, 0.05, 0.25, 0.35], true),
    RightTriangle => (Basic, 120.0, 100.0, |w, h| rel(w, h, &[(0.0, 0.0), (1.0, 1.0), (0.0, 1.0)]), no_details, [0.3, 0.35, 0.05, 0.05], true),
    Pentagon => (Basic, 120.0, 120.0, |w, h| regular(w, h, 5, -90.0), no_details, [0.15, 0.2, 0.15, 0.12], true),
    Hexagon => (Basic, 140.0, 100.0, |w, h| rel(w, h, &[(0.25, 0.0), (0.75, 0.0), (1.0, 0.5), (0.75, 1.0), (0.25, 1.0), (0.0, 0.5)]), no_details, [0.15, 0.12, 0.15, 0.12], true),
    Heptagon => (Basic, 120.0, 120.0, |w, h| regular(w, h, 7, -90.0), no_details, [0.15, 0.2, 0.15, 0.15], true),
    Octagon => (Basic, 120.0, 120.0, |w, h| regular(w, h, 8, -67.5), no_details, [0.15, 0.15, 0.15, 0.15], true),
    Cross => (Basic, 100.0, 100.0, |w, h| rel(w, h, &[(1.0 / 3.0, 0.0), (2.0 / 3.0, 0.0), (2.0 / 3.0, 1.0 / 3.0), (1.0, 1.0 / 3.0), (1.0, 2.0 / 3.0), (2.0 / 3.0, 2.0 / 3.0), (2.0 / 3.0, 1.0), (1.0 / 3.0, 1.0), (1.0 / 3.0, 2.0 / 3.0), (0.0, 2.0 / 3.0), (0.0, 1.0 / 3.0), (1.0 / 3.0, 1.0 / 3.0)]), no_details, [0.25, 0.25, 0.25, 0.25], true),
    Star4 => (Basic, 120.0, 120.0, |w, h| star(w, h, 4, 0.4), no_details, [0.25, 0.25, 0.25, 0.25], true),
    Star5 => (Basic, 120.0, 120.0, |w, h| star(w, h, 5, 0.382), no_details, [0.25, 0.3, 0.25, 0.25], true),
    Star6 => (Basic, 120.0, 120.0, |w, h| star(w, h, 6, 0.577), no_details, [0.25, 0.25, 0.25, 0.25], true),
    Cloud => (Basic, 160.0, 100.0, cloud_path, no_details, [0.1, 0.3, 0.1, 0.2], true),
    Cylinder => (Basic, 100.0, 140.0, cylinder_path, cylinder_details, [0.1, 0.25, 0.1, 0.1], true),
    Semicircle => (Basic, 120.0, 60.0, |w, h| format!("M0 {} A{} {} 0 0 1 {} {} Z", num(h), num(w / 2.0), num(h), num(w), num(h)), no_details, [0.15, 0.4, 0.15, 0.05], true),
    Sector => (Basic, 100.0, 100.0, |w, h| format!("M0 0 V{} A{} {} 0 0 0 {} 0 Z", num(h), num(w), num(h), num(w)), no_details, [0.25, 0.25, 0.05, 0.05], true),
    ChamferedRectangle => (Basic, 140.0, 80.0, |w, h| rel(w, h, &[(0.15, 0.0), (0.85, 0.0), (1.0, 0.25), (1.0, 0.75), (0.85, 1.0), (0.15, 1.0), (0.0, 0.75), (0.0, 0.25)]), no_details, [0.0, 0.0, 0.0, 0.0], true),
    Note => (Basic, 120.0, 120.0, |w, h| format!("M0 0 H{} V{} L{} {} H0 Z", num(w), num(0.7 * h), num(0.7 * w), num(h)), |w, h| format!("M{} {} H{} V{}", num(w), num(0.7 * h), num(0.7 * w), num(h)), [0.0, 0.0, 0.1, 0.15], true),
    Drop => (Basic, 100.0, 130.0, |w, h| format!("M{} 0 C{} {} {} {} {} {} A{} {} 0 1 1 0 {} C{} {} {} {} {} 0 Z", num(0.5 * w), num(0.72 * w), num(0.3 * h), num(w), num(0.5 * h), num(w), num(0.7 * h), num(0.5 * w), num(0.3 * h), num(0.7 * h), num(0.0), num(0.5 * h), num(0.28 * w), num(0.3 * h), num(0.5 * w)), no_details, [0.1, 0.35, 0.1, 0.1], true),
    Shield => (Basic, 110.0, 130.0, |w, h| format!("M0 0 H{} V{} C{} {} {} {} {} {} C{} {} 0 {} 0 {} Z", num(w), num(0.55 * h), num(w), num(0.8 * h), num(0.72 * w), num(0.96 * h), num(0.5 * w), num(h), num(0.28 * w), num(0.96 * h), num(0.8 * h), num(0.55 * h)), no_details, [0.05, 0.1, 0.05, 0.15], true),
    Flag => (Basic, 120.0, 90.0, |w, h| format!("M0 0 H{} L{} {} L{} {} H0 Z", num(w), num(0.82 * w), num(0.45 * h), num(w), num(0.9 * h)), no_details, [0.05, 0.05, 0.2, 0.1], true),

    ArrowRight => (Arrow, 120.0, 60.0, arrow_right, no_details, [0.05, 0.25, 0.4, 0.25], true),
    ArrowLeft => (Arrow, 120.0, 60.0, arrow_left, no_details, [0.4, 0.25, 0.05, 0.25], true),
    ArrowUp => (Arrow, 60.0, 120.0, arrow_up, no_details, [0.25, 0.4, 0.25, 0.05], true),
    ArrowDown => (Arrow, 60.0, 120.0, arrow_down, no_details, [0.25, 0.05, 0.25, 0.4], true),
    DoubleArrow => (Arrow, 140.0, 60.0, |w, h| rel(w, h, &[(0.0, 0.5), (0.2, 0.0), (0.2, 0.25), (0.8, 0.25), (0.8, 0.0), (1.0, 0.5), (0.8, 1.0), (0.8, 0.75), (0.2, 0.75), (0.2, 1.0)]), no_details, [0.2, 0.25, 0.2, 0.25], true),
    DoubleArrowVertical => (Arrow, 60.0, 140.0, double_arrow_vertical, no_details, [0.25, 0.2, 0.25, 0.2], true),
    ChevronRight => (Arrow, 100.0, 60.0, chevron_right_path, no_details, [0.05, 0.15, 0.4, 0.15], true),
    ChevronLeft => (Arrow, 100.0, 60.0, chevron_left, no_details, [0.4, 0.15, 0.05, 0.15], true),
    ChevronUp => (Arrow, 60.0, 100.0, chevron_up, no_details, [0.15, 0.05, 0.15, 0.4], true),
    ChevronDown => (Arrow, 60.0, 100.0, chevron_down, no_details, [0.15, 0.4, 0.15, 0.05], true),
    NotchedArrow => (Arrow, 120.0, 60.0, |w, h| rel(w, h, &[(0.0, 0.0), (0.6, 0.0), (1.0, 0.5), (0.6, 1.0), (0.0, 1.0), (0.2, 0.5)]), no_details, [0.2, 0.25, 0.4, 0.25], true),
    StripedArrow => (Arrow, 120.0, 60.0, arrow_right, |w, h| format!("M{} {} V{}", num(0.2 * w), num(0.25 * h), num(0.75 * h)), [0.05, 0.25, 0.4, 0.25], true),
    BentArrow => (Arrow, 80.0, 80.0, |w, h| rel(w, h, &[(0.0, 1.0), (0.0, 0.0625), (0.625, 0.0625), (0.625, 0.0), (1.0, 0.25), (0.625, 0.5), (0.625, 0.4375), (0.375, 0.4375), (0.375, 1.0)]), no_details, [0.4, 0.55, 0.05, 0.05], true),
    QuadArrow => (Arrow, 120.0, 120.0, quad_arrow, no_details, [0.3, 0.3, 0.3, 0.3], true),

    Process => (Flowchart, 120.0, 60.0, rect_path, no_details, [0.0, 0.0, 0.0, 0.0], true),
    Decision => (Flowchart, 140.0, 80.0, diamond_path, no_details, [0.25, 0.25, 0.25, 0.25], true),
    Terminator => (Flowchart, 140.0, 50.0, |w, h| round_rect_path(w, h, h / 2.0), no_details, [0.2, 0.0, 0.2, 0.0], true),
    Data => (Flowchart, 140.0, 70.0, |w, h| rel(w, h, &[(0.2, 0.0), (1.0, 0.0), (0.8, 1.0), (0.0, 1.0)]), no_details, [0.2, 0.05, 0.2, 0.05], true),
    Document => (Flowchart, 130.0, 80.0, |w, h| format!("M0 0 H{} V{} C{} {} {} {} 0 {} Z", num(w), num(0.8 * h), num(0.67 * w), num(0.65 * h), num(0.33 * w), num(0.95 * h), num(0.8 * h)), no_details, [0.0, 0.0, 0.0, 0.2], true),
    MultiDocument => (Flowchart, 130.0, 80.0, |w, h| format!("M{} {} H{} V{} C{} {} {} {} {} {} Z", num(0.15 * w), num(0.2 * h), num(w), num(0.84 * h), num(0.72 * w), num(0.71 * h), num(0.43 * w), num(0.95 * h), num(0.15 * w), num(0.84 * h)), |w, h| format!("M0 0 H{} V{} M{} {} H{} V{}", num(0.85 * w), num(0.2 * h), num(0.075 * w), num(0.1 * h), num(0.925 * w), num(0.2 * h)), [0.15, 0.25, 0.0, 0.2], true),
    PredefinedProcess => (Flowchart, 130.0, 70.0, rect_path, |w, h| format!("M{} 0 V{} M{} 0 V{}", num(0.15 * w), num(h), num(0.85 * w), num(h)), [0.15, 0.0, 0.15, 0.0], true),
    ManualInput => (Flowchart, 130.0, 70.0, |w, h| rel(w, h, &[(0.0, 1.0), (0.2, 0.0), (1.0, 0.0), (1.0, 1.0)]), no_details, [0.1, 0.15, 0.05, 0.05], true),
    StoredData => (Flowchart, 130.0, 70.0, |w, h| format!("M{} 0 H{} V{} H{} C0 {} 0 {} {} 0 Z", num(0.15 * w), num(w), num(h), num(0.15 * w), num(0.8 * h), num(0.2 * h), num(0.15 * w)), no_details, [0.15, 0.0, 0.0, 0.0], true),
    Display => (Flowchart, 130.0, 70.0, |w, h| format!("M{} 0 H{} Q{} {} {} {} H{} Z", num(w), num(0.15 * w), num(-0.1 * w), num(0.5 * h), num(0.15 * w), num(h), num(w)), no_details, [0.15, 0.0, 0.0, 0.0], true),
    ManualOperation => (Flowchart, 130.0, 70.0, |w, h| rel(w, h, &[(0.0, 0.0), (1.0, 0.0), (0.8, 1.0), (0.2, 1.0)]), no_details, [0.1, 0.05, 0.1, 0.05], true),
    Connector => (Flowchart, 60.0, 60.0, ellipse_path, no_details, [0.0, 0.0, 0.0, 0.0], true),
    OffPageConnector => (Flowchart, 100.0, 100.0, |w, h| rel(w, h, &[(0.0, 0.0), (1.0, 0.0), (1.0, 0.7), (0.5, 1.0), (0.0, 0.7)]), no_details, [0.0, 0.0, 0.0, 0.3], true),
    Delay => (Flowchart, 130.0, 60.0, |w, h| format!("M0 0 H{} A{} {} 0 0 1 {} {} H0 Z", num(0.5 * w), num(0.5 * w), num(0.5 * h), num(0.5 * w), num(h)), no_details, [0.0, 0.0, 0.2, 0.0], true),
    Merge => (Flowchart, 100.0, 80.0, |w, h| rel(w, h, &[(0.0, 0.0), (1.0, 0.0), (0.5, 1.0)]), no_details, [0.25, 0.05, 0.25, 0.45], true),
    Or => (Flowchart, 100.0, 100.0, ellipse_path, |w, h| format!("M{} 0 V{} M0 {} H{}", num(0.5 * w), num(h), num(0.5 * h), num(w)), [0.3, 0.3, 0.3, 0.3], true),
    SummingJunction => (Flowchart, 100.0, 100.0, ellipse_path, |w, h| format!("M{} {} L{} {} M{} {} L{} {}", num(0.146 * w), num(0.146 * h), num(0.854 * w), num(0.854 * h), num(0.854 * w), num(0.146 * h), num(0.146 * w), num(0.854 * h)), [0.3, 0.3, 0.3, 0.3], true),
    Collate => (Flowchart, 80.0, 100.0, collate_path, no_details, [0.3, 0.3, 0.3, 0.3], true),
    Card => (Flowchart, 130.0, 80.0, |w, h| format!("M0 0 H{} C{} 0 {} {} {} {} V{} C{} {} {} {} {} {} H0 Z", num(0.75 * w), num(0.9 * w), num(0.9 * w), num(0.2 * h), num(w), num(0.2 * h), num(0.8 * h), num(0.9 * w), num(0.8 * h), num(0.9 * w), num(h), num(0.75 * w), num(h)), no_details, [0.0, 0.0, 0.15, 0.0], true),
    PunchedTape => (Flowchart, 130.0, 70.0, punched_tape_path, no_details, [0.0, 0.15, 0.0, 0.15], true),
    LoopLimit => (Flowchart, 130.0, 80.0, |w, h| rel(w, h, &[(0.0, 1.0), (0.0, 0.75), (0.2, 0.75), (0.35, 0.0), (0.65, 0.0), (0.8, 0.75), (1.0, 0.75), (1.0, 1.0)]), no_details, [0.3, 0.0, 0.3, 0.0], true),
    Sort => (Flowchart, 120.0, 80.0, |w, h| format!("M0 0 L{} {} L0 {} Z M{} 0 L{} {} L{} {} Z", num(0.5 * w), num(0.5 * h), num(h), num(w), num(0.5 * w), num(0.5 * h), num(w), num(h)), no_details, [0.3, 0.3, 0.3, 0.3], true),

    CalloutRectangle => (Callout, 140.0, 100.0, |w, h| rel(w, h, &[(0.0, 0.0), (1.0, 0.0), (1.0, 0.7), (0.3, 0.7), (0.1, 1.0), (0.16, 0.7), (0.0, 0.7)]), no_details, [0.05, 0.05, 0.05, 0.32], true),
    CalloutRounded => (Callout, 140.0, 100.0, callout_rounded_path, no_details, [0.05, 0.05, 0.05, 0.32], true),
    CalloutEllipse => (Callout, 140.0, 100.0, callout_ellipse_path, no_details, [0.1, 0.15, 0.1, 0.3], true),
    CalloutWedge => (Callout, 140.0, 100.0, |w, h| rel(w, h, &[(0.0, 0.0), (1.0, 0.0), (1.0, 0.72), (0.36, 0.72), (0.0, 1.0), (0.14, 0.72), (0.0, 0.72)]), no_details, [0.05, 0.05, 0.05, 0.32], true),
    BracketLeft => (Callout, 30.0, 100.0, bracket_left, no_details, [0.0, 0.0, 0.0, 0.0], false),
    BracketRight => (Callout, 30.0, 100.0, bracket_right, no_details, [0.0, 0.0, 0.0, 0.0], false),
    BraceLeft => (Callout, 30.0, 100.0, brace_left, no_details, [0.0, 0.0, 0.0, 0.0], false),
    BraceRight => (Callout, 30.0, 100.0, brace_right, no_details, [0.0, 0.0, 0.0, 0.0], false),

    TitleBlock => (Frame, 320.0, 90.0, rect_path, |w, h| format!("M{} 0 V{} M{} 0 V{} M{} {} H{} M{} {} V{}", num(0.35 * w), num(h), num(0.65 * w), num(h), num(0.65 * w), num(0.5 * h), num(w), num(0.85 * w), num(0.5 * h), num(h)), [0.0, 0.0, 0.65, 0.0], true),
    Container => (Frame, 300.0, 200.0, rect_path, |w, h| format!("M0 {} H{}", num(0.15 * h), num(w)), [0.0, 0.15, 0.0, 0.0], true),
    ListBlock => (Frame, 200.0, 150.0, rect_path, |w, h| format!("M0 {} H{} M0 {} H{} M0 {} H{}", num(0.25 * h), num(w), num(0.5 * h), num(w), num(0.75 * h), num(w)), [0.0, 0.1, 0.0, 0.0], true),
    Grid => (Frame, 180.0, 120.0, rect_path, |w, h| format!("M{} 0 V{} M{} 0 V{} M0 {} H{} M0 {} H{}", num(w / 3.0), num(h), num(2.0 * w / 3.0), num(h), num(h / 3.0), num(w), num(2.0 * h / 3.0), num(w)), [0.0, 0.0, 0.0, 0.0], true),
}

#[cfg(test)]
impl ShapeKind {
    /// 顺序号（符号表下标；测试的断言信息用它指代形状）。
    pub fn index(self) -> usize {
        self as usize
    }
}

/// 给界面的符号目录：按分类分组，组内顺序同符号表。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SymbolGroup.ts")]
pub struct SymbolGroup {
    /// 分类标识：内置分类是 `basic` / `arrow` / `flowchart` / `callout` / `frame`，
    /// 符号包是 `pack/<包标识>`。
    pub category: String,
    /// 分类名：符号包给包名；内置分类是空串（界面按标识翻译）。
    pub name: String,
    pub symbols: Vec<SymbolSummary>,
}

/// 一个符号在目录里的条目。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SymbolSummary.ts")]
pub struct SymbolSummary {
    /// 符号标识：内置符号是形状名（`rectangle` …），符号包里的符号是 `包/符号`。
    pub id: String,
    /// 符号名：符号包里的符号给包里写的名字；内置符号是空串（界面按标识翻译）。
    pub name: String,
    /// 默认尺寸（pt）。
    pub width: f64,
    pub height: f64,
    /// 轮廓路径（默认尺寸下的局部坐标）：界面照它画缩略图。
    pub path: String,
    /// 细节线（分隔线、折角），坐标同上。
    pub details: String,
    /// 默认有没有填充（括号、大括号这类线形符号没有）。
    pub filled: bool,
}

/// 符号目录：全部内置符号按分类分组，分类顺序固定。
pub fn catalog() -> Vec<SymbolGroup> {
    const CATEGORIES: &[SymbolCategory] = &[
        SymbolCategory::Basic,
        SymbolCategory::Arrow,
        SymbolCategory::Flowchart,
        SymbolCategory::Callout,
        SymbolCategory::Frame,
    ];
    CATEGORIES
        .iter()
        .map(|category| SymbolGroup {
            category: category.id().to_string(),
            name: String::new(),
            symbols: ALL
                .iter()
                .filter(|def| def.category == *category)
                .map(|def| SymbolSummary {
                    id: def.kind.id().to_string(),
                    name: String::new(),
                    width: def.width,
                    height: def.height,
                    path: (def.outline)(def.width, def.height),
                    details: (def.details)(def.width, def.height),
                    filled: def.filled,
                })
                .collect(),
        })
        .collect()
}

impl ShapeKind {
    /// 形状的标识（同 serde 的名字，也是界面上的 i18n 键 `shape.<id>`）。
    pub fn id(self) -> &'static str {
        match self {
            ShapeKind::Rectangle => "rectangle",
            ShapeKind::Square => "square",
            ShapeKind::RoundedRectangle => "rounded_rectangle",
            ShapeKind::Ellipse => "ellipse",
            ShapeKind::Circle => "circle",
            ShapeKind::Diamond => "diamond",
            ShapeKind::Parallelogram => "parallelogram",
            ShapeKind::ParallelogramVertical => "parallelogram_vertical",
            ShapeKind::Trapezoid => "trapezoid",
            ShapeKind::Triangle => "triangle",
            ShapeKind::TriangleDown => "triangle_down",
            ShapeKind::RightTriangle => "right_triangle",
            ShapeKind::Pentagon => "pentagon",
            ShapeKind::Hexagon => "hexagon",
            ShapeKind::Heptagon => "heptagon",
            ShapeKind::Octagon => "octagon",
            ShapeKind::Cross => "cross",
            ShapeKind::Star4 => "star4",
            ShapeKind::Star5 => "star5",
            ShapeKind::Star6 => "star6",
            ShapeKind::Cloud => "cloud",
            ShapeKind::Cylinder => "cylinder",
            ShapeKind::Semicircle => "semicircle",
            ShapeKind::Sector => "sector",
            ShapeKind::ChamferedRectangle => "chamfered_rectangle",
            ShapeKind::Note => "note",
            ShapeKind::Drop => "drop",
            ShapeKind::Shield => "shield",
            ShapeKind::Flag => "flag",
            ShapeKind::ArrowRight => "arrow_right",
            ShapeKind::ArrowLeft => "arrow_left",
            ShapeKind::ArrowUp => "arrow_up",
            ShapeKind::ArrowDown => "arrow_down",
            ShapeKind::DoubleArrow => "double_arrow",
            ShapeKind::DoubleArrowVertical => "double_arrow_vertical",
            ShapeKind::ChevronRight => "chevron_right",
            ShapeKind::ChevronLeft => "chevron_left",
            ShapeKind::ChevronUp => "chevron_up",
            ShapeKind::ChevronDown => "chevron_down",
            ShapeKind::NotchedArrow => "notched_arrow",
            ShapeKind::StripedArrow => "striped_arrow",
            ShapeKind::BentArrow => "bent_arrow",
            ShapeKind::QuadArrow => "quad_arrow",
            ShapeKind::Process => "process",
            ShapeKind::Decision => "decision",
            ShapeKind::Terminator => "terminator",
            ShapeKind::Data => "data",
            ShapeKind::Document => "document",
            ShapeKind::MultiDocument => "multi_document",
            ShapeKind::PredefinedProcess => "predefined_process",
            ShapeKind::ManualInput => "manual_input",
            ShapeKind::StoredData => "stored_data",
            ShapeKind::Display => "display",
            ShapeKind::ManualOperation => "manual_operation",
            ShapeKind::Connector => "connector",
            ShapeKind::OffPageConnector => "off_page_connector",
            ShapeKind::Delay => "delay",
            ShapeKind::Merge => "merge",
            ShapeKind::Or => "or",
            ShapeKind::SummingJunction => "summing_junction",
            ShapeKind::Collate => "collate",
            ShapeKind::Card => "card",
            ShapeKind::PunchedTape => "punched_tape",
            ShapeKind::LoopLimit => "loop_limit",
            ShapeKind::Sort => "sort",
            ShapeKind::CalloutRectangle => "callout_rectangle",
            ShapeKind::CalloutRounded => "callout_rounded",
            ShapeKind::CalloutEllipse => "callout_ellipse",
            ShapeKind::CalloutWedge => "callout_wedge",
            ShapeKind::BracketLeft => "bracket_left",
            ShapeKind::BracketRight => "bracket_right",
            ShapeKind::BraceLeft => "brace_left",
            ShapeKind::BraceRight => "brace_right",
            ShapeKind::TitleBlock => "title_block",
            ShapeKind::Container => "container",
            ShapeKind::ListBlock => "list_block",
            ShapeKind::Grid => "grid",
        }
    }
}

/// 形状的轮廓路径（元素局部坐标）。渲染项的 `path` 就是它。
pub fn shape_path(geometry: impl Into<Geometry>, w: f64, h: f64) -> String {
    match geometry.into() {
        Geometry::Builtin(kind) => (kind.def().outline)(w, h),
        Geometry::Stencil(stencil) => stencil.paths(w, h).0,
    }
}

/// 形状的细节线（只描边、不填充）；没有细节线返回空串。
pub fn shape_details(geometry: impl Into<Geometry>, w: f64, h: f64) -> String {
    match geometry.into() {
        Geometry::Builtin(kind) => (kind.def().details)(w, h),
        Geometry::Stencil(stencil) => stencil.paths(w, h).1,
    }
}

/// 没有细节线。
fn no_details(_: f64, _: f64) -> String {
    String::new()
}

/// 把相对坐标（0–1，分别乘宽高）的点连成闭合多边形。
fn rel(w: f64, h: f64, points: &[(f64, f64)]) -> String {
    let mut d = String::new();
    for (index, (x, y)) in points.iter().enumerate() {
        d.push_str(if index == 0 { "M" } else { " L" });
        d.push_str(&num(x * w));
        d.push(' ');
        d.push_str(&num(y * h));
    }
    d.push_str(" Z");
    d
}

/// 正多边形：外接椭圆（宽高的一半）上等角取点，`start` 是第一个顶点的角度（度，-90 是正上方）。
fn regular(w: f64, h: f64, sides: usize, start: f64) -> String {
    let points: Vec<(f64, f64)> = (0..sides)
        .map(|index| {
            let radians = (start + 360.0 * index as f64 / sides as f64).to_radians();
            (0.5 + 0.5 * radians.cos(), 0.5 + 0.5 * radians.sin())
        })
        .collect();
    rel(w, h, &points)
}

/// 角星：外半径取短边的一半，内半径按 `inner` 比例，尖角朝上。
fn star(w: f64, h: f64, points: usize, inner: f64) -> String {
    let radius = w.min(h) / 2.0;
    let mut d = String::new();
    for index in 0..points * 2 {
        let radians = (-90.0 + 180.0 * index as f64 / points as f64).to_radians();
        let scale = if index % 2 == 0 { 1.0 } else { inner };
        d.push_str(if index == 0 { "M" } else { " L" });
        d.push_str(&num(w / 2.0 + radius * scale * radians.cos()));
        d.push(' ');
        d.push_str(&num(h / 2.0 + radius * scale * radians.sin()));
    }
    d.push_str(" Z");
    d
}

/// 云形：几个圆鼓鼓的贝塞尔弧 + 平底。
fn cloud_path(w: f64, h: f64) -> String {
    format!(
        "M{} {} C{} {} {} {} {} {} C{} {} {} {} {} {} C{} {} {} {} {} {} C{} {} {} {} {} {} L{} {} Z",
        num(0.19 * w),
        num(0.80 * h),
        num(-0.02 * w),
        num(0.72 * h),
        num(0.02 * w),
        num(0.42 * h),
        num(0.19 * w),
        num(0.44 * h),
        num(0.17 * w),
        num(0.16 * h),
        num(0.46 * w),
        num(0.12 * h),
        num(0.50 * w),
        num(0.30 * h),
        num(0.58 * w),
        num(0.02 * h),
        num(0.90 * w),
        num(0.08 * h),
        num(0.88 * w),
        num(0.40 * h),
        num(1.06 * w),
        num(0.48 * h),
        num(1.02 * w),
        num(0.82 * h),
        num(0.81 * w),
        num(0.80 * h),
        num(0.19 * w),
        num(0.80 * h),
    )
}

/// 圆柱：顶面是椭圆，底面向外鼓。顶面椭圆的下半圈是细节线。
fn cylinder_ry(w: f64, h: f64) -> f64 {
    0.2 * w.min(h)
}

fn cylinder_path(w: f64, h: f64) -> String {
    let ry = cylinder_ry(w, h);
    format!(
        "M0 {} V{} A{} {} 0 0 0 {} {} V{} A{} {} 0 0 0 0 {} Z",
        num(ry),
        num(h - ry),
        num(w / 2.0),
        num(ry),
        num(w),
        num(h - ry),
        num(ry),
        num(w / 2.0),
        num(ry),
        num(ry),
    )
}

fn cylinder_details(w: f64, h: f64) -> String {
    let ry = cylinder_ry(w, h);
    format!(
        "M0 {} A{} {} 0 0 0 {} {}",
        num(ry),
        num(w / 2.0),
        num(ry),
        num(w),
        num(ry)
    )
}

/// 块状箭头（向右）：箭杆高一半、箭头长 40%。
fn arrow_right(w: f64, h: f64) -> String {
    rel(
        w,
        h,
        &[
            (0.0, 0.25),
            (0.6, 0.25),
            (0.6, 0.0),
            (1.0, 0.5),
            (0.6, 1.0),
            (0.6, 0.75),
            (0.0, 0.75),
        ],
    )
}

fn arrow_left(w: f64, h: f64) -> String {
    path::emit(&path::mirror_x(&path::parse(&arrow_right(w, h)), w))
}

/// 向下的箭头：向右的箭头沿对角线转置（宽高对调，箭头尖落到下边）。
fn arrow_down(w: f64, h: f64) -> String {
    path::emit(&path::transpose(&path::parse(&arrow_right(h, w))))
}

fn arrow_up(w: f64, h: f64) -> String {
    path::emit(&path::mirror_y(&path::parse(&arrow_down(w, h)), h))
}

/// 双向箭头（上下）：横向双向箭头转置。
fn double_arrow_vertical(w: f64, h: f64) -> String {
    let horizontal = rel(
        h,
        w,
        &[
            (0.0, 0.5),
            (0.2, 0.0),
            (0.2, 0.25),
            (0.8, 0.25),
            (0.8, 0.0),
            (1.0, 0.5),
            (0.8, 1.0),
            (0.8, 0.75),
            (0.2, 0.75),
            (0.2, 1.0),
        ],
    );
    path::emit(&path::transpose(&path::parse(&horizontal)))
}

fn chevron_right_path(w: f64, h: f64) -> String {
    rel(
        w,
        h,
        &[
            (0.0, 0.0),
            (0.4, 0.0),
            (1.0, 0.5),
            (0.4, 1.0),
            (0.0, 1.0),
            (0.6, 0.5),
        ],
    )
}

fn chevron_left(w: f64, h: f64) -> String {
    path::emit(&path::mirror_x(&path::parse(&chevron_right_path(w, h)), w))
}

fn chevron_down(w: f64, h: f64) -> String {
    path::emit(&path::transpose(&path::parse(&chevron_right_path(h, w))))
}

fn chevron_up(w: f64, h: f64) -> String {
    path::emit(&path::mirror_y(&path::parse(&chevron_down(w, h)), h))
}

/// 四向箭头：中间一个小方块，四面各一个箭头（外接框按 8 等分画）。
fn quad_arrow(w: f64, h: f64) -> String {
    // 外接框按 8 等分画，这里把等分数换算成 0–1 的比例
    let points: Vec<(f64, f64)> = QUAD_ARROW_EIGHTHS
        .iter()
        .map(|(x, y)| (x / 8.0, y / 8.0))
        .collect();
    rel(w, h, &points)
}

const QUAD_ARROW_EIGHTHS: [(f64, f64); 20] = [
    (3.0, 2.0),
    (2.0, 2.0),
    (4.0, 0.0),
    (6.0, 2.0),
    (5.0, 2.0),
    (5.0, 3.0),
    (6.0, 3.0),
    (8.0, 4.0),
    (6.0, 5.0),
    (5.0, 5.0),
    (5.0, 6.0),
    (6.0, 6.0),
    (4.0, 8.0),
    (2.0, 6.0),
    (3.0, 6.0),
    (3.0, 5.0),
    (2.0, 5.0),
    (0.0, 4.0),
    (2.0, 3.0),
    (3.0, 3.0),
];

/// 整理（蝴蝶结竖放）：上下两个三角形在中心相遇，左右留出缺口。
fn collate_path(w: f64, h: f64) -> String {
    rel(
        w,
        h,
        &[
            (0.0, 0.0),
            (1.0, 0.0),
            (0.5, 0.5),
            (1.0, 1.0),
            (0.0, 1.0),
            (0.5, 0.5),
        ],
    )
}

/// 穿孔纸带：上下两条波浪边。
fn punched_tape_path(w: f64, h: f64) -> String {
    format!(
        "M0 {} C{} 0 {} 0 {} {} C{} {} {} {} {} {} V{} C{} {} {} {} {} {} C{} {} {} {} 0 {} Z",
        num(0.15 * h),
        num(0.17 * w),
        num(0.33 * w),
        num(0.5 * w),
        num(0.15 * h),
        num(0.67 * w),
        num(0.3 * h),
        num(0.83 * w),
        num(0.3 * h),
        num(w),
        num(0.15 * h),
        num(0.85 * h),
        num(0.83 * w),
        num(h),
        num(0.67 * w),
        num(h),
        num(0.5 * w),
        num(0.85 * h),
        num(0.33 * w),
        num(0.7 * h),
        num(0.17 * w),
        num(0.7 * h),
        num(0.85 * h),
    )
}

/// 圆角矩形标注气泡（尾巴在左下）。
fn callout_rounded_path(w: f64, h: f64) -> String {
    let r = 0.15 * h;
    format!(
        "M{} 0 H{} A{} {} 0 0 1 {} {} V{} A{} {} 0 0 1 {} {} H{} L{} {} L{} {} H{} A{} {} 0 0 1 0 {} V{} A{} {} 0 0 1 {} 0 Z",
        num(r),
        num(w - r),
        num(r),
        num(r),
        num(w),
        num(r),
        num(0.7 * h - r),
        num(r),
        num(r),
        num(w - r),
        num(0.7 * h),
        num(0.3 * w),
        num(0.1 * w),
        num(h),
        num(0.16 * w),
        num(0.7 * h),
        num(r),
        num(r),
        num(r),
        num(0.7 * h - r),
        num(r),
        num(r),
        num(r),
        num(r),
    )
}

/// 椭圆标注气泡：椭圆占上方 80%，尾巴指向左下（两个落点都在椭圆上）。
fn callout_ellipse_path(w: f64, h: f64) -> String {
    format!(
        "M{} {} L{} {} A{} {} 0 1 1 {} {} Z",
        num(0.15 * w),
        num(h),
        num(0.3 * w),
        num(0.7666 * h),
        num(0.5 * w),
        num(0.4 * h),
        num(0.45 * w),
        num(0.798 * h),
    )
}

/// 方括号与大括号（线形符号，路径不闭合）。
fn bracket_left(w: f64, h: f64) -> String {
    format!("M{} 0 H0 V{} H{}", num(w), num(h), num(w))
}

fn bracket_right(w: f64, h: f64) -> String {
    path::emit(&path::mirror_x(&path::parse(&bracket_left(w, h)), w))
}

fn brace_left(w: f64, h: f64) -> String {
    format!(
        "M{} 0 C{} 0 {} {} {} {} C0 {} 0 {} 0 {} C0 {} 0 {} {} {} C{} {} {} {} {} {}",
        num(w),
        num(0.4 * w),
        num(0.4 * w),
        num(0.25 * h),
        num(0.2 * w),
        num(0.25 * h),
        num(0.25 * h),
        num(0.4 * h),
        num(0.5 * h),
        num(0.6 * h),
        num(0.75 * h),
        num(0.2 * w),
        num(0.75 * h),
        num(0.4 * w),
        num(0.75 * h),
        num(0.4 * w),
        num(h),
        num(w),
        num(h),
    )
}

fn brace_right(w: f64, h: f64) -> String {
    path::emit(&path::mirror_x(&path::parse(&brace_left(w, h)), w))
}

pub fn rect_path(w: f64, h: f64) -> String {
    format!("M0 0 H{} V{} H0 Z", num(w), num(h))
}

pub fn round_rect_path(w: f64, h: f64, radius: f64) -> String {
    // 半径最多到短边的一半，否则四个角会重叠、路径自交。
    let r = radius.min(w / 2.0).min(h / 2.0).max(0.0);
    let (wr, hr) = (w - r, h - r);
    format!(
        "M{r} 0 H{wr} A{r} {r} 0 0 1 {w} {r} V{hr} A{r} {r} 0 0 1 {wr} {h} \
         H{r} A{r} {r} 0 0 1 0 {hr} V{r} A{r} {r} 0 0 1 {r} 0 Z",
        r = num(r),
        wr = num(wr),
        w = num(w),
        hr = num(hr),
        h = num(h),
    )
}

pub fn ellipse_path(w: f64, h: f64) -> String {
    let (rx, ry) = (w / 2.0, h / 2.0);
    format!(
        "M{} 0 A{} {} 0 1 1 {} {} A{} {} 0 1 1 {} 0 Z",
        num(rx),
        num(rx),
        num(ry),
        num(rx),
        num(h),
        num(rx),
        num(ry),
        num(rx)
    )
}

pub fn diamond_path(w: f64, h: f64) -> String {
    let (cx, cy) = (w / 2.0, h / 2.0);
    format!(
        "M{} 0 L{} {} L{} {} L0 {} Z",
        num(cx),
        num(w),
        num(cy),
        num(cx),
        num(h),
        num(cy)
    )
}

/// 数字格式化：最多保留 3 位小数并去掉尾零，保证路径字符串稳定（便于测试与 diff）。
pub(crate) fn num(v: f64) -> String {
    let s = format!("{v:.3}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" {
        "0".to_string()
    } else {
        s.to_string()
    }
}

// ---------------------------------------------------------------------------
// 几何：轮廓展平、周界与文字区
// ---------------------------------------------------------------------------

/// 把路径展平成多边形（每个子路径一个，首尾隐式相连）。命中判定与周界求交用它。
pub fn outline_points(geometry: impl Into<Geometry>, width: f64, height: f64) -> Vec<Vec<Point>> {
    path::flatten(&path::parse(&shape_path(geometry, width, height)))
}

/// 从 `origin`（元素局部坐标）沿 `direction` 方向的射线与轮廓的交点（局部坐标）。
/// 射线没有打到轮廓（起点在轮廓外）时取轮廓上离起点最近的点；方向为零向量按向上处理。
pub fn outline_hit(
    geometry: impl Into<Geometry>,
    width: f64,
    height: f64,
    origin: Point,
    direction: Point,
) -> Point {
    let geometry = geometry.into();
    let direction = if direction == Point::ZERO {
        Point::new(0.0, -1.0)
    } else {
        direction
    };
    let mut nearest: Option<Point> = None;
    let mut nearest_distance = f64::MAX;
    for polygon in outline_points(geometry.clone(), width, height) {
        for index in 0..polygon.len() {
            let from = polygon[index];
            let to = polygon[(index + 1) % polygon.len()];
            // 射线 origin + t·direction 与线段 from + u·(to − from) 的交点：解二元一次方程组
            let segment = to.sub(from);
            let denominator = direction.cross(segment);
            if denominator.abs() <= 1e-12 {
                continue;
            }
            let offset = from.sub(origin);
            let t = offset.cross(segment) / denominator;
            let u = offset.cross(direction) / denominator;
            if t >= 0.0 && (0.0..=1.0).contains(&u) && t < nearest_distance {
                nearest_distance = t;
                nearest = Some(origin.add(direction.scale(t)));
            }
        }
    }
    match nearest {
        Some(point) => point,
        None => closest_vertex(geometry, width, height, origin),
    }
}

/// 轮廓上离 `point` 最近的顶点（局部坐标）。
fn closest_vertex(geometry: Geometry, width: f64, height: f64, point: Point) -> Point {
    let mut best = Point::new(width / 2.0, 0.0);
    let mut best_distance = f64::MAX;
    for vertex in outline_points(geometry, width, height)
        .into_iter()
        .flatten()
    {
        let distance = vertex.dist(point);
        if distance < best_distance {
            best_distance = distance;
            best = vertex;
        }
    }
    best
}

/// 文字区（元素局部坐标的矩形 x、y、宽、高）：元素框按形状的文字区内缩后的区域，不含内边距
/// （排版时再留）。
pub fn text_rect(geometry: impl Into<Geometry>, width: f64, height: f64) -> (f64, f64, f64, f64) {
    let geometry = geometry.into();
    // 符号包里的符号不知道哪里留得住文字：四周各让出一成
    let [left, top, right, bottom] = match geometry {
        Geometry::Builtin(kind) => kind.def().text_inset,
        Geometry::Stencil(_) => [0.1, 0.1, 0.1, 0.1],
    };
    let (x, y) = (left * width, top * height);
    (
        x,
        y,
        (width - right * width - x).max(0.0),
        (height - bottom * height - y).max(0.0),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rect_path_corners() {
        assert_eq!(rect_path(100.0, 22.0), "M0 0 H100 V22 H0 Z");
    }

    #[test]
    fn round_rect_clamps_radius_to_half_of_short_side() {
        // 高 10 → 半径被压到 5：只按宽钳制的话，半径 16 会让路径越出元素框（出现负坐标）
        let d = round_rect_path(40.0, 10.0, 16.0);
        assert_eq!(
            d,
            "M5 0 H35 A5 5 0 0 1 40 5 V5 A5 5 0 0 1 35 10 H5 A5 5 0 0 1 0 5 V5 A5 5 0 0 1 5 0 Z"
        );
        // 窄而高同理，按宽钳制
        assert!(round_rect_path(10.0, 40.0, 16.0).contains("A5 5 "));
        // 两边都够长时保留原半径
        assert!(round_rect_path(40.0, 40.0, 16.0).contains("A16 16 "));
        // 退化为直角
        assert!(round_rect_path(40.0, 10.0, 0.0).contains("A0 0 "));
        assert!(round_rect_path(40.0, 10.0, -3.0).contains("A0 0 "));
    }

    #[test]
    fn ellipse_path_uses_two_arcs_through_centers() {
        assert_eq!(
            ellipse_path(100.0, 50.0),
            "M50 0 A50 25 0 1 1 50 50 A50 25 0 1 1 50 0 Z"
        );
    }

    #[test]
    fn diamond_path_hits_side_midpoints() {
        assert_eq!(diamond_path(100.0, 50.0), "M50 0 L100 25 L50 50 L0 25 Z");
    }

    #[test]
    fn numbers_are_trimmed_and_never_negative_zero() {
        assert_eq!(num(1.0), "1");
        assert_eq!(num(0.5), "0.5");
        assert_eq!(num(1.23456), "1.235");
        assert_eq!(num(-0.0001), "0");
    }

    #[test]
    fn every_builtin_shape_produces_a_path() {
        for kind in ShapeKind::ALL_KINDS {
            assert!(!shape_path(*kind, 100.0, 22.0).is_empty());
        }
    }

    #[test]
    fn table_matches_the_enum_one_to_one() {
        assert_eq!(ShapeKind::ALL_KINDS.len(), ALL.len());
        for (index, def) in ALL.iter().enumerate() {
            assert_eq!(def.kind as usize, index, "表的下标要等于枚举判别值");
            assert_eq!(ShapeKind::ALL_KINDS[index], def.kind);
            assert_eq!(def.kind.def().kind, def.kind);
            assert!(
                def.width >= 1.0 && def.height >= 1.0,
                "{} 的默认尺寸",
                def.kind.index()
            );
        }
    }

    #[test]
    fn every_symbol_renders_a_closed_outline_inside_its_box() {
        for def in ALL {
            let outline = (def.outline)(def.width, def.height);
            assert!(!outline.is_empty(), "{} 没有轮廓", def.kind.index());
            let polygons = path::flatten(&path::parse(&outline));
            assert!(
                !polygons.is_empty(),
                "{} 的轮廓解析不出来：{outline}",
                def.kind.index()
            );
            for polygon in &polygons {
                assert!(polygon.len() >= 2, "{} 的子路径太短", def.kind.index());
                for point in polygon {
                    assert!(
                        point.x >= -0.01
                            && point.x <= def.width + 0.01
                            && point.y >= -0.01
                            && point.y <= def.height + 0.01,
                        "{} 的轮廓越出元素框：{:?}（框 {}×{}）",
                        def.kind.index(),
                        point,
                        def.width,
                        def.height
                    );
                }
            }
            // 细节线要么没有，要么解析得出且同样落在框内
            let details = (def.details)(def.width, def.height);
            if !details.is_empty() {
                for point in path::flatten(&path::parse(&details)).into_iter().flatten() {
                    assert!(
                        point.x >= -0.01
                            && point.x <= def.width + 0.01
                            && point.y >= -0.01
                            && point.y <= def.height + 0.01,
                        "{} 的细节线越出元素框：{:?}",
                        def.kind.index(),
                        point
                    );
                }
            }
        }
    }

    #[test]
    fn catalog_groups_every_symbol_once_in_a_known_category() {
        // 只看内置分组：同一进程里别的测试可能往全局符号库装了符号包
        let groups: Vec<SymbolGroup> = catalog()
            .into_iter()
            .filter(|group| !group.category.starts_with("pack/"))
            .collect();
        let total: usize = groups.iter().map(|group| group.symbols.len()).sum();
        assert_eq!(total, ALL.len());
        for group in &groups {
            assert!(!group.symbols.is_empty());
            assert!(group.name.is_empty(), "内置分类的名字由界面翻译");
            for symbol in &group.symbols {
                let def = ALL
                    .iter()
                    .find(|def| def.kind.id() == symbol.id)
                    .expect("目录里的每个内置符号都在符号表里");
                assert_eq!(def.category.id(), group.category);
                assert_eq!(
                    (symbol.width, symbol.height),
                    (def.width, def.height),
                    "目录里的默认尺寸要与符号表一致"
                );
                assert_eq!(symbol.filled, def.filled);
                assert!(symbol.name.is_empty());
            }
        }
        let basic = &groups[0];
        assert_eq!(basic.category, "basic");
        assert_eq!(basic.symbols[0].id, ShapeKind::Rectangle.id());
        assert!(basic.symbols[0].details.is_empty());
    }

    #[test]
    fn mirrored_and_transposed_variants_fill_the_same_box() {
        // 向左的箭头是向右的箭头左右镜像
        let right = path::parse(&shape_path(ShapeKind::ArrowRight, 120.0, 60.0));
        let left = path::parse(&shape_path(ShapeKind::ArrowLeft, 120.0, 60.0));
        assert_eq!(left, path::mirror_x(&right, 120.0));
        // 向下的箭头是向右的箭头转置（宽高对调，箭头尖落到下边）；向上的是它再上下镜像
        let down = path::parse(&shape_path(ShapeKind::ArrowDown, 60.0, 120.0));
        assert_eq!(down, path::transpose(&right));
        let up = path::parse(&shape_path(ShapeKind::ArrowUp, 60.0, 120.0));
        assert_eq!(up, path::mirror_y(&down, 120.0));
        // 镜像后轮廓仍落在同一个框里，尖角指向正确的那条边
        let tip_of = |shape: ShapeKind, predicate: &dyn Fn(f64) -> bool| {
            outline_points(shape, 60.0, 120.0)[0]
                .iter()
                .find(|point| predicate(point.y))
                .copied()
                .expect("找到箭头尖")
        };
        let down_tip = tip_of(ShapeKind::ArrowDown, &|y| (y - 120.0).abs() < 1e-9);
        assert!((down_tip.x - 30.0).abs() < 1e-9);
        let up_tip = tip_of(ShapeKind::ArrowUp, &|y| y.abs() < 1e-9);
        assert!((up_tip.x - 30.0).abs() < 1e-9);
        let left = outline_points(ShapeKind::ArrowLeft, 120.0, 60.0);
        let left_tip = left[0]
            .iter()
            .find(|point| point.x.abs() < 1e-9)
            .expect("向左箭头的尖在左边");
        assert!((left_tip.y - 30.0).abs() < 1e-9);
    }

    #[test]
    fn outline_hit_lands_on_the_outline_in_each_direction() {
        let center = Point::new(60.0, 40.0);
        let hit = |origin: Point, direction: Point| {
            outline_hit(ShapeKind::Triangle, 120.0, 80.0, origin, direction)
        };
        // 三角形：上顶点、右下角、底边中点与左边中点
        let top = hit(center, Point::new(0.0, -1.0));
        assert!(
            (top.x - 60.0).abs() < 0.5 && (top.y - 0.0).abs() < 0.5,
            "{top:?}"
        );
        let right = hit(center, Point::new(1.0, 0.0));
        assert!(
            (right.x - 90.0).abs() < 0.5 && (right.y - 40.0).abs() < 0.5,
            "{right:?}"
        );
        let bottom = hit(center, Point::new(0.0, 1.0));
        assert!(
            (bottom.x - 60.0).abs() < 0.5 && (bottom.y - 80.0).abs() < 0.5,
            "{bottom:?}"
        );
        let left = hit(center, Point::new(-1.0, 0.0));
        assert!(
            (left.x - 30.0).abs() < 0.5 && (left.y - 40.0).abs() < 0.5,
            "{left:?}"
        );
        // 零向量按向上处理
        assert_eq!(hit(center, Point::ZERO), top);
        // 起点在轮廓外但射线打得到：交点照样落在轮廓上（这里打在左边那条斜边上）
        let outside = hit(Point::new(-50.0, -50.0), Point::new(1.0, 1.0));
        assert!((outside.x - outside.y).abs() < 1e-9, "{outside:?}");
        // 背对着轮廓打（永远打不到）：取轮廓上最近的顶点
        let away = hit(Point::new(-50.0, -50.0), Point::new(-1.0, -1.0));
        assert!(
            (away.x - 60.0).abs() < 0.5 && (away.y - 0.0).abs() < 0.5,
            "{away:?}"
        );
    }

    #[test]
    fn text_rect_shrinks_to_where_text_fits() {
        // 矩形：整框
        assert_eq!(
            text_rect(ShapeKind::Rectangle, 120.0, 80.0),
            (0.0, 0.0, 120.0, 80.0)
        );
        // 菱形：四边各收 1/4
        assert_eq!(
            text_rect(ShapeKind::Diamond, 120.0, 80.0),
            (30.0, 20.0, 60.0, 40.0)
        );
        // 向右的箭头：文字只在箭杆里
        assert_eq!(
            text_rect(ShapeKind::ArrowRight, 120.0, 60.0),
            (6.0, 15.0, 66.0, 30.0)
        );
        // 标注气泡：尾巴那一侧留得多
        assert_eq!(
            text_rect(ShapeKind::CalloutRectangle, 140.0, 100.0),
            (7.0, 5.0, 126.0, 63.0)
        );
    }

    #[test]
    fn line_symbols_are_unfilled_by_default() {
        assert!(!ShapeKind::BracketLeft.def().filled);
        assert!(!ShapeKind::BraceRight.def().filled);
        assert!(ShapeKind::Rectangle.def().filled);
    }
}
