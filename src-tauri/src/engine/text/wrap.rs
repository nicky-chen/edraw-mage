//! 换行与行盒布局：贪心逐单元折行 + 中西文禁则。
//!
//! 断行单元有两类：拉丁词（可打印 ASCII 连成的整体，内部不可断）和 CJK / 全角
//! 单字符（单元之间可断）。禁则（kinsoku）：行首不出现收尾标点（挂到上一行尾，
//! 即悬挂标点），行尾不出现开头标点（带下来当下一行行首）。折行处的词尾空格丢弃；
//! 显式换行永远生效。装不下的超宽单元独占一行（文本框自动撑开是上层的事）。

use super::TextMeasurer;
use crate::engine::model::{ListStyle, TextStyle};

/// 排好的文本块：行文本、行宽、行高与总尺寸。
#[derive(Debug, Clone, PartialEq)]
pub struct LaidOutText {
    pub lines: Vec<String>,
    pub widths: Vec<f64>,
    /// 每一行左侧的缩进（列表续行与正文起点对齐）；普通文本全为 0。
    pub indents: Vec<f64>,
    pub line_height: f64,
    /// 最宽一行的宽度（悬挂标点可能超出 `max_width`）。
    pub width: f64,
    pub height: f64,
}

/// 单个断行单元。
#[derive(Debug, PartialEq)]
struct Unit {
    text: String,
    width: f64,
    kind: Kind,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
enum Kind {
    /// 普通内容（可断）。
    Normal,
    /// 拉丁词（内部不可断；含粘住的 ASCII 标点）。
    Word,
    /// 收尾标点：不能出现在行首。
    Closing,
    /// 开头标点：不能出现在行尾。
    Opening,
}

/// 禁则字符表（全角 / CJK 标点；ASCII 标点已粘在词里，不参与禁则）。
const CLOSING: &str = "，。、；：？！）】》〉」』…—·％‰°";
const OPENING: &str = "（【《〈「『‘“";

fn classify(c: char) -> Kind {
    if CLOSING.contains(c) {
        Kind::Closing
    } else if OPENING.contains(c) {
        Kind::Opening
    } else {
        Kind::Normal
    }
}

/// 把一段（不含换行符的）文本切成断行单元。
fn tokenize(measurer: &dyn TextMeasurer, font: &TextStyle, text: &str) -> Vec<Unit> {
    let mut units: Vec<Unit> = Vec::new();
    let mut word = String::new();
    let flush_word = |word: &mut String, units: &mut Vec<Unit>| {
        if !word.is_empty() {
            units.push(Unit {
                width: measurer.measure(font, word),
                text: std::mem::take(word),
                kind: Kind::Word,
            });
        }
    };
    for c in text.chars() {
        if c.is_ascii() && !c.is_ascii_whitespace() {
            word.push(c);
        } else {
            flush_word(&mut word, &mut units);
            if c.is_ascii_whitespace() {
                // 空格 / 制表符按一个可丢弃单元处理（折行时随 trim 消失）
                units.push(Unit {
                    width: measurer.measure(font, " "),
                    text: c.to_string(),
                    kind: Kind::Normal,
                });
            } else {
                units.push(Unit {
                    width: measurer.measure(font, &c.to_string()),
                    text: c.to_string(),
                    kind: classify(c),
                });
            }
        }
    }
    flush_word(&mut word, &mut units);
    units
}

/// 对一段的单元做贪心折行，产出若干行（行尾空白已去掉）。
fn wrap_paragraph(
    measurer: &dyn TextMeasurer,
    font: &TextStyle,
    units: &[Unit],
    max_width: f64,
    lines: &mut Vec<String>,
) {
    let mut line = String::new();
    let mut line_width = 0.0;
    let mut index = 0;
    while index < units.len() {
        let unit = &units[index];
        if line_width + unit.width <= max_width || line.is_empty() {
            // 空行至少收一个单元：超宽的词独占一行
            line.push_str(&unit.text);
            line_width += unit.width;
            index += 1;
            continue;
        }
        // 放不下：折行。
        // ① 行首禁则：连续的收尾标点悬挂在当前行尾
        let mut hung = String::new();
        while index < units.len() && units[index].kind == Kind::Closing {
            hung.push_str(&units[index].text);
            index += 1;
        }
        // ② 行尾禁则：当前行末尾的开头标点带下去当下一行行首
        let mut carried = String::new();
        while line
            .chars()
            .last()
            .is_some_and(|c| classify(c) == Kind::Opening)
        {
            let c = line.pop().expect("刚检查过非空");
            carried.insert(0, c);
        }
        line.push_str(&hung);
        lines.push(line.trim_end().to_string());
        line = carried;
        line_width = measurer.measure(font, &line);
        // 折行处的空格直接丢弃：不留到新行行首，更不能单独占一行
        while index < units.len()
            && line.is_empty()
            && units[index].text.chars().all(char::is_whitespace)
        {
            index += 1;
        }
    }
    // 段落没有单元（空段落照给一行），或者末行有内容才推：悬挂标点吃光单元时
    // 循环里已经把内容全部落行，这里不能再多推一个空行
    if units.is_empty() || !line.is_empty() {
        lines.push(line.trim_end().to_string());
    }
}

/// 排版文本：换行、行宽、行高与总尺寸。
/// `max_width` 是可用宽度（pt）；非正宽度退化为「每行一个单元」。
pub fn layout_text(
    measurer: &dyn TextMeasurer,
    font: &TextStyle,
    text: &str,
    max_width: f64,
) -> LaidOutText {
    // 排版行高 = 字体行高 × 行距倍数（0.5–4 倍之间）
    let line_height = measurer.line_height(font) * font.line_height.clamp(0.5, 4.0);
    let mut lines: Vec<String> = Vec::new();
    let mut indents: Vec<f64> = Vec::new();
    for (number, paragraph) in text.split('\n').enumerate() {
        // 列表：每段首行带符号（占一段缩进），续行从正文起点排
        let marker = match font.list {
            ListStyle::None => None,
            ListStyle::Bullet => Some("• ".to_string()),
            ListStyle::Decimal => Some(format!("{}. ", number + 1)),
        };
        let mut wrapped = Vec::new();
        match &marker {
            None => {
                let units = tokenize(measurer, font, paragraph);
                wrap_paragraph(measurer, font, &units, max_width, &mut wrapped);
                indents.extend(std::iter::repeat_n(0.0, wrapped.len()));
            }
            Some(marker) => {
                let marker_width = measurer.measure(font, marker);
                let units = tokenize(measurer, font, paragraph.trim_start());
                wrap_paragraph(
                    measurer,
                    font,
                    &units,
                    (max_width - marker_width).max(0.0),
                    &mut wrapped,
                );
                if let Some(first) = wrapped.first_mut() {
                    *first = format!("{marker}{first}");
                }
                for index in 0..wrapped.len() {
                    indents.push(if index == 0 { 0.0 } else { marker_width });
                }
            }
        }
        lines.extend(wrapped);
    }
    let widths: Vec<f64> = lines
        .iter()
        .map(|line| measurer.measure(font, line))
        .collect();
    let width = widths
        .iter()
        .zip(&indents)
        .map(|(line_width, indent)| line_width + indent)
        .fold(0.0, f64::max);
    let height = lines.len() as f64 * line_height;
    LaidOutText {
        lines,
        widths,
        indents,
        line_height,
        width,
        height,
    }
}

#[cfg(test)]
mod tests {
    // 从父模块的再导出路径取（与未来 render 的用法一致），保证再导出不是死代码
    use crate::engine::model::{ListStyle, TextStyle};
    use crate::engine::text::{layout_text, FakeMeasurer, LaidOutText};

