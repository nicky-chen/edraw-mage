use super::{embedded::Assets, invalid, too_large};
use crate::{
    engine::{
        geom::{rotate_point, Point},
        layers,
        model::*,
        ops, theme,
    },
    error::AppResult,
};
use roxmltree::Node;
use std::collections::{BTreeSet, HashMap, HashSet};

type Warnings = BTreeSet<String>;
type Style<'a> = HashMap<&'a str, &'a str>;

// mxGraph 的默认单位是屏幕像素，文档用 pt。
pub(super) const PT: f64 = 72. / 96.;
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

#[derive(Default)]
struct Placement {
    at: Point,
    group: Option<String>,
    layer: Option<String>,
    locked: bool,
}

impl Placement {
    fn base(self, id: &str, width: f64, height: f64) -> ElementBase {
        let mut base = ElementBase::new(self.at.x, self.at.y, width, height);
        base.id = id.to_owned();
        base.group_id = self.group;
        base.layer_id = self.layer;
        base.locked = self.locked;
        base
    }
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
        if raw.matches(';').count() > 256 {
            return Err(too_large());
        }
        let mut attrs = HashMap::new();
        let mut shape = "";
        let mut rest = raw;
        while !rest.is_empty() {
            let mut end = rest.find(';').unwrap_or(rest.len());
            // 标准 data URI 的分号属于图片头，不能截成两条样式。
            if rest.starts_with("image=data:image/") && rest[end..].starts_with(";base64,") {
                end += 1;
                end += rest[end..].find(';').unwrap_or(rest.len() - end);
            }
            let pair = &rest[..end];
            rest = rest[end..].trim_start_matches(';');
            if pair.is_empty() {
                continue;
            }
            if let Some((k, v)) = pair.split_once('=') {
                attrs.insert(k, v);
            } else {
                shape = pair;
            }
        }
        // 只有内嵌资源不占普通样式的 64 KiB 预算，仍受整份 XML 展开上限约束。
        let inline = attrs
            .get("image")
            .filter(|s| s.starts_with("data:image/"))
            .map_or(0, |s| s.len());
        if raw.len() - inline > 65536 {
            return Err(too_large());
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
    // 相对坐标是父图形框中的比例，offset 仍以像素表示。线的 relative 仅用于标注。
    fn position(&self, parent: Option<&Self>, warnings: &mut Warnings) -> AppResult<Point> {
        let Some(g) = self.geo else {
            return Ok(Point::ZERO);
        };
        if g.attribute("relative") != Some("1") {
            return point(g, Point::ZERO);
        }
        let Some(parent) = parent.filter(|p| p.flag("vertex") && p.geo.is_some()) else {
            warnings.insert("drawio:style".into());
            return point(g, Point::ZERO);
        };
        let pg = parent.geo.ok_or_else(invalid)?;
        let w = length(pg, "width", 100.)?.max(1.);
        let h = length(pg, "height", 40.)?.max(1.);
        let mut at = Point::new(
            number(g.attribute("x"), 0.)? * w,
            number(g.attribute("y"), 0.)? * h,
        );
        if let Some(offset) = g
            .children()
            .find(|n| n.has_tag_name("mxPoint") && n.attribute("as") == Some("offset"))
        {
            at = point(offset, at)?;
        }
        let angle = parent.num("rotation", 0.)?;
        if angle != 0. {
            let half = Point::new(
                length(g, "width", 100.)?.max(1.) / 2.,
                length(g, "height", 40.)?.max(1.) / 2.,
            );
            at = rotate_point(at.add(half), Point::new(w / 2., h / 2.), angle).sub(half);
        }
        Ok(at)
    }

    fn origin(
        &self,
        cells: &[Self],
        lookup: &HashMap<&str, usize>,
        layer_ids: &HashMap<&str, Option<String>>,
        warnings: &mut Warnings,
    ) -> AppResult<Option<Placement>> {
        let mut current = self;
        let mut placement = Placement::default();
        for _ in 0..64 {
            if let Some(layer) = layer_ids.get(current.id) {
                placement.layer.clone_from(layer);
                return Ok(Some(placement));
            }
            if current.xml.attribute("visible") == Some("0") {
                warnings.insert("drawio:hidden".into());
                return Ok(None);
            }
            placement.locked |= current.style("locked") == Some("1");
            let parent = current
                .xml
                .attribute("parent")
                .map(|id| lookup.get(id).map(|&i| &cells[i]).ok_or_else(invalid))
                .transpose()?;
            if parent.is_some_and(|p| p.flag("edge")) {
                return Ok(None);
            }
            if current.flag("vertex") {
                placement.at = placement.at.add(current.position(parent, warnings)?);
            }
            let Some(parent) = parent else {
                return Ok(Some(placement));
            };
            if parent.flag("vertex") {
                if placement.group.is_some() {
                    warnings.insert("drawio:style".into());
                }
                placement.group = Some(parent.native.clone());
            }
            current = parent;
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
            corner_radius: None,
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
    fn vertex_base(&self, placement: Placement) -> AppResult<ElementBase> {
        let geo = self.geo.ok_or_else(invalid)?;
        let mut base = placement.base(
            &self.native,
            length(geo, "width", 100.)?.max(1.),
            length(geo, "height", 40.)?.max(1.),
        );
        base.rotation = self.num("rotation", 0.)?.rem_euclid(360.);
        base.flip_h = self.style("flipH") == Some("1");
        base.flip_v = self.style("flipV") == Some("1");
        Ok(base)
    }

    fn embedded_image(
        &self,
        frame: &ElementBase,
        assets: &mut Assets,
        warnings: &mut Warnings,
    ) -> AppResult<Option<(Element, Option<Element>)>> {
        if self.shape != "image" {
            return Ok(None);
        }
        let Some((asset, mime, size)) = self.style("image").and_then(|uri| assets.resolve(uri))
        else {
            return Ok(None);
        };
        let mut base = frame.clone();
        if self.style("imageAspect") != Some("0") {
            let (w, h) = (f64::from(size.width), f64::from(size.height));
            let scale = (frame.width / w).min(frame.height / h);
            base.width = w * scale;
            base.height = h * scale;
            base.x += (frame.width - base.width) / 2.;
            base.y += (frame.height - base.height) / 2.;
        }
        let mut image = ImageElement::new(base, asset, mime, size.width, size.height, "");
        if let Some(border) = self.style("imageBorder").filter(|s| *s != "none") {
            image.style.stroke = self.stroke(warnings)?;
            image.style.stroke.color = color(Some(border), "#000000", warnings);
        }
        if self.style("imageBackground").is_some_and(|s| s != "none")
            || self.num("opacity", 100.)? != 100.
        {
            warnings.insert("drawio:style".into());
        }
        let text = self.text(self.name, warnings)?;
        Ok(Some((Element::Image(image), self.caption(frame, text))))
    }

    fn caption(&self, frame: &ElementBase, text: TextProps) -> Option<Element> {
        if text.content.is_empty() {
            None
        } else {
            let mut base = frame.clone();
            base.id = new_id();
            base.group_id = Some(frame.group_id.clone().unwrap_or_else(|| frame.id.clone()));
            base.flip_h = false;
            base.flip_v = false;
            let dx = match self.style("labelPosition") {
                Some("left") => -frame.width,
                Some("right") => frame.width,
                _ => 0.,
            };
            let dy = match self.style("verticalLabelPosition") {
                Some("top") => -frame.height,
                Some("bottom") => frame.height,
                _ => 0.,
            };
            let offset = rotate_point(Point::new(dx, dy), Point::new(0., 0.), frame.rotation);
            base.x += offset.x;
            base.y += offset.y;
            Some(Element::Text(TextElement {
                base,
                text,
                style: TextBoxStyle::default(),
            }))
        }
    }

    fn vertex(&self, base: ElementBase, warnings: &mut Warnings) -> AppResult<Element> {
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
        let stencil = super::symbols::installed(self.shape);
        let shape = self
            .bpmn(warnings)
            .or_else(|| {
                super::symbols::builtin(
                    self.shape,
                    self.style("rounded") == Some("1"),
                    self.style("operation"),
                    self.style("negating") == Some("1"),
                )
            })
            .unwrap_or_else(|| {
                if stencil.is_none() {
                    warnings.insert("drawio:shape".into());
                }
                ShapeKind::Rectangle
            });
        let mut shape = ShapeElement {
            base,
            shape,
            text: (!props.content.is_empty()).then_some(props),
            style: ShapeStyle {
                fill,
                stroke,
                shadow: None,
            },
            stencil,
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
            map_part: None,
            floor: None,
            gantt_header: None,
            auto_members: None,
            sheet_formulas: None,
            child_layout: None,
        };
        if self
            .style("points")
            .is_some_and(|s| !super::constraints::append(&mut shape, s))
        {
            warnings.insert("drawio:style".into());
        }
        Ok(Element::Shape(shape))
    }

    fn bpmn(&self, warnings: &mut Warnings) -> Option<ShapeKind> {
        use ShapeKind::*;
        match self.shape {
            "mxgraph.bpmn.task2" => {
                if [
                    "isLoopStandard",
                    "isLoopSub",
                    "isLoopMultiSeq",
                    "isLoopMultiParallel",
                    "isLoopComp",
                    "isAdHoc",
                ]
                .iter()
                .any(|k| self.style(k) == Some("1"))
                    || self.style("bpmnShapeType").is_some()
                {
                    warnings.insert("drawio:style".into());
                }
                Some(match self.style("taskMarker") {
                    Some("user") => BpmnUser,
                    Some("service") => BpmnService,
                    None | Some("abstract") => RoundedRectangle,
                    _ => {
                        warnings.insert("drawio:style".into());
                        RoundedRectangle
                    }
                })
            }
            "mxgraph.bpmn.event" => {
                if !matches!(
                    self.style("symbol"),
                    None | Some("general" | "none" | "terminate2")
                ) {
                    warnings.insert("drawio:style".into());
                }
                Some(match self.style("outline") {
                    Some("throwing" | "catching" | "boundInt" | "boundNonint") => BpmnIntermediate,
                    Some("end") => BpmnEnd,
                    None | Some("standard" | "eventInt" | "eventNonint") => BpmnStart,
                    _ => {
                        warnings.insert("drawio:style".into());
                        Ellipse
                    }
                })
            }
            "mxgraph.bpmn.gateway2" => Some(match self.style("gwType") {
                Some("exclusive") => BpmnExclusive,
                Some("parallel") => BpmnParallel,
                None if self.style("outline") == Some("none") => Diamond,
                _ => {
                    warnings.insert("drawio:style".into());
                    Diamond
                }
            }),
            _ => None,
        }
    }
}

fn point(node: Node<'_, '_>, at: Point) -> AppResult<Point> {
    Ok(Point {
        x: at.x + length(node, "x", 0.)?,
        y: at.y + length(node, "y", 0.)?,
    })
}
fn arrow(name: Option<&str>, fill: Option<&str>, default: Arrowhead) -> Arrowhead {
    match name {
        Some("none") => Arrowhead::None,
        Some("open" | "openThin") => Arrowhead::Open,
        Some("block" | "blockThin") if fill == Some("0") => Arrowhead::HollowTriangle,
        Some("diamond" | "diamondThin") if fill == Some("0") => Arrowhead::HollowDiamond,
        Some("diamond" | "diamondThin") => Arrowhead::Diamond,
        Some("ERmandOne") => Arrowhead::ErOne,
        Some("ERzeroToOne") => Arrowhead::ErOptional,
        Some("ERoneToMany") => Arrowhead::ErOneMany,
        Some("ERzeroToMany") => Arrowhead::ErMany,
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
        nodes: &HashMap<&str, &Element>,
    ) -> AppResult<Option<Endpoint>> {
        let (ref_key, point_key, x, y) = if source {
            ("source", "sourcePoint", "exitX", "exitY")
        } else {
            ("target", "targetPoint", "entryX", "entryY")
        };
        if let Some(node) = self.xml.attribute(ref_key).and_then(|id| nodes.get(id)) {
            let port = if self.style(x).is_some() && self.style(y).is_some() {
                let (dx, dy, perimeter) = if source {
                    ("exitDx", "exitDy", "exitPerimeter")
                } else {
                    ("entryDx", "entryDy", "entryPerimeter")
                };
                super::constraints::Constraint {
                    ratio: Point::new(
                        self.num(x, 0.)?.clamp(0., 1.),
                        self.num(y, 0.)?.clamp(0., 1.),
                    ),
                    offset: Point::new(self.num(dx, 0.)? * PT, self.num(dy, 0.)? * PT),
                    perimeter: self.style(perimeter) != Some("0"),
                }
                .bind(node)
            } else {
                PortRef::Auto
            };
            return Ok(Some(Endpoint::Port {
                element_id: node.base().id.clone(),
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
        placement: Placement,
        nodes: &HashMap<&str, &Element>,
        name: &str,
        warnings: &mut Warnings,
    ) -> AppResult<Option<Element>> {
        let at = placement.at;
        let (Some(start), Some(end)) = (
            self.endpoint(true, at, nodes)?,
            self.endpoint(false, at, nodes)?,
        ) else {
            warnings.insert("drawio:edge".into());
            return Ok(None);
        };
        let mut base = placement.base(&self.native, 0., 0.);
        base.x = 0.;
        base.y = 0.;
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
            flow_animation: None,
            text: (!text.content.is_empty()).then_some(text),
            style: LineStyle {
                color: line.color,
                width: line.width,
                dash: line.dash,
                opacity: line.opacity,
                begin_arrow: arrow(
                    self.style("startArrow"),
                    self.style("startFill"),
                    Arrowhead::None,
                ),
                end_arrow: arrow(
                    self.style("endArrow"),
                    self.style("endFill"),
                    Arrowhead::Triangle,
                ),
                ..Default::default()
            },
        })))
    }
}

pub(super) fn read(
    graph: Node<'_, '_>,
    name: String,
    warnings: &mut Warnings,
    assets: &mut Assets,
) -> AppResult<Page> {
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
    // 层是根节点的直接子节点。不能把图层锁复制到每个对象，否则解锁层后对象仍不能移动。
    let mut layer_ids = HashMap::new();
    for c in &cells {
        if c.flag("vertex") || c.flag("edge") {
            continue;
        }
        let Some(&parent) = c.xml.attribute("parent").and_then(|id| lookup.get(id)) else {
            continue;
        };
        let root = &cells[parent];
        if root.xml.attribute("parent").is_some() || root.flag("vertex") || root.flag("edge") {
            continue;
        }
        let visible = c.xml.attribute("visible") != Some("0");
        let locked = c.style("locked") == Some("1");
        let name = c.name.trim();
        let layer = if layer_ids.is_empty() && name.is_empty() {
            page.default_layer = DefaultLayer {
                visible,
                locked,
                printable: None,
            };
            None
        } else {
            page.layers.push(Layer {
                printable: None,
                id: c.native.clone(),
                name: if name.is_empty() {
                    format!("图层-{}", layer_ids.len() + 1)
                } else {
                    name.chars().take(100).collect()
                },
                visible,
                locked,
            });
            Some(c.native.clone())
        };
        if layer_ids.is_empty() {
            page.active_layer.clone_from(&layer);
        }
        layer_ids.insert(c.id, layer);
    }
    let mut labels = HashMap::new();
    let mut elements = Vec::with_capacity(cells.len());
    let mut captions = HashMap::new();
    // 先建所有节点，再按输入顺序补线，允许连接线写在图形之前。
    for c in &cells {
        if c.style("shadow") == Some("1") || (c.shape != "image" && c.style("image").is_some()) {
            warnings.insert("drawio:style".into());
        }
        let mut item = None;
        if c.flag("vertex") && c.shape != "group" {
            if let Some(placement) = c.origin(&cells, &lookup, &layer_ids, warnings)? {
                let base = c.vertex_base(placement)?;
                if let Some((image, caption)) = c.embedded_image(&base, assets, warnings)? {
                    item = Some(image);
                    if let Some(caption) = caption {
                        captions.insert(c.id, caption);
                    }
                } else {
                    if c.shape == "image" {
                        warnings.insert("drawio:style".into());
                    }
                    let mut vertex = c.vertex(base, warnings)?;
                    if matches!(c.style("labelPosition"), Some("left" | "right"))
                        || matches!(c.style("verticalLabelPosition"), Some("top" | "bottom"))
                    {
                        if let Element::Shape(shape) = &mut vertex {
                            if let Some(label) = shape
                                .text
                                .take()
                                .and_then(|text| c.caption(&shape.base, text))
                            {
                                captions.insert(c.id, label);
                            }
                        }
                    }
                    item = Some(vertex);
                }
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
    let nodes = cells
        .iter()
        .zip(&elements)
        .filter_map(|(cell, item)| item.as_ref().map(|e| (cell.id, e)))
        .collect();
    let mut edges = Vec::new();
    for (index, c) in cells.iter().enumerate() {
        if c.flag("edge") {
            if let Some(placement) = c.origin(&cells, &lookup, &layer_ids, warnings)? {
                let name = if c.name.is_empty() {
                    labels.get(c.id).copied().unwrap_or("")
                } else {
                    c.name
                };
                edges.push((index, c.edge(placement, &nodes, name, warnings)?));
            }
        }
    }
    for (index, edge) in edges {
        elements[index] = edge;
    }
    // 先画父框再画子项，兄弟节点保留源顺序。即使子项在 XML 中先出现也不会被父框盖住。
    let mut children = vec![Vec::new(); cells.len()];
    let mut stack = Vec::new();
    for (index, c) in cells.iter().enumerate().rev() {
        if let Some(id) = c.xml.attribute("parent") {
            children[*lookup.get(id).ok_or_else(invalid)?].push(index);
        } else {
            stack.push(index);
        }
    }
    let mut visited = 0;
    while let Some(index) = stack.pop() {
        visited += 1;
        page.elements.extend(elements[index].take());
        page.elements.extend(captions.remove(cells[index].id));
        stack.append(&mut children[index]);
    }
    if visited != cells.len() {
        return Err(invalid());
    }
    // 具有自身外观的父框与子图形同组。纯 group 本身不生成图元。
    let parents: HashSet<_> = page
        .elements
        .iter()
        .filter_map(|e| e.base().group_id.clone())
        .collect();
    for e in &mut page.elements {
        if e.base().group_id.is_none() && parents.contains(&e.base().id) {
            ops::set_group(e, Some(e.base().id.clone()));
        }
    }
    layers::normalize(&mut page);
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
