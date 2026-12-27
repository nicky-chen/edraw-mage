//! 符号工作表。只读同页图形的数值字段，不执行脚本。
mod links;
use super::{
    model::{Fill, FillKind, ShapeElement},
    ports::{fixed_port, PortTable},
    shapes::{
        self,
        path::{self, PathCmd},
        Geometry,
    },
    stencil, theme,
};
use crate::error::{AppError, AppResult};
#[cfg(test)]
use links::sync;
pub(crate) use links::{
    edit, read_page, references, remap, remove_ports, sync_changes, sync_frame, LinkedMovement,
};
use serde::Serialize;
use ts_rs::TS;
#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SheetCell.ts")]
pub struct SheetCell {
    pub key: String,
    pub value: String,
    pub editable: bool,
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub formula: Option<String>,
}
#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SymbolSheet.ts")]
pub struct SymbolSheet {
    pub name: String,
    pub transform: Vec<SheetCell>,
    pub ports: Vec<Vec<SheetCell>>,
    pub geometry: Vec<Vec<SheetCell>>,
    pub style: Vec<SheetCell>,
}

fn invalid() -> AppError {
    AppError::InvalidInput("单元格或公式不合法".into())
}
fn numeric(s: &ShapeElement) -> [(&'static str, f64); 6] {
    let b = &s.base;
    [
        ("Width", b.width),
        ("Height", b.height),
        ("Angle", b.rotation),
        ("GPinX", b.x + b.width / 2.),
        ("GPinY", b.y + b.height / 2.),
        ("LineWeight", s.style.stroke.width),
    ]
}
fn formula(raw: &str, resolve: &dyn Fn(&str) -> AppResult<f64>) -> AppResult<f64> {
    // 内部引用比显示编号长。运算符、括号与一元递归仍受原上限约束。
    if !raw.is_ascii()
        || raw.len() > 1024
        || raw.matches(|c: char| !links::word_char(c)).count() > 128
    {
        return Err(invalid());
    }
    struct Parser<'a> {
        buf: &'a str,
        resolve: &'a dyn Fn(&str) -> AppResult<f64>,
    }
    impl Parser<'_> {
        fn take(&mut self, c: char) -> bool {
            self.buf = self.buf.trim_start();
            if let Some(rest) = self.buf.strip_prefix(c) {
                self.buf = rest;
                true
            } else {
                false
            }
        }
        fn expression(&mut self, priority: u8) -> AppResult<f64> {
            let mut v = if self.take('(') {
                let v = self.expression(0)?;
                if !self.take(')') {
                    return Err(invalid());
                }
                v
            } else if self.take('-') {
                -self.expression(2)?
            } else if self.take('+') {
                self.expression(2)?
            } else {
                let end = self
                    .buf
                    .find(|c: char| !links::word_char(c))
                    .unwrap_or(self.buf.len());
                let (word, rest) = self.buf.split_at(end);
                self.buf = rest;
                if word.starts_with(|c: char| c.is_ascii_alphabetic()) {
                    (self.resolve)(word)?
                } else {
                    word.parse::<f64>().map_err(|_| invalid())?
                }
            };
            loop {
                if priority < 2 && self.take('*') {
                    v *= self.expression(2)?
                } else if priority < 2 && self.take('/') {
                    v /= self.expression(2)?
                } else if priority < 1 && self.take('+') {
                    v += self.expression(1)?
                } else if priority < 1 && self.take('-') {
                    v -= self.expression(1)?
                } else {
                    break;
                }
            }
            if v.is_finite() && v.abs() <= 1e7 {
                Ok(v)
            } else {
                Err(invalid())
            }
        }
    }
    let mut p = Parser {
        buf: raw.trim().strip_prefix('=').unwrap_or(raw.trim()),
        resolve,
    };
    let result = p.expression(0)?;
    if p.buf.trim().is_empty() {
        Ok(result)
    } else {
        Err(invalid())
    }
}
fn fmt(v: f64) -> String {
    format!("{v:.6}")
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_owned()
}
fn ratio(k: &str, r: f64) -> String {
    if r == 0. {
        "0".into()
    } else {
        format!("{k}*{}", fmt(r))
    }
}
fn cell(key: impl Into<String>, value: impl Into<String>, editable: bool) -> SheetCell {
    SheetCell {
        key: key.into(),
        value: value.into(),
        editable,
        formula: None,
    }
}
fn boolean(v: bool) -> String {
    if v {
        "TRUE".into()
    } else {
        "FALSE".into()
    }
}
fn unit_commands(s: &ShapeElement) -> Vec<PathCmd> {
    let b = &s.base;
    if let Some(path) = &s.outline {
        return path::parse(path);
    }
    path::scale_translate(
        &path::parse(&shapes::shape_path(Geometry::of(s), b.width, b.height)),
        1. / b.width,
        1. / b.height,
        0.,
        0.,
    )
}
fn can_edit_geometry(s: &ShapeElement) -> bool {
    s.stencil.is_none()
        && shapes::shape_details(Geometry::of(s), s.base.width, s.base.height).is_empty()
}
fn port_ratio(s: &ShapeElement, i: usize) -> Option<(f64, f64)> {
    let b = &s.base;
    let geo = Geometry::of(s);
    let standard = geo.declared_ports().is_empty();
    let table = PortTable::from(geo);
    let (rx, ry) = if i < table.base_count() {
        let index = if standard { [3, 0, 1, 2][i] } else { i };
        let p = fixed_port(table.clone(), b.width, b.height, index as u32)?;
        (p.x / b.width, p.y / b.height)
    } else {
        let port = s.ports.get(i - table.base_count())?;
        (port.x, port.y)
    };
    Some((rx, ry))
}

