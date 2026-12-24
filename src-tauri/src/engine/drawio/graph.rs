use super::{invalid, too_large};
use crate::{
    engine::{geom::Point, model::*, ops, theme},
    error::AppResult,
};
use roxmltree::Node;
use std::collections::{BTreeSet, HashMap};

type Warnings = BTreeSet<String>;
type Style<'a> = HashMap<&'a str, &'a str>;

// mxGraph 的默认单位是屏幕像素，文档用 pt。
const PT: f64 = 72. / 96.;
fn number(raw: Option<&str>, default: f64) -> AppResult<f64> {
    match raw {
        None | Some("") => Ok(default),
        Some(raw) => raw
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|x| x.is_finite() && x.abs() <= 1_000_000.)
            .ok_or_else(invalid),
    }
}
fn length(node: Node<'_, '_>, key: &str, default: f64) -> AppResult<f64> {
    Ok(number(node.attribute(key), default)? * PT)
}
fn color(raw: Option<&str>, default: &str, warnings: &mut Warnings) -> String {
    match raw {
        None | Some("default" | "none" | "") => default.into(),
        Some(c) if theme::validate_color(c, "").is_ok() => c.into(),
        _ => {
            warnings.insert("drawio:style".into());
            default.into()
        }
    }
}
fn label(raw: &str, html: bool, warnings: &mut Warnings) -> AppResult<String> {
    if raw.len() > 65536 {
        return Err(too_large());
    }
    if !html {
        return Ok(raw.into());
    }
    // 只保留文本和换行，绝不挂载输入 HTML 或解析外部资源。
    let mut out = String::new();
    let mut rest = raw;
    while let Some((before, after)) = rest.split_once('<') {
        out.push_str(before);
        let Some((tag, tail)) = after.split_once('>') else {
            rest = &rest[before.len()..];
            break;
        };
        let name = tag
            .trim()
            .split_ascii_whitespace()
            .next()
            .unwrap_or("")
            .trim_end_matches('/')
            .to_ascii_lowercase();
        match name.as_str() {
            "br" => out.push('\n'),
            "p" | "div" | "li" if !out.is_empty() && !out.ends_with('\n') => out.push('\n'),
            "p" | "div" | "li" | "/p" | "/div" | "/li" => {}
            _ => {
                warnings.insert("drawio:style".into());
            }
        }
        rest = tail;
    }
    out.push_str(rest);
    Ok(out
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&"))
}

struct Cell<'a, 'i> {
    xml: Node<'a, 'i>,
    geo: Option<Node<'a, 'i>>,
    attrs: Style<'a>,
    shape: &'a str,
    id: &'a str,
    name: &'a str,
    native: String,
}
impl<'a, 'i> Cell<'a, 'i> {
    fn read(wrapper: Node<'a, 'i>) -> AppResult<Self> {
        let xml = if wrapper.has_tag_name("mxCell") {
            wrapper
        } else {
            wrapper
                .children()
                .find(|n| n.has_tag_name("mxCell"))
                .ok_or_else(invalid)?
        };
        let id = wrapper
            .attribute("id")
            .or_else(|| xml.attribute("id"))
            .filter(|s| !s.is_empty() && s.len() <= 512)
            .ok_or_else(invalid)?;
        let name = wrapper
            .attribute("label")
            .or_else(|| xml.attribute("value"))
            .unwrap_or("");
        let raw = xml.attribute("style").unwrap_or("");
        if raw.len() > 65536 || raw.matches(';').count() > 256 {
            return Err(too_large());
        }
        let mut attrs = HashMap::new();
        let mut shape = "";
        for pair in raw.split(';').filter(|s| !s.is_empty()) {
            if let Some((k, v)) = pair.split_once('=') {
                attrs.insert(k, v);
            } else {
                shape = pair;
            }
        }
        shape = attrs.get("shape").copied().unwrap_or(shape);
        Ok(Self {
            xml,
            geo: xml.children().find(|n| n.has_tag_name("mxGeometry")),
            attrs,
            shape,
            id,
            name,
            native: new_id(),
        })
    }
    fn flag(&self, key: &str) -> bool {
        self.xml.attribute(key) == Some("1")
    }
    fn style(&self, key: &str) -> Option<&'a str> {
        self.attrs.get(key).copied()
    }
    fn num(&self, key: &str, default: f64) -> AppResult<f64> {
        number(self.style(key), default)
    }
    fn origin(
        &self,
        cells: &[Self],
        lookup: &HashMap<&str, usize>,
        warnings: &mut Warnings,
    ) -> AppResult<Option<(Point, Option<String>)>> {
        let mut current = self;
        let mut at = Point { x: 0., y: 0. };
        let mut group = None;
        for _ in 0..64 {
            if current.xml.attribute("visible") == Some("0") {
                warnings.insert("drawio:hidden".into());
                return Ok(None);
            }
            let Some(parent) = current.xml.attribute("parent") else {
                return Ok(Some((at, group)));
            };
            current = &cells[*lookup.get(parent).ok_or_else(invalid)?];
            if current.flag("edge") {
                return Ok(None);
            }
            if current.flag("vertex") {
                if let Some(g) = current.geo {
                    at.x += length(g, "x", 0.)?;
                    at.y += length(g, "y", 0.)?;
                }
                if group.is_some() || current.shape != "group" {
                    warnings.insert("drawio:style".into());
                }
                group = Some(current.native.clone());
            }
        }
        Err(invalid())
    }
    fn text(&self, raw: &str, warnings: &mut Warnings) -> AppResult<TextProps> {
        let flags = self.num("fontStyle", 0.)? as u32;
        let mut style = TextStyle {
            font_size: (self.num("fontSize", 12.)? * PT).clamp(1., 400.),
            color: color(self.style("fontColor"), "#000000", warnings),
            bold: flags & 1 != 0,
            italic: flags & 2 != 0,
            underline: flags & 4 != 0,
            strike: flags & 8 != 0,
            align: match self.style("align") {
                Some("left") => TextAlign::Left,
                Some("right") => TextAlign::Right,
                _ => TextAlign::Center,
            },
            v_align: match self.style("verticalAlign") {
                Some("top") => VAlign::Top,
                Some("bottom") => VAlign::Bottom,
                _ => VAlign::Middle,
            },
            ..Default::default()
        };
        if let Some(font) = self
            .style("fontFamily")
            .filter(|s| !s.is_empty() && s.len() <= 128)
        {
            style.font_family = font.into();
        }
        let mut props = TextProps::new(
            label(raw, self.style("html") == Some("1"), warnings)?,
            style,
        );
        props.wrap = self.style("whiteSpace") == Some("wrap");
        Ok(props)
    }
    fn stroke(&self, warnings: &mut Warnings) -> AppResult<Stroke> {
        let line = self.style("strokeColor");
        Ok(Stroke {
            color: color(line, "#000000", warnings),
            width: if line == Some("none") || (self.shape == "text" && line.is_none()) {
                0.
            } else {
                (self.num("strokeWidth", 1.)? * PT).clamp(0., 100.)
            },
            dash: if self.style("dashed") == Some("1") {
                DashStyle::Dash
            } else {
                DashStyle::Solid
            },
            opacity: (self.num("strokeOpacity", 100.)? / 100.).clamp(0., 1.)
                * (self.num("opacity", 100.)? / 100.).clamp(0., 1.),
            line_cap: None,
            arrow_scale: None,
            begin_arrow_scale: None,
            end_arrow_scale: None,
            sketch: None,
            compound: None,
            line_gradient: None,
        })
    }
    fn vertex(
        &self,
        at: Point,
        group: Option<String>,
        warnings: &mut Warnings,
    ) -> AppResult<Element> {
        let geo = self.geo.ok_or_else(invalid)?;
        if geo.attribute("relative") == Some("1") {
            warnings.insert("drawio:style".into());
        }
        let mut base = ElementBase::new(
            at.x + length(geo, "x", 0.)?,
            at.y + length(geo, "y", 0.)?,
            length(geo, "width", 100.)?.max(1.),
            length(geo, "height", 40.)?.max(1.),
        );
        base.id = self.native.clone();
        base.group_id = group;
        base.rotation = self.num("rotation", 0.)?.rem_euclid(360.);
        base.flip_h = self.style("flipH") == Some("1");
        base.flip_v = self.style("flipV") == Some("1");
        let bg = self.style("fillColor");
        let mut fill = if bg == Some("none") || (self.shape == "text" && bg.is_none()) {
            Fill::none()
        } else {
            let from = color(bg, "#ffffff", warnings);
            if let Some(raw) = self.style("gradientColor").filter(|s| *s != "none") {
                let angle = match self.style("gradientDirection") {
                    Some("east") => 0.,
                    Some("west") => 180.,
                    Some("north") => 270.,
                    _ => 90.,
                };
                Fill::gradient(&from, color(Some(raw), &from, warnings), angle)
            } else {
                Fill::solid(from)
            }
        };
        fill.opacity = (self.num("opacity", 100.)? / 100.).clamp(0., 1.)
            * (self.num("fillOpacity", 100.)? / 100.).clamp(0., 1.);
        let stroke = self.stroke(warnings)?;
        let props = self.text(self.name, warnings)?;
        if self.shape == "text" {
            return Ok(Element::Text(TextElement {
                base,
                text: props,
                style: TextBoxStyle { fill, stroke },
            }));
        }
        use ShapeKind::*;
        let shape = match self.shape {
            "" | "rectangle" | "rect" => {
                if self.style("rounded") == Some("1") {
                    RoundedRectangle
                } else {
                    Rectangle
                }
            }
            "ellipse" => Ellipse,
            "rhombus" | "diamond" => Diamond,
            "triangle" => Triangle,
            "hexagon" => Hexagon,
            "parallelogram" => Parallelogram,
            "trapezoid" => Trapezoid,
            "cloud" => Cloud,
            "note" => Note,
            "cylinder" | "cylinder3" => Cylinder,
            "document" => Document,
            "process" => PredefinedProcess,
            "terminator" => Terminator,
            _ => {
                warnings.insert("drawio:shape".into());
                Rectangle
            }
        };
        Ok(Element::Shape(ShapeElement {
            base,
            shape,
            text: (!props.content.is_empty()).then_some(props),
            style: ShapeStyle {
                fill,
                stroke,
                shadow: None,
            },
            stencil: None,
            ports: vec![],
            text_frame: None,
            outline: None,
            task: None,
            numbering: None,
            smart: None,
            table_cell: None,
            vertical_lane: None,
            topic_mark: None,
            photo: None,
            part: None,
            branch_restore: None,
            data_rule: None,
            gantt_header: None,
            auto_members: None,
            sheet_formulas: None,
        }))
    }
}

