//! Mermaid → 原生图形 + 连接线（「插入 → 插图 → Mermaid绘图」）。
//!
//! 流程图（`flowchart` / `graph`）在 [`flowchart`]：节点映射到内置符号表里的形状，连线是钉在两端
//! 固定端口上的直角连接线，边文字是连线标注，子图画成带标题的容器框；时序图（`sequenceDiagram`）
//! 在 [`sequence`]，尽力而为。分层布局在 [`layout`]。
//!
//! 解析不了的地方报成带行号的 [`MermaidIssue`]：出错的那一句跳过，其余照画——既不静默吞掉，
//! 也不因为一处错误放弃整张图。布局全在这里算完（节点尺寸用引擎的文字度量），产出 [`Element`]；
//! 命令层只管摆放与提交。

mod flowchart;
mod mindmap;
mod regenerate;
mod relations;
use super::layered as layout;
pub use regenerate::{
    apply_selection_edit, attach_source_with_keys, edit_subgraph, local_edit, regenerate,
    regenerate_any, selected_source, EditPlan, LocalEdit, MermaidMember,
};
pub use tidy::{header_word, tidy};
mod sequence;
mod source;
mod styles;
mod tidy;

/// 符号包符号装载了没有（`包/符号`）：Mermaid 里挑的符号只挂装载了的。
pub(crate) fn stencil_lookup(key: &str) -> bool {
    super::stencil::lookup(key).is_some()
}

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use self::source::{Header, Statement};
use super::dto::AppSettings;
use super::model::{DefaultLayer, Element, LineStyle, Page, PageSize, TextStyle};
use super::ops;
use super::text::TextMeasurer;

/// 一条问题：出问题的行与原因（原因可以直接展示）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/MermaidIssue.ts")]
pub struct MermaidIssue {
    /// 出问题的行（从 1 数）。
    pub line: u32,
    /// 原因。
    pub message: String,
}

/// 画图用的样式：新图形 / 连线的默认值（取自应用设置里的「默认文字 / 默认形状 / 默认连接线」）。
#[derive(Debug, Clone, PartialEq)]
pub struct MermaidStyle {
    /// 节点里的文字、连线标注、子图标题的样式。
    pub text: TextStyle,
    /// 节点的填充色。
    pub fill_color: String,
    /// 节点与子图框的线条色。
    pub stroke_color: String,
    /// 连线的底样式（线宽、终点箭头）；虚线 / 粗线 / 两端箭头按写法在它上面改。
    pub line: LineStyle,
}

impl Default for MermaidStyle {
    fn default() -> Self {
        Self::from_settings(&AppSettings::default())
    }
}

impl MermaidStyle {
    /// 取应用设置里的「默认文字 / 默认形状 / 默认连接线」。
    pub fn from_settings(settings: &AppSettings) -> Self {
        Self {
            text: settings.text.text_style(),
            fill_color: settings.shape.fill_color.clone(),
            stroke_color: settings.shape.stroke_color.clone(),
            line: settings.connector.line_style(),
        }
    }
}

/// 编译结果：元素、问题与内容的外接尺寸（pt）。
#[derive(Debug, Clone)]
pub struct MermaidDiagram {
    /// 图形的左上角在原点附近；连线绕出去的部分可能在负坐标。
    pub elements: Vec<Element>,
    /// 问题（带行号）。非空时不要插入：`elements` 是跳过出错语句之后画出来的那一部分。
    pub issues: Vec<MermaidIssue>,
    pub width: f64,
    pub height: f64,
    /// 每个元素的稳定来源键（按选区局部改图 / 保留位置重生成时认「对上的」元素）。
    pub keys: Vec<Option<String>>,
    /// 代码里挑了、运行时却没装载的符号包符号（`包/符号`，去重保序）。不算问题、不回修：没装载的
    /// 照内置替身画，界面拿它提示「先按内置形状画」。
    pub missing_stencils: Vec<String>,
}

/// 代码的长度上限（字节）：再长不排。
const MAX_CODE_BYTES: usize = 100_000;

/// 图里挑了、运行时却没装载的符号包符号（`包/符号`），去重保序。
fn missing_stencils(graph: &flowchart::Graph) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for key in graph
        .nodes
        .iter()
        .filter_map(|node| node.stencil.as_deref())
    {
        if !stencil_lookup(key) && !out.iter().any(|known| known == key) {
            out.push(key.to_string());
        }
    }
    out
}

