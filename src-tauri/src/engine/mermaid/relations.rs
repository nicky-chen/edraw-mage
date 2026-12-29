//! 关系图共用流程图的分层布局、文本度量、原生节点和端口。源标识独立于显示名。
use super::{
    flowchart::{self, Cluster, Edge, Graph, Node},
    source::{self, Direction, Statement},
    MermaidIssue, MermaidStyle,
};
use crate::engine::model::{Arrowhead, DashStyle, ShapeKind};
use std::collections::HashMap;

#[derive(PartialEq, Clone, Copy)]
enum Kind {
    Class,
    State,
    Entity,
}

struct Diagram<'a> {
    kind: Kind,
    ids: HashMap<String, usize>,
    graph: Graph,
    style: &'a MermaidStyle,
    block: Option<(u32, usize)>,
    states: Vec<(u32, usize)>,
}

type Result<T> = std::result::Result<T, &'static str>;

fn label(s: &str) -> String {
    source::label(s.trim().trim_matches('"'))
}

fn identifier(s: &str) -> Result<&str> {
    let s = s.trim();
    if s.is_empty() || !s.chars().all(|c| c.is_alphanumeric() || "_-.~".contains(c)) {
        return Err("节点名称为空或含不支持的符号");
    }
    Ok(s)
}

