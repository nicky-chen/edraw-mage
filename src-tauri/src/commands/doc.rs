//! 文档命令：`doc_new`（新建并落库）/ `scene_get`（场景快照）/ `doc_list` · `doc_open` · `doc_close`
//! （多文档标签）/ `doc_restore`（启动恢复）/ `pages_render`（全部页面的渲染项）。
//!
//! `handle_*` 是与传输层无关的处理函数（只拿 `EngineState`）；`#[tauri::command]`
//! 只负责取状态锁后转调，浏览器联调桥调用的是同一批 `handle_*`。

use tauri::State;

use crate::commands::scene_snapshot;
use crate::database::SOURCE_BLANK;
use crate::engine::dto::{
    DocCloseRequest, DocCloseResult, DocOpenRequest, DocOpenResult, DocSetTagsRequest,
    DocThumbnailRequest, DocumentMeta, NewDocRequest, PagePreview, ReadOnlyRequest, SceneDto,
    SceneInstance, SceneRequest, ViewDrillRequest,
};
use crate::engine::model::Document;
use crate::engine::render::render_page;
use crate::error::{AppError, AppResult};
use crate::store::{Editor, EngineState, SharedState};

/// 一份文档的编辑会话：历史按「选项」里的撤销层数。每次切到一份文档都是新会话——
/// 撤销栈只属于当前这次编辑，不跟文档落库。
pub(crate) fn new_editor(state: &EngineState, doc: Document) -> Editor {
    // 自定义放映方案随文档走（文档级设置，不进撤销栈）。读不出来先按「没有方案」走并在日志里
    // 报出来，不挡着打开文档。
    let slideshows = state.db.load_slideshows(&doc.id).unwrap_or_else(|err| {
        log::warn!("读取自定义放映方案失败: {err}");
        Vec::new()
    });
    Editor::new(doc)
        .with_history_limit(state.settings.history_limit as usize)
        .with_slideshows(slideshows)
}

/// 找不到的文档统一报 `not_found`。
fn missing(id: &str) -> AppError {
    AppError::NotFound(format!("文档 {id} 不存在"))
}

/// 换掉当前编辑器之前先把现场「停放」好：悬着的手势（拖动中没等到收尾、开着的裁剪会话——
/// 松手不落定、等 `image_crop` 收尾）先落成一步撤销，文档有没落库的修改就落库。不这样做，
/// 开着的裁剪会话随编辑器一起被丢掉，切回来修改就没了（与 [`handle_set_read_only`] 同构）。
/// 没有编辑器时什么都不做。
pub(crate) fn park_editor(state: &mut EngineState) -> AppResult<()> {
    let dirty = {
        let Some(editor) = state.editor.as_mut() else {
            return Ok(());
        };
        crate::commands::edit::abandon_gesture(editor);
        editor.dirty
    };
    if dirty {
        crate::commands::commit_autosave(state)?;
    }
    Ok(())
}

pub fn handle_doc_new(state: &mut EngineState, req: NewDocRequest) -> AppResult<SceneDto> {
    let template = req.template.as_deref().unwrap_or("blank");
    let preset = template
        .strip_prefix("blank/")
        .and_then(crate::engine::templates::workspace);
    if template != "blank" && preset.is_none() {
        return Err(AppError::InvalidInput(format!(
            "暂不支持的模板: {template}"
        )));
    }
    let title = req.title.unwrap_or_else(|| "未命名文档".to_string());
    // 首页的尺寸取「选项」里的默认页面
    let mut doc = Document::new(title, state.settings.page.page_size());
    doc.template = preset.map(|w| w.template);
    // 新文档占住编辑器；原来的文档还开着，留在标签条上。先把原来的编辑器停放进库（裁剪到一半的
    // 修改不丢）：放在写库之前，写库失败时现场没动
    park_editor(state)?;
    // 新建即落库（草稿语义）；写库失败时内存里不留半成品
    state.db.insert_document(&doc, SOURCE_BLANK)?;
    state.switch_editor(Some(new_editor(state, doc)));

    // 换了打开的文档、撤销栈是空的：此刻没人引用的图片资源可以放心收走
    crate::commands::image::prune_orphan_assets(state);
    scene_snapshot(state, 1.0)
}

/// 全部文档的元信息：开着的那几个按打开先后排在前面（标签条），其余跟在后面（「打开」对话框）。
pub fn handle_doc_list(state: &EngineState) -> AppResult<Vec<DocumentMeta>> {
    state.db.list_documents()
}

/// 整理标签：去掉首尾空白、丢空串、去重；每个最多 40 字、不能带控制字符，最多 32 个。
pub(crate) fn normalize_tags(input: &[String]) -> AppResult<Vec<String>> {
    let mut tags: Vec<String> = Vec::new();
    for raw in input {
        let tag = raw.trim();
        if tag.is_empty() {
            continue;
        }
        if tag.chars().count() > 40 || tag.chars().any(char::is_control) {
            return Err(AppError::InvalidInput(
                "标签需为 1–40 个字符，不能含控制字符".into(),
            ));
        }
        if !tags.iter().any(|existing| existing == tag) {
            tags.push(tag.to_string());
        }
    }
    if tags.len() > 32 {
        return Err(AppError::InvalidInput("标签最多 32 个".into()));
    }
    Ok(tags)
}

/// 给一份文档设置标签（文档级元数据，不进撤销栈），返回最新的文档列表。
pub fn handle_doc_set_tags(
    state: &mut EngineState,
    req: DocSetTagsRequest,
) -> AppResult<Vec<DocumentMeta>> {
    let tags = normalize_tags(&req.tags)?;
    state.db.set_document_tags(&req.id, &tags)?;
    state.db.list_documents()
}

/// 一份文档第一页的只读预览（「打开」对话框的缩略图）：直接读库，不切文档、不动现场。
pub fn handle_doc_thumbnail(
    state: &EngineState,
    req: DocThumbnailRequest,
) -> AppResult<PagePreview> {
    let doc = state
        .db
        .load_document(&req.id)?
        .ok_or_else(|| missing(&req.id))?;
    let page = doc.pages.first().ok_or_else(|| missing(&req.id))?;
    let context = super::field_context(state, &doc)?;
    Ok(page_preview(state, 0, page, context))
}

#[tauri::command]
pub fn doc_set_tags(
    state: State<'_, SharedState>,
    req: DocSetTagsRequest,
) -> AppResult<Vec<DocumentMeta>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_set_tags(&mut guard, req)
}

#[tauri::command]
pub fn doc_thumbnail(
    state: State<'_, SharedState>,
    req: DocThumbnailRequest,
) -> AppResult<PagePreview> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_thumbnail(&guard, req)
}