/// Mermaid 里叫得出名字、这里还画不了的图：报「暂不支持」。其余认不出的第一行算缺少声明。
const OTHER_DIAGRAMS: &[&str] = &[
    "pie",
    "gantt",
    "journey",
    "gitGraph",
    "timeline",
    "requirementDiagram",
    "C4Context",
    "quadrantChart",
    "xychart",
    "sankey-beta",
    "block-beta",
    "packet-beta",
    "kanban",
    "architecture-beta",
    "radar-beta",
];

/// 把 Mermaid 代码编译成图形与连接线。纯函数：同一份代码、同一个度量、同一份样式，结果一样。
pub fn build(code: &str, measurer: &dyn TextMeasurer, style: &MermaidStyle) -> MermaidDiagram {
    let mut issues = Vec::new();
    let nothing = |issues: Vec<MermaidIssue>| MermaidDiagram {
        elements: Vec::new(),
        issues,
        width: 0.0,
        height: 0.0,
        keys: Vec::new(),
        missing_stencils: Vec::new(),
    };
    if code.len() > MAX_CODE_BYTES {
        return nothing(vec![MermaidIssue {
            line: 1,
            message: format!("代码太长：超过 {MAX_CODE_BYTES} 字节"),
        }]);
    }
    let source = source::source(code);
    let Some((line, head)) = source.head else {
        return nothing(vec![MermaidIssue {
            line: 1,
            message: "没有可绘制的内容：第一行要声明图的类型，如 flowchart TD 或 sequenceDiagram"
                .to_string(),
        }]);
    };
    let header = source::header(head.split(';').next().unwrap_or(head));
    // 图类型声明之后、同一行里用分号隔开的语句
    let mut statements: Vec<Statement<'_>> = source::split_statements(head)
        .into_iter()
        .skip(1)
        .map(|piece| (line, piece))
        .collect();
    match header {
        Header::Flowchart(direction, unknown) => {
            if let Some(unknown) = unknown {
                issues.push(MermaidIssue {
                    line,
                    message: format!("无法识别的方向「{unknown}」"),
                });
            }
            for &(number, text) in &source.body {
                statements.extend(
                    source::split_statements(text)
                        .into_iter()
                        .map(|piece| (number, piece)),
                );
            }
            let graph = flowchart::parse(&statements, direction, &style.line, &mut issues);
            let missing = missing_stencils(&graph);
            let (elements, keys) = flowchart::compile_with_keys(&graph, measurer, style);
            let mut diagram = finish(elements, keys, issues);
            diagram.missing_stencils = missing;
            diagram
        }
        Header::Sequence => {
            // 时序图一句就是一行（消息文字里可以有分号）
            statements.extend(source.body.iter().copied());
            finish(
                sequence::compile(&statements, measurer, style, &mut issues),
                Vec::new(),
                issues,
            )
        }
        Header::Other(name) if name.eq_ignore_ascii_case("mindmap") => {
            if !source::split_word(head).1.is_empty() || !statements.is_empty() {
                issues.push(MermaidIssue {
                    line,
                    message: "mindmap 声明应单独占一行".into(),
                });
            }
            finish(
                mindmap::compile(code, line, &source.body, measurer, style, &mut issues),
                Vec::new(),
                issues,
            )
        }
        Header::Other(name)
            if matches!(
                name.to_ascii_lowercase().as_str(),
                "classdiagram"
                    | "classdiagram-v2"
                    | "statediagram"
                    | "statediagram-v2"
                    | "erdiagram"
            ) =>
        {
            for &(number, text) in &source.body {
                if name.eq_ignore_ascii_case("erDiagram") {
                    statements.push((number, text));
                } else {
                    statements.extend(
                        source::split_statements(text)
                            .into_iter()
                            .map(|piece| (number, piece)),
                    );
                }
            }
            let graph = relations::parse(&name, &statements, style, &mut issues);
            let missing = missing_stencils(&graph);
            let (elements, keys) = flowchart::compile_with_keys(&graph, measurer, style);
            let mut diagram = finish(elements, keys, issues);
            diagram.missing_stencils = missing;
            diagram
        }
        Header::Other(name) => {
            let supported = "目前支持流程图、时序图、类图、状态图、实体关系图和思维导图（flowchart / graph、sequenceDiagram、classDiagram、stateDiagram-v2、erDiagram、mindmap）";
            let message = if OTHER_DIAGRAMS.contains(&name.as_str()) {
                format!("暂不支持「{name}」图：{supported}")
            } else {
                format!("缺少图类型声明：第一行要声明图的类型（{supported}），现在是「{head}」")
            };
            nothing(vec![MermaidIssue { line, message }])
        }
    }
}

