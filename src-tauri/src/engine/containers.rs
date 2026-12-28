//! 容器归属在显式绑定或自动接纳的拖放结束时写入，平移只读父子关系。
mod drop;
mod layout;
use super::{
    dto::ArrangeAction,
    geom::element_bounds,
    layers,
    model::{Element, Endpoint, Page, ShapeKind},
    ops,
    protection::base_mut,
};
use crate::error::AppResult;
pub(crate) use drop::{automatic, body, DropPlan};
pub(crate) use layout::{any as has_child_layout, reflow};
use std::collections::{HashMap, HashSet};

pub(crate) fn lane_workspace(template: Option<&str>) -> bool {
    template
        .and_then(super::templates::workspace)
        .is_some_and(|w| {
            w.category == "flowchart" && matches!(w.subcategory.as_str(), "swimlane" | "bpmn")
        })
}

/// 新插入或换成普通容器时使用相同的拖放默认值，泳道留给图种工具。
pub(crate) fn default_auto_members(
    shape: &super::model::ShapeElement,
    template: Option<&str>,
) -> Option<bool> {
    (shape.shape == ShapeKind::Container && shape.stencil.is_none() && !lane_workspace(template))
        .then_some(true)
}

fn frame(e: &Element) -> bool {
    matches!(e, Element::Shape(s) if s.shape == ShapeKind::Container
        && s.vertical_lane.is_none() && s.stencil.is_none() && s.outline.is_none())
}

fn eligible(page: &Page, e: &Element) -> bool {
    !e.base().protection.x && !e.base().protection.y && can_follow(page, e)
}

// 新绑定仍要求两个轴都可移动。已有成员后来锁了一个轴，另一轴仍须随框移动。
fn can_follow(page: &Page, e: &Element) -> bool {
    let b = e.base();
    b.group_id.is_none()
        && !b.protection.select
        && b.timeline.is_none()
        && !layers::is_hidden(page, e)
        && !layers::is_locked(page, e)
        && match e {
            Element::Connector(_) => false,
            Element::Shape(s) => {
                s.part.is_none()
                    && s.table_cell.is_none()
                    && s.smart.is_none()
                    && s.task.is_none()
                    && s.gantt_header.is_none()
                    && s.vertical_lane.is_none()
                    && (s.shape != ShapeKind::Container || frame(e))
            }
            _ => true,
        }
}

fn direct(parent: &Element, item: &Element) -> bool {
    item.base().container_id.as_ref() == Some(&parent.base().id)
        && item.base().layer_id == parent.base().layer_id
}

pub(crate) fn options(page: &Page, selected: &[&Element]) -> (Option<u32>, Option<bool>) {
    let [e] = selected else { return (None, None) };
    let detach = (e.base().container_id.is_some()
        && page.elements.iter().any(|owner| direct(owner, e))
        && e.base().group_id.is_none()
        && !layers::is_locked(page, e)
        && !layers::is_hidden(page, e))
    .then_some(true);
    if !frame(e) || !eligible(page, e) || e.base().rotation != 0. {
        return (None, detach);
    }
    let count = page
        .elements
        .iter()
        .filter(|item| direct(e, item) && can_follow(page, item))
        .count();
    (Some(count as u32), detach)
}

