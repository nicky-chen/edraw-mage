use super::*;
use crate::engine::{
    gantt::parse_date,
    geom::{element_bounds, element_center, Point},
    model::new_id,
    protection::base_mut,
    structure::Info,
};

fn date<'a>(page: &'a Page, key: &str, index: u8) -> Option<&'a Element> {
    page.elements.iter().find(|e| {
        e.base()
            .timeline
            .as_ref()
            .is_some_and(|f| f.series == key && f.role == TimelineRole::Date && f.index == index)
    })
}
fn pair(page: &Page, source: &Element) -> Option<(Point, Point, bool)> {
    let f = source.base().timeline.as_ref()?;
    if f.count < 2 || f.index >= f.count - 1 || f.count > 64 {
        return None;
    }
    let get = |i| Some(element_center(date(page, &f.series, i)?.base()));
    let span = get(f.count - 1)?.sub(get(0)?);
    let vertical = span.y.abs() > span.x.abs();
    let a = get(f.index)?;
    let b = get(f.index + 1)?;
    if (if vertical {
        b.y - a.y
    } else if arrow_tip(page, &f.series).is_some() {
        (b.x - a.x).abs()
    } else {
        b.x - a.x
    }) < 4.
    {
        return None;
    }
    Some((a, b, vertical))
}
pub(crate) fn handles(page: &Page, e: &Element, out: &mut Info) {
    if let Some(f) = &e.base().timeline {
        out.reverse_timeline = arrow_tip(page, &f.series).is_some();
        out.pin = page
            .elements
            .iter()
            .find(|el| {
                el.base().timeline.as_ref().is_some_and(|g| {
                    g.series == f.series && g.index == f.index && g.role == TimelineRole::Pin
                })
            })
            .map(|el| element_center(el.base()));
    }
    let Some((a, b, vertical)) = pair(page, e) else {
        return;
    };
    let f = e.base().timeline.as_ref().unwrap();
    let iso = |i| {
        date(page, &f.series, i)
            .and_then(content)
            .and_then(parse_date)
    };
    if !vertical && iso(f.index).is_some() && iso(f.index + 1).is_some() {
        out.dates = Some((a, b));
        out.range = Some(a.lerp(b, 0.5));
    }
    if f.count < 64 {
        out.gap = Some(a.lerp(b, 0.5));
    }
}
pub(crate) fn drag_date(
    page: &Page,
    source: &Element,
    at: Point,
    end: bool,
) -> Option<ops::ChangeSet> {
    let mut data = selection(page, &[source])?;
    let i = data.focus_row? as usize;
    let (a, b, vertical) = pair(page, source)?;
    if vertical {
        return None;
    }
    let start = parse_date(&data.rows[i].date)?;
    let stop = parse_date(&data.rows[i + 1].date)?;
    let days = (stop - start).whole_days();
    if days <= 0 {
        return None;
    }
    let shift = ((at.x - if end { b.x } else { a.x }) / (b.x - a.x) * days as f64)
        .round()
        .clamp(-36500., 36500.);
    let index = i + usize::from(end);
    let value = (if end { stop } else { start }).checked_add(time::Duration::days(shift as i64))?;
    if !(1..=9999).contains(&value.year())
        || index > 0 && value <= parse_date(&data.rows[index - 1].date)?
        || index + 1 < data.rows.len() && value >= parse_date(&data.rows[index + 1].date)?
    {
        return None;
    }
    data.rows[index].date = value.to_string();
    edit(page, &[source], &data)
}
/// 拖动中点时两端一起移动，保持时间跨度和相邻事件的顺序。
pub(crate) fn shift_range(page: &Page, source: &Element, at: Point) -> Option<ops::ChangeSet> {
    let mut data = selection(page, &[source])?;
    let i = usize::from(data.focus_row?);
    let (a, b, vertical) = pair(page, source)?;
    if vertical {
        return None;
    }
    let start = parse_date(&data.rows[i].date)?;
    let end = parse_date(&data.rows[i + 1].date)?;
    let span = (end - start).whole_days();
    if span <= 0 {
        return None;
    }
    let shift = time::Duration::days(
        ((at.x - a.lerp(b, 0.5).x) / (b.x - a.x) * span as f64)
            .round()
            .clamp(-36500., 36500.) as i64,
    );
    let left = start.checked_add(shift)?;
    let right = end.checked_add(shift)?;
    if left.year() < 1
        || right.year() > 9999
        || i > 0 && left <= parse_date(&data.rows[i - 1].date)?
        || i + 2 < data.rows.len() && right >= parse_date(&data.rows[i + 2].date)?
    {
        return None;
    }
    data.rows[i].date = left.to_string();
    data.rows[i + 1].date = right.to_string();
    edit(page, &[source], &data)
}
fn arrow_tip<'a>(page: &'a Page, series: &str) -> Option<&'a Element> {
    page.elements.iter().find(|e|matches!(e,Element::Shape(s) if s.shape==super::super::model::ShapeKind::Triangle && s.base.timeline.as_ref().is_some_and(|f|f.series==series && f.role==TimelineRole::Marker)))
}
/// 按实际轴线反射整组位置，保留对象身份、文字朝向和与事件关联的连线。
pub(crate) fn reverse_arrow(page: &Page, source: &Element) -> Option<ops::ChangeSet> {
    let data = selection(page, &[source])?;
    let tip = arrow_tip(page, &data.series)?;
    let first = element_center(date(page, &data.series, 0)?.base());
    let last = element_center(date(page, &data.series, (data.rows.len() - 1) as u8)?.base());
    let mut changes = vec![];
    for el in page.elements.iter().filter(|el| {
        el.base()
            .timeline
            .as_ref()
            .is_some_and(|f| f.series == data.series)
    }) {
        if layers::is_locked(page, el) || !el.base().protection.is_empty() {
            return None;
        }
        let mut n =
            ops::translate_element(el, first.x + last.x - 2. * element_center(el.base()).x, 0.);
        if el.base().id == tip.base().id {
            let b = base_mut(&mut n);
            b.rotation = (b.rotation + 180.).rem_euclid(360.);
        }
        changes.push(n);
    }
    ops::update_elements(page, &changes).ok()
}
pub(crate) fn insert_after(page: &Page, source: &Element, name: &str) -> Option<ops::ChangeSet> {
    let data = selection(page, &[source])?;
    let i = data.focus_row?;
    let append = usize::from(i) + 1 == data.rows.len();
    let tip = arrow_tip(page, &data.series).map(|e| &e.base().id);
    let (a, b, vertical) = if append {
        pair(page, date(page, &data.series, i.checked_sub(1)?)?)?
    } else {
        pair(page, source)?
    };
    if data.rows.len() >= 64
        || name.trim().is_empty()
        || name.chars().count() > 80
        || name.chars().any(char::is_control)
    {
        return None;
    }
    let date = if append {
        let current = &data.rows[i as usize].date;
        let previous = &data.rows[i as usize - 1].date;
        match (parse_date(previous), parse_date(current)) {
            (Some(a), Some(b)) if b > a => b.checked_add(b - a)?.to_string(),
            _ => "…".into(),
        }
    } else {
        match (
            parse_date(&data.rows[i as usize].date),
            parse_date(&data.rows[i as usize + 1].date),
        ) {
            (Some(first), Some(last)) => {
                let days = (last - first).whole_days();
                if days < 2 {
                    return None;
                }
                (first + time::Duration::days(days / 2)).to_string()
            }
            _ => "…".into(),
        }
    };
    let stride = if vertical { b.y - a.y } else { b.x - a.x };
    let (dx, dy) = if vertical { (0., stride) } else { (stride, 0.) };
    let mut new = page.elements.clone();
    let mut added = Vec::new();
    for (old, e) in page.elements.iter().zip(&mut new) {
        let Some(f) = old
            .base()
            .timeline
            .as_ref()
            .filter(|f| f.series == data.series)
        else {
            continue;
        };
        if layers::is_locked(page, old)
            || layers::is_hidden(page, old)
            || !old.base().protection.is_empty()
            || old.base().group_id.is_some()
        {
            return None;
        }
        if f.role == TimelineRole::Axis {
            let base = base_mut(e);
            base.width += stride;
            base.x += (dx - stride) / 2.;
            base.y += dy / 2.;
        } else if tip == Some(&old.base().id) {
            *e = ops::translate_element(old, dx, dy);
            let field = base_mut(e).timeline.as_mut()?;
            field.index += 1;
            field.count += 1;
            continue;
        } else if f.index > i {
            *e = ops::translate_element(old, dx, dy);
            base_mut(e).timeline.as_mut()?.index += 1;
        }
        base_mut(e).timeline.as_mut()?.count += 1;
        if f.index != i || f.role == TimelineRole::Axis {
            continue;
        }
        let mut copy = ops::translate_element(e, dx, dy);
        let base = base_mut(&mut copy);
        base.id = new_id();
        base.shape_number = None;
        base.timeline.as_mut()?.index += 1;
        if matches!(
            f.role,
            TimelineRole::Event | TimelineRole::Date | TimelineRole::Note
        ) {
            let text = match &mut copy {
                Element::Shape(s) => s.text.get_or_insert_with(|| {
                    crate::engine::model::TextProps::new("", Default::default())
                }),
                Element::Text(s) => &mut s.text,
                _ => return None,
            };
            text.content = match f.role {
                TimelineRole::Event => name.into(),
                TimelineRole::Date => date.clone(),
                _ => String::new(),
            };
        } else if f.role == TimelineRole::Photo {
            if let Element::Shape(s) = &mut copy {
                s.photo = None;
            }
        }
        added.push(copy);
    }
    // 标注作为整体横向或纵向避开相邻事件，轴上的日期与标记仍对齐。
    for attempt in 0..12 {
        let collision = added
            .iter()
            .filter(|e| {
                matches!(
                    e.base().timeline.as_ref().map(|f| f.role),
                    Some(TimelineRole::Event | TimelineRole::Note)
                ) && matches!(e, Element::Text(_))
            })
            .any(|e| {
                new.iter().any(|other| {
                    matches!(other, Element::Text(_))
                        && !layers::is_hidden(page, other)
                        && element_bounds(e.base())
                            .expand(-0.5)
                            .intersects(element_bounds(other.base()))
                })
            });
        if !collision {
            break;
        }
        if attempt == 11 {
            return None;
        }
        for item in &mut added {
            if matches!(
                item.base().timeline.as_ref()?.role,
                TimelineRole::Event | TimelineRole::Note
            ) {
                if vertical {
                    base_mut(item).x += 32.
                } else {
                    base_mut(item).y -= 32.
                }
            }
        }
    }
    let changes = ops::insert_elements(page, &added);
    ops::apply_elements(&mut new, &changes.elements);
    Some(ops::diff_elements(&page.id, &page.elements, &new))
}

