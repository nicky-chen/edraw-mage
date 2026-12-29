//! 内置模板命令：`template_catalog`（目录 + 缩略图）/ `doc_new_from_template`（从模板新建）。
//!
//! `handle_*` 是与传输层无关的处理函数（只拿 `EngineState`）；`#[tauri::command]`
//! 只负责取状态锁后转调，浏览器联调桥调用的是同一批 `handle_*`。

use tauri::State;

use crate::commands::scene_snapshot;
use crate::engine::dto::{
    NewFromTemplateRequest, SceneDto, TemplateCatalog, TemplateCatalogRequest,
};
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

/// 内置模板目录。缩略图是页面单位的 SVG 片段，界面靠 viewBox 缩放，所以 `zoom` 用不上：
/// 它只是与别的场景类命令保持同一套入参形状。
pub fn handle_template_catalog(
    state: &EngineState,
    _req: TemplateCatalogRequest,
) -> AppResult<TemplateCatalog> {
    Ok(crate::engine::templates::catalog(&state.fonts))
}

#[tauri::command]
pub fn template_catalog(
    state: State<'_, SharedState>,
    req: TemplateCatalogRequest,
) -> AppResult<TemplateCatalog> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_template_catalog(&guard, req)
}

/// 从内置模板新建文档：与 `doc_new` 同一套收尾——新建即落库（草稿语义）、打开编辑会话、
/// 返回场景快照。文档标题：`req.title` 给了且非空就用它（首页按当前界面语言把模板名翻译好
/// 传进来），否则取引擎里的模板名。模板标识不存在报 `not_found`，不留半成品。
pub fn handle_doc_new_from_template(
    state: &mut EngineState,
    req: NewFromTemplateRequest,
) -> AppResult<SceneDto> {
    let mut doc = crate::engine::templates::document_of(&req.template)
        .ok_or_else(|| AppError::NotFound(format!("内置模板不存在: {}", req.template)))?;
    if let Some(title) = req
        .title
        .as_deref()
        .filter(|title| !title.trim().is_empty())
    {
        doc.title = title.to_string();
    }
    if let Some(data_url) = req.chart_svg {
        use crate::engine::model::{Element, ElementBase, ImageElement};
        if !matches!(
            req.template.as_str(),
            "chart_line" | "chart_bar" | "chart_pie" | "chart_compare"
        ) {
            return Err(AppError::InvalidInput("该模板不支持嵌入数据图表".into()));
        }
        let (format, size, bytes) = crate::engine::image::parse_data_url(&data_url)?;
        if format.mime != "image/svg+xml"
            || !std::str::from_utf8(&bytes)
                .is_ok_and(|s| s.contains(r#"<metadata id="local-chart-v1">"#))
        {
            return Err(AppError::InvalidInput("缺少图表数据".into()));
        }
        let page = &mut doc.pages[0];
        let scale = ((page.size.width - 80.) / f64::from(size.width))
            .min((page.size.height - 120.) / f64::from(size.height));
        let (width, height) = (
            f64::from(size.width) * scale,
            f64::from(size.height) * scale,
        );
        let base = ElementBase::new(
            (page.size.width - width) / 2.,
            (page.size.height - height) / 2. + 24.,
            width,
            height,
        );
        let id = crate::engine::model::new_id();
        let image = ImageElement::new(
            base,
            id.clone(),
            format.mime,
            size.width,
            size.height,
            format!("{}.svg", req.template),
        );
        // 保留标题可单独改字，图表内容整体支持回编，初始状态不占撤销栈。
        page.elements.retain(|el| matches!(el, Element::Text(_)));
        page.elements.truncate(1);
        page.elements.push(Element::Image(image));
        state.db.insert_asset(&crate::database::AssetRecord {
            id,
            mime: format.mime.into(),
            width: size.width,
            height: size.height,
            data: bytes,
        })?;
    }
    // 新文档占住编辑器；原来的文档还开着，留在标签条上
    // （与 doc_new 同口径：开着的裁剪会话与没落库的修改先停放好）
    crate::commands::doc::park_editor(state)?;
    let mut editor = crate::commands::doc::new_editor(state, doc);
    state.db.insert_document(&editor.doc, &req.template)?;
    editor.history.revision = None;
    state.switch_editor(Some(editor));

    // 换了打开的文档、撤销栈是空的：此刻没人引用的图片资源可以放心收走
    crate::commands::image::prune_orphan_assets(state);
    scene_snapshot(state, req.zoom)
}

#[tauri::command]
pub fn doc_new_from_template(
    state: State<'_, SharedState>,
    req: NewFromTemplateRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_new_from_template(&mut guard, req)
}

#[derive(serde::Deserialize, ts_rs::TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/TemplateInsertRequest.ts"
)]
pub struct TemplateInsertRequest {
    pub template: String,
    pub at: crate::engine::geom::Point,
    pub zoom: f64,
    #[serde(default)]
    #[ts(optional)]
    pub values: Option<Vec<f64>>,
    #[serde(default)]
    #[ts(optional)]
    pub timeline_count: Option<u8>,
}

