//! 拖动起手只索引静止容器和被拖动的根。预览和松手读取同一份吸附后的几何。
use super::{eligible, frame};
use crate::engine::{
    geom::{element_bounds, Bounds},
    layers,
    model::{Element, ElementBase, Page},
    protection::base_mut,
    shapes,
};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

pub(crate) fn body(base: &ElementBase) -> Bounds {
    let header = base.height * shapes::HEADER_RATIO;
    Bounds::from_rect(
        base.x,
        base.y + if base.flip_v { 0. } else { header },
        base.width,
        base.height - header,
    )
}

pub(crate) fn automatic(page: &Page, e: &Element) -> bool {
    frame(e)
        && e.base().rotation == 0.
        && eligible(page, e)
        && matches!(e,Element::Shape(s) if s.auto_members==Some(true))
}

#[derive(Debug)]
struct Root {
    index: usize,
    // 拖出的副本是新成员，不继承原件“在框内微调”的起点。
    start: Option<Bounds>,
    parent: Option<usize>,
}
#[derive(Debug)]
pub(crate) struct DropPlan {
    roots: Vec<Root>,
    targets: Vec<usize>,
}
#[derive(Clone, Copy)]
struct Change {
    index: usize,
    parent: Option<usize>,
    hint: (Bounds, bool),
}

impl DropPlan {
    pub(crate) fn build(page: &Page, originals: &[Element], copy: bool) -> Option<Arc<Self>> {
        if !originals.iter().any(|e| eligible(page, e))
            || !page.elements.iter().any(|e| automatic(page, e))
        {
            return None;
        }
        let moving: HashSet<_> = originals.iter().map(|e| e.base().id.as_str()).collect();
        let indices: HashMap<_, _> = page
            .elements
            .iter()
            .enumerate()
            .map(|(i, e)| (e.base().id.as_str(), i))
            .collect();
        // 锁住或隐藏的后代不随框走，也不能反过来接纳自己的祖先。
        let stationary = |e: &Element| {
            let mut b = e.base();
            for _ in 0..page.elements.len() {
                if moving.contains(b.id.as_str()) {
                    return false;
                }
                let Some(i) = b.container_id.as_deref().and_then(|id| indices.get(id)) else {
                    return true;
                };
                b = page.elements[*i].base();
            }
            false
        };
        let mut targets: Vec<_> = page
            .elements
            .iter()
            .enumerate()
            .rev()
            .filter(|(_, e)| {
                frame(e) && eligible(page, e) && e.base().rotation == 0. && stationary(e)
            })
            .map(|(i, _)| i)
            .collect();
        // 同面积时保持从顶层到下层的拾取优先级。手动容器也挡住外层接纳。
        targets.sort_by(|&a, &b| {
            let area = |i: usize| {
                let b = page.elements[i].base();
                b.width * b.height
            };
            area(a).total_cmp(&area(b))
        });
        if !targets.iter().any(|&i| automatic(page, &page.elements[i])) {
            return None;
        }
        let roots = originals
            .iter()
            .filter(|e| eligible(page, e))
            .filter_map(|e| {
                let b = e.base();
                // 旧文件可能残留已经跨层或不存在的父框，不能因此阻止重新拖入同层容器。
                let parent = b
                    .container_id
                    .as_deref()
                    .and_then(|id| indices.get(id))
                    .copied()
                    .filter(|&i| page.elements[i].base().layer_id == b.layer_id);
                if let Some(i) = parent {
                    let owner = &page.elements[i];
                    if moving.contains(owner.base().id.as_str()) || !automatic(page, owner) {
                        return None;
                    }
                }
                Some(Root {
                    index: *indices.get(b.id.as_str())?,
                    start: (!copy).then(|| element_bounds(b)),
                    parent,
                })
            })
            .collect::<Vec<_>>();
        (!roots.is_empty()).then(|| Arc::new(Self { roots, targets }))
    }

    fn changes<'a>(&'a self, page: &'a Page) -> impl Iterator<Item = Change> + 'a {
        self.roots.iter().filter_map(|root| {
            let e = page.elements.get(root.index)?;
            let rect = element_bounds(e.base());
            if root.start == Some(rect) {
                return None;
            }
            let target = self.targets.iter().copied().find(|&i| {
                let frame = page.elements[i].base();
                frame.layer_id == e.base().layer_id && body(frame).contains(rect)
            });
            if let Some(i) = target {
                if root.parent == Some(i) {
                    return None;
                }
                let dest = &page.elements[i];
                let area = body(dest.base());
                // 显式脱离后在原框内微调不重新接管。跨出子框进入祖先则允许转移。
                let entering = match root.parent {
                    None => root.start.is_none_or(|start| !area.contains(start)),
                    Some(old) => {
                        let outer = element_bounds(page.elements[old].base());
                        // 压住子框边缘仍是内部微调，只有离开子框或进入更深一层才换父级。
                        !outer.contains_point(rect.center())
                            || outer.contains(element_bounds(dest.base()))
                    }
                };
                if automatic(page, dest) && entering {
                    return Some(Change {
                        index: root.index,
                        parent: Some(i),
                        hint: (area, false),
                    });
                }
            }
            let old = page.elements.get(root.parent?)?.base();
            (!element_bounds(old).contains_point(rect.center())).then(|| Change {
                index: root.index,
                parent: None,
                hint: (body(old), true),
            })
        })
    }

    pub(crate) fn hints(&self, page: &Page) -> Option<Vec<(Bounds, bool)>> {
        let mut out = Vec::new();
        for change in self.changes(page) {
            if !out.contains(&change.hint) {
                out.push(change.hint);
            }
        }
        (!out.is_empty()).then_some(out)
    }

    pub(crate) fn settle(&self, page: &mut Page, originals: &[Element]) -> bool {
        let changes: Vec<_> = self.changes(page).collect();
        if changes.is_empty() {
            return false;
        }
        let mut raise = Vec::new();
        for change in changes {
            let id = change.parent.map(|i| {
                if i > change.index {
                    raise.push(page.elements[change.index].clone());
                }
                page.elements[i].base().id.clone()
            });
            base_mut(&mut page.elements[change.index]).container_id = id;
        }
        // 只抬高被新父框遮住的根及其随动内容，框外一起拖动的图形维持原叠放顺序。
        if !raise.is_empty() {
            let subtree = super::with_contents(page, raise);
            let raised: HashSet<_> = subtree.iter().map(|e| e.base().id.as_str()).collect();
            let moved: HashSet<_> = originals
                .iter()
                .map(|e| e.base().id.as_str())
                .filter(|id| raised.contains(id))
                .collect();
            page.elements
                .sort_by_key(|e| moved.contains(e.base().id.as_str()));
            layers::sort_by_layer(page);
        }
        true
    }
}
