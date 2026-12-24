//! 只取能落入文档模型的值。样式与节点可以任意先后声明，解析结束时再绑定。
use super::source;
use crate::engine::model::{DashStyle, FillKind, LineStyle, ShapeElement, TextStyle};
use std::collections::HashMap;

#[derive(Default, Clone)]
pub(super) struct Paint {
    fill: Option<Option<String>>,
    stroke: Option<String>,
    width: Option<f64>,
    dash: Option<DashStyle>,
    color: Option<String>,
    size: Option<f64>,
    bold: Option<bool>,
    italic: Option<bool>,
}

fn color(value: &str) -> Option<String> {
    let hex = value.strip_prefix('#')?;
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    match hex.len() {
        3 => Some(format!(
            "#{}",
            hex.chars().flat_map(|c| [c, c]).collect::<String>()
        )),
        6 => Some(value.to_string()),
        _ => None,
    }
}

fn points(raw: &str) -> Option<f64> {
    let (n, scale) = match raw.strip_suffix("pt") {
        Some(pt) => (pt, 1.0),
        None => (raw.strip_suffix("px").unwrap_or(raw), 0.75),
    };
    let pt = n.trim().parse::<f64>().ok()? * scale;
    (pt.is_finite() && pt >= 0.0).then_some(pt)
}

impl Paint {
    fn parse(raw: &str) -> Self {
        let mut result = Self::default();
        let css = raw.replace("\\,", " ").to_ascii_lowercase();
        for field in css.split(',') {
            let Some((name, value)) = field.split_once(':') else {
                continue;
            };
            let v = value.trim();
            match name.trim() {
                "fill" if matches!(v, "none" | "transparent") => result.fill = Some(None),
                "fill" => result.fill = color(v).map(Some),
                "stroke" => result.stroke = color(v),
                "color" => result.color = color(v),
                "stroke-width" => result.width = points(v).filter(|&n| n <= 100.0),
                "font-size" => result.size = points(v).filter(|n| (1.0..=400.0).contains(n)),
                "font-weight" => {
                    result.bold = match v {
                        "bold" | "700" | "800" | "900" => Some(true),
                        "normal" | "400" => Some(false),
                        _ => None,
                    }
                }
                "font-style" if matches!(v, "italic" | "normal") => {
                    result.italic = Some(v == "italic")
                }
                "stroke-dasharray" => {
                    result.dash = match v {
                        "none" | "0" => Some(DashStyle::Solid),
                        _ => v.split_whitespace().next().and_then(points).map(|len| {
                            if len <= 1.0 {
                                DashStyle::Dot
                            } else {
                                DashStyle::Dash
                            }
                        }),
                    }
                }
                _ => {}
            }
        }
        result
    }

    fn overlay(&mut self, next: &Self) {
        if next.fill.is_some() {
            self.fill.clone_from(&next.fill);
        }
        if next.stroke.is_some() {
            self.stroke.clone_from(&next.stroke);
        }
        if next.color.is_some() {
            self.color.clone_from(&next.color);
        }
        self.width = next.width.or(self.width);
        self.dash = next.dash.or(self.dash);
        self.size = next.size.or(self.size);
        self.bold = next.bold.or(self.bold);
        self.italic = next.italic.or(self.italic);
    }

    pub(super) fn text(&self, base: &TextStyle) -> TextStyle {
        let mut style = base.clone();
        if let Some(c) = &self.color {
            style.color.clone_from(c);
        }
        style.font_size = self.size.unwrap_or(style.font_size);
        style.bold = self.bold.unwrap_or(style.bold);
        style.italic = self.italic.unwrap_or(style.italic);
        style
    }

    pub(super) fn shape(&self, node: &mut ShapeElement) {
        if let Some(fill) = &self.fill {
            node.style.fill.kind = if fill.is_some() {
                FillKind::Solid
            } else {
                FillKind::None
            };
            node.style.fill.color.clone_from(fill);
        }
        let stroke = &mut node.style.stroke;
        if let Some(c) = &self.stroke {
            stroke.color.clone_from(c);
        }
        stroke.width = self.width.unwrap_or(stroke.width);
        stroke.dash = self.dash.unwrap_or(stroke.dash);
    }

    pub(super) fn line(&self, base: &LineStyle) -> LineStyle {
        let mut line = base.clone();
        if let Some(c) = &self.stroke {
            line.color.clone_from(c);
        }
        line.width = self.width.unwrap_or(line.width);
        line.dash = self.dash.unwrap_or(line.dash);
        line
    }
}

#[derive(Default)]
pub(super) struct Rules {
    classes: HashMap<String, Paint>,
    assigned: HashMap<String, Vec<String>>,
    direct: HashMap<String, Paint>,
    all_links: Paint,
    links: HashMap<usize, Paint>,
}

impl Rules {
    pub(super) fn assign(&mut self, id: &str, class: &str) {
        if !class.is_empty() && class.len() <= 256 {
            self.assigned
                .entry(id.to_string())
                .or_default()
                .push(class.to_string());
        }
    }

    pub(super) fn read(&mut self, keyword: &str, rest: &str) {
        let (ids, raw) = source::split_word(rest);
        let patch = Paint::parse(raw);
        for id in ids.split(',').filter(|id| !id.is_empty()) {
            match keyword {
                "classdef" => self
                    .classes
                    .entry(id.to_string())
                    .or_default()
                    .overlay(&patch),
                "class" => self.assign(id, raw.trim()),
                "style" => self
                    .direct
                    .entry(id.to_string())
                    .or_default()
                    .overlay(&patch),
                "linkstyle" if id == "default" => self.all_links.overlay(&patch),
                "linkstyle" => {
                    if let Ok(index) = id.parse() {
                        self.links.entry(index).or_default().overlay(&patch);
                    }
                }
                _ => {}
            }
        }
    }

    pub(super) fn node(&self, id: &str) -> Paint {
        let mut value = self.classes.get("default").cloned().unwrap_or_default();
        for name in self.assigned.get(id).into_iter().flatten() {
            if let Some(class) = self.classes.get(name) {
                value.overlay(class);
            }
        }
        if let Some(patch) = self.direct.get(id) {
            value.overlay(patch);
        }
        value
    }

    pub(super) fn link(&self, index: usize) -> Paint {
        let mut value = self.all_links.clone();
        if let Some(patch) = self.links.get(&index) {
            value.overlay(patch);
        }
        value
    }
}