pub fn read(s: &ShapeElement, editable: bool) -> SymbolSheet {
    let b = &s.base;
    let fields = numeric(s);
    let number = |i: usize| {
        let (key, value) = fields[i];
        let text = if key == "LineWeight" {
            format!("{value:.6}")
        } else {
            format!("{value:.3}")
        };
        let mut result = cell(
            key,
            text.trim_end_matches('0').trim_end_matches('.'),
            editable,
        );
        result.formula = s
            .sheet_formulas
            .as_ref()
            .and_then(|links| links.get(key))
            .cloned();
        result
    };
    // 每行依次排尺寸、中心和镜像，末行是角度和局部中心。
    let transform = vec![
        number(0),
        number(3),
        cell("FlipX", boolean(b.flip_h), editable),
        number(1),
        number(4),
        cell("FlipY", boolean(b.flip_v), editable),
        number(2),
        cell("LocPinX", "Width*0.5", false),
        cell("LocPinY", "Height*0.5", false),
    ];
    let geo = Geometry::of(s);
    let table = PortTable::from(geo);
    let ports = (0..table.base_count() + s.ports.len())
        .filter_map(|i| {
            // 工作表左、上、右、下，引擎端口仍按上、右、下、左。库声明点保持声明顺序。
            let (rx, ry) = port_ratio(s, i)?;
            let key = format!("CPoints.Pt{}", i + 1);
            let custom = editable && i >= table.base_count();
            Some(vec![
                cell(format!("{key}.X"), ratio("Width", rx), custom),
                cell(format!("{key}.Y"), ratio("Height", ry), custom),
                cell(format!("{key}.Type"), "0", false),
            ])
        })
        .collect();
    let geom_edit = editable && can_edit_geometry(s);
    let geometry = unit_commands(s)
        .iter()
        .enumerate()
        .map(|(i, cmd)| {
            let (name, points) = match *cmd {
                PathCmd::Move(p) => ("MoveTo", vec![p]),
                PathCmd::Line(p) => ("LineTo", vec![p]),
                PathCmd::Quad(a, p) => ("QuadTo", vec![p, a]),
                PathCmd::Cubic(a, b, p) => ("CubicTo", vec![p, a, b]),
                PathCmd::Arc { to, .. } => ("ArcTo", vec![to]),
                PathCmd::Close => ("Close", vec![]),
            };
            let mut cells = vec![cell(format!("Geometry1.{i}.Name"), name, false)];
            for (j, p) in points.iter().enumerate() {
                for (axis, v) in [
                    (2 * j, ratio("Width", p.x)),
                    (2 * j + 1, ratio("Height", p.y)),
                ] {
                    let field = ["X", "Y", "A", "B", "C", "D"][axis];
                    cells.push(cell(format!("Geometry1.{i}.{field}"), v, geom_edit));
                }
            }
            cells
        })
        .collect();
    let mut sheet = SymbolSheet {
        name: s.stencil.clone().unwrap_or_else(|| {
            if s.outline.is_some() {
                "Path".into()
            } else {
                format!("{:?}", s.shape)
            }
        }),
        transform,
        ports,
        geometry,
        style: vec![
            cell(
                "Geometry1.NoFill",
                boolean(s.style.fill.kind == FillKind::None),
                editable,
            ),
            cell(
                "Geometry1.NoLine",
                boolean(s.style.stroke.width == 0.),
                editable,
            ),
            number(5),
            cell("LineColor", &s.style.stroke.color, editable),
            cell(
                "FillColor",
                s.style.fill.color.as_deref().unwrap_or(""),
                editable,
            ),
        ],
    };
    if let Some(links) = &s.sheet_formulas {
        for c in sheet.ports.iter_mut().chain(&mut sheet.geometry).flatten() {
            c.formula = links.get(&c.key).cloned();
        }
    }
    sheet
}

