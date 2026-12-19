//! 主题：一组配色（填充序列、线条色、文字色、连接线色）。套用时给整页元素重新上色，
//! 几何与文字内容不动：形状的填充按它在页面里的先后轮换取色，原本没有填充的形状保持
//! 无填充；描边、文字、连接线各用主题的对应颜色。

use serde::Serialize;
use ts_rs::TS;

use super::model::{Element, FillKind, Page};
use super::ops::ChangeSet;

/// 给界面用的主题摘要：标识与配色（画色板预览）。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ThemeSummary.ts")]
pub struct ThemeSummary {
    pub id: String,
    pub fills: Vec<String>,
    pub line: String,
    pub text: String,
    pub connector: String,
}

/// 一个内置主题。名称不在数据里：界面按 `id` 走 i18n。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Theme {
    pub id: &'static str,
    /// 形状填充的取色序列（浅 → 深，按形状先后轮换）。
    pub fills: &'static [&'static str],
    pub line: &'static str,
    pub text: &'static str,
    pub connector: &'static str,
}

/// 内置主题。第一项是默认配色（与 `ShapeStyle::default` 一致）。
pub const THEMES: &[Theme] = &[
    Theme {
        id: "default",
        fills: &["#ffffff"],
        line: "#191919",
        text: "#191919",
        connector: "#191919",
    },
    Theme {
        id: "business",
        fills: &["#e8f1fd", "#d9ecff", "#8fc7ff", "#4892ff", "#0b5ed7"],
        line: "#0b5ed7",
        text: "#1f2d3d",
        connector: "#4892ff",
    },
    Theme {
        id: "fresh",
        fills: &["#f2fbf4", "#e3f6e8", "#a8e6b8", "#4cc27a", "#2a9d5c"],
        line: "#2a9d5c",
        text: "#1f3b2a",
        connector: "#4cc27a",
    },
    Theme {
        id: "warm",
        fills: &["#fff8ef", "#fff0dd", "#ffd1a8", "#ff9f55", "#e67e22"],
        line: "#d35400",
        text: "#4a2b12",
        connector: "#ff9f55",
    },
    Theme {
        id: "violet",
        fills: &["#f8f4fd", "#efe7fb", "#d3bdf3", "#a97ae0", "#7d4fbf"],
        line: "#6c3fb5",
        text: "#2e1f45",
        connector: "#a97ae0",
    },
    Theme {
        id: "sunset",
        fills: &["#fef3f1", "#fde8e4", "#f9b7ae", "#ef7a6b", "#c0392b"],
        line: "#a93226",
        text: "#3d1a15",
        connector: "#ef7a6b",
    },
    Theme {
        id: "grayscale",
        fills: &["#fafafa", "#f4f4f4", "#dcdcdc", "#a6a6a6", "#6e6e6e"],
        line: "#444444",
        text: "#222222",
        connector: "#8c8c8c",
    },
    Theme {
        id: "night",
        fills: &["#262e38", "#2b3440", "#34495e", "#3f5870", "#4a6785"],
        line: "#c9d4e0",
        text: "#f2f6fa",
        connector: "#9fb3c8",
    },
];

/// 按 id 找内置主题。
pub fn find(id: &str) -> Option<&'static Theme> {
    THEMES.iter().find(|theme| theme.id == id)
}

/// 全部内置主题的摘要（顺序即界面上的展示顺序）。
pub fn catalog() -> Vec<ThemeSummary> {
    THEMES
        .iter()
        .map(|theme| ThemeSummary {
            id: theme.id.to_string(),
            fills: theme.fills.iter().map(|color| color.to_string()).collect(),
            line: theme.line.to_string(),
            text: theme.text.to_string(),
            connector: theme.connector.to_string(),
        })
        .collect()
}

