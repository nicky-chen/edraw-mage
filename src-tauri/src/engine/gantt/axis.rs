//! 跨月调整任务时保留公历日期语义。刻度是表头自己的渲染路径，不增加可选元素。
use super::*;
use std::fmt::Write;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/GanttScale.ts")]
pub enum GanttScale {
    #[default]
    Month,
    Week,
    Day,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/GanttHeader.ts")]
pub struct GanttHeader {
    pub(super) year: i32,
    pub(super) month: u8,
    pub(super) scale: GanttScale,
}

impl GanttHeader {
    pub fn ticks(self, width: f64, height: f64) -> Option<String> {
        if self.scale == GanttScale::Month {
            return None;
        }
        let month = Month::try_from(self.month).ok()?;
        let first = Date::from_calendar_date(self.year, month, 1).ok()?;
        let days = month.length(self.year);
        let step = width / f64::from(days);
        let mut path = String::new();
        for i in 0..days {
            let monday = (first.weekday().number_days_from_monday() + i).is_multiple_of(7);
            if monday || self.scale == GanttScale::Day {
                let x = f64::from(i) * step;
                let w = (step * 0.3).min(if monday { 1.25 } else { 0.65 });
                let y = height * if monday { 0.78 } else { 0.89 };
                write!(path, "M{x} {height} V{y} H{} V{height} Z", x + w).ok()?;
            }
        }
        Some(path)
    }
}

impl Axis {
    pub(super) fn with_first(&self, first: Date, months: u8) -> Option<Self> {
        if !(1..=9998).contains(&first.year()) || months > 24 {
            return None;
        }
        let (y, m) = month_at(first, months);
        let last = Date::from_calendar_date(y, m, 1).ok()?.previous_day()?;
        Some(Self {
            first,
            last,
            months,
            ..*self
        })
    }