/// 标注端点只沿轴线法向移动。换边时日期移到对面，标题和说明保持原顺序。
pub(crate) fn callout(page: &Page, e: &Element, at: Point) -> Option<ops::ChangeSet> {
    let f = e.base().timeline.as_ref()?;
    let member = |el: &Element| {
        el.base()
            .timeline
            .as_ref()
            .filter(|t| t.series == f.series && t.index == f.index)
            .map(|t| t.role)
    };
    let element = |role| page.elements.iter().find(|el| member(el) == Some(role));
    let anchor = element_center(element(TimelineRole::Marker)?.base());
    let pin = element_center(element(TimelineRole::Pin)?.base());
    let axis = page.elements.iter().find(|el| {
        el.base()
            .timeline
            .as_ref()
            .is_some_and(|t| t.series == f.series && t.role == TimelineRole::Axis)
    })?;
    let vertical = element_bounds(axis.base()).height() > element_bounds(axis.base()).width();
    let normal = if vertical {
        Point::new(1., 0.)
    } else {
        Point::new(0., 1.)
    };
    let along = |point: Point| point.sub(anchor).dot(normal);
    let sign = along(at).signum();
    let event = element_bounds(element(TimelineRole::Event)?.base());
    let note = element_bounds(element(TimelineRole::Note)?.base());
    let block = event.union(note);
    let half = if vertical {
        block.width()
    } else {
        block.height()
    } / 2.;
    let gap = (along(block.center()).abs() - along(pin).abs()).max(half + 8.);
    let initial = along(at).abs().clamp(20., 1600.);
    for attempt in 0..16 {
        let length = initial + f64::from(attempt) * (half + 10.);
        let mut changed = vec![];
        let mut collision = false;
        for el in &page.elements {
            let Some(role) = member(el) else { continue };
            if matches!(role, TimelineRole::Axis | TimelineRole::Marker) {
                continue;
            }
            if layers::is_locked(page, el)
                || layers::is_hidden(page, el)
                || !el.base().protection.is_empty()
            {
                return None;
            }
            let mut n = el.clone();
            let b = base_mut(&mut n);
            let offset = match role {
                TimelineRole::Event | TimelineRole::Note => {
                    sign * (length + gap) - along(block.center())
                }
                TimelineRole::Date => {
                    -sign * along(element_center(b)).abs() - along(element_center(b))
                }
                TimelineRole::Pin => sign * length - along(pin),
                TimelineRole::Leader => {
                    b.x += (b.width - length) / 2.;
                    b.width = length;
                    sign * length / 2. - along(element_center(b))
                }
                _ => return None,
            };
            let delta = normal.scale(offset);
            b.translate(delta.x, delta.y);
            let rect = element_bounds(b);
            if page.elements.iter().any(|other| {
                member(other).is_none()
                    && !layers::is_hidden(page, other)
                    && matches!(other, Element::Text(_))
                    && rect.intersects(element_bounds(other.base()))
            }) {
                collision = true;
                break;
            }
            changed.push(n);
        }
        if !collision {
            return ops::update_elements(page, &changed).ok();
        }
    }
    None
}
/// 删除事件的整个刻度。保留其它刻度的标识及媒体，并把后续刻度前移一格。
pub(crate) fn remove_event(page: &Page, source: &Element) -> Option<ops::ChangeSet> {
    let data = selection(page, &[source])?;
    let tip = arrow_tip(page, &data.series).map(|e| &e.base().id);
    let i = data.focus_row?;
    if data.rows.len() <= 2 || source.base().timeline.as_ref()?.role == TimelineRole::Axis {
        return None;
    }
    let mut next = Vec::with_capacity(page.elements.len());
    let mut removed = std::collections::HashSet::new();
    // 单独拖过日期时各格未必等距。删除最后一格时退回上一格的真实跨度。
    let prev = if usize::from(i) + 1 == data.rows.len() {
        i - 1
    } else {
        i
    };
    let (a, b, vertical) = pair(page, date(page, &data.series, prev)?)?;
    let stride = if vertical { b.y - a.y } else { b.x - a.x };
    let (dx, dy) = if vertical { (0., stride) } else { (stride, 0.) };
    for old in &page.elements {
        let Some(f) = old
            .base()
            .timeline
            .as_ref()
            .filter(|f| f.series == data.series)
        else {
            next.push(old.clone());
            continue;
        };
        if layers::is_locked(page, old)
            || layers::is_hidden(page, old)
            || !old.base().protection.is_empty()
            || old.base().group_id.is_some()
        {
            return None;
        }
        let mut e = old.clone();
        if f.role == TimelineRole::Axis {
            let b = base_mut(&mut e);
            b.width -= stride;
            if b.width <= 0. {
                return None;
            }
            b.x -= (dx - stride) / 2.;
            b.y -= dy / 2.;
        } else if tip == Some(&old.base().id) {
            e = ops::translate_element(old, -dx, -dy);
            base_mut(&mut e).timeline.as_mut()?.index = f.count - 2;
        } else if f.index == i {
            removed.insert(old.base().id.as_str());
            continue;
        } else if f.index > i {
            e = ops::translate_element(old, -dx, -dy);
            base_mut(&mut e).timeline.as_mut()?.index -= 1;
        }
        base_mut(&mut e).timeline.as_mut()?.count -= 1;
        next.push(e);
    }
    for e in &next {
        if let Element::Connector(line) = e {
            if [&line.start,&line.end].iter().any(|end|matches!(end,crate::engine::model::Endpoint::Port{element_id,..} if removed.contains(element_id.as_str()))){return None}
        }
    }
    Some(ops::diff_elements(&page.id, &page.elements, &next))
}

