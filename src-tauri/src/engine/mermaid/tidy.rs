//! 整理模型给出的 Mermaid 代码。本地模型常在代码外面裹一层围栏、前后带说明，代码里夹着初始化
//! 指令、无障碍说明，或者用了这里解析器还不认的新式节点写法。这些含义清楚、能确定修的，在进
//! 解析器之前就地修好，修过什么随结果带回去（界面告诉用户「已自动整理」）；改不动的照旧交给
//! 解析器报出来，再由命令层拿问题去回修。
//!
//! 只做不改变图的含义的整理：删掉的都是画不出东西的行，改写的都是同一个节点的另一种写法。

use std::collections::HashSet;

/// 整理结果：代码与做过的修正（每条一句话，可以直接给用户看）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Tidy {
    pub code: String,
    pub fixes: Vec<String>,
}

/// 认得出的图类型声明（不分大小写）。
const HEADERS: &[&str] = &[
    "flowchart",
    "graph",
    "sequencediagram",
    "classdiagram",
    "classdiagram-v2",
    "statediagram",
    "statediagram-v2",
    "erdiagram",
    "mindmap",
];

/// 整理一份模型给出的回答。
pub fn tidy(answer: &str) -> Tidy {
    let code = answer
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let mut fixes = Vec::new();
    let mut lines = block(&code, &mut fixes);
    lines = drop_undrawable(lines, &mut fixes);
    let flowchart = lines
        .first()
        .is_some_and(|line| matches!(header_word(line).as_deref(), Some("flowchart" | "graph")));
    if flowchart {
        lines = rename_end(lines, &mut fixes);
        lines = expand_new_shapes(lines, &mut fixes);
    }
    Tidy {
        code: lines.join("\n"),
        fixes,
    }
}

/// 代码所在的那些行：围栏里的内容；没有围栏就从图类型声明起到结尾。
fn block(code: &str, fixes: &mut Vec<String>) -> Vec<String> {
    let raw: Vec<&str> = code.lines().collect();
    let fence = |line: &str| line.trim_start().starts_with("```");
    if let Some(open) = raw.iter().position(|line| fence(line)) {
        // 一对围栏之间的行：(开头行的下一行, 收尾行)
        let mut blocks = Vec::new();
        let mut at = open;
        while at < raw.len() {
            match raw[at + 1..].iter().position(|line| fence(line)) {
                Some(offset) => {
                    blocks.push((at + 1, at + 1 + offset));
                    at += offset + 2;
                }
                None => {
                    // 没有收尾的围栏：到结尾都算
                    blocks.push((at + 1, raw.len()));
                    break;
                }
            }
        }
        // 有好几个围栏块时取含图类型声明的那个；都没有就取第一个
        let chosen = blocks
            .iter()
            .copied()
            .find(|&(from, to)| raw[from..to].iter().any(|line| header_word(line).is_some()))
            .or_else(|| blocks.first().copied());
        if let Some((from, to)) = chosen {
            if from > 1 || to < raw.len() {
                fixes.push("去掉代码围栏与围栏外的文字".into());
            }
            return raw[from..to].iter().map(|line| line.to_string()).collect();
        }
    }
    match raw.iter().position(|line| header_word(line).is_some()) {
        Some(0) => raw.iter().map(|line| line.to_string()).collect(),
        Some(at) => {
            fixes.push("去掉代码前面的说明文字".into());
            raw[at..].iter().map(|line| line.to_string()).collect()
        }
        // 一处声明都找不到：原样交给解析器报「缺少声明」
        None => raw.iter().map(|line| line.to_string()).collect(),
    }
}

/// 这一行若是图类型声明，返回它的关键字（不分大小写）；声明前面可以带初始化指令。
pub fn header_word(line: &str) -> Option<String> {
    let line = strip_directives(line).unwrap_or_else(|| line.to_string());
    let word: String = line
        .trim_start()
        .chars()
        .take_while(|c| !c.is_whitespace() && *c != ';')
        .collect();
    let word = word.to_ascii_lowercase();
    HEADERS.contains(&word.as_str()).then_some(word)
}

