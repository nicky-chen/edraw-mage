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
use crate::engine::model::{Script, TextProps, TextStyle};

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

/// 「缩小文字以适应」的字号下限：装不下也停在这里（宁可溢出一点，不能看不见字）。
pub const MIN_SHRINK_FONT: f64 = 6.0;
/// 二分找「装得下的最大字号」的精度（pt）。
const SHRINK_PRECISION: f64 = 0.5;

/// 文字装不下时缩小字号以适应容器：在 [`MIN_SHRINK_FONT`] 与当前字号之间二分找最大的
/// 装得下的字号，返回缩小后的完整样式（基准是上下标缩小之后的字号——那本来就是渲染字号）。
/// `None` 表示不用缩：装得下、竖排（列式排版，缩字号的语义不同）、空文字，或字号已经不大于下限。
/// 容器大小不随文字变；高度跟随由 `AutoFit::ResizeShape` 承担，不在这里做。
/// `inner_w` / `inner_h` 是扣掉内边距后的可用宽高；关着自动换行时按「每段一行、
/// 最宽行也要放得下」判定，开着就只看折行后的总高。
pub fn shrink_style_to_fit(
    measurer: &dyn TextMeasurer,
    text: &TextProps,
    inner_w: f64,
    inner_h: f64,
) -> Option<TextStyle> {
    let (style, _) = script_adjusted(&text.style);
    if style.vertical() || text.content.trim().is_empty() {
        return None;
    }
    let base = style.font_size;
    let wrapped = |font_size: f64| {
        let mut probe = style.clone();
        probe.font_size = font_size;
        let width = if text.wrap { inner_w } else { f64::INFINITY };
        let laid = layout_text(measurer, &probe, &text.content, width);
        laid.height <= inner_h + 1e-6
            && (text.wrap || laid.widths.iter().all(|w| *w <= inner_w + 1e-6))
    };
    // 当前字号装得下、或已经不大于下限（装不下也没得更小）：不缩，保持原字号。
    // 字号越大行越高，`wrapped` 随字号单调递减，二分找得到临界。
    if wrapped(base) || base <= MIN_SHRINK_FONT {
        return None;
    }
    // 下限也装不下：停在下限（宁可溢出一点），否则在两者之间二分。
    let best = if !wrapped(MIN_SHRINK_FONT) {
        MIN_SHRINK_FONT
    } else {
        let (mut low, mut high) = (MIN_SHRINK_FONT, base);
        while high - low > SHRINK_PRECISION {
            let mid = (low + high) / 2.0;
            if wrapped(mid) {
                low = mid;
            } else {
                high = mid;
            }
        }
        low
    };
    let mut shrunk = style;
    shrunk.font_size = best.min(base);
    Some(shrunk)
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

#[cfg(test)]
mod shrink_tests {
    use super::*;
    use crate::engine::model::{AutoFit, WritingMode};

    /// 默认样式（10pt）的文字；`auto_fit` 由调用方在断言里不依赖——函数本身不看它。
    fn props(content: &str, wrap: bool) -> TextProps {
        TextProps {
            content: content.to_string(),
            style: TextStyle::default(),
            wrap,
            auto_fit: AutoFit::ShrinkText,
        }
    }

    #[test]
    fn shrink_is_a_noop_when_the_text_fits() {
        // "AAAAA" 单行 25pt 宽、12pt 高：盒子 40×20 装得下，不缩。
        let before = props("AAAAA", true);
        let after = shrink_style_to_fit(&FakeMeasurer, &before, 40.0, 20.0);
        assert_eq!(after, None);
    }

    #[test]
    fn shrink_finds_the_largest_font_that_fits() {
        // 高度限到 9pt：单行需要 1.2 × size ≤ 9 → size ≤ 7.5。二分收敛到 7.25..=7.5。
        let before = props("AAAAA", true);
        let shrunk =
            shrink_style_to_fit(&FakeMeasurer, &before, 40.0, 9.0).expect("装不下应当缩小");
        let size = shrunk.font_size;
        assert!((MIN_SHRINK_FONT..=10.0).contains(&size), "{size}");
        assert!(size <= 7.5 + 1e-9, "不应缩过头：{size}");
        let laid = layout_text(&FakeMeasurer, &shrunk, "AAAAA", 40.0);
        assert!(laid.height <= 9.0 + 1e-6, "缩完应当装得下：{}", laid.height);
    }

    #[test]
    fn shrink_stops_at_the_floor_when_nothing_fits() {
        // 高度只装得下不到半行：怎么缩都装不下，停在下限 6pt。
        let before = props("AAAA", true);
        let shrunk = shrink_style_to_fit(&FakeMeasurer, &before, 40.0, 3.0)
            .expect("装不下应当给出缩小的样式");
        assert_eq!(shrunk.font_size, MIN_SHRINK_FONT);
    }

    #[test]
    fn shrink_honors_the_widest_line_when_wrap_is_off() {
        // 不换行时每段一行：高不是问题，最宽行 2.5 × size ≤ 18 → size ≤ 7.2。
        let before = props("AAAAA", false);
        let shrunk =
            shrink_style_to_fit(&FakeMeasurer, &before, 18.0, 100.0).expect("最宽行放不下应当缩小");
        let size = shrunk.font_size;
        assert!(size <= 7.2 + 1e-9, "不应缩过头：{size}");
        let laid = layout_text(&FakeMeasurer, &shrunk, "AAAAA", f64::INFINITY);
        assert!(
            laid.widths.iter().all(|w| *w <= 18.0 + 1e-6),
            "缩完最宽行应当放得下"
        );
    }

    #[test]
    fn shrink_leaves_vertical_and_empty_text_alone() {
        let mut vertical = props("竖排", true);
        vertical.style.writing_mode = Some(WritingMode::VerticalRl);
        assert_eq!(
            shrink_style_to_fit(&FakeMeasurer, &vertical, 1.0, 1.0),
            None
        );
        assert_eq!(
            shrink_style_to_fit(&FakeMeasurer, &props("", true), 1.0, 1.0),
            None
        );
    }

    #[test]
    fn shrink_applies_below_the_script_scale_not_the_original_size() {
        // 上下标先把字号缩到 6（10 × 0.6）：基准不大于下限，装不下也不再缩。
        let mut scripted = props("AAAA", true);
        scripted.style.script = Script::Superscript;
        assert_eq!(
            shrink_style_to_fit(&FakeMeasurer, &scripted, 2.0, 3.0),
            None,
            "基准已是下限，装不下也保持原样"
        );
        // 下标同理；普通文字同一盒子会缩（对照组：同一盒子非上下标能给出缩小的样式）。
        let plain = shrink_style_to_fit(&FakeMeasurer, &props("AAAA", true), 20.0, 4.0);
        assert!(plain.is_some(), "非上下标在同样高度下应当缩小");
    }
}
