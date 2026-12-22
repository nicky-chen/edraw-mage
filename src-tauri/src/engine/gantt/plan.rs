//! 完成后开始的依赖。只在批量渲染时求一次关键路径，不把派生状态写回文档。
use super::{parse_date, Axis, TaskBar};
use crate::engine::model::{Element, Page};
use crate::engine::{layers, ops, render::RenderItem};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use time::Date;
use ts_rs::TS;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TaskPlan.ts")]
pub struct TaskPlan {
    pub predecessors: Vec<String>,
    pub weekdays: bool,
    pub holidays: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parent: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TaskTiming.ts")]
pub struct TaskTiming {
    pub header: String,
    pub plan: TaskPlan,
    pub workdays: u32,
    pub late: bool,
    pub critical: bool,
    pub conflict: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub outline: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub row: Option<u32>,
}

impl TaskPlan {
    fn working(&self, date: Date) -> bool {
        (!self.weekdays || date.weekday().number_from_monday() <= 5)
            && (self.holidays.is_empty() || !self.holidays.contains(&date.to_string()))
    }
    fn days(&self, mut day: Date, end: Date) -> u32 {
        let mut count = 0;
        while day <= end {
            count += u32::from(self.working(day));
            let Some(next) = day.next_day() else { break };
            day = next;
        }
        count
    }
    fn schedule(&self, mut start: Date, mut duration: u32, last: Date) -> Option<(Date, Date)> {
        while start <= last && !self.working(start) {
            start = start.next_day()?
        }
        let mut day = start;
        while day <= last {
            if self.working(day) {
                duration = duration.saturating_sub(1);
                if duration == 0 {
                    return Some((start, day));
                }
            }
            day = day.next_day()?;
        }
        None
    }
}

pub fn timing(task: &TaskBar, start: Date, end: Date) -> TaskTiming {
    let plan = task.plan.clone().unwrap_or_default();
    TaskTiming {
        header: task.header.clone(),
        workdays: plan.days(start, end),
        plan,
        late: false,
        critical: false,
        conflict: false,
        outline: None,
        row: None,
    }
}

// 编号按画布上的任务行顺序分配。父子关系与前置依赖独立。
fn outline(ids: &[&str], plans: &[&TaskPlan]) -> Option<Vec<String>> {
    let lookup: HashMap<_, _> = ids.iter().enumerate().map(|(i, id)| (*id, i)).collect();
    let mut children = vec![Vec::new(); ids.len() + 1];
    for (i, p) in plans.iter().enumerate() {
        let parent = match p.parent.as_deref() {
            None => ids.len(),
            Some(id) => *lookup.get(id)?,
        };
        children[parent].push(i);
    }
    let mut numbers = vec![String::new(); ids.len()];
    let mut queue = VecDeque::from([(ids.len(), 0)]);
    let mut visited = 0;
    while let Some((parent, depth)) = queue.pop_front() {
        for (index, &id) in children[parent].iter().enumerate() {
            if depth >= 16 {
                return None;
            }
            let n = index + 1;
            numbers[id] = if parent == ids.len() {
                n.to_string()
            } else {
                format!("{}.{n}", numbers[parent])
            };
            visited += 1;
            queue.push_back((id, depth + 1));
        }
    }
    (visited == ids.len()).then_some(numbers)
}

struct Network {
    order: Vec<usize>,
    previous: Vec<Vec<usize>>,
}

impl Network {
    fn new(ids: &[&str], plans: &[&TaskPlan]) -> Option<Self> {
        let lookup: HashMap<_, _> = ids.iter().enumerate().map(|(i, id)| (*id, i)).collect();
        let mut previous = vec![vec![]; ids.len()];
        let mut children = vec![vec![]; ids.len()];
        let mut queue = VecDeque::new();
        let mut remaining = vec![0; ids.len()];
        for (i, plan) in plans.iter().enumerate() {
            let mut seen = HashSet::new();
            for id in &plan.predecessors {
                if !seen.insert(id) {
                    return None;
                }
                let parent = *lookup.get(id.as_str())?;
                children[parent].push(i);
                previous[i].push(parent);
                remaining[i] += 1;
            }
            if remaining[i] == 0 {
                queue.push_back(i);
            }
        }
        let mut order = Vec::new();
        while let Some(i) = queue.pop_front() {
            order.push(i);
            for &child in &children[i] {
                remaining[child] -= 1;
                if remaining[child] == 0 {
                    queue.push_back(child);
                }
            }
        }
        (order.len() == ids.len()).then_some(Self { order, previous })
    }
    fn critical(&self, durations: &[u32]) -> Vec<bool> {
        let mut finish = vec![0u64; durations.len()];
        for &i in &self.order {
            finish[i] = self.previous[i]
                .iter()
                .map(|&p| finish[p])
                .max()
                .unwrap_or(0)
                + u64::from(durations[i]);
        }
        let longest = finish.iter().copied().max().unwrap_or(0);
        let mut critical: Vec<_> = finish.iter().map(|&f| f == longest).collect();
        for &i in self.order.iter().rev() {
            if critical[i] {
                for &p in &self.previous[i] {
                    critical[p] |= finish[p] + u64::from(durations[i]) == finish[i];
                }
            }
        }
        critical
    }
}

pub fn annotate(items: &mut [RenderItem]) {
    let mut groups: HashMap<String, Vec<usize>> = HashMap::new();
    let mut today = None;
    for (i, item) in items.iter_mut().enumerate() {
        let Some(task) = &mut item.task else { continue };
        let Some(t) = &mut task.timing else { continue };
        let now = today.get_or_insert_with(crate::engine::decoration::today);
        t.late = task.progress < 100 && task.end.as_str() < now.as_str();
        groups.entry(t.header.clone()).or_default().push(i);
    }
    for indices in groups.values_mut() {
        indices.sort_by(|a, b| items[*a].y.total_cmp(&items[*b].y));
        let task = |i: usize| items[indices[i]].task.as_ref().unwrap();
        let data = |i: usize| task(i).timing.as_ref().unwrap();
        let ids: Vec<_> = indices.iter().map(|&i| items[i].id.as_str()).collect();
        let plans: Vec<_> = (0..ids.len()).map(|i| &data(i).plan).collect();
        let outline = outline(&ids, &plans);
        let mut conflict = vec![true; ids.len()];
        let mut critical = vec![false; ids.len()];
        if let Some(net) = Network::new(&ids, &plans) {
            if !net.previous.iter().all(Vec::is_empty) {
                critical =
                    net.critical(&(0..ids.len()).map(|i| data(i).workdays).collect::<Vec<_>>());
            }
            for &i in &net.order {
                conflict[i] = net.previous[i]
                    .iter()
                    .any(|&p| task(p).end >= task(i).start);
            }
        }
        for (i, &slot) in indices.iter().enumerate() {
            let timing = items[slot].task.as_mut().unwrap().timing.as_mut().unwrap();
            timing.critical = critical[i];
            timing.conflict = conflict[i] || outline.is_none();
            timing.row = Some(i as u32);
            timing.outline = outline.as_ref().map(|numbers| numbers[i].clone());
        }
    }
}

pub fn edit(
    page: &Page,
    source: &str,
    mut plan: TaskPlan,
    cascade: bool,
    rollup: bool,
) -> Option<ops::ChangeSet> {
    let Element::Shape(item) = page.elements.iter().find(|e| e.base().id == source)? else {
        return None;
    };
    let base = item.task.as_ref()?;
    let axis = Axis::of(page, base)?;
    if plan.holidays.len() > 186 || plan.predecessors.len() > 512 {
        return None;
    }
    for raw in &plan.holidays {
        if !(axis.first..=axis.last).contains(&parse_date(raw)?) {
            return None;
        }
    }
    plan.holidays.sort();
    plan.holidays.dedup();
    let mut ids = Vec::new();
    let mut cells = Vec::new();
    let mut dates = Vec::new();
    let mut configs = Vec::new();
    for e in super::rows(page, base) {
        let Element::Shape(shape) = e else {
            return None;
        };
        let task = shape.task.as_ref()?;
        let range = axis.range(shape)?;
        let current = if shape.base.id == source {
            plan.clone()
        } else {
            task.plan.clone().unwrap_or_default()
        };
        dates.push(range);
        ids.push(shape.base.id.as_str());
        cells.push((e, shape));
        configs.push(current);
    }
    let plans = configs.iter().collect::<Vec<_>>();
    let numbers = outline(&ids, &plans)?;
    let net = Network::new(&ids, &plans)?;
    let original = dates.clone();
    if rollup {
        // 不能用部分可见任务缩短上级工期，也不能把不同月份的坐标混在一起算。
        if !ids.contains(&source)
            || page.elements.iter().any(|e| {
                matches!(e, Element::Shape(s) if s.task.as_ref().is_some_and(|t|
                t.header == base.header && (layers::is_hidden(page, e) || t.year != base.year
                    || t.month != base.month || s.base.rotation != 0.)))
            })
        {
            return None;
        }
        let lookup: HashMap<_, _> = ids.iter().enumerate().map(|(i, id)| (*id, i)).collect();
        let mut order: Vec<_> = (0..ids.len()).collect();
        order.sort_by_key(|&i| std::cmp::Reverse(numbers[i].matches('.').count()));
        let mut seen = vec![false; ids.len()];
        for i in order {
            let Some(parent) = plans[i].parent.as_deref() else {
                continue;
            };
            let p = *lookup.get(parent)?;
            dates[p] = if seen[p] {
                (dates[p].0.min(dates[i].0), dates[p].1.max(dates[i].1))
            } else {
                dates[i]
            };
            seen[p] = true;
        }
        // 保留手工排期，拒绝汇总新引入的前置冲突。
        for (i, previous) in net.previous.iter().enumerate() {
            if previous.iter().any(|&p| {
                dates[p].1 >= dates[i].0
                    && (original[p].1 < original[i].0
                        || dates[p] != original[p]
                        || dates[i] != original[i])
            }) {
                return None;
            }
        }
    }
    let mut changed = Vec::new();
    let mut affected = vec![false; ids.len()];
    for &i in &net.order {
        affected[i] = ids[i] == source
            || dates[i] != original[i]
            || (cascade && net.previous[i].iter().any(|&p| affected[p]));
        if !affected[i] {
            continue;
        }
        let (el, shape) = cells[i];
        let mut updated = shape.clone();
        if ids[i] == source {
            updated.task.as_mut()?.plan = Some(plan.clone());
        }
        if cascade {
            let mut start = dates[i].0;
            for &p in &net.previous[i] {
                start = start.max(dates[p].1.next_day()?);
            }
            let duration = configs[i].days(dates[i].0, dates[i].1).max(1);
            dates[i] = configs[i].schedule(start, duration, axis.last)?;
        }
        let next = dates[i];
        if next != original[i] {
            let b = &mut updated.base;
            let x = axis.x(next.0);
            let width = axis.x(next.1.next_day()?) - x;
            if b.rotation != 0.
                || b.group_id.is_some()
                || (b.protection.x && (b.x - x).abs() > 0.001)
                || ((b.protection.width || b.protection.aspect) && (b.width - width).abs() > 0.001)
            {
                return None;
            }
            b.x = x;
            b.width = width;
        }
        if &updated != shape {
            if layers::is_locked(page, el) {
                return None;
            }
            changed.push(Element::Shape(updated));
        }
    }
    ops::update_elements(page, &changed).ok()
}

pub(super) fn validate(ids: &[&str], configs: &[TaskPlan]) -> Option<()> {
    let plans = configs.iter().collect::<Vec<_>>();
    outline(ids, &plans)?;
    Network::new(ids, &plans)?;
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn plan(ids: &[&str]) -> TaskPlan {
        TaskPlan {
            predecessors: ids.iter().map(|id| id.to_string()).collect(),
            ..Default::default()
        }
    }
    #[test]
    fn independent_outline_rejects_parent_cycles() {
        let mut child = plan(&[]);
        child.parent = Some("a".into());
        let mut grandchild = plan(&[]);
        grandchild.parent = Some("b".into());
        let ids = ["a", "b", "c", "d"];
        assert_eq!(
            outline(&ids, &[&plan(&[]), &child, &grandchild, &child]).unwrap(),
            ["1", "1.1", "1.1.1", "1.2"]
        );
        assert!(outline(&ids, &[&grandchild, &child, &plan(&[]), &child]).is_none());
    }
    #[test]
    fn longest_parallel_paths_and_cycles() {
        let ids = ["a", "b", "c", "d"];
        let graph = Network::new(
            &ids,
            &[&plan(&[]), &plan(&["a"]), &plan(&["a"]), &plan(&["b", "c"])],
        )
        .unwrap();
        assert_eq!(graph.critical(&[2, 3, 1, 2]), [true, true, false, true]);
        assert_eq!(graph.critical(&[2, 3, 3, 2]), [true, true, true, true]);
        assert!(Network::new(
            &ids,
            &[&plan(&["b"]), &plan(&["a"]), &plan(&[]), &plan(&[])]
        )
        .is_none());
    }
    #[test]
    fn calendar_skips_weekend_and_leap_day() {
        let plan = TaskPlan {
            weekdays: true,
            holidays: vec!["2024-02-29".into()],
            predecessors: vec![],
            parent: None,
        };
        let day = |s| parse_date(s).unwrap();
        assert_eq!(
            plan.schedule(day("2024-02-29"), 2, day("2024-03-05")),
            Some((day("2024-03-01"), day("2024-03-04")))
        );
        assert!(plan
            .schedule(day("2024-02-29"), 2, day("2024-03-03"))
            .is_none());
    }
}
