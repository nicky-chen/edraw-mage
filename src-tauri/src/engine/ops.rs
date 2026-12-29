//! 操作层：把「对文档的修改」表示成可逆的 [`ChangeSet`]。
//!
//! ChangeSet 携带受影响元素 / 页面的前后快照与位置：
//! - 应用统一是「先按 id 移除，再按 `after_index` 升序插回」，插入、删除、更新、
//!   z 序调整（= 换位置）全走同一条路径，逆操作就是对调前后；
//! - 手势结束时的 diff（[`diff_elements`]）也产出 ChangeSet，撤销粒度与普通命令一致。

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::engine::geom::{
    element_bounds, element_center, normalize_degrees, rotate_point, union_bounds, Bounds, Point,
};
use crate::engine::model::{
    new_id, ConnectorElement, ConnectorKind, Document, Element, ElementBase, Endpoint, Page,
    PageSize,
};
use crate::engine::protection::{locked_ends, unit_permissions, ProtectionAspect};
use crate::engine::{layers, render, routing};
use crate::error::{AppError, AppResult};

/// 单个元素的前后快照。`before` / `after` 为 `None` 表示删除 / 插入。
#[derive(Debug, Clone, PartialEq)]
pub struct ElementChange {
    pub id: String,
    pub before: Option<Element>,
    pub after: Option<Element>,
    /// 元素在页面 `elements` 里的原位置（删除 / 更新时有效；插入为 None）。
    pub before_index: Option<usize>,
    /// 应用后的目标位置（插入 / 更新时有效；删除为 None）。
    pub after_index: Option<usize>,
}

/// 页面结构的前后快照。语义与 [`ElementChange`] 相同，只是作用在文档的页面数组上。
#[derive(Debug, Clone, PartialEq)]
pub struct PageChange {
    pub id: String,
    pub before: Option<Page>,
    pub after: Option<Page>,
    pub before_index: Option<usize>,
    pub after_index: Option<usize>,
}

/// 一次可撤销的修改。约定一次操作要么动页面结构，要么动某一页的元素，两者不同时出现
///（删除页面属于页面结构变更，页内元素随页面整体带走）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ChangeSet {
    pub pages: Vec<PageChange>,
    pub page_id: Option<String>,
    pub elements: Vec<ElementChange>,
}

impl ChangeSet {
    pub fn is_empty(&self) -> bool {
        self.pages.is_empty() && self.elements.is_empty()
    }

    /// 什么都没变的修改：每个元素 / 页面的前后快照都相同（比如把样式又设成原来的值）。
    /// 这样的修改不入撤销栈——撤销一步却看不出任何变化，只会让人以为撤销坏了。
    pub fn is_noop(&self) -> bool {
        self.elements.iter().all(|change| {
            change.before == change.after && change.before_index == change.after_index
        }) && self.pages.iter().all(|change| {
            change.before == change.after && change.before_index == change.after_index
        })
    }

    /// 逆操作：对调前后快照与位置。`invert` 后的 ChangeSet 应用即回滚。
    pub fn invert(&self) -> ChangeSet {
        let swap = |before: Option<usize>, after: Option<usize>| (after, before);
        ChangeSet {
            page_id: self.page_id.clone(),
            pages: self
                .pages
                .iter()
                .map(|change| {
                    let (before_index, after_index) = swap(change.before_index, change.after_index);
                    PageChange {
                        id: change.id.clone(),
                        before: change.after.clone(),
                        after: change.before.clone(),
                        before_index,
                        after_index,
                    }
                })
                .collect(),
            elements: self
                .elements
                .iter()
                .map(|change| {
                    let (before_index, after_index) = swap(change.before_index, change.after_index);
                    ElementChange {
                        id: change.id.clone(),
                        before: change.after.clone(),
                        after: change.before.clone(),
                        before_index,
                        after_index,
                    }
                })
                .collect(),
        }
    }

    /// 应用到文档（先移除、再按目标位置升序插回）。
    pub fn apply(&self, doc: &mut Document) -> AppResult<()> {
        apply_pages(doc, &self.pages)?;
        if let Some(page_id) = &self.page_id {
            let page = page_of_mut(doc, page_id)?;
            apply_elements(&mut page.elements, &self.elements);
            super::tree::refresh_folds(page);
        }
        Ok(())
    }

    /// 并入后续修改（连续小步合并成一步撤销）：同一元素 / 页面取「更早的 before、
    /// 更晚的 after」；后出现的新元素追加。两次修改不属于同一页时并不到一起：把 `later`
    /// 原样还给调用方（`Err`），调用方得把它另立一步（不能丢）。
    pub fn merge(&mut self, mut later: ChangeSet) -> Result<(), ChangeSet> {
        // 连续微调越过纸边时，扩页一步保存整页，普通一步只保存元素。两种坐标系不能
        // 并列重放：将前面的微调从扩页前像撤回，或把后面的微调应用到扩页后像。
        if !self.elements.is_empty() && !later.pages.is_empty() {
            let Some((before, _)) = later.expanded_page_mut(self.page_id.as_deref()) else {
                return Err(later);
            };
            apply_elements(&mut before.elements, &self.invert().elements);
            *self = later;
            return Ok(());
        }
        if !self.pages.is_empty() && !later.elements.is_empty() {
            let Some((_, after)) = self.expanded_page_mut(later.page_id.as_deref()) else {
                return Err(later);
            };
            apply_elements(&mut after.elements, &later.elements);
            return Ok(());
        }
        if self.page_id.is_none() {
            self.page_id = later.page_id.clone();
        } else if self.page_id != later.page_id {
            return Err(later);
        }
        let mut elements: HashMap<String, ElementChange> = self
            .elements
            .drain(..)
            .map(|change| (change.id.clone(), change))
            .collect();
        for change in later.elements {
            match elements.get_mut(&change.id) {
                Some(existing) => {
                    existing.after = change.after;
                    existing.after_index = change.after_index;
                }
                None => {
                    elements.insert(change.id.clone(), change);
                }
            }
        }
        self.elements = elements.into_values().collect();

        let mut pages: HashMap<String, PageChange> = self
            .pages
            .drain(..)
            .map(|change| (change.id.clone(), change))
            .collect();
        for change in later.pages {
            match pages.get_mut(&change.id) {
                Some(existing) => {
                    existing.after = change.after;
                    existing.after_index = change.after_index;
                }
                None => {
                    pages.insert(change.id.clone(), change);
                }
            }
        }
        self.pages = pages.into_values().collect();
        Ok(())
    }

    /// 只有同页的原位快照才能吸收元素变更。增删、移页或多页修改各自成步。
    fn expanded_page_mut(&mut self, id: Option<&str>) -> Option<(&mut Page, &mut Page)> {
        let [page] = self.pages.as_mut_slice() else {
            return None;
        };
        if self.page_id.as_deref() != id
            || id != Some(page.id.as_str())
            || !self.elements.is_empty()
            || page.before_index != page.after_index
        {
            return None;
        }
        Some((page.before.as_mut()?, page.after.as_mut()?))
    }
}

/// 先按 id 移除列出的页面，再按 `after_index` 升序插回。同一个页面在同一批里出现两次
/// （移动 = 先删掉、再按新下标插回）时，第二次找不到它是正常的。
fn apply_pages(doc: &mut Document, changes: &[PageChange]) -> AppResult<()> {
    if changes.is_empty() {
        return Ok(());
    }
    let mut removed: HashSet<&str> = HashSet::new();
    for change in changes {
        if let Some(index) = doc.pages.iter().position(|page| page.id == change.id) {
            doc.pages.remove(index);
            removed.insert(change.id.as_str());
        } else if change.before.is_some() && !removed.contains(change.id.as_str()) {
            return Err(AppError::NotFound(format!("页面 {} 不存在", change.id)));
        }
    }
    let mut insertions: Vec<&PageChange> = changes
        .iter()
        .filter(|change| change.after.is_some())
        .collect();
    insertions.sort_by_key(|change| change.after_index.unwrap_or(usize::MAX));
    for change in insertions {
        let mut page = change.after.clone().expect("已过滤");
        super::tree::refresh_folds(&mut page);
        let index = change
            .after_index
            .unwrap_or(doc.pages.len())
            .min(doc.pages.len());
        doc.pages.insert(index, page);
    }
    Ok(())
}

/// 先按 id 移除列出的元素，再按 `after_index` 升序插回（无下标的追加到末尾）。
pub(crate) fn apply_elements(elements: &mut Vec<Element>, changes: &[ElementChange]) {
    if changes.is_empty() {
        return;
    }
    // 整组移动与改样式没有增删和重排。先全部核对，避免部分写入后再回退。
    if changes.iter().all(|change| {
        change.after.is_some()
            && change.before_index == change.after_index
            && change
                .after_index
                .and_then(|i| elements.get(i))
                .is_some_and(|e| e.base().id == change.id)
    }) {
        for change in changes {
            elements[change.after_index.unwrap()].clone_from(change.after.as_ref().unwrap());
        }
        return;
    }
    if let [change] = changes {
        if let Some(index) = elements.iter().position(|e| e.base().id == change.id) {
            elements.remove(index);
        }
    } else {
        let removed: HashSet<_> = changes.iter().map(|c| c.id.as_str()).collect();
        elements.retain(|e| !removed.contains(e.base().id.as_str()));
    }
    let mut insertions: Vec<&ElementChange> = changes
        .iter()
        .filter(|change| change.after.is_some())
        .collect();
    insertions.sort_by_key(|change| change.after_index.unwrap_or(usize::MAX));
    // 批量插回时按最终槽位归并。相同下标按原有逐项插入语义处理。
    if insertions.len() > 8
        && insertions.windows(2).all(|pair| {
            pair[0].after_index.unwrap_or(usize::MAX) < pair[1].after_index.unwrap_or(usize::MAX)
        })
    {
        let mut merged = Vec::with_capacity(elements.len() + insertions.len());
        let mut rest = elements.drain(..);
        for change in insertions {
            let count = change
                .after_index
                .unwrap_or(usize::MAX)
                .saturating_sub(merged.len());
            merged.extend(rest.by_ref().take(count));
            merged.push(change.after.clone().unwrap());
        }
        merged.extend(rest);
        *elements = merged;
        return;
    }
    for change in insertions {
        let element = change.after.clone().expect("已过滤");
        let index = change
            .after_index
            .unwrap_or(elements.len())
            .min(elements.len());
        elements.insert(index, element);
    }
}

fn page_of<'a>(doc: &'a Document, page_id: &str) -> AppResult<&'a Page> {
    doc.pages
        .iter()
        .find(|page| page.id == page_id)
        .ok_or_else(|| AppError::NotFound(format!("页面 {page_id} 不存在")))
}

fn page_of_mut<'a>(doc: &'a mut Document, page_id: &str) -> AppResult<&'a mut Page> {
    doc.pages
        .iter_mut()
        .find(|page| page.id == page_id)
        .ok_or_else(|| AppError::NotFound(format!("页面 {page_id} 不存在")))
}

/// 对比同一页的元素前后两版，产出最小 ChangeSet。
/// 内容相等但位置变化的元素也会产出变更（z 序调整要可撤销）。
pub fn diff_elements(page_id: &str, before: &[Element], after: &[Element]) -> ChangeSet {
    let before_at: HashMap<&str, usize> = before
        .iter()
        .enumerate()
        .map(|(index, element)| (element.base().id.as_str(), index))
        .collect();
    let after_at: HashMap<&str, usize> = after
        .iter()
        .enumerate()
        .map(|(index, element)| (element.base().id.as_str(), index))
        .collect();

    let mut changes = Vec::new();
    for (index, element) in before.iter().enumerate() {
        let id = element.base().id.as_str();
        match after_at.get(id) {
            None => changes.push(ElementChange {
                id: id.to_string(),
                before: Some(element.clone()),
                after: None,
                before_index: Some(index),
                after_index: None,
            }),
            Some(&after_index) => {
                if &after[after_index] != element || index != after_index {
                    changes.push(ElementChange {
                        id: id.to_string(),
                        before: Some(element.clone()),
                        after: Some(after[after_index].clone()),
                        before_index: Some(index),
                        after_index: Some(after_index),
                    });
                }
            }
        }
    }
    for (index, element) in after.iter().enumerate() {
        let id = element.base().id.as_str();
        if !before_at.contains_key(id) {
            changes.push(ElementChange {
                id: id.to_string(),
                before: None,
                after: Some(element.clone()),
                before_index: None,
                after_index: Some(index),
            });
        }
    }
    ChangeSet {
        page_id: (!changes.is_empty()).then(|| page_id.to_string()),
        elements: changes,
        pages: Vec::new(),
    }
}

/// 连接线的添加先后与图层顺序独立。复制或粘贴的线在目标页重新编号。
pub fn next_connector_order(page: &Page) -> u32 {
    page.elements
        .iter()
        .filter_map(|e| match e {
            Element::Connector(c) => c.added,
            _ => None,
        })
        .max()
        .unwrap_or(0)
        .saturating_add(1)
}

/// 插入元素。页面没有图层时追加到页尾（与从前一致）；有图层时每个元素落在它所在那一层的最上面，
/// 同层的按传入的先后（下标见 [`crate::engine::layers::insert_index`]）。
pub fn insert_elements(page: &Page, new: &[Element]) -> ChangeSet {
    // 各层在页面上的末尾（默认层是第 0 层）：新元素落在自己那一层的末尾之上。末尾 = 这一层与
    // 它下面各层的元素个数之和
    let first = next_connector_order(page);
    let mut ends = vec![0usize; page.layers.len() + 1];
    for element in &page.elements {
        ends[layers::rank(page, element)] += 1;
    }
    for index in 1..ends.len() {
        ends[index] += ends[index - 1];
    }
    // 先放低层、再放高层：`apply_elements` 按 `after_index` 升序插回，下标是「插它那一刻」的位置，
    // 已经插进去的都在它前面（低层或同层），各让出一格
    let mut order: Vec<usize> = (0..new.len()).collect();
    order.sort_by_key(|&index| layers::rank(page, &new[index]));
    let mut after_index = vec![0usize; new.len()];
    for (placed, index) in order.into_iter().enumerate() {
        after_index[index] = ends[layers::rank(page, &new[index])] + placed;
    }
    ChangeSet {
        page_id: (!new.is_empty()).then(|| page.id.clone()),
        pages: Vec::new(),
        elements: new
            .iter()
            .enumerate()
            .map(|(offset, element)| ElementChange {
                id: element.base().id.clone(),
                before: None,
                after: Some({
                    let mut item = element.clone();
                    if let Element::Connector(c) = &mut item {
                        c.added = Some(first.saturating_add(offset as u32));
                    }
                    item
                }),

                before_index: None,
                after_index: Some(after_index[offset]),
            })
            .collect(),
    }
}

/// 更新元素（新版本数组；旧版本取自页面当前状态）。
pub fn update_elements(page: &Page, updated: &[Element]) -> AppResult<ChangeSet> {
    let locate = batch_lookup(page, updated.len());
    let mut changes = Vec::with_capacity(updated.len());
    for element in updated {
        let index = locate(&element.base().id)?;
        changes.push(ElementChange {
            id: element.base().id.clone(),
            before: Some(page.elements[index].clone()),
            after: Some(element.clone()),
            before_index: Some(index),
            after_index: Some(index),
        });
    }
    Ok(ChangeSet {
        page_id: (!changes.is_empty()).then(|| page.id.clone()),
        pages: Vec::new(),
        elements: changes,
    })
}

/// 整线移动、复制或删除节点后两端都自由的线都需要保留原来的端口切向及实际转角。
pub(crate) fn retain_detached_route(
    page: &Page,
    line: &ConnectorElement,
    wire: &mut ConnectorElement,
    delta: Point,
    [first, last]: [Option<Point>; 2],
) {
    if line.detached_dirs.is_none() {
        match line.connector {
            ConnectorKind::Curved if first.is_some() || last.is_some() => {
                wire.detached_dirs = Some([first, last]);
            }
            ConnectorKind::Orthogonal => {
                // 空的折点列表也可能是一条跨过新障碍的水平线，应原样移动。
                if let routing::Route::Polyline(points) = render::route_of(page, line) {
                    if points.len() >= 2 {
                        wire.detached_dirs = Some([None, None]);
                        wire.waypoints = points[1..points.len() - 1]
                            .iter()
                            .map(|point| point.add(delta))
                            .collect();
                    }
                }
            }
            _ => {}
        }
    }
}

/// 在原页上一次解析两端，保持另一端的绑定。两端都脱开时保留完整路径。
pub(crate) fn detach_wire_ends(page: &Page, wire: &mut ConnectorElement, detach: [bool; 2]) {
    if detach == [false, false] {
        return;
    }
    let (start, end, first, last) = render::connector_ends(&page.elements, wire);
    if (detach[0] || matches!(wire.start, Endpoint::Free { .. }))
        && (detach[1] || matches!(wire.end, Endpoint::Free { .. }))
    {
        retain_detached_route(page, &wire.clone(), wire, Point::ZERO, [first, last]);
    }
    if detach[0] {
        wire.start = Endpoint::Free { point: start };
    }
    if detach[1] {
        wire.end = Endpoint::Free { point: end };
    }
    wire.parallel = None;
}

/// 只有可见图层里允许删除的连接线才跟随节点一起删除。
pub(crate) fn with_attached_connectors(page: &Page, ids: &[String]) -> Vec<String> {
    if ids.is_empty() {
        return vec![];
    }
    let removed: std::collections::HashSet<_> = ids.iter().collect();
    let attached = |element: &Element| {
        match element {
            Element::Connector(connector) => {
                !layers::layer_hidden(page, element)
                    && !layers::is_locked(page, element)
                    && !connector.base.protects(ProtectionAspect::Delete)
                && !removed.contains(&connector.base.id)
                && [&connector.start, &connector.end].iter().any(|endpoint| {
                    matches!(endpoint, Endpoint::Port { element_id, .. } if removed.contains(element_id))
                })
            }
            _ => false,
        }
    };
    let mut all: Vec<String> = ids.to_vec();
    all.extend(
        page.elements
            .iter()
            .filter(|element| attached(element))
            .map(|element| element.base().id.clone()),
    );
    all
}

/// 删除元素（按 id）。
pub fn delete_elements(page: &Page, ids: &[&str]) -> AppResult<ChangeSet> {
    delete_and_clear_cells(page, ids, &HashSet::new())
}

/// 混选时清空文字与删除对象共用一次下标调整，只记录实际有变更的格子。
pub(crate) fn delete_and_clear_cells(
    page: &Page,
    ids: &[&str],
    cells: &HashSet<String>,
) -> AppResult<ChangeSet> {
    let locate = batch_lookup(page, ids.len());
    let mut changes = Vec::with_capacity(ids.len());
    for id in ids {
        let index = locate(id)?;
        changes.push(ElementChange {
            id: (*id).to_string(),
            before: Some(page.elements[index].clone()),
            after: None,
            before_index: Some(index),
            after_index: None,
        });
    }
    // 在同一笔中清理容器、任务和残留连接线引用。下标要扣除前面的删除项。
    if !cells.is_empty()
        || changes
            .iter()
            .any(|c| !matches!(c.before, Some(Element::Connector(_))))
    {
        let removed: HashSet<_> = ids.iter().copied().collect();
        let detached = |end: &Endpoint| matches!(end, Endpoint::Port { element_id, .. } if removed.contains(element_id.as_str()));
        let mut skipped = 0;
        for (index, e) in page.elements.iter().enumerate() {
            if removed.contains(e.base().id.as_str()) {
                skipped += 1;
                continue;
            }
            let detach = e
                .base()
                .container_id
                .as_deref()
                .is_some_and(|id| removed.contains(id));
            let task = matches!(e,Element::Shape(s) if s.task.as_ref().and_then(|t|t.plan.as_ref()).is_some_and(|plan|
                plan.parent.as_deref().is_some_and(|id| removed.contains(id)) ||
                plan.predecessors.iter().any(|id|removed.contains(id.as_str()))));
            let clear = cells.contains(&e.base().id)
                && matches!(e, Element::Shape(s) if s.table_cell.is_some() && s.text.as_ref().is_some_and(|t| !t.content.is_empty()));
            let ends = match e {
                Element::Connector(line) => [detached(&line.start), detached(&line.end)],
                _ => [false; 2],
            };
            if !detach && !task && !clear && ends == [false; 2] {
                continue;
            }
            let mut updated = e.clone();
            if detach {
                super::protection::base_mut(&mut updated).container_id = None;
            }
            if let Element::Connector(line) = &mut updated {
                detach_wire_ends(page, line, ends);
            }
            if let Element::Shape(updated) = &mut updated {
                if clear {
                    if let Some(text) = &mut updated.text {
                        text.content.clear();
                    }
                }
                if let Some(plan) = updated.task.as_mut().and_then(|t| t.plan.as_mut()) {
                    if plan
                        .parent
                        .as_deref()
                        .is_some_and(|id| removed.contains(id))
                    {
                        plan.parent = None;
                    }
                    plan.predecessors
                        .retain(|id| !removed.contains(id.as_str()));
                }
            }
            changes.push(ElementChange {
                id: e.base().id.clone(),
                before: Some(e.clone()),
                after: Some(updated),
                before_index: Some(index),
                after_index: Some(index - skipped),
            });
        }
    }
    Ok(ChangeSet {
        page_id: (!changes.is_empty()).then(|| page.id.clone()),
        pages: Vec::new(),
        elements: changes,
    })
}