fn point(node: Node<'_, '_>, at: Point) -> AppResult<Point> {
    Ok(Point {
        x: at.x + length(node, "x", 0.)?,
        y: at.y + length(node, "y", 0.)?,
    })
}
fn arrow(name: Option<&str>, default: Arrowhead) -> Arrowhead {
    match name {
        Some("none") => Arrowhead::None,
        Some("open" | "openThin") => Arrowhead::Open,
        Some("diamond" | "diamondThin") => Arrowhead::Diamond,
        Some("oval") => Arrowhead::Circle,
        Some("classic" | "classicThin") => Arrowhead::Stealth,
        Some(_) => Arrowhead::Triangle,
        None => default,
    }
}

impl Cell<'_, '_> {
    fn endpoint(
        &self,
        source: bool,
        at: Point,
        nodes: &HashMap<&str, String>,
    ) -> AppResult<Option<Endpoint>> {
        let (ref_key, point_key, x, y) = if source {
            ("source", "sourcePoint", "exitX", "exitY")
        } else {
            ("target", "targetPoint", "entryX", "entryY")
        };
        if let Some(id) = self.xml.attribute(ref_key).and_then(|id| nodes.get(id)) {
            let port = if self.style(x).is_some() && self.style(y).is_some() {
                PortRef::Ratio {
                    point: Point {
                        x: self.num(x, 0.)?.clamp(0., 1.),
                        y: self.num(y, 0.)?.clamp(0., 1.),
                    },
                }
            } else {
                PortRef::Auto
            };
            return Ok(Some(Endpoint::Port {
                element_id: id.clone(),
                port,
            }));
        }
        let p = self.geo.and_then(|g| {
            g.children()
                .find(|n| n.has_tag_name("mxPoint") && n.attribute("as") == Some(point_key))
        });
        p.map(|p| point(p, at).map(|point| Endpoint::Free { point }))
            .transpose()
    }
    fn edge(
        &self,
        at: Point,
        group: Option<String>,
        nodes: &HashMap<&str, String>,
        name: &str,
        warnings: &mut Warnings,
    ) -> AppResult<Option<Element>> {
        let (Some(start), Some(end)) = (
            self.endpoint(true, at, nodes)?,
            self.endpoint(false, at, nodes)?,
        ) else {
            warnings.insert("drawio:edge".into());
            return Ok(None);
        };
        let mut base = ElementBase::new(0., 0., 0., 0.);
        base.id = self.native.clone();
        base.group_id = group;
        let mut waypoints = vec![];
        if let Some(points) = self.geo.and_then(|g| {
            g.children()
                .find(|n| n.has_tag_name("Array") && n.attribute("as") == Some("points"))
        }) {
            for n in points.children().filter(|n| n.has_tag_name("mxPoint")) {
                if waypoints.len() >= 256 {
                    return Err(too_large());
                }
                waypoints.push(point(n, at)?);
            }
        }
        let line = self.stroke(warnings)?;
        let connector = match self.style("edgeStyle") {
            _ if self.style("curved") == Some("1") => ConnectorKind::Curved,
            Some(
                "orthogonalEdgeStyle"
                | "elbowEdgeStyle"
                | "entityRelationEdgeStyle"
                | "segmentEdgeStyle",
            ) => ConnectorKind::Orthogonal,
            None | Some("none") => ConnectorKind::Straight,
            _ => {
                warnings.insert("drawio:style".into());
                ConnectorKind::Straight
            }
        };
        let text = self.text(name, warnings)?;
        Ok(Some(Element::Connector(ConnectorElement {
            base,
            connector,
            start,
            end,
            waypoints,
            avoid: false,
            samples: vec![],
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            text: (!text.content.is_empty()).then_some(text),
            style: LineStyle {
                color: line.color,
                width: line.width,
                dash: line.dash,
                opacity: line.opacity,
                begin_arrow: arrow(self.style("startArrow"), Arrowhead::None),
                end_arrow: arrow(self.style("endArrow"), Arrowhead::Triangle),
                ..Default::default()
            },
        })))
    }
}

