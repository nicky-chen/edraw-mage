//! 事件的内容取自真实图元，元数据只记录哪些字段属于同一个时间线。
use super::{
    layers,
    model::{Element, Page},
    ops,
};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
mod layout;
pub use layout::TimelineLayout;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TimelineRole.ts")]
pub enum TimelineRole {
    Date,
    Event,
    Note,
    /// 关联定位，不占用文字字段，也不参与内容改写。
    Marker,
    Icon,
    Photo,
    Axis,
    Leader,
    Pin,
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
    /// 行交换时携带原位置，在本系列内调换图标或照片。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub media_index: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TimelineData.ts")]
pub struct TimelineData {
    pub series: String,
    pub rows: Vec<TimelineRow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub focus_row: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub layout: Option<TimelineLayout>,
}

pub fn photo_slot(shape: &super::model::ShapeElement) -> bool {
    shape
        .base
        .timeline
        .as_ref()
        .is_some_and(|f| f.role == TimelineRole::Photo)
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
    let mut media = vec![None; first.count as usize];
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
        if matches!(
            f.role,
            TimelineRole::Marker | TimelineRole::Axis | TimelineRole::Leader | TimelineRole::Pin
        ) {
            continue;
        }
        if matches!(f.role, TimelineRole::Icon | TimelineRole::Photo) {
            if media.get_mut(f.index as usize)?.replace(f.index).is_some() {
                return None;
            }
            continue;
        }
        let slot = &mut cells.get_mut(f.index as usize)?[f.role as usize];
        if slot.replace(content(e)?).is_some() {
            return None;
        }
    }
    let rows = cells
        .into_iter()
        .zip(media)
        .map(|([date, event, note], media_index)| {
            Some(TimelineRow {
                media_index,
                date: date?.into(),
                event: event?.into(),
                note: note.map(str::to_owned),
            })
        })
        .collect::<Option<_>>()?;
    Some(TimelineData {
        series: first.series.clone(),
        layout: layout::read(page, &first.series, first.count),
        focus_row: (selected.len() == 1 && first.index < first.count).then_some(first.index),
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
    let mut order = vec![false; before.rows.len()];
    for (i, r) in data.rows.iter().enumerate() {
        let from = r.media_index.map(usize::from).unwrap_or(i);
        if std::mem::replace(order.get_mut(from)?, true)
            || before.rows[from].media_index.is_some() != before.rows[i].media_index.is_some()
        {
            return None;
        }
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
            TimelineRole::Marker
            | TimelineRole::Axis
            | TimelineRole::Leader
            | TimelineRole::Pin => continue,
            TimelineRole::Icon | TimelineRole::Photo => {
                let from = row.media_index.unwrap_or(f.index);
                if from == f.index {
                    continue;
                }
                let Element::Shape(target) = e else {
                    return None;
                };
                let Element::Shape(source) = page.elements.iter().find(|el| {
                    el.base().timeline.as_ref().is_some_and(|candidate| {
                        candidate.series == data.series
                            && candidate.index == from
                            && candidate.role == f.role
                    })
                })?
                else {
                    return None;
                };
                if layers::is_locked(page, e) || e.base().protection.style {
                    return None;
                }
                let mut updated = target.clone();
                updated.shape = source.shape;
                updated.outline = source.outline.clone();
                updated.stencil = source.stencil.clone();
                updated.photo = source.photo.clone();
                updated.style = source.style.clone();
                changes.push(Element::Shape(updated));
                continue;
            }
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
    if let Some(next) = data.layout {
        let previous = before.layout?;
        if previous != next {
            layout::apply(page, data, previous, next, &mut changes)?;
        }
    }
    ops::update_elements(page, &changes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{protection::base_mut, templates};
    #[test]
    fn media_moves_only_with_a_permutation_of_this_series() {
        for id in ["timeline_h_icon", "timeline_v_photo"] {
            let mut doc = templates::document_of(id).unwrap();
            let old = doc.clone();
            let page = &doc.pages[0];
            let fields = page.elements.iter().collect::<Vec<_>>();
            let mut data = selection(page, &fields).unwrap();
            data.rows[0].media_index = Some(1);
            assert!(edit(page, &fields, &data).is_none());
            data.rows[0].media_index = Some(0);
            data.rows.swap(0, 1);
            let change = edit(page, &fields, &data).unwrap();
            change.apply(&mut doc).unwrap();
            let after = &doc.pages[0];
            let updated = selection(after, &after.elements.iter().collect::<Vec<_>>()).unwrap();
            assert_eq!(updated.rows[0].event, data.rows[0].event);
            change.invert().apply(&mut doc).unwrap();
            assert_eq!(doc, old);
        }
    }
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
            for marker in page.elements.iter().filter(|e| {
                e.base().timeline.as_ref().is_some_and(|f| {
                    matches!(
                        f.role,
                        TimelineRole::Marker | TimelineRole::Icon | TimelineRole::Photo
                    )
                })
            }) {
                let view = selection(&page, &[marker]).unwrap();
                assert_eq!(
                    view.focus_row,
                    Some(marker.base().timeline.as_ref().unwrap().index)
                );
                assert_eq!(view.rows, data.rows);
            }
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
            changed.focus_row = Some(1);
            assert_eq!(selection(&page, &[&page.elements[field]]).unwrap(), changed);
            page.elements.remove(field);
            assert!(selection(&page, &page.elements.iter().collect::<Vec<_>>()).is_none());
        }
    }
}

mod interval;
pub(crate) use interval::{
    callout, drag_date, handles, insert_after, remove_event, reverse_arrow, shift_range,
};
