//! Mermaid 绘图命令：`mermaid_parse`（解析 + 预览，不动文档）/ `mermaid_insert`（一步撤销插进当前页）。
//!
//! `handle_*` 是与传输层无关的处理函数（只拿 `EngineState`）；`#[tauri::command]`
//! 只负责取状态锁后转调，浏览器联调桥调用的是同一批 `handle_*`。
//!
//! 解析错误不走 `AppError`：`mermaid_parse` 把问题（行号 + 原因）放进返回值，好显示在对话框里；
//! `mermaid_insert` 用的是「整份成功」的语义——有问题就整张图不插，报出第一条。

use serde::{Deserialize, Serialize};
use tauri::State;
use ts_rs::TS;

use crate::commands::{active_page, commit_autosave, commit_change, editor_of_mut, scene_snapshot};
use crate::engine::dto::{PagePreview, SceneDto};
use crate::engine::geom::Point;
use crate::engine::mermaid::{self, MermaidIssue, MermaidStyle};
use crate::engine::model::{new_id, DefaultLayer, Element, Page, PageSize};
use crate::engine::ops;
use crate::engine::render::render_page;
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

/// 预览页四周留的白（pt）。
const PREVIEW_MARGIN: f64 = 20.0;

/// `mermaid_parse` 入参：要解析的 Mermaid 代码。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/MermaidParseRequest.ts"
)]
pub struct MermaidParseRequest {
    pub code: String,
}

/// `mermaid_parse` 返回：问题列表（行号 + 原因）与预览。预览是「跳过出错语句之后画得出来的那部分」，
/// 一个字都画不出来时为 `None`（解析全对时也有内容，`issues` 为空）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/MermaidParseResult.ts"
)]
pub struct MermaidParseResult {
    pub issues: Vec<MermaidIssue>,
    pub preview: Option<PagePreview>,
    /// 代码里挑了、运行时却没装载的符号包符号（`包/符号`，去重保序）：先按内置形状画了，不算问题；
    /// 界面据此提示。没有就不带（旧请求读得回来）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing_stencils: Vec<String>,
}

/// `mermaid_insert` 入参：代码 + 图的中心落点（文档坐标）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/MermaidInsertRequest.ts"
)]
pub struct MermaidInsertRequest {
    pub code: String,
    /// 图的中心放在哪里（文档坐标）。不给就放在当前页中心。
    #[serde(default)]
    #[ts(optional)]
    pub at: Option<Point>,
    pub zoom: f64,
    // 仅显式更新时传入原图的来源图元标识。
    #[serde(default)]
    #[ts(optional)]
    pub replace: Option<String>,
}

/// 预览：把图的元素摆进一张刚够大的页面上（四周留白），渲染项交给界面画。
pub(super) fn preview_of(
    state: &EngineState,
    elements: &[Element],
    width: f64,
    height: f64,
) -> PagePreview {
    let size = PageSize {
        width: width + 2.0 * PREVIEW_MARGIN,
        height: height + 2.0 * PREVIEW_MARGIN,
    };
    let page = Page {
        expansion_offset: None,
        ruler_guides: None,
        style_rules: None,
        id: new_id(),
        name: String::new(),
        size,
        elements: elements
            .iter()
            .map(|element| ops::translate_element(element, PREVIEW_MARGIN, PREVIEW_MARGIN))
            .collect(),
        background: None,
        auto_expand: false,
        active_layer: None,
        default_layer: DefaultLayer::default(),
        frame: None,
        layers: Vec::new(),
        line_jump: None,
        setup: None,
        fields: None,
        watermark: None,
        background_image: None,
        section_id: None,
        view_hidden_layers: Vec::new(),
        collapsed_groups: Vec::new(),
        steps: Vec::new(),
        view_drill: None,
        nested_groups: Vec::new(),
    };
    PagePreview {
        index: 0,
        id: page.id.clone(),
        name: page.name.clone(),
        width: size.width,
        height: size.height,
        background: None,
        items: render_page(
            &page,
            &state.fonts,
            &crate::engine::placeholders::TextEnv::bare(),
        ),
        decorations: Vec::new(),
        frame: None,
        watermark: None,
        background_image: None,
        steps: Vec::new(),
    }
}

