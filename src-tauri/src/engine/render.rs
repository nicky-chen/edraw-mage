//! 渲染列表：把文档元素变成前端「只会照着画」的渲染项。
//!
//! 几何全部在这里算完（路径、变换、样式），前端只把渲染项设置到 SVG 节点上；
//! 导出时也用同一份渲染项写 SVG，保证界面与导出一致。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::model::{DashStyle, Element};
use super::shapes::shape_path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/RenderItemKind.ts")]
pub enum RenderItemKind {
    Shape,
    Connector,
    Text,
}

/// 单个元素的渲染项。路径是元素局部坐标（原点在左上角），位置与旋转通过 x/y/rotation 表达。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/RenderItem.ts")]
pub struct RenderItem {
    pub id: String,
    pub kind: RenderItemKind,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation: f64,
    pub path: Option<String>,
    pub fill: Option<String>,
    pub stroke: String,
    pub stroke_width: f64,
    /// SVG `stroke-dasharray` 值；实线为 None。
    pub stroke_dasharray: Option<String>,
}

/// 渲染整页（按绘制顺序）。
pub fn render_page(page: &super::model::Page) -> Vec<RenderItem> {
    page.elements.iter().map(render_element).collect()
}

pub fn render_element(element: &Element) -> RenderItem {
    let base = element.base();
    let (kind, path, fill, stroke, stroke_width, dash) = match element {
        Element::Shape(s) => (
            RenderItemKind::Shape,
            Some(shape_path(s.shape, base.width, base.height)),
            s.style.fill.color.clone(),
            s.style.stroke.color.clone(),
            s.style.stroke.width,
            dasharray(s.style.stroke.dash),
        ),
        // 连接线与文本的完整几何在引擎核心阶段实现；这里先给出可画的占位。
        Element::Connector(_) => (
            RenderItemKind::Connector,
            None,
            None,
            String::new(),
            0.0,
            None,
        ),
        Element::Text(_) => (RenderItemKind::Text, None, None, String::new(), 0.0, None),
    };
    RenderItem {
        id: base.id.clone(),
        kind,
        x: base.x,
        y: base.y,
        width: base.width,
        height: base.height,
        rotation: base.rotation,
        path,
        fill,
        stroke,
        stroke_width,
        stroke_dasharray: dash,
    }
}

/// 虚线样式 → SVG `stroke-dasharray`（单位跟随线宽缩放）。
fn dasharray(dash: DashStyle) -> Option<String> {
    match dash {
        DashStyle::Solid => None,
        DashStyle::Dash => Some("4 3".to_string()),
        DashStyle::Dot => Some("1 3".to_string()),
        DashStyle::DashDot => Some("4 3 1 3".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Page, PageSize, ShapeElement, ShapeKind, Stroke};

    #[test]
    fn shape_renders_with_local_path_and_document_position() {
        let mut shape = ShapeElement::new(100.0, 50.0, 120.0, 60.0, ShapeKind::Rectangle);
        shape.base.rotation = 30.0;
        let item = render_element(&Element::Shape(shape));
        assert_eq!(item.kind, RenderItemKind::Shape);
        assert_eq!(
            (item.x, item.y, item.width, item.height),
            (100.0, 50.0, 120.0, 60.0)
        );
        assert_eq!(item.rotation, 30.0);
        assert_eq!(item.path.as_deref(), Some("M0 0 H120 V60 H0 Z"));
        assert_eq!(item.fill.as_deref(), Some("#ffffff"));
        assert_eq!(item.stroke, "#191919");
        assert_eq!(item.stroke_width, 1.0);
    }

    #[test]
    fn dashed_stroke_maps_to_dasharray() {
        let mut shape = ShapeElement::new(0.0, 0.0, 10.0, 10.0, ShapeKind::Ellipse);
        shape.style.stroke = Stroke {
            color: "#3498db".to_string(),
            width: 2.0,
            dash: DashStyle::Dash,
        };
        let item = render_element(&Element::Shape(shape));
        assert_eq!(item.stroke, "#3498db");
        assert_eq!(item.stroke_width, 2.0);
        assert_eq!(item.stroke_dasharray.as_deref(), Some("4 3"));
    }

    #[test]
    fn render_page_keeps_draw_order() {
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.elements.push(Element::Shape(ShapeElement::new(
            0.0,
            0.0,
            10.0,
            10.0,
            ShapeKind::Rectangle,
        )));
        page.elements.push(Element::Shape(ShapeElement::new(
            20.0,
            0.0,
            10.0,
            10.0,
            ShapeKind::Ellipse,
        )));
        let items = render_page(&page);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].path.as_deref(), Some("M0 0 H10 V10 H0 Z"));
        assert_eq!(
            items[1].path.as_deref(),
            Some("M5 0 A5 5 0 1 1 5 10 A5 5 0 1 1 5 0 Z")
        );
    }
}
