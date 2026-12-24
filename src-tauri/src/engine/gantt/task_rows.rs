//! 任务条和名称按同一行操作。先检查整张时间轴，避免移动可见部分后覆盖隐藏行。
use super::{label, layers, ops, plan, row_height, rows, Element, Page, TaskBar};
use crate::engine::protection::base_mut;
use std::collections::HashSet;

// 按行反复加减间距时消除二进制浮点尾差，避免相同版面出现不同的持久化坐标。
fn row_y(y: f64) -> f64 {
    (y * 1e9).round() / 1e9
}

pub(super) fn blank_pair(page: &Page, pair: &[Element], dy: f64) -> Vec<Element> {
    let mut copy = ops::clone_elements(page, pair, 0., dy);
    for e in &mut copy {
        let b = base_mut(e);
        b.y = row_y(b.y);
        b.shape_number = None;
        b.note = None;
        b.note_content = None;
        b.attachments = None;
        b.link = None;
        b.properties = None;
    }
    copy
}

fn task(e: &Element) -> Option<&TaskBar> {
    let Element::Shape(s) = e else { return None };
    s.task.as_deref()
}

fn checked_rows<'a>(page: &'a Page, base: &TaskBar) -> Option<Vec<&'a Element>> {
    let mut labels = HashSet::new();
    for e in &page.elements {
        if let Some(t) = task(e).filter(|t| t.header == base.header) {
            if layers::is_hidden(page, e)
                || t.year != base.year
                || t.month != base.month
                || !labels.insert(&t.label)
            {
                return None;
            }
            label(page, t)?;
        }
    }
    Some(rows(page, base))
}

fn movable(page: &Page, e: &Element) -> bool {
    !layers::is_locked(page, e) && e.base().group_id.is_none() && e.base().rotation == 0.
}

fn shifted(page: &Page, bars: &[&Element], dy: f64) -> Option<Vec<Element>> {
    let mut moved = Vec::new();
    for &bar in bars {
        for e in [bar, label(page, task(bar)?)?] {
            if !movable(page, e) || e.base().protection.y {
                return None;
            }
            let mut row = ops::move_element(e, 0., dy);
            base_mut(&mut row).y = row_y(e.base().y + dy);
            moved.push(row);
        }
    }
    Some(moved)
}

pub(super) fn insert(
    page: &Page,
    source: &Element,
    base: &TaskBar,
    before: bool,
    child: bool,
    name: String,
) -> Option<ops::ChangeSet> {
    let bars = checked_rows(page, base)?;
    let text = label(page, base)?;
    if (child && before)
        || bars.len() >= 512
        || !movable(page, source)
        || !movable(page, text)
        || text.base().protection.text
        || name.trim().is_empty()
        || name.chars().count() > 256
        || name.chars().any(char::is_control)
    {
        return None;
    }
    let index = bars
        .iter()
        .position(|bar| bar.base().id == source.base().id)?;
    let height = row_height(page, base).max(source.base().height.max(text.base().height) + 4.);
    let moved = shifted(page, &bars[index + usize::from(!before)..], height)?;
    let mut pair = blank_pair(
        page,
        &[source.clone(), text.clone()],
        if before { 0. } else { height },
    );
    let [Element::Shape(bar), Element::Text(tag)] = pair.as_mut_slice() else {
        return None;
    };
    tag.text.content = name;
    let t = bar.task.as_mut()?;
    t.progress = 0;
    t.priority = 1;
    t.milestone = false;
    let mut config = base.plan.clone().unwrap_or_default();
    config.predecessors.clear();
    if child {
        config.parent = Some(source.base().id.clone());
    }
    t.plan = Some(config);
    let mut keys = Vec::new();
    let mut plans = Vec::new();
    for e in bars.into_iter().chain(std::iter::once(&pair[0])) {
        keys.push(e.base().id.as_str());
        plans.push(task(e)?.plan.clone().unwrap_or_default());
    }
    plan::validate(&keys, &plans)?;
    let mut after = page.elements.clone();
    ops::apply_elements(
        &mut after,
        &ops::update_elements(page, &moved).ok()?.elements,
    );
    ops::apply_elements(&mut after, &ops::insert_elements(page, &pair).elements);
    Some(ops::diff_elements(&page.id, &page.elements, &after))
}

pub(super) fn remove(page: &Page, source: &Element, base: &TaskBar) -> Option<ops::ChangeSet> {
    let bars = checked_rows(page, base)?;
    let text = label(page, base)?;
    if bars.len() < 2
        || [source, text]
            .iter()
            .any(|e| !movable(page, e) || e.base().protection.delete)
    {
        return None;
    }
    let index = bars
        .iter()
        .position(|bar| bar.base().id == source.base().id)?;
    let mut next = page.clone();
    if let Some(following) = bars.get(index + 1) {
        let dy = source.base().y - following.base().y;
        let moved = shifted(page, &bars[index + 1..], dy)?;
        ops::apply_elements(
            &mut next.elements,
            &ops::update_elements(page, &moved).ok()?.elements,
        );
    }
    // 在已移动的快照上清理引用，避免清理前置关系时把任务移回旧位置。

    let ids = ops::with_attached_connectors(page, &[source.base().id.clone(), base.label.clone()]);
    let refs = ids.iter().map(String::as_str).collect::<Vec<_>>();
    let change = ops::delete_elements(&next, &refs).ok()?;
    if change.elements.iter().any(|c| {
        c.after.is_some()
            && c.before
                .as_ref()
                .is_some_and(|e| layers::is_locked(page, e) || e.base().group_id.is_some())
    }) {
        return None;
    }
    ops::apply_elements(&mut next.elements, &change.elements);
    Some(ops::diff_elements(&page.id, &page.elements, &next.elements))
}