/// 解析 Mermaid 代码（不动文档、不需要打开文档）：返回问题与预览。
pub fn handle_mermaid_parse(
    state: &EngineState,
    req: MermaidParseRequest,
) -> AppResult<MermaidParseResult> {
    let style = MermaidStyle::from_settings(&state.settings);
    let diagram = mermaid::build(&req.code, &state.fonts, &style);
    let preview = (!diagram.elements.is_empty())
        .then(|| preview_of(state, &diagram.elements, diagram.width, diagram.height));
    Ok(MermaidParseResult {
        issues: diagram.issues,
        preview,
        missing_stencils: diagram.missing_stencils,
    })
}

/// 插入：图整体摆到 `at`（没给就当前页中心），新元素处于选中态，一步撤销。
/// 代码有问题就整张不插，报出第一条（带行号）。
pub fn handle_mermaid_insert(
    state: &mut EngineState,
    req: MermaidInsertRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let style = MermaidStyle::from_settings(&state.settings);
    let mut diagram = mermaid::build(&req.code, &state.fonts, &style);
    if let Some(issue) = diagram.issues.first() {
        return Err(AppError::InvalidInput(format!(
            "第 {} 行：{}",
            issue.line, issue.message
        )));
    }
    if diagram.elements.is_empty() {
        return Err(AppError::InvalidInput(
            "Mermaid 代码里没有可绘制的内容".to_string(),
        ));
    }
    mermaid::attach_source_with_keys(&mut diagram.elements, req.code, &diagram.keys);
    if let Some(owner) = req.replace {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        // 成员齐全就严格原位重生成；用户删改过组内节点（成员不齐）就尽力替换剩下的成员——
        // 请求时带着「删掉的别补回来」的提示，回图却因为成员不齐落不回去，就白改了
        let (changes, ids) = mermaid::regenerate(
            &editor.doc,
            page,
            &editor.selection,
            &owner,
            &diagram.elements,
        )
        .or_else(|| mermaid::regenerate_any(page, &owner, &diagram.elements))
        .ok_or_else(|| {
            AppError::InvalidInput("代码图不完整、已受保护或存在外部关联，请插入副本".into())
        })?;
        commit_change(editor, changes, None)?;
        editor.selection = ids;
        commit_autosave(state)?;
        return scene_snapshot(state, zoom);
    }
    insert_diagram(state, &diagram.elements, req.at, zoom)
}

