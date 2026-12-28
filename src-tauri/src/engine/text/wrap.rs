//! 换行与行盒布局：贪心逐单元折行 + 中西文禁则。
//!
//! 断行单元有三类：拉丁词（可打印 ASCII 连成的整体，内部不可断）、CJK / 全角单字符、
//! 整体成一个单元的字素群（带附加符号的字母、零宽连接的表情序列——组合符号不会落单
//! 到行首）。禁则（kinsoku）：行首不出现收尾标点（挂到上一行尾，即悬挂标点），行尾
//! 不出现开头标点（带下来当下一行行首）；全角标点各自成单元，半角标点粘在拉丁词里，
//! 单独出现时才参与禁则。折行处的词尾空格丢弃；显式换行永远生效。整行都放不下的
//! 拉丁词另起一行后按字符拆开（与编辑框的 `overflow-wrap: break-word` 一致）；其余
//! 装不下的超宽单元独占一行。

use unicode_segmentation::UnicodeSegmentation;

use super::TextMeasurer;
use crate::engine::model::{ListFormat, TextStyle};

/// 排好的文本块：行文本、行宽、行高与总尺寸。
#[derive(Debug, Clone, PartialEq)]
pub struct LaidOutText {
    pub lines: Vec<String>,
    pub widths: Vec<f64>,
    /// 自动换行且后面仍有同段正文的行才参与两端对齐。
    pub continued: Vec<bool>,
    /// 每行行盒顶部距文字块顶部的距离，包含显式段落的段前和段后间距。
    pub tops: Vec<f64>,
    /// 每一行左侧的缩进（列表续行与正文起点对齐）。
    pub indents: Vec<f64>,
    pub line_height: f64,
    /// 最宽一行的宽度（悬挂标点可能超出 `max_width`）。
    pub width: f64,
    pub height: f64,
}

/// 单个断行单元。
#[derive(Debug, Clone, PartialEq)]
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

impl Unit {
    /// 可丢弃的空白单元（空格 / 制表符）：折行处不留到新行行首。
    fn is_space(&self) -> bool {
        self.kind == Kind::Normal && self.text.chars().all(char::is_whitespace)
    }
}

/// 禁则字符表（全角 / CJK 标点）。
const CLOSING: &str = "，。、；：？！）】》〉」』…—·％‰°";
const OPENING: &str = "（【《〈「『‘“";
/// 半角收尾 / 开头标点：跟在拉丁字母后面时粘在词里；单独出现（前后是汉字或空白）才参与禁则。
/// 引号开合两可，不列。
const ASCII_CLOSING: &str = ",.;:!?)]}";
const ASCII_OPENING: &str = "([{";
/// 折行判定的容差（pt）：远小于任何看得出的差别，只吃掉浮点求和顺序带来的误差。
const FIT_TOLERANCE: f64 = 1e-6;

fn classify(c: char) -> Kind {
    if CLOSING.contains(c) {
        Kind::Closing
    } else if OPENING.contains(c) {
        Kind::Opening
    } else {
        Kind::Normal
    }
}

/// 单独出现的半角标点的类别：整段都是收尾 / 开头标点才参与禁则，混着字母的照旧是普通的词。
fn word_kind(word: &str) -> Kind {
    if word.chars().all(|c| ASCII_CLOSING.contains(c)) {
        Kind::Closing
    } else if word.chars().all(|c| ASCII_OPENING.contains(c)) {
        Kind::Opening
    } else {
        Kind::Word
    }
}

/// 度量和渲染按同样的字素边界分段。没有西文字体覆盖时保持整行。
pub(crate) fn visit_runs(font: &TextStyle, text: &str, mut visit: impl FnMut(&TextStyle, &str)) {
    let Some(family) = font
        .western_font
        .as_ref()
        .filter(|s| !s.is_empty() && **s != font.font_family)
    else {
        visit(font, text);
        return;
    };
    let mut alternate = None;
    let western = |g: &str| {
        matches!(
            g.chars().next(),
            Some(' '..='~' | '\u{a0}'..='\u{24f}' | '\u{1e00}'..='\u{1eff}')
        )
    };
    let mut start = 0;
    let mut latin = false;
    let mut emit = |latin, part: &str| {
        let style: &TextStyle = if latin {
            alternate.get_or_insert_with(|| TextStyle {
                font_family: family.clone(),
                ..font.clone()
            })
        } else {
            font
        };
        visit(style, part);
    };
    for (pos, grapheme) in text.grapheme_indices(true) {
        let next = western(grapheme);
        if pos > 0 && next != latin {
            emit(latin, &text[start..pos]);
            start = pos;
        }
        latin = next;
    }
    emit(latin, &text[start..]);
}