/// 整体平移，让内容的左上角落在原点上（连线绕出去的部分可能在负坐标），并量出外接尺寸。
/// 平移量取整，元素的坐标落在整数上。
fn finish(
    elements: Vec<Element>,
    mut keys: Vec<Option<String>>,
    issues: Vec<MermaidIssue>,
) -> MermaidDiagram {
    keys.resize(elements.len(), None);
    let page = Page {
        expansion_offset: None,
        ruler_guides: None,
        style_rules: None,
        id: String::new(),
        name: String::new(),
        size: PageSize {
            width: 0.0,
            height: 0.0,
        },
        elements: elements.clone(),
        background: None,
        auto_expand: false,
        active_layer: None,
        default_layer: DefaultLayer::default(),
        frame: None,
        layers: Vec::new(),
        line_jump: None,
        setup: None,
        fields: None,
        watermark: None,
        background_image: None,
        section_id: None,
        view_hidden_layers: Vec::new(),
        collapsed_groups: Vec::new(),
        steps: Vec::new(),
        view_drill: None,
        nested_groups: Vec::new(),
    };
    let Some(bounds) = ops::content_bounds(&page) else {
        return MermaidDiagram {
            elements,
            issues,
            width: 0.0,
            height: 0.0,
            keys,
            missing_stencils: Vec::new(),
        };
    };
    let (dx, dy) = (-bounds.min_x.round(), -bounds.min_y.round());
    MermaidDiagram {
        elements: elements
            .iter()
            .map(|element| ops::translate_element(element, dx, dy))
            .collect(),
        issues,
        width: (bounds.max_x + dx).round().max(1.0),
        height: (bounds.max_y + dy).round().max(1.0),
        keys,
        missing_stencils: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::dto::ElementKindTag;
    use crate::engine::model::ShapeKind;
    use crate::engine::text::FakeMeasurer;

    fn build_code(code: &str) -> MermaidDiagram {
        build(code, &FakeMeasurer, &MermaidStyle::default())
    }

    fn shapes_of(diagram: &MermaidDiagram) -> Vec<&crate::engine::model::ShapeElement> {
        diagram
            .elements
            .iter()
            .filter_map(|element| match element {
                Element::Shape(shape) => Some(shape),
                _ => None,
            })
            .collect()
    }

    fn connectors_of(diagram: &MermaidDiagram) -> Vec<&crate::engine::model::ConnectorElement> {
        diagram
            .elements
            .iter()
            .filter_map(|element| match element {
                Element::Connector(connector) => Some(connector),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn empty_code_reports_one_issue_and_draws_nothing() {
        for code in ["", "   \n\n", "%% 只有注释\n"] {
            let diagram = build_code(code);
            assert!(diagram.elements.is_empty(), "{code:?}");
            assert_eq!(diagram.issues.len(), 1, "{code:?}");
            assert_eq!(diagram.issues[0].line, 1);
            assert!(diagram.issues[0].message.contains("没有可绘制的内容"));
        }
    }

    #[test]
    fn other_diagram_types_say_so_with_the_line_number() {
        // 前面有 front matter 与注释：行号按原代码数
        let diagram = build_code("---\ntitle: x\n---\n\npie titlePets\n  \"Dogs\" : 386\n");
        assert!(diagram.elements.is_empty());
        assert_eq!(diagram.issues.len(), 1);
        assert_eq!(diagram.issues[0].line, 5);
        assert!(diagram.issues[0].message.contains("pie"));
        assert!(diagram.issues[0].message.contains("暂不支持"));
        // 声明的第一句不是图的类型：按「缺少图类型声明」报，不当成画不了的图
        let diagram = build_code("A --> B");
        assert_eq!(diagram.issues.len(), 1);
        assert!(
            diagram.issues[0].message.contains("缺少图类型声明"),
            "{:?}",
            diagram.issues
        );
    }

    #[test]
    fn oversized_code_is_refused() {
        let code = "flowchart TD\n".to_string() + &"A --> B\n".repeat(30_000);
        let diagram = build_code(&code);
        assert!(diagram.elements.is_empty());
        assert_eq!(diagram.issues.len(), 1);
        assert!(diagram.issues[0].message.contains("代码太长"));
    }

    #[test]
    fn a_bad_line_is_reported_and_the_rest_is_still_drawn() {
        let diagram = build_code("flowchart TD\n  A --> B\n  A -> C\n  B --> D\n");
        assert_eq!(diagram.issues.len(), 1);
        assert_eq!(diagram.issues[0].line, 3);
        assert!(
            diagram.issues[0].message.contains("不完整"),
            "{}",
            diagram.issues[0].message
        );
        // 两个错误各报一行
        let diagram = build_code("flowchart TD\n  A -> C\n  B --> D\n  what is this\n");
        let lines: Vec<u32> = diagram.issues.iter().map(|issue| issue.line).collect();
        assert_eq!(lines, vec![2, 4]);
        assert!(diagram.issues[1].message.contains("无法识别的语句"));
    }

    #[test]
    fn elements_start_at_the_origin_and_the_size_matches_the_content() {
        let diagram =
            build_code("flowchart LR\n  start([开始]) --> check{通过?}\n  check -->|是| done\n");
        assert!(diagram.issues.is_empty(), "{:?}", diagram.issues);
        assert!(diagram.width > 0.0 && diagram.height > 0.0);
        let min_x = diagram
            .elements
            .iter()
            .map(|element| element.base().x)
            .fold(f64::INFINITY, f64::min);
        let min_y = diagram
            .elements
            .iter()
            .map(|element| element.base().y)
            .fold(f64::INFINITY, f64::min);
        assert_eq!((min_x, min_y), (0.0, 0.0));
        let max_x = diagram
            .elements
            .iter()
            .map(|element| element.base().x + element.base().width)
            .fold(0.0, f64::max);
        assert_eq!(max_x, diagram.width);
    }

    #[test]
    fn two_builds_of_the_same_code_agree() {
        let code = "flowchart TD\n  A[Order] --> B{Paid?}\n  B -->|yes| C[(DB)]\n  B -->|no| D\n";
        let (first, second) = (build_code(code), build_code(code));
        assert_eq!(first.issues, second.issues);
        assert_eq!(first.width, second.width);
        assert_eq!(first.height, second.height);
        assert_eq!(first.elements.len(), second.elements.len());
    }

    #[test]
    fn new_elements_use_the_configured_defaults() {
        let mut settings = AppSettings::default();
        settings.shape.fill_color = "#d9ecff".to_string();
        settings.shape.stroke_color = "#0b5ed7".to_string();
        settings.text.font_size = 14.0;
        settings.connector.width = 2.0;
        settings.connector.end_arrow = crate::engine::model::Arrowhead::Open;
        let diagram = super::build(
            "flowchart TD\n  A --> B\n",
            &FakeMeasurer,
            &MermaidStyle::from_settings(&settings),
        );
        let shapes = shapes_of(&diagram);
        assert_eq!(shapes.len(), 2);
        for shape in &shapes {
            assert_eq!(shape.style.fill.color.as_deref(), Some("#d9ecff"));
            assert_eq!(shape.style.stroke.color, "#0b5ed7");
            assert_eq!(shape.text.as_ref().expect("文字").style.font_size, 14.0);
        }
        let line = &connectors_of(&diagram)[0].style;
        assert_eq!(line.width, 2.0);
        assert_eq!(line.end_arrow, crate::engine::model::Arrowhead::Open);
        // 子图的框跟着线条色走：底是它的淡色
        let diagram = super::build(
            "flowchart TD\n  subgraph S\n    A --> B\n  end\n",
            &FakeMeasurer,
            &MermaidStyle::from_settings(&settings),
        );
        let frame = shapes_of(&diagram)[0];
        assert_eq!(frame.shape, ShapeKind::Container);
        assert_eq!(frame.style.stroke.color, "#0b5ed7");
        let expected = crate::engine::theme::tint_shade("#0b5ed7", 0.88).expect("合法色值");
        assert_eq!(frame.style.fill.color.as_deref(), Some(expected.as_str()));
    }

    #[test]
    fn every_element_is_one_of_the_three_kinds_and_their_ids_are_unique() {
        let diagram = build_code(
            "flowchart TD\n  subgraph 外层\n    A --> B\n    subgraph 内层\n      B --> C[/数据/]\n    end\n  end\n  A -. text .-> D\n",
        );
        assert!(diagram.issues.is_empty(), "{:?}", diagram.issues);
        let mut ids: Vec<&str> = diagram
            .elements
            .iter()
            .map(|e| e.base().id.as_str())
            .collect();
        ids.sort_unstable();
        let count = ids.len();
        ids.dedup();
        assert_eq!(ids.len(), count);
        assert!(diagram.elements.iter().all(|element| matches!(
            crate::engine::dto::ElementKindTag::of(element),
            ElementKindTag::Shape | ElementKindTag::Connector | ElementKindTag::Text
        )));
    }
}