/// 去掉初始化指令（`%%{ … }%%`，引号外）与画不出东西的说明行（`accTitle` / `accDescr`，后者可以带
/// 一段花括号正文）。只删行、不并空行：原来就有的空行照旧。
fn drop_undrawable(lines: Vec<String>, fixes: &mut Vec<String>) -> Vec<String> {
    let mut directives = false;
    let mut notes = false;
    let mut out = Vec::new();
    // accDescr 的多行正文：花括号配平之前的行都跳过
    let mut skip_depth = 0isize;
    for line in lines {
        let changed = strip_directives(&line);
        let line = changed.clone().unwrap_or(line);
        if changed.is_some() {
            directives = true;
        }
        let braces = line.chars().filter(|c| *c == '{').count() as isize
            - line.chars().filter(|c| *c == '}').count() as isize;
        if skip_depth > 0 {
            skip_depth += braces;
            continue;
        }
        let first = line
            .trim_start()
            .chars()
            .take_while(|c: &char| c.is_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        if matches!(first.as_str(), "acctitle" | "accdescr") {
            notes = true;
            skip_depth = braces.max(0);
            continue;
        }
        // 指令去掉之后空了的行不留
        if changed.is_some() && line.trim().is_empty() {
            continue;
        }
        out.push(line);
    }
    if directives {
        fixes.push("去掉初始化指令（%%{ … }%%）".into());
    }
    if notes {
        fixes.push("去掉无障碍说明（accTitle / accDescr）".into());
    }
    out
}

/// 引号外的 `%%{ … }%%`：找到收尾就去掉这一段，找不到（写了一半）就去掉到行尾。没有就返回 `None`。
fn strip_directives(line: &str) -> Option<String> {
    let mut out = String::with_capacity(line.len());
    let mut kept = 0;
    let mut quote = None;
    let mut changed = false;
    let mut at = 0;
    while at < line.len() {
        let c = line[at..].chars().next()?;
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
            at += c.len_utf8();
            continue;
        }
        if c == '"' || c == '`' {
            quote = Some(c);
            at += c.len_utf8();
            continue;
        }
        if line[at..].starts_with("%%{") {
            out.push_str(&line[kept..at]);
            changed = true;
            match line[at..].find("}%%") {
                Some(end) => at += end + 3,
                // 写了一半的指令：去掉到行尾，行尾剩下的空白也不要
                None => {
                    at = line.len();
                    out.truncate(out.trim_end().len());
                }
            }
            kept = at;
            continue;
        }
        at += c.len_utf8();
    }
    if !changed {
        return None;
    }
    out.push_str(&line[kept..]);
    // 指令就在行首：后面剩下来的空白没有意义
    Some(if line.starts_with("%%{") {
        out.trim_start().to_string()
    } else {
        out
    })
}

/// 流程图里当节点用的 `end`（以及大写开头的 `End`，解析器的关键字不分大小写）：统一改名成
/// `end_` / `End_`。单独成句的 `end`（关子图）不动；引号里、标注里、子图标题里的不动。
fn rename_end(lines: Vec<String>, fixes: &mut Vec<String>) -> Vec<String> {
    // 按第一次出现的顺序列出
    let mut renamed: Vec<(String, String)> = Vec::new();
    let out = lines
        .iter()
        .enumerate()
        .map(|(index, line)| {
            if index == 0 {
                return line.clone();
            }
            rename_end_in(line, &mut renamed).unwrap_or_else(|| line.clone())
        })
        .collect();
    if !renamed.is_empty() {
        let names: Vec<String> = renamed
            .into_iter()
            .map(|(from, to)| format!("{from} → {to}"))
            .collect();
        fixes.push(format!(
            "节点标识与关键字冲突，改了名：{}",
            names.join("、")
        ));
    }
    out
}

/// 一行里的标识（引号、反引号、`|标注|`、注释里的不算）。
fn identifiers(line: &str) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    let mut quote = None;
    let mut in_pipe = false;
    let mut at = 0;
    while at < line.len() {
        let Some(c) = line[at..].chars().next() else {
            break;
        };
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
            at += c.len_utf8();
            continue;
        }
        if c == '"' || c == '`' {
            quote = Some(c);
            at += c.len_utf8();
            continue;
        }
        if c == '|' {
            in_pipe = !in_pipe;
            at += c.len_utf8();
            continue;
        }
        if in_pipe {
            at += c.len_utf8();
            continue;
        }
        if c == '%' && line[at + 1..].starts_with('%') {
            break;
        }
        if c.is_ascii_alphabetic() || c == '_' {
            let start = at;
            while let Some(c) = line[at..].chars().next() {
                if c.is_ascii_alphanumeric() || c == '_' {
                    at += c.len_utf8();
                } else {
                    break;
                }
            }
            out.push((start, line[start..at].to_string()));
            continue;
        }
        at += c.len_utf8();
    }
    out
}

