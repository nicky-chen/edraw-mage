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
#[ts(export, export_to = "../../src/lib/types/bindings/MapPart.ts")]
pub struct MapPart {
    pub region: String,
    pub value: Option<f64>,
    pub steps: bool,
    pub labels: bool,
    pub green: bool,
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
    let mut parts = Vec::new();
    let mut existing = HashMap::new();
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
                || existing.insert(part.region.as_str(), s).is_some()
            {
                return Err(invalid());
            }
        }
        if existing.len() != frames.len() + 5 || selected.len() != existing.len() {
            return Err(invalid());
        }
    } else if !layers::is_usable(page, page.active_layer.as_deref()) {
        return Err(invalid());
    }
    let group = draft.group.clone().unwrap_or_else(new_id);
    let (area, _, owner) = placement::place(
        page,
        Bounds::from_rect(draft.at.x - 210., draft.at.y - 176., 420., 352.),
        None,
    );
    let mut add = |region: &str,
                   make: &dyn Fn() -> ShapeElement,
                   text: Option<String>,
                   tone: Option<f64>,
                   value: Option<f64>|
     -> AppResult<()> {
        let mut s = if draft.group.is_some() {
            (*existing.get(region).ok_or_else(invalid)?).clone()
        } else {
            let mut shape = make();
            let factor = area.width() / 420.;
            let b = &mut shape.base;
            b.x = area.min_x + (b.x - area.min_x) * factor;
            b.y = area.min_y + (b.y - area.min_y) * factor;
            b.width *= factor;
            b.height *= factor;
            shape
        };
        let key = frames
            .contains_key(region)
            .then(|| format!("natural_earth/{region}"));
        if key != s.stencil {
            return Err(invalid());
        }
        s.style.fill = Fill::solid(
            tone.map(|v| color(v, draft.green))
                .unwrap_or_else(|| "#e4e9ef".into()),
        );
        let scale =
            (s.base.width / frames.get(region).map_or(84., |frame| frame[2] * 407.)).min(1.);
        s.style.stroke.width = 0.45 * scale;
        s.style.stroke.color = "#ffffff".into();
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
                    color: if tone.unwrap_or(0.) >= 0.55 {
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
        let v = values.get(id.as_str()).copied();
        let tone = v.map(|n| {
            if min == max {
                0.5
            } else {
                let t = (n - min) / (max - min);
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
                    area.min_x + 6.5 + x * 407.,
                    area.min_y + y * 300.,
                    w * 407.,
                    h * 300.,
                    format!("natural_earth/{id}"),
                    true,
                )
            },
            text,
            tone,
            v,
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
        } else {
            Some(format!(
                "{}{}",
                if draft.steps { "≥ " } else { "" },
                short(min + n * (max - min))
            ))
        };
        add(
            &format!("legend{i}"),
            &|| {
                ShapeElement::new(
                    area.min_x + i as f64 * 84.,
                    area.min_y + 316.,
                    84.,
                    24.,
                    ShapeKind::Rectangle,
                )
            },
            label,
            Some(if min == max { 0.5 } else { t }),
            None,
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
            },
        )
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
