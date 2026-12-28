//! 总是从当前页的连接端点还原上下级。跨分支连线和回环不会造成重复选择。
use super::geom::{element_bounds, to_document, Point};
use super::ops::{self, ChangeSet};
use super::protection::base_mut;
use crate::error::AppResult;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::layers;
use super::model::{Element, Endpoint, Page};
use std::collections::{HashMap, HashSet, VecDeque};

#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TreeScope.ts")]
pub enum TreeScope {
    Branch,
    Peers,
    Level,
    Chart,
}

/// 大纲与画布共享同一棵可见主题树。只传标识，标题和保护状态取当前渲染项。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/OutlineRow.ts")]
pub struct OutlineRow {
    pub id: String,
    pub depth: usize,
    pub parent: Option<String>,
    pub folded: Option<bool>,
    pub indent: Option<String>,
    pub outdent: Option<String>,
    /// 这一行属于一张按代码生成的思维导图时，那张图的来源元素 id（文本模式按它「更新这张图」）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub owner: Option<String>,
}

pub fn outline(page: &Page, ws: &super::dto::TemplateWorkspace) -> Option<Vec<OutlineRow>> {
    if !matches!(ws.category.as_str(), "org" | "mindmap") {
        return None;
    }
    let departments = ws.template == "org_dept";
    let down = ws.category == "org" || ws.template == "mind_tree";
    let mut tree = Tree::of(page, departments);
    let nodes: HashMap<_, _> = page
        .elements
        .iter()
        .map(|e| (e.base().id.as_str(), e))
        .collect();
    // 新增、换序后的连线顺序不一定等于阅读顺序。
    for children in tree.children.values_mut() {
        children.sort_by(|a, b| {
            let coord = |id: &str| {
                let at = element_bounds(nodes[id].base()).center();
                if down {
                    at.x
                } else {
                    at.y
                }
            };
            coord(a).total_cmp(&coord(b))
        });
    }
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    // 先取根，再补无根的环和独立组件。多上级节点只显示一次。
    for &root in tree
        .nodes
        .iter()
        .filter(|id| !tree.parents.contains_key(**id))
        .chain(&tree.nodes)
    {
        let mut stack = vec![(root, None::<&str>, 0, None::<&str>)];
        while let Some((id, parent, depth, previous)) = stack.pop() {
            if !seen.insert(id) {
                continue;
            }
            let item = nodes[id];
            let base = item.base();
            let children = tree.children.get(id).map(Vec::as_slice).unwrap_or_default();
            let folded = base.fold.is_some_and(|f| f.downstream);
            let unlocked = !layers::is_locked(page, item) && base.group_id.is_none();
            let unique = |key: &str| match tree.parents.get(key)?.as_slice() {
                [only] => Some(*only),
                _ => None,
            };
            // 部门框推断出的归属以及矩阵交叉关系不能当成普通父子连线改写。
            let movable = unlocked
                && !folded
                && base.protection.is_empty()
                && parent.is_some()
                && unique(id) == parent
                && !departments
                && !matches!(ws.template.as_str(), "org_matrix" | "org_project");
            let target = |key: &str| {
                let e = nodes[key];
                movable
                    && !layers::is_locked(page, e)
                    && e.base().group_id.is_none()
                    && e.base().protection.is_empty()
                    && !e.base().fold.is_some_and(|f| f.downstream)
                    && e.base().layer_id == base.layer_id
                    && key != id
            };
            // 按代码生成的思维导图：来源记在每个成员上，代码只存在来源元素上
            let owner = base.mermaid.as_ref().filter(|m| {
                nodes
                    .get(m.owner.as_str())
                    .and_then(|source| source.base().mermaid.as_ref())
                    .and_then(|source| source.code.as_deref())
                    .is_some_and(|code| code.starts_with("mindmap"))
            });
            rows.push(OutlineRow {
                id: id.into(),
                depth,
                parent: parent.map(str::to_owned),
                owner: owner.map(|m| m.owner.clone()),
                folded: (unlocked && (folded || (!departments && !children.is_empty())))
                    .then_some(folded),
                indent: previous.filter(|k| target(k)).map(str::to_owned),
                outdent: parent
                    .and_then(unique)
                    .filter(|k| target(k))
                    .map(str::to_owned),
            });
            for (i, &child) in children.iter().enumerate().rev() {
                stack.push((
                    child,
                    Some(id),
                    depth + 1,
                    i.checked_sub(1).map(|j| children[j]),
                ));
            }
        }
    }
    Some(rows)
}

