//! 内置符号（形状）表：每一种形状的分类、默认尺寸、轮廓路径、细节线与文字区。
//!
//! 坐标是元素局部坐标：左上角为原点，宽 `w` 高 `h`；元素的位置与旋转由渲染项的
//! transform 负责，路径本身不含位移。轮廓一律写成 SVG 路径（单一事实来源）：渲染直接用
//! 路径串，命中判定、周界求交、连接点、文字区靠 [`path::flatten_subpaths`] 把它展平成
//! 带闭合标记的折线再推导（入口见 [`Geometry`]：没翻转的用它的方法与 [`outline_hit`] /
//! [`text_rect`]，带翻转标记的用 [`Geometry::flipped`] 得到的 [`Flipped`] 视图）；
//! 左右 / 上下的镜像变体靠改写命令得到。全部是自绘的基础图形与标准符号，不取自任何产品。

pub mod path;

/// 容器的标题带占外框高度的比例。
pub const HEADER_RATIO: f64 = 0.15;

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::geom::hit::winding_number;
use super::geom::{Bounds, Point};
use super::model::ShapeElement;
use super::stencil::{StencilDef, StencilPort};

pub use path::Subpath;

/// 圆角矩形在默认尺寸（160×100）下的圆角半径（pt），与参考软件默认的圆角矩形一致。
/// 它只是默认尺寸下的值：任意尺寸下的半径按短边成比例，用 [`Geometry::corner_radius`] 取。
pub const DEFAULT_CORNER_RADIUS: f64 = 16.0;
/// 圆角半径占短边的比例：默认矩形高 100、半径 16。
pub const CORNER_RADIUS_RATIO: f64 = DEFAULT_CORNER_RADIUS / 100.0;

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
    QuarterArc,
    Spiral,
    NetworkSwitch,
    NetworkRouter,
    ServerRack,
    WirelessAp,
    Workstation,
    Firewall,
    OrgPosition,
    OrgCard,
    OrgPortrait,
    OrgTeam,
    BpmnExclusive,
    BpmnParallel,
    BpmnUser,
    BpmnService,
    BpmnIntermediate,
    LoadBalancer,
    StorageArray,
    MessageQueue,
    ApiGateway,
    IdentityService,
    CacheService,
    BpmnStart,
    BpmnEnd,
    VpnGateway,
    DnsServer,
    IntrusionSensor,
    OpticalTerminal,
    RadioTower,
    EdgeNode,
    CloudVm,
    ObjectStorage,
    CloudFunction,
    ContainerCluster,
    ContentDelivery,
    ManagedDatabase,
    UmlActor,
    UmlUseCase,
    UmlComponent,
    UmlPackage,
    UmlNode,
    UmlState,
    LogicAnd,
    LogicNand,
    LogicOr,
    LogicNor,
    LogicXor,
    LogicXnor,
    LogicBuffer,
    LogicNot,
    LogicMux,
    LogicDemux,
    LogicDff,
    LogicAdder,
    ErEntity,
    ErWeakEntity,
    ErRelationship,
    ErIdentifying,
    ErAttribute,
    ErKey,
    ErMultivalued,
    ErTable,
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
    Equipment,
    Organization,
    CloudServices,
    Uml,
    DigitalLogic,
    EntityRelationship,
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
            SymbolCategory::Equipment => "equipment",
            SymbolCategory::Organization => "organization",
            SymbolCategory::CloudServices => "cloud_services",
            SymbolCategory::DigitalLogic => "digital_logic",
            SymbolCategory::EntityRelationship => "entity_relationship",
            SymbolCategory::Uml => "uml",
        }
    }
}

/// 图形的几何来源：内置符号，或符号包里的符号。凡是按形状取轮廓的函数都收它。
#[derive(Debug, Clone)]
pub enum Geometry {
    Builtin(ShapeKind),
    Rounded(Box<Geometry>, f64),
    Path(Arc<str>),
    /// 符号包里的符号，连同它在包里声明的连接点（单位框；没声明是空表）。连接点跟着符号走，
    /// 取轮廓与取连接点是同一次查库，端口解析不用再按 `包/符号` 回查。
    Stencil(Arc<StencilDef>, Arc<[StencilPort]>),
}

impl From<ShapeKind> for Geometry {
    fn from(kind: ShapeKind) -> Self {
        Self::Builtin(kind)
    }
}

impl From<Arc<StencilDef>> for Geometry {
    /// 没带连接点声明的符号（测试与装载器内部用）；元素上的符号走 [`Geometry::of`]。
    fn from(stencil: Arc<StencilDef>) -> Self {
        Self::Stencil(stencil, Arc::from(Vec::new()))
    }
}

/// 引脚顺序也是文档中固定端口的编号。左侧输入、右侧输出、下方控制。
fn builtin_pins(kind: ShapeKind) -> &'static [StencilPort] {
    use std::sync::LazyLock;
    fn pin(x: f64, y: f64, name: &str) -> StencilPort {
        StencilPort {
            x,
            y,
            name: name.into(),
            perimeter: false,
            dx: 0.,
            dy: 0.,
        }
    }
    match kind {
        ShapeKind::LogicAnd
        | ShapeKind::LogicNand
        | ShapeKind::LogicOr
        | ShapeKind::LogicNor
        | ShapeKind::LogicXor
        | ShapeKind::LogicXnor => {
            static PINS: LazyLock<Vec<StencilPort>> = LazyLock::new(|| {
                vec![pin(0.0, 0.25, "A"), pin(0.0, 0.75, "B"), pin(1.0, 0.5, "Y")]
            });
            &PINS
        }
        ShapeKind::LogicBuffer | ShapeKind::LogicNot => {
            static PINS: LazyLock<Vec<StencilPort>> =
                LazyLock::new(|| vec![pin(0.0, 0.5, "A"), pin(1.0, 0.5, "Y")]);
            &PINS
        }
        ShapeKind::LogicMux => {
            static PINS: LazyLock<Vec<StencilPort>> = LazyLock::new(|| {
                vec![
                    pin(0.0, 0.25, "D0"),
                    pin(0.0, 0.75, "D1"),
                    pin(1.0, 0.5, "Y"),
                    pin(0.5, 1.0, "S"),
                ]
            });
            &PINS
        }
        ShapeKind::LogicDemux => {
            static PINS: LazyLock<Vec<StencilPort>> = LazyLock::new(|| {
                vec![
                    pin(0.0, 0.5, "D"),
                    pin(1.0, 0.25, "Y0"),
                    pin(1.0, 0.75, "Y1"),
                    pin(0.5, 1.0, "S"),
                ]
            });
            &PINS
        }
        ShapeKind::LogicDff => {
            static PINS: LazyLock<Vec<StencilPort>> = LazyLock::new(|| {
                vec![
                    pin(0.0, 0.25, "D"),
                    pin(0.0, 0.75, "CLK"),
                    pin(1.0, 0.25, "Q"),
                    pin(1.0, 0.75, "/Q"),
                ]
            });
            &PINS
        }
        ShapeKind::LogicAdder => {
            static PINS: LazyLock<Vec<StencilPort>> = LazyLock::new(|| {
                vec![
                    pin(0.0, 0.25, "A"),
                    pin(0.0, 0.75, "B"),
                    pin(1.0, 0.25, "Σ"),
                    pin(1.0, 0.75, "Co"),
                    pin(0.5, 1.0, "Ci"),
                ]
            });
            &PINS
        }
        ShapeKind::ErTable => {
            static PINS: LazyLock<Vec<StencilPort>> = LazyLock::new(|| {
                vec![
                    pin(0.0, 0.375, "PK"),
                    pin(0.0, 0.625, "FK"),
                    pin(0.0, 0.875, "Row"),
                    pin(1.0, 0.375, "PK"),
                    pin(1.0, 0.625, "FK"),
                    pin(1.0, 0.875, "Row"),
                ]
            });
            &PINS
        }
        _ => &[],
    }
}

impl Geometry {
    pub fn supports_photo(&self) -> bool {
        matches!(
            self.builtin(),
            Some(ShapeKind::OrgCard | ShapeKind::OrgPortrait)
        )
    }

    /// 照片与外框一起变换，局部位置取符号表中预留的非文字区域。
    pub fn photo_slot(
        &self,
        w: f64,
        h: f64,
        photo: &super::org::CardPhoto,
    ) -> Option<(Bounds, String)> {
        if !self.supports_photo() || photo.width == 0 || photo.height == 0 {
            return None;
        }
        let [left, top, ..] = self.builtin()?.def().text_inset;
        let (width, height, divider) = if left > 0.0 {
            (left * w, h, format!("M{} 0 V{}", num(left * w), num(h)))
        } else {
            (w, top * h, format!("M0 {} H{}", num(top * h), num(w)))
        };
        let (pw, ph) = (f64::from(photo.width), f64::from(photo.height));
        let scale = (width / pw).min(height / ph) * 0.90;
        let (x, y) = (pw * scale, ph * scale);
        Some((
            Bounds::from_rect((width - x) / 2., (height - y) / 2., x, y),
            divider,
        ))
    }

    /// 元素的几何来源：元素引用的符号包符号（已装载）优先，连同它声明的连接点；装载不到时
    /// 退回内置的 `shape`（按替身画，内容不丢）。没引用符号包的元素就是它自己的 `shape`。
    pub fn of(shape: &ShapeElement) -> Self {
        let source = Self::original(shape);
        match shape.style.stroke.corner_radius {
            Some(r) if r.is_finite() && r > 0. => Self::Rounded(Box::new(source), r),
            _ => source,
        }
    }

    pub(crate) fn analytic_kind(&self) -> Option<ShapeKind> {
        if matches!(self, Self::Rounded(..)) {
            None
        } else {
            self.builtin()
        }
    }

    pub(super) fn original(shape: &ShapeElement) -> Self {
        if let Some(path) = &shape.outline {
            return Self::Path(Arc::from(path.as_ref()));
        }
        if let Some(plan) = shape.floor.as_deref() {
            return Self::from(Arc::new(
                plan.current(shape.base.width, shape.base.height).geometry(),
            ));
        }
        match shape
            .stencil
            .as_deref()
            .and_then(super::stencil::lookup_with_ports)
        {
            Some((stencil, ports)) => Self::Stencil(stencil, ports),
            None => Self::Builtin(shape.shape),
        }
    }

    pub(crate) fn builtin(&self) -> Option<ShapeKind> {
        match self {
            Self::Rounded(source, _) => source.builtin(),
            Self::Builtin(kind) => Some(*kind),
            Self::Stencil(_, _) | Self::Path(_) => None,
        }
    }

    /// 内置引脚或符号包声明的连接点（单位框）。
    pub fn declared_ports(&self) -> &[StencilPort] {
        match self {
            Self::Rounded(source, _) => source.declared_ports(),
            Self::Builtin(kind) => builtin_pins(*kind),
            Self::Path(_) => &[],
            Self::Stencil(_, ports) => ports,
        }
    }