pub(super) fn read(graph: Node<'_, '_>, name: String, warnings: &mut Warnings) -> AppResult<Page> {
    let root = graph
        .children()
        .find(|n| n.has_tag_name("root"))
        .ok_or_else(invalid)?;
    let mut page = Page::new(
        name,
        PageSize {
            width: length(graph, "pageWidth", 827.)?.max(1.),
            height: length(graph, "pageHeight", 1169.)?.max(1.),
        },
    );
    if let Some(bg) = graph.attribute("background").filter(|v| *v != "none") {
        page.background = Some(color(Some(bg), "#ffffff", warnings));
    }
    let mut cells = vec![];
    let mut lookup = HashMap::new();
    for wrapper in root.children().filter(Node::is_element) {
        if cells.len() >= 5000 {
            return Err(too_large());
        }
        let cell = Cell::read(wrapper)?;
        if lookup.insert(cell.id, cells.len()).is_some() {
            return Err(invalid());
        }
        cells.push(cell);
    }
    let mut nodes = HashMap::new();
    let mut labels = HashMap::new();
    let mut elements = Vec::with_capacity(cells.len());
    // 先建所有节点，再按输入顺序补线，允许连接线写在图形之前。
    for c in &cells {
        if c.style("shadow") == Some("1") || c.style("image").is_some() {
            warnings.insert("drawio:style".into());
        }
        let mut item = None;
        if c.flag("vertex") && c.shape != "group" {
            if let Some((at, group)) = c.origin(&cells, &lookup, warnings)? {
                item = Some(c.vertex(at, group, warnings)?);
                nodes.insert(c.id, c.native.clone());
            } else if let Some(parent) = c
                .xml
                .attribute("parent")
                .filter(|s| lookup.get(s).is_some_and(|&i| cells[i].flag("edge")))
            {
                if c.xml.attribute("visible") != Some("0")
                    && (labels.insert(parent, c.name).is_some()
                        || !cells[lookup[parent]].name.is_empty())
                {
                    warnings.insert("drawio:style".into());
                }
            }
        }
        elements.push(item);
    }
    for (c, slot) in cells.iter().zip(&mut elements) {
        if c.flag("edge") {
            if let Some((at, group)) = c.origin(&cells, &lookup, warnings)? {
                let name = if c.name.is_empty() {
                    labels.get(c.id).copied().unwrap_or("")
                } else {
                    c.name
                };
                *slot = c.edge(at, group, &nodes, name, warnings)?;
            }
        }
    }
    page.elements = elements.into_iter().flatten().collect();
    if let Some(bounds) = ops::content_bounds(&page) {
        let dx = (-bounds.min_x).max(0.);
        let dy = (-bounds.min_y).max(0.);
        if dx > 0. || dy > 0. {
            page.elements = page
                .elements
                .iter()
                .map(|e| ops::translate_element(e, dx, dy))
                .collect();
        }
        page.size.width = page.size.width.max(bounds.max_x + dx);
        page.size.height = page.size.height.max(bounds.max_y + dy);
    }
    Ok(page)
}