pub fn handle_template_insert(
    state: &mut EngineState,
    req: TemplateInsertRequest,
) -> AppResult<SceneDto> {
    use crate::engine::templates::{data_chart, document_of};
    let page = match req.values {
        None if req.timeline_count.is_some() => crate::engine::templates::timeline_with_count(
            &req.template,
            req.timeline_count.unwrap_or_default(),
        )
        .ok_or_else(|| AppError::InvalidInput("时间线样式或节点数无效".into()))?,
        Some(_) if req.timeline_count.is_some() => {
            return Err(AppError::InvalidInput("时间线不能带图表数列".into()))
        }
        Some(values)
            if matches!(
                req.template.as_str(),
                "chart_line" | "chart_bar" | "chart_pie"
            ) =>
        {
            data_chart(&values, &req.template)
                .ok_or_else(|| AppError::InvalidInput("无效的图表数据".into()))?
        }
        Some(_) => return Err(AppError::InvalidInput("该模板不支持数列".into())),
        None => document_of(&req.template)
            .and_then(|doc| doc.pages.into_iter().next())
            .ok_or_else(|| AppError::NotFound(req.template.clone()))?,
    };
    super::mermaid::insert_diagram(state, &page.elements, Some(req.at), req.zoom)
}

#[tauri::command]
pub fn template_insert(
    state: State<'_, SharedState>,
    req: TemplateInsertRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_template_insert(&mut guard, req)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 每个模板经真实的处理函数打开一次：标题取模板名、页面有内容、历史是空的。
    fn open(template: &str) -> (EngineState, SceneDto) {
        let mut state = EngineState::in_memory();
        let scene = handle_doc_new_from_template(
            &mut state,
            NewFromTemplateRequest {
                chart_svg: None,
                template: template.to_string(),
                zoom: 1.0,
                title: None,
            },
        )
        .expect("从模板新建");
        (state, scene)
    }

    #[test]
    fn catalog_goes_through_the_handler_with_system_fonts() {
        let state = EngineState::in_memory();
        let catalog =
            handle_template_catalog(&state, TemplateCatalogRequest { zoom: 1.0 }).expect("目录");
        let featured = catalog
            .categories
            .iter()
            .find(|category| category.id == "featured")
            .expect("精选分类");
        let ids: Vec<&str> = featured.subcategories[0]
            .templates
            .iter()
            .map(|template| template.id.as_str())
            .collect();
        // 每个分类以「全部」开头；精选的「全部」以首页那五个开头
        assert!(ids.starts_with(&["weekly", "order", "release", "leave", "support"]));
        for category in &catalog.categories {
            assert_eq!(category.subcategories[0].id, "all", "{}", category.id);
            for sub in &category.subcategories {
                for template in &sub.templates {
                    // 缩略图是 SVG 片段：没有外层 <svg>，尺寸就是页面尺寸
                    assert!(!template.thumbnail.starts_with("<svg"), "{}", template.id);
                    assert!(template.thumbnail.contains("<path"), "{}", template.id);
                    assert!(
                        (template.width, template.height) == (842.0, 595.0)
                            || (template.width, template.height) == (595.0, 842.0),
                        "{} 的页面应是 A4：{}×{}",
                        template.id,
                        template.width,
                        template.height
                    );
                }
            }
        }
    }

    #[test]
    fn new_from_template_opens_a_real_document_and_persists_it() {
        let (state, scene) = open("order");
        assert_eq!(scene.doc.title, "订单处理流程");
        assert_eq!(scene.doc.page_count, 1);
        assert!(!scene.doc.dirty, "新建即落库，不该带脏标记");
        assert!(!scene.doc.can_undo, "刚打开的模板没有可撤销的操作");
        assert!(
            scene.items.len() >= 8,
            "订单处理流程应有内容，实际 {} 项",
            scene.items.len()
        );
        // 竖着走的流程图用 A4 纵向
        assert_eq!((scene.page.width, scene.page.height), (595.0, 842.0));
        assert!(scene.content_bounds.is_some());
        // 落库了：按场景里的文档 id 能读回来，内容一致
        let stored = state
            .db
            .load_document(&scene.doc.id)
            .expect("读库")
            .expect("已落库");
        assert_eq!(stored.title, "订单处理流程");
        assert_eq!(stored.pages.len(), 1);
        assert_eq!(stored.pages[0].elements.len(), scene.items.len());
    }

    #[test]
    fn different_templates_open_different_documents() {
        let (_, order) = open("order");
        let (_, leave) = open("leave");
        let (_, weekly) = open("weekly");
        let texts = |scene: &SceneDto| -> Vec<String> {
            scene
                .items
                .iter()
                .filter_map(|item| item.raw_text.clone())
                .collect()
        };
        let order_texts = texts(&order);
        assert!(order_texts.iter().any(|text| text.contains("提交订单")));
        assert!(texts(&leave).iter().any(|text| text.contains("请假")));
        assert!(texts(&weekly).iter().any(|text| text.contains("周报")));
        assert_ne!(order_texts, texts(&leave));
        assert_ne!(texts(&weekly), texts(&leave));
        // 五个精选各不相同
        let mut seen = std::collections::HashSet::new();
        for id in ["weekly", "order", "release", "leave", "support"] {
            let (_, scene) = open(id);
            let fingerprint = (
                scene.items.len(),
                texts(&scene)
                    .into_iter()
                    .fold(String::new(), |all, text| all + &text),
            );
            assert!(seen.insert(fingerprint), "{id} 与另一个精选模板的内容相同");
        }
    }

    #[test]
    fn opening_a_template_twice_gives_independent_documents() {
        let (first_state, first) = open("purchase");
        let (second_state, second) = open("purchase");
        let ids = |scene: &SceneDto| -> Vec<String> {
            scene.items.iter().map(|item| item.id.clone()).collect()
        };
        let (a, b) = (ids(&first), ids(&second));
        assert_eq!(a.len(), b.len());
        assert!(
            a.iter().all(|id| !b.contains(id)),
            "两次生成的元素 id 不该重复"
        );
        assert_ne!(first.doc.id, second.doc.id);
        assert_ne!(first.page.id, second.page.id);
        // 原来打开的那份没被第二次打开动到
        let first_editor = first_state.editor.as_ref().expect("第一份文档");
        let second_editor = second_state.editor.as_ref().expect("第二份文档");
        assert_eq!(
            first_editor.doc.pages[0].elements.len(),
            second_editor.doc.pages[0].elements.len()
        );
        assert_ne!(
            first_editor.doc.pages[0].elements[0].base().id,
            second_editor.doc.pages[0].elements[0].base().id
        );
    }

    #[test]
    fn an_explicit_title_overrides_the_template_name() {
        let mut state = EngineState::in_memory();
        let scene = handle_doc_new_from_template(
            &mut state,
            NewFromTemplateRequest {
                chart_svg: None,
                template: "order".to_string(),
                zoom: 1.0,
                title: Some("Order processing".to_string()),
            },
        )
        .expect("从模板新建");
        assert_eq!(scene.doc.title, "Order processing");
        // 标题跟着落库
        let stored = state
            .db
            .load_document(&scene.doc.id)
            .expect("读库")
            .expect("已落库");
        assert_eq!(stored.title, "Order processing");
        // 内容不受标题影响
        assert!(scene.items.iter().any(|item| item
            .raw_text
            .as_deref()
            .is_some_and(|text| text.contains("提交订单"))));

        // 空串、空白、没给：都退回引擎里的模板名
        for title in [Some(String::new()), Some("   ".to_string()), None] {
            let mut state = EngineState::in_memory();
            let scene = handle_doc_new_from_template(
                &mut state,
                NewFromTemplateRequest {
                    chart_svg: None,
                    template: "order".to_string(),
                    zoom: 1.0,
                    title: title.clone(),
                },
            )
            .expect("从模板新建");
            assert_eq!(scene.doc.title, "订单处理流程", "title: {title:?}");
        }
    }

    #[test]
    fn unknown_template_is_not_found_and_leaves_the_open_document_alone() {
        let mut state = EngineState::in_memory();
        let before = crate::commands::doc::handle_doc_new(
            &mut state,
            crate::engine::dto::NewDocRequest {
                template: None,
                title: Some("正在编辑".to_string()),
            },
        )
        .expect("新建");
        let err = handle_doc_new_from_template(
            &mut state,
            NewFromTemplateRequest {
                chart_svg: None,
                template: "no_such_template".to_string(),
                zoom: 1.0,
                title: None,
            },
        )
        .expect_err("不存在的模板");
        assert_eq!(err.code(), "not_found");
        assert!(err.to_string().contains("no_such_template"));
        // 当前文档原样还在
        let editor = state.editor.as_ref().expect("编辑器");
        assert_eq!(editor.doc.id, before.doc.id);
        assert_eq!(editor.doc.title, "正在编辑");

        // 还没打开文档时失败：内存里不留半成品
        let mut fresh = EngineState::in_memory();
        let err = handle_doc_new_from_template(
            &mut fresh,
            NewFromTemplateRequest {
                chart_svg: None,
                template: String::new(),
                zoom: 1.0,
                title: None,
            },
        )
        .expect_err("空标识");
        assert_eq!(err.code(), "not_found");
        assert!(fresh.editor.is_none());
    }
}

#[test]
fn template_workspace_follows_category_and_survives_copy() {
    use crate::engine::templates::workspace;
    for (template, category, sub) in [
        ("order", "flowchart", "basic"),
        ("purchase", "flowchart", "swimlane"),
        ("mind_tree", "mindmap", "tree"),
        ("org_matrix", "org", "matrix"),
        ("net_security", "network", "security"),
        ("arch_cloud", "architecture", "cloud"),
        ("common_table", "common", "list"),
        ("chart_line", "chart", "line"),
    ] {
        let mut state = EngineState::in_memory();
        let scene = handle_doc_new_from_template(
            &mut state,
            NewFromTemplateRequest {
                template: template.into(),
                zoom: 1.,
                title: Some("same".into()),
                chart_svg: None,
            },
        )
        .unwrap();
        let w = scene.doc.workspace.unwrap();
        assert_eq!(
            (w.category.as_str(), w.subcategory.as_str()),
            (category, sub)
        );
        let copy = state.db.recover_document(&scene.doc.id, "copy").unwrap();
        let reopened = state.db.load_document(&copy.id).unwrap().unwrap();
        assert_eq!(reopened.template.as_deref().and_then(workspace), Some(w));
    }
    assert!(workspace("unknown").is_none());
}