#[cfg(test)]
fn apply(s: &mut ShapeElement, key: &str, raw: &str) -> AppResult<()> {
    links::edit_single(s, key, raw)
}

fn apply_style(s: &mut ShapeElement, key: &str, raw: &str) -> AppResult<()> {
    let raw = raw.trim();
    let flag = || match raw.to_ascii_lowercase().as_str() {
        "true" | "1" => Ok(true),
        "false" | "0" => Ok(false),
        _ => Err(invalid()),
    };
    match key {
        "FlipX" => s.base.flip_h = flag()?,
        "FlipY" => s.base.flip_v = flag()?,
        "Geometry1.NoLine" => {
            if flag()? {
                s.style.stroke.width = 0.
            } else if s.style.stroke.width == 0. {
                s.style.stroke.width = 1.
            }
        }
        "Geometry1.NoFill" => {
            if flag()? {
                s.style.fill = Fill::none()
            } else if s.style.fill.kind == FillKind::None {
                s.style.fill = Fill::solid("#ffffff")
            }
        }
        "LineColor" => s.style.stroke.color = theme::validate_color(raw, key)?.to_owned(),
        "FillColor" => s.style.fill = Fill::solid(theme::validate_color(raw, key)?),
        _ => return Err(invalid()),
    }
    Ok(())
}

fn apply_number(s: &mut ShapeElement, key: &str, v: f64) -> AppResult<()> {
    let b = &mut s.base;
    match key {
        "Width" if (1.0..=100000.).contains(&v) => {
            b.x += (b.width - v) / 2.;
            b.width = v;
        }
        "Height" if (1.0..=100000.).contains(&v) => {
            b.y += (b.height - v) / 2.;
            b.height = v;
        }
        "Angle" => b.rotation = v.rem_euclid(360.),
        "GPinX" => b.x = v - b.width / 2.,
        "GPinY" => b.y = v - b.height / 2.,
        "LineWeight" if (0.0..=1000.).contains(&v) => s.style.stroke.width = v,
        _ => edit_coordinate(s, key, v)?,
    }
    Ok(())
}

fn coordinate_point<'a>(
    cmd: &'a mut PathCmd,
    field: &str,
) -> AppResult<&'a mut super::geom::Point> {
    let p = match (cmd, field) {
        (
            PathCmd::Move(p)
            | PathCmd::Line(p)
            | PathCmd::Quad(_, p)
            | PathCmd::Cubic(_, _, p)
            | PathCmd::Arc { to: p, .. },
            "X" | "Y",
        ) => p,
        (PathCmd::Quad(p, _) | PathCmd::Cubic(p, _, _), "A" | "B") => p,
        (PathCmd::Cubic(_, p, _), "C" | "D") => p,
        _ => return Err(invalid()),
    };
    Ok(p)
}