    fn remap(&self, next: &Self, day: Date, shift: bool, end: bool) -> Option<Date> {
        if !(self.first..=self.last).contains(&day) {
            return None;
        }
        if !shift {
            return (next.first..=next.last).contains(&day).then_some(day);
        }
        let offset =
            (day.year() - self.first.year()) * 12 + day.month() as i32 - self.first.month() as i32;
        let (y, m) = month_at(next.first, offset.try_into().ok()?);
        let last = m.length(y);
        let d = if end && day.day() == day.month().length(day.year()) {
            last
        } else {
            day.day().min(last)
        };
        Date::from_calendar_date(y, m, d).ok()
    }
}

fn near(a: f64, b: f64) -> bool {
    (a - b).abs() < 0.01
}

fn editable(page: &Page, e: &Element) -> bool {
    !layers::is_locked(page, e) && !layers::is_hidden(page, e) && e.base().group_id.is_none()
}

pub(super) fn change(
    page: &Page,
    task: &TaskBar,
    first: &str,
    scale: GanttScale,
    shift: bool,
) -> Option<ops::ChangeSet> {
    let old = Axis::of(page, task)?;
    let next = old.with_first(parse_date(&format!("{first}-01"))?, old.months)?;
    let header = page.elements.iter().find(|e| e.base().id == task.header)?;
    let base = header.base();
    let mut changes = Vec::new();
    // 旧文档只有首格 ID。整行位置、尺寸和旧标签都吻合时才更新，拒绝歧义。
    for i in 0..old.months {
        let mut found = page.elements.iter().filter(|e| {
            let b = e.base();
            b.layer_id == base.layer_id
                && near(b.y, base.y)
                && near(b.x, old.left + f64::from(i) * old.cell)
                && near(b.width, base.width)
                && near(b.height, base.height)
        });
        let cell = found.next()?;
        let Element::Shape(s) = cell else { return None };
        if found.next().is_some()
            || !editable(page, cell)
            || s.base.rotation != 0.
            || s.base.protection.text
            || s.base.protection.style
            || s.shape != ShapeKind::Rectangle
            || s.stencil.is_some()
            || s.outline.is_some()
            || s.task.is_some()
        {
            return None;
        }
        let (y, m) = month_at(old.first, i);
        let mut copy = s.clone();
        let text = &mut copy.text.as_mut()?.content;
        if *text != format!("{} 月", m as u8)
            && *text != format!("{y:04}-{:02}", m as u8)
            && *text != format!("{y}-{:02}", m as u8)
        {
            return None;
        }
        let (year, month) = month_at(next.first, i);
        *text = format!("{year:04}-{:02}", month as u8);
        copy.gantt_header = Some(GanttHeader {
            year,
            month: month as u8,
            scale,
        });
        changes.push(Element::Shape(copy));
    }
    for e in &page.elements {
        let Element::Shape(s) = e else { continue };
        let Some(t) = s.task.as_ref().filter(|t| t.header == task.header) else {
            continue;
        };
        if !editable(page, e)
            || t.year != task.year
            || t.month != task.month
            || t.months.unwrap_or(6) != old.months
        {
            return None;
        }
        if old.first == next.first {
            continue;
        }
        let p = &s.base.protection;
        if s.base.rotation != 0.
            || p.x
            || p.width
            || p.aspect
            || s.base.x < old.left - 0.01
            || s.base.x + s.base.width > old.left + f64::from(old.months) * old.cell + 0.01
        {
            return None;
        }
        let (start, end) = old.range(s)?;
        let start = old.remap(&next, start, shift, false)?;
        let end = old.remap(&next, end, shift, true)?;
        let mut copy = s.clone();
        copy.base.x = next.x(start);
        copy.base.width = next.x(end.next_day()?) - copy.base.x;
        let updated = copy.task.as_mut()?;
        updated.year = next.first.year();
        updated.month = next.first.month() as u8;
        if let Some(plan) = updated.plan.as_mut() {
            for holiday in &mut plan.holidays {
                *holiday = old
                    .remap(&next, parse_date(holiday)?, shift, false)?
                    .to_string();
            }
            plan.holidays.sort();
            plan.holidays.dedup();
        }
        changes.push(Element::Shape(copy));
    }
    if old.first != next.first {
        today_marker(page, header, &old, &next, &mut changes)?;
    }
    ops::update_elements(page, &changes).ok()
}

// 旧模板把今天画成单独的文字与竖条，只接管成对且仍符合模板位置和比例的标记。
pub(super) fn today_marker(
    page: &Page,
    header: &Element,
    old: &Axis,
    next: &Axis,
    changes: &mut Vec<Element>,
) -> Option<()> {
    let base = header.base();
    let unit = base.height / 28.;
    let center = |e: &Element| e.base().x + e.base().width / 2.;
    let mut labels = page.elements.iter().filter(|e| {
        let b = e.base();
        matches!(e,Element::Text(t) if matches!(t.text.content.as_str(),"今天"|"← 今天"|"今天 →"))
            && b.layer_id == base.layer_id
            && b.rotation == 0.
            && near(b.y, base.y - 24. * unit)
            && near(b.width, 40. * unit)
            && center(e) >= old.left - 0.01
            && center(e) <= old.left + old.cell * f64::from(old.months) + 0.01
    });
    let Some(label) = labels.next() else {
        return Some(());
    };
    let mut lines = page.elements.iter().filter(|e| {
        let b = e.base();
        matches!(e,Element::Shape(s) if s.shape == ShapeKind::Rectangle && s.task.is_none())
            && b.layer_id == base.layer_id
            && b.rotation == 90.
            && near(center(e), center(label))
            && near(b.width, 246. * unit)
            && near(b.height, 2. * unit)
            && near(b.y + b.height / 2., base.y + 157. * unit)
    });
    let Some(line) = lines.next() else {
        return Some(());
    };
    if labels.next().is_some() || lines.next().is_some() {
        return None;
    }
    let today = parse_date(&crate::engine::decoration::today())?;
    let (x, caption) = if today < next.first {
        (next.left, "← 今天")
    } else if today > next.last {
        (next.left + next.cell * f64::from(next.months), "今天 →")
    } else {
        (next.x(today), "今天")
    };
    let dx = x - center(label);
    if [label, line]
        .iter()
        .any(|e| !editable(page, e) || e.base().protection.x)
        || label.base().protection.text
    {
        return None;
    }
    let Element::Text(mut text) = ops::move_element(label, dx, 0.) else {
        return None;
    };
    text.text.content = caption.into();
    changes.push(Element::Text(text));
    changes.push(ops::move_element(line, dx, 0.));
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;

    fn bars(page: &Page) -> Vec<&ShapeElement> {
        page.elements
            .iter()
            .filter_map(|e| match e {
                Element::Shape(s) if s.task.is_some() => Some(s),
                _ => None,
            })
            .collect()
    }

    fn set(page: &Page, first: &str, scale: GanttScale, shift: bool) -> Option<ops::ChangeSet> {
        change(page, bars(page)[0].task.as_ref()?, first, scale, shift)
    }

    #[test]
    fn ticks_and_dates_survive_extension_and_reverse_in_one_step() {
        let mut doc = templates::document_of("chart_gantt").unwrap();
        let before = doc.pages[0].clone();
        let step = set(&before, "2024-01", GanttScale::Day, true).unwrap();
        step.apply(&mut doc).unwrap();
        let jan = doc.pages[0].clone();
        let rows = bars(&jan);
        let first = view(&jan, rows[0]).unwrap();
        assert_eq!(first.start, "2024-01-01");
        assert_eq!(view(&jan, rows[1]).unwrap().end, "2024-02-29");
        assert_eq!(first.scale, Some(GanttScale::Day));
        let header = |page: &Page, month| {
            page.elements
                .iter()
                .find_map(|e| match e {
                    Element::Shape(s) => s.gantt_header.filter(|h| h.month == month),
                    _ => None,
                })
                .unwrap()
        };
        assert_eq!(
            header(&jan, 2)
                .ticks(92., 28.)
                .unwrap()
                .matches('M')
                .count(),
            29
        );
        let week = set(&jan, "2024-01", GanttScale::Week, false).unwrap();
        week.apply(&mut doc).unwrap();
        assert_eq!(bars(&doc.pages[0]), rows);
        assert_eq!(
            header(&doc.pages[0], 2)
                .ticks(92., 28.)
                .unwrap()
                .matches('M')
                .count(),
            4
        );
        let extend = extend_months(&doc.pages[0], rows[0].task.as_ref().unwrap(), 12).unwrap();
        extend.apply(&mut doc).unwrap();
        assert_eq!(header(&doc.pages[0], 12).scale, GanttScale::Week);
        let back = set(&doc.pages[0], "2023-12", GanttScale::Month, false).unwrap();
        back.apply(&mut doc).unwrap();
        let updated = bars(&doc.pages[0])[0];
        let after = view(&doc.pages[0], updated).unwrap();
        assert_eq!((after.start, after.end), (first.start, first.end));
        assert!(updated.base.x > rows[0].base.x);
        assert!(header(&doc.pages[0], 2).ticks(92., 28.).is_none());
        for undo in [back, extend, week, step] {
            undo.invert().apply(&mut doc).unwrap();
        }
        assert_eq!(doc.pages[0], before);
    }

    #[test]
    fn calendar_exceptions_clamp_and_deduplicate_and_today_moves_to_boundary() {
        let mut doc = templates::document_of("chart_gantt").unwrap();
        set(&doc.pages[0], "2024-01", GanttScale::Month, true)
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        let page = &mut doc.pages[0];
        let first = page
            .elements
            .iter_mut()
            .find_map(|e| match e {
                Element::Shape(s) => s.task.as_mut(),
                _ => None,
            })
            .unwrap();
        first.plan = Some(TaskPlan {
            holidays: vec!["2024-01-30".into(), "2024-01-31".into()],
            ..Default::default()
        });
        set(page, "2024-02", GanttScale::Day, true)
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        assert_eq!(
            bars(&doc.pages[0])[0]
                .task
                .as_ref()
                .unwrap()
                .plan
                .as_ref()
                .unwrap()
                .holidays,
            ["2024-02-29"]
        );
        set(&doc.pages[0], "9000-02", GanttScale::Week, true)
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        let page = &doc.pages[0];
        let today = page
            .elements
            .iter()
            .find(|e| matches!(e,Element::Text(t) if t.text.content=="← 今天"))
            .unwrap()
            .base();
        assert!(near(today.x + today.width / 2., bars(page)[0].base.x));
    }

    #[test]
    fn invalid_axis_or_partial_edits_are_rejected() {
        let mut doc = templates::document_of("chart_gantt").unwrap();
        let page = &mut doc.pages[0];
        for month in ["2024-13", "2024-2", "0000-01", "9999-01"] {
            assert!(set(page, month, GanttScale::Week, true).is_none());
        }
        assert!(set(page, "9000-01", GanttScale::Day, false).is_none());
        let id = bars(page)[0].task.as_ref().unwrap().header.clone();
        let idx = page
            .elements
            .iter()
            .position(|e| e.base().id == id)
            .unwrap();
        if let Element::Shape(s) = &mut page.elements[idx + 1] {
            s.base.locked = true;
        }
        assert!(set(page, "2023-11", GanttScale::Week, true).is_none());
        if let Element::Shape(s) = &mut page.elements[idx + 1] {
            s.base.locked = false;
        }
        if let Element::Shape(s) = &mut page.elements[idx + 3] {
            s.text.as_mut().unwrap().content = "我的标题".into();
        }
        assert!(set(page, "2023-11", GanttScale::Week, true).is_none());
    }
}