pub(super) fn level(
    page: &Page,
    id: &str,
    base: &TaskBar,
    promote: bool,
) -> Option<ops::ChangeSet> {
    let bars = checked_rows(page, base)?;
    let index = bars.iter().position(|e| e.base().id == id)?;
    if !movable(page, bars[index]) || !movable(page, label(page, base)?) {
        return None;
    }
    let mut config = base.plan.clone().unwrap_or_default();
    let parent = |e: &Element| task(e)?.plan.as_ref()?.parent.clone();
    config.parent = if promote {
        let old = config.parent.as_ref()?;
        parent(bars.iter().find(|bar| &bar.base().id == old)?)
    } else {
        let sibling = bars[..index]
            .iter()
            .rev()
            .find(|bar| parent(bar) == config.parent)?;
        Some(sibling.base().id.clone())
    };
    plan::edit(page, id, config, false, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{
        gantt::{edit, TaskAction},
        templates,
    };
    #[test]
    fn insert_child_promote_demote_delete_and_restore() {
        let mut doc = templates::document_of("chart_gantt").unwrap();
        let first = doc.pages[0]
            .elements
            .iter()
            .find(|e| task(e).is_some())
            .unwrap();
        let base = task(first).unwrap().clone();
        let first_id = first.base().id.clone();
        let y = first.base().y;
        let before = doc.pages[0].clone();
        let added = insert(&doc.pages[0], first, &base, false, true, "Child".into()).unwrap();
        added.apply(&mut doc).unwrap();
        let row = rows(&doc.pages[0], &base)[1];
        let id = row.base().id.clone();
        assert_eq!(
            task(row).unwrap().plan.as_ref().unwrap().parent.as_deref(),
            Some(first_id.as_str())
        );
        let promote = edit(
            &doc.pages[0],
            std::slice::from_ref(&id),
            TaskAction::ChangeLevel { promote: true },
        )
        .unwrap();
        promote.apply(&mut doc).unwrap();
        let demote = edit(
            &doc.pages[0],
            std::slice::from_ref(&id),
            TaskAction::ChangeLevel { promote: false },
        )
        .unwrap();
        demote.apply(&mut doc).unwrap();
        let plan = task(rows(&doc.pages[0], &base)[1])
            .unwrap()
            .plan
            .as_ref()
            .unwrap()
            .clone();
        assert_eq!(plan.parent.as_ref(), Some(&first_id));
        let linked = edit(
            &doc.pages[0],
            std::slice::from_ref(&id),
            TaskAction::Plan {
                plan: super::super::TaskPlan {
                    predecessors: vec![first_id.clone()],
                    ..plan
                },
                cascade: false,
            },
        )
        .unwrap();
        linked.apply(&mut doc).unwrap();
        let remove = edit(&doc.pages[0], &[first_id], TaskAction::RemoveRow).unwrap();
        remove.apply(&mut doc).unwrap();
        let now = rows(&doc.pages[0], &base)[0];
        assert_eq!(now.base().id, id);
        assert_eq!(now.base().y, y);
        let plan = task(now).unwrap().plan.as_ref().unwrap();
        assert!(plan.parent.is_none() && plan.predecessors.is_empty());
        assert!(label(&doc.pages[0], &base).is_none());
        for step in [remove, linked, demote, promote, added] {
            step.invert().apply(&mut doc).unwrap();
        }
        assert_eq!(doc.pages[0], before);
    }
    #[test]
    fn protected_labels_block_shift_or_delete() {
        let mut doc = templates::document_of("chart_gantt").unwrap();
        let page = &mut doc.pages[0];
        let first = page.elements.iter().find(|e| task(e).is_some()).unwrap();
        let base = task(first).unwrap().clone();
        let id = first.base().id.clone();
        let second = task(rows(page, &base)[1]).unwrap().label.clone();
        let add = || TaskAction::InsertRow {
            before: true,
            child: false,
            name: "New".into(),
        };
        let step = edit(page, std::slice::from_ref(&id), add()).unwrap();
        let mut shifted = page.clone();
        ops::apply_elements(&mut shifted.elements, &step.elements);
        assert_eq!(rows(&shifted, &base)[1].base().id, id);
        let set = |page: &mut Page, locked| {
            base_mut(
                page.elements
                    .iter_mut()
                    .find(|e| e.base().id == second)
                    .unwrap(),
            )
            .protection
            .y = locked
        };
        set(page, true);
        assert!(edit(page, std::slice::from_ref(&id), add()).is_none());
        assert!(edit(page, std::slice::from_ref(&id), TaskAction::RemoveRow).is_none());
        set(page, false);
        base_mut(
            page.elements
                .iter_mut()
                .find(|e| e.base().id == base.label)
                .unwrap(),
        )
        .protection
        .delete = true;
        assert!(edit(page, &[id], TaskAction::RemoveRow).is_none());
    }
}
