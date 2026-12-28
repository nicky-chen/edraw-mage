//! 大纲文本 ⇄ 主题树：一行一个主题，行首的缩进表示层级（空格、制表符都认），行首的「-」「*」
//! 「+」「•」和「1.」「1)」这类序号、Markdown 的「#」标题也都认。给「大纲面板的文本模式」用：
//! 用户写的大纲变成思维导图（经 Mermaid 的 mindmap 编译器排布），生成的图带着这份代码，
//! 之后还能按文本更新。

/// 一个主题与它的子主题。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Topic {
    pub text: String,
    pub children: Vec<Topic>,
}

impl Topic {
    /// 这棵树一共多少个主题（含自己）。
    pub fn count(&self) -> usize {
        1 + self.children.iter().map(Topic::count).sum::<usize>()
    }
}

/// 大纲文本的问题：行号（从 1 数）与原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutlineIssue {
    pub line: u32,
    pub message: String,
}

/// 大纲最多多少个主题（与思维导图编译器同一上限）。
pub const MAX_TOPICS: usize = 400;

fn issue(line: u32, message: impl Into<String>) -> OutlineIssue {
    OutlineIssue {
        line,
        message: message.into(),
    }
}

/// Markdown 标题的层级（`#` 的个数，最多 6）；不是标题返回 `None`。
/// 按每行的上级下标把第 `at` 个主题连同它的子树装出来。
fn assemble(items: &[Item], parents: &[Option<usize>], at: usize) -> Topic {
    Topic {
        text: items[at].text.clone(),
        children: (at + 1..items.len())
            .filter(|&index| parents[index] == Some(at))
            .map(|index| assemble(items, parents, index))
            .collect(),
    }
}

fn heading_level(line: &str) -> Option<usize> {
    let rest = line.strip_prefix('#')?;
    let mut level = 1;
    let mut rest = rest;
    while level < 6 && rest.starts_with('#') {
        level += 1;
        rest = &rest[1..];
    }
    (rest.is_empty() || rest.starts_with(char::is_whitespace)).then_some(level)
}

/// 去掉行首的项目符号或序号：`-` `*` `+` `•`、`1.` `2)`、`a.` `b)`，后面要跟空白（或到行尾）。
fn strip_bullet(text: &str) -> &str {
    let mut chars = text.chars();
    match chars.next() {
        Some('-' | '*' | '+' | '•') => {
            let rest = chars.as_str();
            if rest.starts_with(char::is_whitespace) {
                rest
            } else if rest.is_empty() {
                ""
            } else {
                text
            }
        }
        Some(c) if c.is_ascii_digit() || c.is_ascii_alphabetic() => {
            let mut rest = chars.as_str();
            let mut number = String::new();
            number.push(c);
            // 序号最多三位
            while number.len() < 3 && rest.starts_with(|c: char| c.is_ascii_digit()) {
                number.push(rest.chars().next().expect("开头是数字"));
                rest = &rest[1..];
            }
            match rest.strip_prefix(['.', ')']) {
                Some(tail) if tail.starts_with(char::is_whitespace) => tail,
                Some("") => "",
                _ => text,
            }
        }
        _ => text,
    }
}

/// 一行解析出来的东西：行号、层级（0 = 中心）、文字。
struct Item {
    line: u32,
    level: usize,
    text: String,
}