pub(crate) fn edit(
    page: &Page,
    ids: &[String],
    action: &ArrangeAction,
) -> AppResult<ops::ChangeSet> {
    let empty = || Ok(ops::ChangeSet::default());
    let [id] = ids else { return empty() };
    let Some(root) = page.elements.iter().find(|e| &e.base().id == id) else {
        return empty();
    };
    let (count, detach) = options(page, &[root]);
    if matches!(action, ArrangeAction::DetachMember) && detach.is_some() {
        let mut copy = root.clone();
        base_mut(&mut copy).container_id = None;
        return ops::update_elements(page, &[copy]);
    }
    if count.is_none() {
        return empty();
    }
    if let (ArrangeAction::SetChildLayout { layout }, Element::Shape(s)) = (action, root) {
        if s.child_layout.as_deref() == layout.as_ref() {
            return empty();
        }
        // 设上排布的同时就按它排一遍：关掉时只是记下，成员留在原地
        let mut updated = page.clone();
        for e in &mut updated.elements {
            if e.base().id == *id {
                if let Element::Shape(s) = e {
                    s.child_layout = layout.map(std::boxed::Box::new);
                }
            }
        }
        layout::reflow(&mut updated);
        return Ok(ops::diff_elements(
            &page.id,
            &page.elements,
            &updated.elements,
        ));
    }
    if let (ArrangeAction::SetAutoMembers { on }, Element::Shape(s)) = (action, root) {
        if s.auto_members.unwrap_or(false) == *on {
            return empty();
        }
        let mut copy = s.clone();
        copy.auto_members = Some(*on);
        return ops::update_elements(page, &[Element::Shape(copy)]);
    }
    let mut updates = vec![];
    if matches!(action, ArrangeAction::ReleaseContents) {
        for e in page
            .elements
            .iter()
            .filter(|e| direct(root, e) && can_follow(page, e))
        {
            let mut copy = e.clone();
            base_mut(&mut copy).container_id = None;
            updates.push(copy);
        }
    } else if matches!(action, ArrangeAction::BindContents) {
        // 父框缩小、子框移出再覆盖父框时，不能反向收纳祖先。
        let parents: HashMap<_, _> = page
            .elements
            .iter()
            .filter_map(|e| Some((&e.base().id, e.base().container_id.as_ref()?)))
            .collect();
        let mut ancestors = HashSet::from([id]);
        let mut current = id;
        while let Some(parent) = parents.get(current) {
            if !ancestors.insert(*parent) {
                return empty();
            }
            current = parent;
        }
        let bounds = element_bounds(root.base());
        let inside: Vec<_> = page
            .elements
            .iter()
            .filter_map(|e| {
                let b = e.base();
                if b.layer_id != root.base().layer_id
                    || ancestors.contains(&b.id)
                    || !eligible(page, e)
                    || b.container_id
                        .as_ref()
                        .is_some_and(|p| !ancestors.contains(p))
                {
                    return None;
                }
                let rect = element_bounds(b);
                (rect != bounds && bounds.contains(rect)).then_some((e, rect))
            })
            .collect();
        let mut frames: Vec<_> = inside
            .iter()
            .filter(|(e, _)| frame(e) && e.base().rotation == 0.)
            .collect();
        frames.sort_by(|(_, a), (_, b)| {
            (a.width() * a.height()).total_cmp(&(b.width() * b.height()))
        });
        for &(e, rect) in &inside {
            let owner = frames
                .iter()
                .find(|(_, b)| *b != rect && b.contains(rect))
                .map_or(id, |(outer, _)| &outer.base().id);
            if e.base().container_id.as_ref() != Some(owner) {
                let mut copy = e.clone();
                base_mut(&mut copy).container_id = Some(owner.clone());
                updates.push(copy);
            }
        }
    }
    ops::update_elements(page, &updates)
}

/// 仅在平移和复制时展开。保持页内顺序，选中父子时每个元素只出现一次。
pub(crate) fn with_contents(page: &Page, selected: Vec<Element>) -> Vec<Element> {
    let mut queue: Vec<_> = selected
        .iter()
        .filter(|e| frame(e) && can_follow(page, e))
        .collect();
    if queue.is_empty() {
        return selected;
    }
    let mut children: HashMap<&str, Vec<&Element>> = HashMap::new();
    for e in &page.elements {
        if let Some(parent) = e.base().container_id.as_deref() {
            children.entry(parent).or_default().push(e);
        }
    }
    let mut ids: HashSet<_> = selected.iter().map(|e| e.base().id.as_str()).collect();
    let mut bound = HashMap::new();
    while let Some(parent) = queue.pop() {
        for child in children
            .remove(parent.base().id.as_str())
            .unwrap_or_default()
        {
            if !direct(parent, child) || !can_follow(page, child) {
                continue;
            }
            bound.insert(parent.base().id.as_str(), &parent.base().layer_id);
            bound.insert(child.base().id.as_str(), &child.base().layer_id);
            if ids.insert(&child.base().id) && frame(child) {
                queue.push(child);
            }
        }
    }
    if bound.is_empty() {
        return selected;
    }
    page.elements
        .iter()
        .filter(|e| {
            if ids.contains(e.base().id.as_str()) {
                return true;
            }
            let Element::Connector(c) = e else {
                return false;
            };
            let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
                (&c.start, &c.end)
            else {
                return false;
            };
            bound.get(a.as_str()).copied() == Some(&c.base.layer_id)
                && bound.get(b.as_str()).copied() == Some(&c.base.layer_id)
                && c.lane_divider != Some(true)
                && c.topic_relation != Some(true)
                && c.base.group_id.is_none()
                && c.base.protection.is_empty()
                && !layers::is_hidden(page, e)
                && !layers::is_locked(page, e)
        })
        .cloned()
        .collect()
}

