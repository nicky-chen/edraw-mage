//! 平面图采用毫米记录实际尺寸，按标注比例换成页面点。轮廓和量注都从当前外框生成。
use super::{
    geom::{Bounds, Point},
    layers,
    model::{Element, Fill, Page, ShapeElement},
    ops, placement,
    protection::ProtectionAspect,
    shapes::ShapeKind,
    stencil::{PackAspect, StencilDef},
};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::fmt::Write;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/FloorUnit.ts")]
pub enum FloorUnit {
    Mm,
    Cm,
    M,
    Ft,
    In,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/FloorMarks.ts")]
pub enum FloorMarks {
    None,
    Inner,
    Outer,
    Both,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/FloorPlan.ts")]
pub struct FloorPlan {
    pub width: f64,
    pub height: f64,
    pub thickness: f64,
    pub door: f64,
    pub window: f64,
    pub right_hinge: bool,
    pub scale: u32,
    pub unit: FloorUnit,
    pub precision: u8,
    pub marks: FloorMarks,
    pub area: bool,
}
impl FloorPlan {
    fn points(self) -> f64 {
        72. / (25.4 * f64::from(self.scale.max(1)))
    }
    pub fn current(mut self, w: f64, h: f64) -> Self {
        let pt = self.points();
        // 绘图手柄可以改变外框。过小的房间按当前空间收紧门窗尺寸。
        self.width = (w / pt * 1000.).round() / 1000.;
        self.height = (h / pt * 1000.).round() / 1000.;
        self.thickness = self.thickness.min(self.width.min(self.height) * 0.4);
        let inner = self.width - 2. * self.thickness;
        self.door = self
            .door
            .min(inner.min(self.height - 2. * self.thickness) * 0.9);
        self.window = self.window.min(inner * 0.95);
        self
    }
    fn valid(self) -> bool {
        let Self {
            width: w,
            height: h,
            thickness: t,
            door: d,
            window: v,
            ..
        } = self;
        let pt = self.points();
        (1..=10000).contains(&self.scale)
            && self.precision <= 4
            && [w, h].iter().all(|n| (36. ..=5000.).contains(&(n * pt)))
            && (1. ..=w.min(h) * 0.4).contains(&t)
            && (0. ..=(w.min(h) - 2. * t) * 0.9).contains(&d)
            && (0. ..=(w - 2. * t) * 0.95).contains(&v)
    }
    pub fn caption(self) -> String {
        let (unit, div) = match self.unit {
            FloorUnit::Mm => ("mm", 1.),
            FloorUnit::Cm => ("cm", 10.),
            FloorUnit::M => ("m", 1000.),
            FloorUnit::Ft => ("ft", 304.8),
            FloorUnit::In => ("in", 25.4),
        };
        let digits = usize::from(self.precision.min(4));
        let mut lines = Vec::new();
        let size = |gap: f64| {
            format!(
                "{:.digits$} × {:.digits$} {unit}",
                (self.width - gap) / div,
                (self.height - gap) / div
            )
        };
        if matches!(self.marks, FloorMarks::Outer | FloorMarks::Both) {
            lines.push(format!("↔  {}", size(0.)));
        }
        let gap = 2. * self.thickness;
        if matches!(self.marks, FloorMarks::Inner | FloorMarks::Both) {
            lines.push(format!("⇥⇤  {}", size(gap)));
        }
        if self.area {
            let (u, f) = if matches!(self.unit, FloorUnit::Ft | FloorUnit::In) {
                ("ft", 304.8)
            } else {
                ("m", 1000.)
            };
            let area = (self.width - gap) * (self.height - gap) / (f * f);
            lines.push(format!("{area:.digits$} {u}²"));
        }
        lines.join("\n")
    }
    pub fn geometry(self) -> StencilDef {
        let Self {
            width: w,
            height: h,
            thickness: t,
            door: d,
            window: v,
            ..
        } = self;
        let mut outline = String::new();
        let mut details = String::new();
        let mut wall = |x: f64, y: f64, width: f64, height: f64| {
            let _ = write!(
                outline,
                "M{} {}H{}V{}H{}Z",
                x / w,
                y / h,
                (x + width) / w,
                (y + height) / h,
                x / w
            );
        };
        wall(0., t, t, h - 2. * t);
        wall(w - t, t, t, h - 2. * t);
        if v > 0. {
            let l = (w - v) * 0.5;
            wall(0., 0., l, t);
            wall(w - l, 0., l, t);
            for y in [0., t * 0.5, t] {
                let _ = write!(details, "M{} {}H{}", l / w, y / h, (w - l) / w);
            }
        } else {
            wall(0., 0., w, t);
        }
        if d > 0. {
            let gap = t + (w - 2. * t - d) * 0.15;
            let left = if self.right_hinge { w - gap - d } else { gap };
            wall(0., h - t, left, t);
            wall(left + d, h - t, w - left - d, t);
            let (x, dx) = if self.right_hinge {
                (left + d, -d)
            } else {
                (left, d)
            };
            let y = h - t;
            // 四分之一圆门扇开启轨迹。
            let k = 0.5522847498;
            let _ = write!(
                details,
                "M{} {}V{}C{} {} {} {} {} {}",
                x / w,
                y / h,
                (y - d) / h,
                (x + k * dx) / w,
                (y - d) / h,
                (x + dx) / w,
                (y - k * d) / h,
                (x + dx) / w,
                y / h
            );
        } else {
            wall(0., h - t, w, t);
        }
        StencilDef {
            id: "floor_room".into(),
            name: "Room".into(),
            width: w,
            height: h,
            aspect: PackAspect::Variable,
            outline,
            details,
            filled: true,
            text_frame: None,
        }
    }
}

fn invalid() -> AppError {
    AppError::InvalidInput("房间尺寸或选择无效".into())
}
pub fn plan(
    page: &Page,
    selection: &[String],
    id: Option<&str>,
    at: Point,
    data: FloorPlan,
) -> AppResult<ops::ChangeSet> {
    if !data.valid() || !at.x.is_finite() || !at.y.is_finite() {
        return Err(invalid());
    }
    let (w, h) = (data.width * data.points(), data.height * data.points());
    let mut s = if let Some(id) = id {
        let e = page
            .elements
            .iter()
            .find(|e| e.base().id == id)
            .ok_or_else(invalid)?;
        let Element::Shape(s) = e else {
            return Err(invalid());
        };
        if s.floor.is_none()
            || s.base.group_id.is_some()
            || selection.len() != 1
            || selection[0] != id
            || layers::is_locked(page, e)
            || layers::is_hidden(page, e)
            || [
                ProtectionAspect::Width,
                ProtectionAspect::Height,
                ProtectionAspect::Aspect,
                ProtectionAspect::Style,
                ProtectionAspect::Text,
            ]
            .iter()
            .any(|a| s.base.protects(*a))
        {
            return Err(invalid());
        }
        let mut s = s.clone();
        s.base.width = w;
        s.base.height = h;
        s
    } else {
        if !layers::is_usable(page, page.active_layer.as_deref()) {
            return Err(invalid());
        }
        let rect = Bounds::from_rect(at.x - w / 2., at.y - h / 2., w, h);
        let (placed, _, owner) = placement::place(page, rect, None);
        if (placed.width() - w).abs() > 1e-6 {
            return Err(invalid());
        }
        let mut s = ShapeElement::new(placed.min_x, placed.min_y, w, h, ShapeKind::Rectangle);
        s.base.container_id = owner;
        s.style.fill = Fill::solid("#485767");
        s.style.stroke.width = 0.8;
        s.style.stroke.color = "#263a4d".into();
        s
    };
    s.floor = Some(Box::new(data));
    let mut e = Element::Shape(s);
    if id.is_some() {
        ops::update_elements(page, &[e])
    } else {
        layers::assign_target(page, &mut e);
        Ok(ops::insert_elements(page, &[e]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{model::PageSize, shapes::Geometry};
    fn sample() -> FloorPlan {
        FloorPlan {
            width: 6000.,
            height: 4000.,
            thickness: 200.,
            door: 900.,
            window: 1800.,
            right_hinge: false,
            scale: 50,
            unit: FloorUnit::M,
            precision: 2,
            marks: FloorMarks::Both,
            area: true,
        }
    }
    #[test]
    fn wall_area_and_labels_follow_frame_and_scale() {
        let mut data = sample();
        assert!(data.caption().contains("5.60 × 3.60 m"));
        assert!(data.caption().contains("20.16 m²"));
        let pt = data.points();
        let changed = data.current(7000. * pt, 4000. * pt);
        assert!(changed.caption().contains("23.76 m²"));
        data.unit = FloorUnit::Ft;
        assert!(data.caption().contains("217.00 ft²"));
        data.marks = FloorMarks::None;
        data.area = false;
        assert!(data.caption().is_empty());
    }
    #[test]
    fn protects_room_and_validates_openings() {
        let mut page = Page::new(
            "room",
            PageSize {
                width: 842.,
                height: 595.,
            },
        );
        let at = Point::new(350., 300.);
        let mut data = sample();
        let change = plan(&page, &[], None, at, data).unwrap();
        ops::apply_elements(&mut page.elements, &change.elements);
        let Element::Shape(s) = &page.elements[0] else {
            panic!()
        };
        let id = s.base.id.clone();
        let before = Geometry::of(s);
        let door = super::super::shapes::shape_details(before, s.base.width, s.base.height);
        assert!(door.contains('C'));
        data.right_hinge = true;
        let ids = vec![id.clone()];
        assert!(plan(&page, &[], Some(&id), at, data).is_err());
        let change = plan(&page, &ids, Some(&id), at, data).unwrap();
        ops::apply_elements(&mut page.elements, &change.elements);
        if let Element::Shape(s) = &mut page.elements[0] {
            assert_ne!(
                door,
                super::super::shapes::shape_details(Geometry::of(s), s.base.width, s.base.height)
            );
            s.base.locked = true;
        }
        assert!(plan(&page, &ids, Some(&id), at, data).is_err());
        for door in [-1., 3800., f64::NAN] {
            data.door = door;
            assert!(plan(&page, &[], None, at, data).is_err());
        }
    }
}
