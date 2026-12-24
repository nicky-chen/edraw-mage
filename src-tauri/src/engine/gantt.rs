//! 任务以月表头为横轴，位置和宽度是时间的唯一真源。每个月占等宽一格，天数取公历实际值。
mod axis;
pub use axis::{GanttHeader, GanttScale};
mod plan;
mod schedule;
mod task_rows;
use super::model::{Element, Page, ShapeElement, ShapeKind};
use super::{layers, ops};
pub use plan::{annotate, TaskPlan, TaskTiming};
use serde::{Deserialize, Serialize};
use time::{Date, Duration, Month};
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TaskBar.ts")]
pub struct TaskBar {
    pub header: String,
    pub label: String,
    pub year: i32,
    pub month: u8,
    pub progress: u8,
    pub priority: u8,
    pub milestone: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub plan: Option<TaskPlan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub months: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TaskView.ts")]
pub struct TaskView {
    pub name: String,
    pub editable_name: bool,
    pub start: String,
    pub end: String,
    pub first: String,
    pub last: String,
    pub duration: u32,
    pub max_days: u32,
    pub latest_start: String,
    pub row_height: f64,
    pub progress: u8,
    pub priority: u8,
    pub milestone: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub timing: Option<Box<TaskTiming>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub months: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scale: Option<GanttScale>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TaskAction.ts")]
pub enum TaskAction {
    Name {
        value: String,
    },
    Start {
        value: String,
    },
    End {
        value: String,
    },
    Duration {
        days: u32,
    },
    Priority {
        value: u8,
    },
    Progress {
        value: u8,
    },
    Milestone {
        on: bool,
    },
    RowHeight {
        value: f64,
    },
    Duplicate,
    InsertRow {
        before: bool,
        child: bool,
        name: String,
    },
    RemoveRow,
    ChangeLevel {
        promote: bool,
    },
    Extend {
        months: u8,
    },
    Plan {
        plan: TaskPlan,
        cascade: bool,
    },
    Import {
        schedule: schedule::ScheduleFile,
    },
    Rollup {
        plan: TaskPlan,
    },
    Axis {
        first: String,
        scale: GanttScale,
        shift: bool,
    },
}

pub fn parse_date(value: &str) -> Option<Date> {
    if value.len() != 10 || !value.is_ascii() {
        return None;
    }
    let mut parts = value.split('-');
    let y = parts.next()?.parse().ok()?;
    let m = Month::try_from(parts.next()?.parse::<u8>().ok()?).ok()?;
    let d = parts.next()?.parse().ok()?;
    let date = Date::from_calendar_date(y, m, d).ok()?;
    (date.to_string() == value).then_some(date)
}

struct Axis {
    left: f64,
    cell: f64,
    first: Date,
    last: Date,
    months: u8,
    scale: GanttScale,
}
impl Axis {
    fn of(page: &Page, task: &TaskBar) -> Option<Self> {
        let header = page
            .elements
            .iter()
            .find(|e| e.base().id == task.header && !layers::is_hidden(page, e))?;
        let scale = match header {
            Element::Shape(s) => s.gantt_header.map(|h| h.scale).unwrap_or_default(),
            _ => return None,
        };
        let header = header.base();
        if header.width <= 0. || header.rotation != 0. || !(1..=9998).contains(&task.year) {
            return None;
        }
        let month = Month::try_from(task.month).ok()?;
        let first = Date::from_calendar_date(task.year, month, 1).ok()?;
        let months = task.months.unwrap_or(6);
        if !(6..=24).contains(&months) {
            return None;
        }
        let (y, m) = month_at(first, months);
        let last = Date::from_calendar_date(y, m, 1).ok()?.previous_day()?;
        Some(Self {
            months,
            scale,
            left: header.x,
            cell: header.width,
            first,
            last,
        })
    }

    fn date(&self, x: f64) -> Option<Date> {
        let n = ((x - self.left) / self.cell).clamp(0., f64::from(self.months));
        if n >= f64::from(self.months) {
            return self.last.next_day();
        }
        let idx = n.floor() as u8;
        let (year, month) = month_at(self.first, idx);
        let days = (n.fract() * f64::from(month.length(year))).round() as i64;
        Date::from_calendar_date(year, month, 1)
            .ok()?
            .checked_add(Duration::days(days))
    }