/// 将已经分配新标识的整组元素平移到落点，连线和图形放在同一层，一步撤销。
pub(super) fn insert_diagram(
    state: &mut EngineState,
    source: &[Element],
    at: Option<Point>,
    zoom: f64,
) -> AppResult<SceneDto> {
    let editor = editor_of_mut(state)?;
    let page = active_page(editor)?.clone();
    // 落点：`at` 给了就把图的中心放过去；没给放当前页中心
    let target = at.unwrap_or_else(|| Point::new(page.size.width / 2.0, page.size.height / 2.0));
    let center = elements_center(source)
        .ok_or_else(|| AppError::InvalidInput("没有可绘制的内容".to_string()))?;
    if !crate::engine::layers::is_usable(&page, page.active_layer.as_deref()) {
        return Err(AppError::InvalidInput("当前图层不可编辑".into()));
    }
    let elements: Vec<Element> = source
        .iter()
        .map(|element| {
            let mut moved =
                ops::translate_element(element, target.x - center.x, target.y - center.y);
            crate::engine::layers::assign_target(&page, &mut moved);
            moved
        })
        .collect();
    let ids: Vec<String> = elements
        .iter()
        .map(|element| element.base().id.clone())
        .collect();
    commit_change(editor, ops::insert_elements(&page, &elements), None)?;
    editor.selection = ids;
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 一组元素（还没进页面）的包围盒中心：先摆进一张临时页，连接线的端点才解析得出。
fn elements_center(elements: &[Element]) -> Option<Point> {
    let page = Page {
        expansion_offset: None,
        ruler_guides: None,
        style_rules: None,
        id: String::new(),
        name: String::new(),
        size: PageSize {
            width: 0.0,
            height: 0.0,
        },
        elements: elements.to_vec(),
        background: None,
        auto_expand: false,
        active_layer: None,
        default_layer: DefaultLayer::default(),
        frame: None,
        layers: Vec::new(),
        line_jump: None,
        setup: None,
        fields: None,
        watermark: None,
        background_image: None,
        section_id: None,
        view_hidden_layers: Vec::new(),
        collapsed_groups: Vec::new(),
        steps: Vec::new(),
        view_drill: None,
        nested_groups: Vec::new(),
    };
    ops::elements_center(&page, elements)
}

/// 按选区局部改图落地：把模型返回的子图合回原图（保留位置与手工样式、更新源码），一步撤销。
pub(super) fn apply_edit(
    state: &mut EngineState,
    plan: &mermaid::EditPlan,
    code: &str,
    zoom: f64,
) -> AppResult<(SceneDto, String, String)> {
    let style = MermaidStyle::from_settings(&state.settings);
    let diagram = mermaid::build(code, &state.fonts, &style);
    if let Some(issue) = diagram.issues.first() {
        return Err(AppError::InvalidInput(format!(
            "第 {} 行：{}",
            issue.line, issue.message
        )));
    }
    if diagram.elements.is_empty() {
        return Err(AppError::InvalidInput(
            "Mermaid 代码里没有可绘制的内容".to_string(),
        ));
    }
    let (editor, fonts) = super::editor_with_fonts(state)?;
    let page = active_page(editor)?.clone();
    let outcome = mermaid::apply_selection_edit(
        &page,
        plan,
        &diagram.elements,
        &diagram.keys,
        // 换了文字的节点按「随文字调整」的规矩重新定高（图形只长高、文本框跟文字）
        &|page, updated| super::style::fit_to_text(fonts, page, updated),
    )
    .ok_or_else(|| AppError::InvalidInput("选区已改变或包含受保护的元素".into()))?;
    commit_change(editor, outcome.change, None)?;
    editor.selection = outcome.selection;
    commit_autosave(state)?;
    let scene = scene_snapshot(state, zoom)?;
    Ok((scene, outcome.owner, outcome.code))
}

/// 按所有者把整张代码图替换成给定代码（历史版本套用），一步撤销。
/// `Ok(None)`：原地替换不了——所有者已不在页上、成员受保护或被外部引用（文档没动）；`Err` 才是代码本身有问题。
pub(super) fn replace_owned_diagram(
    state: &mut EngineState,
    owner: &str,
    code: &str,
    zoom: f64,
) -> AppResult<Option<SceneDto>> {
    let style = MermaidStyle::from_settings(&state.settings);
    // 快照里的代码先整理再编译：新式节点语法只有整理过才进得了编译器
    let mut diagram = mermaid::build(&mermaid::tidy(code).code, &state.fonts, &style);
    if let Some(issue) = diagram.issues.first() {
        return Err(AppError::InvalidInput(format!(
            "第 {} 行：{}",
            issue.line, issue.message
        )));
    }
    if diagram.elements.is_empty() {
        return Err(AppError::InvalidInput(
            "Mermaid 代码里没有可绘制的内容".to_string(),
        ));
    }
    mermaid::attach_source_with_keys(&mut diagram.elements, code.to_string(), &diagram.keys);
    let editor = editor_of_mut(state)?;
    let page = active_page(editor)?;
    let members: Vec<String> = page
        .elements
        .iter()
        .filter(|element| {
            element
                .base()
                .mermaid
                .as_ref()
                .is_some_and(|member| member.owner == owner)
        })
        .map(|element| element.base().id.clone())
        .collect();
    if members.is_empty() {
        return Ok(None);
    }
    let Some((changes, ids)) =
        mermaid::regenerate(&editor.doc, page, &members, owner, &diagram.elements)
            .or_else(|| mermaid::regenerate_any(page, owner, &diagram.elements))
    else {
        return Ok(None);
    };
    commit_change(editor, changes, None)?;
    editor.selection = ids;
    commit_autosave(state)?;
    Ok(Some(scene_snapshot(state, zoom)?))
}

#[tauri::command]
pub fn mermaid_parse(
    state: State<'_, SharedState>,
    req: MermaidParseRequest,
) -> AppResult<MermaidParseResult> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_mermaid_parse(&guard, req)
}