/// z 序调整方向。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/Reorder.ts")]
pub enum Reorder {
    /// 置顶。
    ToFront,
    /// 置底。
    ToBack,
    /// 上移一层（每个选中元素与其上方最近的未选中元素换位）。
    Forward,
    /// 下移一层。
    Backward,
}

/// 只需判断同层内是否有未选中的块可以越过。组中有锁定成员时整块不可移动。
/// 沿上移和下移方向分别以组的最上、最下成员为准，避免为每一帧复制页面。
pub fn reorder_limits(page: &Page, selected: &[&Element]) -> (bool, bool) {
    let ids: HashSet<_> = selected.iter().map(|e| e.base().id.as_str()).collect();
    let groups: HashSet<_> = selected
        .iter()
        .filter_map(|e| e.base().group_id.as_deref())
        .collect();
    let blocked: HashSet<_> = page
        .elements
        .iter()
        .filter(|e| layers::is_locked(page, e))
        .filter_map(|e| e.base().group_id.as_deref())
        .collect();
    let (mut raise, mut lower) = (false, false);
    for range in layers::segments(page) {
        let mut chosen = false;
        let mut other = false;
        let mut group_edges = HashMap::new();
        let elements = &page.elements[range];
        for (index, e) in elements.iter().enumerate() {
            if let Some(group) = e.base().group_id.as_deref() {
                group_edges.entry(group).or_insert((index, index)).1 = index;
            }
        }
        for (index, e) in elements.iter().enumerate() {
            let base = e.base();
            let (moving, first, last) = if let Some(group) = base.group_id.as_deref() {
                let (first, last) = group_edges[group];
                (
                    groups.contains(group) && !blocked.contains(group),
                    first,
                    last,
                )
            } else {
                (
                    ids.contains(base.id.as_str()) && !layers::is_locked(page, e),
                    index,
                    index,
                )
            };
            if moving {
                lower |= index == first && other;
                chosen |= index == last;
            } else {
                raise |= index == last && chosen;
                other |= index == first;
            }
        }
    }
    (raise, lower)
}

/// 调整一组元素的 z 序：选择集内部的相对顺序保持不变。组合按整组算一个单元——成员一起移动、
/// 保持彼此的相对顺序，跨过的是「别的组合或独立元素」这个整体，而不是单个成员；成员在 z 序里
/// 本来不挨着的组合，整组落到最高成员（向上 / 置顶）或最低成员（向下 / 置底）原来的位置，
/// 中间的无关元素被挤到组外，不会被夹进组内。没选中的元素之间相对顺序不变。
/// 页面有图层时只在同层内生效（层与层之间的盖住关系由图层顺序定，见 [`reorder_within_layers`]）。
/// 产出的是「整页新顺序」的 diff。
pub fn reorder_elements(page: &Page, ids: &[&str], order: Reorder) -> AppResult<ChangeSet> {
    for id in ids {
        if !page.elements.iter().any(|element| element.base().id == *id) {
            return Err(AppError::NotFound(format!("元素 {id} 不存在")));
        }
    }
    if !page.layers.is_empty() {
        return reorder_within_layers(page, ids, order);
    }
    let selected_ids: HashSet<&str> = ids.iter().copied().collect();
    let blocks = z_blocks(page);
    let selected: Vec<bool> = blocks
        .iter()
        .map(|block| {
            block
                .members
                .iter()
                .any(|&index| selected_ids.contains(page.elements[index].base().id.as_str()))
        })
        .collect();
    let (upward, to_end) = match order {
        Reorder::ToFront => (true, true),
        Reorder::ToBack => (false, true),
        Reorder::Forward => (true, false),
        Reorder::Backward => (false, false),
    };
    let mut sequence = block_order(&blocks, upward);
    if to_end {
        // 置顶 / 置底：选中的块整体挪到序列的一端，块与块之间保持先后
        let (rest, moved): (Vec<usize>, Vec<usize>) =
            sequence.into_iter().partition(|&block| !selected[block]);
        sequence = if upward {
            rest.into_iter().chain(moved).collect()
        } else {
            moved.into_iter().chain(rest).collect()
        };
    } else if upward {
        sequence = shift_up(&sequence, &selected);
    } else {
        sequence = shift_down(&sequence, &selected);
    }
    let members = in_selected_blocks(page, &blocks, &selected);
    let items = place_blocks(&page.elements, &blocks, &sequence, &members, upward);
    // 未选中的元素之间顺序不变。只抽出被移动的块再插回，就能双向还原整个页面。
    // 同块中下标碰巧没变的成员也要一起抽出，否则散开的组合可能插错位置。
    let destinations: HashMap<_, _> = items
        .iter()
        .enumerate()
        .map(|(i, e)| (&e.base().id, i))
        .collect();
    let mut change = ChangeSet {
        page_id: Some(page.id.clone()),
        ..Default::default()
    };
    for (index, element) in page.elements.iter().enumerate() {
        if members[index] {
            let id = &element.base().id;
            change.elements.push(ElementChange {
                id: id.clone(),
                before: Some(element.clone()),
                after: Some(element.clone()),
                before_index: Some(index),
                after_index: Some(destinations[id]),
            });
        }
    }
    if change.is_noop() {
        change.elements.clear();
    }
    Ok(change)
}

/// 有图层时的层级调整：层与层之间的盖住关系由图层顺序定，置顶 / 上移只在同层内生效。页面元素按层
/// 分段（见 [`crate::engine::layers`]），所以把每一层单独当成一页跑同一套算法，再按层的先后拼回去。
fn reorder_within_layers(page: &Page, ids: &[&str], order: Reorder) -> AppResult<ChangeSet> {
    let mut result = ChangeSet {
        page_id: Some(page.id.clone()),
        ..Default::default()
    };
    for range in layers::segments(page) {
        // 这一层单独当成一页（不带图层，走上面那套算法），算完再按层拼回去；别的层里的选中元素
        // 与这一段无关，不传
        let offset = range.start;
        let segment = Page {
            elements: page.elements[range].to_vec(),
            layers: Vec::new(),
            ..page.clone()
        };
        let local: Vec<&str> = ids
            .iter()
            .copied()
            .filter(|id| {
                segment
                    .elements
                    .iter()
                    .any(|element| element.base().id == *id)
            })
            .collect();
        if local.is_empty() {
            continue;
        }
        let change = reorder_elements(&segment, &local, order)?;
        for mut entry in change.elements {
            entry.before_index = entry.before_index.map(|i| i + offset);
            entry.after_index = entry.after_index.map(|i| i + offset);
            result.elements.push(entry);
        }
    }
    Ok(result)
}

/// 每个元素是否属于选中的块（给 [`place_blocks`] 用）。
fn in_selected_blocks(page: &Page, blocks: &[ZBlock], selected: &[bool]) -> Vec<bool> {
    let mut flags: Vec<bool> = vec![false; page.elements.len()];
    for (block, is_selected) in blocks.iter().zip(selected) {
        if *is_selected {
            for &index in &block.members {
                flags[index] = true;
            }
        }
    }
    flags
}

/// z 序里的「块」：一个组合的全部成员，或一个没成组的元素。调整层级以块为单位。
struct ZBlock {
    /// 成员在原页面里的下标（升序，即原来的相对顺序）。
    members: Vec<usize>,
}

/// 把页面拆成 z 序块：同一组的成员同属一块（哪怕在 z 序里被别的元素隔开），没成组的元素自成一块。
fn z_blocks(page: &Page) -> Vec<ZBlock> {
    let mut slot_of: HashMap<(&str, bool), usize> = HashMap::new();
    let mut blocks: Vec<ZBlock> = Vec::new();
    for (index, element) in page.elements.iter().enumerate() {
        let base = element.base();
        // 组按组 id 认，独立元素按自己的 id 认（第二项区分两者，重名也不会撞）
        let grouped = base.group_id.is_some();
        let key = (
            base.group_id.as_deref().unwrap_or(base.id.as_str()),
            grouped,
        );
        let slot = *slot_of.entry(key).or_insert_with(|| {
            blocks.push(ZBlock {
                members: Vec::new(),
            });
            blocks.len() - 1
        });
        blocks[slot].members.push(index);
    }
    blocks
}

/// 块的先后次序（下 → 上）。向上的操作以每块的最高成员定位、向下的以最低成员定位：
/// 成员散开的组合整组算在那一层。
fn block_order(blocks: &[ZBlock], upward: bool) -> Vec<usize> {
    let anchor = |block: &ZBlock| {
        if upward {
            block.members[block.members.len() - 1]
        } else {
            block.members[0]
        }
    };
    let mut order: Vec<usize> = (0..blocks.len()).collect();
    order.sort_by_key(|&block| anchor(&blocks[block]));
    order
}

/// 上移一层：自顶向下，每个选中的块上移一格，但不越过上方同样是选中的块——
/// 相邻的选中块整体一起挪，不会互相换位。
fn shift_up(sequence: &[usize], selected: &[bool]) -> Vec<usize> {
    let len = sequence.len();
    let mut slots: Vec<Option<usize>> = vec![None; len];
    let mut bound = len - 1;
    for position in (0..len).rev() {
        let block = sequence[position];
        if selected[block] {
            let target = position.max(position.saturating_add(1).min(bound));
            slots[target] = Some(block);
            bound = target.saturating_sub(1);
        }
    }
    fill_slots(slots, sequence, selected)
}

/// 下移一层：自底向上，每个选中的块下移一格，但不越过下方同样是选中的块。
fn shift_down(sequence: &[usize], selected: &[bool]) -> Vec<usize> {
    let len = sequence.len();
    let mut slots: Vec<Option<usize>> = vec![None; len];
    let mut bound = 0;
    for (position, &block) in sequence.iter().enumerate() {
        if selected[block] {
            let target = position.min(position.saturating_sub(1).max(bound));
            slots[target] = Some(block);
            bound = target + 1;
        }
    }
    fill_slots(slots, sequence, selected)
}

/// 把没选中的块按原先后次序填进空位。
fn fill_slots(slots: Vec<Option<usize>>, sequence: &[usize], selected: &[bool]) -> Vec<usize> {
    let mut rest = sequence.iter().copied().filter(|&block| !selected[block]);
    slots
        .into_iter()
        .map(|slot| slot.unwrap_or_else(|| rest.next().expect("空位正好留给没选中的块")))
        .collect()
}

/// 按块的新次序还原整页顺序。没选中的元素留在原地（彼此相对顺序不变）；选中的块整块放到
/// 它下方那块（向上）的上面、或上方那块（向下）的下面——那一块是组合时放在它最高 / 最低成员的
/// 外侧，也就是整组跨过整个组合。`sequence` 自下而上；`selected_element` 标出属于选中块的元素。
fn place_blocks(
    elements: &[Element],
    blocks: &[ZBlock],
    sequence: &[usize],
    selected_element: &[bool],
    upward: bool,
) -> Vec<Element> {
    // 没选中的元素只被选中的块「挤开」：下标为 index 的元素前面有 `before[index]` 个没选中的元素，
    // 它在结果里的位置 = before[index] + 此刻已经插在它前面的选中成员数。向上是自下而上插的，
    // 插进去的成员全在它前面；向下是自上而下插的，插进去的成员全在它后面、不占它的位置
    let mut before: Vec<usize> = Vec::with_capacity(elements.len());
    let mut kept = 0;
    for is_selected in selected_element {
        before.push(kept);
        if !is_selected {
            kept += 1;
        }
    }
    let mut out: Vec<Element> = elements
        .iter()
        .zip(selected_element)
        .filter(|(_, is_selected)| !**is_selected)
        .map(|(element, _)| element.clone())
        .collect();
    let mut inserted = 0;
    // 下一个选中块插在结果的下标 cursor 后面（向上）或前面（向下）；`None` 是序列的一端
    let mut cursor: Option<usize> = None;
    let visit: Vec<&usize> = if upward {
        sequence.iter().collect()
    } else {
        sequence.iter().rev().collect()
    };
    for &block in visit {
        let members = &blocks[block].members;
        if !selected_element[members[0]] {
            let edge = if upward {
                members[members.len() - 1]
            } else {
                members[0]
            };
            cursor = Some(before[edge] + if upward { inserted } else { 0 });
        } else if upward {
            let at = cursor.map_or(0, |cursor| cursor + 1);
            for (offset, &index) in members.iter().enumerate() {
                out.insert(at + offset, elements[index].clone());
            }
            cursor = Some(at + members.len() - 1);
            inserted += members.len();
        } else {
            let mut at = cursor.unwrap_or(out.len());
            for &index in members {
                out.insert(at, elements[index].clone());
                at += 1;
            }
            cursor = Some(at - members.len());
            inserted += members.len();
        }
    }
    out
}

/// 新增页面（插到给定下标，缺省追加到末尾）。
pub fn insert_page(doc: &Document, page: Page, index: Option<usize>) -> ChangeSet {
    ChangeSet {
        page_id: None,
        elements: Vec::new(),
        pages: vec![PageChange {
            id: page.id.clone(),
            before: None,
            after: Some(page),
            before_index: None,
            after_index: Some(index.unwrap_or(doc.pages.len())),
        }],
    }
}

/// 删除页面（连同页内全部元素）。拒绝删除最后一页——文档至少要有一页。
pub fn delete_page(doc: &Document, page_id: &str) -> AppResult<ChangeSet> {
    let index = doc
        .pages
        .iter()
        .position(|page| page.id == page_id)
        .ok_or_else(|| AppError::NotFound(format!("页面 {page_id} 不存在")))?;
    if doc.pages.len() == 1 {
        return Err(AppError::InvalidInput(
            "文档至少保留一页，不能删除最后一页".to_string(),
        ));
    }
    Ok(ChangeSet {
        page_id: None,
        elements: Vec::new(),
        pages: vec![PageChange {
            id: page_id.to_string(),
            before: Some(doc.pages[index].clone()),
            after: None,
            before_index: Some(index),
            after_index: None,
        }],
    })
}

/// 页面自身的修改（重命名 / 改尺寸）：按 id 定位当前页面，产出「同位置替换」的变更。
pub fn update_page(doc: &Document, after: Page) -> AppResult<ChangeSet> {
    let index = doc
        .pages
        .iter()
        .position(|page| page.id == after.id)
        .ok_or_else(|| AppError::NotFound(format!("页面 {} 不存在", after.id)))?;
    Ok(ChangeSet {
        page_id: None,
        elements: Vec::new(),
        pages: vec![PageChange {
            id: after.id.clone(),
            before: Some(doc.pages[index].clone()),
            after: Some(after),
            before_index: Some(index),
            after_index: Some(index),
        }],
    })
}

/// 重命名页面。
pub fn rename_page(doc: &Document, page_id: &str, name: &str) -> AppResult<ChangeSet> {
    let page = page_of(doc, page_id)?;
    let after = Page {
        name: name.to_string(),
        ..page.clone()
    };
    update_page(doc, after)
}

/// 「页面适应到绘图」与「自动扩展」在内容四周留出的边距（pt）。
pub const CONTENT_MARGIN: f64 = 20.0;

/// 页面上全部内容的呈现外接框（连接线按路线算）；空页返回 `None`。
/// 隐藏的层里的东西不算（它们不参与页面自动扩展与「适应到绘图」）。
pub fn content_bounds(page: &Page) -> Option<Bounds> {
    let routes = super::render::RouteIndex::build(page);
    let mut bounds: Option<Bounds> = None;
    for element in page
        .elements
        .iter()
        .filter(|e| super::groups::visible(page, e))
    {
        if super::groups::hidden_by_collapse(page, element) {
            continue;
        }
        let next = if let Some(box_) = super::groups::placeholder_box(page, element) {
            box_
        } else {
            element_bounds(&super::render::indexed_base(page, element, routes.as_ref()))
        };
        bounds = Some(match bounds {
            Some(current) => current.union(next),
            None => next,
        });
    }
    bounds
}

/// 页面适应到绘图：页面缩放到刚好装下全部内容（四周留 [`CONTENT_MARGIN`]），内容平移到
/// 页面的左上角。空页返回 `None`。
pub fn fit_page_to_content(page: &Page) -> Option<Page> {
    let content = content_bounds(page)?;
    let mut after = page.clone();
    translate_page_content(
        &mut after,
        CONTENT_MARGIN - content.min_x,
        CONTENT_MARGIN - content.min_y,
    );
    after.size = PageSize {
        width: (content.width() + 2.0 * CONTENT_MARGIN).max(100.0).round(),
        height: (content.height() + 2.0 * CONTENT_MARGIN).max(100.0).round(),
    };
    Some(after)
}

/// 自动扩展：页面开了「自动扩展」时，内容伸出页面就把页面撑大（只变大）。页面原点固定在
/// 左上角，往左 / 往上伸出的部分只能靠把内容整体挪回页面里来容纳（挪到离边
/// [`CONTENT_MARGIN`]）。内容还在页面里时不动它——只是离边近不是伸出去。不需要扩展返回 `None`。
pub fn expand_page_to_content(page: &Page) -> Option<Page> {
    if !page.auto_expand {
        return None;
    }
    let bounds = expansion_bounds(page, content_bounds(page)?)?;
    let mut after = page.clone();
    let shift = Point::new(-bounds.min_x, -bounds.min_y);
    if shift != Point::ZERO {
        translate_page_content(&mut after, shift.x, shift.y);
    }
    after.expansion_offset = Some(page.expansion_offset.unwrap_or(Point::ZERO).add(shift));
    after.size = PageSize {
        width: bounds.width(),
        height: bounds.height(),
    };
    Some(after)
}

/// 起手坐标系中的新纸面。边缘仍在纸内时不加边距，左上扩展也保留原来的右下边界。
pub fn expansion_bounds(page: &Page, content: Bounds) -> Option<Bounds> {
    let axis = |lo: f64, hi: f64, size: f64| {
        let start = if lo < 0. { lo - CONTENT_MARGIN } else { 0. };
        let end = if hi > size { hi + CONTENT_MARGIN } else { size };
        if start == 0. && end == size {
            (0., size)
        } else {
            (start, start + (end - start).ceil())
        }
    };
    let (min_x, max_x) = axis(content.min_x, content.max_x, page.size.width);
    let (min_y, max_y) = axis(content.min_y, content.max_y, page.size.height);
    (page.auto_expand
        && (min_x < 0. || min_y < 0. || max_x > page.size.width || max_y > page.size.height))
        .then_some(Bounds {
            min_x,
            min_y,
            max_x,
            max_y,
        })
}

fn translate_page_content(page: &mut Page, dx: f64, dy: f64) {
    for element in &mut page.elements {
        *element = translate_element(element, dx, dy);
    }
    for guide in page.ruler_guides.iter_mut().flatten() {
        guide.at += match guide.axis {
            super::snap::Axis::X => dx,
            super::snap::Axis::Y => dy,
        };
    }
}

/// 开关页面的「自动扩展」。
pub fn set_page_auto_expand(doc: &Document, page_id: &str, enabled: bool) -> AppResult<ChangeSet> {
    let page = page_of(doc, page_id)?;
    let after = Page {
        auto_expand: enabled,
        ..page.clone()
    };
    update_page(doc, after)
}

/// 文档内链接使用稳定 id。复制或导入后只迁移副本范围内的目标，其他页面保持原指向。
pub(super) fn remap_links(
    page: &mut Page,
    pages: &HashMap<String, String>,
    shapes: &HashMap<String, HashMap<String, String>>,
) {
    fn remap(
        url: &mut String,
        pages: &HashMap<String, String>,
        shapes: &HashMap<String, HashMap<String, String>>,
    ) {
        let Some(target) = url.strip_prefix("#draw?page=") else {
            return;
        };
        let mut parts = target.split('&');
        let Some(old) = parts.next() else { return };
        let Some(new) = pages.get(old) else { return };
        let mut out = format!("#draw?page={new}");
        for arg in parts {
            out.push('&');
            if let Some(id) = arg
                .strip_prefix("shape=")
                .and_then(|id| shapes.get(old)?.get(id))
            {
                out.push_str("shape=");
                out.push_str(id);
            } else {
                out.push_str(arg);
            }
        }
        *url = out;
    }
    for element in &mut page.elements {
        if let Some(link) = &mut super::protection::base_mut(element).link {
            remap(&mut link.url, pages, shapes);
            for entry in link.links.iter_mut().flatten() {
                remap(&mut entry.url, pages, shapes);
            }
        }
    }
}