    fn x(&self, day: Date) -> f64 {
        let months =
            (day.year() - self.first.year()) * 12 + day.month() as i32 - self.first.month() as i32;
        self.left
            + self.cell
                * (f64::from(months)
                    + f64::from(day.day() - 1) / f64::from(day.month().length(day.year())))
    }

    fn range(&self, shape: &ShapeElement) -> Option<(Date, Date)> {
        let start = self.date(shape.base.x)?.min(self.last);
        let end = self
            .date(shape.base.x + shape.base.width)?
            .previous_day()?
            .max(start);
        Some((start, end))
    }
}

fn label<'a>(page: &'a Page, task: &TaskBar) -> Option<&'a Element> {
    page.elements.iter().find(|e| {
        e.base().id == task.label && matches!(e, Element::Text(_)) && !layers::is_hidden(page, e)
    })
}

fn rows<'a>(page: &'a Page, task: &TaskBar) -> Vec<&'a Element> {
    let mut bars: Vec<_> = page
        .elements
        .iter()
        .filter(|e| {
            matches!(e, Element::Shape(s) if s.task.as_ref().is_some_and(|t|t.header==task.header))
                && !layers::is_hidden(page, e)
        })
        .collect();
    bars.sort_by(|a, b| a.base().y.total_cmp(&b.base().y));
    bars
}

fn row_height(page: &Page, task: &TaskBar) -> f64 {
    let bars = rows(page, task);
    bars.windows(2)
        .map(|p| p[1].base().y - p[0].base().y)
        .find(|d| *d > 1.)
        .unwrap_or(36.)
}

fn resize_rows(page: &Page, task: &TaskBar, height: f64) -> Option<ops::ChangeSet> {
    if !(24.0..=1024.).contains(&height) {
        return None;
    }
    let bars = rows(page, task);
    let top = bars.first()?.base().y;
    let mut moved = Vec::new();
    for (i, bar) in bars.into_iter().enumerate() {
        let Element::Shape(s) = bar else { return None };
        let text = label(page, s.task.as_ref()?)?;
        if height < s.base.height.max(text.base().height) {
            return None;
        }
        let dy = top + i as f64 * height - s.base.y;
        if dy.abs() < 0.001 {
            continue;
        }
        for e in [bar, text] {
            if layers::is_locked(page, e) || e.base().group_id.is_some() || e.base().protection.y {
                return None;
            }
            moved.push(ops::move_element(e, 0., dy));
        }
    }
    ops::update_elements(page, &moved).ok()
}

pub fn view(page: &Page, shape: &ShapeElement) -> Option<TaskView> {
    let task = shape.task.as_ref()?;
    if shape.shape != ShapeKind::Rectangle || shape.stencil.is_some() || shape.outline.is_some() {
        return None;
    }
    let axis = Axis::of(page, task)?;
    let (start, end) = axis.range(shape)?;
    let (name, editable_name) = match label(page, task) {
        Some(e @ Element::Text(t)) => (
            t.text.content.clone(),
            !layers::is_locked(page, e) && !t.base.protection.text,
        ),
        _ => (String::new(), false),
    };
    Some(TaskView {
        name,
        editable_name,
        start: start.to_string(),
        end: end.to_string(),
        first: axis.first.to_string(),
        last: axis.last.to_string(),
        duration: (end - start).whole_days() as u32 + 1,
        max_days: (axis.last - start).whole_days() as u32 + 1,
        latest_start: (axis.last - (end - start)).to_string(),
        row_height: row_height(page, task),
        progress: task.progress.min(100),
        priority: task.priority.min(7),
        milestone: task.milestone,
        timing: Some(Box::new(plan::timing(task, start, end))),
        months: Some(axis.months),
        scale: Some(axis.scale),
    })
}

/// 进度条和里程碑都落在任务本身的框内，画布和导出使用同一条路径。
pub fn marker(shape: &ShapeElement) -> Option<String> {
    let task = shape.task.as_ref()?;
    let (w, h) = (shape.base.width, shape.base.height);
    let mut path = String::new();
    if task.progress > 0 {
        let width = w * f64::from(task.progress.min(100)) / 100.;
        path = format!("M0 {} H{width} V{h} H0 Z", h * 0.72);
    }
    if task.milestone {
        let d = w.min(h) * 0.32;
        let (x, y) = (w - d, h * 0.36);
        path.push_str(&format!(
            "M{x} {} L{w} {y} L{x} {} L{} {y} Z",
            y - d,
            y + d,
            x - d
        ));
    }
    (!path.is_empty()).then_some(path)
}

