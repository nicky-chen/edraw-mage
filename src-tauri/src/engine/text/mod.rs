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

use crate::engine::model::TextStyle;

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