pub(super) fn cloned_ids(before: &[Element], after: &[Element]) -> HashMap<String, String> {
    before
        .iter()
        .zip(after)
        .map(|(a, b)| (a.base().id.clone(), b.base().id.clone()))
        .collect()
}

/// 复制页面：克隆 `page`（新的页面 id，名字由调用方定），页内元素原位克隆并重编 id——
/// 钉在页内元素上的连接线仍钉在副本上，成组的元素整组换成新的组 id（见 [`clone_elements`]）。
/// 副本插到下标 `index`。
pub fn duplicate_page(doc: &Document, page: &Page, name: &str, index: usize) -> ChangeSet {
    let (elements, groups) = clone_page_elements_mapped(page);
    let mut copy = Page {
        id: new_id(),
        name: name.to_string(),
        elements,
        ..page.clone()
    };
    let page_shapes = cloned_ids(&page.elements, &copy.elements);
    let pages = HashMap::from([(page.id.clone(), copy.id.clone())]);
    let shapes = HashMap::from([(page.id.clone(), page_shapes.clone())]);
    remap_links(&mut copy, &pages, &shapes);
    remap_page_ids(&mut copy, Some(&page_shapes), Some(&groups), None);
    insert_page(doc, copy, Some(index))
}

/// 复制 / 重编号后改引用了其他 id 的页面级数据：折叠组、钻取子组登记、动画分步、元素链接里的动作。
/// 目标已经不在映射里的条目直接丢掉（忽略、不报错）。
pub(super) fn remap_page_ids(
    page: &mut Page,
    shapes: Option<&HashMap<String, String>>,
    groups: Option<&HashMap<String, String>>,
    layers: Option<&HashMap<String, String>>,
) {
    if let Some(groups) = groups {
        page.collapsed_groups.retain_mut(|entry| {
            let Some(id) = groups.get(&entry.group_id) else {
                return false;
            };
            entry.group_id = id.clone();
            true
        });
        // 钻取子组：组与父组都换成副本的新组 id，任一映射不到就丢
        page.nested_groups.retain_mut(|entry| {
            let (Some(group), Some(parent)) = (groups.get(&entry.group), groups.get(&entry.parent))
            else {
                return false;
            };
            entry.group = group.clone();
            entry.parent = parent.clone();
            true
        });
    }
    if let Some(shapes) = shapes {
        for step in &mut page.steps {
            step.ids.retain(|id| shapes.contains_key(id));
            for id in &mut step.ids {
                if let Some(new) = shapes.get(id) {
                    *id = new.clone();
                }
            }
        }
        page.steps.retain(|step| !step.ids.is_empty());
    }
    for element in &mut page.elements {
        let Some(link) = &mut crate::engine::protection::base_mut(element).link else {
            continue;
        };
        let Some(actions) = &mut link.actions else {
            continue;
        };
        actions.retain_mut(|action| match action {
            super::model::LinkAction::ShowLayer { layer, .. } => {
                if let Some(layers) = layers {
                    let Some(id) = layers.get(layer.as_str()) else {
                        return false;
                    };
                    *layer = id.clone();
                }
                true
            }
            super::model::LinkAction::CollapseGroup { group, .. } => {
                if let Some(groups) = groups {
                    let Some(id) = groups.get(group.as_str()) else {
                        return false;
                    };
                    *group = id.clone();
                }
                true
            }
        });
        if actions.is_empty() {
            link.actions = None;
        }
    }
}

/// 移动页面：把 `page_id` 挪到下标 `to`。写成「从原位置删掉、按新下标插回」两条记录（应用时
/// 先按 id 移除、再按目标下标插回，与元素换 z 序走同一条路径）；这样它在历史里是一次结构变更，
/// 撤销 / 重做之后活动页落在被移动的这一页上。`to` 就是它在结果里的下标；与当前位置相同时是空修改。
pub fn move_page(doc: &Document, page_id: &str, to: usize) -> AppResult<ChangeSet> {
    let index = doc
        .pages
        .iter()
        .position(|page| page.id == page_id)
        .ok_or_else(|| AppError::NotFound(format!("页面 {page_id} 不存在")))?;
    if index == to {
        return Ok(ChangeSet::default());
    }
    let page = doc.pages[index].clone();
    Ok(ChangeSet {
        page_id: None,
        elements: Vec::new(),
        pages: vec![
            PageChange {
                id: page_id.to_string(),
                before: Some(page.clone()),
                after: None,
                before_index: Some(index),
                after_index: None,
            },
            PageChange {
                id: page_id.to_string(),
                before: None,
                after: Some(page),
                before_index: None,
                after_index: Some(to),
            },
        ],
    })
}

/// 一组元素的包围盒中心（文档坐标）：形状 / 文本按呈现外接框算，连接线按两端与拐点算。
/// 剪贴板里的元素不在 `page` 上：钉着的端点按它在 `page` 上解析出来的位置算。
/// 「粘贴到此处」用它把剪贴板内容的中心对到指针位置。空集合返回 `None`。
pub fn elements_center(page: &Page, elements: &[Element]) -> Option<Point> {
    placement_bounds(&page.elements, elements).map(Bounds::center)
}

fn placement_bounds(context: &[Element], elements: &[Element]) -> Option<Bounds> {
    let point_box = |point: Point| Bounds::from_rect(point.x, point.y, 0.0, 0.0);
    elements
        .iter()
        .fold(None, |bounds: Option<Bounds>, element| {
            let next = match element {
                Element::Shape(_) | Element::Text(_) | Element::Image(_) => {
                    element_bounds(element.base())
                }
                Element::Connector(connector) => {
                    let (start, end, _, _) =
                        crate::engine::render::connector_ends(context, connector);
                    [start, end]
                        .into_iter()
                        .chain(
                            connector
                                .waypoints
                                .iter()
                                .chain(&connector.samples)
                                .copied(),
                        )
                        .map(point_box)
                        .reduce(Bounds::union)
                        .expect("两个端点总能构成包围盒")
                }
            };
            Some(bounds.map_or(next, |current| current.union(next)))
        })
}

/// 先重连到副本，再按副本本身的外接框整体落位。不能逐个夹回纸内，否则会挤散组合。
pub(crate) fn clone_for_paste(
    page: &Page,
    elements: &[Element],
    step: f64,
    at: Option<Point>,
) -> Vec<Element> {
    if page.auto_expand && at.is_none() {
        return clone_elements(page, elements, step, step);
    }
    let copies = clone_elements(page, elements, 0., 0.);
    let Some(bounds) = placement_bounds(&copies, &copies) else {
        return copies;
    };
    let requested = at.map_or(Point::new(step, step), |p| p.sub(bounds.center()));
    let axis = |lo: f64, hi: f64, limit: f64, value: f64| {
        let (min, max) = (-lo, limit - hi);
        if page.auto_expand {
            return value;
        }
        // 超过纸张的旧内容保持尺寸，优先让纸面落在选区范围内。
        if min > max {
            return value.clamp(max, min);
        }
        if at.is_none() && value > max && -value >= min {
            return -value;
        }
        value.clamp(min, max)
    };
    let mut offset = Point::new(
        axis(bounds.min_x, bounds.max_x, page.size.width, requested.x),
        axis(bounds.min_y, bounds.max_y, page.size.height, requested.y),
    );
    // 在右下角连续再制时，下一次正向错开可能恰好回到原件。优先换一个空方向。
    if !page.auto_expand && at.is_none() {
        if let Some(anchor) = copies.iter().find(|e| !matches!(e, Element::Connector(_))) {
            let occupied = |delta: Point| {
                page.elements.iter().any(|e| {
                    let a = anchor.base();
                    let b = e.base();
                    !matches!(e, Element::Connector(_))
                        && a.width == b.width
                        && a.height == b.height
                        && (a.x + delta.x - b.x).abs() < 1e-6
                        && (a.y + delta.y - b.y).abs() < 1e-6
                })
            };
            let paper = Bounds::from_rect(0., 0., page.size.width, page.size.height);
            if occupied(offset) {
                if let Some(next) = [
                    (-step, -step),
                    (step, -step),
                    (-step, step),
                    (step, 0.),
                    (-step, 0.),
                    (0., step),
                    (0., -step),
                ]
                .into_iter()
                .map(|(x, y)| Point::new(x, y))
                .find(|&d| paper.contains(bounds.translate(d)) && !occupied(d))
                {
                    offset = next;
                }
            }
        }
    }
    copies
        .iter()
        .map(|e| translate_element(e, offset.x, offset.y))
        .collect()
}

/// 修改页面尺寸。
pub fn set_page_size(doc: &Document, page_id: &str, size: PageSize) -> AppResult<ChangeSet> {
    let page = page_of(doc, page_id)?;
    let after = Page {
        size,
        ..page.clone()
    };
    update_page(doc, after)
}

/// 对齐方向：对齐到选择集共同包围盒的某条边或中线。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/Alignment.ts")]
pub enum Alignment {
    Left,
    Center,
    Right,
    Top,
    Middle,
    Bottom,
}

/// 排列的「单元」：没成组的元素自成一个；成组的元素整组一个——外接框取全体成员的，整组一起动。
/// 对齐、分布都按单元进行，组合内部的布局不会被排乱。
#[derive(Debug, Clone, PartialEq)]
pub struct ArrangeUnit {
    /// 单元里的成员（页面顺序）。
    pub ids: Vec<String>,
    /// 成员呈现外接框的并集（旋转后的包围盒；连接线按路线）。
    pub bounds: Bounds,
}

/// 把 `ids` 归并成排列单元，按单元第一个成员在页面上的先后排列。同一个组的成员归到同一个单元：
/// 命令层传进来的选择集已经扩成整组，所以一个组合就是一个单元；只给部分成员时单元就只含这几个
///（比如锁定的成员被命令层滤掉之后）。`ids` 里有页面上没有的元素报 `not_found`。
pub fn arrange_units(page: &Page, ids: &[&str]) -> AppResult<Vec<ArrangeUnit>> {
    let on_page: HashSet<&str> = page
        .elements
        .iter()
        .map(|element| element.base().id.as_str())
        .collect();
    for id in ids {
        if !on_page.contains(id) {
            return Err(AppError::NotFound(format!("元素 {id} 不存在")));
        }
    }
    let wanted: HashSet<&str> = ids.iter().copied().collect();
    let bases: Vec<_> = page
        .elements
        .iter()
        .filter(|e| wanted.contains(e.base().id.as_str()))
        .map(|e| crate::engine::render::presented_base(page, e))
        .collect();
    Ok(presented_units(&bases))
}

fn presented_units(bases: &[ElementBase]) -> Vec<ArrangeUnit> {
    let mut slot_of: HashMap<(&str, bool), usize> = HashMap::new();
    let mut units: Vec<ArrangeUnit> = Vec::new();
    for base in bases {
        let grouped = base.group_id.is_some();
        // 组按组 id 认，独立元素按自己的 id 认（第二项区分两者，重名也不会撞）
        let key = (
            base.group_id.as_deref().unwrap_or(base.id.as_str()),
            grouped,
        );
        let bounds = element_bounds(base);
        let slot = *slot_of.entry(key).or_insert_with(|| {
            units.push(ArrangeUnit {
                ids: Vec::new(),
                bounds,
            });
            units.len() - 1
        });
        let unit = &mut units[slot];
        if !unit.ids.is_empty() {
            unit.bounds = unit.bounds.union(bounds);
        }
        unit.ids.push(base.id.clone());
    }
    units
}

fn axis_range(bounds: Bounds, axis: DistributeAxis) -> (f64, f64) {
    match axis {
        DistributeAxis::Horizontal => (bounds.min_x, bounds.max_x),
        DistributeAxis::Vertical => (bounds.min_y, bounds.max_y),
    }
}

pub fn translation_units(page: &Page, ids: &[&str]) -> AppResult<Vec<ArrangeUnit>> {
    Ok(super::containers::translation_units(
        page,
        arrange_units(page, ids)?,
    ))
}

pub fn selection_gaps(
    page: &Page,
    bases: &[ElementBase],
) -> (Option<f64>, Option<f64>, Option<u32>) {
    if bases.len() < 2 {
        return (None, None, None);
    }
    let raw = presented_units(bases);
    let count = raw.len();
    let units = if bases.iter().any(|b| b.container_id.is_some()) {
        super::containers::translation_units(page, raw)
    } else {
        raw
    };
    let gap = |axis| {
        let mut ranges: Vec<_> = units.iter().map(|u| axis_range(u.bounds, axis)).collect();
        ranges.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut gaps = ranges.windows(2).map(|r| r[1].0 - r[0].1);
        let first = gaps.next()?;
        gaps.all(|value| (value - first).abs() < 1e-6)
            .then_some(first)
    };
    (
        gap(DistributeAxis::Horizontal),
        gap(DistributeAxis::Vertical),
        (count != units.len()).then_some(units.len() as u32),
    )
}

/// 固定最左或最上单元。相同坐标按页面顺序，不改变组内相对位置。
pub fn set_gap(
    page: &Page,
    ids: &[&str],
    axis: DistributeAxis,
    mut gap: f64,
    frame: Option<Bounds>,
) -> AppResult<ChangeSet> {
    if !gap.is_finite() || gap.abs() > MAX_ELEMENT_SIZE {
        return Err(AppError::InvalidInput("间距超出范围".into()));
    }
    let mut units = translation_units(page, ids)?;
    units.sort_by(|a, b| {
        axis_range(a.bounds, axis)
            .0
            .total_cmp(&axis_range(b.bounds, axis).0)
    });
    if let Some(frame) = frame {
        // 第 i 个单元的起点是前面各单元紧排后的末端 + i × 间距。
        // 求所有单元都可用的间距，不能单独把末项截在纸边，破坏等距。
        let (lo, hi) = axis_range(frame, axis);
        let (mut min, mut max) = (gap.min(0.0), gap.max(0.0));
        let mut cursor = 0.0;
        for (i, unit) in units.iter().enumerate() {
            let (start, end) = axis_range(unit.bounds, axis);
            let size = end - start;
            if size > hi - lo + 1e-8 {
                return Ok(ChangeSet::default());
            }
            if i == 0 {
                cursor = end;
            } else {
                // 旧图已越界时允许退回。负间距可以重叠，但不颠倒排列顺序。
                min = min.max((lo.min(start) - cursor) / i as f64);
                max = max.min((hi.max(end) - cursor - size) / i as f64);
                cursor += size;
            }
            if i + 1 < units.len() {
                min = min.max(-size);
            }
        }
        if min > max {
            return Ok(ChangeSet::default());
        }
        gap = gap.clamp(min, max);
    }
    let mut deltas = Vec::new();
    if let Some(first) = units.first() {
        let mut cursor = axis_range(first.bounds, axis).1;
        for (i, unit) in units.iter().enumerate().skip(1) {
            let (start, end) = axis_range(unit.bounds, axis);
            let delta = cursor + gap - start;
            if delta.abs() > 1e-8 {
                deltas.push((i, delta));
            }
            cursor = end + delta;
        }
    }
    move_along(page, &units, axis, &deltas)
}

/// 把一组元素对齐到它们共同包围盒的目标线。组合按整组算一个单元（见 [`arrange_units`]），
/// 成员一起平移；按呈现几何（旋转后的包围盒、连接线的路线）算位移。
pub fn align_elements(page: &Page, ids: &[&str], alignment: Alignment) -> AppResult<ChangeSet> {
    let bounds = translation_units(page, ids)?
        .into_iter()
        .map(|unit| unit.bounds)
        .reduce(Bounds::union)
        .ok_or_else(|| AppError::InvalidInput("对齐需要至少选中一个元素".to_string()))?;
    align_to_bounds(page, ids, alignment, bounds)
}

/// 把 `ids` 里的元素对齐到给定的目标包围盒（比如含锁定元素的整份选择集的包围盒）：
/// 锁定的元素参与「对齐到哪」，但不移动（命令层只把可动的元素传进来；水平位置或垂直位置
/// 被保护清单锁住的元素同理，命令层按对齐的方向滤过）。每个排列单元按自己的外接框算位移，
/// 单元里的成员一起平移——组合内部的布局保持不变。
pub fn align_to_bounds(
    page: &Page,
    ids: &[&str],
    alignment: Alignment,
    bounds: super::geom::Bounds,
) -> AppResult<ChangeSet> {
    let units = translation_units(page, ids)?;
    if units.is_empty() {
        return Err(AppError::InvalidInput(
            "对齐需要至少选中一个元素".to_string(),
        ));
    }
    // 单元比目标框还大时没有完整落在框内的解，避免只移动一部分或触发扩页。
    let horizontal = matches!(
        alignment,
        Alignment::Left | Alignment::Center | Alignment::Right
    );
    if units.iter().any(|unit| {
        if horizontal {
            unit.bounds.width() > bounds.width() + 1e-8
        } else {
            unit.bounds.height() > bounds.height() + 1e-8
        }
    }) {
        return Ok(ChangeSet::default());
    }
    let mut updated = Vec::new();
    for unit in &units {
        let (dx, dy) = alignment_delta(alignment, unit.bounds, bounds);
        if dx.abs() < 1e-8 && dy.abs() < 1e-8 {
            continue;
        }
        for id in &unit.ids {
            if let Some(element) = page
                .elements
                .iter()
                .find(|element| element.base().id == *id)
            {
                updated.push(move_element(element, dx, dy));
            }
        }
    }
    update_elements(page, &updated)
}

/// 让 `from` 的指定边 / 中线落到 `to` 的同一条线上所需的平移。
fn alignment_delta(alignment: Alignment, from: Bounds, to: Bounds) -> (f64, f64) {
    match alignment {
        Alignment::Left => (to.min_x - from.min_x, 0.0),
        Alignment::Center => (to.center().x - from.center().x, 0.0),
        Alignment::Right => (to.max_x - from.max_x, 0.0),
        Alignment::Top => (0.0, to.min_y - from.min_y),
        Alignment::Middle => (0.0, to.center().y - from.center().y),
        Alignment::Bottom => (0.0, to.max_y - from.max_y),
    }
}

/// 等距分布的轴。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/DistributeAxis.ts")]
pub enum DistributeAxis {
    Horizontal,
    Vertical,
}

/// 等距分布的基准线：按单元的开始边（横向是左边、纵向是上边）、中线或结束边等距。
/// 省略时是「等间隙」——单元之间留出的空隙一样宽（见 [`distribute_with`]）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/DistributeBasis.ts")]
pub enum DistributeBasis {
    Start,
    Center,
    End,
}

/// 「调整为一样」的项：宽高、只宽、只高、角度。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/SameWhat.ts")]
pub enum SameWhat {
    Size,
    Width,
    Height,
    Angle,
}

/// 等距分布（单元之间等间隙）：把选择集归并成排列单元（组合算一个，见 [`arrange_units`]），按当前
/// 外接框排序，两端不动，中间单元按「等间隙」铺开，单元里的成员一起平移。
/// 总空间不足、间隙算出来是负的（元素本来就在重叠）时改成「中心点等距」：两端的中心不动，
/// 中间单元的中心均匀排开。至少需要三个单元（两个没有「中间」可言）。位置被保护清单锁住的
/// 元素由命令层按分布的轴滤掉。
pub fn distribute_elements(
    page: &Page,
    ids: &[&str],
    axis: DistributeAxis,
) -> AppResult<ChangeSet> {
    distribute_with(page, ids, axis, None, None)
}