impl Diagram<'_> {
    fn scope(&self) -> usize {
        self.states.last().map_or(0, |&(_, index)| index)
    }

    fn node(&mut self, raw: &str, target: bool) -> Result<usize> {
        let raw = raw.trim();
        let terminal = self.kind == Kind::State && raw == "[*]";
        let id = if terminal {
            if target {
                "[*]end"
            } else {
                "[*]start"
            }
        } else {
            identifier(raw)?
        };
        let key = if terminal {
            format!("{}:{id}", self.scope())
        } else {
            id.to_owned()
        };
        if let Some(&index) = self.ids.get(&key) {
            return Ok(index);
        }
        let i = self.graph.nodes.len();
        if i >= flowchart::MAX_NODES {
            return Err("图太大：节点超过 400 个");
        }
        let node_id = key.clone();
        self.ids.insert(key, i);
        let (shape, text) = if terminal {
            (ShapeKind::Circle, if target { "◉" } else { "●" }.to_owned())
        } else if self.kind == Kind::State {
            (ShapeKind::RoundedRectangle, id.to_owned())
        } else {
            (ShapeKind::Rectangle, id.to_owned())
        };
        self.graph.nodes.push(Node {
            id: node_id,
            paint: Default::default(),
            text,
            shape,
            flip_h: false,
            flip_v: false,
            stencil: None,
            cluster: self.scope(),
        });
        Ok(i)
    }

    fn declared_node(&mut self, decl: &str) -> Result<usize> {
        if let Some((id, alias)) = decl.trim().split_once('[') {
            let name = label(alias.strip_suffix(']').ok_or("名称缺少结束符 ]")?);
            if name.is_empty() {
                return Err("显示名称不能为空");
            }
            let i = self.node(id, false)?;
            // 允许成员行先于带别名的声明，不丢失已经读入的字段。
            let text = &mut self.graph.nodes[i].text;
            let end = text.find('\n').unwrap_or(text.len());
            text.replace_range(..end, &name);
            Ok(i)
        } else {
            self.node(decl, false)
        }
    }

    fn member(&mut self, i: usize, text: &str) -> Result<()> {
        if text.trim().is_empty() {
            return Err("成员或属性不能为空");
        }
        let value = &mut self.graph.nodes[i].text;
        value.push('\n');
        value.push_str(&label(text));
        Ok(())
    }

    fn statement(&mut self, line: u32, s: &str) -> Result<()> {
        let s = s.trim();
        if let Some((_, i)) = self.block {
            if s == "}" {
                self.block = None;
                return Ok(());
            }
            if s.contains(['{', '}']) {
                return Err("成员块中不支持嵌套声明");
            }
            return self.member(i, s);
        }
        if let Some(dir) = s.strip_prefix("direction ") {
            let direction = Direction::parse(dir.trim()).ok_or("未知的排列方向")?;
            if let Some(&(_, index)) = self.states.last() {
                self.graph.clusters[index].direction = Some(direction);
            } else {
                self.graph.direction = direction;
            }
            return Ok(());
        }
        if self.kind == Kind::State {
            if s == "}" {
                self.states.pop().ok_or("没有对应的复合状态声明")?;
                return Ok(());
            }
            if let Some(decl) = s.strip_prefix("state ") {
                let open = decl.ends_with('{');
                let decl = decl.strip_suffix('{').unwrap_or(decl).trim();
                let choice = decl.ends_with("<<choice>>");
                let decl = decl.strip_suffix("<<choice>>").unwrap_or(decl).trim();
                let (id, title) = decl
                    .rsplit_once(" as ")
                    .map_or((decl, None), |(name, id)| (id, Some(label(name))));
                let i = self.node(identifier(id)?, false)?;
                if let Some(title) = title {
                    self.graph.nodes[i].text = title;
                }
                if open {
                    if choice || self.graph.nodes[i].shape == ShapeKind::Diamond {
                        return Err("选择节点不能包含子状态");
                    }
                    if self.graph.frames.contains_key(&i) {
                        return Err("复合状态重复声明");
                    }
                    if self.states.len() >= 8 || self.graph.clusters.len() > flowchart::MAX_CLUSTERS
                    {
                        return Err("复合状态最多嵌套 8 层，总数不超过 60 个");
                    }
                    let parent = self.scope();
                    self.graph.nodes[i].cluster = parent;
                    let index = self.graph.clusters.len();
                    self.graph.clusters.push(Cluster {
                        title: String::new(),
                        parent,
                        direction: None,
                    });
                    self.graph.frames.insert(i, index);
                    self.states.push((line, index));
                } else if choice {
                    self.graph.nodes[i].shape = ShapeKind::Diamond;
                }
                return Ok(());
            }
        } else {
            let declaration = if self.kind == Kind::Class {
                s.strip_prefix("class ")
            } else {
                Some(s)
            };
            if let Some(decl) = declaration {
                if let Some((id, body)) = decl
                    .split_once('{')
                    .filter(|(id, _)| identifier(id.split('[').next().unwrap_or("")).is_ok())
                {
                    let i = self.declared_node(id)?;
                    if let Some(members) = body.trim().strip_suffix('}') {
                        for field in members.split(';').map(str::trim).filter(|v| !v.is_empty()) {
                            self.member(i, field)?;
                        }
                    } else if body.trim().is_empty() {
                        self.block = Some((line, i));
                    } else {
                        return Err("成员块缺少结束符 }");
                    }
                    return Ok(());
                }
                if self.kind == Kind::Class || (decl.ends_with(']') && decl.contains('[')) {
                    self.declared_node(decl)?;
                    return Ok(());
                }
            }
        }
        let (pair, desc) = s
            .split_once(':')
            .map_or((s, None), |(a, b)| (a.trim(), Some(b.trim())));
        let Some((left, right, dashed, begin, end, cardinality)) = relation(pair, self.kind)?
        else {
            if self.kind == Kind::Entity && desc.is_some() {
                return Err("实体关系缺少基数和连接符");
            }
            let i = self.node(pair, false)?;
            if let Some(desc) = desc {
                self.member(i, desc)?;
            }
            return Ok(());
        };
        if self.graph.edges.len() >= flowchart::MAX_EDGES {
            return Err("图太大：连线超过 800 条");
        }
        let from = self.node(left, false)?;
        let to = self.node(right, true)?;
        let mut pen = self.style.line.clone();
        pen.begin_arrow = begin;
        pen.end_arrow = end;
        if dashed {
            pen.dash = DashStyle::Dash;
        }
        let title = desc.map(label).unwrap_or_default();
        let label = [cardinality, title]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        self.graph.edges.push(Edge {
            from,
            to,
            label,
            line: pen,
        });
        Ok(())
    }
}

type Relation<'a> = (&'a str, &'a str, bool, Arrowhead, Arrowhead, String);