    /// 默认 10pt：半角 5pt、全角 10pt。
    fn layout(text: &str, max_width: f64) -> LaidOutText {
        let font = TextStyle {
            font_family: "test".to_string(),
            font_size: 10.0,
            ..TextStyle::default()
        };
        layout_text(&FakeMeasurer, &font, text, max_width)
    }

    #[test]
    fn latin_wraps_by_word() {
        let laid = layout("hello world foo", 30.0);
        assert_eq!(laid.lines, ["hello", "world", "foo"]);
        assert_eq!(laid.widths, [25.0, 25.0, 15.0]);
        assert_eq!(laid.width, 25.0);
        assert_eq!(laid.line_height, 12.0);
        assert_eq!(laid.height, 36.0);
    }

    #[test]
    fn explicit_newlines_always_win() {
        let laid = layout("ab\ncd", 100.0);
        assert_eq!(laid.lines, ["ab", "cd"]);
        // 空行也是一行
        let with_blank = layout("a\n\nb", 100.0);
        assert_eq!(with_blank.lines, ["a", "", "b"]);
    }

    #[test]
    fn empty_text_yields_one_empty_line() {
        let laid = layout("", 100.0);
        assert_eq!(laid.lines, [""]);
        assert_eq!(laid.height, 12.0);
        assert_eq!(laid.width, 0.0);
    }

