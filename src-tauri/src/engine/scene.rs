//! 当前页的绘制快照与包围盒树。叶子保留页面下标，树的空间顺序不改变绘制层序。
use super::{geom::Bounds, layers, model::Page, render::RenderItem};
use std::collections::HashMap;

#[derive(Debug)]
struct Node {
    area: Bounds,
    parent: Option<usize>,
    children: Option<[usize; 2]>,
    slot: usize,
}

#[derive(Debug, Default)]
pub(crate) struct SceneGraph {
    pub corners: Option<[super::geom::Point; 4]>,
    pub marquee: Option<Bounds>,
    page: String,
    count: usize,
    nodes: Vec<Node>,
    leaves: HashMap<String, usize>,
    items: Vec<(usize, RenderItem)>,
}

fn area(item: &RenderItem) -> Bounds {
    item.paint_bounds
        .unwrap_or_else(|| item.within_content(None))
}

impl SceneGraph {
    pub fn build(page: &Page, items: &[RenderItem]) -> Self {
        let mut tree = Self {
            corners: None,
            marquee: None,
            page: page.id.clone(),
            count: page.elements.len(),
            items: page
                .elements
                .iter()
                .enumerate()
                .filter(|(_, e)| !layers::is_hidden(page, e))
                .map(|(i, _)| i)
                .zip(items.iter().cloned())
                .collect(),
            nodes: Vec::with_capacity(items.len() * 2),
            leaves: HashMap::with_capacity(items.len()),
        };
        if !items.is_empty() {
            tree.branch(&mut (0..items.len()).collect::<Vec<_>>(), None);
        }
        tree
    }
    fn branch(&mut self, slots: &mut [usize], parent: Option<usize>) -> usize {
        let i = self.nodes.len();
        let slot = slots[0];
        let bounds = slots
            .iter()
            .map(|&s| area(&self.items[s].1))
            .reduce(Bounds::union)
            .unwrap();
        self.nodes.push(Node {
            area: bounds,
            parent,
            children: None,
            slot,
        });
        if slots.len() == 1 {
            self.leaves.insert(self.items[slot].1.id.clone(), i);
        } else {
            let horizontal = bounds.width() >= bounds.height();
            let center = |&s: &usize| {
                let b = area(&self.items[s].1);
                if horizontal {
                    b.min_x + b.max_x
                } else {
                    b.min_y + b.max_y
                }
            };
            let mid = slots.len() / 2;
            slots.select_nth_unstable_by(mid, |a, b| center(a).total_cmp(&center(b)));
            let (left, right) = slots.split_at_mut(mid);
            self.nodes[i].children =
                Some([self.branch(left, Some(i)), self.branch(right, Some(i))]);
        }
        i
    }
    pub fn matches(&self, page: &Page) -> bool {
        self.page == page.id && self.count == page.elements.len()
    }
    pub fn patch(&mut self, changes: &[RenderItem]) {
        for item in changes {
            let Some(&leaf) = self.leaves.get(&item.id) else {
                self.page.clear();
                return;
            };
            self.items[self.nodes[leaf].slot].1.clone_from(item);
            self.nodes[leaf].area = area(item);
            let mut parent = self.nodes[leaf].parent;
            while let Some(index) = parent {
                let [a, b] = self.nodes[index].children.unwrap();
                let union = self.nodes[a].area.union(self.nodes[b].area);
                if self.nodes[index].area == union {
                    break;
                }
                self.nodes[index].area = union;
                parent = self.nodes[index].parent;
            }
        }
    }
    pub fn query(&self, window: Bounds) -> Vec<&(usize, RenderItem)> {
        let mut out = Vec::new();
        if self.nodes.is_empty() {
            return out;
        }
        let mut stack = vec![0];
        while let Some(i) = stack.pop() {
            let node = &self.nodes[i];
            if !node.area.intersects(window) {
                continue;
            }
            match node.children {
                Some(pair) => stack.extend(pair),
                None => out.push(&self.items[node.slot]),
            }
        }
        out.sort_unstable_by_key(|entry| entry.0);
        out
    }
    pub fn get(&self, id: &str) -> Option<&(usize, RenderItem)> {
        let node = &self.nodes[*self.leaves.get(id)?];
        self.items.get(node.slot)
    }
}