/// 切到（或重新打开）一个文档。它已经是当前文档时只回一份场景，什么都不动；否则装进编辑器、
/// 把它标成开着——原本没开的排到标签条最后，已经开着的只是切过去看，先后不变。
/// 前一份文档每次修改都已落库，切走不需要再保存；撤销栈不跟过去。
pub fn handle_doc_open(state: &mut EngineState, req: DocOpenRequest) -> AppResult<DocOpenResult> {
    if !state
        .editor
        .as_ref()
        .is_some_and(|editor| editor.doc.id == req.id)
    {
        let doc = state
            .db
            .load_document(&req.id)?
            .ok_or_else(|| missing(&req.id))?;
        state.db.set_document_open(&req.id, true)?;
        // 原来那一份先停放进库：开着的裁剪会话、没等到收尾的手势都落定，切回来修改还在
        park_editor(state)?;
        state.switch_editor(Some(new_editor(state, doc)));
    }
    Ok(DocOpenResult {
        scene: scene_snapshot(state, req.zoom)?,
        docs: state.db.list_documents()?,
    })
}

/// 收起一个文档的标签。新建的空白文档仅在从未编辑时才直接删掉（库里不留一串空文档）；
/// 其余只是收起标签，内容还在库里，能从「打开」里找回来。
/// 关当前文档优先切到界面指定的相邻标签，缺省按打开顺序取前一个（首项取后一个），
/// 一个都不剩就没有当前文档了（`scene` 为 `None`，前端回首页）；关的不是当前文档时 `scene` 为 `None`、现场不动。
pub fn handle_doc_close(
    state: &mut EngineState,
    req: DocCloseRequest,
) -> AppResult<DocCloseResult> {
    let active = state
        .editor
        .as_ref()
        .is_some_and(|editor| editor.doc.id == req.id);
    // 关的是当前文档：先把它停放进库（开着的裁剪会话、没等到收尾的手势都落定）——放在最前面，
    // 「没画过的空白文档」按落库之后的样子判，落定下来的修改不会被随编辑器一起丢掉
    if active {
        park_editor(state)?;
    }
    let mut open: Vec<DocumentMeta> = state
        .db
        .list_documents()?
        .into_iter()
        .filter(|doc| doc.open)
        .collect();
    // 先读接棒文档，读取失败时不改变原有标签和编辑历史。不能借关闭命令重新打开其他文档。
    let next = if active {
        let neighbour = open
            .iter()
            .position(|doc| doc.id == req.id)
            .and_then(|index| {
                open.remove(index);
                open.iter()
                    .find(|doc| Some(&doc.id) == req.successor_id.as_ref())
                    .or_else(|| open.get(index.saturating_sub(1)))
            });
        neighbour
            .map(|meta| {
                state
                    .db
                    .load_document(&meta.id)?
                    .ok_or_else(|| missing(&meta.id))
            })
            .transpose()?
    } else {
        None
    };
    if state.db.blank_document_is_untouched(&req.id)? {
        state.db.delete_document(&req.id)?;
    } else {
        state.db.set_document_open(&req.id, false)?;
    }
    let scene = if active {
        state.switch_editor(next.map(|doc| new_editor(state, doc)));
        state
            .editor
            .as_ref()
            .map(|_| scene_snapshot(state, req.zoom))
            .transpose()?
    } else {
        None
    };
    Ok(DocCloseResult {
        docs: state.db.list_documents()?,
        scene,
    })
}

pub fn handle_scene_get(state: &EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    scene_snapshot(state, req.zoom)
}

/// 页面背景图（下发用）：页面附件上的资源引用 + 摆放方式。
pub(crate) fn background_image_ref(
    page: &crate::engine::model::Page,
) -> Option<crate::engine::dto::BackgroundImageRef> {
    page.background_image
        .as_ref()
        .map(|image| crate::engine::dto::BackgroundImageRef {
            href: crate::engine::render::asset_href(&image.asset_id),
            fit: image.fit,
            width: image.width,
            height: image.height,
        })
}

/// 全部页面的渲染项（幻灯片演示 / 页面预览用）：不切页、不进历史。
pub fn handle_pages_render(state: &EngineState, printing: bool) -> AppResult<Vec<PagePreview>> {
    let editor = state
        .editor
        .as_ref()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".to_string()))?;
    let context = super::field_context(state, &editor.doc)?;
    Ok(editor
        .doc
        .pages
        .iter()
        .enumerate()
        .map(|(index, page)| {
            // 演示 / 打印 / 预览照文档自己的图层显隐：去掉「仅本视图隐藏」的会话集合
            let mut visible_page;
            let shown = if page.view_hidden_layers.is_empty() && page.view_drill.is_none() {
                page
            } else {
                visible_page = page.clone();
                visible_page.view_hidden_layers.clear();
                visible_page.view_drill = None;
                &visible_page
            };
            let mut preview = page_preview(state, index, shown, context.clone());
            if printing {
                crate::engine::layers::filter_print_items(shown, &mut preview.items);
            }
            preview
        })
        .collect())
}

pub(super) fn page_preview(
    state: &EngineState,
    index: usize,
    page: &crate::engine::model::Page,
    mut context: crate::engine::page_fields::FieldContext,
) -> PagePreview {
    context.index = index;
    let items = render_page(
        page,
        &state.fonts,
        &crate::engine::placeholders::TextEnv::of(page, &context),
    );
    PagePreview {
        index: index as u32,
        id: page.id.clone(),
        name: page.name.clone(),
        width: page.size.width,
        height: page.size.height,
        background: page.background.clone(),
        // 页面装饰（水印 → 边框 → 标题）：演示层照着画，背景之后、元素之前
        frame: page.frame.clone(),
        watermark: page.watermark.clone(),
        decorations: context.decorations(page, &state.fonts),
        // 动画分步只留本页画得出来的元素，一步不剩的丢掉（删掉元素、藏起图层之后不留悬空的 id）
        steps: preview_steps(page, &items),
        items,
        background_image: background_image_ref(page),
    }
}

/// 放映用的动画分步：每步只留渲染项里有的元素 id，空步丢掉。
fn preview_steps(
    page: &crate::engine::model::Page,
    items: &[crate::engine::render::RenderItem],
) -> Vec<crate::engine::model::PageStep> {
    let drawn: std::collections::HashSet<&str> =
        items.iter().map(|item| item.id.as_str()).collect();
    page.steps
        .iter()
        .map(|step| crate::engine::model::PageStep {
            ids: step
                .ids
                .iter()
                .filter(|id| drawn.contains(id.as_str()))
                .cloned()
                .collect(),
        })
        .filter(|step| !step.ids.is_empty())
        .collect()
}
#[tauri::command]
pub fn pages_render(
    state: State<'_, SharedState>,
    printing: Option<bool>,
) -> AppResult<Vec<PagePreview>> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_pages_render(&guard, printing.unwrap_or_default())
}
/// 只读查看模式（会话级）：打开时把悬着的手势收尾落定，再改标志；关掉就恢复可写。
/// 换文档会重建编辑器（`read_only` 回到可写），所以它是「这一次查看」的状态，不是文档属性。
pub fn handle_set_read_only(state: &mut EngineState, req: ReadOnlyRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = state
            .editor
            .as_mut()
            .ok_or_else(|| AppError::NotFound("尚未打开文档".into()))?;
        crate::commands::edit::abandon_gesture(editor);
        editor.read_only = req.on;
    }
    // 收尾落定的那一步要落库：只读期间没有别的落库机会，关文档也不保存，不落就丢了
    if req.on && state.editor.as_ref().is_some_and(|editor| editor.dirty) {
        crate::commands::commit_autosave(state)?;
    }
    scene_snapshot(state, zoom)
}