    /// 声明的连接点换算到元素局部坐标（左上角为原点，没算镜像与旋转）；没声明返回空表。
    pub fn declared_port_points(&self, width: f64, height: f64) -> Vec<Point> {
        match self {
            Self::Builtin(_) => self
                .declared_ports()
                .iter()
                .map(|p| Point::new(p.x * width, p.y * height))
                .collect(),
            Self::Rounded(source, _) => source.declared_port_points(width, height),
            Self::Path(_) => Vec::new(),
            Self::Stencil(stencil, ports) => stencil
                .port_points(ports, width, height)
                .into_iter()
                .map(|port| port.point)
                .collect(),
        }
    }

    /// 圆角半径（pt）：圆角矩形按短边成比例（不超过短边的一半，小图形不会糊成胶囊、
    /// 大图形不会方得像直角）；终止框本来就是胶囊，取短边的一半；其余形状没有圆角，为 0。
    /// 命中、周界投影、画轮廓都用它，三处才对得上。
    pub fn corner_radius(&self, width: f64, height: f64) -> f64 {
        let short = width.min(height);
        if !short.is_finite() || short <= 0.0 {
            return 0.0;
        }
        if let Self::Rounded(_, r) = self {
            return r.min(short / 2.);
        }
        match self.builtin() {
            Some(ShapeKind::RoundedRectangle) => (short * CORNER_RADIUS_RATIO).min(short / 2.0),
            Some(ShapeKind::Terminator) => short / 2.0,
            _ => 0.0,
        }
    }

    /// 视觉框：图形在元素框里实际占的那块（元素局部坐标的 x、y、宽、高）。
    ///
    /// 大多数符号铺满元素框，视觉框就是元素框；等比（固定宽高比）的符号被放进不等比的框时
    /// 按比例缩小后居中，视觉框是居中的那一块；星形、正多边形、云形这类画不满框的符号，
    /// 视觉框是画出来的轮廓与细节线的外接框。文字区、连接点的回退、命中都以它为准，
    /// 文字与连接点才不会跑到图形外面。宽高不是有限的正数时（画不出图形）按元素框算。
    pub fn visual_box(&self, width: f64, height: f64) -> (f64, f64, f64, f64) {
        visual_box_of(
            &outline_subpaths(self.clone(), width, height),
            &detail_subpaths(self.clone(), width, height),
            width,
            height,
        )
    }

    /// 按元素的翻转标记镜像之后的几何视图（[`Flipped`]）：坐标是图形实际画出来的位置
    /// （元素局部坐标）。轮廓、细节线、文字区、命中、连接点一律从它取，镜像了轮廓，
    /// 其余各项跟着一起镜像——不对称的符号翻转后文字区与连接点才不会留在原来那一侧。
    pub fn flipped(&self, flip_h: bool, flip_v: bool) -> Flipped {
        Flipped {
            geometry: self.clone(),
            flip_h,
            flip_v,
        }
    }
}

/// 图形按翻转标记镜像之后的几何视图，由 [`Geometry::flipped`] 得到。坐标一律是「显示坐标」：
/// 元素局部坐标里图形实际画出来的位置（界面画路径时套的镜像变换已经算进去）。
///
/// 方法都收元素宽高。内部在路径坐标里推导（路径串就是那样写的），再把结果镜像过来，
/// 所以各项与画出来的轮廓严格一致。
#[derive(Debug, Clone)]
pub struct Flipped {
    geometry: Geometry,
    flip_h: bool,
    flip_v: bool,
}

impl Flipped {
    /// 没翻转的几何来源。
    pub fn geometry(&self) -> &Geometry {
        &self.geometry
    }

    /// 路径坐标 → 显示坐标；它是对合，显示坐标 → 路径坐标也用它。
    pub fn map(&self, width: f64, height: f64, point: Point) -> Point {
        Point::new(
            if self.flip_h {
                width - point.x
            } else {
                point.x
            },
            if self.flip_v {
                height - point.y
            } else {
                point.y
            },
        )
    }

    /// 方向向量的镜像（长度不变）。
    fn map_vector(&self, vector: Point) -> Point {
        Point::new(
            if self.flip_h { -vector.x } else { vector.x },
            if self.flip_v { -vector.y } else { vector.y },
        )
    }

    /// 元素框的一段区间（x 或 y）：镜像后挪到另一侧。
    fn map_span(&self, size: f64, flipped: bool, start: f64, length: f64) -> (f64, f64) {
        if flipped {
            (size - start - length, length)
        } else {
            (start, length)
        }
    }