fn relation(pair: &str, kind: Kind) -> Result<Option<Relation<'_>>> {
    use Arrowhead::{Diamond, HollowDiamond, HollowTriangle as Triangle, None as Plain, Open};
    if kind == Kind::Entity {
        let mut words = pair.split_whitespace();
        let (Some(left), Some(link), Some(right)) = (words.next(), words.next(), words.next())
        else {
            return Ok(None);
        };
        let (a, b) = link
            .split_once("--")
            .or_else(|| link.split_once(".."))
            .ok_or("实体关系需要 -- 或 ..")?;
        let count = |s| match s {
            "||" => Ok(Arrowhead::ErOne),
            "o|" | "|o" => Ok(Arrowhead::ErOptional),
            "}o" | "o{" => Ok(Arrowhead::ErMany),
            "}|" | "|{" => Ok(Arrowhead::ErOneMany),
            _ => Err("无法识别实体基数"),
        };
        if words.next().is_some() {
            return Err("请在实体关系描述前加入冒号");
        }
        return Ok(Some((
            left,
            right,
            link.contains(".."),
            count(a)?,
            count(b)?,
            String::new(),
        )));
    }
    // 两侧都带装饰的运算符优先，否则短前缀会把右端标记吞进节点名。
    for (op, start, end) in [
        ("<|--|>", Triangle, Triangle),
        ("<|..|>", Triangle, Triangle),
        ("*--*", Diamond, Diamond),
        ("*..*", Diamond, Diamond),
        ("o--o", HollowDiamond, HollowDiamond),
        ("o..o", HollowDiamond, HollowDiamond),
        ("<..>", Open, Open),
        ("()--", Arrowhead::Circle, Plain),
        ("--()", Plain, Arrowhead::Circle),
        ("*..", Diamond, Plain),
        ("..*", Plain, Diamond),
        ("o..", HollowDiamond, Plain),
        ("..o", Plain, HollowDiamond),
        ("<|--", Triangle, Plain),
        ("--|>", Plain, Triangle),
        ("<|..", Triangle, Plain),
        ("..|>", Plain, Triangle),
        ("*--", Diamond, Plain),
        ("--*", Plain, Diamond),
        ("o--", HollowDiamond, Plain),
        ("--o", Plain, HollowDiamond),
        ("<-->", Open, Open),
        ("-->", Plain, Open),
        ("<--", Open, Plain),
        ("..>", Plain, Open),
        ("<..", Open, Plain),
        ("--", Plain, Plain),
        ("..", Plain, Plain),
    ] {
        if kind == Kind::State && op != "-->" {
            continue;
        }
        let Some((l, r)) = pair.split_once(op) else {
            continue;
        };
        if (op.starts_with('o') && !l.ends_with(char::is_whitespace))
            || (op.ends_with('o') && !r.starts_with(char::is_whitespace))
        {
            continue;
        }
        let (l, r) = (l.trim(), r.trim());
        let (l, a) = l
            .strip_suffix('"')
            .and_then(|x| x.rsplit_once('"'))
            .unwrap_or((l, ""));
        let (b, r) = r
            .strip_prefix('"')
            .and_then(|x| x.split_once('"'))
            .unwrap_or(("", r));
        let counts = if a.is_empty() && b.is_empty() {
            String::new()
        } else {
            format!("{a} ↔ {b}")
        };
        return Ok(Some((
            l.trim(),
            r.trim(),
            op.contains(".."),
            start,
            end,
            counts,
        )));
    }
    Ok(None)
}