fn measure_text(measurer: &dyn TextMeasurer, font: &TextStyle, text: &str) -> f64 {
    let mut width = 0.0;
    visit_runs(font, text, |style, part| {
        width += measurer.measure(style, part)
    });
    width + font.tracking() * text.graphemes(true).count().saturating_sub(1) as f64
}

fn make_unit(measurer: &dyn TextMeasurer, font: &TextStyle, text: &str, kind: Kind) -> Unit {
    Unit {
        width: measure_text(measurer, font, text),
        text: text.to_string(),
        kind,
    }
}

/// 把一段（不含换行符的）文本切成断行单元。
fn tokenize(measurer: &dyn TextMeasurer, font: &TextStyle, text: &str) -> Vec<Unit> {
    let mut units: Vec<Unit> = Vec::new();
    let mut word = String::new();
    for cluster in text.graphemes(true) {
        // 只有单个 ASCII 字符才粘进拉丁词；多字符的字素群（é、👨‍👩‍👧）整体成一个单元
        if cluster.len() == 1 {
            let c = cluster.as_bytes()[0] as char;
            if c.is_ascii_whitespace() {
                flush_word(measurer, font, &mut word, &mut units);
                // 空格 / 制表符按一个可丢弃单元处理（折行时随 trim 消失）
                units.push(make_unit(measurer, font, cluster, Kind::Normal));
            } else {
                word.push(c);
            }
            continue;
        }
        flush_word(measurer, font, &mut word, &mut units);
        // 空白（不换行空格、全角空格）按一个空格的宽度计
        if cluster.chars().all(char::is_whitespace) {
            units.push(make_unit(measurer, font, " ", Kind::Normal));
            // 宽度按空格算，文字还是它自己
            units.last_mut().expect("刚推入").text = cluster.to_string();
        } else {
            let mut chars = cluster.chars();
            let kind = match (chars.next(), chars.next()) {
                (Some(c), None) => classify(c),
                _ => Kind::Normal,
            };
            units.push(make_unit(measurer, font, cluster, kind));
        }
    }
    flush_word(measurer, font, &mut word, &mut units);
    units
}

fn flush_word(
    measurer: &dyn TextMeasurer,
    font: &TextStyle,
    word: &mut String,
    units: &mut Vec<Unit>,
) {
    if word.is_empty() {
        return;
    }
    let kind = word_kind(word);
    units.push(make_unit(measurer, font, word, kind));
    word.clear();
}

/// 把放不下的拉丁词拆出不超过 `available` 的最长前缀，返回（前缀, 前缀宽度）。
/// 至少取一个字符，保证有进展。
fn split_word<'a>(
    measurer: &dyn TextMeasurer,
    font: &TextStyle,
    text: &'a str,
    available: f64,
) -> (&'a str, f64) {
    let mut width = 0.0;
    let mut end = 0;
    for (offset, c) in text.char_indices() {
        let char_width = measure_text(measurer, font, &text[offset..offset + c.len_utf8()]);
        let char_width = char_width + if offset == 0 { 0. } else { font.tracking() };
        if offset > 0 && width + char_width > available {
            break;
        }
        width += char_width;
        end = offset + c.len_utf8();
    }
    (&text[..end], width)
}

/// 消费掉当前单元：拆开的词先耗完剩余部分，再前进单元表。
fn advance(rest: &mut Option<Unit>, index: &mut usize) {
    if rest.take().is_none() {
        *index += 1;
    }
}

/// 当前行的文字（单元顺次拼接）。
fn line_text(line: &[Unit]) -> String {
    line.iter().map(|unit| unit.text.as_str()).collect()
}