/// 把大纲文本解析成主题树。顶层有好几个条目时用 `root` 当中心主题（没给就报错）。
pub fn parse(text: &str, root: Option<&str>) -> Result<Topic, OutlineIssue> {
    let headings = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .is_some_and(|line| heading_level(line).is_some());
    // 缩进模式与思维导图编译器同一规则：退到缩进不比它深的最近一层，相等是同级、更深是它的子项
    let mut indents: Vec<usize> = Vec::new();
    let mut items: Vec<Item> = Vec::new();
    for (index, raw) in text.lines().enumerate() {
        let line = index as u32 + 1;
        // 空行、只剩一个符号的行都不算主题，也不动缩进的栈
        let (level, body) = if headings {
            // 标题模式：不是标题的行是正文，不当主题
            match heading_level(raw.trim()) {
                Some(level) => (level - 1, raw.trim()[level..].trim()),
                None => continue,
            }
        } else {
            let width = raw
                .chars()
                .take_while(|c| c.is_whitespace())
                .map(|c| if c == '\t' { 4 } else { 1 })
                .sum::<usize>();
            let body = strip_bullet(raw.trim()).trim();
            if body.is_empty() {
                continue;
            }
            while indents.last().is_some_and(|&top| top > width) {
                indents.pop();
            }
            if !indents.last().is_some_and(|&top| top == width) {
                indents.push(width);
            }
            (indents.len() - 1, body)
        };
        if body.is_empty() {
            continue;
        }
        items.push(Item {
            line,
            level,
            text: body.to_string(),
        });
        if items.len() > MAX_TOPICS {
            return Err(issue(line, format!("大纲最多 {MAX_TOPICS} 个主题")));
        }
    }
    let Some(first) = items.first() else {
        return Err(issue(1, "没有可绘制的内容：每行写一个主题，用缩进表示层级"));
    };
    // 逐行挂到最近的上一层：栈里存每一层最后一个主题在 items 里的下标
    let mut parents: Vec<Option<usize>> = Vec::with_capacity(items.len());
    let mut stack: Vec<(usize, usize)> = Vec::new();
    for (index, item) in items.iter().enumerate() {
        while stack.last().is_some_and(|&(level, _)| level >= item.level) {
            stack.pop();
        }
        parents.push(stack.last().map(|&(_, at)| at));
        stack.push((item.level, index));
    }
    let build = |at: usize| assemble(&items, &parents, at);
    let roots: Vec<usize> = (0..items.len())
        .filter(|&index| parents[index].is_none())
        .collect();
    if roots.len() <= 1 {
        return Ok(build(0));
    }
    // 压根没有缩进的多条并列：第一行之后的第一条顶层条目报错，或者包进给定的中心主题里
    let Some(root) = root.map(str::trim).filter(|root| !root.is_empty()) else {
        return Err(issue(
            items[roots[1]].line,
            format!(
                "大纲只能有一个中心主题：「{}」之后又在顶层写了「{}」，把其余条目缩进一级",
                first.text, items[roots[1]].text
            ),
        ));
    };
    Ok(Topic {
        text: root.to_string(),
        children: roots.into_iter().map(build).collect(),
    })
}

/// 主题文字写进 Mermaid 的引号里：`#`、`"` 与实体记号冲突，写成实体。
fn quote(text: &str) -> String {
    format!("\"{}\"", text.replace('#', "#35;").replace('"', "#quot;"))
}

