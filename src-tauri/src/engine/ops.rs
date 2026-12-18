//! 操作层：把「对文档的修改」表示成可逆的 [`ChangeSet`]。
//!
//! ChangeSet 携带受影响元素 / 页面的前后快照与位置：
//! - 应用统一是「先按 id 移除，再按 `after_index` 升序插回」，插入、删除、更新、
//!   z 序调整（= 换位置）全走同一条路径，逆操作就是对调前后；
//! - 手势结束时的 diff（[`diff_elements`]）也产出 ChangeSet，撤销粒度与普通命令一致。

use std::collections::HashMap;

use crate::engine::model::{Document, Element, ElementBase, Page, PageSize};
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
        }
        Ok(())
    }

    /// 并入后续修改（连续小步合并成一步撤销）：同一元素 / 页面取「更早的 before、
    /// 更晚的 after」；后出现的新元素追加。页面归属不同时不合并（调用方保证同源）。
    pub fn merge(&mut self, later: ChangeSet) {
        if self.page_id.is_none() {
            self.page_id = later.page_id.clone();
        } else if self.page_id != later.page_id {
            return;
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
    }
}

/// 先按 id 移除列出的页面，再按 `after_index` 升序插回。
fn apply_pages(doc: &mut Document, changes: &[PageChange]) -> AppResult<()> {
    if changes.is_empty() {
        return Ok(());
    }
    for change in changes {
        if let Some(index) = doc.pages.iter().position(|page| page.id == change.id) {
            doc.pages.remove(index);
        } else if change.before.is_some() {
            return Err(AppError::NotFound(format!("页面 {} 不存在", change.id)));
        }
    }
    let mut insertions: Vec<&PageChange> = changes
        .iter()
        .filter(|change| change.after.is_some())
        .collect();
    insertions.sort_by_key(|change| change.after_index.unwrap_or(usize::MAX));
    for change in insertions {
        let page = change.after.clone().expect("已过滤");
        let index = change
            .after_index
            .unwrap_or(doc.pages.len())
            .min(doc.pages.len());
        doc.pages.insert(index, page);
    }
    Ok(())
}

