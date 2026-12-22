//! 只处理有独立轴线的时间线。每个刻度下的文字、引线和图标共同换边与移动。
use super::*;
use crate::engine::{
    geom::{element_bounds, element_center, Point},
    protection::base_mut,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TimelineSide.ts")]
pub enum TimelineSide {
    Keep,
    Alternate,
    Before,
    After,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TimelineLayout.ts")]
pub struct TimelineLayout {
    pub vertical: bool,
    pub spacing: f64,
    pub weight: f64,
    pub side: TimelineSide,
}

fn field<'a>(e: &'a Element, series: &str) -> Option<&'a TimelineField> {
    e.base().timeline.as_deref().filter(|f| f.series == series)
}
fn axis<'a>(page: &'a Page, series: &str) -> Option<&'a Element> {
    page.elements
        .iter()
        .find(|e| field(e, series).is_some_and(|f| f.role == TimelineRole::Axis))
}
fn along(p: Point, vertical: bool) -> f64 {
    if vertical {
        p.y
    } else {
        p.x
    }
}
pub(super) fn read(page: &Page, series: &str, count: u8) -> Option<TimelineLayout> {
    if count < 2 {
        return None;
    }
    let a = axis(page, series)?;
    let vertical = element_bounds(a.base()).height() > element_bounds(a.base()).width();
    let date = |index| {
        page.elements
            .iter()
            .find(|e| {
                field(e, series).is_some_and(|f| f.role == TimelineRole::Date && f.index == index)
            })
            .map(|e| along(element_center(e.base()), vertical))
    };
    let spacing = (date(count - 1)? - date(0)?) / f64::from(count - 1);
    (spacing > 0.).then_some(TimelineLayout {
        vertical,
        spacing,
        weight: a.base().height,
        side: TimelineSide::Keep,
    })
}