#[cfg(test)]
mod event_tests {
    use super::*;
    #[test]
    fn append_and_remove_across_all_presets() {
        for template in [
            "common_timeline",
            "timeline_h_range",
            "timeline_h_arrow",
            "timeline_h_step",
            "timeline_h_dot",
            "timeline_h_pin",
            "timeline_h_icon",
            "timeline_h_photo",
            "timeline_v_dot",
            "timeline_v_pin",
            "timeline_v_icon",
            "timeline_v_photo",
        ] {
            let mut doc = crate::engine::templates::document_of(template).unwrap();
            let old = doc.clone();
            let last = doc.pages[0]
                .elements
                .iter()
                .find(|e| {
                    e.base()
                        .timeline
                        .as_ref()
                        .is_some_and(|f| f.index + 1 == f.count && f.role == TimelineRole::Event)
                })
                .unwrap();
            let count = last.base().timeline.as_ref().unwrap().count;
            let change =
                insert_after(&doc.pages[0], last, "追加").unwrap_or_else(|| panic!("{template}"));
            change.apply(&mut doc).unwrap();
            let page = &doc.pages[0];
            let added = date(page, &last_series(&old.pages[0]), count).unwrap();
            let rows = selection(page, &[added]).unwrap().rows;
            assert_eq!(rows.last().unwrap().event, "追加");
            let remove = remove_event(page, added).unwrap();
            remove.apply(&mut doc).unwrap();
            let initial = &old.pages[0];
            for (e, before) in doc.pages[0].elements.iter().zip(&initial.elements) {
                assert_eq!(e.base().id, before.base().id);
                assert_eq!(e.base().timeline, before.base().timeline);
                assert!(
                    (e.base().width - before.base().width).abs() < 0.001,
                    "{template} {} vs {}",
                    e.base().width,
                    before.base().width
                );
            }
            remove.invert().apply(&mut doc).unwrap();
            change.invert().apply(&mut doc).unwrap();
            assert_eq!(doc, old);
            let middle = date(&doc.pages[0], &last_series(&doc.pages[0]), 1).unwrap();
            let remove = remove_event(&doc.pages[0], middle).unwrap();
            remove.apply(&mut doc).unwrap();
            let page = &doc.pages[0];
            let event = date(page, &last_series(page), 1).unwrap();
            assert_eq!(
                selection(page, &[event]).unwrap().rows[1].event,
                rows[2].event
            );
        }
    }
    fn last_series(page: &Page) -> String {
        page.elements
            .iter()
            .find_map(|e| e.base().timeline.as_ref())
            .unwrap()
            .series
            .clone()
    }
}