/// 只沿本次实际参与的同层绑定传递位置保护。单选成员时没有父框，仍独立移动。
/// 用连通分量合并两轴，嵌套顺序不依赖绘制顺序，异常循环也不会递归。
pub(super) fn constrain_axes(elements: &[Element], axes: &mut [[bool; 2]]) {
    if !axes.iter().any(|allowed| *allowed != [true; 2]) || !elements.iter().any(frame) {
        return;
    }
    let parents: HashMap<_, _> = elements
        .iter()
        .enumerate()
        .filter(|(_, e)| frame(e) && e.base().group_id.is_none())
        .map(|(i, e)| (e.base().id.as_str(), i))
        .collect();
    let mut edges = vec![Vec::new(); elements.len()];
    for (i, e) in elements.iter().enumerate() {
        let Some(&parent) = e
            .base()
            .container_id
            .as_deref()
            .and_then(|id| parents.get(id))
        else {
            continue;
        };
        if e.base().group_id.is_none() && direct(&elements[parent], e) {
            edges[parent].push(i);
            edges[i].push(parent);
        }
    }
    let mut seen = vec![false; elements.len()];
    let mut block = Vec::new();
    for root in parents.into_values() {
        if seen[root] {
            continue;
        }
        let mut allowed = [true; 2];
        block.clear();
        block.push(root);
        seen[root] = true;
        let mut cursor = 0;
        while cursor < block.len() {
            let i = block[cursor];
            cursor += 1;
            allowed[0] &= axes[i][0];
            allowed[1] &= axes[i][1];
            for &next in &edges[i] {
                if !seen[next] {
                    seen[next] = true;
                    block.push(next);
                }
            }
        }
        for &i in &block {
            axes[i] = allowed;
        }
    }
}

/// 位置输入和排列只接收原选区，按拖动规则补齐隐式成员后再映射回原顺序。
pub(crate) fn selection_axes(page: &Page, selected: &[Element]) -> Vec<[bool; 2]> {
    if !selected.iter().any(frame)
        || !page
            .elements
            .iter()
            .any(|e| e.base().protection.x || e.base().protection.y)
    {
        return ops::movement_axes(selected);
    }
    let expanded = with_contents(page, selected.to_vec());
    let allowed: HashMap<_, _> = expanded
        .iter()
        .zip(ops::movement_axes(&expanded))
        .map(|(e, axes)| (e.base().id.as_str(), axes))
        .collect();
    selected
        .iter()
        .map(|e| {
            allowed
                .get(e.base().id.as_str())
                .copied()
                .unwrap_or_default()
        })
        .collect()
}

pub(crate) fn inherited_locks(
    page: &Page,
    selected: &[Element],
) -> Option<Vec<(String, bool, bool)>> {
    if !selected.iter().any(frame) {
        return None;
    }
    let blocked: Vec<_> = selected
        .iter()
        .zip(selection_axes(page, selected))
        .filter_map(|(e, [x, y])| {
            let b = e.base();
            let (x, y) = (!x && !b.protection.x, !y && !b.protection.y);
            (x || y).then(|| (b.id.clone(), x, y))
        })
        .collect();
    (!blocked.is_empty()).then_some(blocked)
}

