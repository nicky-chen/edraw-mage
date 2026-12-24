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
#[ts(export, export_to = "../../src/lib/types/bindings/FloorSide.ts")]
pub enum FloorSide {
    Top,
    Right,
    Bottom,
    Left,
}

impl FloorSide {
    fn horizontal(self) -> bool {
        matches!(self, Self::Top | Self::Bottom)
    }
}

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub wall_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub door_side: Option<FloorSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub window_side: Option<FloorSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub door_offset: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub window_offset: Option<u8>,
}
impl FloorPlan {
    pub fn wall(self) -> bool {
        self.wall_only == Some(true)
    }
    fn length(self, side: FloorSide) -> f64 {
        if side.horizontal() {
            self.width
        } else {
            self.height
        }
    }
    fn door_wall(self) -> FloorSide {
        self.door_side.unwrap_or(FloorSide::Bottom)
    }
    fn window_wall(self) -> FloorSide {
        self.window_side.unwrap_or(FloorSide::Top)
    }
    fn start(self, door: bool) -> f64 {
        let (side, size, offset) = if door {
            (
                self.door_wall(),
                self.door,
                self.door_offset
                    .unwrap_or(if self.right_hinge { 85 } else { 15 }),
            )
        } else {
            (
                self.window_wall(),
                self.window,
                self.window_offset.unwrap_or(50),
            )
        };
        self.thickness + (self.length(side) - 2. * self.thickness - size) * f64::from(offset) / 100.
    }
    fn overlap(self) -> bool {
        self.door_wall() == self.window_wall()
            && self.door > 0.
            && self.window > 0.
            && self.start(true) < self.start(false) + self.window
            && self.start(false) < self.start(true) + self.door
    }
    fn points(self) -> f64 {
        72. / (25.4 * f64::from(self.scale.max(1)))
    }
    pub fn current(mut self, w: f64, h: f64) -> Self {
        let pt = self.points();
        // 绘图手柄可以改变外框。过小的房间按当前空间收紧门窗尺寸。
        self.width = (w / pt * 1000.).round() / 1000.;
        self.height = (h / pt * 1000.).round() / 1000.;
        if self.wall() {
            self.thickness = self.height;
            return self;
        }
        self.thickness = self.thickness.min(self.width.min(self.height) * 0.4);
        let inner = self.width - 2. * self.thickness;
        self.door = self
            .door
            .min(inner.min(self.height - 2. * self.thickness) * 0.9);
        self.window = self
            .window
            .min((self.length(self.window_wall()) - 2. * self.thickness) * 0.95);
        if self.overlap() {
            // 拖拽缩小到放不下时，同墙开口按相同比例收紧，保留各自位置百分比。
            let original = self;
            let (mut lo, mut hi) = (0., 1.);
            for _ in 0..20 {
                let mid = (lo + hi) / 2.;
                self.door = original.door * mid;
                self.window = original.window * mid;
                if self.overlap() {
                    hi = mid
                } else {
                    lo = mid
                }
            }
            self.door = original.door * lo;
            self.window = original.window * lo;
        }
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
        if self.wall() {
            return (1..=10000).contains(&self.scale)
                && self.precision <= 4
                && (8. ..=5000.).contains(&(w * pt))
                && (0.5..=w * pt).contains(&(t * pt));
        }
        self.door_offset.unwrap_or(0) <= 100
            && self.window_offset.unwrap_or(0) <= 100
            && !self.overlap()
            && (1..=10000).contains(&self.scale)
            && self.precision <= 4
            && [w, h].iter().all(|n| (36. ..=5000.).contains(&(n * pt)))
            && (1. ..=w.min(h) * 0.4).contains(&t)
            && (0. ..=(w.min(h) - 2. * t) * 0.9).contains(&d)
            && (0. ..=(self.length(self.window_wall()) - 2. * t) * 0.95).contains(&v)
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
        if self.wall() {
            return if self.marks == FloorMarks::None {
                String::new()
            } else {
                size(0.)
            };
        }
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
        if self.wall() {
            wall(0., 0., w, h);
        } else {
            for side in [
                FloorSide::Top,
                FloorSide::Right,
                FloorSide::Bottom,
                FloorSide::Left,
            ] {
                let len = self.length(side);
                let (start, end) = if side.horizontal() {
                    (0., len)
                } else {
                    (t, len - t)
                };
                let point = |u: f64, v: f64| -> String {
                    let (x, y) = match side {
                        FloorSide::Top => (u, v),
                        FloorSide::Bottom => (u, h - v),
                        FloorSide::Left => (v, u),
                        FloorSide::Right => (w - v, u),
                    };
                    format!("{} {}", x / w, y / h)
                };
                let mut segment = |a: f64, b: f64| {
                    if b <= a {
                        return;
                    }
                    match side {
                        FloorSide::Top => wall(a, 0., b - a, t),
                        FloorSide::Bottom => wall(a, h - t, b - a, t),
                        FloorSide::Left => wall(0., a, t, b - a),
                        FloorSide::Right => wall(w - t, a, t, b - a),
                    }
                };
                let mut cuts = Vec::new();
                if side == self.door_wall() && d > 0. {
                    let a = self.start(true);
                    cuts.push((a, a + d));
                    let (x, dx) = if self.right_hinge {
                        (a + d, -d)
                    } else {
                        (a, d)
                    };
                    let k = 0.5522847498;
                    let _ = write!(
                        details,
                        "M{}L{}C{} {} {}",
                        point(x, t),
                        point(x, t + d),
                        point(x + k * dx, t + d),
                        point(x + dx, t + k * d),
                        point(x + dx, t)
                    );
                }
                if side == self.window_wall() && v > 0. {
                    let a = self.start(false);
                    cuts.push((a, a + v));
                    for depth in [0., t / 2., t] {
                        let _ = write!(details, "M{}L{}", point(a, depth), point(a + v, depth));
                    }
                }
                cuts.sort_by(|a, b| a.0.total_cmp(&b.0));
                let mut from = start;
                for (a, b) in cuts {
                    segment(from, a);
                    from = b;
                }
                segment(from, end);
            }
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
    mut data: FloorPlan,
    all: bool,
) -> AppResult<ops::ChangeSet> {
    if all && id.is_none() {
        return Err(invalid());
    }
    if data.wall() {
        data.height = data.thickness;
        data.door = 0.;
        data.window = 0.;
        data.area = false;
    }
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
        if s.floor.as_ref().is_none_or(|old| old.wall() != data.wall())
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
        s.style.fill = Fill::solid(if data.wall() { "#c5d2dd" } else { "#485767" });
        s.style.stroke.width = 0.8;
        s.style.stroke.color = "#263a4d".into();
        s
    };
    s.floor = Some(Box::new(data));
    let mut e = Element::Shape(s);
    if id.is_some() {
        let mut updates = vec![e];
        if all {
            for other in &page.elements {
                let Element::Shape(s) = other else { continue };
                let Some(plan) = s.floor.as_ref() else {
                    continue;
                };
                if Some(s.base.id.as_str()) == id {
                    continue;
                }
                let mut draft = plan.current(s.base.width, s.base.height);
                draft.thickness = data.thickness;
                if !draft.valid()
                    || s.base.group_id.is_some()
                    || layers::is_hidden(page, other)
                    || layers::is_locked(page, other)
                    || [
                        ProtectionAspect::Style,
                        ProtectionAspect::Height,
                        ProtectionAspect::Text,
                        ProtectionAspect::Aspect,
                    ]
                    .iter()
                    .any(|a| s.base.protects(*a))
                {
                    return Err(invalid());
                }
                let mut next = s.clone();
                if draft.wall() {
                    draft.height = draft.thickness;
                    next.base.height = draft.height * draft.points();
                }
                next.floor = Some(Box::new(draft));
                updates.push(Element::Shape(next));
            }
        }
        ops::update_elements(page, &updates)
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
            wall_only: None,
            door_side: None,
            window_side: None,
            door_offset: None,
            window_offset: None,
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
    fn all_sides_overlapping_openings_and_wall_batch() {
        let mut room = sample();
        for side in [
            FloorSide::Left,
            FloorSide::Right,
            FloorSide::Top,
            FloorSide::Bottom,
        ] {
            room.door_side = Some(side);
            room.window_side = Some(side);
            room.door_offset = Some(50);
            room.window_offset = Some(50);
            assert!(!room.valid());
            room.door_offset = Some(0);
            room.window_offset = Some(100);
            assert!(room.valid());
            let def = room.geometry();
            super::super::shapes::path::parse_strict(&def.outline).unwrap();
            super::super::shapes::path::parse_strict(&def.details).unwrap();
        }
        let mut page = Page::new(
            "room",
            PageSize {
                width: 842.,
                height: 595.,
            },
        );
        let at = Point::new(350., 300.);
        let wall = FloorPlan {
            wall_only: Some(true),
            ..sample()
        };
        for input in [sample(), wall] {
            let change = plan(&page, &[], None, at, input, false).unwrap();
            ops::apply_elements(&mut page.elements, &change.elements);
        }
        let first = page.elements[0].base().id.clone();
        let ids = vec![first.clone()];
        room.thickness = 250.;
        let changed = plan(&page, &ids, Some(&first), at, room, true).unwrap();
        assert_eq!(changed.elements.len(), 2);
        ops::apply_elements(&mut page.elements, &changed.elements);
        assert!((page.elements[1].base().height - 250. * wall.points()).abs() < 1e-6);
        if let Element::Shape(s) = &mut page.elements[1] {
            s.base.locked = true
        }
        assert!(plan(&page, &ids, Some(&first), at, room, true).is_err());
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
        let change = plan(&page, &[], None, at, data, false).unwrap();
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
        assert!(plan(&page, &[], Some(&id), at, data, false).is_err());
        let change = plan(&page, &ids, Some(&id), at, data, false).unwrap();
        ops::apply_elements(&mut page.elements, &change.elements);
        if let Element::Shape(s) = &mut page.elements[0] {
            assert_ne!(
                door,
                super::super::shapes::shape_details(Geometry::of(s), s.base.width, s.base.height)
            );
            s.base.locked = true;
        }
        assert!(plan(&page, &ids, Some(&id), at, data, false).is_err());
        for door in [-1., 3800., f64::NAN] {
            data.door = door;
            assert!(plan(&page, &[], None, at, data, false).is_err());
        }
    }
}
