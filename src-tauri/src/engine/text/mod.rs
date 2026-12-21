//! 文本排版：换行与行盒布局。度量通过 [`TextMeasurer`] 注入——生产实现读系统字体，
//! 测试用确定性的假度量，同一套算法两边可测。

pub mod system;
pub mod vector;
pub mod vertical;
mod wrap;

// render（阶段 2-6）会从这些路径取；命令层接入前非测试构建暂未使用
#[cfg_attr(not(test), allow(unused_imports))]
pub use system::SystemFonts;
#[cfg_attr(not(test), allow(unused_imports))]
pub use wrap::layout_text;
pub(crate) use wrap::visit_runs;
#[cfg_attr(not(test), allow(unused_imports))]
pub use wrap::LaidOutText;

use crate::engine::geom::Point;
use crate::engine::model::{Script, TextStyle};

/// 上下标文字的字号缩到原来的这么多（与常用字体脚本字形的大小相当）。
pub const SCRIPT_SCALE: f64 = 0.6;
/// 上标基线抬升、下标基线下沉的距离（相对原字号）。
pub const SUPERSCRIPT_RAISE: f64 = 0.33;
pub const SUBSCRIPT_LOWER: f64 = 0.2;

/// 上下标文字的排版样式：返回（缩小字号后的样式, 基线位移）。位移向上为正，普通文字为 0。
pub fn script_adjusted(style: &TextStyle) -> (TextStyle, f64) {
    match style.script {
        Script::None => (style.clone(), 0.0),
        Script::Superscript => {
            let mut smaller = style.clone();
            smaller.font_size *= SCRIPT_SCALE;
            (smaller, style.font_size * SUPERSCRIPT_RAISE)
        }
        Script::Subscript => {
            let mut smaller = style.clone();
            smaller.font_size *= SCRIPT_SCALE;
            (smaller, -style.font_size * SUBSCRIPT_LOWER)
        }
    }
}

/// 字体度量。实现方负责缓存；只被排版调用，不做 IO 假设。
pub trait TextMeasurer {
    /// 单行文本的宽度（pt）。多次调用、同一文本应当返回相同结果。
    fn measure(&self, font: &TextStyle, text: &str) -> f64;

    /// 行高（pt）。默认字号 × 1.2，与参考软件的默认行距一致。
    fn line_height(&self, font: &TextStyle) -> f64 {
        font.font_size * 1.2
    }

    /// 字体的竖直度量（字体单位，y 向上为正）。排版只用得到行宽，所以默认没有；
    /// 读真实字体文件的实现给它——导出矢量 PDF 时按它把字形的基线摆到行里
    /// （界面里是 SVG 的 `dominant-baseline: central`，换算见 `engine::export`）。
    fn font_metrics(&self, _font: &TextStyle) -> Option<FontMetrics> {
        None
    }

    /// 一个字的字形轮廓与水平步进（字体单位，y 向上为正）。主字体没有这个字时实现方走
    /// 与度量同一条回退链；哪里都没有返回 `None`（调用方按估宽跳过）。
    /// 只有读真实字体文件的实现给：导出 PDF 时把文字转成路径填充。
    fn glyph_outline(&self, _font: &TextStyle, _ch: char) -> Option<GlyphOutline> {
        None
    }
}

/// 测试用度量：半角字符按 0.5 字宽、全角按 1 字宽计。确定性、无 IO。
#[derive(Debug, Default, Clone, Copy)]
pub struct FakeMeasurer;

impl TextMeasurer for FakeMeasurer {
    fn measure(&self, font: &TextStyle, text: &str) -> f64 {
        let units: f64 = text
            .chars()
            .map(|c| if c.is_ascii() { 0.5 } else { 1.0 })
            .sum();
        units * font.font_size
    }
}

/// 字形轮廓的一段指令（字体单位，y 向上为正）。与 ttf-parser 的轮廓回调一一对应。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum OutlineCmd {
    Move(Point),
    Line(Point),
    /// 二次贝塞尔：控制点、终点。
    Quad(Point, Point),
    /// 三次贝塞尔：两个控制点、终点。
    Cubic(Point, Point, Point),
    Close,
}

/// 一个字的字形轮廓：路径指令、水平步进与字体的 units-per-em（都是字体单位）。
/// 步进与 [`TextMeasurer::measure`] 里这个字占的宽度同源，导出时字距才与排版一致。
#[derive(Debug, Clone, PartialEq)]
pub struct GlyphOutline {
    pub cmds: Vec<OutlineCmd>,
    pub advance: f64,
    pub units_per_em: f64,
}

/// 字体的竖直度量（字体单位，y 向上为正）。`ascender` / `descender` 定基线，
/// `underline` / `strikeout` 是（位置, 线粗）；字体没给这两条线的度量时为 `None`。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FontMetrics {
    pub units_per_em: f64,
    pub ascender: f64,
    pub descender: f64,
    pub underline: Option<(f64, f64)>,
    pub strikeout: Option<(f64, f64)>,
}
