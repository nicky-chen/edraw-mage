//! 文档模型：唯一事实源。所有类型都进 ts-rs 契约——字段改名等于同时改文件格式与 IPC 契约。
//!
//! 默认值取自参考软件的默认设置：填充白 `#ffffff`、线条与文字 `#191919`、
//! 线宽 1、字体「微软雅黑」10pt、连接线终点带箭头。

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

use super::geom::Point;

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
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Document.ts")]
pub struct Document {
    pub id: String,
    pub title: String,
    pub pages: Vec<Page>,
    pub active_page: usize,
}

impl Document {
    pub fn new(title: impl Into<String>, size: PageSize) -> Self {
        Self {
            id: new_id(),
            title: title.into(),
            pages: vec![Page::new("页面-1", size)],
            active_page: 0,
        }
    }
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
    /// 自动扩展：内容伸出页面时把页面撑大（只变大）。旧文档没有这个字段时按关闭。
    #[serde(default)]
    pub auto_expand: bool,
}

impl Page {
    pub fn new(name: impl Into<String>, size: PageSize) -> Self {
        Self {
            id: new_id(),
            name: name.into(),
            size,
            elements: Vec::new(),
            background: None,
            auto_expand: false,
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
        }
    }
}

/// 页面上的元素。`type` 标签取值：`shape` / `connector` / `text`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/Element.ts")]
pub enum Element {
    Shape(ShapeElement),
    Connector(ConnectorElement),
    Text(TextElement),
}

impl Element {
    pub fn base(&self) -> &ElementBase {
        match self {
            Self::Shape(e) => &e.base,
            Self::Connector(e) => &e.base,
            Self::Text(e) => &e.base,
        }
    }
}

pub use super::shapes::ShapeKind;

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
}

impl ShapeElement {
    /// 新建图形：默认样式（白底、深灰线）；括号这类线形符号默认不填充。
    pub fn new(x: f64, y: f64, width: f64, height: f64, shape: ShapeKind) -> Self {
        let mut style = ShapeStyle::default();
        if !shape.def().filled {
            style.fill = Fill {
                kind: FillKind::None,
                color: None,
            };
        }
        Self {
            base: ElementBase::new(x, y, width, height),
            shape,
            style,
            text: None,
            stencil: None,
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
            Fill {
                kind: FillKind::None,
                color: None,
            }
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
}

/// 连接线的端点：要么钉在某个图形的连接点上，要么是自由坐标点。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/Endpoint.ts")]
pub enum Endpoint {
    Free { point: Point },
    Port { element_id: String, port: PortRef },
}

/// 连接点引用：自动选最近边、按序号，或图形内的归一化坐标（0–1）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PortRef.ts")]
pub enum PortRef {
    Auto,
    Index { index: u32 },
    Ratio { point: Point },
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
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextElement.ts")]
pub struct TextElement {
    pub base: ElementBase,
    pub text: TextProps,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TextProps.ts")]
pub struct TextProps {
    pub content: String,
    pub style: TextStyle,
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
    /// 外阴影；旧文档没有这个字段时按无阴影。
    #[serde(default)]
    pub shadow: Option<Shadow>,
}

impl Default for ShapeStyle {
    fn default() -> Self {
        Self {
            fill: Fill {
                kind: FillKind::Solid,
                color: Some("#ffffff".to_string()),
            },
            stroke: Stroke {
                color: "#191919".to_string(),
                width: 1.0,
                dash: DashStyle::Solid,
            },
            shadow: None,
        }
    }
}

/// 外阴影：颜色、不透明度（0–1）、模糊半径与偏移（pt）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Shadow.ts")]
pub struct Shadow {
    pub color: String,
    pub opacity: f64,
    pub blur: f64,
    pub offset_x: f64,
    pub offset_y: f64,
}

impl Default for Shadow {
    fn default() -> Self {
        Self {
            color: "#000000".to_string(),
            opacity: 0.3,
            blur: 6.0,
            offset_x: 3.0,
            offset_y: 3.0,
        }
    }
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

fn default_line_height() -> f64 {
    1.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Fill.ts")]
pub struct Fill {
    pub kind: FillKind,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/FillKind.ts")]
pub enum FillKind {
    None,
    Solid,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Stroke.ts")]
pub struct Stroke {
    pub color: String,
    pub width: f64,
    pub dash: DashStyle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/DashStyle.ts")]
pub enum DashStyle {
    Solid,
    Dash,
    Dot,
    DashDot,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LineStyle.ts")]
pub struct LineStyle {
    pub color: String,
    pub width: f64,
    pub dash: DashStyle,
    pub begin_arrow: Arrowhead,
    pub end_arrow: Arrowhead,
}

impl Default for LineStyle {
    fn default() -> Self {
        Self {
            color: "#191919".to_string(),
            width: 1.0,
            dash: DashStyle::Solid,
            begin_arrow: Arrowhead::None,
            end_arrow: Arrowhead::Triangle,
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
}

/// 32 位十六进制 id（无连字符），短且对 SVG 的 id 选择器友好。
pub fn new_id() -> String {
    Uuid::new_v4().simple().to_string()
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
            text: TextProps {
                content: "你好".to_string(),
                style: TextStyle::default(),
            },
        });
        assert_eq!(
            serde_json::to_value(&text).expect("serialize")["type"],
            "text"
        );
    }

    #[test]
    fn old_json_without_flip_fields_defaults_to_unflipped() {
        let shape = Element::Shape(ShapeElement::new(
            0.0,
            0.0,
            10.0,
            10.0,
            ShapeKind::Rectangle,
        ));
        let mut json = serde_json::to_value(&shape).expect("serialize");
        let base = json
            .get_mut("base")
            .expect("base")
            .as_object_mut()
            .expect("object");
        base.remove("flip_h");
        base.remove("flip_v");
        let back: Element = serde_json::from_value(json).expect("deserialize");
        assert!(!back.base().flip_h && !back.base().flip_v);
    }

    #[test]
    fn old_json_without_script_and_highlight_defaults_to_plain_text() {
        let mut json = serde_json::to_value(TextStyle::default()).expect("serialize");
        let object = json.as_object_mut().expect("object");
        object.remove("script");
        object.remove("highlight");
        let back: TextStyle = serde_json::from_value(json).expect("deserialize");
        assert_eq!(back.script, Script::None);
        assert_eq!(back.highlight, None);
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
        });
        let json = serde_json::to_string(&connector).expect("serialize");
        assert!(json.contains(r#""kind":"port""#), "{json}");
        assert!(json.contains(r#""kind":"ratio""#), "{json}");
        let back: Element = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, connector);
    }
}
