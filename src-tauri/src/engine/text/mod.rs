//! 文本排版：换行与行盒布局。度量通过 [`TextMeasurer`] 注入——生产实现读系统字体，
//! 测试用确定性的假度量，同一套算法两边可测。

pub mod system;
mod wrap;

// render（阶段 2-6）会从这些路径取；命令层接入前非测试构建暂未使用
#[cfg_attr(not(test), allow(unused_imports))]
pub use system::SystemFonts;
#[cfg_attr(not(test), allow(unused_imports))]
pub use wrap::layout_text;
#[cfg_attr(not(test), allow(unused_imports))]
pub use wrap::LaidOutText;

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