fn edit_coordinate(s: &mut ShapeElement, key: &str, v: f64) -> AppResult<()> {
    let mut parts = key.split('.');
    let section = parts.next().ok_or_else(invalid)?;
    let row = parts.next().ok_or_else(invalid)?;
    let field = parts.next().ok_or_else(invalid)?;
    if parts.next().is_some() {
        return Err(invalid());
    }
    let x = matches!(field, "X" | "A" | "C");
    let value = v / if x { s.base.width } else { s.base.height };
    if !value.is_finite() || value.abs() > 1000. {
        return Err(invalid());
    }
    if section == "CPoints" {
        let base = PortTable::of(s).base_count();
        let i = row
            .strip_prefix("Pt")
            .and_then(|r| r.parse::<usize>().ok())
            .and_then(|i| i.checked_sub(base + 1))
            .ok_or_else(invalid)?;
        let port = s.ports.get_mut(i).ok_or_else(invalid)?;
        if !(0.0..=1.).contains(&value) {
            return Err(invalid());
        }
        match field {
            "X" => port.x = value,
            "Y" => port.y = value,
            _ => return Err(invalid()),
        }
    } else if section == "Geometry1" && can_edit_geometry(s) {
        let mut cmds = unit_commands(s);
        let cmd = cmds
            .get_mut(row.parse::<usize>().map_err(|_| invalid())?)
            .ok_or_else(invalid)?;
        let p = coordinate_point(cmd, field)?;
        if x {
            p.x = value
        } else {
            p.y = value
        }
        s.outline = Some(stencil::emit_unit(&cmds).into_boxed_str());
    } else {
        return Err(invalid());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{CustomPort, ShapeKind};
    fn rect() -> ShapeElement {
        ShapeElement::new(12., 16., 90., 40., ShapeKind::Rectangle)
    }
    #[test]
    fn arithmetic_and_errors() {
        let mut s = rect();
        apply(&mut s, "Width", "=(Height+5)*3-Width/3").unwrap();
        assert_eq!(s.base.width, 105.);
        assert_eq!(s.base.x, 4.5);
        let original = s.clone();
        for bad in [
            "-1",
            "Width/0",
            "NaN",
            "Width*",
            "3+4)",
            "GPinY()",
            "infinity",
            "(2",
            "Width Height",
            "()",
        ] {
            assert!(apply(&mut s, "Width", bad).is_err(), "{bad}");
        }
        assert_eq!(s, original);
    }
    #[test]
    fn editable_coordinates_and_immutable_defaults() {
        let mut s = rect();
        s.ports.push(CustomPort {
            x: 0.25,
            y: 0.75,
            name: None,
        });
        let table = read(&s, true);
        assert_eq!(table.transform[1].key, "GPinX");
        assert_eq!(table.ports[0][0].value, "0");
        assert_eq!(table.ports[0][1].value, "Height*0.5");
        assert_eq!(table.ports[4][1].value, "Height*0.75");
        assert!(apply(&mut s, "CPoints.Pt1.X", "6").is_err());
        apply(&mut s, "CPoints.Pt5.X", "Width/2").unwrap();
        assert_eq!(s.ports[0].x, 0.5);
        apply(&mut s, "Geometry1.1.Y", "Height/4").unwrap();
        assert_eq!(read(&s, true).geometry[1][2].value, "Height*0.25");
        assert!(read(&s, false).transform.iter().all(|c| !c.editable));
    }
    #[test]
    fn linked_fields_recompute_in_dependency_order_and_keep_source() {
        let mut s = rect();
        apply(&mut s, "Width", "=height*2").unwrap();
        apply(&mut s, "Angle", "=LocPinX + 4").unwrap();
        apply(&mut s, "LineWeight", "=Angle / 10").unwrap();
        apply(&mut s, "Height", "60").unwrap();
        assert_eq!(
            (s.base.width, s.base.rotation, s.style.stroke.width),
            (120., 64., 6.4)
        );
        let data = serde_json::to_string(&s).unwrap();
        let mut restored: ShapeElement = serde_json::from_str(&data).unwrap();
        let table = read(&restored, true);
        assert_eq!(table.transform[0].formula.as_deref(), Some("=height*2"));
        assert_eq!(table.transform[0].value, "120");
        assert_eq!(table.style[2].formula.as_deref(), Some("=Angle / 10"));
        apply(&mut restored, "Height", "50").unwrap();
        assert_eq!(
            (
                restored.base.width,
                restored.base.rotation,
                restored.style.stroke.width
            ),
            (100., 54., 5.4)
        );
        apply(&mut restored, "Width", "Width+3").unwrap();
        apply(&mut restored, "Height", "44").unwrap();
        assert_eq!(restored.base.width, 103.);
        assert!(read(&restored, true).transform[0].formula.is_none());
        apply(&mut restored, "Geometry1.NoLine", "TRUE").unwrap();
        assert_eq!(restored.style.stroke.width, 0.);
        assert!(read(&restored, true).style[2].formula.is_none());
    }

    #[test]
    fn linked_fields_reject_indirect_cycles_and_bad_downstream_values_atomically() {
        let mut s = rect();
        apply(&mut s, "Width", "=Height * 2").unwrap();
        apply(&mut s, "LineWeight", "=100 / (Width-60)").unwrap();
        let before = s.clone();
        for raw in ["=LocPinX", "=LineWeight + 50", "30", "60000", "==45"] {
            assert!(apply(&mut s, "Height", raw).is_err(), "{raw}");
            assert_eq!(s, before);
        }
        apply(&mut s, "Height", "=Height+1").unwrap();
        assert_eq!((s.base.height, s.base.width), (41., 82.));
    }

    #[test]
    fn external_edits_update_dependents_without_overriding_manual_or_protected_width() {
        let mut s = rect();
        apply(&mut s, "Width", "=Height * 2").unwrap();
        apply(&mut s, "Angle", "=Width/2").unwrap();
        let before = crate::engine::model::Element::Shape(s);
        for (manual, protected, expected) in
            [(false, false, 100.), (true, false, 90.), (false, true, 80.)]
        {
            let mut after = before.clone();
            let crate::engine::model::Element::Shape(s) = &mut after else {
                panic!()
            };
            s.base.height = 50.;
            if manual {
                s.base.width = 90.;
            }
            s.base.protection.width = protected;
            sync(&before, &mut after);
            let crate::engine::model::Element::Shape(result) = after else {
                panic!()
            };
            assert_eq!(result.base.width, expected);
            assert_eq!(result.base.rotation, expected / 2.);
            assert_eq!(
                read(&result, true).transform[0].formula.is_some(),
                !manual && !protected
            );
        }
    }
}