pub(super) fn apply(
    page: &Page,
    data: &TimelineData,
    before: TimelineLayout,
    next: TimelineLayout,
    changes: &mut Vec<Element>,
) -> Option<()> {
    if before.vertical != next.vertical
        || !next.spacing.is_finite()
        || !next.weight.is_finite()
        || !(1.0..=4096.).contains(&next.spacing)
        || !(0.25..=64.).contains(&next.weight)
    {
        return None;
    }
    let a = axis(page, &data.series)?;
    let origin = element_center(a.base());
    let vertical = before.vertical;
    let offset = |e: &Element| along(element_center(e.base()).sub(origin), !vertical);
    let mut signs = vec![1.; data.rows.len()];
    let mut blocks = vec![None::<crate::engine::geom::Bounds>; data.rows.len()];
    for e in &page.elements {
        let Some(f) = field(e, &data.series) else {
            continue;
        };
        if layers::is_locked(page, e)
            || layers::is_hidden(page, e)
            || e.base().group_id.is_some()
            || !e.base().protection.is_empty()
        {
            return None;
        }
        let i = f.index as usize;
        if f.role == TimelineRole::Event {
            let positive = offset(e) >= 0.;
            let requested = match next.side {
                TimelineSide::Keep => positive,
                TimelineSide::Alternate => i.is_multiple_of(2),
                TimelineSide::Before => false,
                TimelineSide::After => true,
            };
            if positive != requested {
                *signs.get_mut(i)? = -1.;
            }
        }
        // 事件与备注构成一组。项目时间线中日期也在同一组，翻到另一侧时保持阅读顺序。
        if matches!(f.role, TimelineRole::Event | TimelineRole::Note)
            || (f.role == TimelineRole::Date && data.rows.get(i)?.note.is_none())
        {
            let rect = element_bounds(e.base());
            let block = blocks.get_mut(i)?;
            *block = Some(block.map_or(rect, |b| b.union(rect)));
        }
    }
    let step = next.spacing - before.spacing;
    let mut labels = Vec::new();
    for e in &page.elements {
        let Some(f) = field(e, &data.series) else {
            continue;
        };
        let mut n = changes
            .iter()
            .find(|v| v.base().id == e.base().id)
            .unwrap_or(e)
            .clone();
        let b = base_mut(&mut n);
        if f.role == TimelineRole::Axis {
            let length = step * (data.rows.len() - 1) as f64;
            if b.width + length <= 0. {
                return None;
            }
            b.x += if vertical { -length / 2. } else { 0. };
            b.y += if vertical { length / 2. } else { 0. } + (b.height - next.weight) / 2.;
            b.width += length;
            b.height = next.weight;
        } else {
            let i = f.index as usize;
            let d = step * i as f64;
            let relative = if matches!(f.role, TimelineRole::Event | TimelineRole::Note)
                || (f.role == TimelineRole::Date && data.rows.get(i)?.note.is_none())
            {
                along(blocks.get(i)?.as_ref()?.center().sub(origin), !vertical)
            } else {
                offset(e)
            };
            let shift = (signs.get(i)? - 1.) * relative;
            if vertical {
                b.translate(shift, d);
            } else {
                b.translate(d, shift);
            }
            if matches!(
                f.role,
                TimelineRole::Date
                    | TimelineRole::Event
                    | TimelineRole::Note
                    | TimelineRole::Icon
                    | TimelineRole::Photo
            ) {
                let area = element_bounds(b);
                if labels
                    .iter()
                    .any(|(other, r)| *other != i && area.intersects(*r))
                {
                    return None;
                }
                labels.push((i, area));
            }
        }
        if let Some(current) = changes.iter_mut().find(|v| v.base().id == e.base().id) {
            *current = n;
        } else if n != *e {
            changes.push(n);
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;

    #[test]
    fn independent_axes_reflow_without_changing_contents_and_undo_together() {
        for template in [
            "common_timeline",
            "timeline_h_dot",
            "timeline_h_pin",
            "timeline_h_icon",
            "timeline_h_photo",
            "timeline_v_dot",
            "timeline_v_pin",
            "timeline_v_icon",
            "timeline_v_photo",
        ] {
            let mut doc = templates::document_of(template).unwrap();
            let original = doc.clone();
            for side in [
                TimelineSide::Before,
                TimelineSide::After,
                TimelineSide::Alternate,
            ] {
                let p = &doc.pages[0];
                let selected = p.elements.iter().collect::<Vec<_>>();
                let mut data = selection(p, &selected).unwrap();
                let mut config = data.layout.unwrap();
                config.spacing += 20.;
                config.weight = 3.;
                config.side = side;
                data.layout = Some(config);
                data.rows[0].event = "确认版本".into();
                let change = edit(p, &selected, &data).unwrap_or_else(|| panic!("{template}"));
                change.apply(&mut doc).unwrap();
                let p = &doc.pages[0];
                let axis_center = element_center(axis(p, &data.series).unwrap().base());
                let after = selection(p, &p.elements.iter().collect::<Vec<_>>()).unwrap();
                assert_eq!(after.rows, data.rows);
                assert!((after.layout.unwrap().spacing - config.spacing).abs() < 1e-6);
                assert_eq!(after.layout.unwrap().weight, 3.);
                for e in &p.elements {
                    if let Some(f) =
                        field(e, &data.series).filter(|f| f.role == TimelineRole::Event)
                    {
                        let delta =
                            along(element_center(e.base()).sub(axis_center), !config.vertical);
                        assert_eq!(
                            delta > 0.,
                            side == TimelineSide::After
                                || (side == TimelineSide::Alternate && f.index % 2 == 0),
                            "{template}"
                        );
                    }
                }
                change.invert().apply(&mut doc).unwrap();
                assert_eq!(doc, original);
            }
        }
    }

    #[test]
    fn unsafe_spacing_and_protected_layout_leave_timeline_intact() {
        let mut doc = templates::document_of("timeline_h_pin").unwrap();
        let p = &mut doc.pages[0];
        let mut data = selection(p, &p.elements.iter().collect::<Vec<_>>()).unwrap();
        let layout = data.layout.as_mut().unwrap();
        layout.spacing = 1.;
        layout.side = TimelineSide::Before;
        assert!(edit(p, &p.elements.iter().collect::<Vec<_>>(), &data).is_none());
        data.layout.as_mut().unwrap().spacing = 200.;
        base_mut(&mut p.elements[0]).locked = true;
        assert!(edit(p, &p.elements.iter().collect::<Vec<_>>(), &data).is_none());
    }
}
