//! 源码的预处理：去掉 front matter 与注释、按行号拆出语句，以及节点 / 标注文字里记号的还原。
//! 流程图与时序图共用。

/// 图的方向（流程图头里的 `TD` / `TB` / `BT` / `LR` / `RL`）：主轴朝哪边。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Direction {
    Down,
    Up,
    Right,
    Left,
}

impl Direction {
    /// 方向的关键字（不分大小写）。
    pub(super) fn parse(word: &str) -> Option<Self> {
        match word.to_ascii_uppercase().as_str() {
            "TD" | "TB" => Some(Self::Down),
            "BT" => Some(Self::Up),
            "LR" => Some(Self::Right),
            "RL" => Some(Self::Left),
            _ => None,
        }
    }
}

/// 一条语句：行号（从 1 数）与内容。
pub(super) type Statement<'a> = (u32, &'a str);

/// 第一行（图类型声明）与它后面的各行，都已去掉 front matter、注释行与空行。
pub(super) struct Source<'a> {
    pub head: Option<Statement<'a>>,
    pub body: Vec<Statement<'a>>,
}

/// 图类型声明的识别结果。
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Header {
    /// 流程图：方向；第二个值是认不出来的方向关键字（按自上而下排，并报出来）。
    Flowchart(Direction, Option<String>),
    Sequence,
    /// 别的图：名字。
    Other(String),
}

/// 预处理：去掉开头的 front matter（一对 `---` 之间的内容）、整行注释（`%%`）与空行，行尾注释也去掉。
/// 第一条剩下的语句是图类型声明。
pub(super) fn source(code: &str) -> Source<'_> {
    let mut lines = code
        .lines()
        .enumerate()
        .map(|(index, line)| (index as u32 + 1, line));
    let mut head: Option<Statement<'_>> = None;
    let mut body = Vec::new();
    // front matter：代码一开始的一对 `---` 之间的内容。声明之后单独一行的 `---` 不是它
    // （流程图里 `---` 是一条连线），照常当内容
    let mut in_front_matter = false;
    let mut front_matter_done = false;
    for (number, raw) in &mut lines {
        let line = strip_comment(raw).trim();
        if line.is_empty() {
            continue;
        }
        if in_front_matter {
            if line == "---" {
                in_front_matter = false;
            }
            continue;
        }
        if head.is_none() && line == "---" && !front_matter_done {
            in_front_matter = true;
            front_matter_done = true;
            continue;
        }
        if head.is_none() {
            head = Some((number, line));
        } else {
            body.push((number, line));
        }
    }
    Source { head, body }
}

/// 去掉行尾注释：引号外、前面是行首或空白的 `%%` 起到行尾。
fn strip_comment(line: &str) -> &str {
    let mut quote: Option<char> = None;
    let mut at = 0;
    while let Some(c) = line[at..].chars().next() {
        match quote {
            Some(q) if c == q => quote = None,
            None if c == '"' || c == '`' => quote = Some(c),
            // 引号外的 `%%` 起到行尾（行首是注释行，行尾是行尾注释）
            None if c == '%' && line[at + 1..].starts_with('%') => return &line[..at],
            _ => {}
        }
        at += c.len_utf8();
    }
    line
}

