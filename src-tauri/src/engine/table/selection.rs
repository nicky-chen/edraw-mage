//! 表格部分选区的内容与剪贴板。结构增删仍由网格编辑命令负责。
use super::{grid_id, CellSpan};
use crate::engine::layers;
use crate::engine::model::{new_id, Element, Page};
use crate::engine::protection::ProtectionAspect;
use std::collections::{HashMap, HashSet};

fn can_remove(page: &Page, e: &Element) -> bool {
    !layers::is_hidden(page, e)
        && !layers::is_locked(page, e)
        && !e.base().protects(ProtectionAspect::Delete)
}

/// 普通选区只检查所选对象；包含表格才需要查找未选中的同表成员。
pub(crate) fn has_removal_target(page: &Page, selected: &[&Element], ids: &[String]) -> bool {
    if selected.iter().any(|e| grid_id(e).is_some()) {
        let (remove, clear) = removal_targets(page, ids);
        !remove.is_empty() || !clear.is_empty()
    } else {
        selected.iter().any(|e| can_remove(page, e))
    }
}

/// 删除整表必须所有成员都能删除。删除局部范围只清内容，不影响格子的连接线。
pub(crate) fn removal_targets(page: &Page, selection: &[String]) -> (Vec<String>, HashSet<String>) {
    let selected: HashSet<_> = selection.iter().collect();
    let allowed = |e: &Element| can_remove(page, e);
    let mut partial = HashSet::new();
    let mut blocked = HashSet::new();
    for e in &page.elements {
        if let Some(id) = grid_id(e) {
            if !selected.contains(&e.base().id) {
                partial.insert(id);
            }
            if !allowed(e) {
                blocked.insert(id);
            }
        }
    }
    let mut remove = Vec::new();
    let mut clear = HashSet::new();
    for e in &page.elements {
        if !selected.contains(&e.base().id) || !allowed(e) {
            continue;
        }
        match grid_id(e) {
            Some(group) if partial.contains(group) => {
                if !e.base().protects(ProtectionAspect::Text) {
                    clear.insert(e.base().id.clone());
                }
            }
            Some(group) if blocked.contains(group) => {}
            _ => remove.push(e.base().id.clone()),
        }
    }
    (remove, clear)
}

/// 副本使用局部地址。跨格权重与图形位置保持原值，不能用未选中的数据补洞。
pub(crate) fn normalize_clipboard(items: &mut [Element]) {
    let mut grids: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, e) in items.iter().enumerate() {
        if let Some(id) = grid_id(e) {
            grids.entry(id.to_owned()).or_default().push(i);
        }
    }
    for indexes in grids.values() {
        let (mut top, mut left, mut bottom, mut right) = (usize::MAX, usize::MAX, 0, 0);
        let mut slots = HashSet::new();
        let valid = indexes.iter().all(|&i| {
            let Element::Shape(cell) = &items[i] else {
                return false;
            };
            let Some(span) = CellSpan::of(cell) else {
                return false;
            };
            top = top.min(span.row);
            left = left.min(span.col);
            bottom = bottom.max(span.row + span.heights.len());
            right = right.max(span.col + span.widths.len());
            (span.row..span.row + span.heights.len()).all(|row| {
                (span.col..span.col + span.widths.len()).all(|col| slots.insert((row, col)))
            })
        });
        if !valid {
            continue;
        }
        let rectangle = (bottom - top) * (right - left) == slots.len();
        for &i in indexes {
            let Element::Shape(cell) = &mut items[i] else {
                continue;
            };
            let Some(span) = &mut cell.table_cell else {
                continue;
            };
            if rectangle {
                span.row -= top;
                span.col -= left;
            } else {
                cell.base.group_id = Some(new_id());
                span.row = 0;
                span.col = 0;
            }
        }
    }
}
