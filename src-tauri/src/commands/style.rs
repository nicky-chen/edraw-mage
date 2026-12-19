//! 样式与文字命令：样式提交（填充 / 线条 / 连接线线型与箭头）、文字样式、文字内容提交。
//! 全部返回场景快照；改到文档的命令随后自动保存草稿。
//!
//! 样式补丁只改给出的字段（`None` = 不改），作用对象是当前选择集；锁定只拦「拖得动」的
//! 几何修改，样式与文字照常可改。

use tauri::State;

use crate::commands::{active_page, commit_autosave, commit_change, editor_of_mut, scene_snapshot};
use crate::engine::dto::{
    SceneDto, StyleRequest, TextCommitRequest, TextStylePatch, TextStyleRequest,
};
use crate::engine::model::{Element, Stroke, TextProps, TextStyle};
use crate::engine::ops;
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

/// 对当前选择集改样式：形状吃填充与描边，连接线吃线条 / 箭头 / 线型，文本框不受影响。
pub fn handle_element_style_set(state: &mut EngineState, req: StyleRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let updated: Vec<Element> = page
            .elements
            .iter()
            .filter(|element| editor.selection.contains(&element.base().id))
            .map(|element| apply_style(element, &req))
            .collect();
        let change = ops::update_elements(&page, &updated)?;
        commit_change(editor, change, None)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

fn apply_style(element: &Element, req: &StyleRequest) -> Element {
    let mut element = element.clone();
    match &mut element {
        Element::Shape(shape) => {
            if let Some(fill) = &req.fill {
                shape.style.fill = fill.clone();
            }
            if let Some(patch) = &req.stroke {
                patch_stroke(&mut shape.style.stroke, patch);
            }
        }
        Element::Text(_) => {}
        Element::Connector(connector) => {
            if let Some(patch) = &req.stroke {
                if let Some(color) = &patch.color {
                    connector.style.color = color.clone();
                }
                if let Some(width) = patch.width {
                    connector.style.width = width.max(0.0);
                }
                if let Some(dash) = patch.dash {
                    connector.style.dash = dash;
                }
            }
            if let Some(kind) = req.connector_kind {
                connector.connector = kind;
            }
            if let Some(arrow) = req.begin_arrow {
                connector.style.begin_arrow = arrow;
            }
            if let Some(arrow) = req.end_arrow {
                connector.style.end_arrow = arrow;
            }
        }
    }
    element
}

fn patch_stroke(stroke: &mut Stroke, patch: &crate::engine::dto::StrokePatch) {
    if let Some(color) = &patch.color {
        stroke.color = color.clone();
    }
    if let Some(width) = patch.width {
        stroke.width = width.max(0.0);
    }
    if let Some(dash) = patch.dash {
        stroke.dash = dash;
    }
}

/// 对当前选择集里带文字的元素改文字样式（图形里的文字、连接线标注、文本框）。
pub fn handle_text_style_set(
    state: &mut EngineState,
    req: TextStyleRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let updated: Vec<Element> = page
            .elements
            .iter()
            .filter(|element| editor.selection.contains(&element.base().id))
            .filter_map(|element| apply_text_style(element, &req.style))
            .collect();
        let change = ops::update_elements(&page, &updated)?;
        commit_change(editor, change, None)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 没有文字的元素返回 `None`（不参与更新）。
fn apply_text_style(element: &Element, patch: &TextStylePatch) -> Option<Element> {
    let mut element = element.clone();
    let style = match &mut element {
        Element::Shape(shape) => shape.text.as_mut().map(|text| &mut text.style),
        Element::Connector(connector) => connector.text.as_mut().map(|text| &mut text.style),
        Element::Text(text) => Some(&mut text.text.style),
    }?;
    patch_text_style(style, patch);
    Some(element)
}

fn patch_text_style(style: &mut TextStyle, patch: &TextStylePatch) {
    if let Some(font_family) = &patch.font_family {
        style.font_family = font_family.clone();
    }
    if let Some(font_size) = patch.font_size {
        style.font_size = font_size.max(1.0);
    }
    if let Some(color) = &patch.color {
        style.color = color.clone();
    }
    if let Some(bold) = patch.bold {
        style.bold = bold;
    }
    if let Some(italic) = patch.italic {
        style.italic = italic;
    }
    if let Some(underline) = patch.underline {
        style.underline = underline;
    }
    if let Some(align) = patch.align {
        style.align = align;
    }
    if let Some(v_align) = patch.v_align {
        style.v_align = v_align;
    }
}

/// 提交文字内容（双击编辑后）：图形 / 连接线没有文字时新建一份（沿用默认样式），
/// 清空内容则删掉文字；文本框的文本永远在，只换内容。
pub fn handle_text_commit(state: &mut EngineState, req: TextCommitRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let element = page
            .elements
            .iter()
            .find(|element| element.base().id == req.id)
            .ok_or_else(|| AppError::NotFound(format!("元素 {} 不存在", req.id)))?;
        let mut updated = element.clone();
        let content = req.content.trim();
        match &mut updated {
            Element::Shape(shape) => set_text(&mut shape.text, content),
            Element::Connector(connector) => set_text(&mut connector.text, content),
            Element::Text(text) => text.text.content = content.to_string(),
        }
        let change = ops::update_elements(&page, &[updated])?;
        commit_change(editor, change, None)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

fn set_text(text: &mut Option<TextProps>, content: &str) {
    if content.is_empty() {
        *text = None;
        return;
    }
    match text {
        Some(existing) => existing.content = content.to_string(),
        None => {
            *text = Some(TextProps {
                content: content.to_string(),
                style: TextStyle::default(),
            })
        }
    }
}

// ---------------------------------------------------------------------------
// Tauri 命令薄封装
// ---------------------------------------------------------------------------

macro_rules! scene_command {
    ($command:ident, $handler:ident, $request:ty) => {
        #[tauri::command]
        pub fn $command(state: State<'_, SharedState>, req: $request) -> AppResult<SceneDto> {
            let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
            $handler(&mut guard, req)
        }
    };
}

scene_command!(element_style_set, handle_element_style_set, StyleRequest);
scene_command!(text_style_set, handle_text_style_set, TextStyleRequest);
scene_command!(text_commit, handle_text_commit, TextCommitRequest);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::handle_element_insert;
    use crate::engine::dto::{InsertShapeRequest, NewDocRequest, StrokePatch, TextInsertRequest};
    use crate::engine::model::{
        Arrowhead, ConnectorKind, DashStyle, Fill, FillKind, ShapeKind, TextAlign,
    };

    /// 新建文档，插入一个居中的矩形并选中它。
    fn state_with_shape() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 100.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
            },
        )
        .expect("插入");
        state
    }

    fn shape_style(state: &EngineState) -> (Fill, Stroke) {
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Shape(shape) = &page.elements[0] else {
            panic!("应是图形")
        };
        (shape.style.fill.clone(), shape.style.stroke.clone())
    }

    fn commit_text(state: &mut EngineState, content: &str) -> SceneDto {
        let id = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0]
            .base()
            .id
            .clone();
        handle_text_commit(
            state,
            TextCommitRequest {
                id,
                content: content.to_string(),
                zoom: 1.0,
            },
        )
        .expect("提交文字")
    }

    #[test]
    fn style_patch_changes_only_the_given_fields() {
        let mut state = state_with_shape();
        let before = shape_style(&state).1;
        handle_element_style_set(
            &mut state,
            StyleRequest {
                fill: Some(Fill {
                    kind: FillKind::None,
                    color: None,
                }),
                stroke: Some(StrokePatch {
                    color: Some("#ff0000".to_string()),
                    width: None,
                    dash: Some(DashStyle::Dash),
                }),
                begin_arrow: None,
                end_arrow: None,
                connector_kind: None,
                zoom: 1.0,
            },
        )
        .expect("样式");
        let (fill, stroke) = shape_style(&state);
        assert_eq!(fill.kind, FillKind::None);
        assert_eq!(stroke.color, "#ff0000");
        assert_eq!(stroke.dash, DashStyle::Dash);
        assert_eq!(stroke.width, before.width, "没给的线宽字段保持原值");
    }

    #[test]
    fn empty_patch_and_empty_selection_are_noops() {
        let mut state = state_with_shape();
        let before = shape_style(&state);
        handle_element_style_set(
            &mut state,
            StyleRequest {
                fill: None,
                stroke: None,
                begin_arrow: None,
                end_arrow: None,
                connector_kind: None,
                zoom: 1.0,
            },
        )
        .expect("样式");
        assert_eq!(shape_style(&state), before);
        state.editor.as_mut().expect("编辑器").selection.clear();
        handle_element_style_set(
            &mut state,
            StyleRequest {
                fill: Some(Fill {
                    kind: FillKind::None,
                    color: None,
                }),
                stroke: None,
                begin_arrow: None,
                end_arrow: None,
                connector_kind: None,
                zoom: 1.0,
            },
        )
        .expect("样式");
        assert_eq!(shape_style(&state), before, "空选区不改任何东西");
    }

    #[test]
    fn connector_style_sets_line_arrows_and_kind() {
        let mut state = state_with_shape();
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 300.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
            },
        )
        .expect("插入");
        crate::commands::arrange::handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: crate::engine::geom::Point::new(150.0, 125.0),
                end: crate::engine::geom::Point::new(350.0, 125.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let scene = handle_element_style_set(
            &mut state,
            StyleRequest {
                fill: None,
                stroke: Some(StrokePatch {
                    color: Some("#00ff00".to_string()),
                    width: Some(3.0),
                    dash: None,
                }),
                begin_arrow: Some(Arrowhead::Circle),
                end_arrow: Some(Arrowhead::None),
                connector_kind: Some(ConnectorKind::Curved),
                zoom: 1.0,
            },
        )
        .expect("样式");
        let item = scene
            .items
            .iter()
            .find(|item| item.kind == crate::engine::render::RenderItemKind::Connector)
            .expect("连接线渲染项");
        assert_eq!(item.stroke, "#00ff00");
        assert_eq!(item.stroke_width, 3.0);
        // 终点箭头去掉了，剩下的标记是起点的圆头箭头
        assert_eq!(
            item.marker_path.as_deref(),
            Some("M0 0 A4.5 4.5 0 1 1 9 0 A4.5 4.5 0 1 1 0 0 Z ")
        );
        assert!(
            item.path.as_deref().is_some_and(|path| path.contains('C')),
            "曲线"
        );
    }

    #[test]
    fn text_commit_creates_updates_and_clears_text() {
        let mut state = state_with_shape();
        let scene = commit_text(&mut state, "  开始  ");
        assert_eq!(scene.items[0].text.len(), 1);
        assert_eq!(scene.items[0].text[0].content, "开始", "去掉首尾空白");

        // 改文字样式：加粗、左对齐
        let scene = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                style: TextStylePatch {
                    font_family: None,
                    font_size: Some(14.0),
                    color: None,
                    bold: Some(true),
                    italic: None,
                    underline: None,
                    align: Some(TextAlign::Left),
                    v_align: None,
                },
                zoom: 1.0,
            },
        )
        .expect("文字样式");
        let line = &scene.items[0].text[0];
        assert!(line.style.bold);
        assert_eq!(line.style.font_size, 14.0);
        assert_eq!(line.style.align, TextAlign::Left);

        // 清空内容 = 删掉文字
        let scene = commit_text(&mut state, "");
        assert!(scene.items[0].text.is_empty());
    }

    #[test]
    fn text_insert_then_commit_renders_lines() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        crate::commands::edit::handle_text_insert(
            &mut state,
            TextInsertRequest {
                x: 100.0,
                y: 100.0,
                width: 200.0,
                height: 40.0,
                zoom: 1.0,
            },
        )
        .expect("文本框");
        let scene = commit_text(&mut state, "你好\n世界");
        assert_eq!(scene.items[0].text.len(), 2);
        // 文本框清空后元素还在（内容为空行），不会被删
        let scene = commit_text(&mut state, "");
        assert_eq!(scene.items.len(), 1);
        assert!(scene.items[0]
            .text
            .iter()
            .all(|line| line.content.is_empty()));

        let err = handle_text_commit(
            &mut state,
            TextCommitRequest {
                id: "nope".to_string(),
                content: "x".to_string(),
                zoom: 1.0,
            },
        )
        .expect_err("不存在的元素");
        assert_eq!(err.code(), "not_found");
    }
}