#[tauri::command]
pub fn mermaid_insert(
    state: State<'_, SharedState>,
    req: MermaidInsertRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_mermaid_insert(&mut guard, req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::dto::{NewDocRequest, SceneRequest};

    const FLOWCHART: &str =
        "flowchart TD\n  start([开始]) --> check{通过?}\n  check -->|是| done[(归档)]\n";

    #[test]
    fn parse_works_without_an_open_document_and_maps_issues() {
        let state = EngineState::in_memory();
        // 什么都不用打开：解析只读、只看代码与字体度量
        let result = handle_mermaid_parse(
            &state,
            MermaidParseRequest {
                code: FLOWCHART.to_string(),
            },
        )
        .expect("解析");
        assert!(result.issues.is_empty(), "{:?}", result.issues);
        let preview = result.preview.expect("有预览");
        assert!(preview.width > 0.0 && preview.height > 0.0);
        assert!(!preview.items.is_empty());
        // 渲染项覆盖图形与连接线
        assert!(preview
            .items
            .iter()
            .any(|item| item.kind == crate::engine::render::RenderItemKind::Connector));
        assert!(preview
            .items
            .iter()
            .any(|item| item.kind == crate::engine::render::RenderItemKind::Shape));

        // 坏的代码：问题带行号，不报 AppError
        let result = handle_mermaid_parse(
            &state,
            MermaidParseRequest {
                code: "flowchart TD\n  A --> B\n  A -> C\n".to_string(),
            },
        )
        .expect("解析还是成功");
        assert_eq!(result.issues.len(), 1);
        assert_eq!(result.issues[0].line, 3);
        assert!(result.preview.is_some(), "其余部分照画");
        // 挑了没装载的符号包符号（整理之后的写法）：不算问题，照内置形状画，键列出来让界面提示；
        // 没挑就不带
        let result = handle_mermaid_parse(
            &state,
            MermaidParseRequest {
                code: "flowchart TD\n  a[\"一\"]:::stencil-nope-box --> b[\"二\"]".to_string(),
            },
        )
        .expect("解析");
        assert!(result.issues.is_empty(), "{:?}", result.issues);
        assert_eq!(result.missing_stencils, ["nope/box"]);
        assert!(result.preview.is_some());
        let plain = handle_mermaid_parse(
            &state,
            MermaidParseRequest {
                code: FLOWCHART.to_string(),
            },
        )
        .expect("解析");
        assert!(plain.missing_stencils.is_empty());
        assert!(
            !serde_json::to_string(&plain)
                .unwrap()
                .contains("missing_stencils"),
            "没有就不序列化"
        );
        let old: MermaidParseResult =
            serde_json::from_str(r#"{"issues":[],"preview":null}"#).unwrap();
        assert!(old.missing_stencils.is_empty(), "旧回复读得回来");
    }

    #[test]
    fn parse_of_unusable_code_has_issues_and_no_preview() {
        let state = EngineState::in_memory();
        let result = handle_mermaid_parse(
            &state,
            MermaidParseRequest {
                code: String::new(),
            },
        )
        .expect("解析");
        assert_eq!(result.issues.len(), 1);
        assert!(result.preview.is_none());
        let result = handle_mermaid_parse(
            &state,
            MermaidParseRequest {
                code: "pie\n  \"a\" : 1\n".to_string(),
            },
        )
        .expect("解析");
        assert!(result.issues[0].message.contains("暂不支持"));
        assert!(result.preview.is_none());
    }

    #[test]
    fn the_scene_tells_whether_a_local_edit_is_available() {
        let mut state = EngineState::in_memory();
        crate::commands::doc::handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let scene = handle_mermaid_insert(
            &mut state,
            MermaidInsertRequest {
                replace: None,
                code: FLOWCHART.to_string(),
                zoom: 1.0,
                at: None,
            },
        )
        .unwrap();
        // 刚插入的流程图：选区就是它的全部成员，能按选区局部改图
        assert_eq!(scene.selection.unwrap().local_edit, Some(true));
        let (owner, wire) = {
            let editor = state.editor.as_ref().unwrap();
            let ids: Vec<String> = editor.selection.clone();
            let page = &editor.doc.pages[0];
            let wire = page
                .elements
                .iter()
                .find(|e| matches!(e, Element::Connector(_)))
                .unwrap()
                .base()
                .id
                .clone();
            (ids[0].clone(), wire)
        };
        // 只选一条连接线：在代码图里，但改不了
        state.editor.as_mut().unwrap().selection = vec![wire];
        let scene = scene_snapshot(&state, 1.0).unwrap();
        assert_eq!(scene.selection.unwrap().local_edit, Some(false));
        // 锁定的节点：同样是在代码图里但不可用
        state.editor.as_mut().unwrap().selection = vec![owner.clone()];
        {
            let editor = state.editor.as_mut().unwrap();
            let element = editor.doc.pages[0]
                .elements
                .iter_mut()
                .find(|e| e.base().id == owner)
                .unwrap();
            crate::engine::protection::base_mut(element).locked = true;
        }
        let scene = scene_snapshot(&state, 1.0).unwrap();
        assert_eq!(scene.selection.unwrap().local_edit, Some(false));
        // 时序图：不支持，不带（与「在代码图里但锁定」区分开）
        let scene = handle_mermaid_insert(
            &mut state,
            MermaidInsertRequest {
                replace: None,
                code: "sequenceDiagram\n  Alice->>Bob: 你好\n".to_string(),
                zoom: 1.0,
                at: None,
            },
        )
        .unwrap();
        assert_eq!(scene.selection.unwrap().local_edit, None);
        // 手画的元素：不在代码图里，不带
        crate::commands::edit::handle_selection_set(
            &mut state,
            crate::engine::dto::SelectionSetRequest {
                ids: vec![],
                zoom: 1.0,
                nested: None,
            },
        )
        .unwrap();
        crate::commands::edit::handle_element_insert(
            &mut state,
            crate::engine::dto::InsertShapeRequest {
                shape: crate::engine::model::ShapeKind::Rectangle,
                x: 10.0,
                y: 10.0,
                width: 80.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .unwrap();
        let scene = scene_snapshot(&state, 1.0).unwrap();
        let selection = scene.selection.unwrap();
        assert_eq!(selection.local_edit, None);
        assert!(selection.mermaid_source.is_none());
    }

    #[test]
    fn update_reads_source_and_replaces_only_the_selected_diagram() {
        let mut state = EngineState::in_memory();
        crate::commands::doc::handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let request = |code: &str, replace| MermaidInsertRequest {
            code: code.into(),
            at: None,
            zoom: 1.,
            replace,
        };
        let original = handle_mermaid_insert(&mut state, request(FLOWCHART, None)).unwrap();
        let (owner, source) = original.selection.unwrap().mermaid_source.unwrap();
        assert_eq!(source, FLOWCHART);
        let code = "graph LR\nX --> Y";
        let updated =
            handle_mermaid_insert(&mut state, request(code, Some(owner.clone()))).unwrap();
        assert_eq!(updated.items.len(), 3);
        assert_eq!(updated.selection.unwrap().mermaid_source.unwrap().1, code);
        assert!(handle_mermaid_insert(&mut state, request(code, Some(owner))).is_err());
        let scene = scene_snapshot(&state, 1.).unwrap();
        assert_eq!(scene.items, updated.items);
        assert_eq!(scene.history, updated.history);
    }

    #[test]
    fn insert_needs_an_open_document() {
        let mut state = EngineState::in_memory();
        let err = handle_mermaid_insert(
            &mut state,
            MermaidInsertRequest {
                replace: None,
                code: FLOWCHART.to_string(),
                at: None,
                zoom: 1.0,
            },
        )
        .expect_err("没有文档");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn insert_puts_the_diagram_at_the_given_center_in_one_undo_step() {
        let mut state = EngineState::in_memory();
        crate::commands::doc::handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let scene = handle_mermaid_insert(
            &mut state,
            MermaidInsertRequest {
                replace: None,
                code: FLOWCHART.to_string(),
                at: Some(Point::new(400.0, 300.0)),
                zoom: 1.0,
            },
        )
        .expect("插入");
        // 新元素都是选中的
        let selection = scene.selection.as_ref().expect("有选中");
        assert!(!selection.ids.is_empty());
        assert_eq!(selection.ids.len(), scene.items.len());
        assert!(scene.doc.can_undo);
        // 图的中心落在 at 上：所有渲染项的外接框中心
        let min_x = scene
            .items
            .iter()
            .map(|item| item.x)
            .fold(f64::INFINITY, f64::min);
        let max_x = scene
            .items
            .iter()
            .map(|item| item.x + item.width)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(
            (((min_x + max_x) / 2.0) - 400.0).abs() < 3.0,
            "{min_x}..{max_x}"
        );
        // 一步撤销：整张图一起没
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let scene = crate::commands::doc::handle_scene_get(&state, SceneRequest { zoom: 1.0 })
            .expect("场景");
        assert!(scene.items.is_empty());
        // 重做又回来
        crate::commands::edit::handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
        let scene = crate::commands::doc::handle_scene_get(&state, SceneRequest { zoom: 1.0 })
            .expect("场景");
        assert!(!scene.items.is_empty());
    }

    #[test]
    fn insert_without_at_lands_on_the_page_center() {
        let mut state = EngineState::in_memory();
        crate::commands::doc::handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let scene = handle_mermaid_insert(
            &mut state,
            MermaidInsertRequest {
                replace: None,
                code: "flowchart LR\n  A --> B\n".to_string(),
                at: None,
                zoom: 1.0,
            },
        )
        .expect("插入");
        let center_x = (scene.page.width / 2.0) as f64;
        let center_y = (scene.page.height / 2.0) as f64;
        let min_x = scene
            .items
            .iter()
            .map(|item| item.x)
            .fold(f64::INFINITY, f64::min);
        let max_x = scene
            .items
            .iter()
            .map(|item| item.x + item.width)
            .fold(f64::NEG_INFINITY, f64::max);
        let min_y = scene
            .items
            .iter()
            .map(|item| item.y)
            .fold(f64::INFINITY, f64::min);
        let max_y = scene
            .items
            .iter()
            .map(|item| item.y + item.height)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!((((min_x + max_x) / 2.0) - center_x).abs() < 3.0);
        assert!((((min_y + max_y) / 2.0) - center_y).abs() < 3.0);
    }

    #[test]
    fn insert_with_bad_code_changes_nothing() {
        let mut state = EngineState::in_memory();
        crate::commands::doc::handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let err = handle_mermaid_insert(
            &mut state,
            MermaidInsertRequest {
                replace: None,
                code: "flowchart TD\n  A -> B\n".to_string(),
                at: None,
                zoom: 1.0,
            },
        )
        .expect_err("坏的代码");
        assert_eq!(err.code(), "invalid_input");
        assert!(err.to_string().contains("第 2 行"), "{err}");
        let scene = crate::commands::doc::handle_scene_get(&state, SceneRequest { zoom: 1.0 })
            .expect("场景");
        assert!(scene.items.is_empty());
        assert!(!scene.doc.can_undo, "失败不落撤销记录");
    }

    #[test]
    fn insert_grows_the_page_when_auto_expand_is_on() {
        let mut state = EngineState::in_memory();
        crate::commands::doc::handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let scene = handle_mermaid_insert(
            &mut state,
            MermaidInsertRequest {
                replace: None,
                code: FLOWCHART.to_string(),
                at: Some(Point::new(900.0, 700.0)),
                zoom: 1.0,
            },
        )
        .expect("插入");
        assert!(
            scene.page.width > 842.0 || scene.page.height > 595.0,
            "自动扩展应把页面撑大: {}×{}",
            scene.page.width,
            scene.page.height
        );
    }
}