#[derive(Default)]
pub struct Tree<'a> {
    pub children: HashMap<&'a str, Vec<&'a str>>,
    parents: HashMap<&'a str, Vec<&'a str>>,
    nodes: Vec<&'a str>,
}

impl<'a> Tree<'a> {
    fn connect(&mut self, parent: &'a str, child: &'a str) {
        if parent != child && !self.children.entry(parent).or_default().contains(&child) {
            self.children.entry(parent).or_default().push(child);
            self.parents.entry(child).or_default().push(parent);
        }
    }
    pub fn of(page: &'a Page, departments: bool) -> Self {
        Self::build(page, departments, false)
    }

    fn build(page: &'a Page, departments: bool, include_folded: bool) -> Self {
        let visible = |e: &&Element| {
            !layers::layer_hidden(page, e) && (include_folded || !e.base().branch_hidden)
        };
        let shapes: Vec<_> = page
            .elements
            .iter()
            .filter(visible)
            .filter(|e| matches!(e, Element::Shape(_)))
            .collect();
        let nodes: Vec<_> = shapes.iter().map(|s| s.base().id.as_str()).collect();
        let ids: HashSet<_> = nodes.iter().copied().collect();
        let mut tree = Self {
            nodes,
            ..Default::default()
        };
        for e in page.elements.iter().filter(visible) {
            let Element::Connector(line) = e else {
                continue;
            };
            if line.topic_relation == Some(true) {
                continue;
            }
            if let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
                (&line.start, &line.end)
            {
                if ids.contains(a.as_str()) && ids.contains(b.as_str()) {
                    tree.connect(a, b)
                }
            }
        }
        // 部门模板将员工放在组框里，没有额外绘制汇报线。优先使用显式连接。
        if departments {
            for e in &shapes {
                let id = e.base().id.as_str();
                if tree.parents.contains_key(id) {
                    continue;
                }
                let inner = element_bounds(e.base());
                let parent = shapes
                    .iter()
                    .filter(|s| s.base().layer_id == e.base().layer_id)
                    .filter(|s| {
                        let outer = element_bounds(s.base());
                        outer.width() > inner.width()
                            && outer.height() > inner.height()
                            && outer.contains(inner)
                    })
                    .min_by(|a, b| {
                        (a.base().width * a.base().height)
                            .total_cmp(&(b.base().width * b.base().height))
                    });
                if let Some(p) = parent {
                    tree.connect(&p.base().id, id)
                }
            }
        }
        tree
    }