/// 先按 id 移除列出的元素，再按 `after_index` 升序插回（无下标的追加到末尾）。
fn apply_elements(elements: &mut Vec<Element>, changes: &[ElementChange]) {
    if changes.is_empty() {
        return;
    }
    for change in changes {
        if let Some(index) = elements
            .iter()
            .position(|element| element.base().id == change.id)
        {
            elements.remove(index);
        }
    }
    let mut insertions: Vec<&ElementChange> = changes
        .iter()
        .filter(|change| change.after.is_some())
        .collect();
    insertions.sort_by_key(|change| change.after_index.unwrap_or(usize::MAX));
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

/// 插入元素（追加到页尾）。
pub fn insert_elements(page: &Page, new: &[Element]) -> ChangeSet {
    let base = page.elements.len();
    ChangeSet {
        page_id: (!new.is_empty()).then(|| page.id.clone()),
        pages: Vec::new(),
        elements: new
            .iter()
            .enumerate()
            .map(|(offset, element)| ElementChange {
                id: element.base().id.clone(),
                before: None,
                after: Some(element.clone()),
                before_index: None,
                after_index: Some(base + offset),
            })
            .collect(),
    }
}

/// 更新元素（新版本数组；旧版本取自页面当前状态）。
pub fn update_elements(page: &Page, updated: &[Element]) -> AppResult<ChangeSet> {
    let mut changes = Vec::with_capacity(updated.len());
    for element in updated {
        let index = page
            .elements
            .iter()
            .position(|existing| existing.base().id == element.base().id)
            .ok_or_else(|| AppError::NotFound(format!("元素 {} 不存在", element.base().id)))?;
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

/// 删除元素（按 id）。
pub fn delete_elements(page: &Page, ids: &[&str]) -> AppResult<ChangeSet> {
    let mut changes = Vec::with_capacity(ids.len());
    for id in ids {
        let index = page
            .elements
            .iter()
            .position(|element| element.base().id == *id)
            .ok_or_else(|| AppError::NotFound(format!("元素 {id} 不存在")))?;
        changes.push(ElementChange {
            id: (*id).to_string(),
            before: Some(page.elements[index].clone()),
            after: None,
            before_index: Some(index),
            after_index: None,
        });
    }
    Ok(ChangeSet {
        page_id: (!changes.is_empty()).then(|| page.id.clone()),
        pages: Vec::new(),
        elements: changes,
    })
}

/// z 序调整方向。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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

/// 调整一组元素的 z 序：选择集内部的相对顺序保持不变。产出的是「整页新顺序」的 diff。
pub fn reorder_elements(page: &Page, ids: &[&str], order: Reorder) -> AppResult<ChangeSet> {
    for id in ids {
        if !page.elements.iter().any(|element| element.base().id == *id) {
            return Err(AppError::NotFound(format!("元素 {id} 不存在")));
        }
    }
    let selected = |id: &str| ids.contains(&id);

    let mut items = page.elements.clone();
    match order {
        Reorder::ToFront => {
            // 摘出选中（保持相对顺序），放到最上
            let (mut rest, mut moved): (Vec<_>, Vec<_>) = items
                .drain(..)
                .partition(|element| !selected(&element.base().id));
            rest.append(&mut moved);
            items = rest;
        }
        Reorder::ToBack => {
            let (mut moved, mut rest): (Vec<_>, Vec<_>) = items
                .drain(..)
                .partition(|element| selected(&element.base().id));
            moved.append(&mut rest);
            items = moved;
        }
        Reorder::Forward => {
            // 自顶向下扫：选中元素与其正上方的未选中元素换位
            for i in (0..items.len().saturating_sub(1)).rev() {
                if selected(&items[i].base().id) && !selected(&items[i + 1].base().id) {
                    items.swap(i, i + 1);
                }
            }
        }
        Reorder::Backward => {
            // 自底向上扫：选中元素与其正下方的未选中元素换位
            for i in 1..items.len() {
                if selected(&items[i].base().id) && !selected(&items[i - 1].base().id) {
                    items.swap(i, i - 1);
                }
            }
        }
    }
    Ok(diff_elements(&page.id, &page.elements, &items))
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
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Alignment {
    Left,
    Center,
    Right,
    Top,
    Middle,
    Bottom,
}

/// 把一组元素对齐到它们共同包围盒的目标线。按旋转后的包围盒计算位移（平移 base.x/y）。
pub fn align_elements(page: &Page, ids: &[&str], alignment: Alignment) -> AppResult<ChangeSet> {
    let selected = collect_selected(page, ids)?;
    if selected.is_empty() {
        return Err(AppError::InvalidInput(
            "对齐需要至少选中一个元素".to_string(),
        ));
    }
    let bounds = super::geom::union_bounds(
        &selected
            .iter()
            .map(|(_, base)| (**base).clone())
            .collect::<Vec<_>>(),
    )
    .ok_or_else(|| AppError::InvalidInput("对齐需要至少选中一个元素".to_string()))?;
    let updated: Vec<Element> = selected
        .iter()
        .map(|(element, base)| {
            let element_bounds = super::geom::element_bounds(base);
            let (dx, dy) = match alignment {
                Alignment::Left => (bounds.min_x - element_bounds.min_x, 0.0),
                Alignment::Center => (bounds.center().x - element_bounds.center().x, 0.0),
                Alignment::Right => (bounds.max_x - element_bounds.max_x, 0.0),
                Alignment::Top => (0.0, bounds.min_y - element_bounds.min_y),
                Alignment::Middle => (0.0, bounds.center().y - element_bounds.center().y),
                Alignment::Bottom => (0.0, bounds.max_y - element_bounds.max_y),
            };
            move_element(element, dx, dy)
        })
        .collect();
    update_elements(page, &updated)
}

/// 等距分布的轴。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DistributeAxis {
    Horizontal,
    Vertical,
}

/// 等距分布：按当前包围盒排序，两端不动，中间元素按「等间隙」铺开。
/// 至少需要三个元素（两个没有「中间」可言）。
pub fn distribute_elements(
    page: &Page,
    ids: &[&str],
    axis: DistributeAxis,
) -> AppResult<ChangeSet> {
    let selected = collect_selected(page, ids)?;
    if selected.len() < 3 {
        return Err(AppError::InvalidInput(
            "等距分布需要至少选中三个元素".to_string(),
        ));
    }
    let axis_bounds = |base: &ElementBase| super::geom::element_bounds(base);
    let along = |base: &ElementBase, axis: DistributeAxis| match axis {
        DistributeAxis::Horizontal => (axis_bounds(base).min_x, axis_bounds(base).width()),
        DistributeAxis::Vertical => (axis_bounds(base).min_y, axis_bounds(base).height()),
    };
    let mut sorted = selected.clone();
    sorted.sort_by(|(_, a), (_, b)| {
        let (start_a, _) = along(a, axis);
        let (start_b, _) = along(b, axis);
        start_a
            .partial_cmp(&start_b)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let first = axis_bounds(sorted.first().expect("非空").1);
    let last = axis_bounds(sorted.last().expect("非空").1);
    let (span_start, span_end) = match axis {
        DistributeAxis::Horizontal => (first.min_x, last.max_x),
        DistributeAxis::Vertical => (first.min_y, last.max_y),
    };
    let span = span_end - span_start;
    let total_size: f64 = sorted.iter().map(|(_, base)| along(base, axis).1).sum();
    let gaps = (span - total_size) / (sorted.len() - 1) as f64;

    let mut cursor = span_start;
    let updated: Vec<Element> = sorted
        .iter()
        .map(|(element, base)| {
            let (current, _) = along(base, axis);
            let delta = cursor - current;
            let moved = move_element(
                element,
                match axis {
                    DistributeAxis::Horizontal => delta,
                    DistributeAxis::Vertical => 0.0,
                },
                match axis {
                    DistributeAxis::Horizontal => 0.0,
                    DistributeAxis::Vertical => delta,
                },
            );
            cursor += along(base, axis).1 + gaps;
            moved
        })
        .collect();
    update_elements(page, &updated)
}

/// 把元素平移（深拷贝后改 base.x/y）。
fn move_element(element: &Element, dx: f64, dy: f64) -> Element {
    let mut moved = element.clone();
    let base = match &mut moved {
        Element::Shape(shape) => &mut shape.base,
        Element::Connector(connector) => &mut connector.base,
        Element::Text(text) => &mut text.base,
    };
    base.x += dx;
    base.y += dy;
    moved
}

/// 选中元素（带几何），按传入顺序。
fn collect_selected<'a>(
    page: &'a Page,
    ids: &[&str],
) -> AppResult<Vec<(&'a Element, &'a ElementBase)>> {
    ids.iter()
        .map(|id| {
            let element = page
                .elements
                .iter()
                .find(|element| element.base().id == *id)
                .ok_or_else(|| AppError::NotFound(format!("元素 {id} 不存在")))?;
            Ok((element, element.base()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Document, ShapeElement, ShapeKind};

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
                },
                shape: ShapeKind::Rectangle,
                style: Default::default(),
                text: None,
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
        merged.merge(step2);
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
                },
                shape: ShapeKind::Rectangle,
                style: Default::default(),
                text: None,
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
}