/// 等距分布（完整版）：
/// - `basis` 为 `None` 是等间隙（见 [`distribute_elements`]）；给了就按那条基准线等距——
///   两端单元的基准线不动，中间单元的基准线均匀排开（元素宽度不一时与等间隙的结果不同）；
/// - `span` 是沿轴的范围 `(起, 止)`：给了就在这个范围里铺开（相对页面分布），第一个单元贴着
///   起点、最后一个贴着终点；`None` 是两端不动。
///
/// 两端对不上（`起` 不小于 `止`）时报 `invalid_input`。
pub fn distribute_with(
    page: &Page,
    ids: &[&str],
    axis: DistributeAxis,
    basis: Option<DistributeBasis>,
    span: Option<(f64, f64)>,
) -> AppResult<ChangeSet> {
    let units = translation_units(page, ids)?;
    if units.len() < 3 {
        return Err(AppError::InvalidInput(
            "等距分布需要至少选中三个元素（组合算一个）".to_string(),
        ));
    }
    if let Some((from, to)) = span {
        if !from.is_finite() || !to.is_finite() || to <= from {
            return Err(AppError::InvalidInput(
                "分布范围的终点必须在起点之后".to_string(),
            ));
        }
    }
    // （单元下标, 起点, 占的长度, 中心），按起点自小到大
    let along = |bounds: Bounds| match axis {
        DistributeAxis::Horizontal => (bounds.min_x, bounds.width(), bounds.center().x),
        DistributeAxis::Vertical => (bounds.min_y, bounds.height(), bounds.center().y),
    };
    // 按基准线等距时的「基准线」位置
    let line = |start: f64, extent: f64, center: f64| match basis {
        None | Some(DistributeBasis::Start) => start,
        Some(DistributeBasis::Center) => center,
        Some(DistributeBasis::End) => start + extent,
    };
    let mut sorted: Vec<(usize, f64, f64, f64)> = units
        .iter()
        .enumerate()
        .map(|(index, unit)| {
            let (start, extent, center) = along(unit.bounds);
            (index, start, extent, center)
        })
        .collect();
    // 等间隙按起点排；按基准线等距按那条线排
    sorted.sort_by(|a, b| {
        let (x, y) = if basis.is_none() {
            (a.1, b.1)
        } else {
            (line(a.1, a.2, a.3), line(b.1, b.2, b.3))
        };
        x.partial_cmp(&y)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(std::cmp::Ord::cmp(&a.0, &b.0))
    });

    let count = sorted.len();
    let entry = |index: usize| sorted[index];
    let total: f64 = sorted.iter().map(|entry| entry.2).sum();
    if span.is_some_and(|(from, to)| sorted.iter().any(|item| item.2 > to - from + 1e-8)) {
        return Ok(ChangeSet::default());
    }
    // 每个单元沿轴的位移
    let deltas: Vec<(usize, f64)> = match (basis, span) {
        // 等间隙、两端不动：间隙为负（本来就在重叠）时退化成中心点等距
        (None, None) => {
            let (first, last) = (entry(0), entry(count - 1));
            let span_len = (last.1 + last.2) - first.1;
            let gap = (span_len - total) / (count - 1) as f64;
            let mut cursor = first.1;
            sorted
                .iter()
                .enumerate()
                .map(|(position, &(unit, start, extent, center))| {
                    let delta = if position == 0 || position + 1 == count {
                        // 两端不动（不算浮点误差，免得给两端的元素记一笔看不见的修改）
                        0.0
                    } else if gap >= 0.0 {
                        cursor - start
                    } else {
                        first.3 + (last.3 - first.3) * position as f64 / (count - 1) as f64 - center
                    };
                    cursor += extent + gap;
                    (unit, delta)
                })
                .collect()
        }
        // 在给定范围里等间隙铺开：第一个单元贴着起点，最后一个贴着终点
        (None, Some((from, to))) => {
            let gap = ((to - from) - total) / (count - 1) as f64;
            let mut cursor = from;
            sorted
                .iter()
                .map(|&(unit, start, extent, _)| {
                    let delta = cursor - start;
                    cursor += extent + gap;
                    (unit, delta)
                })
                .collect()
        }
        // 按基准线等距：两端的基准线（或范围的起止）之间均匀排开
        (Some(_), span) => {
            let (first, last) = (entry(0), entry(count - 1));
            // 对齐首尾的外缘，不能把末项的左边或中心直接放到框的右边。
            let from = span.map_or(line(first.1, first.2, first.3), |(from, _)| {
                line(from, first.2, from + first.2 / 2.0)
            });
            let to = span.map_or(line(last.1, last.2, last.3), |(_, to)| {
                line(to - last.2, last.2, to - last.2 / 2.0)
            });
            sorted
                .iter()
                .enumerate()
                .map(|(position, &(unit, start, extent, center))| {
                    (
                        unit,
                        from + (to - from) * position as f64 / (count - 1) as f64
                            - line(start, extent, center),
                    )
                })
                .collect()
        }
    };
    let (from, to) = span.unwrap_or_else(|| {
        sorted.iter().fold(
            (f64::INFINITY, f64::NEG_INFINITY),
            |(lo, hi), &(_, start, extent, _)| (lo.min(start), hi.max(start + extent)),
        )
    });
    // 中间有特宽图形或负间隙时，首尾能放下不代表中间也能放下。
    if sorted
        .iter()
        .zip(&deltas)
        .any(|((_, start, extent, _), (_, delta))| {
            start + delta < from - 1e-8 || start + delta + extent > to + 1e-8
        })
    {
        // 选区分布须固定两端。等距位置唯一，越框时不能挪动参照项来凑。
        if span.is_none() {
            return Ok(ChangeSet::default());
        }
        // 相对页面才允许移动两端，在能容纳最宽单元的范围内等距展开各基准线。
        let max = sorted.iter().map(|item| item.2).fold(0.0, f64::max);
        let offset = |extent: f64| match basis {
            Some(DistributeBasis::Start) => 0.0,
            Some(DistributeBasis::End) => extent,
            _ => extent / 2.0,
        };
        let step = (to - from - max) / (count - 1) as f64;
        let safe: Vec<_> = sorted
            .iter()
            .enumerate()
            .map(|(i, &(unit, start, extent, _))| {
                (
                    unit,
                    from + offset(max) + step * i as f64 - offset(extent) - start,
                )
            })
            .collect();
        return move_along(page, &units, axis, &safe);
    }
    move_along(page, &units, axis, &deltas)
}

fn move_along(
    page: &Page,
    units: &[ArrangeUnit],
    axis: DistributeAxis,
    deltas: &[(usize, f64)],
) -> AppResult<ChangeSet> {
    let mut updated = Vec::new();
    for &(unit, delta) in deltas {
        let (dx, dy) = match axis {
            DistributeAxis::Horizontal => (delta, 0.0),
            DistributeAxis::Vertical => (0.0, delta),
        };
        if delta.abs() < 1e-8 {
            continue;
        }
        for id in &units[unit].ids {
            if let Some(element) = page
                .elements
                .iter()
                .find(|element| element.base().id == *id)
            {
                updated.push(move_element(element, dx, dy));
            }
        }
    }
    update_elements(page, &updated)
}

/// 元素宽高的下限与上限（pt）：与「大小」弹层的输入范围、页面尺寸上限一致。
pub const MIN_ELEMENT_SIZE: f64 = 1.0;
pub const MAX_ELEMENT_SIZE: f64 = 20_000.0;

/// 把元素的宽高直接设成 `new_w × new_h`（就地改 `base`，至少 1pt）：没旋转的保持左上角不动；
/// 旋转过的保持中心不动（左上角会跳）。不是有限数字时不改，返回假。
fn apply_size(base: &mut ElementBase, new_w: f64, new_h: f64) -> bool {
    if !new_w.is_finite() || !new_h.is_finite() {
        return false;
    }
    let (new_w, new_h) = (
        new_w.clamp(MIN_ELEMENT_SIZE, MAX_ELEMENT_SIZE),
        new_h.clamp(MIN_ELEMENT_SIZE, MAX_ELEMENT_SIZE),
    );
    if base.rotation % 360.0 != 0.0 {
        let center = element_center(base);
        base.x = center.x - new_w / 2.0;
        base.y = center.y - new_h / 2.0;
    }
    base.width = new_w;
    base.height = new_h;
    true
}

/// 改一个元素的宽高（就地改 `base`）：
/// - 两个维度都给：各用各的；`keep_ratio` 为真时以宽度为基准，高度按这个元素原来的比例算；
/// - 只给一个维度：锁定比例时推算另一维，否则另一维不变；
/// - 都没给：不动。
///
/// 锚点见 [`apply_size`]。返回有没有改。
///
/// 遵守元素的保护清单（见 `engine::protection`）：锁了宽 / 高，那一维保持原样、另一维照常；
/// 只给了锁着的那一维时什么都不动（另一维是它带出来的比例）；锁了纵横比等同于 `keep_ratio`；
/// 纵横比锁着而某一维也锁着时不动，返回假。
pub fn set_element_size(
    base: &mut ElementBase,
    width: Option<f64>,
    height: Option<f64>,
    keep_ratio: bool,
) -> bool {
    let (lock_w, lock_h) = (
        base.protects(ProtectionAspect::Width),
        base.protects(ProtectionAspect::Height),
    );
    let keep_ratio = keep_ratio || base.protects(ProtectionAspect::Aspect);
    if (lock_w && lock_h) || (keep_ratio && (lock_w || lock_h)) {
        return false;
    }
    // 只给了锁着的那一维：什么都不动（另一维是它带出来的比例，不该跟着变）
    if (width.is_some() && height.is_none() && lock_w)
        || (height.is_some() && width.is_none() && lock_h)
    {
        return false;
    }
    if width.is_none() && height.is_none() {
        return false;
    }
    if keep_ratio {
        // 先约束共同倍率，不能分别截断宽高，否则长边或短边触限就会变形。
        if base.width <= 0. || base.height <= 0. {
            return false;
        }
        let min = MIN_ELEMENT_SIZE / base.width.min(base.height);
        let max = MAX_ELEMENT_SIZE / base.width.max(base.height);
        if min > max {
            return false;
        }
        let scale = match width {
            Some(w) => w / base.width,
            None => height.unwrap_or(base.height) / base.height,
        }
        .clamp(min, max);
        return apply_size(base, base.width * scale, base.height * scale);
    }
    let new_w = if lock_w {
        base.width
    } else {
        width.unwrap_or(base.width)
    };
    let new_h = if lock_h {
        base.height
    } else {
        height.unwrap_or(base.height)
    };
    apply_size(base, new_w, new_h)
}

/// 设置大小：`ids` 里的形状 / 文本按 [`set_element_size`] 改宽高（连接线跳过）。尺寸怎么算、
/// 保护清单怎么拦见那里的规则；两个维度都没给时空变更。
pub fn resize_elements(
    page: &Page,
    ids: &[&str],
    width: Option<f64>,
    height: Option<f64>,
    keep_ratio: Option<bool>,
) -> AppResult<ChangeSet> {
    if width.is_none() && height.is_none() {
        return Ok(ChangeSet::default());
    }
    for value in [width, height].into_iter().flatten() {
        if !value.is_finite() {
            return Err(AppError::InvalidInput("宽高必须是有限数字".to_string()));
        }
    }
    let single = width.is_none() || height.is_none();
    let updated = super::table::transform_boxes(page, ids, None, |base, [mut sx, mut sy]| {
        let (w, h) = (base.width, base.height);
        let linked = keep_ratio.unwrap_or(single) || base.protects(ProtectionAspect::Aspect);
        if linked {
            sx = sx.max(sy);
            sy = sx;
        }
        let width = width.map(|v| v.max(w * sx));
        let height = height.map(|v| v.max(h * sy));
        if !set_element_size(base, width, height, linked) {
            return false;
        }
        // 旧请求和双轴指定尺寸保留原锚点。旋转图形已由 apply_size 保持中心。
        if single && keep_ratio.is_some() && base.rotation % 360.0 == 0.0 {
            base.x += (w - base.width) / 2.;
            base.y += (h - base.height) / 2.;
        }
        true
    });
    update_elements(page, &updated)
}

/// 只计入在该轴上能移动的图形，绕路的连接线不参与位置和边界计算。
struct MovableBounds {
    all: Bounds,
    x: Option<Bounds>,
    y: Option<Bounds>,
}

fn movable_bounds(elements: &[Element], axes: &[[bool; 2]]) -> Option<MovableBounds> {
    bounds_by_axis(
        elements
            .iter()
            .zip(axes)
            .filter(|(element, _)| !matches!(element, Element::Connector(_)))
            .map(|(element, &allowed)| (element_bounds(element.base()), allowed)),
    )
}

/// 每个方向只吸附这一方向能移动的成员。否则锁住的边会在指针经过的位置
/// 产生一条虚假的参考线，还会把另一侧真正可移动的图形拉偏。
pub(crate) fn move_snap_bounds(bases: &[ElementBase], axes: &[[bool; 2]]) -> Option<Bounds> {
    let MovableBounds { all, x, y } =
        bounds_by_axis(bases.iter().map(element_bounds).zip(axes.iter().copied()))?;
    let x = x.unwrap_or(all);
    let y = y.unwrap_or(all);
    Some(Bounds {
        min_x: x.min_x,
        max_x: x.max_x,
        min_y: y.min_y,
        max_y: y.max_y,
    })
}

fn bounds_by_axis(items: impl Iterator<Item = (Bounds, [bool; 2])>) -> Option<MovableBounds> {
    let mut x: Option<Bounds> = None;
    let mut y: Option<Bounds> = None;
    let mut all: Option<Bounds> = None;
    for (b, [horizontal, vertical]) in items {
        all = Some(all.map_or(b, |value| value.union(b)));
        if horizontal {
            x = Some(x.map_or(b, |value| value.union(b)));
        }
        if vertical {
            y = Some(y.map_or(b, |value| value.union(b)));
        }
    }
    Some(MovableBounds { all: all?, x, y })
}

/// 位置输入和回显必须使用同一坐标原点。主图形只锁住一轴时，
/// 那一轴取其余可移动图形的中心，另一轴仍跟随主图形。
pub(crate) fn position_center(
    page: &Page,
    elements: &[Element],
    reference: Option<&Element>,
) -> Option<Point> {
    let primary = reference.map(Element::base);
    let axes = super::containers::selection_axes(page, elements);
    let allowed = primary
        .and_then(|base| elements.iter().position(|e| e.base().id == base.id))
        .map(|i| axes[i])
        .unwrap_or_default();
    let MovableBounds { all, x, y } = movable_bounds(elements, &axes)?;
    let mut center = primary.map(element_center).unwrap_or_else(|| all.center());
    if !allowed[0] {
        if let Some(bounds) = x {
            center.x = bounds.center().x;
        }
    }
    if !allowed[1] {
        if let Some(bounds) = y {
            center.y = bounds.center().y;
        }
    }
    Some(center)
}

pub(super) fn movement_axes(elements: &[Element]) -> Vec<[bool; 2]> {
    let allow_x = unit_permissions(elements, ProtectionAspect::X);
    let allow_y = unit_permissions(elements, ProtectionAspect::Y);
    let mut axes: Vec<_> = (0..elements.len())
        .map(|i| [allow_x(i), allow_y(i)])
        .collect();
    super::containers::constrain_axes(elements, &mut axes);
    axes
}

/// 锁定图形仍是选区的一部分，过滤后只剩连接线也不能擅自脱开端点。
pub(crate) fn selection_has_boxes(page: &Page, ids: &HashSet<&str>) -> bool {
    page.elements
        .iter()
        .any(|e| !matches!(e, Element::Connector(_)) && ids.contains(e.base().id.as_str()))
}

/// 两端都绑定时，手工路线只跟随两端共同参与的变换。
pub(crate) fn bound_nodes(element: &Element) -> Option<(&str, &str)> {
    let Element::Connector(line) = element else {
        return None;
    };
    match (&line.start, &line.end) {
        (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) => {
            Some((a, b))
        }
        _ => None,
    }
}

/// 手工线路的中间点是绝对坐标。两端节点一起变换时，补入没有显式选中的
/// 内部路线。只在算完选区框与锚点后调用，不把跟随的线写回选择集。
pub(crate) fn include_manual_routes(page: &Page, elements: &mut Vec<Element>) -> bool {
    // 单节点也可能有手工自环，纯线选区则没有要带走的图形。
    if elements.iter().all(|e| matches!(e, Element::Connector(_))) {
        return false;
    }
    let ids: HashSet<_> = elements.iter().map(|e| e.base().id.as_str()).collect();
    let extra: Vec<_> = page
        .elements
        .iter()
        .filter(|e| {
            !ids.contains(e.base().id.as_str())
                && manual_route_nodes(page, e)
                    .is_some_and(|(a, b)| ids.contains(a) && ids.contains(b))
        })
        .cloned()
        .collect();
    let added = !extra.is_empty();
    elements.extend(extra);
    added
}

/// 自动布线只由端点重新解析，系统线和其他组内的连线不单独改写。
fn manual_route_nodes<'a>(page: &Page, element: &'a Element) -> Option<(&'a str, &'a str)> {
    let Element::Connector(c) = element else {
        return None;
    };
    if (c.waypoints.is_empty() && c.samples.is_empty())
        || c.lane_divider == Some(true)
        || c.topic_relation == Some(true)
        || c.base.group_id.is_some()
        || c.base.protection.select
        || layers::is_hidden(page, element)
        || layers::is_locked(page, element)
    {
        return None;
    }
    bound_nodes(element)
}

/// 手柄与数值输入共用节点局部坐标。折点常在框外，不能把比例截到 0..1。
pub(crate) fn map_loop_points(
    line: &mut super::model::ConnectorElement,
    before: &ElementBase,
    after: &ElementBase,
) {
    if before == after
        || before.width <= 0.
        || before.height <= 0.
        || (before.rotation != after.rotation && line.base.protects(ProtectionAspect::Rotation))
    {
        return;
    }
    let sx = after.width / before.width;
    let sy = after.height / before.height;
    let flip = super::shapes::Geometry::Builtin(super::model::ShapeKind::Rectangle)
        .flipped(before.flip_h != after.flip_h, before.flip_v != after.flip_v);
    map_connector_points(line, true, |p| {
        let local = super::geom::to_local(before, p);
        let mapped = flip.map(
            after.width,
            after.height,
            Point::new(local.x * sx, local.y * sy),
        );
        super::geom::to_document(after, mapped)
    });
}

/// 排列以节点最后落位为准，包含贴回页边距的修正。两个不同节点只在
/// 同向等量平移时带走中间点。容器等已经处理过的路线不再叠加第二次。
pub(crate) fn follow_arranged_routes(page: &Page, change: &mut ChangeSet) {
    if change.elements.is_empty() {
        return;
    }
    let changed: HashMap<_, _> = change.elements.iter().map(|c| (c.id.as_str(), c)).collect();
    let boxes = |id: &str| {
        let c = changed.get(id)?;
        Some((c.before.as_ref()?.base(), c.after.as_ref()?.base()))
    };
    let translation = |(old, new): (&ElementBase, &ElementBase)| {
        (old.width == new.width
            && old.height == new.height
            && old.rotation == new.rotation
            && old.flip_h == new.flip_h
            && old.flip_v == new.flip_v)
            .then(|| Point::new(new.x - old.x, new.y - old.y))
    };
    let mut extra = Vec::new();
    for (index, e) in page.elements.iter().enumerate() {
        let Some((a, b)) = manual_route_nodes(page, e) else {
            continue;
        };
        if changed.contains_key(e.base().id.as_str()) {
            continue;
        }
        let Some(pair) = boxes(a) else { continue };
        let next = if let Some(delta) = translation(pair) {
            if delta == Point::ZERO
                || boxes(b)
                    .and_then(translation)
                    .is_none_or(|d| d.dist(delta) > 1e-8)
                || (delta.x != 0. && e.base().protects(ProtectionAspect::X))
                || (delta.y != 0. && e.base().protects(ProtectionAspect::Y))
            {
                continue;
            }
            move_element(e, delta.x, delta.y)
        } else if a == b {
            let Element::Connector(mut line) = e.clone() else {
                continue;
            };
            map_loop_points(&mut line, pair.0, pair.1);
            Element::Connector(line)
        } else {
            continue;
        };
        if &next != e {
            extra.push(ElementChange {
                id: e.base().id.clone(),
                before: Some(e.clone()),
                after: Some(next),
                before_index: Some(index),
                after_index: Some(index),
            });
        }
    }
    change.elements.extend(extra);
}

/// 起拖时一次筛出能整体变换的路线。只改变一端时仍由端口解析该端，
/// 另一端和中间的手工折点留在原位。纯线选区和带自由端的路线延续独立编辑。
pub(crate) fn route_filter(
    elements: &[Element],
    participates: &dyn Fn(usize) -> bool,
) -> impl Fn(&Element) -> bool {
    let mut nodes = HashSet::new();
    if elements.iter().any(|e| bound_nodes(e).is_some()) {
        for (i, element) in elements.iter().enumerate() {
            if !matches!(element, Element::Connector(_)) && participates(i) {
                nodes.insert(element.base().id.clone());
            }
        }
    }
    move |element| bound_nodes(element).is_none_or(|(a, b)| nodes.contains(a) && nodes.contains(b))
}

/// 旋转手柄与排列命令使用相同的整组保护和连线范围。判断纯线时要看
/// 完整选区，不能先剔除锁定图形，否则只剩线时会错误转动固定路线。
pub(crate) fn rotation_members(
    elements: &[Element],
    has_boxes: bool,
) -> impl Iterator<Item = &Element> {
    let rotates = unit_permissions(elements, ProtectionAspect::Rotation);
    let follows = route_filter(elements, &rotates);
    elements
        .iter()
        .enumerate()
        .filter(move |(i, e)| rotates(*i) && (!has_boxes || follows(e)))
        .map(|(_, e)| e)
}

