//! 总是从当前页的连接端点还原上下级。跨分支连线和回环不会造成重复选择。
use super::geom::element_bounds;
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
        let visible = |e: &&Element| !layers::is_hidden(page, e);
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;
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