#[tauri::command]
pub fn set_read_only(state: State<'_, SharedState>, req: ReadOnlyRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_set_read_only(&mut guard, req)
}

/// 进入 / 退出组钻取视图（会话级，不改文档、不进撤销）：只渲染 / 拾取该组成员与组内连接线。
pub fn handle_view_drill(state: &mut EngineState, req: ViewDrillRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = crate::commands::editor_of_mut(state)?;
        crate::commands::edit::abandon_gesture(editor);
        if let Some(group) = &req.group {
            let page = crate::commands::active_page(editor)?;
            if !crate::engine::groups::exists(page, group) {
                return Err(AppError::NotFound(format!("组 {group} 不存在")));
            }
        }
        editor.drill = req.group;
        crate::commands::sync_view_hidden(editor);
        let page = crate::commands::active_page(editor)?;
        let keep: std::collections::HashSet<String> = page
            .elements
            .iter()
            .filter(|element| crate::engine::groups::in_drill(page, element))
            .map(|element| element.base().id.clone())
            .collect();
        editor.selection.retain(|id| keep.contains(id));
    }
    scene_snapshot(state, zoom)
}

#[tauri::command]
pub fn view_drill(state: State<'_, SharedState>, req: ViewDrillRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_view_drill(&mut guard, req)
}

/// 启动恢复：读回标签条上最后打开的那一份文档并打开它（修改都已自动落库，没有单独的「草稿」）。
/// 没有开着的文档返回 `None`；恢复失败不该挡住启动，前端照常进首页。
pub fn handle_doc_restore(state: &mut EngineState) -> AppResult<Option<SceneDto>> {
    // 已经开着文档就原样返回：前端只该在启动时调一次，重复调用不能把现场换掉
    if state.editor.is_some() {
        return Ok(Some(scene_snapshot(state, 1.0)?));
    }
    // 标签条上最后打开的那一个；标签都收起了的库没有可恢复的现场
    let Some(doc) = state.db.latest_open_document()? else {
        return Ok(None);
    };
    // 走到这里没有编辑器（上面已经返回），停放是空操作；留着它与别的换文档入口同一个写法
    park_editor(state)?;
    state.switch_editor(Some(new_editor(state, doc)));

    // 换了打开的文档、撤销栈是空的：此刻没人引用的图片资源可以放心收走
    crate::commands::image::prune_orphan_assets(state);
    Ok(Some(scene_snapshot(state, 1.0)?))
}

#[tauri::command]
pub fn doc_list(state: State<'_, SharedState>) -> AppResult<Vec<DocumentMeta>> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_list(&guard)
}

/// 只减少打开时的传输，不修改引擎的常驻场景。保留全部样式字段进行相等比较，
/// 不用哈希代替相等。仅回看最近 16 个不同样本，样式全不同时也保持线性。
pub(crate) fn pack_scene(scene: &mut SceneDto, flat: bool) {
    if scene.items.len() < 1000 {
        return;
    }
    let mut templates = Vec::new();
    let mut instances = Vec::with_capacity(scene.items.len());
    for mut item in std::mem::take(&mut scene.items) {
        let id = std::mem::take(&mut item.id);
        let x = std::mem::take(&mut item.x);
        let y = std::mem::take(&mut item.y);
        let bounds = item.paint_bounds.take();
        let number = item.shape_number.take();
        let text = match item.text.as_mut_slice() {
            [line] if item.raw_text.as_ref() == Some(&line.content) => {
                item.raw_text = None;
                Some((
                    std::mem::take(&mut line.content),
                    std::mem::take(&mut line.x),
                    std::mem::take(&mut line.y),
                    std::mem::take(&mut line.width),
                ))
            }
            _ => None,
        };
        let slot = templates
            .iter()
            .enumerate()
            .rev()
            .take(16)
            .find(|(_, t)| **t == item)
            .map(|(i, _)| i)
            .unwrap_or_else(|| {
                templates.push(item);
                templates.len() - 1
            });
        let slot = slot as u32;
        instances.push(match bounds {
            Some(b) if flat => SceneInstance::Flat(
                slot, id, x, y, b.min_x, b.min_y, b.max_x, b.max_y, number, text,
            ),
            _ => SceneInstance::Classic(slot, id, x, y, bounds, number, text),
        });
    }
    scene.items = templates;
    scene.instances = Some(instances);
}

#[tauri::command]
pub fn doc_open(
    state: State<'_, SharedState>,
    req: DocOpenRequest,
    compact: Option<bool>,
    flat: Option<bool>,
) -> AppResult<DocOpenResult> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    let mut result = handle_doc_open(&mut guard, req)?;
    drop(guard);
    if compact == Some(true) {
        pack_scene(&mut result.scene, flat == Some(true));
    }
    Ok(result)
}

#[tauri::command]
pub fn doc_close(state: State<'_, SharedState>, req: DocCloseRequest) -> AppResult<DocCloseResult> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_close(&mut guard, req)
}

#[tauri::command]
pub fn doc_new(state: State<'_, SharedState>, req: NewDocRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_new(&mut guard, req)
}

#[tauri::command]
pub fn scene_get(state: State<'_, SharedState>, req: SceneRequest) -> AppResult<SceneDto> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_scene_get(&guard, req)
}