/// 把一行拆成语句：按分号拆，去掉空的。引号里、形状括号里（`[...]` `(...)` `{...}`）与管道标注里
/// 的分号不拆——节点文字里的实体（`#quot;`）自己就带分号。
pub(super) fn split_statements(line: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut quote: Option<char> = None;
    let mut depth = 0usize;
    let mut in_pipe = false;
    let mut start = 0;
    for (at, c) in line.char_indices() {
        match quote {
            Some(q) if c == q => quote = None,
            None if c == '"' || c == '`' => quote = Some(c),
            None if c == '|' => in_pipe = !in_pipe,
            None if matches!(c, '(' | '[' | '{') => depth += 1,
            None if matches!(c, ')' | ']' | '}') => depth = depth.saturating_sub(1),
            None if c == ';' && depth == 0 && !in_pipe => {
                out.push(&line[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    out.push(&line[start..]);
    out.into_iter()
        .map(str::trim)
        .filter(|piece| !piece.is_empty())
        .collect()
}

/// 识别图类型声明（第一句）。
pub(super) fn header(head: &str) -> Header {
    let (word, rest) = split_word(head);
    let (word, rest) = (word.trim(), rest.trim());
    match word.to_ascii_lowercase().as_str() {
        "flowchart" | "graph" => {
            let (direction, extra) = split_word(rest);
            let (direction, extra) = (direction.trim(), extra.trim());
            if extra.is_empty() && direction.is_empty() {
                Header::Flowchart(Direction::Down, None)
            } else {
                match Direction::parse(direction) {
                    Some(direction) if extra.is_empty() => Header::Flowchart(direction, None),
                    _ => Header::Flowchart(Direction::Down, Some(rest.to_string())),
                }
            }
        }
        "sequencediagram" => Header::Sequence,
        _ => Header::Other(word.to_string()),
    }
}

/// 按第一段空白把一句话拆成「第一个词」与「其余（已去掉前导空白）」。
pub(super) fn split_word(text: &str) -> (&str, &str) {
    let text = text.trim_start();
    match text.find(char::is_whitespace) {
        Some(at) => (&text[..at], text[at..].trim_start()),
        None => (text, ""),
    }
}

/// 节点 / 标注文字的还原：`<br/>` 换行、实体（`#quot;` `#9829;`）还原成字符、Markdown 字符串的
/// 反引号与加粗记号去掉、首尾空白去掉。
pub(super) fn label(text: &str) -> String {
    let trimmed = text.trim();
    let plain = if trimmed.len() >= 2 && trimmed.starts_with('`') && trimmed.ends_with('`') {
        trimmed[1..trimmed.len() - 1]
            .replace("**", "")
            .replace("__", "")
    } else {
        trimmed.to_string()
    };
    decode_entities(&line_breaks(&plain))
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

/// `<br>` `<br/>` `<br />`（不分大小写）换成换行。
fn line_breaks(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('<') {
        let (before, tail) = rest.split_at(at);
        out.push_str(before);
        if let Some(after) = breaks_at(tail) {
            out.push('\n');
            rest = after;
        } else {
            out.push('<');
            rest = &tail[1..];
        }
    }
    out.push_str(rest);
    out
}

/// `tail` 以 `<br…>` 开头时返回它后面剩下的部分。
fn breaks_at(tail: &str) -> Option<&str> {
    let mut at = 1;
    while tail[at..].starts_with(' ') {
        at += 1;
    }
    if !tail[at..]
        .get(..2)
        .is_some_and(|b| b.eq_ignore_ascii_case("br"))
    {
        return None;
    }
    at += 2;
    while tail[at..].starts_with(' ') {
        at += 1;
    }
    if tail[at..].starts_with('/') {
        at += 1;
    }
    if tail[at..].starts_with('>') {
        Some(&tail[at + 1..])
    } else {
        None
    }
}

/// 实体：`#名字;`、`#十进制;`、`#x十六进制;`。认不出的原样留着。
fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('#') {
        let (before, tail) = rest.split_at(at);
        out.push_str(before);
        // 一定要有收尾的分号才算实体（`#` 后面直接是别的东西就原样留着）
        let decoded = tail[1..].split_once(';').and_then(|(body, after)| {
            let decoded = match body {
                "quot" => Some('"'),
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ => body
                    .strip_prefix('x')
                    .and_then(|digits| u32::from_str_radix(digits, 16).ok())
                    .or_else(|| body.parse::<u32>().ok())
                    .and_then(char::from_u32),
            };
            decoded.map(|c| (c, after))
        });
        match decoded {
            Some((c, after)) => {
                out.push(c);
                rest = after;
            }
            None => {
                out.push('#');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn front_matter_and_comments_are_skipped_and_line_numbers_survive() {
        let code = "---\ntitle: 示例\n---\n%% 注释\n\nflowchart TD\n  %%{init: {}}%%\n  A --> B %% 行尾注释\n";
        let source = source(code);
        assert_eq!(source.head, Some((6, "flowchart TD")));
        assert_eq!(source.body, vec![(8, "A --> B")]);
    }

    #[test]
    fn empty_or_comment_only_code_has_no_head() {
        assert!(source("").head.is_none());
        assert!(source("%% 只有注释\n\n").head.is_none());
        // 只有 front matter
        assert!(source("---\ntitle: x\n---\n").head.is_none());
    }

    #[test]
    fn a_lone_rule_after_comments_is_not_front_matter() {
        // 流程图里 `---` 也是一条连线：只有代码一开始的才算 front matter
        let source = source("flowchart LR\nA --- B");
        assert_eq!(source.head, Some((1, "flowchart LR")));
        assert_eq!(source.body, vec![(2, "A --- B")]);
    }

    #[test]
    fn semicolons_outside_quotes_split_statements() {
        assert_eq!(
            split_statements("flowchart TD; A[\"a;b\"] --> B;; C"),
            vec!["flowchart TD", "A[\"a;b\"] --> B", "C"]
        );
        // 形状文字里的实体带分号：括号里不拆
        assert_eq!(
            split_statements("b[#quot;引号#quot;] --> c"),
            vec!["b[#quot;引号#quot;] --> c"]
        );
        // 管道标注里的分号也不拆
        assert_eq!(split_statements("A -->|a;b| B"), vec!["A -->|a;b| B"]);
        assert_eq!(split_statements("   "), Vec::<&str>::new());
    }

    #[test]
    fn headers_are_recognized() {
        assert_eq!(
            header("flowchart TD"),
            Header::Flowchart(Direction::Down, None)
        );
        assert_eq!(
            header("graph lr"),
            Header::Flowchart(Direction::Right, None)
        );
        assert_eq!(
            header("flowchart"),
            Header::Flowchart(Direction::Down, None)
        );
        assert_eq!(header("sequenceDiagram"), Header::Sequence);
        assert_eq!(header("pie title X"), Header::Other("pie".to_string()));
        // 认不出的方向：按自上而下，并把原文报出来
        assert_eq!(
            header("flowchart diagonal"),
            Header::Flowchart(Direction::Down, Some("diagonal".to_string()))
        );
    }

    #[test]
    fn labels_decode_breaks_entities_and_markdown() {
        assert_eq!(label("  Hello <br/>World "), "Hello\nWorld");
        assert_eq!(label("a<BR >b<br>c"), "a\nb\nc");
        assert_eq!(label("a < b #amp; c"), "a < b & c");
        assert_eq!(label("#quot;x#quot;"), "\"x\"");
        assert_eq!(label("heart #9829;"), "heart ♥");
        assert_eq!(label("`**Bold** text`"), "Bold text");
        // 认不出的实体、不是换行的尖括号、没有收尾分号的 `#` 都原样留着
        assert_eq!(label("#nope; <t>"), "#nope; <t>");
        assert_eq!(label("<broken"), "<broken");
        assert_eq!(label("A[#1] #x41;"), "A[#1] A");
    }
}
