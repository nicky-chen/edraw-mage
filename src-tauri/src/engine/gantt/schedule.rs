//! 排期文件里的标识只在文件内有效。按当前表头的可见行映射，校验整张表后一次提交。
use super::{label, parse_date, plan, row_height, rows, Axis, TaskBar, TaskPlan};
use crate::engine::{
    layers,
    model::{Element, Page},
    ops,
    protection::base_mut,
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ScheduleFile.ts")]
pub struct ScheduleFile {
    version: u8,
    tasks: Vec<ScheduleEntry>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ScheduleEntry.ts")]
struct ScheduleEntry {
    id: String,
    name: String,
    start: String,
    end: String,
    progress: u8,
    priority: u8,
    milestone: bool,
    plan: TaskPlan,
}

pub(super) fn apply(page: &Page, base: &TaskBar, file: ScheduleFile) -> Option<ops::ChangeSet> {
    if file.version != 1 || !(1..=512).contains(&file.tasks.len()) {
        return None;
    }
    let axis = Axis::of(page, base)?;
    let bars = rows(page, base);
    let mut pairs = Vec::new();
    let mut labels = HashSet::new();
    for &bar in &bars {
        let Element::Shape(s) = bar else { return None };
        let t = s.task.as_ref()?;
        let name = label(page, t)?;
        if !labels.insert(&t.label) || t.year != base.year || t.month != base.month {
            return None;
        }
        pairs.push([bar.clone(), name.clone()]);
    }
    let height = row_height(page, base);
    while pairs.len() < file.tasks.len() {
        let pair = pairs.last()?;
        let mut copy = ops::clone_elements(page, pair, 0., height.max(pair[0].base().height + 4.));
        for e in &mut copy {
            let b = base_mut(e);
            b.shape_number = None;
            b.note = None;
            b.note_content = None;
            b.attachments = None;
            b.link = None;
            b.properties = None;
        }
        pairs.push(copy.try_into().ok()?);
    }
    let ids: HashMap<_, _> = file
        .tasks
        .iter()
        .zip(&pairs)
        .map(|(row, pair)| (row.id.clone(), pair[0].base().id.clone()))
        .collect();
    if ids.len() != file.tasks.len() || ids.keys().any(|id| id.is_empty() || id.len() > 128) {
        return None;
    }
    for (mut row, pair) in file.tasks.into_iter().zip(&mut pairs) {
        if row.name.trim().is_empty()
            || row.name.chars().count() > 256
            || row.name.chars().any(char::is_control)
            || row.progress > 100
            || row.priority > 2
            || row.plan.holidays.len() > 186
            || row.plan.predecessors.len() > 512
            || pair
                .iter()
                .any(|e| layers::is_locked(page, e) || e.base().group_id.is_some())
        {
            return None;
        }
        let [Element::Shape(bar), Element::Text(label)] = pair else {
            return None;
        };
        if label.base.protection.text && row.name != label.text.content {
            return None;
        }
        let start = parse_date(&row.start)?;
        let end = parse_date(&row.end)?;
        if start < axis.first || end > axis.last || start > end {
            return None;
        }
        for day in &row.plan.holidays {
            if !(axis.first..=axis.last).contains(&parse_date(day)?) {
                return None;
            }
        }
        row.plan.holidays.sort();
        row.plan.holidays.dedup();
        if let Some(parent) = &mut row.plan.parent {
            *parent = ids.get(parent)?.clone();
        }
        for id in &mut row.plan.predecessors {
            *id = ids.get(id)?.clone();
        }
        // 同一日期内保留手工微调的边缘，不因文件往返把坐标舍入到整天。
        if axis.range(bar)? != (start, end) {
            let x = axis.x(start);
            let w = axis.x(end.next_day()?) - x;
            let p = &bar.base.protection;
            if bar.base.rotation != 0.
                || (p.x && (bar.base.x - x).abs() > 0.001)
                || ((p.width || p.aspect) && (bar.base.width - w).abs() > 0.001)
            {
                return None;
            }
            bar.base.x = x;
            bar.base.width = w;
        }
        label.text.content = row.name;
        let t = bar.task.as_mut()?;
        t.priority = row.priority;
        t.milestone = row.milestone;
        t.progress = row.progress;
        if row.plan != t.plan.clone().unwrap_or_default() {
            t.plan = Some(row.plan);
        }
    }
    let mut configs = Vec::new();
    let mut keys = Vec::new();
    for [bar, _] in &pairs {
        let Element::Shape(s) = bar else { return None };
        configs.push(s.task.as_ref()?.plan.clone().unwrap_or_default());
        keys.push(s.base.id.as_str());
    }
    plan::validate(&keys, &configs)?;
    let extra: Vec<_> = pairs.split_off(bars.len()).into_iter().flatten().collect();
    let updates: Vec<_> = pairs.into_iter().flatten().collect();
    let mut after = page.elements.clone();
    ops::apply_elements(
        &mut after,
        &ops::update_elements(page, &updates).ok()?.elements,
    );
    ops::apply_elements(&mut after, &ops::insert_elements(page, &extra).elements);
    Some(ops::diff_elements(&page.id, &page.elements, &after))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;
    #[test]
    fn schedule_remaps_references_extends_and_rejects_partial_changes() {
        let mut doc = templates::document_of("chart_gantt").unwrap();
        let page = doc.pages[0].clone();
        let task = page
            .elements
            .iter()
            .find_map(|e| match e {
                Element::Shape(s) => s.task.as_ref(),
                _ => None,
            })
            .unwrap();
        let axis = Axis::of(&page, task).unwrap();
        let mut file = ScheduleFile {
            version: 1,
            tasks: (0..8)
                .map(|i| ScheduleEntry {
                    name: format!("task {i}"),
                    id: i.to_string(),
                    start: axis.first.to_string(),
                    end: axis.last.to_string(),
                    priority: 2,
                    milestone: false,
                    progress: 88,
                    plan: TaskPlan::default(),
                })
                .collect(),
        };
        file.tasks[7].plan.parent = Some("1".into());
        file.tasks[7].plan.predecessors.push("0".into());
        let changes = apply(&page, task, file.clone()).unwrap();
        changes.apply(&mut doc).unwrap();
        let bars = rows(&doc.pages[0], task);
        assert_eq!(bars.len(), 8);
        let Element::Shape(last) = bars[7] else {
            panic!()
        };
        let plan = last.task.as_ref().unwrap().plan.as_ref().unwrap();
        assert_eq!(plan.parent.as_ref(), Some(&bars[1].base().id));
        assert_eq!(plan.predecessors[0], bars[0].base().id);
        changes.invert().apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0], page);
        file.tasks[1].plan.parent = Some("7".into());
        assert!(apply(&page, task, file.clone()).is_none());
        file.tasks[1].plan.parent = None;
        file.tasks[7].end = "2026-02-31".into();
        assert!(apply(&page, task, file).is_none());
    }
}
