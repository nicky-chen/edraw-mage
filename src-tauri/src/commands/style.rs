//! 样式与文字命令：样式提交（填充 / 线条 / 连接线线型与箭头）、文字样式、文字内容提交。
//! 全部返回场景快照；改到文档的命令随后自动保存草稿。
//!
//! 样式补丁只改给出的字段（`None` = 不改），作用对象是当前选择集；锁定只拦「拖得动」的
//! 几何修改，样式与文字照常可改。

use tauri::State;

use crate::commands::{active_page, commit_autosave, commit_change, editor_of_mut, scene_snapshot};
use crate::engine::dto::{
    SceneDto, ShadowPatch, StyleCopyRequest, StyleRequest, TextCommitRequest, TextStylePatch,
    TextStyleRequest,
};
use crate::engine::model::{Element, Shadow, Stroke, TextElement, TextProps, TextStyle, VAlign};
use crate::engine::ops;
use crate::error::{AppError, AppResult};
use crate::store::{Editor, EngineState, SharedState};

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
            match &req.shadow {
                Some(ShadowPatch::None) => shape.style.shadow = None,
                Some(ShadowPatch::Set(shadow)) => {
                    shape.style.shadow = Some(Shadow {
                        opacity: shadow.opacity.clamp(0.0, 1.0),
                        blur: shadow.blur.max(0.0),
                        ..shadow.clone()
                    })
                }
                None => {}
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
    // 还没有文字的图形第一次设字体：没给的项以「默认文字」为底
    let text_defaults = state.settings.text.text_style();
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let updated: Vec<Element> = page
            .elements
            .iter()
            .filter(|element| editor.selection.contains(&element.base().id))
            .filter_map(|element| apply_text_style(element, &req.style, &text_defaults))
            .collect();
        let change = ops::update_elements(&page, &updated)?;
        commit_change(editor, change, None)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 给元素改文字样式。图形 / 连接线还没有文字时也记下这次改动：挂一段空文字带上改过的样式，
/// 之后输入的文字就用它（字体、字号不必等输了字再调）。三种元素都参与更新。
fn apply_text_style(
    element: &Element,
    patch: &TextStylePatch,
    text_defaults: &TextStyle,
) -> Option<Element> {
    let mut element = element.clone();
    match &mut element {
        Element::Shape(shape) => {
            let mut style = shape
                .text
                .as_ref()
                .map(|text| text.style.clone())
                .unwrap_or_else(|| text_defaults.clone());
            patch_text_style(&mut style, patch);
            match shape.text.as_mut() {
                Some(text) => text.style = style,
                None => {
                    shape.text = Some(crate::engine::model::TextProps {
                        content: String::new(),
                        style,
                    })
                }
            }
        }
        Element::Connector(connector) => {
            // 与图形同一套做法：没有标注也挂一段空文字。空内容不排版、不画（`render_connector`），
            // 但样式随渲染项带出去，功能区回显得到
            let mut style = connector
                .text
                .as_ref()
                .map(|text| text.style.clone())
                .unwrap_or_else(|| text_defaults.clone());
            patch_text_style(&mut style, patch);
            match connector.text.as_mut() {
                Some(text) => text.style = style,
                None => {
                    connector.text = Some(crate::engine::model::TextProps {
                        content: String::new(),
                        style,
                    })
                }
            }
        }
        Element::Text(text) => patch_text_style(&mut text.text.style, patch),
    }
    Some(element)
}

/// 把字段级补丁套到一份文字样式上（`None` 的字段不改）：改选中元素的文字样式与插入带预置样式的
/// 文本框（`text_insert`）共用，两处的取值范围（字号下限、行距范围）才是同一套。
pub(crate) fn patch_text_style(style: &mut TextStyle, patch: &TextStylePatch) {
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
    if let Some(strike) = patch.strike {
        style.strike = strike;
    }
    if let Some(align) = patch.align {
        style.align = align;
    }
    if let Some(v_align) = patch.v_align {
        style.v_align = v_align;
    }
    if let Some(line_height) = patch.line_height {
        style.line_height = line_height.clamp(0.5, 4.0);
    }
    if let Some(list) = patch.list {
        style.list = list;
    }
    if let Some(format) = patch.list_format {
        style.list_format = Some(format);
        // 只给了格式、没给种类：种类跟着格式走（选了「①」就是编号列表）
        if patch.list.is_none() {
            style.list = format.kind();
        }
    }
    if let Some(script) = patch.script {
        style.script = script;
    }
    if let Some(highlight) = &patch.highlight {
        style.highlight = highlight.color.clone();
    }
}

/// 格式刷：把 `source` 的样式套到 `targets`——形状套填充 / 线条 / 阴影与文字样式，连接线套
/// 线型 / 箭头 / 线条与文字样式，文本框套文字样式；同类之间才套，几何一律不动。
pub fn handle_style_copy(state: &mut EngineState, req: StyleCopyRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let source = page
            .elements
            .iter()
            .find(|element| element.base().id == req.source)
            .cloned()
            .ok_or_else(|| AppError::NotFound(format!("元素 {} 不存在", req.source)))?;
        let updated: Vec<Element> = page
            .elements
            .iter()
            .filter(|element| req.targets.contains(&element.base().id))
            .map(|element| copy_style(element, &source))
            .collect();
        let change = ops::update_elements(&page, &updated)?;
        commit_change(editor, change, None)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

fn copy_style(element: &Element, source: &Element) -> Element {
    let mut element = element.clone();
    match (&mut element, source) {
        (Element::Shape(shape), Element::Shape(src)) => {
            shape.style = src.style.clone();
            match (&mut shape.text, &src.text) {
                (Some(text), Some(src_text)) => text.style = src_text.style.clone(),
                // 源图形带文字样式：目标还没有文字，先备好样式，之后输入就用它
                (text @ None, Some(src_text)) => {
                    *text = Some(TextProps {
                        content: String::new(),
                        style: src_text.style.clone(),
                    })
                }
                _ => {}
            }
        }
        (Element::Connector(connector), Element::Connector(src)) => {
            connector.style = src.style.clone();
            connector.connector = src.connector;
            if let (Some(text), Some(src_text)) = (&mut connector.text, &src.text) {
                text.style = src_text.style.clone();
            }
        }
        (Element::Text(text), Element::Text(src)) => text.text.style = src.text.style.clone(),
        _ => {}
    }
    element
}

/// 提交文字内容（双击编辑后）。内容原样保存：编辑框里看到的空格、空行都算内容，
/// 只有结尾那个「回车之后没接着输入」留下的换行不算（浏览器把它读成结尾的 `\n`）。
///
/// - 图形 / 连接线：没有文字时新建一份（沿用默认样式），清空则删掉文字；
/// - 文本框：清空就是删掉它；高度跟着内容走——顶对齐往下长、底对齐往上长、居中的两边一起长。
pub fn handle_text_commit(state: &mut EngineState, req: TextCommitRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let content = req.content.strip_suffix('\n').unwrap_or(&req.content);
    let empty = content.trim().is_empty();
    let find = |editor: &Editor| -> AppResult<Element> {
        active_page(editor)?
            .elements
            .iter()
            .find(|element| element.base().id == req.id)
            .cloned()
            .ok_or_else(|| AppError::NotFound(format!("元素 {} 不存在", req.id)))
    };
    // 文本框按内容定高度：先量出新高度（只读），和内容一起提交
    let fitted = {
        let editor = state
            .editor
            .as_ref()
            .ok_or_else(|| AppError::NotFound("尚未打开文档".into()))?;
        match find(editor)? {
            Element::Text(text) if !empty => {
                let mut props = text.text.clone();
                props.content = content.to_string();
                Some(crate::engine::render::text_block_height(
                    &state.fonts,
                    &props,
                    text.base.width,
                ))
            }
            _ => None,
        }
    };
    // 图形 / 连接线第一次输入文字：新建的文字用「默认文字」的样式
    let text_defaults = state.settings.text.text_style();
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let element = find(editor)?;
        let change = if empty {
            match &element {
                // 空的文本框没有意义：点进去没输入就退出，把它收走，选择集里也不再有它
                Element::Text(_) => {
                    editor.selection.retain(|id| *id != req.id);
                    ops::delete_elements(&page, &[req.id.as_str()])?
                }
                _ => {
                    let mut updated = element;
                    match &mut updated {
                        Element::Shape(shape) => set_text(&mut shape.text, "", &text_defaults),
                        Element::Connector(connector) => {
                            set_text(&mut connector.text, "", &text_defaults)
                        }
                        Element::Text(_) => unreachable!("文本框在上面已经删掉"),
                    }
                    ops::update_elements(&page, &[updated])?
                }
            }
        } else {
            let mut updated = element;
            match &mut updated {
                Element::Shape(shape) => set_text(&mut shape.text, content, &text_defaults),
                Element::Connector(connector) => {
                    set_text(&mut connector.text, content, &text_defaults)
                }
                Element::Text(text) => {
                    text.text.content = content.to_string();
                    if let Some(height) = fitted {
                        grow_to_height(text, height);
                    }
                }
            }
            ops::update_elements(&page, &[updated])?
        };
        commit_change(editor, change, None)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 把文本框的高度改成 `height`：顶对齐时顶边不动，底对齐时底边不动，居中的中线不动。
fn grow_to_height(text: &mut TextElement, height: f64) {
    let grown = height - text.base.height;
    text.base.height = height;
    match text.text.style.v_align {
        VAlign::Top => {}
        VAlign::Middle => text.base.y -= grown / 2.0,
        VAlign::Bottom => text.base.y -= grown,
    }
}

fn set_text(text: &mut Option<TextProps>, content: &str, text_defaults: &TextStyle) {
    if content.is_empty() {
        *text = None;
        return;
    }
    match text {
        Some(existing) => existing.content = content.to_string(),
        None => {
            *text = Some(TextProps {
                content: content.to_string(),
                style: text_defaults.clone(),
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
scene_command!(style_copy, handle_style_copy, StyleCopyRequest);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::handle_element_insert;
    use crate::engine::dto::{InsertShapeRequest, NewDocRequest, StrokePatch, TextInsertRequest};
    use crate::engine::model::{
        Arrowhead, ConnectorKind, DashStyle, Fill, FillKind, ListFormat, ListStyle, ShapeKind,
        TextAlign,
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
                stencil: None,
                within: None,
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
                shadow: None,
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
                shadow: None,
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
                shadow: None,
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
                stencil: None,
                within: None,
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
                shadow: None,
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
        // 内容原样保存（行首的空格是用户敲的）；行尾空白不参与排版
        assert_eq!(scene.items[0].text[0].content, "  开始");
        assert_eq!(scene.items[0].raw_text.as_deref(), Some("  开始  "));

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
                    line_height: None,
                    list: None,
                    script: None,
                    highlight: None,
                    strike: None,
                    list_format: None,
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
                style: None,
            },
        )
        .expect("文本框");
        let scene = commit_text(&mut state, "你好\n世界");
        assert_eq!(scene.items[0].text.len(), 2);
        // 文本框清空 = 删掉它：点进去没输入就退出，不留一个空框
        let scene = commit_text(&mut state, "   ");
        assert!(scene.items.is_empty());
        assert!(state.editor.as_ref().expect("编辑器").selection.is_empty());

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

    /// 插一个文本框（200×40，在 (100, 100)），返回它的 id。
    fn insert_text_box(state: &mut EngineState) -> String {
        crate::commands::edit::handle_text_insert(
            state,
            TextInsertRequest {
                x: 100.0,
                y: 100.0,
                width: 200.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框");
        state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0]
            .base()
            .id
            .clone()
    }

    fn commit_id(state: &mut EngineState, id: &str, content: &str) -> SceneDto {
        handle_text_commit(
            state,
            TextCommitRequest {
                id: id.to_string(),
                content: content.to_string(),
                zoom: 1.0,
            },
        )
        .expect("提交文字")
    }

    #[test]
    fn text_commit_without_edits_leaves_the_content_intact() {
        // 双击进入编辑、什么都没改就退出：内容一个字都不能变。编辑框拿的是原始文字，
        // 折行只是排版结果，不能被写成真实换行
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = insert_text_box(&mut state);
        let original = "这是一个放在矩形里的比较长的句子用来测试折行";
        let scene = commit_id(&mut state, &id, original);
        let item = &scene.items[0];
        assert!(item.text.len() > 1, "装不下要折行：{:?}", item.text);
        let lines = item.text.len();
        // 模拟编辑框「不改直接退出」：把它显示的原始文字再提交一遍（结尾带回车留下的换行）
        let again = commit_id(
            &mut state,
            &id,
            &format!("{}\n", item.raw_text.clone().unwrap()),
        );
        let item = &again.items[0];
        assert_eq!(item.raw_text.as_deref(), Some(original));
        assert_eq!(item.text.len(), lines);
        // 折出来的行拼起来（去掉折行）就是原文：没有多出换行
        assert_eq!(
            item.text
                .iter()
                .map(|line| line.content.as_str())
                .collect::<String>(),
            original
        );
    }

    #[test]
    fn text_box_height_follows_its_content() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = insert_text_box(&mut state);
        // 三行（默认 10pt：行高 12）装进 40pt 高的框：撑到 3×12 + 上下内边距 8
        let scene = commit_id(&mut state, &id, "a\nb\nc");
        let item = &scene.items[0];
        assert!((item.height - 44.0).abs() < 1e-9, "高度 {}", item.height);
        // 默认垂直居中：中线不动，两边一起长
        assert!((item.y - 98.0).abs() < 1e-9, "顶边 {}", item.y);
        // 删到一行：缩回去
        let scene = commit_id(&mut state, &id, "a");
        let item = &scene.items[0];
        assert!((item.height - 20.0).abs() < 1e-9, "高度 {}", item.height);
        assert!((item.y + item.height / 2.0 - 120.0).abs() < 1e-9);
        // 顶对齐：顶边不动
        crate::commands::style::handle_text_style_set(
            &mut state,
            TextStyleRequest {
                style: TextStylePatch {
                    v_align: Some(VAlign::Top),
                    ..empty_patch()
                },
                zoom: 1.0,
            },
        )
        .expect("文字样式");
        let scene = commit_id(&mut state, &id, "a\nb\nc");
        let item = &scene.items[0];
        // 顶边是上一步缩回一行时的位置：顶对齐后它不再动
        assert!((item.y - 110.0).abs() < 1e-9, "顶边 {}", item.y);
        assert!((item.height - 44.0).abs() < 1e-9, "高度 {}", item.height);
        // 底对齐：底边不动
        crate::commands::style::handle_text_style_set(
            &mut state,
            TextStyleRequest {
                style: TextStylePatch {
                    v_align: Some(VAlign::Bottom),
                    ..empty_patch()
                },
                zoom: 1.0,
            },
        )
        .expect("文字样式");
        let before = scene.items[0].y + scene.items[0].height;
        let scene = commit_id(&mut state, &id, "a\nb");
        let item = &scene.items[0];
        assert!((item.y + item.height - before).abs() < 1e-9);
        assert!((item.height - 32.0).abs() < 1e-9);
    }

    fn empty_patch() -> TextStylePatch {
        TextStylePatch {
            font_family: None,
            font_size: None,
            color: None,
            bold: None,
            italic: None,
            underline: None,
            align: None,
            v_align: None,
            line_height: None,
            list: None,
            script: None,
            highlight: None,
            strike: None,
            list_format: None,
        }
    }

    #[test]
    fn shadow_is_set_clamped_and_removed() {
        let mut state = state_with_shape();
        let none = || StyleRequest {
            fill: None,
            stroke: None,
            begin_arrow: None,
            end_arrow: None,
            connector_kind: None,
            shadow: None,
            zoom: 1.0,
        };
        let mut set = none();
        set.shadow = Some(ShadowPatch::Set(Shadow {
            opacity: 2.0,
            blur: -1.0,
            ..Shadow::default()
        }));
        let scene = handle_element_style_set(&mut state, set).expect("阴影");
        let shadow = scene.items[0].shadow.as_ref().expect("有阴影");
        assert_eq!(
            (shadow.opacity, shadow.blur),
            (1.0, 0.0),
            "越界的值收进范围"
        );

        let mut clear = none();
        clear.shadow = Some(ShadowPatch::None);
        let scene = handle_element_style_set(&mut state, clear).expect("去阴影");
        assert!(scene.items[0].shadow.is_none());

        // 不给阴影字段的样式请求不动阴影；撤销一步回到「有阴影」
        crate::commands::edit::handle_undo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("撤销");
        let mut fill_only = none();
        fill_only.fill = Some(Fill {
            kind: FillKind::Solid,
            color: Some("#ff0000".to_string()),
        });
        let scene = handle_element_style_set(&mut state, fill_only).expect("只改填充");
        assert!(scene.items[0].shadow.is_some());
    }

    #[test]
    fn format_painter_copies_style_to_same_kind_targets() {
        use crate::commands::edit::{handle_element_insert, handle_selection_set};
        use crate::engine::dto::SelectionSetRequest;
        let mut state = state_with_shape();
        let source = snapshot_id(&state, 0);
        let scene = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 300.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
            },
        )
        .expect("第二个图形");
        let target = scene.items[1].id.clone();

        // 源：红底、粗体字
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                ids: vec![source.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中源");
        let mut red = StyleRequest {
            fill: Some(Fill {
                kind: FillKind::Solid,
                color: Some("#ff0000".to_string()),
            }),
            stroke: None,
            begin_arrow: None,
            end_arrow: None,
            connector_kind: None,
            shadow: Some(ShadowPatch::Set(Shadow::default())),
            zoom: 1.0,
        };
        handle_element_style_set(&mut state, red.clone()).expect("改源样式");
        commit_text(&mut state, "源");
        handle_text_style_set(
            &mut state,
            TextStyleRequest {
                style: TextStylePatch {
                    bold: Some(true),
                    ..text_patch()
                },
                zoom: 1.0,
            },
        )
        .expect("源加粗");

        // 格式刷：源 → 目标（目标没有文字：预先带上源的字体样式，几何不动）
        let scene = handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source: source.clone(),
                targets: vec![target.clone()],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        assert_eq!(scene.items[1].fill.as_deref(), Some("#ff0000"));
        assert!(scene.items[1].shadow.is_some());
        assert_eq!((scene.items[1].x, scene.items[1].width), (300.0, 100.0));
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Shape(copied) = &page.elements[1] else {
            panic!("应是图形")
        };
        let text = copied.text.as_ref().expect("预先备好文字样式");
        assert!(text.content.is_empty() && text.style.bold);
        assert_eq!(copied.shape, ShapeKind::Ellipse, "形状种类不跟着变");

        // 不存在的源报 not_found
        red.fill = None;
        let err = handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source: "nope".to_string(),
                targets: vec![target],
                zoom: 1.0,
            },
        )
        .expect_err("不存在的源");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn format_painter_carries_strike_and_list_format_with_the_text_style() {
        use crate::commands::edit::{handle_element_insert, handle_selection_set};
        use crate::engine::dto::SelectionSetRequest;
        let mut state = state_with_shape();
        let source = snapshot_id(&state, 0);
        let scene = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 300.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
            },
        )
        .expect("第二个图形");
        let target = scene.items[1].id.clone();
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                ids: vec![source.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中源");
        // 源：删除线 + 空心项目符号
        let mut patch = text_patch();
        patch.strike = Some(true);
        patch.list = Some(ListStyle::Bullet);
        patch.list_format = Some(ListFormat::Circle);
        set_text_style(&mut state, patch);

        // 格式刷整体克隆文字样式：目标还没有文字，样式预先备好，删除线与列表格式都在
        let scene = handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source,
                targets: vec![target],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        let style = scene.items[1]
            .text_style
            .as_ref()
            .expect("预先备好文字样式");
        assert!(style.strike);
        assert_eq!(style.list, ListStyle::Bullet);
        assert_eq!(style.list_format, Some(ListFormat::Circle));
    }

    #[test]
    fn text_style_on_a_shape_without_text_is_kept_for_later_input() {
        let mut state = state_with_shape();
        let mut patch = text_patch();
        patch.font_size = Some(18.0);
        patch.bold = Some(true);
        let scene = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                style: patch,
                zoom: 1.0,
            },
        )
        .expect("给没文字的图形设文字样式");
        // 画布上没有多出任何文字行
        assert!(scene.items[0].text.is_empty());
        // 之后输入的文字用刚才设的样式
        let scene = commit_text(&mut state, "标题");
        assert_eq!(scene.items[0].text[0].style.font_size, 18.0);
        assert!(scene.items[0].text[0].style.bold);
        assert_eq!(scene.items[0].text[0].content, "标题");
    }

    /// 发一次文字样式补丁，返回场景。
    fn set_text_style(state: &mut EngineState, patch: TextStylePatch) -> SceneDto {
        handle_text_style_set(
            state,
            TextStyleRequest {
                style: patch,
                zoom: 1.0,
            },
        )
        .expect("文字样式")
    }

    /// 画布上某个渲染项的文字行内容。
    fn contents_of(scene: &SceneDto, index: usize) -> Vec<&str> {
        scene.items[index]
            .text
            .iter()
            .map(|line| line.content.as_str())
            .collect()
    }

    /// 一页三个元素：矩形 (100,100)、椭圆 (300,100)、连它们的一条直线；选中的是新连接线。返回它的 id。
    fn state_with_connector() -> (EngineState, String) {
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
                stencil: None,
                within: None,
            },
        )
        .expect("第二个图形");
        let scene = crate::commands::arrange::handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: crate::engine::geom::Point::new(200.0, 125.0),
                end: crate::engine::geom::Point::new(300.0, 125.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let id = scene.items[2].id.clone();
        (state, id)
    }

    #[test]
    fn text_style_set_reports_the_style_of_a_shape_without_text() {
        // 没文字的图形设了文字样式：画布上没有文字行，但样式随渲染项带出去，功能区才回显得到
        let mut state = state_with_shape();
        let mut patch = text_patch();
        patch.font_size = Some(20.0);
        patch.bold = Some(true);
        let scene = set_text_style(&mut state, patch);
        let item = &scene.items[0];
        assert!(item.text.is_empty(), "还没输入文字，不该有文字行");
        let style = item.text_style.as_ref().expect("渲染项带文字样式");
        assert_eq!(style.font_size, 20.0);
        assert!(style.bold);
    }

    #[test]
    fn strike_patch_toggles_and_undoes() {
        let mut state = state_with_shape();
        commit_text(&mut state, "删掉这行");
        let mut patch = text_patch();
        patch.strike = Some(true);
        let scene = set_text_style(&mut state, patch);
        assert!(scene.items[0].text[0].style.strike);
        assert!(scene.items[0].text_style.as_ref().expect("文字样式").strike);

        // 再点一下取消；撤销一步回到有删除线
        let mut patch = text_patch();
        patch.strike = Some(false);
        let scene = set_text_style(&mut state, patch);
        assert!(!scene.items[0].text[0].style.strike);
        let scene = crate::commands::edit::handle_undo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("撤销");
        assert!(scene.items[0].text[0].style.strike);
    }

    #[test]
    fn list_format_patch_sets_the_marker_and_the_kind_follows_the_format() {
        let mut state = state_with_shape();
        commit_text(&mut state, "一\n二\n三");

        // 只给格式：种类跟着格式走（罗马数字是编号）
        let mut patch = text_patch();
        patch.list_format = Some(ListFormat::LowerRoman);
        let scene = set_text_style(&mut state, patch);
        assert_eq!(contents_of(&scene, 0), ["i. 一", "ii. 二", "iii. 三"]);

        // 种类与格式一起给
        let mut patch = text_patch();
        patch.list = Some(ListStyle::Bullet);
        patch.list_format = Some(ListFormat::Square);
        let scene = set_text_style(&mut state, patch);
        assert_eq!(contents_of(&scene, 0), ["▪ 一", "▪ 二", "▪ 三"]);

        // 只换种类：留着的格式与新种类对不上，按种类的默认格式
        let mut patch = text_patch();
        patch.list = Some(ListStyle::Decimal);
        let scene = set_text_style(&mut state, patch);
        assert_eq!(contents_of(&scene, 0), ["1. 一", "2. 二", "3. 三"]);

        // 关掉列表
        let mut patch = text_patch();
        patch.list = Some(ListStyle::None);
        let scene = set_text_style(&mut state, patch);
        assert_eq!(contents_of(&scene, 0), ["一", "二", "三"]);
    }

    #[test]
    fn text_style_request_without_the_new_fields_still_applies() {
        // 旧前端 / 联调桥发来的补丁里没有 strike 与 list_format：按「不改」处理
        let patch: TextStylePatch = serde_json::from_value(serde_json::json!({
            "font_family": null,
            "font_size": null,
            "color": null,
            "bold": true,
            "italic": null,
            "underline": null,
            "align": null,
            "v_align": null,
            "line_height": null,
            "list": null,
            "script": null,
            "highlight": null,
        }))
        .expect("缺新字段的补丁照样读得进来");
        assert_eq!(patch.strike, None);
        assert_eq!(patch.list_format, None);
        let mut state = state_with_shape();
        commit_text(&mut state, "x");
        let scene = set_text_style(&mut state, patch);
        let style = &scene.items[0].text[0].style;
        assert!(style.bold);
        assert!(!style.strike);
        assert_eq!(style.list_format, None);
    }

    #[test]
    fn text_style_on_a_connector_without_a_label_is_kept_for_later() {
        let (mut state, id) = state_with_connector();
        // 没有标注：改文字样式不再被丢掉——挂一段空标注记下样式，画布上不多出任何文字行
        let mut patch = text_patch();
        patch.font_size = Some(16.0);
        patch.color = Some("#ff0000".to_string());
        patch.strike = Some(true);
        let scene = set_text_style(&mut state, patch);
        let item = &scene.items[2];
        assert_eq!(item.id, id);
        assert!(item.text.is_empty());
        let style = item.text_style.as_ref().expect("渲染项带文字样式");
        assert_eq!(style.font_size, 16.0);
        assert_eq!(style.color, "#ff0000");
        assert!(style.strike);

        // 之后加的标注用它；清空标注后空标注收走，样式不再带着
        let scene = commit_id(&mut state, &id, "标注");
        let line = &scene.items[2].text[0];
        assert_eq!(line.style.font_size, 16.0);
        assert_eq!(line.style.color, "#ff0000");
        assert!(line.style.strike);
        let scene = commit_id(&mut state, &id, "");
        assert!(scene.items[2].text.is_empty());
        assert_eq!(scene.items[2].text_style, None);
    }

    #[test]
    fn line_height_and_list_patch_the_text_style() {
        let mut state = state_with_shape();
        commit_text(&mut state, "一\n二");
        let mut patch = text_patch();
        patch.line_height = Some(9.0);
        patch.list = Some(crate::engine::model::ListStyle::Decimal);
        let scene = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                style: patch,
                zoom: 1.0,
            },
        )
        .expect("行距与列表");
        assert_eq!(scene.items[0].text.len(), 2);
        assert_eq!(scene.items[0].text[0].content, "1. 一");
        assert_eq!(scene.items[0].text[1].content, "2. 二");
        assert_eq!(
            scene.items[0].text[0].style.line_height, 4.0,
            "行距收进 0.5–4 倍"
        );
    }

    #[test]
    fn script_and_highlight_patch_the_text_style() {
        let mut state = state_with_shape();
        commit_text(&mut state, "H2O");
        let mut patch = text_patch();
        patch.script = Some(crate::engine::model::Script::Subscript);
        patch.highlight = Some(crate::engine::dto::HighlightPatch {
            color: Some("#ffff00".to_string()),
        });
        let scene = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                style: patch,
                zoom: 1.0,
            },
        )
        .expect("下标与高光");
        let line = &scene.items[0].text[0];
        assert_eq!(line.style.script, crate::engine::model::Script::Subscript);
        assert_eq!(line.style.highlight.as_deref(), Some("#ffff00"));
        assert!(line.highlight.is_some(), "渲染项带色块");
        let close = |actual: f64, expected: f64| assert!((actual - expected).abs() < 1e-9);
        close(line.baseline_shift, -2.0);
        // 再点一下取消高光（颜色为空）；上标 / 下标互斥：后设的覆盖先设的
        let mut patch = text_patch();
        patch.highlight = Some(crate::engine::dto::HighlightPatch { color: None });
        patch.script = Some(crate::engine::model::Script::Superscript);
        let scene = handle_text_style_set(
            &mut state,
            TextStyleRequest {
                style: patch,
                zoom: 1.0,
            },
        )
        .expect("取消高光");
        let line = &scene.items[0].text[0];
        assert_eq!(line.style.highlight, None);
        assert_eq!(line.highlight, None);
        assert_eq!(line.style.script, crate::engine::model::Script::Superscript);
        close(line.baseline_shift, 3.3);
        // 撤销一步回到「下标 + 高光」
        let scene = crate::commands::edit::handle_undo(
            &mut state,
            crate::engine::dto::SceneRequest { zoom: 1.0 },
        )
        .expect("撤销");
        let line = &scene.items[0].text[0];
        assert_eq!(line.style.highlight.as_deref(), Some("#ffff00"));
        assert_eq!(line.style.script, crate::engine::model::Script::Subscript);
    }

    /// 全部字段为「不改」的文字样式补丁。
    fn text_patch() -> TextStylePatch {
        TextStylePatch {
            font_family: None,
            font_size: None,
            color: None,
            bold: None,
            italic: None,
            underline: None,
            align: None,
            v_align: None,
            line_height: None,
            list: None,
            script: None,
            highlight: None,
            strike: None,
            list_format: None,
        }
    }

    fn snapshot_id(state: &EngineState, index: usize) -> String {
        state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index]
            .base()
            .id
            .clone()
    }
}