    #[test]
    fn cjk_wraps_char_by_char() {
        let laid = layout("流程图设计", 30.0);
        assert_eq!(laid.lines, ["流程图", "设计"]);
        // 中英混排：词是整体、汉字逐字
        let mixed = layout("OK 流程图", 30.0);
        assert_eq!(mixed.lines, ["OK 流", "程图"]);
        let tighter = layout("OK 流程图", 20.0);
        assert_eq!(tighter.lines, ["OK", "流程", "图"]);
    }

    #[test]
    fn closing_punctuation_hangs_on_the_previous_line() {
        let laid = layout("一二三，四", 30.0);
        assert_eq!(laid.lines, ["一二三，", "四"]);
        // 悬挂让行宽超出可用宽度
        assert_eq!(laid.width, 40.0);
        // 连续收尾标点一起悬挂
        let double = layout("一二三。）", 30.0);
        assert_eq!(double.lines, ["一二三。）"]);
    }

    #[test]
    fn opening_punctuation_moves_to_the_next_line() {
        let laid = layout("一二（三四", 30.0);
        assert_eq!(laid.lines, ["一二", "（三四"]);
        // 连续开头标点整体下移
        let double = layout("一二（（三", 30.0);
        assert_eq!(double.lines, ["一二", "（（三"]);
    }

    #[test]
    fn oversized_word_occupies_its_own_line() {
        let laid = layout("abcdefghij", 30.0);
        assert_eq!(laid.lines, ["abcdefghij"]);
        assert_eq!(laid.width, 50.0);
        // 前面的行照常折行，超宽词独占
        let mixed = layout("no abcdefghij yes", 30.0);
        assert_eq!(mixed.lines, ["no", "abcdefghij", "yes"]);
    }

    #[test]
    fn trailing_spaces_are_dropped_at_wrap_points() {
        let laid = layout("aa   bb", 25.0);
        assert_eq!(laid.lines, ["aa", "bb"]);
        assert_eq!(laid.widths, [10.0, 10.0]);
        // 行内的空格保留
        let inline = layout("aa bb", 30.0);
        assert_eq!(inline.lines, ["aa bb"]);
    }

    #[test]
    fn non_positive_width_degrades_to_one_unit_per_line() {
        let laid = layout("ab cd", 0.0);
        assert_eq!(laid.lines, ["ab", "cd"]);
    }

    #[test]
    fn line_height_multiplies_the_font_line_height() {
        let font = TextStyle {
            font_family: "test".to_string(),
            font_size: 10.0,
            line_height: 1.5,
            ..TextStyle::default()
        };
        let laid = layout_text(&FakeMeasurer, &font, "a\nb", 100.0);
        assert_eq!(laid.line_height, 18.0);
        assert_eq!(laid.height, 36.0);
        assert_eq!(laid.indents, [0.0, 0.0]);
    }

    #[test]
    fn lists_mark_first_lines_and_indent_continuations() {
        let bullet = TextStyle {
            font_family: "test".to_string(),
            font_size: 10.0,
            list: ListStyle::Bullet,
            ..TextStyle::default()
        };
        // 「• 」宽 15pt；第二段在去掉符号后的宽度里折行，续行缩进到正文起点
        let laid = layout_text(&FakeMeasurer, &bullet, "one\ntwo three four", 60.0);
        assert_eq!(laid.lines, ["• one", "• two three", "four"]);
        assert_eq!(laid.indents, [0.0, 0.0, 15.0]);
        // 总宽按「缩进 + 行宽」算
        assert_eq!(laid.width, 60.0);

        let decimal = TextStyle {
            list: ListStyle::Decimal,
            ..bullet.clone()
        };
        let laid = layout_text(&FakeMeasurer, &decimal, "a\nb\nc", 100.0);
        assert_eq!(laid.lines, ["1. a", "2. b", "3. c"]);
        // 关掉列表就是普通文本
        let plain = TextStyle {
            list: ListStyle::None,
            ..decimal
        };
        assert_eq!(
            layout_text(&FakeMeasurer, &plain, "a\nb", 100.0).lines,
            ["a", "b"]
        );
    }
}