/// 按表头标识扩展同一排期的所有任务，原任务日期与坐标都不变。
fn extend_months(page: &Page, task: &TaskBar, months: u8) -> Option<ops::ChangeSet> {
    let old = Axis::of(page, task)?;
    if months <= old.months || !matches!(months, 9 | 12 | 18 | 24) {
        return None;
    }
    let extended = old.with_first(old.first, months)?;
    let header = page.elements.iter().find(|e| e.base().id == task.header)?;
    let Element::Shape(template) = header else {
        return None;
    };
    let base = &template.base;
    if layers::is_locked(page, header)
        || base.group_id.is_some()
        || base.protection.text
        || template.task.is_some()
    {
        return None;
    }
    let mut changes = Vec::new();
    for e in &page.elements {
        let Element::Shape(s) = e else { continue };
        let Some(t) = s.task.as_ref().filter(|t| t.header == task.header) else {
            continue;
        };
        if layers::is_locked(page, e)
            || layers::is_hidden(page, e)
            || t.year != task.year
            || t.month != task.month
            || t.months.unwrap_or(6) != old.months
        {
            return None;
        }
        let mut updated = s.clone();
        updated.task.as_mut()?.months = Some(months);
        changes.push(Element::Shape(updated));
    }
    let area = super::geom::Bounds::from_rect(
        old.left + old.cell * f64::from(old.months) + 0.01,
        base.y + 0.01,
        old.cell * f64::from(months - old.months) - 0.02,
        base.height - 0.02,
    );
    if page.elements.iter().any(|e| {
        !layers::is_hidden(page, e)
            && e.base().layer_id == base.layer_id
            && !matches!(e, Element::Connector(_))
            && super::geom::element_bounds(e.base()).intersects(area)
    }) {
        return None;
    }
    axis::today_marker(page, header, &old, &extended, &mut changes)?;
    let mut extra = vec![];
    for i in old.months..months {
        let (year, month) = month_at(old.first, i);
        let mut cell = ShapeElement::new(
            old.left + old.cell * f64::from(i),
            base.y,
            base.width,
            base.height,
            ShapeKind::Rectangle,
        );
        cell.base.layer_id = base.layer_id.clone();
        cell.style = template.style.clone();
        let mut text = template.text.clone()?;
        text.content = format!("{year:04}-{:02}", month as u8);
        cell.gantt_header = template.gantt_header.map(|h| GanttHeader {
            year,
            month: month as u8,
            scale: h.scale,
        });
        cell.text = Some(text);
        extra.push(Element::Shape(cell));
    }
    let mut next = page.elements.clone();
    ops::apply_elements(
        &mut next,
        &ops::update_elements(page, &changes).ok()?.elements,
    );
    ops::apply_elements(&mut next, &ops::insert_elements(page, &extra).elements);
    Some(ops::diff_elements(&page.id, &page.elements, &next))
}

fn month_at(first: Date, index: u8) -> (i32, Month) {
    let month = first.month();
    (
        first.year() + i32::from((month as u8 - 1 + index) / 12),
        month.nth_next(index % 12),
    )
}