    fn walk(&self, roots: Vec<&'a str>, both: bool) -> HashMap<&'a str, usize> {
        let mut queue: VecDeque<_> = roots.into_iter().map(|id| (id, 0)).collect();
        let mut depths = HashMap::new();
        while let Some((id, level)) = queue.pop_front() {
            if depths.contains_key(id) {
                continue;
            }
            depths.insert(id, level);
            for next in self.children.get(id).into_iter().flatten() {
                queue.push_back((*next, level + 1))
            }
            if both {
                for parent in self.parents.get(id).into_iter().flatten() {
                    queue.push_back((*parent, level + 1))
                }
            }
        }
        depths
    }

    fn roots(&self, component: &HashMap<&'a str, usize>) -> Vec<&'a str> {
        let mut roots: Vec<_> = self
            .nodes
            .iter()
            .copied()
            .filter(|id| component.contains_key(id) && !self.parents.contains_key(id))
            .collect();
        if roots.is_empty() {
            if let Some(id) = self.nodes.iter().find(|id| component.contains_key(**id)) {
                roots.push(*id)
            }
        }
        roots
    }

    pub fn related(&self, source: &str, scope: TreeScope) -> HashSet<&'a str> {
        let Some(&id) = self.nodes.iter().find(|n| **n == source) else {
            return HashSet::new();
        };
        match scope {
            TreeScope::Branch => self.walk(vec![id], false).into_keys().collect(),
            TreeScope::Chart => self.walk(vec![id], true).into_keys().collect(),
            TreeScope::Peers => {
                let mut result = HashSet::from([id]);
                for parent in self.parents.get(id).into_iter().flatten() {
                    result.extend(self.children.get(parent).into_iter().flatten().copied());
                }
                result
            }
            TreeScope::Level => {
                let component = self.walk(vec![id], true);
                let depths = self.walk(self.roots(&component), false);
                let Some(level) = depths.get(id) else {
                    return HashSet::from([id]);
                };
                depths
                    .iter()
                    .filter_map(|(&node, d)| (d == level).then_some(node))
                    .collect()
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug, Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/BranchFold.ts")]
pub struct BranchFold {
    pub upstream: bool,
    pub downstream: bool,
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/FoldHandle.ts")]
pub struct FoldHandle {
    pub center: Point,
    pub upstream: bool,
    pub folded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub hidden_count: Option<usize>,
}

pub fn subtract_kinds(
    page: &Page,
    selection: &[String],
    kinds: &[super::dto::ElementKindTag],
    nested: bool,
) -> Vec<String> {
    let selected: HashSet<_> = selection.iter().map(String::as_str).collect();
    let candidates: Vec<_> = page
        .elements
        .iter()
        .filter(|e| {
            let b = e.base();
            selected.contains(b.id.as_str())
                && !layers::is_hidden(page, e)
                && !layers::is_locked(page, e)
                && !b.protection.select
        })
        .collect();
    let mut keep = HashSet::new();
    let mut groups = HashSet::new();
    for e in &candidates {
        if !kinds.contains(&super::dto::ElementKindTag::of(e)) {
            keep.insert(e.base().id.as_str());
            if !nested {
                groups.extend(e.base().group_id.as_deref());
            }
        }
    }
    for e in candidates {
        if e.base()
            .group_id
            .as_deref()
            .is_some_and(|group| groups.contains(group))
        {
            keep.insert(e.base().id.as_str());
        }
    }
    selection
        .iter()
        .filter(|id| keep.contains(id.as_str()))
        .cloned()
        .collect()
}

/// 上游与下游分别遍历，避免沿共同上级误入相邻分支。
pub fn related_lines(page: &Page, source: &str) -> Option<Vec<(String, bool)>> {
    let mut forward: HashMap<&str, Vec<(&str, &str)>> = HashMap::new();
    let mut backward: HashMap<&str, Vec<(&str, &str)>> = HashMap::new();
    let visible: HashSet<_> = page
        .elements
        .iter()
        .filter(|e| !layers::is_hidden(page, e))
        .map(|e| e.base().id.as_str())
        .collect();
    for e in &page.elements {
        let Element::Connector(line) = e else {
            continue;
        };
        if !visible.contains(line.base.id.as_str()) || line.topic_relation == Some(true) {
            continue;
        }
        if let (Some(a), Some(b)) = (endpoint_id(&line.start), endpoint_id(&line.end)) {
            if visible.contains(a) && visible.contains(b) {
                forward.entry(a).or_default().push((b, &line.base.id));
                backward.entry(b).or_default().push((a, &line.base.id));
            }
        }
    }
    let mut lines = Vec::new();
    let mut emitted = HashSet::new();
    for graph in [forward, backward] {
        let mut queue = VecDeque::from([source]);
        let mut seen = HashSet::from([source]);
        while let Some(current) = queue.pop_front() {
            for &(to, line) in graph.get(current).into_iter().flatten() {
                if emitted.insert(line) {
                    lines.push((line.to_owned(), current == source || to == source))
                }
                if seen.insert(to) {
                    queue.push_back(to)
                }
            }
        }
    }
    (!lines.is_empty()).then_some(lines)
}

fn endpoint_id(end: &Endpoint) -> Option<&str> {
    match end {
        Endpoint::Port { element_id, .. } => Some(element_id),
        _ => None,
    }
}

/// 操作入口属于单个有连线的形状。即使折叠范围内的连线已隐藏，也必须保留展开入口。
pub fn fold_handles(page: &Page, element: &Element, zoom: f64) -> Option<Vec<FoldHandle>> {
    let b = element.base();
    if !matches!(element, Element::Shape(_))
        || b.group_id.is_some()
        || layers::is_locked(page, element)
        || layers::is_hidden(page, element)
    {
        return None;
    }
    let fold = b.fold.unwrap_or_default();
    let (mut up, mut down) = (fold.upstream, fold.downstream);
    for e in &page.elements {
        let Element::Connector(line) = e else {
            continue;
        };
        if line.topic_relation == Some(true) || layers::is_hidden(page, e) {
            continue;
        }
        if let (Some(a), Some(z)) = (endpoint_id(&line.start), endpoint_id(&line.end)) {
            if a != z {
                up |= z == b.id;
                down |= a == b.id;
            }
        }
        if up && down {
            break;
        }
    }
    if !up && !down {
        return None;
    }
    let px = 1.0
        / if zoom.is_finite() && zoom > 0. {
            zoom
        } else {
            1.
        };
    let x = if b.width >= 52. * px {
        b.width - 9. * px
    } else {
        b.width + 10. * px
    };
    let mut controls = Vec::with_capacity(2);
    for (upstream, enabled, folded, y) in [
        (true, up, fold.upstream, -8. * px),
        (false, down, fold.downstream, b.height + 8. * px),
    ] {
        if enabled {
            controls.push(FoldHandle {
                center: to_document(b, Point::new(x, y)),
                upstream,
                folded,
                hidden_count: folded.then(|| {
                    let tree = Tree::build(page, false, true);
                    let roots = HashSet::from([b.id.as_str()]);
                    let (edges, reverse) = if upstream {
                        (&tree.parents, &tree.children)
                    } else {
                        (&tree.children, &tree.parents)
                    };
                    let ids = folded_nodes(edges, reverse, &roots);
                    page.elements
                        .iter()
                        .filter(|e| e.base().branch_hidden && ids.contains(e.base().id.as_str()))
                        .count()
                }),
            });
        }
    }
    Some(controls)
}

pub fn set_fold(
    page: &Page,
    selected: &[String],
    source: &str,
    upstream: bool,
    folded: bool,
) -> AppResult<ChangeSet> {
    if selected.len() != 1 || selected[0] != source {
        return Ok(ChangeSet::default());
    }
    let Some(e) = page.elements.iter().find(|e| e.base().id == source) else {
        return Ok(ChangeSet::default());
    };
    if !fold_handles(page, e, 1.).is_some_and(|hs| {
        hs.iter()
            .any(|h| h.upstream == upstream && h.folded != folded)
    }) {
        return Ok(ChangeSet::default());
    }
    let mut updated = e.clone();
    let mut fold = e.base().fold.unwrap_or_default();
    if upstream {
        fold.upstream = folded;
    } else {
        fold.downstream = folded;
    }
    base_mut(&mut updated).fold = (fold.upstream || fold.downstream).then_some(fold);
    ops::update_elements(page, &[updated])
}

/// 向一个方向遍历，遇到其他分支仍在使用的汇合点就停止。每个节点只入队一次。
fn folded_nodes<'a>(
    edges: &HashMap<&'a str, Vec<&'a str>>,
    reverse: &HashMap<&'a str, Vec<&'a str>>,
    roots: &HashSet<&'a str>,
) -> HashSet<&'a str> {
    if roots.is_empty() {
        return HashSet::new();
    }
    // 嵌套折叠时，外层收起后内层入口一起隐藏。对没有天然起点的环保留展开入口。
    let mut reached = HashSet::new();
    let mut starts: VecDeque<_> = edges
        .keys()
        .copied()
        .filter(|id| !reverse.contains_key(id))
        .collect();
    while let Some(node) = starts.pop_front() {
        if reached.insert(node) {
            starts.extend(edges.get(node).into_iter().flatten().copied());
        }
    }
    let mut queue: VecDeque<_> = roots.iter().copied().collect();
    let mut hidden = HashSet::new();
    let mut pending = HashMap::new();
    while let Some(node) = queue.pop_front() {
        for &next in edges.get(node).into_iter().flatten() {
            if (roots.contains(next) && !reached.contains(next)) || hidden.contains(next) {
                continue;
            }
            let n = pending
                .entry(next)
                .or_insert_with(|| reverse.get(next).map_or(1, Vec::len));
            *n -= 1;
            if *n == 0 {
                hidden.insert(next);
                if !roots.contains(next) {
                    queue.push_back(next);
                }
            }
        }
    }
    hidden
}

/// 文档只持久化收起方向。重开、换层、删节点、改接、撤销后均按当前图重新计算可见性。
pub fn refresh_folds(page: &mut Page) {
    if !page
        .elements
        .iter()
        .any(|e| e.base().fold.is_some() || e.base().branch_hidden)
    {
        return;
    }
    let mask = {
        let tree = Tree::build(page, false, true);
        let (mut up, mut down) = (HashSet::new(), HashSet::new());
        for e in &page.elements {
            let Some(fold) = e.base().fold else { continue };
            if layers::layer_hidden(page, e) {
                continue;
            }
            if fold.upstream {
                up.insert(e.base().id.as_str());
            }
            if fold.downstream {
                down.insert(e.base().id.as_str());
            }
        }
        let mut hidden = folded_nodes(&tree.children, &tree.parents, &down);
        hidden.retain(|id| !up.contains(id));
        hidden.extend(
            folded_nodes(&tree.parents, &tree.children, &up)
                .into_iter()
                .filter(|id| !down.contains(id)),
        );
        page.elements.iter().map(|e| {
            let Element::Connector(c) = e else { return hidden.contains(e.base().id.as_str()) };
            let (a, b) = (endpoint_id(&c.start), endpoint_id(&c.end));
            a.is_some_and(|id| hidden.contains(id))
                || b.is_some_and(|id| hidden.contains(id))
                || (c.topic_relation!=Some(true) && matches!((a,b), (Some(a),Some(b)) if a != b && (down.contains(a) || up.contains(b))))
        }).collect::<Vec<_>>()
    };
    for (e, hide) in page.elements.iter_mut().zip(mask) {
        base_mut(e).branch_hidden = hide;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;
    #[test]
    fn related_path_deduplicates_cycles_and_ignores_sibling_edges() {
        let mut page = templates::document_of("org_company")
            .unwrap()
            .pages
            .remove(0);
        let ids: Vec<_> = page
            .elements
            .iter()
            .filter(|e| matches!(e, Element::Shape(_)))
            .map(|e| e.base().id.clone())
            .collect();
        let proto = page
            .elements
            .iter()
            .find(|e| matches!(e, Element::Connector(_)))
            .unwrap()
            .clone();
        page.elements.retain(|e| matches!(e, Element::Shape(_)));
        let endpoint = |i: usize| Endpoint::Port {
            element_id: ids[i].clone(),
            port: crate::engine::model::PortRef::Auto,
        };
        for (a, b, key) in [
            (0, 1, "in"),
            (0, 2, "sibling"),
            (1, 3, "out"),
            (3, 4, "next"),
            (4, 1, "cycle"),
            (1, 2, "relation"),
        ] {
            let Element::Connector(mut line) = proto.clone() else {
                unreachable!()
            };
            line.start = endpoint(a);
            line.end = endpoint(b);
            line.base.id = key.into();
            line.topic_relation = (key == "relation").then_some(true);
            page.elements.push(Element::Connector(line));
        }
        let mut lines = related_lines(&page, &ids[1]).unwrap();
        lines.sort();
        assert_eq!(
            lines,
            vec![
                ("cycle".into(), true),
                ("in".into(), true),
                ("next".into(), false),
                ("out".into(), true)
            ]
        );
    }

    #[test]
    fn folds_preserve_joins_nested_state_and_a_way_out_of_cycles() {
        let mut tree = Tree::default();
        for (a, b) in [
            ("a", "b"),
            ("b", "c"),
            ("c", "d"),
            ("e", "d"),
            ("p", "q"),
            ("q", "p"),
        ] {
            tree.connect(a, b);
        }
        let down = |ids: &HashSet<&'static str>| folded_nodes(&tree.children, &tree.parents, ids);
        assert_eq!(down(&HashSet::from(["a", "b"])), HashSet::from(["b", "c"]));
        assert_eq!(down(&HashSet::from(["b"])), HashSet::from(["c"]));
        assert_eq!(down(&HashSet::from(["p"])), HashSet::from(["q"]));
        assert_eq!(
            folded_nodes(&tree.parents, &tree.children, &HashSet::from(["b"])),
            HashSet::from(["a"])
        );
    }
    #[test]
    fn removing_fold_anchor_restores_its_children_without_serializing_visibility() {
        let mut doc = templates::document_of("org_company").unwrap();
        let page = &mut doc.pages[0];
        let tree = Tree::of(page, false);
        let source = tree
            .nodes
            .iter()
            .find(|id| !tree.parents.contains_key(**id))
            .unwrap()
            .to_string();
        let root = page
            .elements
            .iter_mut()
            .find(|e| e.base().id == source)
            .unwrap();
        base_mut(root).fold = Some(BranchFold {
            upstream: false,
            downstream: true,
        });
        refresh_folds(page);
        assert!(page.elements.iter().any(|e| e.base().branch_hidden));
        let anchor = page
            .elements
            .iter()
            .find(|e| e.base().id == source)
            .unwrap();
        let hidden = page
            .elements
            .iter()
            .filter(|e| matches!(e, Element::Shape(_)) && e.base().branch_hidden)
            .count();
        assert!(hidden > 0);
        assert_eq!(
            fold_handles(page, anchor, 1.)
                .unwrap()
                .iter()
                .find(|h| !h.upstream)
                .unwrap()
                .hidden_count,
            Some(hidden)
        );
        let json = serde_json::to_string(page).unwrap();
        assert!(!json.contains("branch_hidden"));
        let mut restored: Page = serde_json::from_str(&json).unwrap();
        refresh_folds(&mut restored);
        assert_eq!(page.elements, restored.elements);
        restored.elements.retain(|e| e.base().id != source);
        refresh_folds(&mut restored);
        assert!(restored.elements.iter().all(|e| !e.base().branch_hidden));
    }
    #[test]
    fn chart_level_branch_and_peers_are_different() {
        let doc = templates::document_of("org_company").unwrap();
        let page = &doc.pages[0];
        let tree = Tree::of(page, false);
        let named = |name: &str| {
            page.elements
                .iter()
                .find_map(|e| match e {
                    Element::Shape(s) if s.text.as_ref().is_some_and(|t| t.content == name) => {
                        Some(s.base.id.as_str())
                    }
                    _ => None,
                })
                .unwrap()
        };
        let source = named("开发组");
        assert_eq!(
            tree.related(source, TreeScope::Peers),
            HashSet::from([source, named("测试组")])
        );
        assert_eq!(tree.related(source, TreeScope::Level).len(), 7);
        assert_eq!(tree.related(named("技术部"), TreeScope::Branch).len(), 3);
        assert_eq!(tree.related(source, TreeScope::Chart).len(), 15);
    }
    #[test]
    fn roots_are_connected_in_every_tree_template() {
        for id in [
            "org_company",
            "mind_plan",
            "mind_tree",
            "mind_logic",
            "net_topology",
        ] {
            let doc = templates::document_of(id).unwrap();
            let tree = Tree::of(&doc.pages[0], false);
            assert_eq!(
                tree.related(tree.nodes[0], TreeScope::Branch).len(),
                tree.nodes.len(),
                "{id}"
            );
        }
    }
    #[test]
    fn cycles_and_shared_children_are_visited_once() {
        let mut tree = Tree {
            nodes: vec!["a", "b", "c", "d"],
            ..Default::default()
        };
        for (a, b) in [("a", "b"), ("b", "a"), ("b", "c"), ("a", "c")] {
            tree.connect(a, b)
        }
        assert_eq!(tree.related("a", TreeScope::Branch).len(), 3);
        assert_eq!(tree.related("a", TreeScope::Chart).len(), 3);
        assert_eq!(tree.related("c", TreeScope::Level).len(), 2);
    }
}
