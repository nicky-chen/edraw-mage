//! 共用地图符号的投影框。区域是普通图形，图例同组，更新不替换元素或移动端点。
use super::{
    geom::{Bounds, Point},
    layers, maps,
    model::{new_id, Element, Fill, Page, ShapeElement, TextProps, TextStyle},
    ops, placement,
    protection::ProtectionAspect,
    shapes::ShapeKind,
};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    sync::OnceLock,
};
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/MapDisplay.ts")]
pub struct MapDisplay {
    pub range: Option<[f64; 2]>,
    pub stroke: String,
    pub empty: String,
    pub vertical: bool,
    pub top: bool,
    pub right: bool,
    pub size: u8,
}

impl Default for MapDisplay {
    fn default() -> Self {
        serde_json::from_str(include_str!("../../../src/lib/mapDisplay.json"))
            .expect("map defaults")
    }
}

impl MapDisplay {
    fn layout(&self) -> (bool, bool, bool, u8) {
        (self.vertical, self.top, self.right, self.size)
    }
    fn legend(&self, i: usize) -> Bounds {
        let scale = f64::from(self.size) / 100.;
        let (w, h) = (84. * scale, 24. * scale);
        let (x, y) = if self.vertical {
            (
                if self.right { 430. } else { -10. - w },
                (if self.top { 0. } else { 300. - 5. * h }) + i as f64 * h,
            )
        } else {
            (
                (if self.right { 420. - 5. * w } else { 0. }) + i as f64 * w,
                if self.top { -16. - h } else { 316. },
            )
        };
        Bounds::from_rect(x, y, w, h)
    }