/// 把主题树写成 Mermaid 的 mindmap 代码（每级缩进两个空格，图形是圆角矩形）。
pub fn to_mermaid(root: &Topic) -> String {
    let mut code = String::from("mindmap\n");
    let mut next = 0usize;
    fn walk(topic: &Topic, depth: usize, next: &mut usize, code: &mut String) {
        code.push_str(&"  ".repeat(depth + 1));
        code.push_str(&format!("n{next}({})\n", quote(&topic.text)));
        *next += 1;
        for child in &topic.children {
            walk(child, depth + 1, next, code);
        }
    }
    walk(root, 0, &mut next, &mut code);
    code
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::mermaid::{self, MermaidStyle};
    use crate::engine::text::FakeMeasurer;

    fn tree(text: &str, children: &[&str]) -> Topic {
        Topic {
            text: text.into(),
            children: children
                .iter()
                .map(|text| Topic {
                    text: (*text).into(),
                    children: Vec::new(),
                })
                .collect(),
        }
    }

    #[test]
    fn indentation_decides_the_hierarchy() {
        let parsed = parse("项目计划\n  需求\n    调研\n  设计\n  验收", None).unwrap();
        assert_eq!(parsed.text, "项目计划");
        assert_eq!(names(&parsed), ["需求", "设计", "验收"]);
        assert_eq!(names(&parsed.children[0]), ["调研"]);
        assert!(parsed.children[1].children.is_empty());
        assert_eq!(parsed.count(), 5);
        // 顶格又写一行就是第二个中心主题
        assert_eq!(parse("项目计划\n  需求\n验收", None).unwrap_err().line, 3);
    }

    #[test]
    fn tabs_bullets_numbers_and_blank_lines_are_tolerated() {
        let parsed = parse(
            "- 项目计划\n\t* 需求\n\t\t1. 调研\n\n\t\t2) 访谈\n   + 设计\n",
            None,
        )
        .unwrap();
        assert_eq!(parsed.text, "项目计划");
        assert_eq!(parsed.children.len(), 2, "{:?}", parsed.children);
        assert_eq!(names(&parsed), ["需求", "设计"]);
        assert_eq!(names(&parsed.children[0]), ["调研", "访谈"]);
        // 「-」后面不跟空白的不当序号：就是文字的一部分
        assert_eq!(parse("-x\n  -y", None).unwrap().text, "-x");
        // 「1.5 倍」这种小数不当序号
        assert_eq!(parse("1.5 倍\n  x", None).unwrap().text, "1.5 倍");
    }

    /// 直接子主题的文字。
    fn names(topic: &Topic) -> Vec<&str> {
        topic.children.iter().map(|c| c.text.as_str()).collect()
    }

    #[test]
    fn markdown_headings_use_hash_levels() {
        let parsed = parse("# 计划\n## 需求\n### 调研\n## 设计\n#tagnoline\n", None).unwrap();
        assert_eq!(parsed.text, "计划");
        assert_eq!(names(&parsed), ["需求", "设计"]);
        assert_eq!(names(&parsed.children[0]), ["调研"]);
        // 第一行不是标题就按缩进算，「#」开头的行照常是文字
        let plain = parse("计划\n  # 需求\n", None).unwrap();
        assert_eq!(names(&plain), ["# 需求"]);
    }

    #[test]
    fn uneven_indent_nests_under_the_nearest_less_indented_line() {
        // 比 8 浅的 6 退到 4 那层的下面（与 c 同级）；比 6 深的 8 是 d 的子项，不会跳回去跟 c 同级
        let parsed = parse("a\n    b\n        c\n      d\n        e\n  f\n", None).unwrap();
        assert_eq!(names(&parsed), ["b", "f"]);
        assert_eq!(names(&parsed.children[0]), ["c", "d"]);
        assert_eq!(names(&parsed.children[0].children[1]), ["e"]);
    }

    #[test]
    fn several_top_level_lines_need_a_center_topic() {
        let error = parse("甲\n乙\n  丙\n", None).unwrap_err();
        assert_eq!(
            (error.line, error.message.as_str()),
            (
                2,
                "大纲只能有一个中心主题：「甲」之后又在顶层写了「乙」，把其余条目缩进一级"
            )
        );
        let wrapped = parse("甲\n乙\n  丙\n", Some("  计划 ")).unwrap();
        assert_eq!(wrapped.text, "计划");
        assert_eq!(names(&wrapped), ["甲", "乙"]);
        assert_eq!(names(&wrapped.children[1]), ["丙"]);
        // 中心主题是空白等于没给
        assert!(parse("甲\n乙\n", Some("  ")).is_err());
    }

    #[test]
    fn empty_text_and_too_many_topics_are_reported_with_a_line() {
        assert_eq!(
            parse("   \n\n\t\n", None).unwrap_err().message,
            "没有可绘制的内容：每行写一个主题，用缩进表示层级"
        );
        let long = (0..=MAX_TOPICS)
            .map(|i| format!("第{i}项"))
            .collect::<Vec<_>>()
            .join("\n");
        let error = parse(&format!("中心\n  {long}"), None).unwrap_err();
        // 中心 + 400 个子主题已经有 401 个：第 400 个子主题所在的行超了
        assert_eq!(error.line, 401);
        assert_eq!(error.message, "大纲最多 400 个主题");
    }

    #[test]
    fn the_mermaid_code_round_trips_text_with_special_characters() {
        let parsed = parse("根 #1 \"引号\" 50% [方] (圆) ;; <b>", None).unwrap();
        let code = to_mermaid(&parsed);
        assert!(code.starts_with("mindmap\n  n0("), "{code}");
        let diagram = mermaid::build(&code, &FakeMeasurer, &MermaidStyle::default());
        assert!(diagram.issues.is_empty(), "{:?}", diagram.issues);
        let texts = diagram
            .elements
            .iter()
            .filter_map(|e| match e {
                crate::engine::model::Element::Shape(s) => {
                    s.text.as_ref().map(|t| t.content.clone())
                }
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(texts, ["根 #1 \"引号\" 50% [方] (圆) ;; <b>"]);
    }

    #[test]
    fn the_mermaid_code_builds_a_mindmap_with_links() {
        let code = to_mermaid(&tree("中心", &["甲", "乙"]));
        let diagram = mermaid::build(&code, &FakeMeasurer, &MermaidStyle::default());
        assert!(diagram.issues.is_empty(), "{:?}", diagram.issues);
        let shapes = diagram
            .elements
            .iter()
            .filter(|e| matches!(e, crate::engine::model::Element::Shape(_)))
            .count();
        let links = diagram.elements.len() - shapes;
        assert_eq!((shapes, links), (3, 2));
        assert_eq!(
            code,
            "mindmap\n  n0(\"中心\")\n    n1(\"甲\")\n    n2(\"乙\")\n"
        );
    }
}