    /// 视觉框（显示坐标）：图形实际占的那块，翻转后挪到镜像过去的那一侧。
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "选区框 / 手柄改按视觉框画时由 geom::handles 接入")
    )]
    pub fn visual_box(&self, width: f64, height: f64) -> (f64, f64, f64, f64) {
        let (x, y, w, h) = self.geometry.visual_box(width, height);
        let (x, w) = self.map_span(width, self.flip_h, x, w);
        let (y, h) = self.map_span(height, self.flip_v, y, h);
        (x, y, w, h)
    }

    /// 文字区（显示坐标的矩形 x、y、宽、高）：落在翻转之后的图形里；文字本身不镜像，
    /// 所以这里给的是排版用的框，不是镜像过的行。
    pub fn text_rect(&self, width: f64, height: f64) -> (f64, f64, f64, f64) {
        let (x, y, w, h) = text_rect(self.geometry.clone(), width, height);
        let (x, w) = self.map_span(width, self.flip_h, x, w);
        let (y, h) = self.map_span(height, self.flip_v, y, h);
        (x, y, w, h)
    }

    /// 圆角半径：镜像不改变它。
    pub fn corner_radius(&self, width: f64, height: f64) -> f64 {
        self.geometry.corner_radius(width, height)
    }

    /// 显示坐标的点 `local` 到图形的有符号距离（内部为负、外部为正；细节线也算可命中的笔画）。
    pub fn signed_distance(&self, width: f64, height: f64, local: Point) -> f64 {
        super::geom::hit::shape_signed_distance(
            self.geometry.clone(),
            width,
            height,
            self.geometry.corner_radius(width, height),
            self.map(width, height, local),
        )
    }

    /// 从显示坐标的 `origin` 沿 `direction` 的射线与画出来的轮廓的交点（显示坐标）；
    /// 打不到时的回退同 [`outline_hit`]。`direction` 为零向量按向上处理。
    pub fn outline_hit(&self, width: f64, height: f64, origin: Point, direction: Point) -> Point {
        let direction = if direction == Point::ZERO {
            Point::new(0.0, -1.0)
        } else {
            direction
        };
        self.map(
            width,
            height,
            outline_hit(
                self.geometry.clone(),
                width,
                height,
                self.map(width, height, origin),
                self.map_vector(direction),
            ),
        )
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
    RoundedRectangle => (Basic, 160.0, 100.0, rounded_rect_path, no_details, [0.0, 0.0, 0.0, 0.0], true),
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
    Terminator => (Flowchart, 140.0, 50.0, terminator_path, no_details, [0.2, 0.0, 0.2, 0.0], true),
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
    Container => (Frame, 300.0, 200.0, rect_path, |w, h| format!("M0 {} H{}", num(HEADER_RATIO * h), num(w)), [0.0, HEADER_RATIO, 0.0, 0.0], true),
    ListBlock => (Frame, 200.0, 150.0, rect_path, |w, h| format!("M0 {} H{} M0 {} H{} M0 {} H{}", num(0.25 * h), num(w), num(0.5 * h), num(w), num(0.75 * h), num(w)), [0.0, 0.1, 0.0, 0.0], true),
    Grid => (Frame, 180.0, 120.0, rect_path, |w, h| format!("M{} 0 V{} M{} 0 V{} M0 {} H{} M0 {} H{}", num(w / 3.0), num(h), num(2.0 * w / 3.0), num(h), num(h / 3.0), num(w), num(2.0 * h / 3.0), num(w)), [0.0, 0.0, 0.0, 0.0], true),
    QuarterArc => (Basic, 120.0, 120.0, quarter_arc_path, no_details, [0.0, 0.0, 0.0, 0.0], false),
    Spiral => (Basic, 120.0, 120.0, spiral_path, no_details, [0.0, 0.0, 0.0, 0.0], false),
    NetworkSwitch => (Equipment, 130.0, 52.0, rect_path, |w,h| drawing(w,h,"M0 68 H100 M6 78 H16 V91 H6 Z M20 78 H30 V91 H20 Z M34 78 H44 V91 H34 Z M48 78 H58 V91 H48 Z M62 78 H72 V91 H62 Z M84 84 H87 M91 84 H94"), [0.02,0.0,0.02,0.32],true),
    NetworkRouter => (Equipment, 120.0, 64.0, |w,h| drawing(w,h,"M0 20 Q0 0 50 0 Q100 0 100 20 V80 Q100 100 50 100 Q0 100 0 80 Z"), |w,h| drawing(w,h,"M0 20 Q0 40 50 40 Q100 40 100 20 M15 20 H45 L39 12 M45 20 L39 28 M85 20 H55 L61 12 M55 20 L61 28"), [0.06,0.4,0.06,0.08],true),
    ServerRack => (Equipment, 102.0, 110.0, rect_path, |w,h| drawing(w,h,"M6 5 H94 V24 H6 Z M6 29 H94 V48 H6 Z M6 53 H94 V72 H6 Z M12 14 H18 M12 38 H18 M12 62 H18 M64 14 H87 M64 38 H87 M64 62 H87"), [0.0,0.72,0.0,0.0],true),
    WirelessAp => (Equipment, 80.0, 80.0, ellipse_path, |w,h| drawing(w,h,"M18 34 Q50 1 82 34 M28 42 Q50 20 72 42 M38 50 Q50 38 62 50 M47 57 H53"), [0.12,0.57,0.12,0.12],true),
    Workstation => (Equipment, 110.0, 76.0, |w,h|drawing(w,h,"M0 0 H100 V75 H60 V90 H77 V100 H23 V90 H40 V75 H0 Z"), |w,h|drawing(w,h,"M5 7 H95 V66 H5 Z"),[0.05,0.07,0.05,0.34],true),
    Firewall => (Equipment, 110.0, 76.0, rect_path, |w,h|drawing(w,h,"M0 20 H100 M0 40 H100 M0 60 H100 M20 0 V20 M60 0 V20 M40 20 V40 M80 20 V40 M20 40 V60 M60 40 V60"),[0.02,0.6,0.02,0.0],true),
    OrgPosition => (Organization, 132.0, 52.0, rect_path, |w,h|drawing(w,h,"M6 0 V100"),[0.06,0.0,0.0,0.0],true),
    OrgCard => (Organization, 172.0, 76.0, rect_path, |w,h|drawing(w,h,"M32 0 V100 M10 34 C10 15 22 15 22 34 C22 53 10 53 10 34 Z M4 78 C4 46 28 46 28 78 Z"),[0.32,0.0,0.0,0.0],true),
    OrgPortrait => (Organization, 104.0, 140.0, rect_path, |w,h|drawing(w,h,"M0 55 H100 M36 19 C36 5 64 5 64 19 C64 33 36 33 36 19 Z M20 48 C20 25 80 25 80 48 Z"),[0.0,0.55,0.0,0.0],true),
    OrgTeam => (Organization, 144.0, 58.0, |w,h|drawing(w,h,"M0 0 H44 L52 15 H100 V100 H0 Z"), |w,h| drawing(w,h,"M0 15 H52"),[0.0,0.15,0.0,0.0],true),
    BpmnExclusive => (Flowchart, 64.0, 64.0, diamond_path, |w,h| drawing(w,h,"M34 34 L66 66 M34 66 L66 34"),[0.25,0.22,0.25,0.22],true),
    BpmnParallel => (Flowchart, 64.0, 64.0, diamond_path, |w,h| drawing(w,h,"M28 50 H72 M50 28 V72"),[0.25,0.22,0.25,0.22],true),
    BpmnUser => (Flowchart, 134.0, 66.0, rounded_rect_path, |w,h| drawing(w,h,"M9 20 C9 9 15 9 15 20 C15 30 9 30 9 20 Z M6 40 Q6 28 12 28 Q18 28 18 40 Z"),[0.19,0.05,0.02,0.05],true),
    BpmnService => (Flowchart, 134.0, 66.0, rounded_rect_path, |w,h| drawing(w,h,"M6 13 H10 V8 H14 V13 H18 V20 H21 V28 H18 V35 H14 V40 H10 V35 H6 V28 H3 V20 H6 Z M9 24 C9 16 15 16 15 24 C15 32 9 32 9 24 Z"),[0.22,0.05,0.02,0.05],true),
    BpmnIntermediate => (Flowchart, 52.0, 52.0, ellipse_path, |w,h| drawing(w,h,"M50 9 C105 9 105 91 50 91 C-5 91 -5 9 50 9 Z"),[0.21,0.21,0.21,0.21],true),
    LoadBalancer => (Equipment, 110.0, 80.0, rounded_rect_path, |w,h| drawing(w,h,"M50 8 V24 M17 40 V24 H83 V40 M50 24 V40 M11 40 H23 V50 H11 Z M44 40 H56 V50 H44 Z M77 40 H89 V50 H77 Z"),[0.03,0.51,0.03,0.0],true),
    StorageArray => (Equipment, 120.0, 84.0, rect_path, |w,h| drawing(w,h,"M0 22 H100 M0 44 H100 M6 6 H18 V16 H6 Z M6 28 H18 V38 H6 Z M75 11 H82 M86 11 H93 M75 33 H82 M86 33 H93"),[0.02,0.45,0.02,0.02],true),
    MessageQueue => (Equipment, 120.0, 72.0, rounded_rect_path, |w,h| drawing(w,h,"M5 27 H24 M16 17 L24 27 L16 37 M30 11 H40 V43 H30 Z M45 11 H55 V43 H45 Z M60 11 H70 V43 H60 Z M76 27 H95 M87 17 L95 27 L87 37"),[0.03,0.44,0.03,0.0],true),
    ApiGateway => (Equipment, 110.0, 78.0, rect_path, |w,h| drawing(w,h,"M28 48 V10 H72 V48 M6 30 H45 M37 20 L45 30 L37 40 M55 30 H94 M86 20 L94 30 L86 40"),[0.04,0.48,0.04,0.01],true),
    IdentityService => (Equipment, 104.0, 80.0, rounded_rect_path, |w,h| drawing(w,h,"M40 24 V19 C40 1 60 1 60 19 V24 M34 24 H66 V51 H34 Z M50 34 V43"),[0.04,0.5,0.04,0.01],true),
    CacheService => (Equipment, 102.0, 74.0, rounded_rect_path, |w,h| drawing(w,h,"M52 5 L32 31 H47 L42 50 L68 20 H53 Z M12 16 H30 M10 26 H23 M14 36 H29"),[0.02,0.51,0.02,0.01],true),
    BpmnStart => (Flowchart, 52.0, 52.0, ellipse_path, no_details,[0.19,0.19,0.19,0.19],true),
    BpmnEnd => (Flowchart, 52.0, 52.0, ellipse_path, |w,h| drawing(w,h,"M50 2 C114 2 114 98 50 98 C-14 98 -14 2 50 2 Z M50 4 C111 4 111 96 50 96 C-11 96 -11 4 50 4 Z"),[0.21,0.21,0.21,0.21],true),
    VpnGateway => (Equipment, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M8 28 H32 M68 28 H92 M24 18 L34 28 L24 38 M76 18 L66 28 L76 38 M40 25 V16 C40 3 60 3 60 16 V25 M34 25 H66 V51 H34 Z M50 34 V43"), [0.03, 0.55, 0.03, 0.01], true),
    DnsServer => (Equipment, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M48 8 C22 8 22 52 48 52 C74 52 74 8 48 8 Z M48 8 Q30 30 48 52 Q66 30 48 8 M29 30 H67 M14 20 H27 M70 40 H83 M78 34 L84 40 L78 46"), [0.03, 0.55, 0.03, 0.01], true),
    IntrusionSensor => (Equipment, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M10 29 Q50 -14 90 29 Q50 72 10 29 Z M50 14 C32 14 32 44 50 44 C68 44 68 14 50 14 Z M50 20 V32 M50 35 V38"), [0.03, 0.55, 0.03, 0.01], true),
    OpticalTerminal => (Equipment, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M6 13 H94 V48 H6 Z M14 21 H32 V39 H14 Z M39 21 H57 V39 H39 Z M65 26 H71 M75 26 H81 M65 34 H81"), [0.03, 0.55, 0.03, 0.01], true),
    RadioTower => (Equipment, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M36 52 L50 16 L64 52 M41 38 H59 M31 52 H69 M40 12 Q29 22 40 32 M60 12 Q71 22 60 32 M32 5 Q14 22 32 39 M68 5 Q86 22 68 39"), [0.03, 0.55, 0.03, 0.01], true),
    EdgeNode => (Equipment, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M38 17 H62 V43 H38 Z M38 30 H20 V13 H10 M62 30 H80 V47 H90 M50 17 V6 M50 43 V54 M44 24 H56 V36 H44 Z"), [0.03, 0.55, 0.03, 0.01], true),
    CloudVm => (CloudServices, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M23 9 H77 V42 H23 Z M50 42 V51 M34 51 H66 M36 19 L44 25 L36 31 M48 32 H61"), [0.03, 0.55, 0.03, 0.01], true),
    ObjectStorage => (CloudServices, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M28 14 C28 2 72 2 72 14 C72 24 28 24 28 14 Z M28 14 L33 46 Q50 55 67 46 L72 14 M44 28 H56 V40 H44 Z"), [0.03, 0.55, 0.03, 0.01], true),
    CloudFunction => (CloudServices, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M28 14 L14 29 L28 44 M72 14 L86 29 L72 44 M56 6 L39 31 H50 L44 53 L63 25 H52 Z"), [0.03, 0.55, 0.03, 0.01], true),
    ContainerCluster => (CloudServices, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M39 6 H61 V23 H39 Z M11 35 H33 V52 H11 Z M67 35 H89 V52 H67 Z M50 23 V29 M22 35 V29 H78 V35 M45 12 V18 M51 12 V18 M57 12 V18"), [0.03, 0.55, 0.03, 0.01], true),
    ContentDelivery => (CloudServices, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M41 20 L50 14 L59 20 V34 L50 40 L41 34 Z M41 26 H21 M59 26 H79 M50 40 V46 M10 20 H21 V32 H10 Z M79 20 H90 V32 H79 Z M44 46 H56 V55 H44 Z M50 14 V5"), [0.03, 0.55, 0.03, 0.01], true),
    ManagedDatabase => (CloudServices, 116.0, 82.0, rounded_rect_path, |w,h| drawing(w,h,"M27 14 C27 2 73 2 73 14 C73 26 27 26 27 14 Z M27 14 V42 C27 54 73 54 73 42 V14 M27 28 C27 40 73 40 73 28"), [0.03, 0.55, 0.03, 0.01], true),
    UmlActor => (Uml, 76.0, 116.0, rect_path, |w,h| drawing(w,h,"M50 4 C32 4 32 24 50 24 C68 24 68 4 50 4 Z M50 24 V45 M18 30 H82 M25 62 L50 45 L75 62"), [0.0, 0.66, 0.0, 0.0], false),
    UmlUseCase => (Uml, 120.0, 66.0, ellipse_path, no_details, [0.13, 0.15, 0.13, 0.15], true),
    UmlComponent => (Uml, 126.0, 80.0, rect_path, |w,h| drawing(w,h,"M73 7 H94 V43 H73 Z M68 13 H79 V20 H68 Z M68 28 H79 V35 H68 Z"), [0.03, 0.26, 0.03, 0.0], true),
    UmlPackage => (Uml, 130.0, 86.0, |w,h| drawing(w,h,"M0 0 H42 V23 H100 V100 H0 Z"), |w,h| drawing(w,h,"M0 23 H42"), [0.03, 0.25, 0.03, 0.0], true),
    UmlNode => (Uml, 114.0, 84.0, |w,h| drawing(w,h,"M0 18 L16 0 H100 V82 L84 100 H0 Z"), |w,h| drawing(w,h,"M0 18 H84 V100 M84 18 L100 0"), [0.02, 0.2, 0.18, 0.0], true),
    UmlState => (Uml, 122.0, 74.0, rounded_rect_path, |w,h| drawing(w,h,"M0 32 H100"), [0.04, 0.32, 0.04, 0.0], true),
    LogicAnd => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M15 5 H50 C94 5 94 95 50 95 H15 Z"), |w,h| drawing(w,h,"M0 25 H15 M0 75 H15 M83 50 H100"), [0.28, 0.24, 0.35, 0.24], true),
    LogicNand => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M15 5 H50 C94 5 94 95 50 95 H15 Z"), |w,h| drawing(w,h,"M0 25 H15 M0 75 H15 M83 50 C83 40 93 40 93 50 C93 60 83 60 83 50 Z M93 50 H100"), [0.28, 0.24, 0.35, 0.24], true),
    LogicOr => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M15 5 Q62 5 84 50 Q62 95 15 95 Q39 50 15 5 Z"), |w,h| drawing(w,h,"M0 25 H23.3 M0 75 H23.3 M84 50 H100"), [0.28, 0.24, 0.35, 0.24], true),
    LogicNor => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M15 5 Q62 5 84 50 Q62 95 15 95 Q39 50 15 5 Z"), |w,h| drawing(w,h,"M0 25 H23.3 M0 75 H23.3 M84 50 C84 40 94 40 94 50 C94 60 84 60 84 50 Z M94 50 H100"), [0.28, 0.24, 0.35, 0.24], true),
    LogicXor => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M15 5 Q62 5 84 50 Q62 95 15 95 Q39 50 15 5 Z"), |w,h| drawing(w,h,"M0 25 H23.3 M0 75 H23.3 M7 5 Q31 50 7 95 M84 50 H100"), [0.28, 0.24, 0.35, 0.24], true),
    LogicXnor => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M15 5 Q62 5 84 50 Q62 95 15 95 Q39 50 15 5 Z"), |w,h| drawing(w,h,"M0 25 H23.3 M0 75 H23.3 M7 5 Q31 50 7 95 M84 50 C84 40 94 40 94 50 C94 60 84 60 84 50 Z M94 50 H100"), [0.28, 0.24, 0.35, 0.24], true),
    LogicBuffer => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M16 4 L84 50 L16 96 Z"), |w,h| drawing(w,h,"M0 50 H16 M84 50 H100"), [0.29, 0.34, 0.46, 0.34], true),
    LogicNot => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M16 4 L84 50 L16 96 Z"), |w,h| drawing(w,h,"M0 50 H16 M84 50 C84 40 94 40 94 50 C94 60 84 60 84 50 Z M94 50 H100"), [0.29, 0.34, 0.46, 0.34], true),
    LogicMux => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M16 4 L84 24 V76 L16 96 Z"), |w,h| drawing(w,h,"M0 25 H16 M0 75 H16 M84 50 H100 M50 86 V100"), [0.22, 0.23, 0.27, 0.23], true),
    LogicDemux => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M16 24 L84 4 V96 L16 76 Z"), |w,h| drawing(w,h,"M0 50 H16 M84 25 H100 M84 75 H100 M50 86 V100"), [0.22, 0.23, 0.27, 0.23], true),
    LogicDff => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M15 4 H85 V96 H15 Z"), |w,h| drawing(w,h,"M0 25 H15 M0 75 H15 L24 65 M15 75 L24 85 M85 25 H100 M85 75 C85 65 95 65 95 75 C95 85 85 85 85 75 Z M95 75 H100 M22 17 V33 C34 33 34 17 22 17 Z"), [0.22, 0.23, 0.27, 0.23], true),
    LogicAdder => (DigitalLogic, 108.0, 72.0, |w,h| drawing(w,h,"M15 4 H85 V96 H15 Z"), |w,h| drawing(w,h,"M0 25 H15 M0 75 H15 M85 25 H100 M85 75 H100 M50 96 V100 M40 19 H60 M50 9 V29"), [0.2, 0.32, 0.2, 0.08], true),
    ErEntity => (EntityRelationship, 120.0, 68.0, rect_path, no_details, [0.14, 0.2, 0.14, 0.2], true),
    ErWeakEntity => (EntityRelationship, 120.0, 68.0, rect_path, |w,h| drawing(w,h,"M5 9 H95 V91 H5 Z"), [0.14, 0.2, 0.14, 0.2], true),
    ErRelationship => (EntityRelationship, 120.0, 68.0, diamond_path, no_details, [0.23, 0.32, 0.23, 0.32], true),
    ErIdentifying => (EntityRelationship, 120.0, 68.0, diamond_path, |w,h| drawing(w,h,"M10 50 L50 10 L90 50 L50 90 Z"), [0.23, 0.32, 0.23, 0.32], true),
    ErAttribute => (EntityRelationship, 120.0, 68.0, ellipse_path, no_details, [0.14, 0.2, 0.14, 0.2], true),
    ErKey => (EntityRelationship, 120.0, 68.0, ellipse_path, |w,h| drawing(w,h,"M24 69 H76"), [0.16, 0.18, 0.16, 0.33], true),
    ErMultivalued => (EntityRelationship, 120.0, 68.0, ellipse_path, |w,h| drawing(w,h,"M6 50 C6 -4 94 -4 94 50 C94 104 6 104 6 50 Z"), [0.14, 0.2, 0.14, 0.2], true),
    ErTable => (EntityRelationship, 136.0, 104.0, rect_path, |w,h| drawing(w,h,"M0 25 H100 M0 50 H100 M0 75 H100 M23 25 V100 M6 38 H16 M6 62 H16 M6 87 H16"), [0.05, 0.01, 0.05, 0.75], true),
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ports: Option<Vec<Point>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub port_names: Option<Vec<String>>,
}

pub fn preview_names(ports: &[StencilPort]) -> Option<Vec<String>> {
    ports
        .iter()
        .any(|p| !p.name.is_empty())
        .then(|| ports.iter().map(|p| p.name.clone()).collect())
}

pub fn preview_ports(geometry: Geometry, width: f64, height: f64) -> Option<Vec<Point>> {
    let n = super::ports::port_count(&geometry);
    Some(
        (0..n)
            .filter_map(|i| super::ports::fixed_port(&geometry, width, height, i as u32))
            .collect(),
    )
}

/// 符号目录：全部内置符号按分类分组，分类顺序固定。
pub fn catalog() -> Vec<SymbolGroup> {
    const CATEGORIES: &[SymbolCategory] = &[
        SymbolCategory::Basic,
        SymbolCategory::Arrow,
        SymbolCategory::Flowchart,
        SymbolCategory::Callout,
        SymbolCategory::Frame,
        SymbolCategory::Equipment,
        SymbolCategory::Organization,
        SymbolCategory::CloudServices,
        SymbolCategory::Uml,
        SymbolCategory::EntityRelationship,
        SymbolCategory::DigitalLogic,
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
                    port_names: preview_names(builtin_pins(def.kind)),
                    ports: preview_ports(def.kind.into(), def.width, def.height),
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
            ShapeKind::QuarterArc => "quarter_arc",
            ShapeKind::Spiral => "spiral",
            ShapeKind::NetworkSwitch => "network_switch",
            ShapeKind::NetworkRouter => "network_router",
            ShapeKind::ServerRack => "server_rack",
            ShapeKind::WirelessAp => "wireless_ap",
            ShapeKind::Workstation => "workstation",
            ShapeKind::Firewall => "firewall",
            ShapeKind::OrgPosition => "org_position",
            ShapeKind::OrgCard => "org_card",
            ShapeKind::OrgPortrait => "org_portrait",
            ShapeKind::OrgTeam => "org_team",
            ShapeKind::BpmnExclusive => "bpmn_exclusive",
            ShapeKind::BpmnParallel => "bpmn_parallel",
            ShapeKind::BpmnUser => "bpmn_user",
            ShapeKind::BpmnService => "bpmn_service",
            ShapeKind::BpmnStart => "bpmn_start",
            ShapeKind::BpmnEnd => "bpmn_end",
            ShapeKind::BpmnIntermediate => "bpmn_intermediate",
            ShapeKind::LoadBalancer => "load_balancer",
            ShapeKind::StorageArray => "storage_array",
            ShapeKind::MessageQueue => "message_queue",
            ShapeKind::ApiGateway => "api_gateway",
            ShapeKind::IdentityService => "identity_service",
            ShapeKind::CacheService => "cache_service",
            ShapeKind::VpnGateway => "vpn_gateway",
            ShapeKind::DnsServer => "dns_server",
            ShapeKind::IntrusionSensor => "intrusion_sensor",
            ShapeKind::OpticalTerminal => "optical_terminal",
            ShapeKind::RadioTower => "radio_tower",
            ShapeKind::EdgeNode => "edge_node",
            ShapeKind::CloudVm => "cloud_vm",
            ShapeKind::ObjectStorage => "object_storage",
            ShapeKind::CloudFunction => "cloud_function",
            ShapeKind::ContainerCluster => "container_cluster",
            ShapeKind::ContentDelivery => "content_delivery",
            ShapeKind::ManagedDatabase => "managed_database",
            ShapeKind::UmlActor => "uml_actor",
            ShapeKind::UmlUseCase => "uml_use_case",
            ShapeKind::UmlComponent => "uml_component",
            ShapeKind::UmlPackage => "uml_package",
            ShapeKind::UmlNode => "uml_node",
            ShapeKind::LogicAnd => "logic_and",
            ShapeKind::LogicNand => "logic_nand",
            ShapeKind::LogicOr => "logic_or",
            ShapeKind::LogicNor => "logic_nor",
            ShapeKind::LogicXor => "logic_xor",
            ShapeKind::LogicXnor => "logic_xnor",
            ShapeKind::LogicBuffer => "logic_buffer",
            ShapeKind::LogicNot => "logic_not",
            ShapeKind::LogicMux => "logic_mux",
            ShapeKind::LogicDemux => "logic_demux",
            ShapeKind::LogicDff => "logic_dff",
            ShapeKind::LogicAdder => "logic_adder",
            ShapeKind::ErEntity => "er_entity",
            ShapeKind::ErWeakEntity => "er_weak_entity",
            ShapeKind::ErRelationship => "er_relationship",
            ShapeKind::ErIdentifying => "er_identifying",
            ShapeKind::ErAttribute => "er_attribute",
            ShapeKind::ErKey => "er_key",
            ShapeKind::ErMultivalued => "er_multivalued",
            ShapeKind::ErTable => "er_table",
            ShapeKind::UmlState => "uml_state",
        }
    }
}

/// 形状的轮廓路径（元素局部坐标）。渲染项的 `path` 就是它。
pub fn shape_path(geometry: impl Into<Geometry>, w: f64, h: f64) -> String {
    match geometry.into() {
        Geometry::Rounded(source, r) => match source.builtin() {
            Some(ShapeKind::Rectangle | ShapeKind::RoundedRectangle) => round_rect_path(w, h, r),
            _ => path::round_corners(&shape_path(*source, w, h), r),
        },
        Geometry::Builtin(kind) => (kind.def().outline)(w, h),
        Geometry::Stencil(stencil, _) => stencil.paths(w, h).0,
        Geometry::Path(d) => path::emit(&path::scale_translate(&path::parse(&d), w, h, 0.0, 0.0)),
    }
}

/// 形状的细节线（只描边、不填充）；没有细节线返回空串。
pub fn shape_details(geometry: impl Into<Geometry>, w: f64, h: f64) -> String {
    match geometry.into() {
        Geometry::Rounded(source, _) => shape_details(*source, w, h),
        Geometry::Builtin(kind) => (kind.def().details)(w, h),
        Geometry::Stencil(stencil, _) => stencil.paths(w, h).1,
        Geometry::Path(_) => String::new(),
    }
}

/// 没有细节线。
fn no_details(_: f64, _: f64) -> String {
    String::new()
}

/// 自绘设备和卡片以 100×100 的局部坐标描述。
fn drawing(w: f64, h: f64, d: &str) -> String {
    path::emit(&path::scale_translate(
        &path::parse(d),
        w / 100.,
        h / 100.,
        0.,
        0.,
    ))
}

fn quarter_arc_path(w: f64, h: f64) -> String {
    let k = 1.0 - 4.0 * (2.0_f64.sqrt() - 1.0) / 3.0;
    format!(
        "M0 {} C0 {} {} 0 {} 0",
        num(h),
        num(k * h),
        num(k * w),
        num(w)
    )
}

/// 阿基米德螺旋，按八分之一圈分段，将两端切向量转成三次贝塞尔控制点。
fn spiral_path(w: f64, h: f64) -> String {
    use std::f64::consts::FRAC_PI_4;
    let step = FRAC_PI_4;
    let scale = 1.0 / (20.0 * step);
    let point = |i: usize, offset: f64| {
        let angle = i as f64 * step;
        let (s, c) = angle.sin_cos();
        let t = offset * step / 3.0;
        let x = angle * c + t * (c - angle * s);
        let y = angle * s + t * (s + angle * c);
        format!(
            "{} {}",
            num(w * 0.5 * (1.0 + scale * x)),
            num(h * 0.5 * (1.0 + scale * y))
        )
    };
    let mut d = format!("M{}", point(0, 0.0));
    for i in 0..20 {
        d.push_str(&format!(
            " C{} {} {}",
            point(i, 1.0),
            point(i + 1, -1.0),
            point(i + 1, 0.0)
        ));
    }
    d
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

/// 圆角矩形的轮廓：半径按短边成比例（[`Geometry::corner_radius`]），描边、命中、周界投影同一个半径。
fn rounded_rect_path(w: f64, h: f64) -> String {
    round_rect_path(
        w,
        h,
        Geometry::from(ShapeKind::RoundedRectangle).corner_radius(w, h),
    )
}

/// 终止框（流程图里的起止）：两头半圆的胶囊。
fn terminator_path(w: f64, h: f64) -> String {
    round_rect_path(
        w,
        h,
        Geometry::from(ShapeKind::Terminator).corner_radius(w, h),
    )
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

/// 把路径展平成多边形（每个子路径一个，首尾隐式相连）。老入口：不分闭合与开放，
/// 要区分（命中、连接点不该把开放路径的首尾连起来）用 [`outline_subpaths`]。
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "兼容入口：引擎内部已改用 outline_subpaths")
)]
pub fn outline_points(geometry: impl Into<Geometry>, width: f64, height: f64) -> Vec<Vec<Point>> {
    path::flatten(&path::parse(&shape_path(geometry, width, height)))
}

/// 画出来的轮廓：每个子路径一条折线，带「是否以 `Z` 闭合」（元素局部坐标，没算镜像）。
/// 闭合的子路径首尾相连，开放的只描边。
pub fn outline_subpaths(geometry: impl Into<Geometry>, width: f64, height: f64) -> Vec<Subpath> {
    path::flatten_subpaths(&path::parse(&shape_path(geometry, width, height)))
}

/// 画出来的细节线（分隔线、折角、符号内部的线条），同 [`outline_subpaths`]。
pub fn detail_subpaths(geometry: impl Into<Geometry>, width: f64, height: f64) -> Vec<Subpath> {
    path::flatten_subpaths(&path::parse(&shape_details(geometry, width, height)))
}

/// 图形实际占的框：轮廓与细节线的顶点的外接框；一个点都没有（宽高非法、画不出东西）
/// 时按元素框算，元素框自己也不成框（宽高不是有限的非负数）时给空框。
fn visual_box_of(
    outline: &[Subpath],
    details: &[Subpath],
    width: f64,
    height: f64,
) -> (f64, f64, f64, f64) {
    let points = strokes_points(outline, details);
    let (x, y, w, h) = Bounds::from_points(points)
        .map(|bounds| (bounds.min_x, bounds.min_y, bounds.width(), bounds.height()))
        .unwrap_or((0.0, 0.0, width, height));
    // 元素框自己也不成框（宽高不是有限的非负数）：给空框，拿它当钳制范围才不会 panic
    if w.is_finite() && h.is_finite() && w >= 0.0 && h >= 0.0 {
        (x, y, w, h)
    } else {
        (0.0, 0.0, 0.0, 0.0)
    }
}

/// 画出来的顶点（轮廓与细节线），去掉非有限数。
fn strokes_points<'a>(
    outline: &'a [Subpath],
    details: &'a [Subpath],
) -> impl Iterator<Item = Point> + 'a {
    outline
        .iter()
        .chain(details)
        .flat_map(|subpath| subpath.points.iter().copied())
        .filter(|point| point.x.is_finite() && point.y.is_finite())
}

/// 画出来的线段：轮廓与细节线都算（细节线是看得见的笔画，空心符号的可见笔画常常只有它）。
fn strokes<'a>(
    outline: &'a [Subpath],
    details: &'a [Subpath],
) -> impl Iterator<Item = (Point, Point)> + 'a {
    outline
        .iter()
        .chain(details)
        .flat_map(|subpath| subpath.segments())
}

/// 点是否落在图形的填充范围内（SVG 默认的 nonzero 规则）：各子路径的环绕数之和不为零。
/// 开放的子路径按首尾相连算（SVG 填充就是这样处理的）。自相交、多个子路径互相套叠的
/// 轮廓不能按奇偶规则判——套叠的同向子路径在 nonzero 下没有洞。
pub fn fill_contains(outline: &[Subpath], point: Point) -> bool {
    outline
        .iter()
        .filter(|subpath| subpath.points.len() >= 3)
        .map(|subpath| winding_number(point, &subpath.points))
        .sum::<i32>()
        != 0
}

/// 填充范围的重心（按有向面积加权）；面积抵消成零（比如画了一个 8 字）时返回 `None`。
fn fill_centroid(outline: &[Subpath]) -> Option<Point> {
    let (mut area, mut sum_x, mut sum_y) = (0.0, 0.0, 0.0);
    for subpath in outline {
        for (a, b) in subpath.segments() {
            let cross = a.x * b.y - b.x * a.y;
            area += cross;
            sum_x += (a.x + b.x) * cross;
            sum_y += (a.y + b.y) * cross;
        }
    }
    if area.abs() <= f64::EPSILON {
        return None;
    }
    Some(Point::new(sum_x / (3.0 * area), sum_y / (3.0 * area)))
}

/// 严格在图形内部：在填充范围内，而且离画出来的线有一段距离（不在轮廓上）。
fn strictly_inside(outline: &[Subpath], details: &[Subpath], point: Point, margin: f64) -> bool {
    fill_contains(outline, point)
        && strokes(outline, details)
            .map(|(a, b)| {
                point.dist(crate::engine::geom::hit::closest_point_on_segment(
                    point, a, b,
                ))
            })
            .fold(f64::MAX, f64::min)
            > margin
}

/// 射线 `origin + t · unit` 与画出来的线段的交点，按离起点的距离 `t` 升序、去重；
/// 只留 `t > eps` 的（起点自己落在线上不算）。
fn ray_crossings(outline: &[Subpath], origin: Point, unit: Point, eps: f64) -> Vec<f64> {
    let mut crossings: Vec<f64> = Vec::new();
    for (from, to) in outline.iter().flat_map(|subpath| subpath.segments()) {
        // 射线 origin + t·unit 与线段 from + u·(to − from) 的交点：解二元一次方程组
        let segment = to.sub(from);
        let denominator = unit.cross(segment);
        if denominator.abs() <= 1e-12 {
            continue;
        }
        let offset = from.sub(origin);
        let t = offset.cross(segment) / denominator;
        let u = offset.cross(unit) / denominator;
        // u 留一点余量：射线正好穿过顶点时两段各报一次，后面按 t 去重
        if t > eps && (-1e-9..=1.0 + 1e-9).contains(&u) {
            crossings.push(t);
        }
    }
    crossings.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    // 去掉同一个交点的重复报告（顶点处）
    let mut unique: Vec<f64> = Vec::new();
    for t in crossings {
        if unique.last().is_none_or(|last| t - last > eps) {
            unique.push(t);
        }
    }
    unique
}

/// 射线与轴对齐框的交点：起点在框里取离开框的那一点，在框外取进入框的那一点；
/// 射线背对着框（或擦不着）返回 `None`。
fn frame_ray_hit(
    frame: (f64, f64, f64, f64),
    origin: Point,
    unit: Point,
    eps: f64,
) -> Option<Point> {
    let (x, y, width, height) = frame;
    let mut enter = f64::NEG_INFINITY;
    let mut exit = f64::INFINITY;
    for (origin_at, size, direction) in [
        (origin.x - x, width, unit.x),
        (origin.y - y, height, unit.y),
    ] {
        if direction.abs() <= 1e-12 {
            if origin_at < -eps || origin_at > size + eps {
                return None;
            }
            continue;
        }
        let (near, far) = if direction > 0.0 {
            (-origin_at / direction, (size - origin_at) / direction)
        } else {
            ((size - origin_at) / direction, -origin_at / direction)
        };
        enter = enter.max(near);
        exit = exit.min(far);
    }
    let t = if enter > eps { enter } else { exit };
    (t > eps).then(|| origin.add(unit.scale(t)))
}

/// 射线打不到轮廓时的回退。`frame` 是图形的视觉框、`element` 是元素框（都是 x、y、宽、高），
/// `eps` 是长度容差。
///
/// 1. 换一个确实在图形内部的点（框中心不行就用填充范围的重心）沿同方向再打一次，让连接点
///    落在图形上——折线箭头的框中心在图形外面、文本框的线只画在下沿，都是这样。
/// 2. 还是不行：落在视觉框沿这条射线的边上——缺口朝外的那一侧没有轮廓可落。
/// 3. 射线背对着视觉框（或视觉框在这个方向上没有长度）：落在视觉框上离起点最近的点。
///
/// 1–3 只给元素框里的起点用（胶点、自动端口都从框中心出发）；回退一律落在视觉框上，
/// 不用整个元素框——等比符号在元素框里只占居中一块时，回退点才不会悬在图形外面。
/// 起点在元素框外（外来的射线没打到图形）：取轮廓上离起点最近的点；连轮廓都没有就夹到框边上。
fn perimeter_fallback(
    outline: &[Subpath],
    details: &[Subpath],
    frame: (f64, f64, f64, f64),
    element: (f64, f64, f64, f64),
    origin: Point,
    unit: Point,
    eps: f64,
) -> Point {
    let (x, y, width, height) = frame;
    let clamp_to_frame =
        |point: Point| Point::new(point.x.clamp(x, x + width), point.y.clamp(y, y + height));
    let (ex, ey, ew, eh) = element;
    let inside_element = origin.x >= ex - eps
        && origin.x <= ex + ew + eps
        && origin.y >= ey - eps
        && origin.y <= ey + eh + eps;
    if inside_element {
        let center = Point::new(x + width / 2.0, y + height / 2.0);
        let anchor = if strictly_inside(outline, details, center, eps) {
            Some(center)
        } else {
            fill_centroid(outline)
                .filter(|centroid| strictly_inside(outline, details, *centroid, eps))
        };
        if let Some(anchor) = anchor {
            if let Some(t) = ray_crossings(outline, anchor, unit, eps).first() {
                return anchor.add(unit.scale(*t));
            }
        }
        if let Some(point) = frame_ray_hit(frame, origin, unit, eps) {
            return point;
        }
        return clamp_to_frame(origin);
    }
    // 轮廓上离起点最近的点（落在这一笔上，不只是取最近的顶点）
    let mut nearest: Option<(Point, f64)> = None;
    for (a, b) in strokes(outline, details) {
        let candidate = crate::engine::geom::hit::closest_point_on_segment(origin, a, b);
        let distance = origin.dist(candidate);
        if nearest.is_none_or(|(_, best)| distance < best) {
            nearest = Some((candidate, distance));
        }
    }
    nearest.map_or_else(|| clamp_to_frame(origin), |(point, _)| point)
}

/// 从 `origin`（元素局部坐标，没算镜像）沿 `direction` 方向找轮廓上的点（同一坐标系）。
///
/// 射线与轮廓有交点时：起点在图形里（含正好落在轮廓上、朝里打）取最近的交点（出点）；
/// 起点在图形外取最远的交点——朝这个方向来的连接线先碰到的是最外侧的边，比如 V 形符号
/// 从缺口一侧打过去，应落在尖角上而不是缺口的顶点上。打不到轮廓时的回退见
/// [`perimeter_fallback`]。方向为零向量按向上处理。要按翻转后的图形算，用
/// [`Geometry::flipped`] 得到的视图上的 [`Flipped::outline_hit`]。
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
    let length = direction.length();
    let unit = if length > 0.0 && length.is_finite() {
        direction.scale(1.0 / length)
    } else {
        Point::new(0.0, -1.0)
    };
    let outline = outline_subpaths(geometry.clone(), width, height);
    let eps = 1e-6
        * strokes_points(&outline, &[])
            .map(|point| point.x.abs().max(point.y.abs()))
            .fold(0.0, f64::max)
            .max(width.abs().max(height.abs()))
            .max(1.0);
    // 打得到轮廓是绝大多数情况：不必再展平细节线、算视觉框
    let crossings = ray_crossings(&outline, origin, unit, eps);
    if let (Some(first), Some(last)) = (crossings.first(), crossings.last()) {
        let inside = fill_contains(&outline, origin.add(unit.scale(eps)));
        return origin.add(unit.scale(if inside { *first } else { *last }));
    }
    let details = detail_subpaths(geometry, width, height);
    let frame = visual_box_of(&outline, &details, width, height);
    perimeter_fallback(
        &outline,
        &details,
        frame,
        (0.0, 0.0, width, height),
        origin,
        unit,
        eps,
    )
}

/// 画出来的线段到点的有符号距离（内部为负、外部为正）：距离量到轮廓与细节线的所有线段，
/// 内外按填充范围（nonzero）判。空心符号点在细节线附近也算命中。
pub(crate) fn outline_signed_distance(
    outline: &[Subpath],
    details: &[Subpath],
    point: Point,
) -> f64 {
    let mut distance = f64::MAX;
    for (a, b) in strokes(outline, details) {
        distance = distance.min(
            point.dist(crate::engine::geom::hit::closest_point_on_segment(
                point, a, b,
            )),
        );
    }
    if fill_contains(outline, point) {
        -distance
    } else {
        distance
    }
}

/// 文字区（元素局部坐标的矩形 x、y、宽、高，没算镜像）：图形的视觉框按形状的文字区内缩
/// 比例收进来的区域，不含内边距（排版时再留）。等比的符号被放进不等比的框时，文字区
/// 跟着图形缩到居中的那一块里，不会跑到图形外面。翻转后的文字区用
/// [`Geometry::flipped`] 得到的视图上的 [`Flipped::text_rect`]。
pub fn text_rect(geometry: impl Into<Geometry>, width: f64, height: f64) -> (f64, f64, f64, f64) {
    let geometry = geometry.into();
    if let Geometry::Rounded(source, _) = geometry {
        return text_rect(*source, width, height);
    }
    if let Geometry::Stencil(def, _) = &geometry {
        if let Some(frame) = def.text_frame {
            return (
                frame.min_x * width,
                frame.min_y * height,
                frame.width() * width,
                frame.height() * height,
            );
        }
    }
    // 符号包里的符号不知道哪里留得住文字：四周各让出一成
    let [left, top, right, bottom] = match geometry.builtin() {
        Some(kind) => kind.def().text_inset,
        None => [0.1, 0.1, 0.1, 0.1],
    };
    let (x, y, box_width, box_height) = geometry.visual_box(width, height);
    let inset_x = left * box_width;
    let inset_y = top * box_height;
    (
        x + inset_x,
        y + inset_y,
        (box_width - right * box_width - inset_x).max(0.0),
        (box_height - bottom * box_height - inset_y).max(0.0),
    )
}

pub fn valid_frame(b: Bounds) -> bool {
    b.min_x >= 0.0
        && b.min_y >= 0.0
        && b.max_x <= 1.0
        && b.max_y <= 1.0
        && b.max_x > b.min_x
        && b.max_y > b.min_y
}

pub fn relative_frame(b: Bounds, base: &super::model::ElementBase, unflip: bool) -> Bounds {
    let w = b.width() / base.width;
    let h = b.height() / base.height;
    let x = if unflip && base.flip_h {
        1.0 - b.max_x / base.width
    } else {
        b.min_x / base.width
    };
    let y = if unflip && base.flip_v {
        1.0 - b.max_y / base.height
    } else {
        b.min_y / base.height
    };
    Bounds {
        min_x: x.max(0.0),
        min_y: y.max(0.0),
        max_x: (x + w).min(1.0),
        max_y: (y + h).min(1.0),
    }
}

/// 文字区是局部显示坐标，和渲染项、编辑控件及符号保存共用。
pub fn shape_text_box(shape: &ShapeElement) -> Bounds {
    let b = &shape.base;
    if let Some(frame) = shape
        .text_frame
        .as_deref()
        .copied()
        .filter(|f| valid_frame(*f))
    {
        let x = if b.flip_h {
            1.0 - frame.max_x
        } else {
            frame.min_x
        };
        let y = if b.flip_v {
            1.0 - frame.max_y
        } else {
            frame.min_y
        };
        return Bounds::from_rect(
            x * b.width,
            y * b.height,
            frame.width() * b.width,
            frame.height() * b.height,
        );
    }
    // 排版与画布文字编辑共用 4pt 内边距，表格仅对文字区作差值补偿。
    if let Some(padding) = shape.table_cell.as_ref().and_then(|s| s.padding) {
        let delta = f64::from(padding.min(8)) - super::table::CELL_PADDING;
        return Bounds::from_rect(
            delta,
            delta,
            (b.width - 2. * delta).max(0.),
            (b.height - 2. * delta).max(0.),
        );
    }
    let (x, y, w, h) = Geometry::of(shape)
        .flipped(b.flip_h, b.flip_v)
        .text_rect(b.width, b.height);
    Bounds::from_rect(x, y, w, h)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounded_outline_preserves_photo_and_text_slots() {
        let photo = crate::engine::org::CardPhoto {
            asset_id: "p".into(),
            width: 80,
            height: 100,
        };
        for kind in [ShapeKind::OrgCard, ShapeKind::OrgPortrait] {
            let source = Geometry::Builtin(kind);
            let rounded = Geometry::Rounded(Box::new(source.clone()), 20.);
            assert!(rounded.supports_photo());
            assert_eq!(
                source.photo_slot(160., 100., &photo),
                rounded.photo_slot(160., 100., &photo)
            );
            assert_eq!(
                text_rect(source, 160., 100.),
                text_rect(rounded, 160., 100.)
            );
        }
    }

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
                let pins = builtin_pins(def.kind);
                assert_eq!(
                    symbol.ports.as_ref().unwrap().len(),
                    if pins.is_empty() { 4 } else { pins.len() }
                );
                if !pins.is_empty() {
                    assert_eq!(symbol.port_names.as_ref().unwrap().len(), pins.len());
                }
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
        // 背对着轮廓打（永远打不到）：取轮廓上离起点最近的点——落在左边那条斜边上（垂足），
        // 比最近的顶点（尖角，距离 120.8）更近
        let away = hit(Point::new(-50.0, -50.0), Point::new(-1.0, -1.0));
        assert!(
            (away.x - 44.4).abs() < 1e-6 && (away.y - 20.8).abs() < 1e-6,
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
        for kind in [ShapeKind::QuarterArc, ShapeKind::Spiral] {
            let path = shape_path(kind, 120.0, 90.0);
            assert!(!kind.def().filled);
            assert!(!path.contains('Z'));
            assert!(path.contains('C'));
        }
        assert!(!ShapeKind::BracketLeft.def().filled);
        assert!(!ShapeKind::BraceRight.def().filled);
        assert!(ShapeKind::Rectangle.def().filled);
    }
    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-6
    }

    fn assert_point(actual: Point, x: f64, y: f64) {
        assert!(
            close(actual.x, x) && close(actual.y, y),
            "{actual:?} ≠ ({x}, {y})"
        );
    }

    fn assert_box(actual: (f64, f64, f64, f64), x: f64, y: f64, w: f64, h: f64) {
        assert!(
            close(actual.0, x) && close(actual.1, y) && close(actual.2, w) && close(actual.3, h),
            "{actual:?} ≠ ({x}, {y}, {w}, {h})"
        );
    }

    /// 等比的符号包符号（蝴蝶结：默认 80×100，路径写在单位框里；放进别的框时等比缩放后居中）。
    fn bow_tie() -> Geometry {
        Geometry::from(std::sync::Arc::new(super::StencilDef {
            text_frame: None,
            id: "bow".to_string(),
            name: "bow".to_string(),
            width: 80.0,
            height: 100.0,
            aspect: super::super::stencil::PackAspect::Fixed,
            outline: "M0 0 L1 0 L0.5 0.5 L1 1 L0 1 L0.5 0.5 Z".to_string(),
            details: String::new(),
            filled: true,
        }))
    }

    #[test]
    fn corner_radius_scales_with_the_short_side() {
        let rounded = Geometry::from(ShapeKind::RoundedRectangle);
        // 默认尺寸下还是 16（与参考软件默认的圆角矩形一致）；放大一倍跟着放大，缩小跟着缩小
        assert_eq!(rounded.corner_radius(160.0, 100.0), 16.0);
        assert_eq!(rounded.corner_radius(320.0, 200.0), 32.0);
        assert_eq!(rounded.corner_radius(80.0, 50.0), 8.0);
        // 只随短边变：拉长长边不改半径
        assert_eq!(rounded.corner_radius(1600.0, 100.0), 16.0);
        assert_eq!(rounded.corner_radius(100.0, 1600.0), 16.0);
        assert_eq!(rounded.corner_radius(30.0, 10.0), 1.6);
        // 终止框是胶囊：短边的一半（比例小于一半时自然不会超过它）；其余形状没有圆角
        assert_eq!(
            Geometry::from(ShapeKind::Terminator).corner_radius(140.0, 50.0),
            25.0
        );
        assert_eq!(
            Geometry::from(ShapeKind::Terminator).corner_radius(30.0, 90.0),
            15.0
        );
        assert_eq!(
            Geometry::from(ShapeKind::Rectangle).corner_radius(140.0, 50.0),
            0.0
        );
        assert_eq!(bow_tie().corner_radius(140.0, 50.0), 0.0);
        // 轮廓用的是同一个半径（描边、命中、周界投影才对得上）
        assert!(shape_path(ShapeKind::RoundedRectangle, 160.0, 100.0).starts_with("M16 0"));
        assert!(shape_path(ShapeKind::RoundedRectangle, 320.0, 200.0).starts_with("M32 0"));
        assert!(shape_path(ShapeKind::RoundedRectangle, 80.0, 50.0).starts_with("M8 0"));
        let terminator = shape_path(ShapeKind::Terminator, 140.0, 50.0);
        assert!(terminator.starts_with("M25 0"), "{terminator}");
    }

    #[test]
    fn visual_box_is_where_the_figure_is_drawn() {
        // 铺满元素框的符号：视觉框就是元素框
        assert_box(
            Geometry::from(ShapeKind::Rectangle).visual_box(120.0, 60.0),
            0.0,
            0.0,
            120.0,
            60.0,
        );
        assert_box(
            Geometry::from(ShapeKind::ArrowRight).visual_box(120.0, 60.0),
            0.0,
            0.0,
            120.0,
            60.0,
        );
        // 星形按短边画、居中：塞进 300×100 的元素只占居中的那一块（宽不超过 100）
        let star = Geometry::from(ShapeKind::Star5).visual_box(300.0, 100.0);
        assert!((star.0 - (150.0 - star.2 / 2.0)).abs() < 1e-6, "{star:?}");
        assert!(star.2 < 100.0 && star.3 < 100.0, "{star:?}");
        assert!(star.0 > 100.0 && star.0 + star.2 < 200.0, "{star:?}");
        // 等比的符号包符号：塞进不等比的框时按比例缩小后居中，视觉框是居中的那一块
        assert_box(bow_tie().visual_box(80.0, 100.0), 0.0, 0.0, 80.0, 100.0);
        assert_box(bow_tie().visual_box(300.0, 100.0), 110.0, 0.0, 80.0, 100.0);
        assert_box(bow_tie().visual_box(80.0, 300.0), 0.0, 100.0, 80.0, 100.0);
        assert_box(bow_tie().visual_box(160.0, 200.0), 0.0, 0.0, 160.0, 200.0);
        // 翻转后视觉框挪到镜像过去的那一侧（上下各留 100 时上下翻转互换）
        assert_box(
            bow_tie().flipped(false, true).visual_box(80.0, 300.0),
            0.0,
            100.0,
            80.0,
            100.0,
        );
        assert_box(
            bow_tie().flipped(false, false).visual_box(80.0, 300.0),
            0.0,
            100.0,
            80.0,
            100.0,
        );
        let flag = Geometry::from(ShapeKind::Flag);
        let (x, y, w, h) = flag.visual_box(120.0, 90.0);
        assert_box(
            flag.flipped(false, true).visual_box(120.0, 90.0),
            x,
            90.0 - y - h,
            w,
            h,
        );
    }

    #[test]
    fn text_rect_stays_inside_the_figure() {
        // 星形放进 300×100 的元素：文字区跟着缩到图形里（按元素框算会宽出 150）
        let star = Geometry::from(ShapeKind::Star5);
        let (x, y, w, h) = star.visual_box(300.0, 100.0);
        let text = text_rect(star.clone(), 300.0, 100.0);
        assert!(
            text.0 >= x && text.0 + text.2 <= x + w,
            "{text:?} 不在 {x:?} 里"
        );
        assert!(
            text.1 >= y && text.1 + text.3 <= y + h,
            "{text:?} 不在 y={y} h={h} 里"
        );
        // 等比的符号包符号：文字区在居中的那一块里，各让一成
        assert_box(text_rect(bow_tie(), 300.0, 100.0), 118.0, 10.0, 64.0, 80.0);
        // 铺满元素框的符号照旧
        assert_box(
            text_rect(Geometry::from(ShapeKind::Diamond), 120.0, 80.0),
            30.0,
            20.0,
            60.0,
            40.0,
        );
    }

    #[test]
    fn text_rect_follows_flips() {
        // 向右的箭头水平翻转后箭杆在右边：文字区挪到右边的箭杆里（文字本身不镜像，给的是排版框）
        let arrow = Geometry::from(ShapeKind::ArrowRight);
        assert_box(
            arrow.flipped(false, false).text_rect(120.0, 60.0),
            6.0,
            15.0,
            66.0,
            30.0,
        );
        assert_box(
            arrow.flipped(true, false).text_rect(120.0, 60.0),
            48.0,
            15.0,
            66.0,
            30.0,
        );
        assert_box(
            arrow.flipped(true, true).text_rect(120.0, 60.0),
            48.0,
            15.0,
            66.0,
            30.0,
        );
        // 尾巴在下的标注气泡上下翻转后尾巴到上面：文字区挪到下半
        let callout = Geometry::from(ShapeKind::CalloutRectangle);
        assert_box(
            callout.flipped(false, false).text_rect(140.0, 100.0),
            7.0,
            5.0,
            126.0,
            63.0,
        );
        assert_box(
            callout.flipped(false, true).text_rect(140.0, 100.0),
            7.0,
            32.0,
            126.0,
            63.0,
        );
        // 斜边的平行四边形：只在一侧让位，翻转后换到另一侧
        // 左右对称让位的符号（数据）：翻转后文字区不变
        assert_box(
            Geometry::from(ShapeKind::Data)
                .flipped(true, false)
                .text_rect(140.0, 70.0),
            28.0,
            3.5,
            84.0,
            63.0,
        );
        // 只在左边让位的手动输入：翻转后换到右边让位（斜边到了右下）
        let manual = Geometry::from(ShapeKind::ManualInput);
        assert_box(
            manual.flipped(false, false).text_rect(130.0, 70.0),
            13.0,
            10.5,
            110.5,
            56.0,
        );
        assert_box(
            manual.flipped(true, false).text_rect(130.0, 70.0),
            6.5,
            10.5,
            110.5,
            56.0,
        );
    }

    #[test]
    fn outline_of_open_symbols_is_not_closed() {
        // 括号、大括号是线形符号：路径不闭合，末点不回到起点
        for kind in [
            ShapeKind::BracketLeft,
            ShapeKind::BracketRight,
            ShapeKind::BraceLeft,
            ShapeKind::BraceRight,
        ] {
            let subpaths = outline_subpaths(kind, 60.0, 100.0);
            assert_eq!(subpaths.len(), 1, "{kind:?}");
            assert!(!subpaths[0].closed, "{kind:?} 的路径不该被当成闭合的");
        }
        // 左括号只有三条线：上横、竖、下横
        let segments: Vec<(Point, Point)> = outline_subpaths(ShapeKind::BracketLeft, 30.0, 100.0)
            [0]
        .segments()
        .collect();
        assert_eq!(segments.len(), 3);
        assert_eq!(
            segments[2],
            (Point::new(0.0, 100.0), Point::new(30.0, 100.0))
        );
        // 闭合的符号带回到起点的那一条
        let diamond: Vec<(Point, Point)> = outline_subpaths(ShapeKind::Diamond, 100.0, 50.0)[0]
            .segments()
            .collect();
        assert_eq!(diamond.len(), 4);
        assert_eq!(diamond[3], (Point::new(0.0, 25.0), Point::new(50.0, 0.0)));
        // 老入口照旧把每个子路径当多边形（首尾隐式相连）
        assert_eq!(outline_points(ShapeKind::BracketLeft, 30.0, 100.0).len(), 1);
    }

    #[test]
    fn outline_hit_falls_back_onto_the_drawn_figure_not_the_element_box() {
        // 等比的蝴蝶结塞进 300×100：图形只占居中的 110–190，框中心正好是蝴蝶结的腰（在轮廓上）。
        // 朝右、朝左都没有轮廓可打：回退落在图形实际占的框的边上（190 / 110），而不是元素框的边（300 / 0），
        // 也不是腰本身（旧实现取离起点最近的顶点，左右两个胶点都落在中心、互相重合）
        let center = Point::new(150.0, 50.0);
        assert_point(
            outline_hit(bow_tie(), 300.0, 100.0, center, Point::new(1.0, 0.0)),
            190.0,
            50.0,
        );
        assert_point(
            outline_hit(bow_tie(), 300.0, 100.0, center, Point::new(-1.0, 0.0)),
            110.0,
            50.0,
        );
        assert_point(
            outline_hit(bow_tie(), 300.0, 100.0, center, Point::new(0.0, -1.0)),
            150.0,
            0.0,
        );
        assert_point(
            outline_hit(bow_tie(), 300.0, 100.0, center, Point::new(0.0, 1.0)),
            150.0,
            100.0,
        );
        // 零向量按向上处理，同样落在图形上
        assert_point(
            outline_hit(bow_tie(), 300.0, 100.0, center, Point::ZERO),
            150.0,
            0.0,
        );
    }

    #[test]
    fn outline_hit_picks_the_outermost_edge_when_the_center_is_outside() {
        // V 形：框中心在缺口里。朝右打，射线先擦过缺口的顶点 (60,30)、再碰到尖角 (100,30)：
        // 朝这个方向来的连接线先碰到的是尖角
        let chevron = ShapeKind::ChevronRight;
        let center = Point::new(50.0, 30.0);
        assert_point(
            outline_hit(chevron, 100.0, 60.0, center, Point::new(1.0, 0.0)),
            100.0,
            30.0,
        );
        assert_point(
            outline_hit(chevron, 100.0, 60.0, center, Point::new(-1.0, 0.0)),
            0.0,
            30.0,
        );
        assert_point(
            outline_hit(chevron, 100.0, 60.0, center, Point::new(0.0, -1.0)),
            50.0,
            5.0,
        );
        assert_point(
            outline_hit(chevron, 100.0, 60.0, center, Point::new(0.0, 1.0)),
            50.0,
            55.0,
        );
        // 斜着打到缺口顶点上（正好穿过顶点）：不算打到轮廓，继续往后找
        let hit = outline_hit(chevron, 100.0, 60.0, center, Point::new(1.0, 0.0));
        assert_point(hit, 100.0, 30.0);
        // 直角三角形：框中心落在斜边上。朝里打从斜边对面的边出去；朝外打换图形内部的重心沿同方向再打，
        // 落在斜边上
        let right_triangle = ShapeKind::RightTriangle;
        let center = Point::new(60.0, 50.0);
        assert_point(
            outline_hit(right_triangle, 120.0, 100.0, center, Point::new(0.0, 1.0)),
            60.0,
            100.0,
        );
        assert_point(
            outline_hit(right_triangle, 120.0, 100.0, center, Point::new(-1.0, 0.0)),
            0.0,
            50.0,
        );
        let up = outline_hit(right_triangle, 120.0, 100.0, center, Point::new(0.0, -1.0));
        assert_point(up, 40.0, 100.0 / 3.0);
        let right = outline_hit(right_triangle, 120.0, 100.0, center, Point::new(1.0, 0.0));
        assert_point(right, 80.0, 200.0 / 3.0);
        // 折线箭头：框中心在图形外面的空当里。朝上先穿过箭头下缘再进图形，取最外侧的边（箭头上沿）；
        // 朝下完全没有轮廓，从重心沿同方向打，落在箭杆底边
        let bent = ShapeKind::BentArrow;
        let center = Point::new(40.0, 40.0);
        assert_point(
            outline_hit(bent, 80.0, 80.0, center, Point::new(0.0, -1.0)),
            40.0,
            5.0,
        );
        let down = outline_hit(bent, 80.0, 80.0, center, Point::new(0.0, 1.0));
        assert_point(down, down.x, 80.0);
        assert!(down.x > 0.0 && down.x < 30.0, "{down:?}");
        // 起点在框外、射线打不到框：取轮廓上离起点最近的点
        let away = outline_hit(
            ShapeKind::Triangle,
            120.0,
            80.0,
            Point::new(-50.0, -50.0),
            Point::new(-1.0, -1.0),
        );
        assert_point(away, 44.4, 20.8);
    }

    #[test]
    fn outline_hit_treats_open_paths_as_open() {
        // 左括号：朝右那条射线从两条横臂之间穿出去，没有线可打——不会把「末点回到起点」那条
        // 并不存在的竖线当成交点去量距离；回退落在视觉框的右边
        let bracket = ShapeKind::BracketLeft;
        let center = Point::new(15.0, 50.0);
        let right = outline_hit(bracket, 30.0, 100.0, center, Point::new(1.0, 0.0));
        assert_point(right, 30.0, 50.0);
        // 它离画出来的三条线都不近：这条回退是「框上的点」，不是「线上的点」
        let outline = outline_subpaths(bracket, 30.0, 100.0);
        let mut nearest = f64::MAX;
        for (a, b) in outline[0].segments() {
            nearest = nearest.min(
                right.dist(crate::engine::geom::hit::closest_point_on_segment(
                    right, a, b,
                )),
            );
        }
        assert!(nearest > 20.0, "{nearest}");
        // 其余三个方向都落在画出来的线上
        assert_point(
            outline_hit(bracket, 30.0, 100.0, center, Point::new(0.0, -1.0)),
            15.0,
            0.0,
        );
        assert_point(
            outline_hit(bracket, 30.0, 100.0, center, Point::new(0.0, 1.0)),
            15.0,
            100.0,
        );
        assert_point(
            outline_hit(bracket, 30.0, 100.0, center, Point::new(-1.0, 0.0)),
            0.0,
            50.0,
        );
    }

    #[test]
    fn every_builtin_symbol_gets_four_distinct_ports_on_its_figure() {
        for def in ALL {
            // 默认尺寸、拉扁拉长、缩小到很小：尺寸怎么变，四个胶点都分开落在图形上
            for (w, h) in [
                (def.width, def.height),
                (def.width * 3.0, def.height * 0.5),
                (def.width * 0.4, def.height * 4.0),
                (12.0, 12.0),
            ] {
                let center = Point::new(w / 2.0, h / 2.0);
                let ports: Vec<Point> = PORT_DIRECTIONS_FOR_TEST
                    .iter()
                    .map(|dir| outline_hit(def.kind, w, h, center, *dir))
                    .collect();
                let outline = outline_subpaths(def.kind, w, h);
                let frame = Geometry::from(def.kind).visual_box(w, h);
                for (index, port) in ports.iter().enumerate() {
                    // 胶点要么在线上，要么在视觉框的边上（缺口朝外的那一侧没有线可落）
                    let on_stroke = outline.iter().any(|subpath| {
                        subpath.segments().any(|(a, b)| {
                            port.dist(crate::engine::geom::hit::closest_point_on_segment(
                                *port, a, b,
                            )) < 1e-5
                        })
                    });
                    let on_frame = close(port.x, frame.0)
                        || close(port.x, frame.0 + frame.2)
                        || close(port.y, frame.1)
                        || close(port.y, frame.1 + frame.3);
                    assert!(
                        on_stroke || on_frame,
                        "{} @ {w}×{h} 的 {index} 号胶点 {port:?} 既不在轮廓上也不在视觉框 {frame:?} 边上",
                        def.kind.id()
                    );
                    for (other_index, other) in ports.iter().enumerate().skip(index + 1) {
                        assert!(
                            port.dist(*other) > 1e-6,
                            "{} @ {w}×{h} 的 {index} 号与 {other_index} 号胶点重合在 {port:?}",
                            def.kind.id()
                        );
                    }
                }
            }
        }
    }

    const PORT_DIRECTIONS_FOR_TEST: [Point; 4] = [
        Point::new(0.0, -1.0),
        Point::new(1.0, 0.0),
        Point::new(0.0, 1.0),
        Point::new(-1.0, 0.0),
    ];

    #[test]
    fn degenerate_sizes_never_panic() {
        // 宽高退化成 0、为负、不是数：各项推导都不 panic；尺寸有限的那些情况结果也是有限的
        use crate::engine::geom::hit::hit_shape;
        use crate::engine::model::ElementBase;
        let directions = [
            Point::new(0.0, -1.0),
            Point::new(1.0, 0.0),
            Point::new(0.0, 1.0),
            Point::new(-1.0, 0.0),
            Point::new(3.0, 7.0),
        ];
        for def in ALL {
            for (width, height) in [
                (0.0f64, 0.0f64),
                (0.0, 40.0),
                (-120.0, -60.0),
                (120.0, -60.0),
                (f64::NAN, 50.0),
                (f64::INFINITY, 50.0),
                (1.0, 1.0),
            ] {
                let geometry = Geometry::from(def.kind);
                let finite_expected = width.is_finite() && height.is_finite();
                for (flip_h, flip_v) in [(false, false), (true, false), (false, true), (true, true)]
                {
                    let view = geometry.flipped(flip_h, flip_v);
                    let check = |what: &str, point: Point| {
                        assert!(
                            !finite_expected || (point.x.is_finite() && point.y.is_finite()),
                            "{:?} @ {width}×{height} 的{what}给出 {point:?}",
                            def.kind
                        );
                    };
                    let _ = view.corner_radius(width, height);
                    for (x, y, w, h) in [
                        view.visual_box(width, height),
                        view.text_rect(width, height),
                    ] {
                        check("视觉框 / 文字区", Point::new(x, y));
                        check("视觉框 / 文字区", Point::new(w, h));
                    }
                    let center = Point::new(width / 2.0, height / 2.0);
                    for direction in directions {
                        check("连接点", view.outline_hit(width, height, center, direction));
                        check(
                            "外来射线的落点",
                            view.outline_hit(
                                width,
                                height,
                                center.add(direction.scale(50.0)),
                                direction,
                            ),
                        );
                    }
                    let base = ElementBase {
                        id: "d".to_string(),
                        x: 0.0,
                        y: 0.0,
                        width,
                        height,
                        rotation: 0.0,
                        locked: false,
                        flip_h,
                        flip_v,
                        group_id: None,
                        layer_id: None,
                        protection: Default::default(),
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
                    };
                    for filled in [true, false] {
                        for direction in directions {
                            hit_shape(
                                &base,
                                geometry.clone(),
                                0.0,
                                center.add(direction),
                                filled,
                                3.0,
                            );
                        }
                        hit_shape(
                            &base,
                            geometry.clone(),
                            0.0,
                            Point::new(f64::NAN, 1.0),
                            filled,
                            3.0,
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn flipped_view_mirrors_every_derivation() {
        // 不对称的符号：翻转视图里沿「显示坐标的方向」打到的点，等于在没翻转的几何上沿
        // 镜像过去的方向打、再把结果镜像回来（轮廓翻过去，周界上的点跟着翻过去）
        for kind in [
            ShapeKind::ArrowRight,
            ShapeKind::ChevronRight,
            ShapeKind::CalloutRectangle,
            ShapeKind::Data,
            ShapeKind::ManualInput,
            ShapeKind::BentArrow,
            ShapeKind::Note,
        ] {
            let (w, h) = (kind.def().width, kind.def().height);
            let geometry = Geometry::from(kind);
            let center = Point::new(w / 2.0, h / 2.0);
            for direction in [
                Point::new(1.0, 0.0),
                Point::new(0.0, -1.0),
                Point::new(10.0, -40.0),
                Point::new(-7.0, 3.0),
                Point::new(1.0, 1.0),
            ] {
                // 朝右打到翻转后的图形（箭头朝左）上：落在显示坐标右边的箭杆尾部，不是镜像前右边的尖角
                if kind == ShapeKind::ArrowRight && direction == Point::new(1.0, 0.0) {
                    assert_point(
                        geometry
                            .flipped(true, false)
                            .outline_hit(w, h, center, direction),
                        120.0,
                        30.0,
                    );
                    assert_point(
                        geometry.flipped(true, false).outline_hit(
                            w,
                            h,
                            center,
                            Point::new(-1.0, 0.0),
                        ),
                        0.0,
                        30.0,
                    );
                }
                let mirrored = |view: &Flipped| {
                    let in_path = view.map(w, h, center);
                    let path_direction = Point::new(
                        if view.flip_h {
                            -direction.x
                        } else {
                            direction.x
                        },
                        if view.flip_v {
                            -direction.y
                        } else {
                            direction.y
                        },
                    );
                    view.map(
                        w,
                        h,
                        outline_hit(view.geometry().clone(), w, h, in_path, path_direction),
                    )
                };
                assert_eq!(
                    geometry
                        .flipped(true, false)
                        .outline_hit(w, h, center, direction),
                    mirrored(&geometry.flipped(true, false))
                );
                assert_eq!(
                    geometry
                        .flipped(false, true)
                        .outline_hit(w, h, center, direction),
                    mirrored(&geometry.flipped(false, true))
                );
                assert_eq!(
                    geometry
                        .flipped(true, true)
                        .outline_hit(w, h, center, direction),
                    mirrored(&geometry.flipped(true, true))
                );
                // 不翻转的视图就是原样
                assert_eq!(
                    geometry
                        .flipped(false, false)
                        .outline_hit(w, h, center, direction),
                    outline_hit(geometry.clone(), w, h, center, direction)
                );
            }
            // 零向量在视图里同样按「显示坐标的向上」处理：上下翻转后它在路径坐标里是向下，
            // 打到的点翻回显示坐标还是图形的上边
            let up = outline_hit(geometry.clone(), w, h, center, Point::new(0.0, -1.0));
            let down = outline_hit(geometry.clone(), w, h, center, Point::new(0.0, 1.0));
            assert_eq!(
                geometry
                    .flipped(true, false)
                    .outline_hit(w, h, center, Point::ZERO),
                Point::new(w - up.x, up.y)
            );
            assert_eq!(
                geometry
                    .flipped(false, true)
                    .outline_hit(w, h, center, Point::ZERO),
                Point::new(down.x, h - down.y)
            );
            assert_eq!(
                geometry
                    .flipped(true, true)
                    .outline_hit(w, h, center, Point::ZERO),
                Point::new(w - down.x, h - down.y)
            );
        }
    }
}