pub(super) fn parse(
    name: &str,
    statements: &[Statement<'_>],
    style: &MermaidStyle,
    issues: &mut Vec<MermaidIssue>,
) -> Graph {
    let kind = match name.to_ascii_lowercase().as_str() {
        "classdiagram" | "classdiagram-v2" => Kind::Class,
        "erdiagram" => Kind::Entity,
        _ => Kind::State,
    };
    let mut diagram = Diagram {
        kind,
        graph: flowchart::parse(&[], Direction::Down, &style.line, issues),
        ids: HashMap::new(),
        style,
        block: None,
        states: Vec::new(),
    };
    for &(line, statement) in statements {
        if let Err(message) = diagram.statement(line, statement) {
            issues.push(MermaidIssue {
                line,
                message: message.to_owned(),
            });
            if issues.len() >= 50 {
                break;
            }
        }
    }
    if let Some((line, _)) = diagram.block {
        issues.push(MermaidIssue {
            line,
            message: "成员块缺少结束符 }".into(),
        });
    }
    for (line, _) in diagram.states {
        issues.push(MermaidIssue {
            line,
            message: "复合状态缺少结束符 }".into(),
        });
    }
    for (&node, &index) in &diagram.graph.frames {
        diagram.graph.clusters[index]
            .title
            .clone_from(&diagram.graph.nodes[node].text);
    }
    diagram.graph
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{
        mermaid::build,
        model::{Element, Endpoint},
        text::FakeMeasurer,
    };
    #[test]
    fn composite_states_are_native_nested_frames_with_local_terminals() {
        let code = r#"stateDiagram-v2
[*] --> Active
state "处理中" as Active {
    direction LR
    [*] --> Review
    state "嵌套状态标题需要完整放在分隔线以上" as Review {
        [*] --> Draft
        Draft --> [*]
    }
    Review --> [*]
}
Active --> [*]"#;
        let diagram = build(code, &FakeMeasurer, &MermaidStyle::default());
        assert!(diagram.issues.is_empty(), "{:?}", diagram.issues);
        let frames: Vec<_> = diagram
            .elements
            .iter()
            .filter_map(|e| match e {
                Element::Shape(s) if s.shape == ShapeKind::Container => Some(&s.base),
                _ => None,
            })
            .collect();
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[1].container_id.as_ref(), Some(&frames[0].id));
        let members = |id: Option<&String>| {
            diagram
                .elements
                .iter()
                .filter(|e| {
                    e.base().container_id.as_ref() == id && !matches!(e, Element::Connector(_))
                })
                .collect::<Vec<_>>()
        };
        for (index, frame) in frames.iter().enumerate() {
            let children = members(Some(&frame.id));
            assert_eq!(children.len(), 4);
            for child in children {
                let b = child.base();
                assert!(b.x >= frame.x && b.x + b.width <= frame.x + frame.width);
                let header = frame.y + frame.height * crate::engine::shapes::HEADER_RATIO;
                if matches!(child, Element::Text(_)) {
                    assert!(b.y >= frame.y && b.y + b.height <= header);
                } else {
                    assert!(b.y >= header && b.y + b.height <= frame.y + frame.height);
                }
            }
            let parent = if index == 0 {
                None
            } else {
                Some(&frames[0].id)
            };
            let peers = members(parent);
            let ends: Vec<_> = peers
                .iter()
                .filter(|e| matches!(e,Element::Shape(s) if s.shape == ShapeKind::Circle))
                .collect();
            assert_eq!(ends.len(), 2);
            if index == 0 {
                assert!(ends[0].base().y < frame.y && ends[1].base().y > frame.y);
            } else {
                assert!(ends[0].base().x < frame.x && ends[1].base().x > frame.x);
            }
            for (a, b) in [
                (&ends[0].base().id, &frame.id),
                (&frame.id, &ends[1].base().id),
            ] {
                assert!(diagram.elements.iter().any(|e| matches!(e, Element::Connector(c)
                    if matches!((&c.start,&c.end),(Endpoint::Port{element_id:from,..},Endpoint::Port{element_id:to,..}) if from==a && to==b))));
            }
        }
        assert_eq!(diagram.elements.len(), 17);
    }

    #[test]
    fn bad_state_blocks_keep_the_declaration_line_and_do_not_create_cycles() {
        for (code, at) in [
            ("stateDiagram-v2\n%% skip\nstate A {\nA --> B", 3),
            ("stateDiagram-v2\nstate A {\n}\n}", 4),
            ("stateDiagram-v2\nstate A {\nstate A {\n}\n}", 3),
            ("stateDiagram-v2\nstate A {\n}\nstate A {\n}", 4),
            ("stateDiagram-v2\nstate A <<choice>> {", 2),
        ] {
            let diagram = build(code, &FakeMeasurer, &MermaidStyle::default());
            assert_eq!(diagram.issues[0].line, at, "{code}");
        }
    }

    #[test]
    fn class_relation_pairs_keep_both_heads_and_do_not_consume_class_names() {
        use Arrowhead::{Circle, Diamond, HollowDiamond, HollowTriangle, None as Plain, Open};
        for (op, start, end) in [
            ("<|--|>", HollowTriangle, HollowTriangle),
            ("<|..|>", HollowTriangle, HollowTriangle),
            ("*--*", Diamond, Diamond),
            ("*..*", Diamond, Diamond),
            ("o--o", HollowDiamond, HollowDiamond),
            ("o..o", HollowDiamond, HollowDiamond),
            ("*..", Diamond, Plain),
            ("..*", Plain, Diamond),
            ("o..", HollowDiamond, Plain),
            ("..o", Plain, HollowDiamond),
            ("<..>", Open, Open),
            ("()--", Circle, Plain),
            ("--()", Plain, Circle),
        ] {
            let pair = format!(r#"Foo "1" {op} "many" order"#);
            let actual = relation(&pair, Kind::Class).unwrap().unwrap();
            assert_eq!(
                actual,
                (
                    "Foo",
                    "order",
                    op.contains(".."),
                    start,
                    end,
                    "1 ↔ many".into()
                ),
                "{op}"
            );
        }
        for pair in ["Foo--order", "Foo..order"] {
            let actual = relation(pair, Kind::Class).unwrap().unwrap();
            assert_eq!(
                actual,
                (
                    "Foo",
                    "order",
                    pair.contains(".."),
                    Plain,
                    Plain,
                    String::new()
                )
            );
        }
        assert!(relation("A <..> B", Kind::State).unwrap().is_none());
    }

    #[test]
    fn class_aliases_members_and_relation_markers_are_preserved() {
        let class = build("classDiagram-v2\nA : +int id\nclass A[订单] {\n+submit()\n}\nA <|.. B\nA o-- C\nB *-- C", &FakeMeasurer,&MermaidStyle::default());
        assert!(class.issues.is_empty(), "{:?}", class.issues);
        let Element::Shape(a) = &class.elements[0] else {
            panic!()
        };
        assert_eq!(a.text.as_ref().unwrap().content, "订单\n+int id\n+submit()");
        let arrows = class
            .elements
            .iter()
            .filter_map(|e| match e {
                Element::Connector(c) => Some(c.style.begin_arrow),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(
            arrows,
            [
                Arrowhead::HollowTriangle,
                Arrowhead::HollowDiamond,
                Arrowhead::Diamond
            ]
        );
        let er = build(
            "erDiagram\nA[客户] {\nint id PK\n}\nA ||--o{ B : owns\nB |o..|{ C : lines",
            &FakeMeasurer,
            &MermaidStyle::default(),
        );
        assert!(er.issues.is_empty(), "{:?}", er.issues);
        let arrows = er
            .elements
            .iter()
            .filter_map(|e| match e {
                Element::Connector(c) => Some((c.style.begin_arrow, c.style.end_arrow)),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(
            arrows,
            [
                (Arrowhead::ErOne, Arrowhead::ErMany),
                (Arrowhead::ErOptional, Arrowhead::ErOneMany)
            ]
        );
    }

    #[test]
    fn relations_use_editable_text_and_bound_connectors() {
        for (source, expected, label) in [
            (
                "classDiagram\nclass A {\n+String name\n+run()\n}\nA <|-- B : extends",
                "A\n+String name\n+run()",
                "extends",
            ),
            (
                "classDiagram\nA \"1\" *-- \"many\" B : owns",
                "A",
                "1 ↔ many owns",
            ),
            (
                "stateDiagram-v2\ndirection LR\nstate \"草稿\" as Draft\nDraft --> Done : 完成",
                "草稿",
                "完成",
            ),
            (
                "erDiagram\nUSER {\nint id PK\n}\nUSER ||--o{ ORDER : places",
                "USER\nint id PK",
                "places",
            ),
        ] {
            let diagram = build(source, &FakeMeasurer, &MermaidStyle::default());
            assert!(diagram.issues.is_empty(), "{:?}", diagram.issues);
            let [Element::Shape(a), Element::Shape(b), Element::Connector(c)] =
                diagram.elements.as_slice()
            else {
                panic!("{source}")
            };
            assert_eq!(a.text.as_ref().unwrap().content, expected);
            assert_eq!(c.text.as_ref().unwrap().content, label);
            assert!(matches!(&c.start,Endpoint::Port{element_id,..} if element_id==&a.base.id));
            assert!(matches!(&c.end,Endpoint::Port{element_id,..} if element_id==&b.base.id));
        }
    }
    #[test]
    fn start_and_end_are_distinct_and_errors_keep_original_line_numbers() {
        let diagram = build(
            "stateDiagram; [*] --> Open; Open --> [*]",
            &FakeMeasurer,
            &MermaidStyle::default(),
        );
        assert!(diagram.issues.is_empty(), "{:?}", diagram.issues);
        assert_eq!(diagram.elements.len(), 5);
        for source in [
            "classDiagram\n%% comment\nclass A {\n+field",
            "erDiagram\n\nA zz--o{ B : bad",
            "stateDiagram\n\nX -->",
        ] {
            let result = build(source, &FakeMeasurer, &MermaidStyle::default());
            assert_eq!(result.issues[0].line, 3);
        }
    }
}