/// 给整页套用主题，返回变更集（没有任何变化时为空变更）。
pub fn apply(page: &Page, theme: &Theme) -> ChangeSet {
    let mut shape_index = 0usize;
    let updated: Vec<Element> = page
        .elements
        .iter()
        .map(|element| {
            let mut element = element.clone();
            match &mut element {
                super::model::Element::Shape(shape) => {
                    if shape.style.fill.kind == FillKind::Solid {
                        shape.style.fill.color =
                            Some(theme.fills[shape_index % theme.fills.len()].to_string());
                    }
                    shape_index += 1;
                    shape.style.stroke.color = theme.line.to_string();
                    if let Some(text) = &mut shape.text {
                        text.style.color = theme.text.to_string();
                    }
                }
                super::model::Element::Connector(connector) => {
                    connector.style.color = theme.connector.to_string();
                    if let Some(text) = &mut connector.text {
                        text.style.color = theme.text.to_string();
                    }
                }
                super::model::Element::Text(text) => text.text.style.color = theme.text.to_string(),
            }
            element
        })
        .collect();
    super::ops::update_elements(page, &updated).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{ConnectorElement, ElementBase, Fill, ShapeElement, ShapeKind};

    fn page_with_shapes() -> Page {
        let mut page = Page::new("页面-1", crate::engine::model::PageSize::A4_LANDSCAPE);
        for index in 0..3 {
            let mut shape =
                ShapeElement::new(10.0 * index as f64, 0.0, 40.0, 30.0, ShapeKind::Rectangle);
            if index == 1 {
                // 第二个图形没有填充：套主题后依然没有填充
                shape.style.fill = Fill {
                    kind: FillKind::None,
                    color: None,
                };
            }
            page.elements.push(Element::Shape(shape));
        }
        page.elements.push(Element::Connector(ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: crate::engine::model::ConnectorKind::Straight,
            start: crate::engine::model::Endpoint::Free {
                point: crate::engine::geom::Point::new(0.0, 0.0),
            },
            end: crate::engine::model::Endpoint::Free {
                point: crate::engine::geom::Point::new(50.0, 50.0),
            },
            waypoints: Vec::new(),
            style: crate::engine::model::LineStyle::default(),
            text: None,
        }));
        page
    }

    fn shape_at(page: &Page, index: usize) -> &ShapeElement {
        match &page.elements[index] {
            Element::Shape(shape) => shape,
            _ => panic!("不是形状"),
        }
    }

    #[test]
    fn catalog_lists_every_theme_with_its_colors() {
        let catalog = catalog();
        assert_eq!(catalog.len(), THEMES.len());
        assert!(find("business").is_some());
        assert!(find("nope").is_none());
        assert_eq!(catalog[0].id, "default");
        assert_eq!(catalog[0].fills, ["#ffffff"]);
    }

    #[test]
    fn applying_a_theme_recolors_in_draw_order_and_keeps_no_fill() {
        let page = page_with_shapes();
        let theme = find("business").unwrap();
        let change = apply(&page, theme);
        let mut doc = crate::engine::model::Document::new(
            "测试",
            crate::engine::model::PageSize::A4_LANDSCAPE,
        );
        doc.pages = vec![page];
        change.apply(&mut doc).expect("套用主题");
        let page = &doc.pages[0];
        assert_eq!(
            shape_at(page, 0).style.fill.color.as_deref(),
            Some("#e8f1fd")
        );
        assert_eq!(shape_at(page, 1).style.fill.kind, FillKind::None);
        // 没有填充的形状也占一个取色位：第三个取序列里的第三个
        assert_eq!(
            shape_at(page, 2).style.fill.color.as_deref(),
            Some("#8fc7ff")
        );
        assert_eq!(shape_at(page, 0).style.stroke.color, "#0b5ed7");
        match &page.elements[3] {
            Element::Connector(connector) => assert_eq!(connector.style.color, "#4892ff"),
            _ => panic!("不是连接线"),
        }
    }

    #[test]
    fn fill_sequence_wraps_around() {
        let mut page = page_with_shapes();
        for index in 3..8 {
            page.elements.push(Element::Shape(ShapeElement::new(
                0.0,
                index as f64,
                10.0,
                10.0,
                ShapeKind::Ellipse,
            )));
        }
        let theme = find("warm").unwrap();
        let change = apply(&page, theme);
        let mut doc = crate::engine::model::Document::new(
            "测试",
            crate::engine::model::PageSize::A4_LANDSCAPE,
        );
        doc.pages = vec![page];
        change.apply(&mut doc).expect("套用主题");
        let page = &doc.pages[0];
        // 元素下标 6 是第 5 个取色位：落回序列开头；下标 8 是第 7 个：取序列第 3 个
        assert_eq!(
            shape_at(page, 6).style.fill.color.as_deref(),
            Some("#fff8ef")
        );
        assert_eq!(
            shape_at(page, 8).style.fill.color.as_deref(),
            Some("#ffd1a8")
        );
    }
}