/// 让框内已绑定内容随框平移。只有选中容器才展开，子项单独选中仍可独立排列。
/// 复用拖动的成员规则，内部线跟随同一个根，跨容器的线仍由端口重新解析。
pub(super) fn translation_units(
    page: &Page,
    mut units: Vec<ops::ArrangeUnit>,
) -> Vec<ops::ArrangeUnit> {
    if units.is_empty()
        || !page
            .elements
            .iter()
            .any(|e| e.base().container_id.is_some())
    {
        return units;
    }
    let slots: HashMap<_, _> = units
        .iter()
        .enumerate()
        .filter(|(_, u)| u.ids.len() == 1)
        .map(|(i, u)| (u.ids[0].clone(), i))
        .collect();
    let roots: Vec<_> = page
        .elements
        .iter()
        .filter(|e| slots.contains_key(&e.base().id) && frame(e) && can_follow(page, e))
        .cloned()
        .collect();
    if roots.is_empty() {
        return units;
    }
    let following = with_contents(page, roots);
    let mut children: HashMap<&str, Vec<&Element>> = HashMap::new();
    let mut owners = HashMap::new();
    for e in &following {
        let b = e.base();
        if let Some(parent) = b.container_id.as_deref() {
            children.entry(parent).or_default().push(e);
        }
        if let Some(i) = slots.get(&b.id).filter(|_| frame(e)) {
            owners.insert(b.id.as_str(), *i);
        }
    }
    let included: HashSet<_> = following
        .iter()
        .filter(|e| frame(e))
        .map(|e| e.base().id.as_str())
        .collect();
    let mut queue: Vec<_> = following
        .iter()
        .filter(|e| {
            frame(e)
                && !e
                    .base()
                    .container_id
                    .as_deref()
                    .is_some_and(|p| included.contains(p))
        })
        .collect();
    // 先从最外层出发，防止同时选中的内框被移动两次。
    while let Some(parent) = queue.pop() {
        let id = parent.base().id.as_str();
        let Some(&owner) = owners.get(id) else {
            continue;
        };
        for child in children.remove(id).unwrap_or_default() {
            if !direct(parent, child) {
                continue;
            }
            let key = child.base().id.as_str();
            owners.insert(key, owner);
            if frame(child) {
                queue.push(child);
            }
        }
    }
    let mut absorbed = HashSet::new();
    for e in &following {
        let owner = match e {
            Element::Connector(c) => {
                let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
                    (&c.start, &c.end)
                else {
                    continue;
                };
                owners
                    .get(a.as_str())
                    .filter(|i| Some(*i) == owners.get(b.as_str()))
            }
            _ => owners.get(e.base().id.as_str()),
        };
        let Some(&owner) = owner else { continue };
        let id = &e.base().id;
        if let Some(&own) = slots.get(id) {
            if own == owner {
                continue;
            }
            absorbed.insert(own);
        }
        units[owner].ids.push(id.clone());
    }
    units
        .into_iter()
        .enumerate()
        .filter_map(|(i, u)| (!absorbed.contains(&i)).then_some(u))
        .collect()
}