pub fn edit(page: &Page, ids: &[String], action: TaskAction) -> Option<ops::ChangeSet> {
    let [id] = ids else { return None };
    let source = page.elements.iter().find(|e| e.base().id == *id)?;
    if layers::is_hidden(page, source) || layers::is_locked(page, source) {
        return None;
    }
    let Element::Shape(shape) = source else {
        return None;
    };
    let mut updated = shape.clone();
    let task = updated.task.as_mut()?;
    let view = view(page, shape)?;
    let p = &shape.base.protection;
    match action {
        TaskAction::Axis {
            first,
            scale,
            shift,
        } => return axis::change(page, task, &first, scale, shift),
        TaskAction::Extend { months } => return extend_months(page, task, months),
        TaskAction::InsertRow {
            before,
            child,
            name,
        } => return task_rows::insert(page, source, task, before, child, name),
        TaskAction::RemoveRow => return task_rows::remove(page, source, task),
        TaskAction::ChangeLevel { promote } => return task_rows::level(page, id, task, promote),
        TaskAction::Import { schedule } => return schedule::apply(page, task, schedule),
        TaskAction::Plan { plan, cascade } => return plan::edit(page, id, plan, cascade, false),
        TaskAction::Rollup { plan } => return plan::edit(page, id, plan, false, true),
        TaskAction::Name { value } => {
            if !view.editable_name || value.trim().is_empty() || value.chars().count() > 256 {
                return None;
            }
            let Element::Text(mut text) = label(page, task)?.clone() else {
                return None;
            };
            text.text.content = value;
            return ops::update_elements(page, &[Element::Text(text)]).ok();
        }
        TaskAction::RowHeight { value } => return resize_rows(page, task, value),
        TaskAction::Duplicate => {
            let text = label(page, task)?;
            if layers::is_locked(page, text)
                || text.base().group_id.is_some()
                || shape.base.group_id.is_some()
            {
                return None;
            }
            let last = rows(page, task).last()?.base();
            let dy = last.y + view.row_height.max(last.height + 4.) - source.base().y;
            let copies = ops::clone_elements(page, &[source.clone(), text.clone()], 0., dy);
            return Some(ops::insert_elements(page, &copies));
        }
        TaskAction::Progress { value } => task.progress = value.min(100),
        TaskAction::Priority { value } => task.priority = value.min(7),
        TaskAction::Milestone { on } => task.milestone = on,
        _ => {
            if shape.base.rotation != 0. || shape.base.group_id.is_some() {
                return None;
            }
            let axis = Axis::of(page, task)?;
            let (mut start, _) = axis.range(shape)?;
            let end;
            match action {
                TaskAction::Start { value } => {
                    start = parse_date(&value)?;
                    end = start.checked_add(Duration::days(i64::from(view.duration) - 1))?;
                }
                TaskAction::End { value } => end = parse_date(&value)?,
                TaskAction::Duration { days } if (1..=view.max_days).contains(&days) => {
                    end = start.checked_add(Duration::days(i64::from(days) - 1))?
                }
                _ => return None,
            }
            if start < axis.first || end < start || end > axis.last {
                return None;
            }
            let x = axis.x(start);
            let width = axis.x(end.next_day()?) - x;
            if (p.x && (x - shape.base.x).abs() > 0.001)
                || ((p.width || p.aspect) && (width - shape.base.width).abs() > 0.001)
            {
                return None;
            }
            updated.base.x = x;
            updated.base.width = width;
        }
    }
    ops::update_elements(page, &[Element::Shape(updated)]).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{model::Document, templates};
    fn sample() -> (Document, String) {
        let mut doc = templates::document_of("chart_gantt").unwrap();
        let bar = doc.pages[0]
            .elements
            .iter_mut()
            .find_map(|e| match e {
                Element::Shape(s) if s.task.is_some() => Some(s),
                _ => None,
            })
            .unwrap();
        let task = bar.task.as_mut().unwrap();
        task.year = 2023;
        task.month = 11;
        let id = bar.base.id.clone();
        (doc, id)
    }
    fn read(page: &Page, id: &str) -> TaskView {
        let Element::Shape(s) = page.elements.iter().find(|e| e.base().id == id).unwrap() else {
            panic!()
        };
        view(page, s).unwrap()
    }
    #[test]
    fn extend_across_years_preserves_dates_and_undoes_as_a_unit() {
        let mut doc = templates::document_of("chart_gantt").unwrap();
        for e in &mut doc.pages[0].elements {
            if let Element::Shape(s) = e {
                if let Some(t) = s.task.as_mut() {
                    t.year = 2023;
                    t.month = 11;
                }
            }
        }
        let page = doc.pages[0].clone();
        let id = page
            .elements
            .iter()
            .find(|e| matches!(e,Element::Shape(s) if s.task.is_some()))
            .unwrap()
            .base()
            .id
            .clone();
        let before = read(&page, &id);
        let extend = |page: &Page, months| {
            edit(
                page,
                std::slice::from_ref(&id),
                TaskAction::Extend { months },
            )
        };
        assert!(extend(&page, 25).is_none());
        let change = extend(&page, 12).unwrap();
        change.apply(&mut doc).unwrap();
        assert_eq!(read(&doc.pages[0], &id).last, "2024-10-31");
        assert_eq!(doc.pages[0].elements.len(), page.elements.len() + 6);
        let second = extend(&doc.pages[0], 24).unwrap();
        second.apply(&mut doc).unwrap();
        let after = read(&doc.pages[0], &id);
        assert_eq!((after.start, after.end), (before.start, before.end));
        assert_eq!(after.last, "2025-10-31");
        let long = edit(
            &doc.pages[0],
            std::slice::from_ref(&id),
            TaskAction::Duration { days: 550 },
        )
        .unwrap();
        long.apply(&mut doc).unwrap();
        assert_eq!(read(&doc.pages[0], &id).duration, 550);
        for step in [long, second, change] {
            step.invert().apply(&mut doc).unwrap();
        }
        assert_eq!(doc.pages[0], page);
        if let Element::Shape(s) = doc.pages[0]
            .elements
            .iter_mut()
            .rev()
            .find(|e| matches!(e,Element::Shape(s) if s.task.is_some()))
            .unwrap()
        {
            s.base.locked = true;
        }
        assert!(extend(&doc.pages[0], 9).is_none());
    }

    #[test]
    fn dates_roundtrip_across_year_and_leap_day() {
        let (mut doc, id) = sample();
        let ids = [id.clone()];
        let first = read(&doc.pages[0], &id);
        assert_eq!((&*first.first, &*first.last), ("2023-11-01", "2024-04-30"));
        for action in [
            TaskAction::Start {
                value: "2024-02-28".into(),
            },
            TaskAction::Duration { days: 3 },
        ] {
            edit(&doc.pages[0], &ids, action)
                .unwrap()
                .apply(&mut doc)
                .unwrap();
        }
        let task = read(&doc.pages[0], &id);
        assert_eq!(
            (&*task.start, &*task.end, task.duration),
            ("2024-02-28", "2024-03-01", 3)
        );
        let change = edit(
            &doc.pages[0],
            &ids,
            TaskAction::End {
                value: "2024-02-29".into(),
            },
        )
        .unwrap();
        change.apply(&mut doc).unwrap();
        assert_eq!(read(&doc.pages[0], &id).duration, 2);
        change.invert().apply(&mut doc).unwrap();
        assert_eq!(read(&doc.pages[0], &id), task);
        for value in ["2024-02-30", "2024-02-27", "2024-05-01", "文字"] {
            assert!(edit(
                &doc.pages[0],
                &ids,
                TaskAction::End {
                    value: value.into()
                }
            )
            .is_none());
        }
    }

    #[test]
    fn rollup_spans_leaf_dates_and_is_atomic() {
        let mut doc = templates::document_of("chart_gantt").unwrap();
        let ids: Vec<_> = doc.pages[0]
            .elements
            .iter()
            .filter_map(|e| match e {
                Element::Shape(s) if s.task.is_some() => Some(s.base.id.clone()),
                _ => None,
            })
            .collect();
        let child = |parent: usize| TaskPlan {
            parent: Some(ids[parent].clone()),
            ..Default::default()
        };
        for (i, parent) in [(1, 0), (2, 1)] {
            edit(
                &doc.pages[0],
                &ids[i..=i],
                TaskAction::Plan {
                    plan: child(parent),
                    cascade: false,
                },
            )
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        }
        let before = doc.pages[0].clone();
        let rollup = |page: &Page, plan| edit(page, &ids[4..=4], TaskAction::Rollup { plan });
        let mut locked = before.clone();
        let bar = locked
            .elements
            .iter_mut()
            .find(|e| e.base().id == ids[0])
            .unwrap();
        crate::engine::protection::base_mut(bar).locked = true;
        assert!(rollup(&locked, child(0)).is_none());
        let mut conflict = child(0);
        conflict.predecessors = vec![ids[0].clone()];
        assert!(rollup(&before, conflict).is_none());
        let change = rollup(&before, child(0)).unwrap();
        change.apply(&mut doc).unwrap();
        let start = read(&before, &ids[2]).start;
        let end = read(&before, &ids[4]).end;
        assert_eq!(read(&doc.pages[0], &ids[0]).start, start);
        assert_eq!(read(&doc.pages[0], &ids[0]).end, end);
        assert_eq!(read(&doc.pages[0], &ids[1]).end, read(&before, &ids[2]).end);
        assert_eq!(read(&doc.pages[0], &ids[2]), read(&before, &ids[2]));
        change.invert().apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0], before);
    }

    #[test]
    fn dependencies_cascade_atomically_remap_and_survive_undo() {
        let mut doc = templates::document_of("chart_gantt").unwrap();
        let ids: Vec<_> = doc.pages[0]
            .elements
            .iter()
            .filter(|e| matches!(e,Element::Shape(s) if s.task.is_some()))
            .map(|e| e.base().id.clone())
            .collect();
        let action = |parent: usize, cascade: bool| TaskAction::Plan {
            plan: TaskPlan {
                predecessors: vec![ids[parent].clone()],
                parent: Some(ids[parent].clone()),
                weekdays: true,
                holidays: vec![],
            },
            cascade,
        };
        let original = doc.pages[0].clone();
        let mut locked = original.clone();
        if let Some(Element::Shape(s)) = locked.elements.iter_mut().find(|e| e.base().id == ids[0])
        {
            s.base.protection.x = true;
        }
        assert!(edit(&locked, &ids[..1], action(1, true)).is_none());
        let change = edit(&original, &ids[..1], action(1, true)).unwrap();
        change.apply(&mut doc).unwrap();
        let page = &doc.pages[0];
        assert!(read(page, &ids[0]).start > read(page, &ids[1]).end);
        assert!(edit(page, &ids[1..2], action(0, false)).is_none());
        let snapshot = page.clone();
        let copy = ops::clone_elements(page, &page.elements, 0., 0.);
        let copied: Vec<_> = copy
            .iter()
            .filter_map(|e| match e {
                Element::Shape(s) if s.task.is_some() => Some(s),
                _ => None,
            })
            .collect();
        assert_eq!(
            copied[0]
                .task
                .as_ref()
                .unwrap()
                .plan
                .as_ref()
                .unwrap()
                .predecessors,
            [copied[1].base.id.clone()]
        );
        let delete = ops::delete_elements(page, &[&ids[1]]).unwrap();
        delete.apply(&mut doc).unwrap();
        assert!(read(&doc.pages[0], &ids[0])
            .timing
            .unwrap()
            .plan
            .predecessors
            .is_empty());
        delete.invert().apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0], snapshot);
        change.invert().apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0], original);
    }

    #[test]
    fn copies_refer_to_their_own_labels_and_protection_is_respected() {
        let (mut doc, id) = sample();
        let page = &doc.pages[0];
        let mut copy = page.clone();
        copy.elements = ops::clone_elements(page, &page.elements, 30., 15.);
        let bar = copy
            .elements
            .iter()
            .find(|e| matches!(e,Element::Shape(s) if s.task.is_some()))
            .unwrap();
        let ids = [bar.base().id.clone()];
        let original = read(page, &id);
        let mut copied = read(&copy, &ids[0]);
        assert_ne!(
            copied.timing.as_ref().unwrap().header,
            original.timing.as_ref().unwrap().header
        );
        copied
            .timing
            .as_mut()
            .unwrap()
            .header
            .clone_from(&original.timing.as_ref().unwrap().header);
        assert_eq!(copied, original);
        let change = edit(
            &copy,
            &ids,
            TaskAction::Name {
                value: "样例".into(),
            },
        )
        .unwrap();
        ops::apply_elements(&mut copy.elements, &change.elements);
        assert_eq!(read(&copy, &ids[0]).name, "样例");
        assert_ne!(read(page, &id).name, "样例");
        let page = &mut doc.pages[0];
        for e in &mut page.elements {
            if let Element::Shape(s) = e {
                s.base.protection.width = true;
            }
            if let Element::Text(t) = e {
                t.base.protection.text = true;
            }
        }
        assert!(edit(
            page,
            std::slice::from_ref(&id),
            TaskAction::Duration { days: 1 }
        )
        .is_none());
        assert!(edit(
            page,
            &[id],
            TaskAction::Name {
                value: "受保护".into()
            }
        )
        .is_none());
    }
}