/// 拖动、方向键和位置输入共用同一套平移许可。图线混选时，绑定两端的手工
/// 路线只沿两个节点共同移动的轴平移。只有一端被拖动时由端点解析更新该端，
/// 不能把整条线的拐点、控制点或采样点也一起拉走。纯线选择仍允许独立脱开。
pub(crate) fn translation_axes(elements: &[Element]) -> Vec<[bool; 2]> {
    let mut axes = movement_axes(elements);
    if !elements.iter().any(|e| matches!(e, Element::Connector(_))) {
        return axes;
    }
    let nodes: HashMap<_, _> = elements
        .iter()
        .enumerate()
        .filter(|(_, e)| !matches!(e, Element::Connector(_)))
        .map(|(i, e)| (e.base().id.as_str(), axes[i]))
        .collect();
    if nodes.is_empty() {
        return axes;
    }
    for (element, allowed) in elements.iter().zip(&mut axes) {
        let Element::Connector(line) = element else {
            continue;
        };
        let Some((a, b)) = bound_nodes(element) else {
            continue;
        };
        // 自动线完全由节点决定，不更新占位框或增加历史数量。
        if line.waypoints.is_empty() && line.samples.is_empty() {
            *allowed = [false; 2];
            continue;
        }
        for id in [a, b] {
            let node = nodes.get(id).copied().unwrap_or_default();
            allowed[0] &= node[0];
            allowed[1] &= node[1];
        }
    }
    axes
}

/// 返回贴回边界所需的最小平移。放不下或遇到位置保护时保持原状。
pub(crate) fn transform_shift<'a>(
    old: Bounds,
    new: Bounds,
    area: Bounds,
    mut items: impl Iterator<Item = &'a Element>,
) -> Option<Point> {
    let allowed = area.union(old);
    if allowed.contains(new) {
        return Some(Point::ZERO);
    }
    let dx = (allowed.min_x - new.min_x).max(0.) + (allowed.max_x - new.max_x).min(0.);
    let dy = (allowed.min_y - new.min_y).max(0.) + (allowed.max_y - new.max_y).min(0.);
    const EPS: f64 = 1e-8;
    let blocked = new.width() > allowed.width() + EPS
        || new.height() > allowed.height() + EPS
        || items.any(|e| {
            (dx.abs() > EPS && e.base().protects(ProtectionAspect::X))
                || (dy.abs() > EPS && e.base().protects(ProtectionAspect::Y))
        });
    (!blocked).then_some(Point::new(dx, dy))
}

/// 调整宽高、角度时保留请求值，只有越界才平移。整组选区旋转共用一个位移，
/// 单独输入尺寸和角度时每个组（包括整表）独立处理，不挪动其它图形。
pub(crate) fn constrain_transform(change: &mut ChangeSet, area: Bounds, together: bool) {
    let mut units = HashMap::new();
    for entry in &mut change.elements {
        let Some(after) = &entry.after else { continue };
        let base = after.base();
        let key = (!together).then(|| {
            (
                base.group_id.is_some(),
                base.group_id.as_ref().unwrap_or(&base.id).clone(),
            )
        });
        units.entry(key).or_insert_with(Vec::new).push(entry);
    }
    for unit in units.into_values() {
        let bounds = |before: bool| {
            unit.iter()
                .filter_map(|c| {
                    let element = if before {
                        c.before.as_ref()?
                    } else {
                        c.after.as_ref()?
                    };
                    (!matches!(element, Element::Connector(_)))
                        .then(|| element_bounds(element.base()))
                })
                .reduce(Bounds::union)
        };
        let (Some(old), Some(new)) = (bounds(true), bounds(false)) else {
            continue;
        };
        let correction = transform_shift(
            old,
            new,
            area,
            unit.iter().filter_map(|c| c.before.as_ref()),
        );
        if correction == Some(Point::ZERO) {
            continue;
        }
        for entry in unit {
            let Some(Point { x: dx, y: dy }) = correction else {
                entry.after.clone_from(&entry.before);
                continue;
            };
            if let Some(e) = &mut entry.after {
                // 自由端点和手工路线跟随同一位移。自动线只需按绑定的节点重算。
                if bound_nodes(e).is_some()
                    && matches!(e, Element::Connector(c)
                    if c.waypoints.is_empty() && c.samples.is_empty())
                {
                    continue;
                }
                *e = move_element(e, dx, dy);
            }
        }
    }
    change.elements.retain(|c| c.before != c.after);
}

/// 老图中已经越界的对象允许向内退，不能再向外推，也不会因为按下鼠标突然跳位。
pub fn movement_limits(elements: &[Element], area: Bounds) -> Option<Bounds> {
    let MovableBounds { x, y, .. } = movable_bounds(elements, &movement_axes(elements))?;
    Some(Bounds {
        min_x: x.map_or(0., |b| (area.min_x - b.min_x).min(0.)),
        max_x: x.map_or(0., |b| (area.max_x - b.max_x).max(0.)),
        min_y: y.map_or(0., |b| (area.min_y - b.min_y).min(0.)),
        max_y: y.map_or(0., |b| (area.max_y - b.max_y).max(0.)),
    })
}

/// 选中对象的矩形行程和工作表引用的联动约束。手势帧共用起拖时的引用快照。
#[derive(Debug, Clone)]
pub struct MovementLimits {
    bounds: Bounds,
    linked: Option<std::sync::Arc<super::symbol_sheet::LinkedMovement>>,
}

impl MovementLimits {
    pub(crate) fn constrain(delta: Point, limits: Option<&Self>) -> Point {
        let Some(limits) = limits else { return delta };
        let delta = limit_translation(delta, Some(limits.bounds));
        limits
            .linked
            .as_ref()
            .map_or(delta, |links| links.constrain(delta))
    }

    pub(crate) fn preview(&self, anchor: Point, axes: &[[bool; 2]]) -> Option<Bounds> {
        if self.linked.is_some() {
            // 跨图形公式的可达范围未必是矩形，只显示引擎算出的真实位移。
            Some(Bounds::from_rect(anchor.x, anchor.y, 0., 0.))
        } else {
            preview_pointer(anchor, Some(self.bounds), axes)
        }
    }
}

pub(crate) fn page_movement_limits(
    page: &Page,
    elements: &[Element],
    area: Bounds,
) -> Option<MovementLimits> {
    Some(MovementLimits {
        bounds: movement_limits(elements, area)?,
        linked: super::symbol_sheet::LinkedMovement::new(page, elements, area)
            .map(std::sync::Arc::new),
    })
}

/// 即时预览只有一次整体平移。不同对象的可动方向不同时，该轴只显示引擎返回的
/// 真实位置，不能先带动锁定成员再回弹。与最终落点的边界分开，避免限制可动成员。
pub(crate) fn preview_pointer(
    anchor: Point,
    limits: Option<Bounds>,
    axes: &[[bool; 2]],
) -> Option<Bounds> {
    let common_x = axes.iter().all(|a| a[0]);
    let common_y = axes.iter().all(|a| a[1]);
    if common_x && common_y {
        return limits.map(|b| b.translate(anchor));
    }
    // 自动扩页没有页边界。保留另一轴完整的有限坐标范围，以便通过 JSON 传递。
    let mut range = limits.map(|b| b.translate(anchor)).unwrap_or(Bounds {
        min_x: f64::MIN,
        min_y: f64::MIN,
        max_x: f64::MAX,
        max_y: f64::MAX,
    });
    if !common_x {
        range.min_x = anchor.x;
        range.max_x = anchor.x;
    }
    if !common_y {
        range.min_y = anchor.y;
        range.max_y = anchor.y;
    }
    Some(range)
}

pub fn limit_translation(delta: Point, limits: Option<Bounds>) -> Point {
    match limits {
        None => delta,
        Some(b) => Point::new(
            delta.x.clamp(b.min_x, b.max_x),
            delta.y.clamp(b.min_y, b.max_y),
        ),
    }
}

/// 设置位置：将主图形中心、选区中心或包围盒左上角移到页面坐标 `(x, y)`；没给的维度不动
/// （整体平移，成员的相对位置不变）。`ids` 在页面上没有元素时空变更。
///
/// 遵守保护清单（整组操作的口径）：水平 / 垂直位置被锁的单元在那一维不动（位移按全部 `ids`
/// 的包围盒或主图形中心算，见上）。
pub fn position_elements(
    page: &Page,
    ids: &[&str],
    x: Option<f64>,
    y: Option<f64>,
    centered: bool,
    frame: Option<Bounds>,
    reference_center: Option<Point>,
) -> ChangeSet {
    if x.is_none() && y.is_none() {
        return ChangeSet::default();
    }
    let ids: HashSet<_> = ids.iter().copied().collect();
    let selected: Vec<ElementBase> = page
        .elements
        .iter()
        .filter(|element| ids.contains(&element.base().id.as_str()))
        .map(|element| crate::engine::render::presented_base(page, element))
        .collect();
    let Some(bounds) = union_bounds(&selected) else {
        return ChangeSet::default();
    };
    let anchor = if centered {
        reference_center.unwrap_or_else(|| bounds.center())
    } else {
        Point::new(bounds.min_x, bounds.min_y)
    };
    let dx = x.map_or(0.0, |x| x - anchor.x);
    let dy = y.map_or(0.0, |y| y - anchor.y);
    if dx == 0.0 && dy == 0.0 {
        return ChangeSet::default();
    }
    let selected: Vec<Element> = page
        .elements
        .iter()
        .filter(|element| ids.contains(&element.base().id.as_str()))
        .cloned()
        .collect();
    let mut selected = super::containers::with_contents(page, selected);
    include_manual_routes(page, &mut selected);
    let Point { x: dx, y: dy } = MovementLimits::constrain(
        Point::new(dx, dy),
        frame
            .and_then(|area| page_movement_limits(page, &selected, area))
            .as_ref(),
    );
    let moved: Vec<Element> = selected
        .iter()
        .zip(translation_axes(&selected))
        .filter_map(|(element, [x, y])| {
            let step = Point::new(if x { dx } else { 0.0 }, if y { dy } else { 0.0 });
            (step.x != 0.0 || step.y != 0.0).then(|| move_element(element, step.x, step.y))
        })
        .collect();
    update_elements(page, &moved).unwrap_or_default()
}

/// 设置旋转：`ids` 里的形状 / 文本转到绝对角度 `degrees`（各元素绕自身中心，位置不变）；
/// 连接线的角度不呈现，跳过。保护清单里锁了旋转的元素也跳过。
pub fn rotate_elements_to(page: &Page, ids: &[&str], degrees: f64) -> AppResult<ChangeSet> {
    if !degrees.is_finite() {
        return Err(AppError::InvalidInput("角度必须是有限数字".to_string()));
    }
    let updated = super::table::transform_boxes(page, ids, None, |base, _| {
        if base.protects(ProtectionAspect::Rotation) {
            return false;
        }
        base.rotation = normalize_degrees(degrees);
        true
    });
    update_elements(page, &updated)
}

/// 调整为一样：`ids` 里的形状 / 文本向 `reference` 看齐——宽高（或只宽、只高）或角度。
/// 等宽 / 等高只改那一个维度，另一个不变。`reference` 是连接线（没有宽高角度可言）时空变更。
/// 遵守各元素的保护清单：尺寸按 [`set_element_size`] 的口径（锁了的维度不动、锁了纵横比按比例），
/// 锁了旋转的元素角度不动。
pub fn match_geometry(
    page: &Page,
    ids: &[&str],
    reference: &Element,
    what: SameWhat,
) -> AppResult<ChangeSet> {
    let Some(target) = super::table::reference(page, reference) else {
        return Ok(ChangeSet::default());
    };
    let updated = super::table::transform_boxes(page, ids, Some(reference), |base, _| match what {
        SameWhat::Size => set_element_size(base, Some(target.width), Some(target.height), false),
        SameWhat::Width => set_element_size(base, Some(target.width), None, false),
        SameWhat::Height => set_element_size(base, None, Some(target.height), false),
        SameWhat::Angle => {
            if base.protects(ProtectionAspect::Rotation) {
                return false;
            }
            base.rotation = target.rotation;
            true
        }
    });
    update_elements(page, &updated)
}

/// 平移元素（深拷贝）。形状 / 文本只动 base；连接线连自由端点和拐点一起动
/// 平移元素（深拷贝）。形状 / 文本 / 图片只动 base；连接线连自由端点和拐点一起动
///（钉在图形上的端点不动，仍跟着那个图形）。
/// 平移元素（深拷贝）。形状 / 文本只动 base；连接线连自由端点、拐点和自由曲线的采样点
/// 一起动（钉在图形上的端点不动，仍跟着那个图形）。（保护清单不影响它：由调用方先筛掉不该动的元素）
pub fn translate_element(element: &Element, dx: f64, dy: f64) -> Element {
    translate_by(element, dx, dy, false)
}

/// 挪动元素（深拷贝；拖动、微调、对齐、分布、设置位置用）：与 [`translate_element`] 一样，
/// 只是连接线上被「锁定起点 / 终点」保护的自由端点留在原处，拐点与另一端照常跟着走
/// （见 `engine::protection`）。
pub fn move_element(element: &Element, dx: f64, dy: f64) -> Element {
    translate_by(element, dx, dy, true)
}

fn translate_by(element: &Element, dx: f64, dy: f64, keep_locked_ends: bool) -> Element {
    let delta = Point::new(dx, dy);
    let mut moved = element.clone();
    match &mut moved {
        Element::Shape(shape) => shape.base.translate(dx, dy),
        Element::Text(text) => text.base.translate(dx, dy),
        Element::Connector(connector) => {
            connector.base.translate(dx, dy);
            map_connector_points(connector, keep_locked_ends, |point| point.add(delta));
        }
        Element::Image(image) => image.base.translate(dx, dy),
    }
    moved
}

/// 绕 `center` 旋转元素（深拷贝）。形状 / 文本改 base 的位置与角度；连接线的角度不呈现，
/// 直接旋转它的自由端点、拐点与自由曲线的采样点。
pub fn rotate_element(element: &Element, center: Point, degrees: f64) -> Element {
    let mut rotated = element.clone();
    match &mut rotated {
        Element::Shape(shape) => rotate_base(&mut shape.base, center, degrees),
        Element::Text(text) => rotate_base(&mut text.base, center, degrees),
        Element::Connector(connector) => {
            map_connector_points(connector, true, |point| {
                rotate_point(point, center, degrees)
            });
            if let Some(dirs) = &mut connector.detached_dirs {
                for direction in dirs.iter_mut().flatten() {
                    *direction = rotate_point(*direction, Point::ZERO, degrees);
                }
            }
        }
        Element::Image(image) => rotate_base(&mut image.base, center, degrees),
    }
    rotated
}

/// 对连接线的自由端点与拐点逐个施加 `map`。`keep_locked_ends` 为真时，被「锁定起点 / 终点」
/// 保护的自由端点不动。
pub(crate) fn map_connector_points(
    connector: &mut crate::engine::model::ConnectorElement,
    keep_locked_ends: bool,
    map: impl Fn(Point) -> Point,
) {
    let locked = locked_ends(connector);
    for (endpoint, locked) in [&mut connector.start, &mut connector.end]
        .into_iter()
        .zip(locked)
    {
        if let Endpoint::Free { point } = endpoint {
            if !(keep_locked_ends && locked) {
                *point = map(*point);
            }
        }
    }
    for waypoint in &mut connector.waypoints {
        *waypoint = map(*waypoint);
    }
    for sample in &mut connector.samples {
        *sample = map(*sample);
    }
}

/// 旋转元素的 base：中心绕 `center` 转，角度累加后归一到 [0, 360)。
fn rotate_base(base: &mut ElementBase, center: Point, degrees: f64) {
    let middle = rotate_point(element_center(base), center, degrees);
    base.x = middle.x - base.width / 2.0;
    base.y = middle.y - base.height / 2.0;
    base.rotation = normalize_degrees(base.rotation + degrees);
}

/// 组合：给一组元素打上同一个组 id（已有的组被并入新组），同时把成员在 z 序里聚拢——整块
/// 落到最高成员原来的位置，中间的无关元素被挤到组外（建组之后成员就是挨在一起的，
/// 之后的层级操作按 [`reorder_elements`] 整组走）。至少两个元素。
pub fn group_elements(page: &Page, ids: &[&str], group_id: &str) -> AppResult<ChangeSet> {
    if ids.len() < 2 {
        return Err(AppError::InvalidInput(
            "组合需要至少选中两个元素".to_string(),
        ));
    }
    collect_selected(page, ids)?;
    let selected: HashSet<&str> = ids.iter().copied().collect();
    // 组合是一个整体，不能拆在两层里：成员分属几层时，整组落到最高成员所在的那一层
    let layer = page
        .elements
        .iter()
        .rev()
        .find(|element| selected.contains(element.base().id.as_str()))
        .and_then(|element| element.base().layer_id.clone());
    let tagged: Vec<Element> = page
        .elements
        .iter()
        .map(|element| {
            let mut element = element.clone();
            if selected.contains(element.base().id.as_str()) {
                set_group(&mut element, Some(group_id.to_string()));
                layers::set_layer(&mut element, layer.clone());
            }
            element
        })
        .collect();
    let in_group = |element: &Element| element.base().group_id.as_deref() == Some(group_id);
    let gathered = match tagged.iter().rposition(in_group) {
        // 成员按原有的相对顺序整块挪过来：最后一个成员占住最高成员原来的位置
        Some(top) => {
            let (mut others, members): (Vec<Element>, Vec<Element>) =
                tagged.into_iter().partition(|element| !in_group(element));
            let at = (top + 1).saturating_sub(members.len());
            others.splice(at..at, members);
            others
        }
        None => tagged,
    };
    Ok(diff_elements(&page.id, &page.elements, &gathered))
}

/// 解组：选中元素所在的组整体解散（连同没选中的同组成员）。选中的元素都没有成组时报错。
pub fn ungroup_elements(page: &Page, ids: &[&str]) -> AppResult<ChangeSet> {
    let groups: HashSet<&str> = collect_selected(page, ids)?
        .iter()
        .filter_map(|(element, _)| element.base().group_id.as_deref())
        .collect();
    if groups.is_empty() {
        return Err(AppError::InvalidInput(
            "选中的元素没有组合，无法解组".to_string(),
        ));
    }
    let updated: Vec<Element> = page
        .elements
        .iter()
        .filter(|element| {
            element
                .base()
                .group_id
                .as_deref()
                .is_some_and(|group| groups.contains(group))
        })
        .cloned()
        .map(|element| {
            let mut element = element;
            set_group(&mut element, None);
            element
        })
        .collect();
    update_elements(page, &updated)
}

/// 改元素的组归属。
pub fn set_group(element: &mut Element, group_id: Option<String>) {
    match element {
        Element::Shape(shape) => {
            shape.smart = None;
            shape.base.group_id = group_id;
        }
        Element::Connector(connector) => connector.base.group_id = group_id,
        Element::Text(text) => text.base.group_id = group_id,
        Element::Image(image) => image.base.group_id = group_id,
    }
}

/// 整页副本没有需要回挂的原件，所有系列都必须重新编号。返回副本与旧组 id → 新组 id 的映射
///（折叠组 / 分步 / 动作链接跟着改）。
pub(super) fn clone_page_elements_mapped(page: &Page) -> (Vec<Element>, HashMap<String, String>) {
    clone_with_bindings(page, &page.elements, 0., 0., true)
}

/// 复制一组元素：深拷贝、换新 id、整体偏移。组内关系保留（整组换成新的组 id）；
/// 集合内部的连接线端点重新钉到副本上。指向集合外元素的端点降级成自由端：落在它原来
/// 在 `page` 上解析出来的位置、再随副本偏移——副本不会回头连到原件（或别的页上凑巧同 id
/// 的元素）上，粘到别处也不会跟着原件跑。`page` 是这些元素当前所在的页。
pub fn clone_elements(page: &Page, elements: &[Element], dx: f64, dy: f64) -> Vec<Element> {
    clone_with_bindings(page, elements, dx, dy, false).0
}