/// 只合并同层显式绑定，不按空间重叠推断。先按原有组合归并，再沿父子关系
/// 收拢排列单元。用迭代遍历避免深层嵌套或异常循环造成递归溢出。
pub(super) fn layout_units<'a>(
    page: &'a Page,
    by_id: &HashMap<&str, &'a Element>,
    units: Vec<ops::ArrangeUnit>,
) -> (Vec<ops::ArrangeUnit>, HashSet<&'a str>) {
    let mut following = HashSet::new();
    if !page
        .elements
        .iter()
        .any(|e| e.base().container_id.is_some())
    {
        return (units, following);
    }
    let slots: HashMap<_, _> = units
        .iter()
        .enumerate()
        .flat_map(|(slot, unit)| unit.ids.iter().map(move |id| (id.as_str(), slot)))
        .collect();
    let mut neighbors = vec![Vec::new(); units.len()];
    for child in &page.elements {
        let b = child.base();
        let Some(parent) = b.container_id.as_deref().and_then(|id| by_id.get(id)) else {
            continue;
        };
        if !frame(parent) || !direct(parent, child) || matches!(child, Element::Connector(_)) {
            continue;
        }
        let i = slots[b.id.as_str()];
        let j = slots[parent.base().id.as_str()];
        neighbors[i].push(j);
        neighbors[j].push(i);
        following.insert(b.id.as_str());
    }
    let mut owner = vec![usize::MAX; units.len()];
    let mut merged = Vec::<ops::ArrangeUnit>::new();
    let mut stack = Vec::new();
    for (i, unit) in units.iter().enumerate() {
        if owner[i] == usize::MAX {
            stack.push(i);
            while let Some(index) = stack.pop() {
                if owner[index] == usize::MAX {
                    owner[index] = merged.len();
                    stack.extend(neighbors[index].iter().copied());
                }
            }
            merged.push(ops::ArrangeUnit {
                ids: Vec::new(),
                bounds: unit.bounds,
            });
        }
        let block = &mut merged[owner[i]];
        block.bounds = block.bounds.union(unit.bounds);
        block.ids.extend_from_slice(&unit.ids);
    }
    // 仅把同一绑定块内的线随块平移，跨框线保留原有路由规则和端点引用。
    for e in &page.elements {
        let Element::Connector(c) = e else { continue };
        if c.base.group_id.is_some()
            || c.topic_relation == Some(true)
            || c.lane_divider == Some(true)
        {
            continue;
        }
        let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
            (&c.start, &c.end)
        else {
            continue;
        };
        let (Some(&i), Some(&j)) = (slots.get(a.as_str()), slots.get(b.as_str())) else {
            continue;
        };
        if owner[i] != owner[j]
            || (neighbors[i].is_empty() && neighbors[j].is_empty())
            || c.base.layer_id != by_id[a.as_str()].base().layer_id
            || c.base.layer_id != by_id[b.as_str()].base().layer_id
        {
            continue;
        }
        let block = &mut merged[owner[i]];
        block.ids.push(c.base.id.clone());
        following.insert(c.base.id.as_str());
        block.bounds = block
            .bounds
            .union(element_bounds(&super::render::presented_base(page, e)));
    }
    (merged, following)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::layout::{arrange, LayoutMode, LayoutPlan};
    use crate::engine::model::{Document, PageSize, ShapeElement};

    fn sample() -> Document {
        let mut doc = Document::new("绑定容器", PageSize::A4_LANDSCAPE);
        let shape = |id: &str, kind, x, size| {
            let mut s = ShapeElement::new(x, x, size, size, kind);
            s.base.id = id.to_owned();
            Element::Shape(s)
        };
        doc.pages[0].elements = vec![
            shape("outer", ShapeKind::Container, 0., 400.),
            shape("inner", ShapeKind::Container, 100., 220.),
            shape("node", ShapeKind::Rectangle, 160., 60.),
            shape("peer", ShapeKind::Rectangle, 32., 40.),
            shape("outside", ShapeKind::Rectangle, 390., 40.),
        ];
        doc
    }

    fn auto_page() -> Page {
        let mut page = sample().pages.remove(0);
        for e in &mut page.elements[..2] {
            if let Element::Shape(s) = e {
                s.auto_members = Some(true);
            }
        }
        page
    }

    fn drag(page: &mut Page, id: &str, x: f64, y: f64) -> Option<bool> {
        let index = page
            .elements
            .iter()
            .position(|e| e.base().id == id)
            .unwrap();
        let original = vec![page.elements[index].clone()];
        let plan = DropPlan::build(page, &original, false);
        let b = base_mut(&mut page.elements[index]);
        b.x = x;
        b.y = y;
        let plan = plan?;
        let hints = plan.hints(page);
        assert_eq!(plan.settle(page, &original), hints.is_some());
        hints.map(|h| h[0].1)
    }

    #[test]
    fn drop_into_nested_then_leave_and_transfer_at_the_center_threshold() {
        let mut page = auto_page();
        assert_eq!(drag(&mut page, "outside", 145., 110.), Some(false));
        assert_eq!(
            page.elements[4].base().container_id.as_deref(),
            Some("outer")
        );
        assert_eq!(drag(&mut page, "outside", 145., 150.), Some(false));
        assert_eq!(
            page.elements[4].base().container_id.as_deref(),
            Some("inner")
        );
        assert_eq!(drag(&mut page, "outside", 286., 150.), None);
        assert_eq!(
            page.elements[4].base().container_id.as_deref(),
            Some("inner")
        );
        assert_eq!(drag(&mut page, "outside", 325., 150.), Some(false));
        assert_eq!(
            page.elements[4].base().container_id.as_deref(),
            Some("outer")
        );
        assert_eq!(drag(&mut page, "outside", 390., 150.), Some(true));
        assert!(page.elements[4].base().container_id.is_none());
    }

    #[test]
    fn detached_manual_and_locked_members_are_not_captured() {
        let mut page = auto_page();
        assert_eq!(drag(&mut page, "node", 165., 170.), None);
        base_mut(&mut page.elements[4]).locked = true;
        assert_eq!(drag(&mut page, "outside", 210., 180.), None);
        if let Element::Shape(s) = &mut page.elements[1] {
            s.auto_members = None;
        }
        assert_eq!(drag(&mut page, "peer", 150., 180.), None);
        base_mut(&mut page.elements[2]).container_id = Some("inner".into());
        assert_eq!(drag(&mut page, "node", 450., 180.), None);
        assert_eq!(
            page.elements[2].base().container_id.as_deref(),
            Some("inner")
        );
    }

    #[test]
    fn drag_copy_inside_a_frame_is_a_new_drop_even_when_the_original_started_inside() {
        let mut page = auto_page();
        base_mut(&mut page.elements[2]).container_id = Some("inner".into());
        let copies = ops::clone_elements(&page, &page.elements[2..3], 0., 0.);
        assert!(copies[0].base().container_id.is_none());
        page.elements.extend(copies.clone());
        let plan = DropPlan::build(&page, &copies, true).unwrap();
        let original = page.elements[2].clone();
        let inner = body(page.elements[1].base());
        let outer = body(page.elements[0].base());
        for (x, target) in [
            (218., Some(inner)),
            (325., Some(outer)),
            (450., None),
            (160., Some(inner)),
        ] {
            base_mut(page.elements.last_mut().unwrap()).x = x;
            assert_eq!(plan.hints(&page), target.map(|area| vec![(area, false)]));
        }
        assert!(plan.settle(&mut page, &copies));
        assert_eq!(
            page.elements.last().unwrap().base().container_id.as_deref(),
            Some("inner")
        );
        assert_eq!(page.elements[2], original);
    }

    #[test]
    fn obsolete_membership_does_not_block_a_drop_into_a_visible_frame() {
        let mut page = auto_page();
        base_mut(&mut page.elements[4]).container_id = Some("removed".into());
        assert_eq!(options(&page, &[&page.elements[4]]).1, None);
        assert_eq!(drag(&mut page, "outside", 155., 176.), Some(false));
        assert_eq!(
            page.elements[4].base().container_id.as_deref(),
            Some("inner")
        );
    }

    #[test]
    fn library_drop_uses_innermost_frame_and_respects_legacy_and_click_insert() {
        use crate::engine::{geom::Bounds, placement::place};
        let mut page = auto_page();
        page.elements.swap(0, 1);
        let area = Bounds::from_rect(238., 205., 48., 32.);
        assert_eq!(place(&page, area, None).2.as_deref(), Some("inner"));
        assert!(
            place(&page, area, Some(Bounds::from_rect(0., 0., 750., 520.)))
                .2
                .is_none()
        );
        assert!(place(&sample().pages[0], area, None).2.is_none());
        let json = serde_json::to_string(&page).unwrap();
        let restored: Page = serde_json::from_str(&json).unwrap();
        assert_eq!(place(&restored, area, None).2.as_deref(), Some("inner"));
    }

    #[test]
    fn entering_a_later_frame_raises_only_the_new_subtree_not_other_dragged_items() {
        let mut page = auto_page();
        // 先插入的子框与内容从外面一起拖入；同行的 peer 仍应被 outside 遮住。
        page.elements.rotate_left(1);
        let peer = base_mut(&mut page.elements[2]);
        peer.x = 390.;
        peer.y = 390.;
        base_mut(&mut page.elements[1]).container_id = Some("inner".into());
        for e in &mut page.elements[..3] {
            base_mut(e).x += 500.;
        }
        let originals = with_contents(
            &page,
            vec![page.elements[0].clone(), page.elements[2].clone()],
        );
        let plan = DropPlan::build(&page, &originals, false).unwrap();
        for e in &mut page.elements[..3] {
            base_mut(e).x -= 500.;
        }
        assert!(plan.settle(&mut page, &originals));
        let order: Vec<_> = page.elements.iter().map(|e| e.base().id.as_str()).collect();
        assert_eq!(order, ["peer", "outside", "outer", "inner", "node"]);
        assert_eq!(
            page.elements[3].base().container_id.as_deref(),
            Some("outer")
        );
        assert_eq!(
            page.elements[4].base().container_id.as_deref(),
            Some("inner")
        );
        assert!(page.elements[0].base().container_id.is_none());
    }

    #[test]
    fn moving_a_bound_frame_never_adopts_its_own_children() {
        let mut page = auto_page();
        base_mut(&mut page.elements[1]).container_id = Some("outer".into());
        base_mut(&mut page.elements[2]).container_id = Some("inner".into());
        let originals = with_contents(&page, vec![page.elements[1].clone()]);
        let plan = DropPlan::build(&page, &originals, false).unwrap();
        for e in &mut page.elements[1..3] {
            base_mut(e).x += 400.;
        }
        assert_eq!(plan.hints(&page).unwrap().len(), 1);
        assert!(plan.settle(&mut page, &originals));
        assert!(page.elements[1].base().container_id.is_none());
        assert_eq!(
            page.elements[2].base().container_id.as_deref(),
            Some("inner")
        );
    }

    fn bind(doc: &mut Document) {
        let change = edit(
            &doc.pages[0],
            &["outer".into()],
            &ArrangeAction::BindContents,
        )
        .unwrap();
        change.apply(doc).unwrap();
    }

    #[test]
    fn arranging_a_container_moves_the_whole_tree_once() {
        use super::super::geom::Bounds;
        let mut doc = sample();
        bind(&mut doc);
        for ids in [&["outer"][..], &["node", "outer", "inner", "peer"][..]] {
            let page = &doc.pages[0];
            let units = ops::translation_units(page, ids).unwrap();
            assert_eq!(units.len(), 1);
            assert_eq!(units[0].ids.len(), 4);
            let change = ops::align_to_bounds(
                page,
                ids,
                ops::Alignment::Left,
                Bounds::from_rect(50., 0., 500., 500.),
            )
            .unwrap();
            let mut next = doc.clone();
            change.apply(&mut next).unwrap();
            for (i, e) in next.pages[0].elements.iter().enumerate() {
                assert_eq!(
                    e.base().x,
                    page.elements[i].base().x + if i < 4 { 50. } else { 0. }
                );
                assert_eq!(e.base().y, page.elements[i].base().y);
            }
        }
        let mut moved = doc.clone();
        ops::position_elements(
            &doc.pages[0],
            &["outer"],
            None,
            Some(250.),
            true,
            None,
            None,
        )
        .apply(&mut moved)
        .unwrap();
        assert_eq!(moved.pages[0].elements[2].base().y, 210.);
        let mut spaced = doc.clone();
        ops::set_gap(
            &doc.pages[0],
            &["outside", "inner", "outer"],
            ops::DistributeAxis::Horizontal,
            40.,
            None,
        )
        .unwrap()
        .apply(&mut spaced)
        .unwrap();
        assert_eq!(spaced.pages[0].elements[4].base().x, 440.);
        assert_eq!(spaced.pages[0].elements[1], doc.pages[0].elements[1]);
    }

    #[test]
    fn nested_members_keep_their_identity_after_moving_and_copying() {
        let mut doc = sample();
        let before = doc.pages[0].clone();
        bind(&mut doc);
        let page = &mut doc.pages[0];
        let e = &mut page.elements;
        assert_eq!(e[1].base().container_id.as_deref(), Some("outer"));
        assert_eq!(e[2].base().container_id.as_deref(), Some("inner"));
        assert_eq!(e[3].base().container_id.as_deref(), Some("outer"));
        assert_eq!(e[4].base().container_id, None);
        base_mut(&mut e[2]).x = 610.;
        let items = with_contents(page, page.elements[..2].to_vec());
        assert_eq!(items.len(), 4);
        let copies = ops::clone_elements(page, &items, 10., 15.);
        assert_eq!(
            copies[1].base().container_id.as_ref(),
            Some(&copies[0].base().id)
        );
        assert_eq!(
            copies[2].base().container_id.as_ref(),
            Some(&copies[1].base().id)
        );
        assert_eq!(
            ops::clone_elements(page, &items[2..3], 0., 0.)[0]
                .base()
                .container_id,
            None
        );
        assert_eq!(
            with_contents(&before, vec![before.elements[0].clone()]).len(),
            1
        );
    }

    #[test]
    fn release_detach_and_deletion_are_reversible() {
        let mut doc = sample();
        bind(&mut doc);
        let page = doc.pages[0].clone();
        let release = edit(&page, &["outer".into()], &ArrangeAction::ReleaseContents).unwrap();
        release.apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0].elements[1].base().container_id, None);
        assert_eq!(
            doc.pages[0].elements[2].base().container_id.as_deref(),
            Some("inner")
        );
        release.invert().apply(&mut doc).unwrap();
        let detach = edit(&page, &["node".into()], &ArrangeAction::DetachMember).unwrap();
        detach.apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0].elements[2].base().container_id, None);
        detach.invert().apply(&mut doc).unwrap();
        let delete = ops::delete_elements(&page, &["outer", "inner"]).unwrap();
        delete.apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0].elements.len(), 3);
        assert!(doc.pages[0]
            .elements
            .iter()
            .all(|e| e.base().container_id.is_none()));
        delete.invert().apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0], page);
    }

    #[test]
    fn existing_members_share_axis_locks_only_while_moving_together() {
        for guard in [0, 2] {
            let mut doc = sample();
            bind(&mut doc);
            base_mut(&mut doc.pages[0].elements[guard]).protection.x = true;
            let page = doc.pages[0].clone();
            let outer = &page.elements[..1];
            assert_eq!(selection_axes(&page, outer), [[false, true]]);
            assert_eq!(
                inherited_locks(&page, outer),
                (guard == 2).then(|| vec![("outer".into(), true, false)])
            );
            let tree = with_contents(&page, outer.to_vec());
            assert_eq!(ops::translation_axes(&tree), [[false, true]; 4]);
            assert_eq!(selection_axes(&page, &page.elements[3..4]), [[true, true]]);
            let change =
                ops::position_elements(&page, &["outer"], Some(275.), Some(250.), true, None, None);
            change.apply(&mut doc).unwrap();
            for (i, e) in doc.pages[0].elements.iter().enumerate() {
                let old = page.elements[i].base();
                assert_eq!(e.base().x, old.x);
                assert_eq!(e.base().y, old.y + if i < 4 { 50. } else { 0. });
            }
            change.invert().apply(&mut doc).unwrap();
            assert_eq!(doc.pages[0], page);
        }
    }

    #[test]
    fn release_includes_members_protected_after_binding() {
        let mut doc = sample();
        bind(&mut doc);
        base_mut(&mut doc.pages[0].elements[2]).protection.y = true;
        let page = doc.pages[0].clone();
        let inner = &page.elements[1];
        assert_eq!(options(&page, &[inner]).0, Some(1));
        assert_eq!(selection_axes(&page, &page.elements[..1]), [[true, false]]);
        let change = edit(&page, &["inner".into()], &ArrangeAction::ReleaseContents).unwrap();
        change.apply(&mut doc).unwrap();
        let leaf = doc.pages[0].elements[2].base();
        assert!(leaf.container_id.is_none() && leaf.protection.y);
        assert_eq!(
            selection_axes(&doc.pages[0], &page.elements[..1]),
            [[true, true]]
        );
        change.invert().apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0], page);
    }

    #[test]
    fn excludes_protected_members_and_never_reverses_ancestry() {
        let mut doc = sample();
        let e = &mut doc.pages[0].elements;
        base_mut(&mut e[3]).protection.x = true;
        bind(&mut doc);
        let page = &mut doc.pages[0];
        assert!(page.elements[3].base().container_id.is_none());
        let inner = base_mut(&mut page.elements[1]);
        inner.x = -20.;
        inner.y = -20.;
        inner.width = 500.;
        inner.height = 500.;
        let change = edit(page, &["inner".into()], &ArrangeAction::BindContents).unwrap();
        assert!(!change.elements.iter().any(|delta| delta.id == "outer"));
        base_mut(&mut page.elements[1]).locked = true;
        assert_eq!(with_contents(page, vec![page.elements[0].clone()]).len(), 1);
        base_mut(&mut page.elements[1]).locked = false;
        base_mut(&mut page.elements[1]).layer_id = Some("other".into());
        assert_eq!(with_contents(page, vec![page.elements[0].clone()]).len(), 1);
    }

    #[test]
    fn page_layout_keeps_nested_frames_intact_and_respects_a_protected_descendant() {
        let mut doc = sample();
        bind(&mut doc);
        let original = doc.pages[0].clone();
        for mode in [
            LayoutMode::TreeDown,
            LayoutMode::TreeRight,
            LayoutMode::Layered,
            LayoutMode::Grid,
            LayoutMode::Circle,
        ] {
            let plan = LayoutPlan { mode, gap: 32. };
            let all = arrange(&original, &[], &plan).unwrap();
            assert!(!all.is_empty());
            all.apply(&mut doc).unwrap();
            let delta = |i: usize| {
                let a = original.elements[i].base();
                let b = doc.pages[0].elements[i].base();
                (b.x - a.x, b.y - a.y)
            };
            for i in 1..4 {
                assert_eq!(delta(i), delta(0), "{mode:?} element {i}");
            }
            assert_ne!(delta(4), delta(0));
            let selected = arrange(&original, &["outer".into(), "outside".into()], &plan).unwrap();
            let mut other = sample();
            other.pages[0] = original.clone();
            selected.apply(&mut other).unwrap();
            assert_eq!(other.pages[0], doc.pages[0]);
            all.invert().apply(&mut doc).unwrap();
            assert_eq!(doc.pages[0], original);
            assert!(
                arrange(&original, &["node".into(), "outside".into()], &plan)
                    .unwrap()
                    .is_empty()
            );
            let mut protected = original.clone();
            base_mut(&mut protected.elements[2]).protection.x = true;
            assert!(arrange(&protected, &[], &plan).unwrap().is_empty());
        }
    }
}