    fn validate(&self) -> AppResult<()> {
        for color in [&self.empty, &self.stroke] {
            if color.len() != 7 || super::theme::parse_color(color).is_none() {
                return Err(invalid());
            }
        }
        if !matches!(self.size, 75 | 90 | 100)
            || self.range.is_some_and(|[low, high]| {
                !low.is_finite()
                    || !high.is_finite()
                    || low.abs() > 1e100
                    || high.abs() > 1e100
                    || low >= high
            })
        {
            return Err(invalid());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/MapPart.ts")]
pub struct MapPart {
    pub region: String,
    pub value: Option<f64>,
    pub steps: bool,
    pub labels: bool,
    pub green: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub display: Option<MapDisplay>,
    // 只由第一个图例保存，用来区分主动分离与意外缺失的区域。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detached: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/MapDraft.ts")]
pub struct MapDraft {
    pub group: Option<String>,
    pub at: Point,
    pub values: Vec<(String, f64)>,
    pub steps: bool,
    pub labels: bool,
    pub green: bool,
    #[serde(default)]
    pub language: u8,
    #[serde(default)]
    #[ts(optional)]
    pub display: Option<MapDisplay>,
    #[serde(default)]
    #[ts(optional)]
    pub split: Option<String>,
}

// x, y, width, height in the map, followed by label band width and center in the region.
type Frames = BTreeMap<String, [f64; 7]>;
fn frames() -> &'static Frames {
    static TABLE: OnceLock<Frames> = OnceLock::new();
    TABLE.get_or_init(|| {
        serde_json::from_str(include_str!("province-frames.json")).expect("province frames")
    })
}
fn invalid() -> AppError {
    AppError::InvalidInput("地图数据或选区已失效".into())
}
fn color(t: f64, green: bool) -> String {
    let (light, dark) = if green {
        ([210., 246., 232.], [3., 109., 92.])
    } else {
        ([207., 232., 255.], [21., 72., 171.])
    };
    let [r, g, b] = std::array::from_fn(|i| (light[i] + (dark[i] - light[i]) * t).round() as u8);
    format!("#{r:02x}{g:02x}{b:02x}")
}

fn short(n: f64) -> String {
    if n.abs() >= 1e6 || n != 0. && n.abs() < 0.001 {
        format!("{n:.2e}")
    } else {
        format!("{:.3}", n)
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_owned()
    }
}

pub fn plan(page: &Page, selected: &[String], draft: &MapDraft) -> AppResult<ops::ChangeSet> {
    let frames = frames();
    let values: HashMap<_, _> = draft.values.iter().map(|(k, v)| (k.as_str(), *v)).collect();
    if draft.language > 2
        || values.is_empty()
        || values.len() != draft.values.len()
        || values
            .iter()
            .any(|(k, v)| !frames.contains_key(*k) || !v.is_finite() || v.abs() > 1e100)
        || !draft.at.x.is_finite()
        || !draft.at.y.is_finite()
    {
        return Err(invalid());
    }
    let min = values.values().copied().fold(f64::INFINITY, f64::min);
    let max = values.values().copied().fold(f64::NEG_INFINITY, f64::max);
    let style = draft.display.clone().unwrap_or_default();
    style.validate()?;
    let [min, max] = style.range.unwrap_or([min, max]);
    let mut parts = Vec::new();
    let mut existing = HashMap::new();
    let mut detached = Vec::new();
    if let Some(group) = &draft.group {
        for e in page
            .elements
            .iter()
            .filter(|e| e.base().group_id.as_ref() == Some(group))
        {
            let Element::Shape(s) = e else {
                return Err(invalid());
            };
            let part = s.map_part.as_ref().ok_or_else(invalid)?;
            if !selected.contains(&s.base.id)
                || layers::is_locked(page, e)
                || layers::is_hidden(page, e)
                || [
                    ProtectionAspect::Text,
                    ProtectionAspect::Style,
                    ProtectionAspect::GroupStyle,
                    ProtectionAspect::GroupFill,
                ]
                .iter()
                .any(|k| s.base.protects(*k))
                || (draft.split.is_some() && s.base.protects(ProtectionAspect::Ungroup))
                || existing.insert(part.region.as_str(), s).is_some()
            {
                return Err(invalid());
            }
        }
        if let Some(list) = existing
            .get("legend0")
            .and_then(|s| s.map_part.as_ref())
            .and_then(|p| p.detached.as_ref())
        {
            for id in list {
                if !frames.contains_key(id)
                    || existing.contains_key(id.as_str())
                    || detached.contains(id)
                {
                    return Err(invalid());
                }
                detached.push(id.clone());
            }
        }
        if existing.len() + detached.len() != frames.len() + 5
            || selected.len() != existing.len()
            || values.keys().any(|id| !existing.contains_key(id))
        {
            return Err(invalid());
        }
        if let Some(id) = &draft.split {
            if !frames.contains_key(id) || values.contains_key(id.as_str()) {
                return Err(invalid());
            }
            let mut region = (*existing.get(id.as_str()).ok_or_else(invalid)?).clone();
            if region.stencil.as_deref() != Some(format!("natural_earth/{id}").as_str()) {
                return Err(invalid());
            }
            region.base.group_id = None;
            parts.push(Element::Shape(region));
            detached.push(id.clone());
        }
    } else if draft.split.is_some() || !layers::is_usable(page, page.active_layer.as_deref()) {
        return Err(invalid());
    }
    let group = draft.group.clone().unwrap_or_else(new_id);
    // 地图和图例按同一个参考框落入容器。回编时由现存地区恢复框，绝不按当前视口重新定位。
    let first = style.legend(0);
    let left = first.min_x.min(0.);
    let top = first.min_y.min(0.);
    let width = first.max_x.max(420.) - left;
    let height = if style.vertical { 300. } else { 352. };
    let (area, _, owner) = placement::place(
        page,
        Bounds::from_rect(
            draft.at.x - width / 2.,
            draft.at.y - height / 2.,
            width,
            height,
        ),
        None,
    );
    let factor = area.width() / width;
    let (ox, oy, sx, sy, relayout) = if draft.group.is_some() {
        let (region, frame) = frames
            .iter()
            .filter(|(id, _)| !detached.contains(id))
            .max_by(|a, b| (a.1[2] * a.1[3]).total_cmp(&(b.1[2] * b.1[3])))
            .ok_or_else(invalid)?;
        let anchor = existing.get(region.as_str()).ok_or_else(invalid)?;
        let old = anchor
            .map_part
            .as_ref()
            .and_then(|p| p.display.as_ref())
            .cloned()
            .unwrap_or_default();
        let relayout = style.layout() != old.layout();
        if relayout
            && existing
                .values()
                .any(|s| s.base.rotation != 0. || s.base.flip_h || s.base.flip_v)
        {
            return Err(invalid());
        }
        let sx = anchor.base.width / (frame[2] * 407.);
        let sy = anchor.base.height / (frame[3] * 300.);
        (
            anchor.base.x - sx * (6.5 + frame[0] * 407.),
            anchor.base.y - sy * frame[1] * 300.,
            sx,
            sy,
            relayout,
        )
    } else {
        (
            area.min_x - left * factor,
            area.min_y - top * factor,
            factor,
            factor,
            true,
        )
    };
    let mut add = |region: &str,
                   make: &dyn Fn() -> ShapeElement,
                   text: Option<String>,
                   tone: Option<f64>,
                   value: Option<f64>,
                   legend: Option<Bounds>|
     -> AppResult<()> {
        let mut s = if draft.group.is_some() {
            (*existing.get(region).ok_or_else(invalid)?).clone()
        } else {
            let mut shape = make();

            let b = &mut shape.base;
            b.x = ox + b.x * sx;
            b.y = oy + b.y * sy;
            b.width *= factor;
            b.height *= factor;
            shape
        };
        if let Some(rect) = legend.filter(|_| relayout) {
            let b = &mut s.base;
            let (x, y, w, h) = (
                ox + rect.min_x * sx,
                oy + rect.min_y * sy,
                rect.width() * sx,
                rect.height() * sy,
            );
            if draft.group.is_some() {
                let p = &b.protection;
                if (p.x && (b.x - x).abs() > 1e-6)
                    || (p.y && (b.y - y).abs() > 1e-6)
                    || (p.width && (b.width - w).abs() > 1e-6)
                    || (p.height && (b.height - h).abs() > 1e-6)
                    || (p.aspect && (b.width * h - b.height * w).abs() > 1e-6)
                {
                    return Err(invalid());
                }
                if let Some(id) = &b.container_id {
                    let container = page
                        .elements
                        .iter()
                        .find(|e| &e.base().id == id)
                        .ok_or_else(invalid)?;
                    if !super::containers::body(container.base())
                        .contains(Bounds::from_rect(x, y, w, h))
                    {
                        return Err(invalid());
                    }
                }
            }
            b.x = x;
            b.y = y;
            b.width = w;
            b.height = h;
        }
        let key = frames
            .contains_key(region)
            .then(|| format!("natural_earth/{region}"));
        if key != s.stencil {
            return Err(invalid());
        }
        s.style.fill = Fill::solid(
            tone.map(|v| color(v, draft.green))
                .unwrap_or_else(|| style.empty.clone()),
        );
        let scale =
            (s.base.width / frames.get(region).map_or(84., |frame| frame[2] * 407.)).min(1.);
        s.style.stroke.width = 0.45 * scale;
        s.style.stroke.color.clone_from(&style.stroke);
        if let Some(&[_, _, _, _, width, cx, cy]) = frames.get(region) {
            s.text_frame = text.as_ref().map(|_| {
                Box::new(Bounds::from_rect(
                    cx - width / 2.,
                    cy - cy.min(1. - cy),
                    width,
                    2. * cy.min(1. - cy),
                ))
            });
        }
        s.text = text.map(|label| {
            let mut props = TextProps::new(
                label,
                TextStyle {
                    font_size: scale * if frames.contains_key(region) { 7. } else { 8. },
                    color: if tone.map_or_else(
                        || {
                            let (r, g, b, _) =
                                super::theme::parse_color(&style.empty).unwrap_or_default();
                            299 * u32::from(r) + 587 * u32::from(g) + 114 * u32::from(b) < 128000
                        },
                        |v| v >= 0.55,
                    ) {
                        "#ffffff"
                    } else {
                        "#132637"
                    }
                    .into(),
                    ..Default::default()
                },
            );
            props.wrap = false;
            props
        });
        s.map_part = Some(Box::new(MapPart {
            region: region.to_string(),
            value,
            labels: draft.labels,
            steps: draft.steps,
            green: draft.green,
            display: draft.display.clone(),
            detached: (region == "legend0" && !detached.is_empty()).then(|| detached.clone()),
        }));
        if draft.group.is_none() {
            s.base.group_id = Some(group.clone());
            s.base.container_id = owner.clone();
        }
        let mut e = Element::Shape(s);
        if draft.group.is_none() {
            layers::assign_target(page, &mut e);
        }
        parts.push(e);
        Ok(())
    };
    // 小地区最后绘制，避免被邻接的大区域遮蔽。
    let mut regions: Vec<_> = frames.iter().collect();
    regions.sort_by(|a, b| (b.1[2] * b.1[3]).total_cmp(&(a.1[2] * a.1[3])));
    for (id, &[x, y, w, h, span, _, _]) in regions {
        if detached.contains(id) {
            continue;
        }
        let v = values.get(id.as_str()).copied();
        let tone = v.map(|n| {
            if min == max {
                0.5
            } else {
                let t = ((n - min) / (max - min)).clamp(0., 1.);
                if draft.steps {
                    (t * 5.).floor().min(4.) / 4.
                } else {
                    t
                }
            }
        });
        let text = if draft.labels {
            let name = maps::region_name(id, draft.language).ok_or_else(invalid)?;
            let short = if draft.language == 2 {
                name
            } else {
                [
                    "维吾尔自治区",
                    "維吾爾自治區",
                    "壮族自治区",
                    "壯族自治區",
                    "回族自治区",
                    "回族自治區",
                    "自治区",
                    "自治區",
                    "省",
                    "市",
                ]
                .iter()
                .find_map(|suffix| name.strip_suffix(suffix))
                .unwrap_or(name)
            };
            let needed =
                short.chars().count() as f64 * if draft.language == 2 { 4.3 } else { 7. } + 2.;
            (w * 407. * span >= needed).then(|| short.to_owned())
        } else {
            None
        };
        add(
            id,
            &|| {
                ShapeElement::from_stencil(
                    6.5 + x * 407.,
                    y * 300.,
                    w * 407.,
                    h * 300.,
                    format!("natural_earth/{id}"),
                    true,
                )
            },
            text,
            tone,
            v,
            None,
        )?;
    }
    for i in 0..5 {
        let t = i as f64 / 4.;
        let n = if draft.steps { i as f64 / 5. } else { t };
        let label = if min == max {
            if i == 2 {
                Some(short(min))
            } else {
                None
            }
        } else if draft.steps && i == 0 && style.range.is_some() {
            Some(format!("< {}", short(min + (max - min) / 5.)))
        } else {
            Some(format!(
                "{}{}",
                if draft.steps {
                    "≥ "
                } else if i == 0 && style.range.is_some() {
                    "≤ "
                } else if i == 4 && style.range.is_some() {
                    "≥ "
                } else {
                    ""
                },
                short(min + n * (max - min))
            ))
        };
        add(
            &format!("legend{i}"),
            &|| ShapeElement::new(0., 0., 84., 24., ShapeKind::Rectangle),
            label,
            Some(if min == max { 0.5 } else { t }),
            None,
            Some(style.legend(i)),
        )?;
    }
    if draft.group.is_none() {
        Ok(ops::insert_elements(page, &parts))
    } else {
        ops::update_elements(page, &parts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::PageSize;
    fn sample() -> (Page, MapDraft) {
        (
            Page::new(
                "map",
                PageSize {
                    width: 842.,
                    height: 595.,
                },
            ),
            MapDraft {
                group: None,
                at: Point { x: 421., y: 298. },
                values: vec![
                    ("cn_gd".into(), 0.),
                    ("cn_zj".into(), 5.),
                    ("cn_sc".into(), 10.),
                ],
                steps: false,
                green: false,
                labels: false,
                language: 0,
                display: None,
                split: None,
            },
        )
    }
    #[test]
    fn split_region_keeps_geometry_and_remainder_editable() {
        let (mut page, mut data) = sample();
        data.split = Some("cn_sc".into());
        assert!(plan(&page, &[], &data).is_err());
        data.split = None;
        let insert = plan(&page, &[], &data).unwrap();
        ops::apply_elements(&mut page.elements, &insert.elements);
        let ids: Vec<_> = page.elements.iter().map(|e| e.base().id.clone()).collect();
        data.group = page.elements[0].base().group_id.clone();
        data.split = Some("cn_sc".into());
        assert!(plan(&page, &ids, &data).is_err());
        data.values.pop();
        if let Element::Shape(s) = &mut page.elements[0] {
            s.base.protection.ungroup = true;
        }
        assert!(plan(&page, &ids, &data).is_err());
        if let Element::Shape(s) = &mut page.elements[0] {
            s.base.protection.ungroup = false;
        }
        let change = plan(&page, &ids, &data).unwrap();
        let original = page.clone();
        ops::apply_elements(&mut page.elements, &change.elements);
        let separate = page
            .elements
            .iter()
            .find(|e| e.base().group_id.is_none())
            .unwrap();
        let mut expected = original
            .elements
            .iter()
            .find(|e| e.base().id == separate.base().id)
            .unwrap()
            .clone();
        if let Element::Shape(s) = &mut expected {
            s.base.group_id = None;
        }
        assert_eq!(separate, &expected);
        let kept: Vec<_> = page
            .elements
            .iter()
            .filter(|e| e.base().group_id == data.group)
            .map(|e| e.base().id.clone())
            .collect();
        assert_eq!(kept.len(), 38);
        assert!(plan(&page, &kept, &data).is_err());
        data.split = None;
        data.green = true;
        let stored: Page = serde_json::from_str(&serde_json::to_string(&page).unwrap()).unwrap();
        assert!(plan(&stored, &kept, &data).is_ok());
        data.split = Some("cn_gs".into());
        assert!(plan(&stored, &kept, &data).is_ok());
        assert!(plan(&stored, &kept[1..], &data).is_err());
    }
    #[test]
    fn region_values_round_trip_and_update_in_place() {
        let (mut page, mut data) = sample();
        let change = plan(&page, &[], &data).unwrap();
        ops::apply_elements(&mut page.elements, &change.elements);
        assert_eq!(page.elements.len(), 39);
        let ids: Vec<_> = page.elements.iter().map(|e| e.base().id.clone()).collect();
        let colors = |p: &Page| {
            p.elements
                .iter()
                .filter_map(|e| {
                    if let Element::Shape(s) = e {
                        Some((
                            s.map_part.as_ref().unwrap().region.clone(),
                            s.style.fill.color.clone().unwrap(),
                        ))
                    } else {
                        None
                    }
                })
                .collect::<HashMap<_, _>>()
        };
        let c = colors(&page);
        assert_eq!(c["cn_gd"], c["legend0"]);
        assert_eq!(c["cn_zj"], c["legend2"]);
        assert_eq!(c["cn_sc"], c["legend4"]);
        assert_ne!(c["cn_gd"], c["cn_sh"]);
        data.group = page.elements[0].base().group_id.clone();
        data.green = true;
        data.steps = true;
        data.labels = true;
        assert!(plan(&page, &ids[1..], &data).is_err());
        let updated = plan(&page, &ids, &data).unwrap();
        let original = page.clone();
        ops::apply_elements(&mut page.elements, &updated.elements);
        assert_ne!(colors(&page)["cn_gd"], c["cn_gd"]);
        for (before, after) in original.elements.iter().zip(&page.elements) {
            assert_eq!(before.base(), after.base());
        }
        let restored: Page = serde_json::from_str(&serde_json::to_string(&page).unwrap()).unwrap();
        assert_eq!(colors(&restored), colors(&page));
        if let Element::Shape(s) = &mut page.elements[0] {
            s.base.locked = true;
        }
        assert!(plan(&page, &ids, &data).is_err());
    }
    #[test]
    fn regions_and_legend_fit_a_small_container_together() {
        let (mut page, draft) = sample();
        let frame = ShapeElement::new(290., 180., 270., 230., ShapeKind::Container);
        let body = super::super::containers::body(&frame.base);
        page.elements.push(Element::Shape(frame));
        let changes = plan(&page, &[], &draft).unwrap();
        assert_eq!(changes.elements.len(), 39);
        for change in changes.elements {
            let e = change.after.unwrap();
            assert!(body.contains(super::super::geom::element_bounds(e.base())));
        }
    }

    #[test]
    fn manual_range_and_legend_move_keep_region_geometry() {
        let (mut page, mut data) = sample();
        let first = plan(&page, &[], &data).unwrap();
        ops::apply_elements(&mut page.elements, &first.elements);
        let ids = page
            .elements
            .iter()
            .map(|e| e.base().id.clone())
            .collect::<Vec<_>>();
        data.group = page.elements[0].base().group_id.clone();
        let original = page.clone();
        for top in [true, false] {
            for right in [true, false] {
                for vertical in [true, false] {
                    data.display = Some(MapDisplay {
                        range: Some([2., 8.]),
                        vertical,
                        right,
                        top,
                        size: 75,
                        ..Default::default()
                    });
                    let changes = plan(&page, &ids, &data).unwrap();
                    let mut output = page.clone();
                    ops::apply_elements(&mut output.elements, &changes.elements);
                    let regions: HashMap<_, _> = output
                        .elements
                        .iter()
                        .filter_map(|e| match e {
                            Element::Shape(s) => Some((s.map_part.as_ref()?.region.as_str(), s)),
                            _ => None,
                        })
                        .collect();
                    let low = regions["legend0"];
                    let high = regions["legend4"];
                    assert_eq!(regions["cn_gd"].style.fill, low.style.fill);
                    assert_eq!(regions["cn_sc"].style.fill, high.style.fill);
                    assert_eq!(regions["cn_sc"].map_part.as_ref().unwrap().value, Some(10.));
                    assert_eq!(low.base.x == high.base.x, vertical);
                    assert_eq!(low.base.y == high.base.y, !vertical);
                    for i in 0..34 {
                        let b = output.elements[i].base();
                        assert_eq!(b, original.elements[i].base());
                        if vertical {
                            if right {
                                assert!(low.base.x > b.x + b.width);
                            } else {
                                assert!(low.base.x + low.base.width < b.x);
                            }
                        } else if top {
                            assert!(low.base.y + low.base.height < b.y);
                        } else {
                            assert!(low.base.y > b.y + b.height);
                        }
                    }
                }
            }
        }
        if let Element::Shape(s) = &mut page.elements[34] {
            s.base.protection.width = true;
        }
        assert!(plan(&page, &ids, &data).is_err());
        for display in [
            MapDisplay {
                range: Some([5., 5.]),
                ..Default::default()
            },
            MapDisplay {
                range: Some([5., -5.]),
                ..Default::default()
            },
            MapDisplay {
                empty: "invalid".into(),
                ..Default::default()
            },
            MapDisplay {
                size: 0,
                ..Default::default()
            },
        ] {
            data.display = Some(display);
            assert!(plan(&original, &ids, &data).is_err());
        }
    }

    #[test]
    fn rejects_invalid_rows_but_accepts_equal_negative_values() {
        let (page, mut data) = sample();
        data.values = vec![("cn_sc".into(), -10.)];
        assert!(plan(&page, &[], &data).is_ok());
        for row in [("cn_sc", -20.), ("cn_gd", f64::NAN), ("invalid", 3.)] {
            data.values.push((row.0.to_owned(), row.1));
            assert!(plan(&page, &[], &data).is_err());
            data.values.pop();
        }
    }
}