fn clone_with_bindings(
    page: &Page,
    elements: &[Element],
    dx: f64,
    dy: f64,
    entire_page: bool,
) -> (Vec<Element>, HashMap<String, String>) {
    let id_of: HashMap<&str, String> = elements
        .iter()
        .map(|element| (element.base().id.as_str(), new_id()))
        .collect();
    let mut series_of = HashMap::new();
    let mut bundles = HashMap::new();
    use super::diagram_parts::PartRole;
    // 单独再制卡片仍可拖回原看板。连列复制时副本独立。
    let part_series: HashMap<_, _> = elements
        .iter()
        .filter_map(|e| {
            let Element::Shape(shape) = e else {
                return None;
            };
            let part = shape.part.as_ref()?;
            if part.series.is_empty() {
                return None;
            }
            (entire_page
                || matches!(
                    part.role,
                    PartRole::Column
                        | PartRole::Spine
                        | PartRole::Stem
                        | PartRole::Tier
                        | PartRole::Host
                        | PartRole::Coverage
                        | PartRole::Zone
                        | PartRole::Rack
                        | PartRole::Entity
                        | PartRole::Class
                        | PartRole::Lifeline
                ))
            .then(|| (part.series.clone(), new_id()))
        })
        .collect();
    let group_of: HashMap<&str, String> = elements
        .iter()
        .filter_map(|element| element.base().group_id.as_deref())
        .map(|group| (group, new_id()))
        .collect();
    let offset = Point::new(dx, dy);
    let copied: Vec<Element> = elements
        .iter()
        .map(|element| {
            let mut copy = translate_element(element, dx, dy);
            let base = match &mut copy {
                Element::Shape(shape) => {
                    super::symbol_sheet::remap(shape, &id_of);
                    if let Some(saved) = &mut shape.branch_restore {
                        if saved.remap(&id_of).is_none() {
                            shape.branch_restore = None;
                        }
                    }
                    if let Some(part) = &mut shape.part {
                        if let Some(series) = part_series.get(&part.series) {
                            part.series = series.clone();
                        }
                    }
                    if let Some(task) = &mut shape.task {
                        if let Some(header) = id_of.get(task.header.as_str()) {
                            task.header = header.clone();
                        }
                        if let Some(plan) = &mut task.plan {
                            plan.parent =
                                plan.parent.as_deref().and_then(|id| id_of.get(id).cloned());
                            plan.predecessors = plan
                                .predecessors
                                .iter()
                                .filter_map(|id| id_of.get(id.as_str()).cloned())
                                .collect();
                        }
                        // 单独复制任务条不共享原任务名称。
                        task.label = id_of.get(task.label.as_str()).cloned().unwrap_or_default();
                    }
                    &mut shape.base
                }
                Element::Connector(connector) => {
                    if let Element::Connector(original) = element {
                        let (start, end, _, _) =
                            crate::engine::render::connector_ends(&page.elements, original);
                        for (endpoint, resolved) in [&mut connector.start, &mut connector.end]
                            .into_iter()
                            .zip([start, end])
                        {
                            if let Endpoint::Port { element_id, .. } = endpoint {
                                match id_of.get(element_id.as_str()) {
                                    Some(new_target) => *element_id = new_target.clone(),
                                    None => {
                                        *endpoint = Endpoint::Free {
                                            point: resolved.add(offset),
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if let Some(lane) = &mut connector.parallel {
                        if matches!(
                            (&connector.start, &connector.end),
                            (Endpoint::Port { .. }, Endpoint::Port { .. })
                        ) {
                            lane.bundle = bundles
                                .entry(lane.bundle.clone())
                                .or_insert_with(new_id)
                                .clone();
                        } else {
                            connector.parallel = None;
                        }
                    }
                    &mut connector.base
                }
                Element::Text(text) => &mut text.base,
                // 图片的副本引用同一个资源：字节不重复存
                Element::Image(image) => &mut image.base,
            };
            base.id = id_of[element.base().id.as_str()].clone();
            base.container_id = base
                .container_id
                .as_deref()
                .and_then(|id| id_of.get(id).cloned());
            if let Some(member) = &mut base.mermaid {
                if let Some(owner) = id_of.get(member.owner.as_str()) {
                    member.owner.clone_from(owner);
                } else {
                    base.mermaid = None;
                }
            }
            if let Some(field) = &mut base.timeline {
                field.series = series_of
                    .entry(field.series.clone())
                    .or_insert_with(new_id)
                    .clone();
            }
            if let Some(new_group) = base
                .group_id
                .as_deref()
                .and_then(|group| group_of.get(group))
            {
                base.group_id = Some(new_group.clone());
            }
            copy
        })
        .collect();
    let groups = group_of
        .into_iter()
        .map(|(old, new)| (old.to_string(), new))
        .collect();
    (copied, groups)
}

/// 选中元素（带几何），按传入顺序。
fn collect_selected<'a>(
    page: &'a Page,
    ids: &[&str],
) -> AppResult<Vec<(&'a Element, &'a ElementBase)>> {
    let locate = batch_lookup(page, ids.len());
    ids.iter()
        .map(|id| {
            let element = &page.elements[locate(id)?];
            Ok((element, element.base()))
        })
        .collect()
}

// 少量修改直接找，批量操作只建一次索引。调用方仍按请求顺序生成变更和历史。
fn batch_lookup(page: &Page, count: usize) -> impl Fn(&str) -> AppResult<usize> + '_ {
    let positions = (count > 8).then(|| {
        page.elements
            .iter()
            .enumerate()
            .map(|(i, e)| (e.base().id.as_str(), i))
            .collect::<HashMap<_, _>>()
    });
    move |id| {
        match &positions {
            Some(index) => index.get(id).copied(),
            None => page.elements.iter().position(|e| e.base().id == id),
        }
        .ok_or_else(|| AppError::NotFound(format!("元素 {id} 不存在")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{
        ConnectorElement, ConnectorKind, Document, PortRef, ShapeElement, ShapeKind,
    };

    #[test]
    fn batch_edits_preserve_request_order_and_fail_on_missing_elements() {
        let ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
        let (doc, _) = doc_with(&ids);
        let page = &doc.pages[0];
        let reversed: Vec<_> = ids.iter().copied().rev().collect();
        let selected = collect_selected(page, &reversed).unwrap();
        let updates: Vec<_> = selected
            .iter()
            .map(|(e, _)| super::move_element(e, 1., 2.))
            .collect();
        for changes in [
            update_elements(page, &updates).unwrap(),
            delete_elements(page, &reversed).unwrap(),
        ] {
            for (i, change) in changes.elements.iter().enumerate() {
                assert_eq!(change.id, reversed[i]);
                assert_eq!(change.before_index, Some(ids.len() - 1 - i));
            }
        }
        let mut elements = page.elements.clone();
        apply_elements(
            &mut elements,
            &update_elements(page, &updates).unwrap().elements,
        );
        assert!(elements
            .iter()
            .all(|e| e.base().x == 1. && e.base().y == 2.));
        let mut reordered = page.elements.clone();
        reordered.rotate_left(3);
        let diff = diff_elements(&page.id, &elements, &reordered);
        apply_elements(&mut elements, &diff.elements);
        assert_eq!(elements, reordered);
        let mut bad = reversed;
        bad[5] = "missing";
        assert!(collect_selected(page, &bad).is_err());
        assert!(delete_elements(page, &bad).is_err());
    }

    /// 造一个带 3 个矩形（a、b、c，按此顺序）的文档。
    fn doc_with(elements: &[&str]) -> (Document, String) {
        let mut doc = Document::new("测试", PageSize::A4_LANDSCAPE);
        let page = doc.pages.last_mut().expect("默认页");
        page.id = "p1".to_string();
        for id in elements {
            page.elements.push(Element::Shape(ShapeElement {
                base: crate::engine::model::ElementBase {
                    id: id.to_string(),
                    x: 0.0,
                    y: 0.0,
                    width: 10.0,
                    height: 10.0,
                    rotation: 0.0,
                    locked: false,
                    flip_h: false,
                    flip_v: false,
                    group_id: None,
                    layer_id: None,
                    protection: Default::default(),
                    link: None,
                    note: None,
                    note_content: None,
                    shape_number: None,
                    attachments: None,
                    properties: None,
                    fold: None,
                    branch_hidden: false,
                    timeline: None,
                    container_id: None,
                    mermaid: None,
                    tooltip: None,
                },
                shape: ShapeKind::Rectangle,
                style: Default::default(),
                text: None,
                stencil: None,
                ports: Vec::new(),
                text_frame: None,
                outline: None,
                task: None,
                numbering: None,
                smart: None,
                table_cell: None,
                vertical_lane: None,
                topic_mark: None,
                photo: None,
                part: None,
                branch_restore: None,
                data_rule: None,
                map_part: None,
                floor: None,
                gantt_header: None,
                auto_members: None,
                sheet_formulas: None,
                child_layout: None,
            }));
        }
        (doc, "p1".to_string())
    }

    fn ids(page: &Page) -> Vec<&str> {
        page.elements.iter().map(|e| e.base().id.as_str()).collect()
    }

    fn move_element(doc: &Document, id: &str, dx: f64) -> Element {
        let page = page_of(doc, "p1").expect("页面");
        let mut element = page
            .elements
            .iter()
            .find(|e| e.base().id == id)
            .expect("元素")
            .clone();
        if let Element::Shape(shape) = &mut element {
            shape.base.x += dx;
        }
        element
    }

    #[test]
    fn insert_and_undo_roundtrip() {
        let (mut doc, page_id) = doc_with(&["a"]);
        let page = page_of(&doc, &page_id).expect("页面");
        let new = Element::Shape(ShapeElement::new(5.0, 5.0, 10.0, 10.0, ShapeKind::Ellipse));
        let change = insert_elements(page, &[new]);
        change.apply(&mut doc).expect("应用");
        let page = page_of(&doc, &page_id).expect("页面");
        assert_eq!(page.elements.len(), 2);
        assert_eq!(page.elements[0].base().id, "a");
        assert_eq!(page.elements[1].base().x, 5.0);

        change.invert().apply(&mut doc).expect("回滚");
        let page = page_of(&doc, &page_id).expect("页面");
        assert_eq!(ids(page), ["a"]);
    }

    #[test]
    fn update_and_invert_restores_the_old_version() {
        let (mut doc, page_id) = doc_with(&["a", "b"]);
        let moved = move_element(&doc, "b", 30.0);
        let page = page_of(&doc, &page_id).expect("页面");
        let change = update_elements(page, &[moved]).expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!(
            page_of(&doc, &page_id).expect("页面").elements[1].base().x,
            30.0
        );
        change.invert().apply(&mut doc).expect("回滚");
        assert_eq!(
            page_of(&doc, &page_id).expect("页面").elements[1].base().x,
            0.0
        );
    }

    #[test]
    fn update_of_missing_element_is_an_error() {
        let (doc, page_id) = doc_with(&["a"]);
        let page = page_of(&doc, &page_id).expect("页面");
        let stranger = move_element(&doc, "a", 0.0);
        let mut stranger = stranger;
        if let Element::Shape(shape) = &mut stranger {
            shape.base.id = "nope".to_string();
        }
        let err = update_elements(page, &[stranger]).expect_err("应报错");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn delete_undo_restores_the_original_z_order() {
        let (mut doc, page_id) = doc_with(&["a", "b", "c"]);
        let page = page_of(&doc, &page_id).expect("页面");
        let change = delete_elements(page, &["b"]).expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!(ids(page_of(&doc, &page_id).expect("页面")), ["a", "c"]);
        // 撤销后 b 回到原来的中间位置
        change.invert().apply(&mut doc).expect("回滚");
        assert_eq!(ids(page_of(&doc, &page_id).expect("页面")), ["a", "b", "c"]);
    }

    #[test]
    fn reorder_moves_and_undo_restores() {
        // 选中中间的 b，四种方向的落点各不相同
        for (order, expected) in [
            (Reorder::ToFront, ["a", "c", "b"]),
            (Reorder::ToBack, ["b", "a", "c"]),
            (Reorder::Forward, ["a", "c", "b"]),
            (Reorder::Backward, ["b", "a", "c"]),
        ] {
            let (mut doc, page_id) = doc_with(&["a", "b", "c"]);
            let page = page_of(&doc, &page_id).expect("页面");
            let change = reorder_elements(page, &["b"], order).expect("变更");
            change.apply(&mut doc).expect("应用");
            assert_eq!(
                ids(page_of(&doc, &page_id).expect("页面")),
                expected,
                "{order:?}"
            );
            change.invert().apply(&mut doc).expect("回滚");
            assert_eq!(
                ids(page_of(&doc, &page_id).expect("页面")),
                ["a", "b", "c"],
                "{order:?} 撤销"
            );
        }
    }

    #[test]
    fn forward_moves_each_selected_element_above_one_neighbor() {
        // b、d 选中：各上移一层
        let (doc, page_id) = doc_with(&["a", "b", "c", "d", "e"]);
        let page = page_of(&doc, &page_id).expect("页面");
        let change = reorder_elements(page, &["b", "d"], Reorder::Forward).expect("变更");
        let mut doc = doc;
        change.apply(&mut doc).expect("应用");
        assert_eq!(
            ids(page_of(&doc, &page_id).expect("页面")),
            ["a", "c", "b", "e", "d"]
        );
    }

    /// 给页面上的元素打组 id：`groups` 里每一项是一组的成员。
    fn group_members(doc: &mut Document, groups: &[&[&str]]) {
        for members in groups {
            for id in members.iter() {
                let element = doc.pages[0]
                    .elements
                    .iter_mut()
                    .find(|element| element.base().id == *id)
                    .expect("元素");
                set_group(element, Some(format!("group-{}", members[0])));
            }
        }
    }

    /// 应用一次 z 序调整（在副本上），返回调整后的页面顺序（下 → 上）。
    fn reordered(doc: &Document, ids: &[&str], order: Reorder) -> Vec<String> {
        let page = page_of(doc, "p1").expect("页面");
        let mut after = doc.clone();
        reorder_elements(page, ids, order)
            .expect("变更")
            .apply(&mut after)
            .expect("应用");
        page_of(&after, "p1")
            .expect("页面")
            .elements
            .iter()
            .map(|element| element.base().id.clone())
            .collect()
    }

    #[test]
    fn forward_and_backward_step_over_a_whole_group() {
        // 选中的独立元素上方是一个两成员的组合：上移一层要越过整个组合，不能挤进两个成员之间
        let (mut doc, _) = doc_with(&["s", "h1", "h2"]);
        group_members(&mut doc, &[&["h1", "h2"]]);
        assert_eq!(reordered(&doc, &["s"], Reorder::Forward), ["h1", "h2", "s"]);
        // 组合整组下移一层：落到独立元素 s 的下面，成员保持相对顺序
        assert_eq!(
            reordered(&doc, &["h1", "h2"], Reorder::Backward),
            ["h1", "h2", "s"]
        );
    }

    #[test]
    fn forward_gathers_a_scattered_group_at_its_topmost_member() {
        // 成员在 z 序里被 x、y 隔开：整组落到最高成员 g2 原来的位置（再上移一层、越过 z），
        // 中间的无关元素被挤到组下面，不会被夹进组内
        let (mut doc, _) = doc_with(&["g1", "x", "y", "g2", "z"]);
        group_members(&mut doc, &[&["g1", "g2"]]);
        assert_eq!(
            reordered(&doc, &["g1", "g2"], Reorder::Forward),
            ["x", "y", "z", "g1", "g2"]
        );
        // 只选到一个成员也是整组一起动
        assert_eq!(
            reordered(&doc, &["g2"], Reorder::Forward),
            ["x", "y", "z", "g1", "g2"]
        );
        // 上面已经没有东西：只把成员聚拢到最高成员的位置
        let (mut doc, _) = doc_with(&["g1", "x", "y", "g2"]);
        group_members(&mut doc, &[&["g1", "g2"]]);
        assert_eq!(
            reordered(&doc, &["g1", "g2"], Reorder::Forward),
            ["x", "y", "g1", "g2"]
        );
    }

    #[test]
    fn backward_gathers_a_scattered_group_at_its_bottommost_member() {
        // 整组下移一层越过 z：成员落到最低成员 g2 原来的位置，中间的无关元素留在组上面
        let (mut doc, _) = doc_with(&["z", "g2", "y", "x", "g1"]);
        group_members(&mut doc, &[&["g1", "g2"]]);
        assert_eq!(
            reordered(&doc, &["g1", "g2"], Reorder::Backward),
            ["g2", "g1", "z", "y", "x"]
        );
        // 下面已经没有东西：只把成员聚拢到最低成员的位置
        let (mut doc, _) = doc_with(&["g2", "y", "x", "g1"]);
        group_members(&mut doc, &[&["g1", "g2"]]);
        assert_eq!(
            reordered(&doc, &["g1"], Reorder::Backward),
            ["g2", "g1", "y", "x"]
        );
    }

    #[test]
    fn to_front_and_to_back_carry_every_member_of_a_group() {
        // 只传了一个成员：置顶 / 置底也是整组一起走，成员相对顺序不变
        let (mut doc, _) = doc_with(&["g1", "x", "g2"]);
        group_members(&mut doc, &[&["g1", "g2"]]);
        assert_eq!(
            reordered(&doc, &["g1"], Reorder::ToFront),
            ["x", "g1", "g2"]
        );
        assert_eq!(reordered(&doc, &["g1"], Reorder::ToBack), ["g1", "g2", "x"]);
    }

    #[test]
    fn two_selected_groups_step_over_each_other_as_whole_blocks() {
        // 两个组合的成员在 z 序里交错：上移一层后 g 整组越过 h，两个组各自聚拢、互不掺杂
        let (mut doc, _) = doc_with(&["g1", "h1", "g2", "h2"]);
        group_members(&mut doc, &[&["g1", "g2"], &["h1", "h2"]]);
        assert_eq!(
            reordered(&doc, &["g1", "g2"], Reorder::Forward),
            ["h1", "h2", "g1", "g2"]
        );
        assert_eq!(
            reordered(&doc, &["h1", "h2"], Reorder::Backward),
            ["h1", "h2", "g1", "g2"]
        );
    }

    #[test]
    fn reordering_keeps_unselected_elements_in_order_and_undoes_cleanly() {
        // 选中的 s 夹在散开的组合 H 的两个成员之间：组合按「最高成员所在的那一层」算，
        // s 上移一层只越过 x；没选中的元素之间相对顺序不变
        let (mut doc, page_id) = doc_with(&["h1", "s", "x", "h2"]);
        group_members(&mut doc, &[&["h1", "h2"]]);
        let page = page_of(&doc, &page_id).expect("页面");
        let change = reorder_elements(page, &["s"], Reorder::Forward).expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!(
            ids(page_of(&doc, &page_id).expect("页面")),
            ["h1", "x", "s", "h2"]
        );
        change.invert().apply(&mut doc).expect("回滚");
        assert_eq!(
            ids(page_of(&doc, &page_id).expect("页面")),
            ["h1", "s", "x", "h2"]
        );
    }

    #[test]
    fn reorder_roundtrips_every_selection_with_interleaved_groups() {
        let ids = ["a", "b", "c", "d", "e"];
        for groups in [
            vec![],
            vec![&["a", "d"][..]],
            vec![&["a", "d"][..], &["b", "e"][..]],
        ] {
            let (mut initial, _) = doc_with(&ids);
            group_members(&mut initial, &groups);
            for mask in 1..(1 << ids.len()) {
                let chosen: Vec<_> = ids
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| mask & (1 << i) != 0)
                    .map(|(_, id)| *id)
                    .collect();
                for order in [
                    Reorder::ToFront,
                    Reorder::Forward,
                    Reorder::Backward,
                    Reorder::ToBack,
                ] {
                    let mut doc = initial.clone();
                    let change = reorder_elements(&doc.pages[0], &chosen, order).unwrap();
                    for entry in &change.elements {
                        assert!(
                            chosen.contains(&entry.id.as_str())
                                || groups.iter().any(|g| g.contains(&entry.id.as_str())
                                    && g.iter().any(|id| chosen.contains(id)))
                        );
                    }
                    change.apply(&mut doc).unwrap();
                    let expected = doc.clone();
                    change.invert().apply(&mut doc).unwrap();
                    assert_eq!(doc, initial, "{chosen:?} {order:?}");
                    change.apply(&mut doc).unwrap();
                    assert_eq!(doc, expected, "{chosen:?} {order:?}");
                }
            }
        }
    }

    #[test]
    fn reorder_handles_a_selection_split_in_two_runs() {
        // 选中的 e0、e3 中间隔着没选中的 e1、e2：两段选中各归各位，结果与逐个换位的做法一致
        let (doc, _) = doc_with(&["e0", "e1", "e2", "e3"]);
        assert_eq!(
            reordered(&doc, &["e0", "e3"], Reorder::Backward),
            ["e0", "e1", "e3", "e2"]
        );
        assert_eq!(
            reordered(&doc, &["e0", "e3"], Reorder::Forward),
            ["e1", "e0", "e2", "e3"]
        );
        assert_eq!(
            reordered(&doc, &["e0", "e3"], Reorder::ToBack),
            ["e0", "e3", "e1", "e2"]
        );
        assert_eq!(
            reordered(&doc, &["e0", "e3"], Reorder::ToFront),
            ["e1", "e2", "e0", "e3"]
        );
    }

    #[test]
    fn diff_detects_insert_update_delete_and_reorder() {
        let (doc, page_id) = doc_with(&["a", "b", "c"]);
        let before = doc.pages[0].elements.clone();
        // b 移动 + 新增 d + 删除 c + a 与 b 交换顺序
        let mut after = before.clone();
        after.remove(2); // c
        let mut b = after.remove(1);
        if let Element::Shape(shape) = &mut b {
            shape.base.x += 7.0;
        }
        let a = after.remove(0);
        after.push(b);
        after.push(a);
        let mut new_element =
            Element::Shape(ShapeElement::new(1.0, 1.0, 2.0, 2.0, ShapeKind::Ellipse));
        if let Element::Shape(shape) = &mut new_element {
            shape.base.id = "d".to_string();
        }
        after.push(new_element);

        let change = diff_elements(&page_id, &before, &after);
        let applied_ids = change
            .elements
            .iter()
            .filter(|c| c.after.is_some())
            .map(|c| c.id.as_str())
            .collect::<Vec<_>>();
        assert!(
            applied_ids.contains(&"a") && applied_ids.contains(&"b") && applied_ids.contains(&"d"),
            "{applied_ids:?}"
        );
        assert!(change
            .elements
            .iter()
            .any(|c| c.id == "c" && c.after.is_none()));

        let mut doc = doc;
        change.apply(&mut doc).expect("应用");
        let page = page_of(&doc, &page_id).expect("页面");
        assert_eq!(ids(page), ["b", "a", "d"]);
        assert_eq!(page.elements[0].base().x, 7.0, "b 的新版本要落地");
    }

    #[test]
    fn diff_of_identical_page_is_empty() {
        let (doc, page_id) = doc_with(&["a", "b"]);
        let elements = doc.pages[0].elements.clone();
        assert!(diff_elements(&page_id, &elements, &elements).is_empty());
    }

    #[test]
    fn merge_combines_first_before_with_last_after() {
        let (doc, page_id) = doc_with(&["a"]);
        let step1 = {
            let page = page_of(&doc, &page_id).expect("页面");
            update_elements(page, &[move_element(&doc, "a", 10.0)]).expect("变更")
        };
        let step2 = {
            let mut doc2 = doc.clone();
            step1.clone().apply(&mut doc2).expect("应用");
            let page = doc2.pages.iter().find(|p| p.id == page_id).expect("页面");
            update_elements(page, &[move_element(&doc2, "a", 20.0)]).expect("变更")
        };
        let mut merged = step1;
        merged.merge(step2).expect("同一页的两步并得起来");
        assert_eq!(merged.elements.len(), 1);
        assert_eq!(
            merged.elements[0].before.as_ref().expect("前像").base().x,
            0.0
        );
        assert_eq!(
            merged.elements[0].after.as_ref().expect("后像").base().x,
            30.0
        );
    }

    #[test]
    fn page_size_change_roundtrips() {
        let (mut doc, _) = doc_with(&["a"]);
        let page_id = doc.pages[0].id.clone();
        let change = set_page_size(
            &doc,
            &page_id,
            PageSize {
                width: 1920.0,
                height: 1080.0,
            },
        )
        .expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!(
            (doc.pages[0].size.width, doc.pages[0].size.height),
            (1920.0, 1080.0)
        );
        change.invert().apply(&mut doc).expect("回滚");
        assert_eq!(
            (doc.pages[0].size.width, doc.pages[0].size.height),
            (842.0, 595.0)
        );
    }

    #[test]
    fn page_ops_roundtrip() {
        let (mut doc, _) = doc_with(&["a"]);
        // 新增页
        let extra = Page::new("页面-2", PageSize::A4_LANDSCAPE);
        let add = insert_page(&doc, extra.clone(), None);
        add.apply(&mut doc).expect("应用");
        assert_eq!(doc.pages.len(), 2);
        assert_eq!(doc.pages[1].name, "页面-2");
        add.invert().apply(&mut doc).expect("回滚");
        assert_eq!(doc.pages.len(), 1);

        // 重命名
        let rename = rename_page(&doc, &doc.pages[0].id, "封面").expect("变更");
        rename.apply(&mut doc).expect("应用");
        assert_eq!(doc.pages[0].name, "封面");
        assert_eq!(doc.pages.len(), 1, "重命名不能挪动页面位置");
        rename.invert().apply(&mut doc).expect("回滚");
        assert_eq!(doc.pages[0].name, "页面-1");

        // 删除最后一页被拒绝
        let err = delete_page(&doc, &doc.pages[0].id).expect_err("拒绝");
        assert_eq!(err.code(), "invalid_input");

        // 有两页时可以删
        insert_page(&doc, extra, None)
            .apply(&mut doc)
            .expect("加页");
        let removed = delete_page(&doc, &doc.pages[0].id).expect("变更");
        removed.apply(&mut doc).expect("应用");
        assert_eq!(doc.pages.len(), 1);
        assert_eq!(doc.pages[0].name, "页面-2");
        removed.invert().apply(&mut doc).expect("回滚");
        assert_eq!(doc.pages.len(), 2);
        assert_eq!(doc.pages[0].name, "页面-1");
        // 元素随页面回来
        assert_eq!(ids(&doc.pages[0]), ["a"]);
    }

    /// 造一组错位的 10×10 元素（doc_with 是等距排布，对齐 / 分布测试要错位的）。
    fn doc_at(positions: &[(&str, f64, f64)]) -> (Document, String) {
        let mut doc = Document::new("测试", PageSize::A4_LANDSCAPE);
        let page = doc.pages.last_mut().expect("默认页");
        page.id = "p1".to_string();
        for (id, x, y) in positions {
            page.elements.push(Element::Shape(ShapeElement {
                base: ElementBase {
                    id: id.to_string(),
                    x: *x,
                    y: *y,
                    width: 10.0,
                    height: 10.0,
                    rotation: 0.0,
                    locked: false,
                    flip_h: false,
                    flip_v: false,
                    group_id: None,
                    layer_id: None,
                    protection: Default::default(),
                    link: None,
                    note: None,
                    note_content: None,
                    shape_number: None,
                    attachments: None,
                    properties: None,
                    fold: None,
                    branch_hidden: false,
                    timeline: None,
                    container_id: None,
                    mermaid: None,
                    tooltip: None,
                },
                shape: ShapeKind::Rectangle,
                style: Default::default(),
                text: None,
                stencil: None,
                ports: Vec::new(),
                text_frame: None,
                outline: None,
                task: None,
                numbering: None,
                smart: None,
                table_cell: None,
                vertical_lane: None,
                topic_mark: None,
                photo: None,
                part: None,
                branch_restore: None,
                data_rule: None,
                map_part: None,
                floor: None,
                gantt_header: None,
                auto_members: None,
                sheet_formulas: None,
                child_layout: None,
            }));
        }
        (doc, "p1".to_string())
    }

    fn x_of(doc: &Document, id: &str) -> f64 {
        doc.pages[0]
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素")
            .base()
            .x
    }

    fn y_of(doc: &Document, id: &str) -> f64 {
        doc.pages[0]
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素")
            .base()
            .y
    }

    #[test]
    fn align_elements_to_the_shared_bounds() {
        // 每种对齐都从同一初始布局出发：a(0,0)、b(50,10)、c(120,30)；
        // 共同包围盒 x ∈ [0,130]、y ∈ [0,40]
        let check = |alignment: Alignment, expect_x: (f64, f64, f64), expect_y: (f64, f64, f64)| {
            let (mut doc, page_id) =
                doc_at(&[("a", 0.0, 0.0), ("b", 50.0, 10.0), ("c", 120.0, 30.0)]);
            let page = doc.pages.iter().find(|p| p.id == page_id).expect("页面");
            let change = align_elements(page, &["a", "b", "c"], alignment).expect("变更");
            change.apply(&mut doc).expect("应用");
            assert_eq!(
                (x_of(&doc, "a"), x_of(&doc, "b"), x_of(&doc, "c")),
                expect_x,
                "{alignment:?}"
            );
            assert_eq!(
                (y_of(&doc, "a"), y_of(&doc, "b"), y_of(&doc, "c")),
                expect_y,
                "{alignment:?}"
            );
            change.invert().apply(&mut doc).expect("回滚");
            assert_eq!(
                (x_of(&doc, "a"), x_of(&doc, "b")),
                (0.0, 50.0),
                "{alignment:?} 撤销"
            );
        };
        check(Alignment::Left, (0.0, 0.0, 0.0), (0.0, 10.0, 30.0));
        check(Alignment::Right, (120.0, 120.0, 120.0), (0.0, 10.0, 30.0));
        check(Alignment::Center, (60.0, 60.0, 60.0), (0.0, 10.0, 30.0));
        check(Alignment::Top, (0.0, 50.0, 120.0), (0.0, 0.0, 0.0));
        check(Alignment::Middle, (0.0, 50.0, 120.0), (15.0, 15.0, 15.0));
        check(Alignment::Bottom, (0.0, 50.0, 120.0), (30.0, 30.0, 30.0));
    }

    #[test]
    fn align_elements_needs_a_selection() {
        let (doc, page_id) = doc_at(&[("a", 0.0, 0.0)]);
        let page = doc.pages.iter().find(|p| p.id == page_id).expect("页面");
        let err = align_elements(page, &[], Alignment::Left).expect_err("拒绝空选区");
        assert_eq!(err.code(), "invalid_input");
        // 未知元素报 not_found
        let err = align_elements(page, &["nope"], Alignment::Left).expect_err("拒绝未知元素");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn distribute_elements_spreads_evenly() {
        // 4 个 10 宽的元素：占 0..110，总宽 40 → 三个间隙各 (110−40)/3
        let (mut doc, page_id) = doc_at(&[
            ("a", 0.0, 0.0),
            ("b", 20.0, 0.0),
            ("c", 40.0, 0.0),
            ("d", 100.0, 0.0),
        ]);
        let page = doc.pages.iter().find(|p| p.id == page_id).expect("页面");
        let change = distribute_elements(page, &["a", "b", "c", "d"], DistributeAxis::Horizontal)
            .expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!(x_of(&doc, "a"), 0.0);
        assert!(
            (x_of(&doc, "b") - 100.0 / 3.0).abs() < 1e-9,
            "{}",
            x_of(&doc, "b")
        );
        assert!(
            (x_of(&doc, "c") - 200.0 / 3.0).abs() < 1e-9,
            "{}",
            x_of(&doc, "c")
        );
        assert!(
            (x_of(&doc, "d") - 100.0).abs() < 1e-9,
            "{}",
            x_of(&doc, "d")
        );
        // 撤销回原位
        change.invert().apply(&mut doc).expect("回滚");
        assert_eq!((x_of(&doc, "b"), x_of(&doc, "c")), (20.0, 40.0));
    }

    #[test]
    fn distribute_elements_vertically() {
        let (mut doc, page_id) = doc_at(&[("a", 0.0, 0.0), ("b", 0.0, 5.0), ("c", 0.0, 40.0)]);
        let page = doc.pages.iter().find(|p| p.id == page_id).expect("页面");
        let change =
            distribute_elements(page, &["a", "b", "c"], DistributeAxis::Vertical).expect("变更");
        change.apply(&mut doc).expect("应用");
        // 占 0..50，总高 30 → 两个间隙各 10
        assert_eq!(
            (y_of(&doc, "a"), y_of(&doc, "b"), y_of(&doc, "c")),
            (0.0, 20.0, 40.0)
        );
    }

    #[test]
    fn distribute_elements_needs_three() {
        let (doc, page_id) = doc_at(&[("a", 0.0, 0.0), ("b", 20.0, 0.0)]);
        let page = doc.pages.iter().find(|p| p.id == page_id).expect("页面");
        let err = distribute_elements(page, &["a", "b"], DistributeAxis::Horizontal)
            .expect_err("两个元素没有中间可言");
        assert_eq!(err.code(), "invalid_input");
    }

    /// 造一组任意尺寸的矩形（页面顺序同传入顺序）。
    fn doc_sized(elements: &[(&str, f64, f64, f64, f64)]) -> (Document, String) {
        let mut doc = Document::new("测试", PageSize::A4_LANDSCAPE);
        let page = doc.pages.last_mut().expect("默认页");
        page.id = "p1".to_string();
        for (id, x, y, width, height) in elements {
            page.elements.push(Element::Shape(ShapeElement {
                base: ElementBase {
                    id: id.to_string(),
                    x: *x,
                    y: *y,
                    width: *width,
                    height: *height,
                    rotation: 0.0,
                    locked: false,
                    flip_h: false,
                    flip_v: false,
                    group_id: None,
                    layer_id: None,
                    protection: Default::default(),
                    link: None,
                    note: None,
                    note_content: None,
                    shape_number: None,
                    attachments: None,
                    properties: None,
                    fold: None,
                    branch_hidden: false,
                    timeline: None,
                    container_id: None,
                    mermaid: None,
                    tooltip: None,
                },
                shape: ShapeKind::Rectangle,
                style: Default::default(),
                text: None,
                stencil: None,
                ports: Vec::new(),
                text_frame: None,
                outline: None,
                task: None,
                numbering: None,
                smart: None,
                table_cell: None,
                vertical_lane: None,
                topic_mark: None,
                photo: None,
                part: None,
                branch_restore: None,
                data_rule: None,
                map_part: None,
                floor: None,
                gantt_header: None,
                auto_members: None,
                sheet_formulas: None,
                child_layout: None,
            }));
        }
        (doc, "p1".to_string())
    }

    /// 两头都自由的直连接线：base 只是占位，几何全在端点上。
    fn free_connector(id: &str, start: Point, end: Point) -> Element {
        Element::Connector(ConnectorElement {
            base: ElementBase {
                id: id.to_string(),
                ..ElementBase::new(0.0, 0.0, 1.0, 1.0)
            },
            connector: ConnectorKind::Straight,
            start: Endpoint::Free { point: start },
            end: Endpoint::Free { point: end },
            waypoints: Vec::new(),
            style: Default::default(),
            text: None,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        })
    }

    fn set_locked(doc: &mut Document, id: &str, locked: bool) {
        let element = doc.pages[0]
            .elements
            .iter_mut()
            .find(|element| element.base().id == id)
            .expect("元素");
        match element {
            Element::Shape(shape) => shape.base.locked = locked,
            Element::Connector(connector) => connector.base.locked = locked,
            Element::Text(text) => text.base.locked = locked,
            Element::Image(image) => image.base.locked = locked,
        }
    }

    fn connector_endpoints(doc: &Document, id: &str) -> (Point, Point) {
        let Element::Connector(connector) = doc.pages[0]
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("连接线")
        else {
            panic!("应是连接线")
        };
        let (Endpoint::Free { point: start }, Endpoint::Free { point: end }) =
            (&connector.start, &connector.end)
        else {
            panic!("两头都应是自由端")
        };
        (*start, *end)
    }

    fn assert_point_tuple(points: (Point, Point), start: (f64, f64), end: (f64, f64)) {
        assert_point(points.0, start.0, start.1);
        assert_point(points.1, end.0, end.1);
    }

    #[test]
    fn align_of_a_single_group_changes_nothing() {
        // 只选了一个组合：它的外接框就是对齐目标，整组原地不动——而不是让成员互相压到一起
        let (mut doc, _) = doc_at(&[("a", 0.0, 0.0), ("b", 50.0, 10.0)]);
        group_members(&mut doc, &[&["a", "b"]]);
        let page = doc.pages.first().expect("页面");
        for alignment in [
            Alignment::Left,
            Alignment::Center,
            Alignment::Right,
            Alignment::Top,
            Alignment::Middle,
            Alignment::Bottom,
        ] {
            let change = align_elements(page, &["a", "b"], alignment).expect("变更");
            assert!(change.is_empty(), "{alignment:?}: {change:?}");
        }
    }

    #[test]
    fn align_moves_a_group_as_one_unit() {
        // a、b 成组（组的外接框 x ∈ [0,60]），c 在右边：对齐左边时组已经贴着目标线，整组不动
        let (mut doc, page_id) = doc_at(&[("a", 0.0, 0.0), ("b", 50.0, 10.0), ("c", 120.0, 30.0)]);
        group_members(&mut doc, &[&["a", "b"]]);
        let page = page_of(&doc, &page_id).expect("页面");
        let change = align_elements(page, &["a", "b", "c"], Alignment::Left).expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!(
            (x_of(&doc, "a"), x_of(&doc, "b"), x_of(&doc, "c")),
            (0.0, 50.0, 0.0),
            "成员之间的布局保持原样"
        );

        // 组整体离目标线差 10：整组平移 10，成员相对位置不变
        let (mut doc, page_id) = doc_at(&[("a", 10.0, 0.0), ("b", 60.0, 10.0), ("c", 0.0, 30.0)]);
        group_members(&mut doc, &[&["a", "b"]]);
        let page = page_of(&doc, &page_id).expect("页面");
        let change = align_elements(page, &["a", "b", "c"], Alignment::Left).expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!(
            (x_of(&doc, "a"), x_of(&doc, "b"), x_of(&doc, "c")),
            (0.0, 50.0, 0.0)
        );
        assert_eq!(
            (y_of(&doc, "a"), y_of(&doc, "b"), y_of(&doc, "c")),
            (0.0, 10.0, 30.0),
            "左对齐不动 y"
        );
        change.invert().apply(&mut doc).expect("回滚");
        assert_eq!(
            (x_of(&doc, "a"), x_of(&doc, "b"), x_of(&doc, "c")),
            (10.0, 60.0, 0.0)
        );

        // 居中：组的外接框 [0,60] 中心 30，选择集 [0,110] 中心 55 → 整组右移 25
        let (mut doc, page_id) = doc_at(&[("a", 0.0, 0.0), ("b", 50.0, 10.0), ("c", 100.0, 30.0)]);
        group_members(&mut doc, &[&["a", "b"]]);
        let page = page_of(&doc, &page_id).expect("页面");
        let change = align_elements(page, &["a", "b", "c"], Alignment::Center).expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!(
            (x_of(&doc, "a"), x_of(&doc, "b"), x_of(&doc, "c")),
            (25.0, 75.0, 50.0)
        );
    }

    #[test]
    fn align_leaves_locked_members_of_a_group_in_place() {
        // 组里 b 锁定：只传可动的 a，a 按自己的外接框对齐，b 原地不动
        let (mut doc, page_id) = doc_at(&[("a", 0.0, 0.0), ("b", 50.0, 10.0), ("c", 120.0, 30.0)]);
        group_members(&mut doc, &[&["a", "b"]]);
        set_locked(&mut doc, "b", true);
        let page = page_of(&doc, &page_id).expect("页面");
        let change = align_to_bounds(
            page,
            &["a", "c"],
            Alignment::Right,
            Bounds::from_rect(-50.0, -50.0, 250.0, 150.0),
        )
        .expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!((x_of(&doc, "a"), x_of(&doc, "c")), (190.0, 190.0));
        assert_eq!(
            (x_of(&doc, "b"), y_of(&doc, "b")),
            (50.0, 10.0),
            "锁定的成员不动"
        );
    }

    #[test]
    fn align_bound_frame_moves_internal_bends_without_changing_glue() {
        let (mut doc, _) = doc_at(&[("box", 0., 0.), ("a", 20., 20.), ("b", 70., 60.)]);
        let page = &mut doc.pages[0];
        let Element::Shape(frame) = &mut page.elements[0] else {
            unreachable!()
        };
        frame.shape = ShapeKind::Container;
        frame.base.width = 120.;
        frame.base.height = 100.;
        for e in &mut page.elements[1..] {
            crate::engine::protection::base_mut(e).container_id = Some("box".into());
        }
        let mut edge = connector("ab", "a", Point::new(70., 65.), Point::new(45., 25.));
        let Element::Connector(c) = &mut edge else {
            unreachable!()
        };
        c.end = Endpoint::Port {
            element_id: "b".into(),
            port: PortRef::Index { index: 3 },
        };
        let end = c.end.clone();
        page.elements.push(edge);
        let step = align_to_bounds(
            page,
            &["box", "a", "ab"],
            Alignment::Top,
            Bounds::from_rect(0., 50., 300., 200.),
        )
        .unwrap();
        step.apply(&mut doc).unwrap();
        let line = as_connector(&doc.pages[0].elements[3]);
        assert_eq!(line.end, end);
        assert_eq!(line.waypoints, [Point::new(45., 75.)]);
        assert_eq!((y_of(&doc, "a"), y_of(&doc, "b")), (70., 110.));
    }

    #[test]
    fn align_and_distribute_measure_connectors_by_their_route() {
        // 两头都自由的连接线：base 只是 (0,0,1,1) 的占位，外接框要按路线算，否则对齐时纹丝不动
        let (mut doc, page_id) = doc_with(&[]);
        doc.pages[0].elements.push(free_connector(
            "l",
            Point::new(100.0, 100.0),
            Point::new(200.0, 150.0),
        ));
        let page = page_of(&doc, &page_id).expect("页面");
        let bounds = Bounds::from_rect(0.0, 0.0, 400.0, 400.0);
        let change = align_to_bounds(page, &["l"], Alignment::Left, bounds).expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_point_tuple(connector_endpoints(&doc, "l"), (0.0, 100.0), (100.0, 150.0));

        let page = page_of(&doc, &page_id).expect("页面");
        let change = align_to_bounds(page, &["l"], Alignment::Top, bounds).expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_point_tuple(connector_endpoints(&doc, "l"), (0.0, 0.0), (100.0, 50.0));
    }

    #[test]
    fn locked_ratio_uses_a_common_scale_at_both_size_limits() {
        let mut b = ElementBase::new(0., 0., 100., 25.);
        b.protection.aspect = true;
        assert!(set_element_size(&mut b, Some(1.), None, false));
        assert_eq!((b.width, b.height), (4., 1.));
        assert!(set_element_size(&mut b, None, Some(20000.), false));
        assert_eq!((b.width, b.height), (20000., 5000.));
        b.protection.aspect = false;
        assert!(set_element_size(&mut b, Some(1.), None, false));
        assert_eq!((b.width, b.height), (1., 5000.));
        assert!(set_element_size(&mut b, Some(20000.), Some(10.), true));
        assert_eq!((b.width, b.height), (4., 20000.));
    }

    #[test]
    fn explicit_gap_uses_one_feasible_spacing_and_keeps_the_first_unit_fixed() {
        let (mut doc, _) = doc_sized(&[
            ("a", 10., 10., 40., 20.),
            ("b", 70., 60., 20., 20.),
            ("c", 100., 90., 30., 20.),
        ]);
        let ids = ["c", "b", "a"];
        let frame = Some(Bounds::from_rect(10., 10., 150., 120.));
        let axis = DistributeAxis::Horizontal;
        for (input, expected) in [
            (1000., [10., 80., 130.]),
            (-8., [10., 42., 54.]),
            (-1000., [10., 30., 30.]),
        ] {
            let change = set_gap(&doc.pages[0], &ids, axis, input, frame).unwrap();
            change.apply(&mut doc).unwrap();
            assert_eq!(["a", "b", "c"].map(|id| x_of(&doc, id)), expected);
            assert!(set_gap(&doc.pages[0], &ids, axis, input, frame)
                .unwrap()
                .is_empty());
            change.invert().apply(&mut doc).unwrap();
            assert_eq!(["a", "b", "c"].map(|id| x_of(&doc, id)), [10., 70., 100.]);
        }
        // 放不下的轴不能强行引入重叠，未指定限制的旧调用仍允许扩页。
        let narrow = Some(Bounds::from_rect(0., 0., 30., 120.));
        assert!(set_gap(&doc.pages[0], &ids, axis, 10., narrow)
            .unwrap()
            .is_empty());
        set_gap(&doc.pages[0], &ids, axis, 1000., None)
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        assert_eq!(x_of(&doc, "c"), 2070.);
    }

    #[test]
    fn distribute_selection_keeps_wide_middle_unit_inside_the_original_bounds() {
        let (doc, _) = doc_sized(&[
            ("a", 30., 30., 25., 25.),
            ("b", 45., 45., 680., 400.),
            ("c", 740., 460., 25., 25.),
        ]);
        for axis in [DistributeAxis::Horizontal, DistributeAxis::Vertical] {
            for basis in [DistributeBasis::Start, DistributeBasis::End] {
                let change =
                    distribute_with(&doc.pages[0], &["a", "b", "c"], axis, Some(basis), None)
                        .unwrap();
                assert!(change.is_empty(), "{axis:?} {basis:?}");
            }
        }
    }

    #[test]
    fn distribute_spaces_groups_as_single_units() {
        // a、b 成组（占 x ∈ [10,100]），c、d 各自独立：三个单元，跨度 10..240、总长 170，两个间隙各 30
        let (mut doc, page_id) = doc_at(&[
            ("a", 10.0, 0.0),
            ("b", 60.0, 0.0),
            ("c", 110.0, 0.0),
            ("d", 200.0, 0.0),
        ]);
        group_members(&mut doc, &[&["a", "b"]]);
        let page = page_of(&doc, &page_id).expect("页面");
        let change = distribute_elements(page, &["a", "b", "c", "d"], DistributeAxis::Horizontal)
            .expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!(
            (x_of(&doc, "a"), x_of(&doc, "b")),
            (10.0, 60.0),
            "组内布局不变"
        );
        assert_eq!((x_of(&doc, "c"), x_of(&doc, "d")), (130.0, 200.0));
    }

    #[test]
    fn distribute_counts_a_group_as_one_unit() {
        // 三个元素里两个成组：只有两个单元，没有「中间」可言
        let (mut doc, _) = doc_at(&[("a", 0.0, 0.0), ("b", 100.0, 10.0), ("c", 40.0, 30.0)]);
        group_members(&mut doc, &[&["a", "b"]]);
        let page = doc.pages.first().expect("页面");
        let err = distribute_elements(page, &["a", "b", "c"], DistributeAxis::Horizontal)
            .expect_err("两个单元没有中间可言");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn distribute_moves_every_member_of_a_group_by_the_same_delta() {
        // 中间的单元是一个组合：整组挪到等间隙的位置，成员之间的错位原样保留
        let (mut doc, page_id) = doc_at(&[
            ("a", 0.0, 0.0),
            ("b", 30.0, 20.0),
            ("c", 200.0, 0.0),
            ("d", 400.0, 0.0),
        ]);
        group_members(&mut doc, &[&["b", "c"]]);
        let page = page_of(&doc, &page_id).expect("页面");
        let change = distribute_elements(page, &["a", "b", "c", "d"], DistributeAxis::Horizontal)
            .expect("变更");
        change.apply(&mut doc).expect("应用");
        // 单元：a [0,10]、组 [30,210]、d [400,410]：跨度 410、总长 200，两个间隙各 105
        // 组从 30 挪到 115（+85）
        assert_eq!((x_of(&doc, "a"), x_of(&doc, "d")), (0.0, 400.0), "两端不动");
        assert_eq!((x_of(&doc, "b"), x_of(&doc, "c")), (115.0, 285.0));
        assert_eq!((y_of(&doc, "b"), y_of(&doc, "c")), (20.0, 0.0));
        change.invert().apply(&mut doc).expect("回滚");
        assert_eq!((x_of(&doc, "b"), x_of(&doc, "c")), (30.0, 200.0));
    }

    #[test]
    fn distribute_falls_back_to_even_centers_when_the_space_is_insufficient() {
        // a 宽 40（0..40），c（45..55）、b（46..56）挤在右边：总长 60 超过跨度 56，等间隙是负的。
        // 这时不按「负间隙」铺，改成中心点等距：a 中心 20、b 中心 51，c 的中心落在两者正中 35.5
        let (mut doc, page_id) = doc_sized(&[
            ("a", 0.0, 0.0, 40.0, 10.0),
            ("c", 45.0, 20.0, 10.0, 10.0),
            ("b", 46.0, 40.0, 10.0, 10.0),
        ]);
        let page = page_of(&doc, &page_id).expect("页面");
        let change =
            distribute_elements(page, &["a", "b", "c"], DistributeAxis::Horizontal).expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!((x_of(&doc, "a"), x_of(&doc, "b")), (0.0, 46.0), "两端不动");
        assert!((x_of(&doc, "c") - 30.5).abs() < 1e-9, "{}", x_of(&doc, "c"));
        assert_eq!(y_of(&doc, "c"), 20.0, "横向分布不动 y");
        change.invert().apply(&mut doc).expect("回滚");
        assert!((x_of(&doc, "c") - 45.0).abs() < 1e-9);
    }

    #[test]
    fn distribute_keeps_equal_gaps_as_long_as_they_are_not_negative() {
        // 刚好装得下（间隙 0）仍按等间隙铺：三个 10 宽的元素首尾相接
        let (mut doc, page_id) = doc_at(&[("a", 0.0, 0.0), ("b", 5.0, 0.0), ("c", 20.0, 0.0)]);
        let page = page_of(&doc, &page_id).expect("页面");
        let change =
            distribute_elements(page, &["a", "b", "c"], DistributeAxis::Horizontal).expect("变更");
        change.apply(&mut doc).expect("应用");
        assert_eq!(
            (x_of(&doc, "a"), x_of(&doc, "b"), x_of(&doc, "c")),
            (0.0, 10.0, 20.0)
        );
    }

    #[test]
    fn apply_to_missing_page_fails() {
        let (mut doc, _) = doc_with(&["a"]);
        let mut change = insert_elements(
            &doc.pages[0],
            &[Element::Shape(ShapeElement::new(
                0.0,
                0.0,
                1.0,
                1.0,
                ShapeKind::Rectangle,
            ))],
        );
        change.page_id = Some("nope".to_string());
        let err = change.apply(&mut doc).expect_err("应报错");
        assert_eq!(err.code(), "not_found");
    }

    /// 造一条连接线：起点钉在 `from` 上，终点自由，带一个拐点。
    fn connector(id: &str, from: &str, end: Point, waypoint: Point) -> Element {
        Element::Connector(ConnectorElement {
            base: ElementBase {
                id: id.to_string(),
                ..ElementBase::new(0.0, 0.0, 1.0, 1.0)
            },
            connector: ConnectorKind::Orthogonal,
            start: Endpoint::Port {
                element_id: from.to_string(),
                port: PortRef::Index { index: 1 },
            },
            end: Endpoint::Free { point: end },
            waypoints: vec![waypoint],
            style: Default::default(),
            text: None,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        })
    }

    #[test]
    fn bound_waypoints_follow_only_common_axes_and_respect_group_protection() {
        let (mut doc, _) = doc_at(&[("a", 20., 20.), ("b", 130., 20.), ("c", 20., 60.)]);
        group_members(&mut doc, &[&["a", "c"]]);
        let page = &mut doc.pages[0];
        super::super::protection::base_mut(&mut page.elements[2])
            .protection
            .x = true;
        let mut wire = connector("l", "a", Point::ZERO, Point::new(90., 45.));
        let Element::Connector(line) = &mut wire else {
            unreachable!()
        };
        line.end = Endpoint::Port {
            element_id: "b".into(),
            port: PortRef::Index { index: 3 },
        };
        page.elements.push(wire);
        assert_eq!(translation_axes(&page.elements)[3], [false, true]);
        assert_eq!(translation_axes(&page.elements[1..])[2], [false, false]);
        assert_eq!(translation_axes(&page.elements[3..])[0], [true, true]);
        let change = position_elements(
            page,
            &["a", "b", "c", "l"],
            Some(150.),
            Some(80.),
            true,
            None,
            Some(Point::new(100., 60.)),
        );
        change.apply(&mut doc).unwrap();
        let elements = &doc.pages[0].elements;
        assert_eq!(elements[0].base().x, 20.);
        assert_eq!(elements[1].base().x, 180.);
        assert_eq!(
            as_connector(&elements[3]).waypoints[0],
            Point::new(90., 65.)
        );
        change.invert().apply(&mut doc).unwrap();
        assert_eq!(
            as_connector(&doc.pages[0].elements[3]).waypoints[0],
            Point::new(90., 45.)
        );
    }

    #[test]
    fn preview_intersects_axes_without_restricting_the_actual_move() {
        let anchor = Point::new(50., 80.);
        let limits = Some(Bounds::from_rect(-20., -25., 120., 150.));
        let x_locked = preview_pointer(anchor, limits, &[[true, true], [false, true]]).unwrap();
        assert_eq!(x_locked, Bounds::from_rect(50., 55., 0., 150.));
        assert_eq!(
            limit_translation(Point::new(38., 9.), limits),
            Point::new(38., 9.)
        );
        let y_locked = preview_pointer(anchor, None, &[[true, false]]).unwrap();
        assert_eq!((y_locked.min_y, y_locked.max_y), (80., 80.));
        assert!(y_locked.contains_point(Point::new(-800., 80.)));
        assert!(preview_pointer(anchor, None, &[[true, true]]).is_none());
    }

    fn as_connector(element: &Element) -> &ConnectorElement {
        let Element::Connector(connector) = element else {
            panic!("应是连接线")
        };
        connector
    }

    /// 按容差比较点（旋转带浮点误差）。
    fn assert_point(actual: Point, x: f64, y: f64) {
        assert!(
            (actual.x - x).abs() < 1e-9 && (actual.y - y).abs() < 1e-9,
            "{actual:?} ≠ ({x}, {y})"
        );
    }

    fn groups_of(doc: &Document) -> Vec<Option<&str>> {
        doc.pages[0]
            .elements
            .iter()
            .map(|element| element.base().group_id.as_deref())
            .collect()
    }

    #[test]
    fn movement_limits_use_rotated_members_and_respect_axis_protection() {
        let (mut doc, _) = doc_with(&["a", "b", "c"]);
        group_members(&mut doc, &[&["a", "b"]]);
        let items = &mut doc.pages[0].elements;
        let frame = Bounds::from_rect(10., 10., 100., 100.);
        let a = crate::engine::protection::base_mut(&mut items[0]);
        a.x = 20.;
        a.y = 30.;
        a.width = 40.;
        a.rotation = 90.;
        let b = crate::engine::protection::base_mut(&mut items[1]);
        b.x = 70.;
        b.y = 50.;
        let c = crate::engine::protection::base_mut(&mut items[2]);
        c.x = 100.;
        c.y = 95.;
        c.protection.x = true;
        let limits = movement_limits(items, frame);
        assert_point(limit_translation(Point::new(200., 200.), limits), 30., 5.);
        assert_point(
            limit_translation(Point::new(-200., -200.), limits),
            -25.,
            -5.,
        );
        crate::engine::protection::base_mut(&mut items[1])
            .protection
            .x = true;
        let locked = movement_limits(items, frame);
        assert_point(limit_translation(Point::new(-20., 30.), locked), 0., 5.);
    }

    #[test]
    fn move_snap_ignores_the_projected_edges_of_axis_locked_members() {
        let (doc, _) = doc_with(&["a", "b"]);
        let mut bases: Vec<_> = doc.pages[0]
            .elements
            .iter()
            .map(|e| e.base().clone())
            .collect();
        for (base, pos) in bases.iter_mut().zip([100., 400.]) {
            base.x = pos;
            base.y = pos;
            base.width = 40.;
            base.height = 40.;
        }
        let both = move_snap_bounds(&bases, &[[true, true]; 2]).unwrap();
        assert_eq!(both, union_bounds(&bases).unwrap());
        let moving = move_snap_bounds(&bases, &[[false, true], [true, false]]).unwrap();
        assert_eq!(moving, Bounds::from_rect(400., 100., 40., 40.));
        let moved = moving.translate(Point::new(73., 73.));
        let phantom = Bounds::from_rect(175., 475., 60., 60.);
        let actual = Bounds::from_rect(475., 175., 60., 60.);
        let snap = |other| crate::engine::snap::snap_move(moved, &[other], 8.);
        assert!(snap(phantom).guides.is_empty());
        assert_eq!(snap(actual).delta, Point::new(2., 2.));
    }

    #[test]
    fn movement_limits_allow_return_from_outside_and_leave_wires_free() {
        let frame = Bounds::from_rect(10., 10., 100., 100.);
        let wire = connector("l", "a", Point::new(200., 50.), Point::new(100., 20.));
        assert_eq!(movement_limits(std::slice::from_ref(&wire), frame), None);
        let shape = Element::Shape(ShapeElement::new(105., 0., 25., 50., ShapeKind::Rectangle));
        let limits = movement_limits(&[shape, wire], frame);
        assert_point(limit_translation(Point::new(10., -5.), limits), 0., 0.);
        assert_point(limit_translation(Point::new(-2., 1.), limits), -2., 1.);
        assert_point(
            limit_translation(Point::new(-200., 200.), limits),
            -95.,
            60.,
        );
    }

    #[test]
    fn translate_element_moves_connector_points_but_not_glued_ends() {
        let line = connector("l", "a", Point::new(200.0, 50.0), Point::new(100.0, 20.0));
        let translated = translate_element(&line, 10.0, 5.0);
        let moved = as_connector(&translated);
        assert_eq!((moved.base.x, moved.base.y), (10.0, 5.0));
        assert_eq!(
            moved.start,
            as_connector(&line).start,
            "钉在图形上的端点不动"
        );
        assert_eq!(
            moved.end,
            Endpoint::Free {
                point: Point::new(210.0, 55.0)
            }
        );
        assert_eq!(moved.waypoints, [Point::new(110.0, 25.0)]);
        // 形状只动 base
        let shape = Element::Shape(ShapeElement::new(
            1.0,
            2.0,
            10.0,
            10.0,
            ShapeKind::Rectangle,
        ));
        assert_eq!(translate_element(&shape, 3.0, 4.0).base().x, 4.0);
    }

    #[test]
    fn rotate_element_rotates_bases_and_connector_points() {
        let shape = Element::Shape(ShapeElement::new(
            0.0,
            0.0,
            10.0,
            10.0,
            ShapeKind::Rectangle,
        ));
        let rotated = rotate_element(&shape, Point::ZERO, 90.0);
        // 中心 (5,5) 顺时针转 90° 落到 (-5,5)：新位置 (-10,0)，角度 90
        assert_eq!((rotated.base().x, rotated.base().y), (-10.0, 0.0));
        assert_eq!(rotated.base().rotation, 90.0);

        let line = connector("l", "a", Point::new(200.0, 0.0), Point::new(100.0, 0.0));
        let rotated_line = rotate_element(&line, Point::ZERO, 90.0);
        let rotated = as_connector(&rotated_line);
        let Endpoint::Free { point } = rotated.end else {
            panic!("终点应是自由端")
        };
        assert_point(point, 0.0, 200.0);
        assert_point(rotated.waypoints[0], 0.0, 100.0);
    }

    #[test]
    fn group_and_ungroup_roundtrip() {
        let (mut doc, _) = doc_with(&["a", "b", "c"]);
        let change = group_elements(&doc.pages[0], &["b", "c"], "g1").expect("组合");
        change.apply(&mut doc).expect("应用");
        assert_eq!(groups_of(&doc), [None, Some("g1"), Some("g1")]);

        // 再把 a、b 组成新组：b 从 g1 并入 g2，c 留在 g1
        let change = group_elements(&doc.pages[0], &["a", "b"], "g2").expect("组合");
        change.apply(&mut doc).expect("应用");
        assert_eq!(groups_of(&doc), [Some("g2"), Some("g2"), Some("g1")]);

        // 解组只选了 a：同组的 b 一起解散，c 不受影响
        let change = ungroup_elements(&doc.pages[0], &["a"]).expect("解组");
        change.apply(&mut doc).expect("应用");
        assert_eq!(groups_of(&doc), [None, None, Some("g1")]);

        let err = group_elements(&doc.pages[0], &["a"], "g9").expect_err("一个元素不能组合");
        assert_eq!(err.code(), "invalid_input");
        let err = ungroup_elements(&doc.pages[0], &["a"]).expect_err("没成组不能解组");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn clone_elements_renews_ids_and_rewires_internal_endpoints() {
        // outside 是页面上同在 (0,0) 的 10×10 矩形：它的 1 号胶点（右边中点）在 (10, 5)
        let (doc, _) = doc_with(&["a", "b", "outside"]);
        let mut grouped = doc.pages[0].elements[0].clone();
        set_group(&mut grouped, Some("g".to_string()));
        let mut grouped_too = doc.pages[0].elements[1].clone();
        set_group(&mut grouped_too, Some("g".to_string()));
        let elements = vec![
            grouped,
            grouped_too,
            connector("in", "a", Point::new(50.0, 5.0), Point::new(20.0, 20.0)),
            connector("out", "outside", Point::new(5.0, 5.0), Point::new(1.0, 1.0)),
        ];

        let copies = clone_elements(&doc.pages[0], &elements, 20.0, 30.0);
        let old_ids: Vec<&str> = elements
            .iter()
            .map(|element| element.base().id.as_str())
            .collect();
        for copy in &copies {
            assert!(!old_ids.contains(&copy.base().id.as_str()), "副本要有新 id");
        }
        // 整体偏移
        assert_eq!((copies[0].base().x, copies[0].base().y), (20.0, 30.0));
        let internal_copy = as_connector(&copies[2]);
        assert_eq!(internal_copy.waypoints, [Point::new(40.0, 50.0)]);
        // 组内关系保留，但换成新的组 id
        let groups: Vec<_> = copies[..2]
            .iter()
            .map(|element| element.base().group_id.clone())
            .collect();
        assert_eq!(groups[0], groups[1]);
        assert_ne!(groups[0].as_deref(), Some("g"));
        // 集合内的连接线端点重新钉到副本上
        assert!(matches!(
            &internal_copy.start,
            Endpoint::Port { element_id, .. } if *element_id == copies[0].base().id
        ));
        // 指向集合外元素的端点降级成自由端：落在原来解析出来的位置、随副本偏移
        let Endpoint::Free { point } = &as_connector(&copies[3]).start else {
            panic!("集合外的端点应是自由端")
        };
        assert_point(*point, 30.0, 35.0);
    }

    #[test]
    fn cloning_detaches_endpoints_from_elements_outside_the_set() {
        let (mut doc, _) = doc_with(&["a", "b"]);
        // a → b 之间的连接线只复制 b 那一半的选择集时：副本的起点不能再钉在 a 上
        let line = connector("l", "a", Point::new(200.0, 0.0), Point::new(100.0, 0.0));
        doc.pages[0].elements.push(line.clone());
        let only_line = vec![line];
        let copies = clone_elements(&doc.pages[0], &only_line, 10.0, 0.0);
        let copy = as_connector(&copies[0]);
        let Endpoint::Free { point } = copy.start else {
            panic!("集合外的端点应是自由端")
        };
        // a 的第 1 号胶点（右边中点）在 (10, 5)，再偏移 10
        assert_point(point, 20.0, 5.0);
        assert_point(copy.waypoints[0], 110.0, 0.0);
    }
}