fn rename_end_in(line: &str, renamed: &mut Vec<(String, String)>) -> Option<String> {
    let tokens = identifiers(line);
    // 这一句是不是以 subgraph 起头（标题里的 end 不动）
    let subgraph_at: Vec<usize> = tokens
        .iter()
        .filter(|(_, word)| word.eq_ignore_ascii_case("subgraph"))
        .filter_map(|(at, _)| statement_start(line, *at).then_some(*at))
        .collect();
    let mut edits: Vec<(usize, String)> = Vec::new();
    for &(at, ref word) in &tokens {
        if word != "end" && word != "End" {
            continue;
        }
        if statement_start(line, at) {
            // 单独一句的 end 是关子图
            let rest = line[at + word.len()..].trim_start();
            if rest.is_empty() || rest.starts_with(';') || rest.starts_with("%%") {
                continue;
            }
        }
        if subgraph_at.iter().any(|&start| start < at) {
            continue;
        }
        edits.push((at, format!("{word}_")));
        let pair = (word.clone(), format!("{word}_"));
        if !renamed.contains(&pair) {
            renamed.push(pair);
        }
    }
    if edits.is_empty() {
        return None;
    }
    let mut out = String::with_capacity(line.len() + edits.len());
    let mut kept = 0;
    for (at, word) in edits {
        out.push_str(&line[kept..at]);
        out.push_str(&word);
        kept = at + word.len() - 1;
    }
    out.push_str(&line[kept..]);
    Some(out)
}

/// `at` 处的标识是不是一句的开头（行首，或分号之后）。
fn statement_start(line: &str, at: usize) -> bool {
    line[..at]
        .trim_end()
        .chars()
        .next_back()
        .is_none_or(|c| c == ';')
}

/// 新式节点写法 `A@{ shape: 菱形, label: "文字" }`：解析器还不认，改成同形的传统写法。
/// 形状名认不出的按矩形；同一个节点第二次出现只留标识（传统写法里形状只声明一次）。
fn expand_new_shapes(lines: Vec<String>, fixes: &mut Vec<String>) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut expanded: Vec<String> = Vec::new();
    let out = lines
        .iter()
        .map(|line| expand_in(line, &mut seen, &mut expanded))
        .collect();
    if !expanded.is_empty() {
        fixes.push(format!("新式节点写法改成传统写法：{}", expanded.join("、")));
    }
    out
}

fn expand_in(line: &str, seen: &mut HashSet<String>, expanded: &mut Vec<String>) -> String {
    let mut out = line.to_string();
    let mut quote = None;
    let mut at = 0;
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    while at < line.len() {
        let Some(c) = line[at..].chars().next() else {
            break;
        };
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
            at += c.len_utf8();
            continue;
        }
        if c == '"' || c == '`' {
            quote = Some(c);
            at += c.len_utf8();
            continue;
        }
        if c == '%' && line[at + 1..].starts_with('%') {
            break;
        }
        if c == '@' && line[at + 1..].starts_with('{') {
            let id_start = line[..at]
                .char_indices()
                .rev()
                .take_while(|(_, c)| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .last()
                .map_or(at, |(index, _)| index);
            let id = &line[id_start..at];
            if !id.is_empty() {
                if let Some(close) = matching_brace(line, at + 1) {
                    let classic = if seen.insert(id.to_string()) {
                        expanded.push(id.to_string());
                        format!("{id}{}", classic_shape(&line[at + 2..close], id))
                    } else {
                        id.to_string()
                    };
                    edits.push((id_start, close + 1, classic));
                    at = close + 1;
                    continue;
                }
            }
        }
        at += c.len_utf8();
    }
    if edits.is_empty() {
        return out;
    }
    for (start, end, text) in edits.into_iter().rev() {
        out.replace_range(start..end, &text);
    }
    out
}

