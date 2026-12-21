//! 事件的内容取自真实图元，元数据只记录哪些字段属于同一个时间线。
use super::{
    layers,
    model::{Element, Page},
    ops,
};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TimelineRole.ts")]
pub enum TimelineRole {
    Date,
    Event,
    Note,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TimelineField.ts")]
pub struct TimelineField {
    pub series: String,
    pub index: u8,
    pub count: u8,
    pub role: TimelineRole,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TimelineRow.ts")]
pub struct TimelineRow {
    pub date: String,
    pub event: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TimelineData.ts")]
pub struct TimelineData {
    pub series: String,
    pub rows: Vec<TimelineRow>,
}

fn content(element: &Element) -> Option<&str> {
    match element {
        Element::Shape(s) => Some(s.text.as_ref().map_or("", |text| text.content.as_str())),
        Element::Text(t) => Some(&t.text.content),
        _ => None,
    }
}

pub fn selection(page: &Page, selected: &[&Element]) -> Option<TimelineData> {
    let mut fields = selected.iter().filter_map(|e| e.base().timeline.as_deref());
    let first = fields.next()?;
    if !(1..=64).contains(&first.count)
        || first.series.is_empty()
        || fields.any(|f| f.series != first.series)
    {
        return None;
    }
    let mut cells = vec![[None; 3]; first.count as usize];
    for e in &page.elements {
        let Some(f) = e
            .base()
            .timeline
            .as_ref()
            .filter(|f| f.series == first.series)
        else {
            continue;
        };
        if f.count != first.count || layers::is_hidden(page, e) {
            return None;
        }
        let slot = &mut cells.get_mut(f.index as usize)?[f.role as usize];
        if slot.replace(content(e)?).is_some() {
            return None;
        }
    }
    let rows = cells
        .into_iter()
        .map(|[date, event, note]| {
            Some(TimelineRow {
                date: date?.into(),
                event: event?.into(),
                note: note.map(str::to_owned),
            })
        })
        .collect::<Option<_>>()?;
    Some(TimelineData {
        series: first.series.clone(),
        rows,
    })
}

pub fn edit(page: &Page, selected: &[&Element], data: &TimelineData) -> Option<ops::ChangeSet> {
    let before = selection(page, selected)?;
    if data.series != before.series
        || data.rows.len() != before.rows.len()
        || data
            .rows
            .iter()
            .zip(&before.rows)
            .any(|(a, b)| a.note.is_some() != b.note.is_some())
    {
        return None;
    }
    let mut changes = Vec::new();
    for e in &page.elements {
        let Some(f) = e
            .base()
            .timeline
            .as_ref()
            .filter(|f| f.series == data.series)
        else {
            continue;
        };
        let row = data.rows.get(f.index as usize)?;
        let value = match f.role {
            TimelineRole::Date => &row.date,
            TimelineRole::Event => &row.event,
            TimelineRole::Note => row.note.as_ref()?,
        };
        if value == content(e)? {
            continue;
        }
        if layers::is_locked(page, e)
            || e.base().protection.text
            || value.chars().count() > 256
            || value.chars().any(char::is_control)
        {
            return None;
        }
        let mut updated = e.clone();
        let text = match &mut updated {
            Element::Shape(s) => s
                .text
                .get_or_insert_with(|| super::model::TextProps::new("", Default::default())),
            Element::Text(t) => &mut t.text,
            _ => return None,
        };
        text.content.clone_from(value);
        changes.push(updated);
    }
    ops::update_elements(page, &changes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{protection::base_mut, templates};
    #[test]
    fn all_presets_have_distinct_editable_events() {
        for id in [
            "common_timeline",
            "timeline_h_arrow",
            "timeline_h_step",
            "timeline_h_dot",
            "timeline_h_pin",
            "timeline_h_icon",
            "timeline_h_photo",
            "timeline_h_range",
            "timeline_v_dot",
            "timeline_v_pin",
            "timeline_v_icon",
            "timeline_v_photo",
        ] {
            let mut page = templates::document_of(id).unwrap().pages.remove(0);
            let data = selection(&page, &page.elements.iter().collect::<Vec<_>>()).expect(id);
            assert_eq!(
                data.rows.len(),
                if id == "common_timeline" {
                    6
                } else if id.starts_with("timeline_v") {
                    3
                } else {
                    5
                }
            );
            let copy = ops::clone_elements(&page, &page.elements, 0., 0.);
            let copied = selection(
                &Page {
                    elements: copy.clone(),
                    ..page.clone()
                },
                &copy.iter().collect::<Vec<_>>(),
            )
            .unwrap();
            assert_ne!(data.series, copied.series);
            assert_eq!(data.rows, copied.rows);
            let mut changed = data.clone();
            changed.rows[0].event = "首项".into();
            changed.rows[1].date = "2031".into();
            let field = page
                .elements
                .iter()
                .position(|e| {
                    e.base()
                        .timeline
                        .as_ref()
                        .is_some_and(|f| f.index == 1 && f.role == TimelineRole::Date)
                })
                .unwrap();
            let changes = edit(&page, &[&page.elements[field]], &changed).unwrap();
            assert_eq!(changes.elements.len(), 2);
            base_mut(&mut page.elements[field]).protection.text = true;
            assert!(edit(&page, &[&page.elements[field]], &changed).is_none());
            base_mut(&mut page.elements[field]).protection.text = false;
            ops::apply_elements(&mut page.elements, &changes.elements);
            assert_eq!(selection(&page, &[&page.elements[field]]).unwrap(), changed);
            page.elements.remove(field);
            assert!(selection(&page, &page.elements.iter().collect::<Vec<_>>()).is_none());
        }
    }
}