/// 对一段的单元做贪心折行，产出若干行（行尾空白已去掉）。
fn wrap_paragraph(
    measurer: &dyn TextMeasurer,
    font: &TextStyle,
    units: &[Unit],
    continuation_width: f64,
    first_indent: f64,
    lines: &mut Vec<String>,
) {
    let mut line: Vec<Unit> = Vec::new();
    let mut line_width = 0.0;
    let mut index = 0;
    // 超宽拉丁词按字符拆开后还没排的剩余部分
    let mut rest: Option<Unit> = None;
    while let Some(unit) = rest.clone().or_else(|| units.get(index).cloned()) {
        let max_width = if lines.is_empty() {
            (continuation_width - first_indent).max(0.0)
        } else {
            continuation_width.max(0.0)
        };
        let oversized = unit.kind == Kind::Word && unit.width > max_width && max_width > 0.0;
        let gap = if line.is_empty() { 0. } else { font.tracking() };
        // 分段累加的行宽与整行度量可能差几个浮点 ulp：按量出来的宽度再排一次（连接线标注的
        // 块就是这样收缩的），严格比较会把放得下的最后一个单元挤到下一行
        if line_width + gap + unit.width <= max_width + FIT_TOLERANCE {
            line.push(unit);
            line_width += gap + line.last().expect("刚推入").width;
            advance(&mut rest, &mut index);
        } else if oversized && !line.is_empty() {
            // 整行都放不下的词：先另起一行（编辑框的 overflow-wrap: break-word 也是先换行再拆）
            lines.push(line_text(&line).trim_end().to_string());
            line.clear();
            line_width = 0.0;
        } else if line.is_empty() {
            if oversized {
                // 空行也放不下：拆出放得下的一段，原单元换成拆出来的剩余部分，下一行接着排
                let (prefix, prefix_width) = split_word(measurer, font, &unit.text, max_width);
                lines.push(prefix.to_string());
                advance(&mut rest, &mut index);
                // 最后一段拆完就没有剩余了（别留一个空单元，末尾会多出一行空行）
                let remainder = &unit.text[prefix.len()..];
                rest = (!remainder.is_empty()).then(|| Unit {
                    text: remainder.to_string(),
                    width: unit.width - prefix_width - font.tracking(),
                    kind: Kind::Word,
                });
            } else {
                // 空行至少收一个单元：超宽的汉字（可用宽度非正时是任何单元）独占一行
                line_width = unit.width;
                line.push(unit);
                advance(&mut rest, &mut index);
            }
        } else {
            // 放不下：折行。
            // ① 行首禁则：连续的收尾标点悬挂在当前行尾
            let mut hung = String::new();
            while let Some(next) = rest.clone().or_else(|| units.get(index).cloned()) {
                if next.kind != Kind::Closing {
                    break;
                }
                hung.push_str(&next.text);
                advance(&mut rest, &mut index);
            }
            // ② 行尾禁则：当前行末尾的开头标点带下去当下一行行首
            let mut carried: Vec<Unit> = Vec::new();
            while line.last().is_some_and(|last| last.kind == Kind::Opening) {
                carried.insert(0, line.pop().expect("刚检查过非空"));
            }
            let mut text = line_text(&line);
            text.push_str(&hung);
            lines.push(text.trim_end().to_string());
            // 行尾空白去掉后，宽度按留下的内容重算（开头标点已带走）
            line = carried;
            line_width = line.iter().map(|unit| unit.width).sum::<f64>()
                + font.tracking() * line.len().saturating_sub(1) as f64;
            // 折行处的空格直接丢弃：不留到新行行首，更不能单独占一行
            while let Some(next) = rest.clone().or_else(|| units.get(index).cloned()) {
                if !line.is_empty() || !next.is_space() {
                    break;
                }
                advance(&mut rest, &mut index);
            }
        }
    }
    // 段落没有单元（空段落照给一行），或者末行有内容才推：悬挂标点吃光单元时
    // 循环里已经把内容全部落行，这里不能再多推一个空行
    if units.is_empty() || !line.is_empty() {
        lines.push(line_text(&line).trim_end().to_string());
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
    let left = font.indent_left.unwrap_or_default();
    let right = font.indent_right.unwrap_or_default();
    let first = font.indent_first.unwrap_or_default();
    let mut tops = Vec::new();
    let mut continued = Vec::new();
    let mut height = 0.0;
    for (number, paragraph) in text.split('\n').enumerate() {
        // 列表：每段首行带标记（占一段缩进），续行从正文起点排。标记的种类与格式都取自样式：
        // 不成列表就没有，格式没设或与种类对不上按种类的默认格式
        let marker = ListFormat::effective(font.list, font.list_format)
            .map(|format| format.marker(number + 1));
        let mut wrapped = Vec::new();
        let hanging = marker
            .as_ref()
            .map_or(0.0, |s| measure_text(measurer, font, s) + font.tracking());
        let body = if marker.is_some() {
            paragraph.trim_start()
        } else {
            paragraph
        };
        let units = tokenize(measurer, font, body);
        wrap_paragraph(
            measurer,
            font,
            &units,
            max_width - left - right - hanging,
            first,
            &mut wrapped,
        );
        if let (Some(marker), Some(head)) = (marker, wrapped.first_mut()) {
            head.insert_str(0, &marker);
        }
        height += font.space_before.unwrap_or_default();
        for index in 0..wrapped.len() {
            continued.push(index + 1 < wrapped.len());
            indents.push(left + if index == 0 { first } else { hanging });
            tops.push(height);
            height += line_height;
        }
        height += font.space_after.unwrap_or_default();
        lines.extend(wrapped);
    }
    let widths: Vec<f64> = lines
        .iter()
        .map(|line| measure_text(measurer, font, line))
        .collect();
    let width = widths
        .iter()
        .zip(&indents)
        .map(|(line_width, indent)| line_width + indent + right)
        .fold(0.0, f64::max);
    LaidOutText {
        continued,
        tops,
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
    use crate::engine::model::{ListFormat, ListStyle, TextStyle};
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
    fn paragraph_metrics_only_restart_at_hard_breaks() {
        let style = TextStyle {
            indent_left: Some(6.0),
            indent_right: Some(4.0),
            indent_first: Some(10.0),
            space_before: Some(3.0),
            space_after: Some(5.0),
            ..TextStyle::default()
        };
        let laid = layout_text(&FakeMeasurer, &style, "甲乙丙丁戊\n己", 40.0);
        assert_eq!(laid.lines, ["甲乙", "丙丁戊", "己"]);
        assert_eq!(laid.indents, [16.0, 6.0, 16.0]);
        assert_eq!(laid.tops, [3.0, 15.0, 35.0]);
        assert_eq!((laid.width, laid.height), (40.0, 52.0));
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
    fn oversized_word_is_broken_by_character() {
        // 整行都放不下的词按字符拆开，不再撑破文本框
        let laid = layout("abcdefghij", 30.0);
        assert_eq!(laid.lines, ["abcdef", "ghij"]);
        assert_eq!(laid.widths, [30.0, 20.0]);
        assert_eq!(laid.width, 30.0);
        // 前面有内容时先另起一行再拆；拆出来的尾巴 (20) 加空格加 yes 放不下，yes 另起一行
        let mixed = layout("no abcdefghij yes", 30.0);
        assert_eq!(mixed.lines, ["no", "abcdef", "ghij", "yes"]);
        // 拆出来的尾巴后面接得下别的词
        let tail = layout("no abcdefghij a", 30.0);
        assert_eq!(tail.lines, ["no", "abcdef", "ghij a"]);
        // 刚好放得下的词不拆
        let exact = layout("abcdef", 30.0);
        assert_eq!(exact.lines, ["abcdef"]);
        // 可用宽度不足一个字符：每行至少一个，不会卡死
        let narrow = layout("abcd", 0.5);
        assert_eq!(narrow.lines, ["a", "b", "c", "d"]);
    }

    #[test]
    fn oversized_word_keeps_trailing_spaces_dropped() {
        // 拆开的尾巴后面跟着空格，再跟一个放不下的词：折行处的空格丢掉，不留到行首
        let laid = layout("abcdefghij  yes", 30.0);
        assert_eq!(laid.lines, ["abcdef", "ghij", "yes"]);
        assert_eq!(laid.widths, [30.0, 20.0, 15.0]);
        // 尾巴后面放得下的词照常接上
        let joined = layout("abcdefghij x", 30.0);
        assert_eq!(joined.lines, ["abcdef", "ghij x"]);
    }

    #[test]
    fn half_width_punctuation_follows_kinsoku() {
        // 半角收尾标点跟在汉字后面：不能落到行首，悬挂到上一行尾
        let laid = layout("一二三,四", 30.0);
        assert_eq!(laid.lines, ["一二三,", "四"]);
        let bang = layout("一二三!?", 30.0);
        assert_eq!(bang.lines, ["一二三!?"]);
        // 半角开头标点不能留在行尾
        let opening = layout("一二(三四", 30.0);
        assert_eq!(opening.lines, ["一二", "(三四"]);
        // 粘在拉丁词里的标点照旧跟着词走
        let word = layout("ab (cd) ef", 25.0);
        assert_eq!(word.lines, ["ab", "(cd)", "ef"]);
        // 句末标点粘着词：正好放得下时留在行内，放不下时整个词换行
        let plain = layout("ab cd, e", 25.0);
        assert_eq!(plain.lines, ["ab", "cd, e"]);
        let tight = layout("ab cd, ef", 25.0);
        assert_eq!(tight.lines, ["ab", "cd,", "ef"]);
    }

    #[test]
    fn grapheme_clusters_are_never_split() {
        // 带附加符号的字母是一个单元：折行不会把附加符号甩到下一行行首
        let marks = layout("ab\u{301}c\u{301}", 15.0);
        assert_eq!(marks.lines, ["a", "b\u{301}", "c\u{301}"]);
        // 零宽连接的表情序列整体占一行
        let family = "👨\u{200D}👩\u{200D}👧";
        let emoji = layout(&format!("x{family}x"), 20.0);
        assert_eq!(emoji.lines, ["x", family, "x"]);
        assert_eq!(emoji.width, 50.0);
        // 连着的普通汉字照旧一字一个单元
        assert_eq!(layout("流程图", 20.0).lines, ["流程", "图"]);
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

    #[test]
    fn list_format_picks_the_marker_and_falls_back_to_the_kind_default() {
        let listed = |list: ListStyle, list_format: Option<ListFormat>| TextStyle {
            font_family: "test".to_string(),
            font_size: 10.0,
            list,
            list_format,
            ..TextStyle::default()
        };
        let lines = |style: &TextStyle| {
            layout_text(&FakeMeasurer, style, "a\nb\nc", 100.0)
                .lines
                .clone()
        };
        // 项目符号的三种写法；续行照旧缩进到正文起点（空心圆点同样占 10pt + 空格）
        assert_eq!(
            lines(&listed(ListStyle::Bullet, Some(ListFormat::Circle))),
            ["◦ a", "◦ b", "◦ c"]
        );
        assert_eq!(
            lines(&listed(ListStyle::Bullet, Some(ListFormat::Square))),
            ["▪ a", "▪ b", "▪ c"]
        );
        let wrapped = layout_text(
            &FakeMeasurer,
            &listed(ListStyle::Bullet, Some(ListFormat::Square)),
            "one two three",
            40.0,
        );
        assert_eq!(wrapped.lines, ["▪ one", "two", "three"]);
        assert_eq!(wrapped.indents, [0.0, 15.0, 15.0]);
        // 编号的六种写法，都按段落序号走
        assert_eq!(
            lines(&listed(ListStyle::Decimal, Some(ListFormat::DecimalParen))),
            ["1) a", "2) b", "3) c"]
        );
        assert_eq!(
            lines(&listed(ListStyle::Decimal, Some(ListFormat::DecimalCircle))),
            ["① a", "② b", "③ c"]
        );
        assert_eq!(
            lines(&listed(ListStyle::Decimal, Some(ListFormat::LowerAlpha))),
            ["a. a", "b. b", "c. c"]
        );
        assert_eq!(
            lines(&listed(ListStyle::Decimal, Some(ListFormat::LowerRoman))),
            ["i. a", "ii. b", "iii. c"]
        );
        // 中文序号自带顿号（两个全角 = 20pt）：正文在去掉它之后的宽度里折行，续行缩进 20
        let cjk = layout_text(
            &FakeMeasurer,
            &listed(ListStyle::Decimal, Some(ListFormat::Cjk)),
            "一\n二二二二",
            40.0,
        );
        assert_eq!(cjk.lines, ["一、一", "二、二二", "二二"]);
        assert_eq!(cjk.indents, [0.0, 0.0, 20.0]);
        // 格式与种类对不上：按种类的默认格式（项目符号 → •，编号 → 1.）
        assert_eq!(
            lines(&listed(ListStyle::Bullet, Some(ListFormat::Cjk))),
            ["• a", "• b", "• c"]
        );
        assert_eq!(
            lines(&listed(ListStyle::Decimal, Some(ListFormat::Circle))),
            ["1. a", "2. b", "3. c"]
        );
        // 不成列表：给了格式也不画标记
        assert_eq!(
            lines(&listed(ListStyle::None, Some(ListFormat::Dot))),
            ["a", "b", "c"]
        );
    }

    #[test]
    fn markers_match_the_catalog_the_ribbon_previews() {
        // 功能区下拉的预览与无障碍名称取自 src/lib/listFormats.json：引擎写出来的标记必须与它一字不差
        let catalog: serde_json::Value =
            serde_json::from_str(include_str!("../../../../src/lib/listFormats.json"))
                .expect("listFormats.json 应是合法 JSON");
        let formats = catalog["formats"].as_array().expect("formats 数组");
        assert_eq!(formats.len(), 9, "三种项目符号 + 六种编号");
        let mut seen = std::collections::HashSet::new();
        for entry in formats {
            let id = entry["id"].as_str().expect("id");
            let format: ListFormat =
                serde_json::from_value(serde_json::json!(id)).expect("ListFormat 的取值");
            assert!(seen.insert(id), "{id} 重复");
            let kind: ListStyle = serde_json::from_value(entry["kind"].clone()).expect("列表种类");
            assert_eq!(format.kind(), kind, "{id} 的种类");
            let samples = entry["sample"].as_array().expect("sample 数组");
            assert_eq!(samples.len(), 3, "{id} 给出前三项");
            for (index, sample) in samples.iter().enumerate() {
                let sample = sample.as_str().expect("标记文本");
                assert_eq!(
                    format.marker(index + 1).trim_end(),
                    sample,
                    "{id} 的第 {} 项",
                    index + 1
                );
            }
        }
    }
}

#[cfg(test)]
mod refit_tests {
    use super::*;
    use crate::engine::text::TextMeasurer;

    /// 每个字符 0.1pt、按字符依次累加：分段求和与整行求和会差一个浮点 ulp
    /// （真实字体度量也是逐字符累加 advance，同样如此）。
    struct Tenths;

    impl TextMeasurer for Tenths {
        fn measure(&self, _font: &TextStyle, text: &str) -> f64 {
            text.chars().fold(0., |sum, _| sum + 0.1)
        }
    }

    #[test]
    fn refitting_at_the_measured_width_does_not_add_a_line() {
        // 连接线标注先按标注块的宽度排版，块再收缩到「最宽一行的度量宽度」后排第二次。
        // 第二次折行时，分段累加的行宽可能比整行度量多一个 ulp，严格比较会把
        // 明明放得下的最后一个单元挤到下一行（「长 320.0」显示成两行）。
        let style = TextStyle::default();
        let samples = [
            "aa bb",
            "aa bb cc",
            "aaaa bbbb",
            "v1.2 release",
            "Length 320.0 here",
            "长 320.0",
        ];
        let mut saw_ulp_gap = false;
        for text in samples {
            let laid = layout_text(&Tenths, &style, text, 320.0);
            let parts: f64 = tokenize(&Tenths, &style, text)
                .iter()
                .map(|unit| unit.width)
                .sum();
            saw_ulp_gap |= parts > laid.width;
            let again = layout_text(&Tenths, &style, text, laid.width);
            assert_eq!(
                again.lines, laid.lines,
                "{text}: 宽度就是量出来的，不该多折一行"
            );
        }
        assert!(
            saw_ulp_gap,
            "样本里应当有分段和大于整行度量的，否则这个用例没测到点上"
        );
    }
}
