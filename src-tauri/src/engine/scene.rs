//! 当前页的绘制快照与包围盒树。叶子保留页面下标，树的空间顺序不改变绘制层序。
use super::{geom::Bounds, groups, layers, model::Page, render::RenderItem};
use std::collections::HashMap;

#[derive(Debug)]
struct Node {
    area: Bounds,
    content: Bounds,
    parent: Option<usize>,
    children: Option<[usize; 2]>,
    slot: usize,
}

#[derive(Debug, Default)]
pub(crate) struct SceneGraph {
    pub corners: Option<[super::geom::Point; 4]>,
    pub marquee: Option<Bounds>,
    independent: bool,
    flat: bool,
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
        // 有线的单层页面仍可按下标取选区和层序，只是移动时还要更新连接线。
        let mut connected = false;
        let flat = page.elements.len() > 200
            && page.layers.is_empty()
            && page.elements.iter().all(|e| {
                use super::model::Element;
                let b = e.base();
                !b.locked
                    && b.fold.is_none()
                    && !b.branch_hidden
                    && !layers::is_locked(page, e)
                    && groups::visible(page, e)
                    && b.group_id.is_none()
                    && b.layer_id.is_none()
                    && match e {
                        Element::Connector(_) => {
                            connected = true;
                            true
                        }
                        Element::Shape(s) => {
                            s.sheet_formulas.is_none()
                                && s.ports.is_empty()
                                && s.numbering.is_none()
                                && s.task.is_none()
                        }
                        _ => true,
                    }
            });
        let mut tree = Self {
            corners: None,
            marquee: None,
            independent: flat && !connected && page.line_jump.is_none(),
            flat,
            page: page.id.clone(),
            count: page.elements.len(),
            items: page
                .elements
                .iter()
                .enumerate()
                .filter(|(_, e)| groups::visible(page, e))
                .map(|(i, _)| i)
                .zip(items.iter().cloned())
                .collect(),
            nodes: Vec::with_capacity(items.len() * 2),
            leaves: HashMap::with_capacity(items.len()),
        };
        if !items.is_empty() {
            // 分区会反复比较候选范围。只在建树时连续存放边界，避免来回访问大渲染项。
            let mut slots: Vec<_> = items.iter().map(area).enumerate().collect();
            tree.branch(&mut slots, None);
        }
        tree
    }
    fn branch(&mut self, slots: &mut [(usize, Bounds)], parent: Option<usize>) -> usize {
        let i = self.nodes.len();
        let slot = slots[0].0;
        let bounds = slots.iter().map(|&(_, b)| b).reduce(Bounds::union).unwrap();
        self.nodes.push(Node {
            area: bounds,
            content: if slots.len() == 1 {
                self.items[slot].1.within_content(None)
            } else {
                bounds
            },
            parent,
            children: None,
            slot,
        });
        if slots.len() == 1 {
            self.leaves.insert(self.items[slot].1.id.clone(), i);
        } else {
            let horizontal = bounds.width() >= bounds.height();
            let center = |&(_, b): &(usize, Bounds)| {
                if horizontal {
                    b.min_x + b.max_x
                } else {
                    b.min_y + b.max_y
                }
            };
            let mid = slots.len() / 2;
            slots.select_nth_unstable_by(mid, |a, b| center(a).total_cmp(&center(b)));
            let (left, right) = slots.split_at_mut(mid);
            let (a, b) = (self.branch(left, Some(i)), self.branch(right, Some(i)));
            self.nodes[i].children = Some([a, b]);
            self.nodes[i].content = self.nodes[a].content.union(self.nodes[b].content);
        }
        i
    }
    pub fn flat(&self, page: &Page) -> bool {
        self.flat && self.matches(page)
    }
    pub fn independent(&self, page: &Page) -> bool {
        self.independent && self.matches(page)
    }
    // 仅移动单个独立图元时，兄弟子树并集就是静止内容的完整范围。
    pub fn fixed(&self, id: &str) -> Option<Bounds> {
        let mut child = *self.leaves.get(id)?;
        let mut fixed = None;
        while let Some(parent) = self.nodes[child].parent {
            let [a, b] = self.nodes[parent].children?;
            let area = self.nodes[if a == child { b } else { a }].content;
            fixed = Some(fixed.map_or(area, |v: Bounds| v.union(area)));
            child = parent;
        }
        fixed
    }

    // 对齐点可跨整行 / 列，间距候选还可能落在横跨多行的容器另一边。
    // 先找同一行列的所有元素，再按其并集查询第二次；始终按原层序交给吸附算法。
    pub fn snap_candidates(&self, excluded: usize, moving: Bounds, tolerance: f64) -> Vec<Bounds> {
        let mut candidates = Vec::new();
        for horizontal in [true, false] {
            let extent = self.nodes[0].content;
            let stripe = |b: Bounds| {
                if horizontal {
                    Bounds {
                        min_x: extent.min_x,
                        max_x: extent.max_x,
                        ..b
                    }
                } else {
                    Bounds {
                        min_y: extent.min_y,
                        max_y: extent.max_y,
                        ..b
                    }
                }
            };
            let mut window = stripe(moving.expand(tolerance));
            for pass in 0..2 {
                let mut span = window;
                let mut stack = vec![0];
                while let Some(idx) = stack.pop() {
                    let node = &self.nodes[idx];
                    if !node.content.intersects(window) {
                        continue;
                    }
                    if let Some(children) = node.children {
                        stack.extend(children);
                    } else if self.items[node.slot].0 != excluded {
                        if pass == 0 {
                            span = span.union(node.content);
                        } else {
                            candidates.push((node.slot, node.content));
                        }
                    }
                }
                window = stripe(span);
            }
        }
        candidates.sort_unstable_by_key(|entry| entry.0);
        candidates.dedup_by_key(|entry| entry.0);
        candidates.into_iter().map(|(_, b)| b).collect()
    }
    /// 仅访问与目标同排或同列的空间树节点。每个方向只留最近的一个同类锚点。
    pub fn hover_guides(&self, id: &str) -> Vec<[super::geom::Point; 2]> {
        use super::render::RenderItemKind;
        let Some(&(index, ref item)) = self.get(id) else {
            return vec![];
        };
        if item.kind != RenderItemKind::Shape {
            return vec![];
        }
        let mut hints = super::snap::HoverHints::new(item.within_content(None));
        let mut stack = vec![0];
        while let Some(i) = stack.pop() {
            let node = &self.nodes[i];
            if !hints.reaches(node.content) {
                continue;
            }
            if let Some(children) = node.children {
                stack.extend(children);
            } else {
                let (slot, other) = &self.items[node.slot];
                if *slot != index && other.kind == RenderItemKind::Shape {
                    hints.consider(node.content);
                }
            }
        }
        hints.lines()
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
            self.nodes[leaf].content = item.within_content(None);
            let mut parent = self.nodes[leaf].parent;
            while let Some(index) = parent {
                let [a, b] = self.nodes[index].children.unwrap();
                let union = self.nodes[a].area.union(self.nodes[b].area);
                let content = self.nodes[a].content.union(self.nodes[b].content);
                if self.nodes[index].area == union && self.nodes[index].content == content {
                    break;
                }
                self.nodes[index].area = union;
                self.nodes[index].content = content;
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