#[tauri::command]
pub fn doc_restore(
    state: State<'_, SharedState>,
    compact: Option<bool>,
    flat: Option<bool>,
) -> AppResult<Option<SceneDto>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    let mut result = handle_doc_restore(&mut guard)?;
    drop(guard);
    if compact == Some(true) {
        if let Some(scene) = &mut result {
            pack_scene(scene, flat == Some(true));
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::dto::{InsertShapeRequest, PageAction, PageRequest};
    use crate::engine::model::ShapeKind;

    fn insert_rectangle(state: &mut EngineState, x: f64, y: f64) -> SceneDto {
        crate::commands::edit::handle_element_insert(
            state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x,
                y,
                width: 80.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .expect("插入")
    }

    #[test]
    fn opening_a_damaged_document_reports_what_was_recovered_until_the_first_edit() {
        let mut state = EngineState::in_memory();
        let first = handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        insert_rectangle(&mut state, 10.0, 10.0);
        insert_rectangle(&mut state, 200.0, 10.0);
        let page_id = state.editor.as_ref().unwrap().doc.pages[0].id.clone();
        let content = state
            .db
            .test_text(&format!("SELECT content FROM pages WHERE id = '{page_id}'"));
        // 第二个元素的字段缺了一半、末尾又多出一个认不出种类的元素
        let mut elements: serde_json::Value = serde_json::from_str(&content).unwrap();
        elements[1]["base"].as_object_mut().unwrap().remove("width");
        let damaged = format!(
            "{}{}",
            elements.to_string().trim_end_matches(']'),
            r#", {"type":"hologram", "base": {"id": "x"}}]"#
        );
        assert!(serde_json::from_str::<Vec<crate::engine::model::Element>>(&damaged).is_err());
        state.db.test_execute(&format!(
            "UPDATE pages SET content = '{damaged}' WHERE id = '{page_id}'"
        ));
        // 换到别的文档再切回来：重新从库里读
        handle_doc_new(&mut state, NewDocRequest::default()).expect("第二份");
        let opened = handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: first.doc.id.clone(),
                zoom: 1.0,
            },
        )
        .expect("坏了一份元素的文档照样能打开");
        assert_eq!(
            opened.scene.items.len(),
            2,
            "{:?}",
            opened.scene.repair_report
        );
        let id = elements[1]["base"]["id"].as_str().unwrap();
        assert_eq!(
            opened.scene.repair_report,
            Some(vec![
                format!("「页面-1」第 2 个元素（{id}）缺少 `width`，已按缺省值补上"),
                "「页面-1」第 3 个元素的种类「hologram」这里不认识，已跳过".to_string(),
            ])
        );
        // 改一下之后提示就收起
        let edited = insert_rectangle(&mut state, 10.0, 200.0);
        assert_eq!(edited.repair_report, None);
        assert_eq!(
            scene_snapshot(&state, 1.0).unwrap().repair_report,
            None,
            "不落库：重新取场景也不再带"
        );
    }

    /// 使用浏览器回归生成的同一批工程，隔离 SQLite 读取、场景计算和 IPC 编码耗时。
    #[test]
    #[ignore = "由 scripts/smoke/complex-documents.mjs 提供临时工程"]
    fn complex_document_timings() {
        use crate::engine::file_format::Project;
        use std::time::Instant;
        let root = std::path::PathBuf::from(std::env::var_os("EM_COMPLEX_FIXTURES").unwrap());
        for name in ["crossings", "paragraphs", "images"] {
            let mut state = EngineState::in_memory();
            let bytes = std::fs::read(root.join(format!("{name}.emage"))).unwrap();
            let mut project = Project::decode(&bytes).unwrap();
            state.db.import_project(&mut project, None).unwrap();
            let id = project.doc.id;
            let mut times = [Vec::new(), Vec::new(), Vec::new()];
            for _ in 0..5 {
                let start = Instant::now();
                let doc = state.db.load_document(&id).unwrap().unwrap();
                times[0].push(start.elapsed().as_micros());
                let start = Instant::now();
                state.switch_editor(Some(new_editor(&state, doc)));
                let mut scene = scene_snapshot(&state, 1.).unwrap();
                pack_scene(&mut scene, true);
                times[1].push(start.elapsed().as_micros());
                let start = Instant::now();
                let data = serde_json::to_vec(&scene).unwrap();
                times[2].push(start.elapsed().as_micros());
                assert!(data.len() > 1000);
            }
            let [read, scene, json] = times.map(|mut values| {
                values.sort_unstable();
                values[2]
            });
            println!("{name} SQLite={read}us scene+pack={scene}us JSON={json}us");
        }
    }

    #[test]
    fn flat_instances_keep_bounds_and_fall_back_for_missing_bounds() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let mut scene = crate::commands::edit::handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 11.125,
                y: 17.25,
                width: 42.5,
                height: 31.,
                zoom: 1.,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .unwrap();
        let sample = scene.items[0].clone();
        let b = sample.paint_bounds.unwrap();
        scene.items.resize(1000, sample.clone());
        scene.items[1].paint_bounds = None;
        let mut old = scene.clone();
        pack_scene(&mut old, false);
        pack_scene(&mut scene, true);
        assert_eq!(scene.items, old.items);
        assert_eq!(scene.items.len(), 1);
        let rows = serde_json::to_value(&scene.instances).unwrap();
        let classic = serde_json::to_value(&old.instances).unwrap();
        assert_eq!(rows[1], classic[1]);
        assert_eq!(rows[0].as_array().unwrap().len(), 10);
        assert_eq!(classic[0][4], serde_json::to_value(b).unwrap());
        assert_eq!(rows[0][1], sample.id);
        assert_eq!(rows[0][4], b.min_x);
        assert_eq!(rows[0][5], b.min_y);
        assert_eq!(rows[0][6], b.max_x);
        assert_eq!(rows[0][7], b.max_y);
        assert_eq!(rows[0][8], classic[0][5]);
        assert_eq!(rows[0][9], classic[0][6]);
    }

    #[test]
    fn pages_render_previews_every_page_without_switching() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("new doc");
        crate::commands::edit::handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 10.0,
                y: 10.0,
                width: 40.0,
                height: 30.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("insert");
        crate::commands::arrange::handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Add,
                zoom: 1.0,
            },
        )
        .expect("add page");
        let previews = handle_pages_render(&state, false).expect("render pages");
        assert_eq!(previews.len(), 2);
        assert_eq!((previews[0].index, previews[0].items.len()), (0, 1));
        assert_eq!(
            previews[0].items[0].kind,
            crate::engine::render::RenderItemKind::Shape
        );
        assert_eq!(
            (
                previews[1].index,
                previews[1].items.len(),
                previews[1].name.as_str()
            ),
            (1, 0, "页面-2")
        );
        // 只读：当前页与历史都不动
        let editor = state.editor.as_ref().expect("editor");
        assert_eq!(editor.doc.active_page, 1);
    }

    #[test]
    fn preview_steps_only_keep_the_ids_the_page_actually_renders() {
        use crate::commands::arrange::handle_page;
        use crate::commands::layers::{
            handle_layer_add, handle_layer_move_elements, handle_layer_set,
        };
        use crate::engine::dto::{LayerAddRequest, LayerMoveElementsRequest, LayerSetRequest};
        use crate::engine::model::PageStep;
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("new doc");
        insert_rectangle(&mut state, 10.0, 10.0);
        insert_rectangle(&mut state, 200.0, 10.0);
        let ids: Vec<String> = state.editor.as_ref().unwrap().doc.pages[0]
            .elements
            .iter()
            .map(|element| element.base().id.clone())
            .collect();
        let (a, b) = (ids[0].clone(), ids[1].clone());
        handle_page(
            &mut state,
            PageRequest {
                action: PageAction::SetSteps {
                    steps: vec![
                        PageStep {
                            ids: vec![a.clone()],
                        },
                        PageStep {
                            ids: vec![b.clone()],
                        },
                    ],
                },
                zoom: 1.0,
            },
        )
        .expect("设置分步");
        assert_eq!(
            handle_pages_render(&state, false).unwrap()[0].steps.len(),
            2
        );
        // 把 a 藏进隐藏层：页面自己记的分步不动，放映预览里它的 id 不出现、空步不留下
        let layer = handle_layer_add(
            &mut state,
            LayerAddRequest {
                name: Some("藏层".to_string()),
                zoom: 1.0,
            },
        )
        .unwrap()
        .page
        .layers
        .last()
        .unwrap()
        .id
        .clone()
        .unwrap();
        handle_layer_move_elements(
            &mut state,
            LayerMoveElementsRequest {
                layer: Some(layer.clone()),
                ids: Some(vec![a.clone()]),
                zoom: 1.0,
                require_visible: None,
            },
        )
        .unwrap();
        handle_layer_set(
            &mut state,
            LayerSetRequest {
                id: Some(layer),
                visible: Some(false),
                locked: None,
                active: None,
                zoom: 1.0,
                printable: None,
                view_only: None,
            },
        )
        .unwrap();
        let previews = handle_pages_render(&state, false).expect("render pages");
        assert_eq!(previews[0].items.len(), 1);
        assert_eq!(
            previews[0].steps,
            vec![PageStep {
                ids: vec![b.clone()]
            }]
        );
        assert_eq!(
            state.editor.as_ref().unwrap().doc.pages[0].steps.len(),
            2,
            "预览只过滤下发的那一份"
        );
    }

    #[test]
    fn new_document_creates_one_blank_page() {
        let mut state = EngineState::in_memory();
        let scene = handle_doc_new(&mut state, NewDocRequest::default()).expect("new doc");
        assert_eq!(scene.doc.title, "未命名文档");
        assert_eq!(scene.doc.page_count, 1);
        assert!(!scene.doc.dirty);
        assert!(scene.items.is_empty());
        assert!(scene.selection.is_none());
    }

    #[test]
    fn typed_blank_has_no_sample_content_and_can_be_closed() {
        let mut state = EngineState::in_memory();
        let scene = handle_doc_new(
            &mut state,
            NewDocRequest {
                template: Some("blank/chart_line".into()),
                title: None,
            },
        )
        .unwrap();
        assert!(scene.items.is_empty());
        assert_eq!(scene.doc.workspace.unwrap().subcategory, "line");
        let id = &scene.doc.id;
        assert!(state.db.blank_document_is_untouched(id).unwrap());
        assert_eq!(
            state
                .db
                .load_document(id)
                .unwrap()
                .unwrap()
                .template
                .as_deref(),
            Some("chart_line")
        );
    }

    #[test]
    fn new_document_rejects_unknown_template() {
        let mut state = EngineState::in_memory();
        let req = NewDocRequest {
            template: Some("mindmap".to_string()),
            title: None,
        };
        let err = handle_doc_new(&mut state, req).expect_err("should reject");
        assert_eq!(err.code(), "invalid_input");
        assert!(state.editor.is_none(), "失败时不得留下半成品文档");
    }

    #[test]
    fn document_tabs_follow_the_order_they_were_opened_in() {
        let mut state = EngineState::in_memory();
        let first = handle_doc_new(
            &mut state,
            NewDocRequest {
                template: None,
                title: Some("第一份".to_string()),
            },
        )
        .expect("first");
        let second = handle_doc_new(
            &mut state,
            NewDocRequest {
                template: None,
                title: Some("第二份".to_string()),
            },
        )
        .expect("second");
        // 新建第二份：它占住编辑器，第一份还开着、排在标签条前面
        let listed = handle_doc_list(&state).expect("list");
        assert_eq!(titles(&listed), [("第一份", true), ("第二份", true)]);
        assert_eq!(active_id(&state), second.doc.id);

        // 切回第一份：场景换成它的，标签顺序不变
        let opened = handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: first.doc.id.clone(),
                zoom: 1.0,
            },
        )
        .expect("open");
        assert_eq!(opened.scene.doc.id, first.doc.id);
        assert_eq!(active_id(&state), first.doc.id);
        assert_eq!(titles(&opened.docs), [("第一份", true), ("第二份", true)]);
        // 当前文档「再打开一次」：什么都不动
        let again = handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: first.doc.id.clone(),
                zoom: 0.5,
            },
        )
        .expect("open again");
        assert_eq!(again.scene.doc.id, first.doc.id);
        assert_eq!(again.scene.doc.page_count, 1);

        // 认不出的文档报 not_found，现场不动
        let err = handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: "no-such-doc".to_string(),
                zoom: 1.0,
            },
        )
        .expect_err("unknown doc");
        assert_eq!(err.code(), "not_found");
        assert_eq!(active_id(&state), first.doc.id);
    }

    #[test]
    fn closing_the_active_document_hands_over_to_the_previous_tab() {
        let mut state = EngineState::in_memory();
        let a = blank(&mut state, "甲");
        draw_something(&mut state);
        let _b = blank(&mut state, "乙");
        let c = blank(&mut state, "丙");
        // 此刻当前文档是丙（排在最后）

        // 关当前文档：接棒的是它前面那一个（乙）
        let closed = close(&mut state, &c.doc.id);
        assert_eq!(closed.scene.as_ref().map(|s| &s.doc.id), Some(&_b.doc.id));
        // 丙是没画过东西的空白文档：直接删掉，不留在列表里
        assert_eq!(titles(&closed.docs), [("甲", true), ("乙", true)]);

        // 再关当前的乙：接棒的是甲
        let closed = close(&mut state, &_b.doc.id);
        assert_eq!(closed.scene.as_ref().map(|s| &s.doc.id), Some(&a.doc.id));
        assert_eq!(titles(&closed.docs), [("甲", true)]);

        // 甲画过东西：关掉只是收起标签，内容留在库里；一个都不剩就没有当前文档了
        let closed = close(&mut state, &a.doc.id);
        assert_eq!(closed.scene, None);
        assert_eq!(titles(&closed.docs), [("甲", false)]);
        assert!(state.editor.is_none());
        let err = handle_scene_get(&state, SceneRequest { zoom: 1.0 }).expect_err("no doc");
        assert_eq!(err.code(), "not_found");

        // 从「打开」里把它找回来：排到标签条最后，画的东西还在
        let reopened = handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: a.doc.id.clone(),
                zoom: 1.0,
            },
        )
        .expect("reopen");
        assert_eq!(titles(&reopened.docs), [("甲", true)]);
        assert_eq!(reopened.scene.items.len(), 1);
        assert!(!reopened.scene.doc.can_undo, "撤销栈不跟着文档走");
    }

    #[test]
    fn closing_uses_the_visible_neighbour_only_if_it_is_still_open() {
        let mut state = EngineState::in_memory();
        let a = blank(&mut state, "甲");
        let b = blank(&mut state, "乙");
        let c = blank(&mut state, "丙");
        draw_something(&mut state);
        let close_to = |state: &mut EngineState, id: &str, next: &str| {
            handle_doc_close(
                state,
                DocCloseRequest {
                    id: id.to_string(),
                    zoom: 1.5,
                    successor_id: Some(next.to_string()),
                },
            )
            .unwrap()
        };
        // 标签重排为丙、甲、乙，关闭丙应到甲，保留数据库的打开顺序。
        let closed = close_to(&mut state, &c.doc.id, &a.doc.id);
        assert_eq!(closed.scene.unwrap().doc.id, a.doc.id);
        assert_eq!(
            titles(&closed.docs),
            [("甲", true), ("乙", true), ("丙", false)]
        );
        // 迟到的相邻标签提示不能把已收起的丙打开。
        let closed = close_to(&mut state, &a.doc.id, &c.doc.id);
        assert_eq!(closed.scene.unwrap().doc.id, b.doc.id);
        assert_eq!(titles(&closed.docs), [("乙", true), ("丙", false)]);
    }

    #[test]
    fn closing_a_tab_that_is_not_active_leaves_the_editor_alone() {
        let mut state = EngineState::in_memory();
        let a = blank(&mut state, "甲");
        draw_something(&mut state);
        let b = blank(&mut state, "乙");
        // 此刻当前文档是乙：关甲只是收起它的标签，现场不动
        let closed = close(&mut state, &a.doc.id);
        assert_eq!(closed.scene, None);
        assert_eq!(active_id(&state), b.doc.id);
        assert_eq!(titles(&closed.docs), [("乙", true), ("甲", false)]);

        let err = handle_doc_close(
            &mut state,
            DocCloseRequest {
                id: "no-such-doc".to_string(),
                zoom: 1.0,
                successor_id: None,
            },
        )
        .expect_err("unknown doc");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn closing_the_first_tab_hands_over_to_the_one_behind_it() {
        let mut state = EngineState::in_memory();
        let a = blank(&mut state, "甲");
        draw_something(&mut state);
        let b = blank(&mut state, "乙");
        draw_something(&mut state);
        // 切回排最前的甲再关它：前面没有标签了，接棒的是后面那一个
        handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: a.doc.id.clone(),
                zoom: 1.0,
            },
        )
        .expect("switch");
        let closed = close(&mut state, &a.doc.id);
        assert_eq!(closed.scene.as_ref().map(|s| &s.doc.id), Some(&b.doc.id));
        assert_eq!(titles(&closed.docs), [("乙", true), ("甲", false)]);
    }

    #[test]
    fn restore_opens_the_document_that_was_opened_last() {
        // 启动恢复要的是「重开应用」的现场：库落盘、状态重建
        let path = std::env::temp_dir()
            .join(format!(
                "edraw-mage-restore-{}",
                uuid::Uuid::new_v4().simple()
            ))
            .join("data")
            .join(crate::database::DB_FILE_NAME);
        let first_id;
        let last_id;
        {
            let mut state =
                EngineState::new(crate::database::Database::open(&path).expect("file db"));
            first_id = blank(&mut state, "甲").doc.id;
            let b = blank(&mut state, "乙");
            draw_something(&mut state);
            last_id = b.doc.id;
        }
        let mut state = EngineState::new(crate::database::Database::open(&path).expect("file db"));
        // 没有当前文档时各命令照常报「尚未打开文档」，恢复之前现场是空的
        let restored = handle_doc_restore(&mut state)
            .expect("restore")
            .expect("有开着的文档");
        assert_eq!(restored.doc.id, last_id);
        assert_eq!(restored.items.len(), 1);
        // 再恢复一次：当前文档优先，现场不换
        let again = handle_doc_restore(&mut state)
            .expect("restore")
            .expect("scene");
        assert_eq!(again.doc.id, last_id);
        let listed = handle_doc_list(&state).expect("list");
        assert_eq!(titles(&listed), [("甲", true), ("乙", true)]);
        assert_ne!(first_id, last_id);

        // 标签全收起后重开：没有可恢复的现场，前端进首页
        close(&mut state, &last_id);
        close(&mut state, &first_id);
        let mut state = EngineState::new(crate::database::Database::open(&path).expect("file db"));
        assert_eq!(handle_doc_restore(&mut state).expect("restore"), None);
        // Windows 不许删还开着的文件：先丢掉装着连接的状态，再清临时目录
        drop(state);
        std::fs::remove_dir_all(path.parent().and_then(|p| p.parent()).expect("root"))
            .expect("cleanup");
    }

    /// 新建一份指定标题的空白文档（当前文档）。
    fn blank(state: &mut EngineState, title: &str) -> SceneDto {
        handle_doc_new(
            state,
            NewDocRequest {
                template: None,
                title: Some(title.to_string()),
            },
        )
        .expect("new doc")
    }

    /// 在当前文档的页面上画一个矩形。
    fn draw_something(state: &mut EngineState) {
        crate::commands::edit::handle_element_insert(
            state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 10.0,
                y: 10.0,
                width: 40.0,
                height: 30.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("insert");
    }

    fn close(state: &mut EngineState, id: &str) -> DocCloseResult {
        handle_doc_close(
            state,
            DocCloseRequest {
                id: id.to_string(),
                zoom: 1.0,
                successor_id: None,
            },
        )
        .expect("close")
    }

    fn active_id(state: &EngineState) -> String {
        state.editor.as_ref().expect("editor").doc.id.clone()
    }

    fn titles(docs: &[DocumentMeta]) -> Vec<(&str, bool)> {
        docs.iter()
            .map(|doc| (doc.title.as_str(), doc.open))
            .collect()
    }

    #[test]
    fn scene_requires_an_open_document() {
        let state = EngineState::in_memory();
        let err = handle_scene_get(&state, SceneRequest { zoom: 1.0 }).expect_err("no doc yet");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn new_document_is_persisted_to_the_database() {
        let mut state = EngineState::in_memory();
        let scene = handle_doc_new(&mut state, NewDocRequest::default()).expect("new doc");
        let stored = state
            .db
            .load_document(&scene.doc.id)
            .expect("load")
            .expect("已落库");
        assert_eq!(stored.title, "未命名文档");

        // 插入一个元素后场景能带出渲染项与选中框
        let insert = InsertShapeRequest {
            shape: ShapeKind::Rectangle,
            x: 10.0,
            y: 10.0,
            width: 100.0,
            height: 50.0,
            zoom: 1.0,
            stencil: None,
            within: None,
            exact: None,
            square: None,
            onto: None,
        };
        let scene =
            crate::commands::edit::handle_element_insert(&mut state, insert).expect("insert");
        assert_eq!(scene.items.len(), 1);
        assert!(scene.selection.is_some());
        assert_eq!(scene.selection.unwrap().ids.len(), 1);
    }

    // ---- 第 5 批：页面导航栈与只读查看模式 ----

    use crate::commands::arrange::{
        handle_arrange, handle_nav_back, handle_nav_forward, handle_page,
    };
    use crate::commands::edit::{
        handle_element_delete, handle_gesture_begin, handle_gesture_end, handle_gesture_update,
        handle_selection_set, handle_undo,
    };
    use crate::engine::dto::{
        ArrangeRequest, DeleteRequest, GestureBeginRequest, GestureKind, GesturePoint,
        SelectionSetRequest, TextCommitRequest,
    };

    fn page_cmd(state: &mut EngineState, action: PageAction) -> SceneDto {
        handle_page(state, PageRequest { action, zoom: 1.0 }).expect("页面操作")
    }
    fn nav_back(state: &mut EngineState) -> SceneDto {
        handle_nav_back(state, SceneRequest { zoom: 1.0 }).expect("后退")
    }
    fn nav_forward(state: &mut EngineState) -> SceneDto {
        handle_nav_forward(state, SceneRequest { zoom: 1.0 }).expect("前进")
    }
    fn active_page(state: &EngineState) -> usize {
        state.editor.as_ref().unwrap().doc.active_page
    }
    fn page_id(state: &EngineState, index: usize) -> String {
        state.editor.as_ref().unwrap().doc.pages[index].id.clone()
    }
    fn read_only(state: &mut EngineState, on: bool) -> SceneDto {
        handle_set_read_only(state, ReadOnlyRequest { on, zoom: 1.0 }).expect("只读开关")
    }

    #[test]
    fn switching_pages_pushes_the_nav_stack_and_back_forward_walk_it_without_history() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 加两页（每次加页都切到新页）：p0 → p1 → p2
        page_cmd(&mut state, PageAction::Add);
        let mut scene = page_cmd(&mut state, PageAction::Add);
        let p1 = page_id(&state, 1);
        let p2 = page_id(&state, 2);
        assert_eq!(active_page(&state), 2);
        assert!(scene.nav_back, "加过页就能后退");
        assert!(!scene.nav_forward, "还没退过不能前进");
        // 切回第一页：后退栈里又多一页（p2）
        scene = page_cmd(&mut state, PageAction::Switch { index: 0 });
        assert_eq!(active_page(&state), 0);
        assert!(scene.nav_back && !scene.nav_forward);
        let undo_before = state.editor.as_ref().unwrap().history.summary().undo.len();
        // 后退两次：p0 → p2 → p1
        let scene = nav_back(&mut state);
        assert_eq!(page_id(&state, active_page(&state)), p2);
        assert!(scene.nav_forward, "退过之后能前进");
        let scene = nav_back(&mut state);
        assert_eq!(page_id(&state, active_page(&state)), p1);
        assert!(scene.nav_back, "还有 p0 可退");
        // 前进一次回 p2；再后退一次还是 p1
        nav_forward(&mut state);
        assert_eq!(page_id(&state, active_page(&state)), p2);
        nav_back(&mut state);
        assert_eq!(page_id(&state, active_page(&state)), p1);
        // 导航不动撤销栈
        assert_eq!(
            state.editor.as_ref().unwrap().history.summary().undo.len(),
            undo_before
        );
        // 在 p1 上换页（切到 p0）：前进栈作废
        page_cmd(&mut state, PageAction::Switch { index: 0 });
        let scene = nav_forward(&mut state);
        assert!(!scene.nav_forward, "换过页之后前进栈作废");
        assert_eq!(active_page(&state), 0, "没有前进可走就不动");
        // 退到头了再退：无事发生
        let scene = {
            for _ in 0..10 {
                nav_back(&mut state);
            }
            nav_back(&mut state)
        };
        assert!(!scene.nav_back);
        // 导航栈不进撤销栈：历史条数始终没变
        assert_eq!(
            state.editor.as_ref().unwrap().history.summary().undo.len(),
            undo_before
        );
    }

    #[test]
    fn nav_skips_deleted_pages_and_is_capped() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        page_cmd(&mut state, PageAction::Add);
        page_cmd(&mut state, PageAction::Add);
        let p1 = page_id(&state, 1);
        page_cmd(&mut state, PageAction::Switch { index: 0 });
        // 删掉 p2（当前停在 p0，没换页）：后退栈里的 p2 已经不在了
        page_cmd(&mut state, PageAction::Delete { index: 2 });
        assert_eq!(state.editor.as_ref().unwrap().doc.pages.len(), 2);
        let scene = nav_back(&mut state);
        assert_eq!(
            page_id(&state, active_page(&state)),
            p1,
            "直接跳过删掉的 p2"
        );
        assert!(scene.nav_forward, "退过之后有前进（p0）");
        // 栈上限：一路 push 只留最近 50 条
        {
            let editor = state.editor.as_mut().unwrap();
            for n in 0..60 {
                editor.nav.push(&format!("gone{n}"));
            }
            assert_eq!(editor.nav.back.len(), crate::store::NAV_LIMIT);
            assert!(
                !editor.nav.can_back(&editor.doc),
                "栈里都是不存在的页：退不了"
            );
        }
        // 栈里都是不存在的页：一路跳过，什么也不动（push 也把前进栈清空了）
        let scene = nav_back(&mut state);
        assert!(!scene.nav_back, "跳过不存在的页之后不能再退");
        assert!(!scene.nav_forward);
        assert_eq!(active_page(&state), 1, "哪也没去");
    }

    #[test]
    fn read_only_blocks_every_edit_but_keeps_selection_marquee_and_page_switch() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        page_cmd(&mut state, PageAction::Add);
        page_cmd(&mut state, PageAction::Switch { index: 0 });
        let scene = insert_rectangle(&mut state, 100.0, 100.0);
        let id = scene.selection.unwrap().ids[0].clone();
        let before = state.editor.as_ref().unwrap().doc.clone();
        let undo_before = state.editor.as_ref().unwrap().history.summary().undo.len();

        let scene = read_only(&mut state, true);
        assert!(scene.read_only);
        assert!(read_only(&mut state, true).read_only, "重复打开不报错");

        // 1）排列微调、删除、插入、文字提交、撤销：全都不动文档
        let scene = handle_arrange(
            &mut state,
            ArrangeRequest {
                action: crate::engine::dto::ArrangeAction::Nudge {
                    dx: 25.0,
                    dy: 0.0,
                    target: None,
                },
                zoom: 1.0,
                transform_target: None,
            },
        )
        .expect("排列");
        assert_eq!(scene.items[0].x, 100.0, "只读下微调不动");
        let scene = handle_element_delete(&mut state, DeleteRequest { zoom: 1.0 }).expect("删除");
        assert_eq!(scene.items.len(), 1, "只读下删不掉");
        let scene = insert_rectangle(&mut state, 300.0, 300.0);
        assert_eq!(scene.items.len(), 1, "只读下插不进");
        crate::commands::style::handle_text_commit(
            &mut state,
            TextCommitRequest {
                id: id.clone(),
                content: "改字".into(),
                zoom: 1.0,
            },
        )
        .expect("文字提交");
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(
            scene.history.as_ref().unwrap().undo.len(),
            undo_before,
            "只读下撤销不动"
        );
        assert_eq!(scene.items.len(), 1);

        // 2）起不了改图的手势：移动被拒，后续帧与松手都无事
        let scene = handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 120.0,
                y: 120.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("移动手势");
        assert!(scene.gesture_token.is_none(), "只读下移动手势不起");
        let scene = handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 200.0,
                y: 200.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("松手");
        assert_eq!(scene.items[0].x, 100.0);
        // 3）框选照常：起手势、出框、松手选中
        let scene = handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Marquee {
                    nested: None,
                    contains: None,
                },
                x: 50.0,
                y: 50.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("框选手势");
        assert!(scene.gesture_token.is_some(), "只读下框选照常");
        let point = GesturePoint {
            x: 260.0,
            y: 260.0,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: None,
            hide_ruler_guides: None,
        };
        let scene = handle_gesture_update(&mut state, point.clone()).expect("框选帧");
        assert!(scene.marquee.is_some(), "框选矩形画着");
        let scene = handle_gesture_end(&mut state, point).expect("框选松手");
        assert_eq!(
            scene.selection.as_ref().unwrap().ids,
            vec![id.clone()],
            "框选零头选中了那个矩形"
        );
        // 4）显式选择照常
        let scene = handle_selection_set(
            &mut state,
            SelectionSetRequest {
                ids: vec![id.clone()],
                zoom: 1.0,
                nested: None,
            },
        )
        .expect("选中");
        assert_eq!(scene.selection.unwrap().ids, vec![id.clone()]);
        // 5）切页照常
        page_cmd(&mut state, PageAction::Switch { index: 1 });
        assert_eq!(active_page(&state), 1);
        // 整段只读下来文档内容一点没变（页面切换不算内容）
        let after = state.editor.as_ref().unwrap().doc.clone();
        assert_eq!(after.pages[0], before.pages[0], "第一页内容原封不动");

        // 6）关掉只读：恢复可写（切页会把不在当前页的选择集收掉，先重新选中）
        let scene = read_only(&mut state, false);
        assert!(!scene.read_only);
        page_cmd(&mut state, PageAction::Switch { index: 0 });
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                ids: vec![id.clone()],
                zoom: 1.0,
                nested: None,
            },
        )
        .expect("选中");
        handle_arrange(
            &mut state,
            ArrangeRequest {
                action: crate::engine::dto::ArrangeAction::Nudge {
                    dx: 25.0,
                    dy: 0.0,
                    target: None,
                },
                zoom: 1.0,
                transform_target: None,
            },
        )
        .expect("排列");
        assert_eq!(
            state.editor.as_ref().unwrap().doc.pages[0].elements[0]
                .base()
                .x,
            125.0
        );
    }

    #[test]
    fn opening_a_different_document_clears_read_only_and_nav() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        page_cmd(&mut state, PageAction::Add);
        assert!(state
            .editor
            .as_ref()
            .unwrap()
            .nav
            .can_back(&state.editor.as_ref().unwrap().doc));
        read_only(&mut state, true);
        assert!(state.editor.as_ref().unwrap().read_only);
        // 新文档占住编辑器：会话状态重置（恢复可写、导航栈清空）
        let scene = handle_doc_new(&mut state, NewDocRequest::default()).expect("再建");
        assert!(!scene.read_only);
        assert!(!scene.nav_back);
        assert!(!scene.nav_forward);
    }

    #[test]
    fn read_only_also_blocks_page_actions_decoration_sessions_and_slideshow_schemes() {
        use crate::engine::decoration::PageFrame;
        use crate::engine::dto::{PageRequest, SlideshowSaveRequest};
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        page_cmd(&mut state, PageAction::Add);
        page_cmd(&mut state, PageAction::Switch { index: 0 });
        insert_rectangle(&mut state, 100.0, 100.0);
        let snapshot = |state: &EngineState| {
            let editor = state.editor.as_ref().unwrap();
            (
                editor.doc.clone(),
                editor.history.summary().undo.len(),
                editor.history.summary().redo.len(),
            )
        };
        let before = snapshot(&state);
        let nav_before = {
            let scene = read_only(&mut state, true);
            (scene.nav_back, scene.nav_forward)
        };

        // 页面操作：加页 / 复制 / 删页——文档、当前页、撤销栈都不动，也不压导航
        let scene = page_cmd(&mut state, PageAction::Add);
        assert_eq!(scene.doc.active_page, 0, "只读下加页不切页");
        assert_eq!(
            (scene.nav_back, scene.nav_forward),
            nav_before,
            "只读下页面操作不压导航栈"
        );
        page_cmd(&mut state, PageAction::Duplicate { index: 0 });
        page_cmd(&mut state, PageAction::Delete { index: 1 });
        assert_eq!(snapshot(&state), before, "只读下页面操作不动文档、不入栈");
        // 边框 / 水印对话框的会话式提交不经过 commit_change：同样要拦
        crate::commands::arrange::handle_page(
            &mut state,
            PageRequest {
                action: PageAction::SetFrame {
                    frame: Some(PageFrame::default()),
                    session: Some("对话框".into()),
                },
                zoom: 1.0,
            },
        )
        .unwrap();
        assert_eq!(snapshot(&state), before, "会话式提交在只读下不动文档");
        // 放映方案是文档级设置：只读查看里不改
        crate::commands::slideshow::handle_slideshow_save(
            &mut state,
            SlideshowSaveRequest {
                id: None,
                name: "方案".into(),
                pages: vec![0],
                zoom: 1.0,
                regions: None,
            },
        )
        .unwrap();
        assert!(state.editor.as_ref().unwrap().slideshows.is_empty());
        // 撤销 / 重做置灰；切页照常
        let scene = read_only(&mut state, true);
        assert!(!scene.doc.can_undo && !scene.doc.can_redo);
        let scene = page_cmd(&mut state, PageAction::Switch { index: 1 });
        assert_eq!(scene.doc.active_page, 1, "只读下切页照常");
        // 退出只读后撤销按钮回来
        let scene = read_only(&mut state, false);
        assert!(scene.doc.can_undo);
    }
}