/// `open` 指着 `{`，返回与它配对的 `}` 的位置（引号里的花括号不算）。
fn matching_brace(line: &str, open: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut quote = None;
    let mut escaped = false;
    for (at, c) in line[open..].char_indices() {
        let at = open + at;
        if let Some(q) = quote {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == q {
                quote = None;
            }
            continue;
        }
        match c {
            '"' | '`' => quote = Some(c),
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
    }
    None
}

/// `A@{ … }` 的内容 → 传统形状写法。
fn classic_shape(body: &str, id: &str) -> String {
    let (shape, label) = fields(body);
    let label = label.unwrap_or_else(|| id.to_string());
    // 传统写法里整段带引号，里面什么字符都可以；引号本身写成实体
    let quoted = format!("\"{}\"", label.replace('"', "#quot;"));
    let shape = shape.to_ascii_lowercase();
    match shape.trim() {
        "" | "rect" | "default" | "square" => format!("[{quoted}]"),
        "rounded" => format!("({quoted})"),
        "stadium" => format!("([{quoted}])"),
        "diamond" | "decision" => format!("{{{quoted}}}"),
        "hexagon" => format!("{{{{{quoted}}}}}"),
        "circle" => format!("(({quoted}))"),
        "cylinder" | "database" => format!("[({quoted})]"),
        "subroutine" | "predefined" => format!("[[{quoted}]]"),
        "parallelogram" => format!("[/{quoted}/]"),
        "trapezoid" => format!("[/{quoted}\\]"),
        "flag" => format!(">{quoted}]"),
        // 认不出的形状：文字还在，按矩形画
        _ => format!("[{quoted}]"),
    }
}

/// `A@{ … }` 里的 `键: 值`（值可以带引号）：返回 (shape, label)。
fn fields(body: &str) -> (String, Option<String>) {
    let mut shape = String::new();
    let mut label = None;
    let mut rest = body.trim();
    while !rest.is_empty() {
        let Some(colon) = rest.find(':') else {
            break;
        };
        let key = rest[..colon].trim().to_string();
        let mut value = rest[colon + 1..].trim_start();
        let value_text = if let Some(tail) = value.strip_prefix('"') {
            let mut end = None;
            let mut escaped = false;
            for (at, c) in tail.char_indices() {
                if escaped {
                    escaped = false;
                } else if c == '\\' {
                    escaped = true;
                } else if c == '"' {
                    end = Some(at);
                    break;
                }
            }
            let end = end.unwrap_or(tail.len());
            value = tail[end..].trim_start();
            tail[..end].replace("\\\"", "\"")
        } else {
            let end = value.find(',').unwrap_or(value.len());
            let text = value[..end].trim().to_string();
            value = &value[end..];
            text
        };
        match key.to_ascii_lowercase().as_str() {
            "shape" => shape = value_text,
            "label" => label = Some(value_text),
            _ => {}
        }
        rest = value.strip_prefix(',').map_or("", str::trim_start);
    }
    (shape, label)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::mermaid::{build, MermaidStyle};
    use crate::engine::text::FakeMeasurer;

    fn issues(code: &str) -> Vec<String> {
        build(code, &FakeMeasurer, &MermaidStyle::default())
            .issues
            .into_iter()
            .map(|issue| issue.message)
            .collect()
    }

    #[test]
    fn valid_code_is_left_alone() {
        let code = "flowchart LR\n  start[Start] -->|go| end_  \n  subgraph s[Group]\n    a & b --> c\n  end";
        assert_eq!(tidy(code).code, code);
        assert!(tidy(code).fixes.is_empty());
    }

    #[test]
    fn fences_and_surrounding_prose_are_removed() {
        let answer = "Here is the diagram you asked for:\n\n```mermaid\nflowchart TD\n  a[Start] --> b[Finish]\n```\n\nThis flow has two steps.";
        let out = tidy(answer);
        assert_eq!(out.code, "flowchart TD\n  a[Start] --> b[Finish]");
        assert_eq!(out.fixes, ["去掉代码围栏与围栏外的文字"]);
        // 没有围栏、只有前面的说明
        let out = tidy("好的，下面是流程图：\n\ngraph LR\n  a --> b");
        assert_eq!(out.code, "graph LR\n  a --> b");
        assert_eq!(out.fixes, ["去掉代码前面的说明文字"]);
        // 没有收尾的围栏：到结尾都算
        assert_eq!(
            tidy("```\nflowchart TD\n  a --> b").code,
            "flowchart TD\n  a --> b"
        );
        // 一处声明都没有：原样交给解析器去报
        let nothing = tidy("I cannot draw that.");
        assert_eq!(nothing.code, "I cannot draw that.");
        assert!(nothing.fixes.is_empty());
    }

    #[test]
    fn the_block_with_a_header_wins_and_bom_and_crlf_are_normalized() {
        let answer = "\u{feff}text\r\n```json\r\n{\"a\": 1}\r\n```\r\n```mermaid\r\nsequenceDiagram\r\n  a->>b: hi\r\n```\r\n";
        let out = tidy(answer);
        assert_eq!(out.code, "sequenceDiagram\n  a->>b: hi");
        assert_eq!(out.fixes, ["去掉代码围栏与围栏外的文字"]);
    }

    #[test]
    fn init_directives_are_stripped_even_on_the_header_line() {
        // 指令写在声明的前面：解析器会把整行当注释，声明跟着丢
        let out = tidy("%%{init: {'theme': 'base', \"x\": 1}}%% flowchart LR\n  a --> b");
        assert_eq!(out.code, "flowchart LR\n  a --> b");
        assert_eq!(out.fixes, ["去掉初始化指令（%%{ … }%%）"]);
        assert!(issues(&out.code).is_empty());
        // 单独一行的指令、写了一半的指令都去掉；引号里的 %%{ 不动
        let out = tidy("flowchart TD\n%%{init: {'theme': 'forest'}}%%\n  a[\"keep %%{ this }\"] --> b\n  c[\"x\"] --> d %%{ broken\n");
        assert_eq!(
            out.code,
            "flowchart TD\n  a[\"keep %%{ this }\"] --> b\n  c[\"x\"] --> d"
        );
        assert!(issues(&out.code).is_empty());
        // 指令里出现的声明关键字不算声明
        let out = tidy("%%{init: {'flowchart': 1}}%%\nSome prose\nflowchart TD\n  a");
        assert_eq!(out.code, "flowchart TD\n  a");
    }

    #[test]
    fn accessibility_notes_are_dropped() {
        let out = tidy("sequenceDiagram\n  accTitle: Order flow\n  a->>b: hi\n  accDescr: {\n    multiline\n  }");
        // accDescr 的花括号正文不是语句：解析器会报，所以也删到配对的花括号
        assert_eq!(out.code, "sequenceDiagram\n  a->>b: hi");
        assert_eq!(out.fixes, ["去掉无障碍说明（accTitle / accDescr）"]);
        assert!(issues(&out.code).is_empty());
    }

    #[test]
    fn end_used_as_a_node_is_renamed_but_the_keyword_stays() {
        let out = tidy("flowchart TD\n  start --> end\n  end[Finish]\n  subgraph s\n    a --> b\n  end\n  subgraph end\n    x\n  end\n  Mid[\"the end\"] --> End");
        assert_eq!(
            out.code,
            "flowchart TD\n  start --> end_\n  end_[Finish]\n  subgraph s\n    a --> b\n  end\n  subgraph end\n    x\n  end\n  Mid[\"the end\"] --> End_"
        );
        assert_eq!(
            out.fixes,
            ["节点标识与关键字冲突，改了名：end → end_、End → End_"]
        );
        assert!(issues(&out.code).is_empty(), "{:?}", issues(&out.code));
        // 别的图里 end 不是这个意思：不动
        let sequence = "sequenceDiagram\n  alt x\n    a->>b: hi\n  end";
        assert_eq!(tidy(sequence).code, sequence);
        assert!(tidy(sequence).fixes.is_empty());
    }

    #[test]
    fn new_shape_syntax_becomes_classic() {
        let out = tidy(
            "flowchart LR\n  a@{ shape: diamond, label: \"Go?\" }\n  b@{label: \"Plain\"}\n  c@{ shape: stadium, label: 'x' }\n  d@{ shape: bolt, label: \"zap\" }\n  b --> a@{ shape: diamond, label: \"Go?\" } --> d --> c",
        );
        assert_eq!(
            out.code,
            "flowchart LR\n  a{\"Go?\"}\n  b[\"Plain\"]\n  c([\"'x'\"])\n  d[\"zap\"]\n  b --> a --> d --> c"
        );
        assert!(
            out.fixes[0].starts_with("新式节点写法改成传统写法：a、b、c、d"),
            "{:?}",
            out.fixes
        );
        assert!(issues(&out.code).is_empty(), "{:?}", issues(&out.code));
        // 引号里的 @ 不动；形状名认不出按矩形
        let out =
            tidy("flowchart TD\n  a[\"mail me@home\"] --> b@{ shape: whatever, label: \"a, b\" }");
        assert_eq!(
            out.code,
            "flowchart TD\n  a[\"mail me@home\"] --> b[\"a, b\"]"
        );
        assert!(issues(&out.code).is_empty());
    }

    #[test]
    fn chatty_truncated_answer_keeps_the_drawable_part() {
        let out = tidy("```\nflowchart TD\n  a --> b\n  accTitle: x\n```");
        assert_eq!(out.code, "flowchart TD\n  a --> b");
        assert_eq!(out.fixes.len(), 2);
    }
}
