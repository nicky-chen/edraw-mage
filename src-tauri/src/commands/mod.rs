//! Tauri 命令：对引擎处理函数的薄封装。命令本身只做两件事——取状态锁、调处理函数；
//! 任何业务逻辑都写在 `handle_*` 里，让浏览器联调桥（`ipc_bridge`）能复用同一份实现。

pub mod ai;
pub mod arrange;
pub mod attachments;
pub mod canvas;
pub mod comments;
pub mod doc;
pub mod edit;
pub mod element_meta;
pub mod export;
pub mod fill_tiles;
pub mod history;
pub mod image;
pub mod layers;
pub mod mermaid;
pub mod outline;
pub mod path_edit;
pub mod ports;
pub mod project;
pub mod qrcode;
pub mod settings;
pub mod shape_data;
pub mod slideshow;
pub mod style;
pub mod symbol_sheet;
pub mod symbols;
pub mod table;
pub mod templates;
pub mod text_find;
pub mod theme;

#[cfg(test)]
mod doc_admin_tests;
#[cfg(test)]
mod drawing_tests;
#[cfg(test)]
mod group_stage_tests;
#[cfg(test)]
mod protection_tests;

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::commands::doc::background_image_ref;
use crate::engine::dto::{CustomPortDot, DocSummary, LayerSummary, SceneDto, SelectionBox};
use crate::engine::geom::handles::{selection_geometry, Handle};
use crate::engine::geom::resize::ResizeLimits;
use crate::engine::geom::Bounds;
use crate::engine::history_kind::{history_count, HistoryKind};
use crate::engine::model::{Document, Element, ElementBase, Page, ShapeKind};
use crate::engine::ops::{self, apply_elements, ChangeSet, PageChange};
use crate::engine::ports as port_geometry;
use crate::engine::protection::ProtectionAspect;
use crate::engine::render::{presented_base, render_preview};
use crate::engine::text::TextMeasurer;
use crate::error::{AppError, AppResult};
use crate::store::{Editor, EngineState, Gesture};

/// 全部 Tauri 命令名（不含路径前缀），只给测试做交叉核对用：
/// `ipc_bridge` 的测试断言每个命令都有同名路由；`lib.rs` 的集成测试按真实注册表
/// 把每个命令经 IPC 调一遍。
///
/// 新增命令时四处一起改：这里、`lib.rs` 的 `generate_handler!`、`ipc_bridge::routes`、`src/lib/ipc.ts`。
#[cfg(test)]
pub(crate) const COMMAND_NAMES: &[&str] = &[
    "app_info",
    "doc_new",
    "scene_get",
    "element_insert",
    "selection_set",
    "selection_neighbor",
    "hover_guides",
    "scene_hit",
    "eraser_hits",
    "bucket_fill",
    "selection_pick",
    "selection_marquee",
    "selection_by_kind",
    "clipboard_export",
    "clipboard_import",
    "element_delete",
    "gesture_begin",
    "gesture_update",
    "gesture_frame",
    "scene_interaction",
    "gesture_end",
    "gesture_cancel",
    "undo",
    "redo",
    "text_insert",
    "connector_insert",
    "connected_shape_insert",
    "selection_all",
    "arrange",
    "quick_style_catalog",
    "saved_styles",
    "saved_themes",
    "clipboard",
    "element_style_set",
    "text_style_set",
    "text_commit",
    "page",
    "nav_back",
    "nav_forward",
    "set_read_only",
    "view_drill",
    "glue_points_get",
    "doc_restore",
    "doc_list",
    "doc_open",
    "doc_close",
    "doc_set_tags",
    "doc_thumbnail",
    "style_copy",
    "theme_preview",
    "theme_apply",
    "theme_catalog",
    "font_families",
    "view_preferences",
    "app_settings_get",
    "app_settings_set",
    "style_default_set",
    "symbol_catalog",
    "stencil_import",
    "library_edit",
    "symbol_save",
    "symbol_remove",
    "pages_render",
    "slideshow_list",
    "slideshow_save",
    "slideshow_remove",
    "text_find",
    "text_replace",
    "doc_stats",
    "template_catalog",
    "template_insert",
    "scratch_list",
    "scratch_add",
    "scratch_put",
    "scratch_remove",
    "doc_new_from_template",
    "undo_to",
    "redo_to",
    "image_insert",
    "image_replace",
    "image_replace_batch",
    "image_crop",
    "asset_get",
    "vertical_text_render",
    "vector_text_render",
    "asset_upload",
    "screen_capture",
    "image_pick_file",
    "image_read_file",
    "layer_add",
    "layer_set",
    "layer_move_elements",
    "layer_rename",
    "layer_reorder",
    "layer_remove",
    "symbol_sheet",
    "path_edit",
    "ports_edit",
    "native_canvas",
    "export_svg",
    "export_pdf",
    "export_flow_svg",
    "export_dxf",
    "file_save",
    "fill_tile_catalog",
    "project",
    "smart_preview",
    "structure_preview",
    "layout_preview",
    "local_ai",
    "mermaid_parse",
    "mermaid_insert",
    "outline_parse",
    "outline_insert",
    "table_insert",
    "qrcode_encode",
    "element_link_set",
    "element_note_set",
    "element_tooltip_set",
    "element_attachments_set",
    "shape_data_set",
    "doc_comments",
    "link_open",
    "updater_get_state",
    "updater_check",
    "updater_install",
];

/// 取出打开文档的编辑会话（没有文档时报 `not_found`）。
pub(crate) fn editor_of_mut(state: &mut EngineState) -> AppResult<&mut Editor> {
    state
        .editor
        .as_mut()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".to_string()))
}

/// 同一笔编辑需要在提交前按文档字体量取文字。
pub(crate) fn editor_with_fonts(
    state: &mut EngineState,
) -> AppResult<(&mut Editor, &dyn TextMeasurer)> {
    let editor = state
        .editor
        .as_mut()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".to_string()))?;
    Ok((editor, &state.fonts))
}

/// 当前活动页。
pub(crate) fn active_page(editor: &Editor) -> AppResult<&Page> {
    editor
        .doc
        .pages
        .get(editor.doc.active_page)
        .ok_or_else(|| AppError::NotFound("当前页不存在".to_string()))
}

/// 在同一把状态锁下拦住切换页面后才送达的剪贴板和图片请求。
pub(crate) fn check_target(
    state: &mut EngineState,
    target: Option<&(String, String)>,
) -> AppResult<()> {
    if let Some((doc, page)) = target {
        let editor = editor_of_mut(state)?;
        if editor.doc.id != *doc || active_page(editor)?.id != *page {
            return Err(AppError::InvalidInput("目标文档或页面已切换".into()));
        }
    }
    Ok(())
}

/// 当前活动页的可变引用。
pub(crate) fn active_page_mut(editor: &mut Editor) -> AppResult<&mut Page> {
    editor
        .doc
        .pages
        .get_mut(editor.doc.active_page)
        .ok_or_else(|| AppError::NotFound("当前页不存在".to_string()))
}

/// 把一次修改应用到文档并入撤销栈（空修改直接忽略）。非手势的修改到来时先放弃悬着的手势
/// （见 [`edit::abandon_gesture`]）。
///
/// 历史步骤的「种类」与「数量」也在这里统一打上：每一步做了什么（移动、设置填充、组合……）
/// 由变更内容判定（[`HistoryKind::of`]），调用点不用各写一遍。内容看不出语义的少数命令改走
/// [`commit_change_with`] 自己给种类（粘贴与插入同形、对齐与移动同形……）。
pub(crate) fn commit_change(
    editor: &mut Editor,
    change: ChangeSet,
    merge_key: Option<String>,
) -> AppResult<()> {
    commit_change_with(editor, change, merge_key, None)
}

/// 同 [`commit_change`]，种类由调用方给（内容判不出语义时用）；数量仍按变更里涉及的元素算。
pub(crate) fn commit_change_as(
    editor: &mut Editor,
    change: ChangeSet,
    merge_key: Option<String>,
    kind: HistoryKind,
) -> AppResult<()> {
    commit_change_with(editor, change, merge_key, Some(kind))
}

pub(crate) fn commit_change_with(
    editor: &mut Editor,
    change: ChangeSet,
    merge_key: Option<String>,
    kind: Option<HistoryKind>,
) -> AppResult<()> {
    commit_change_record(editor, change, merge_key, kind, false)
}

/// 全部图层都隐藏或锁定时，默认层只是当前层的占位，不能向它写入新图元。
fn ensure_insert_layer(page: &Page) -> AppResult<()> {
    if crate::engine::layers::is_usable(page, page.active_layer.as_deref()) {
        Ok(())
    } else {
        Err(AppError::InvalidInput(
            "没有可编辑的图层，请先显示并解锁图层或新建图层".into(),
        ))
    }
}

/// 新元素落的层不能是「仅本视图隐藏」的：落进去既不渲染也拾取不到，用户看到的是「画了没反应」，
/// 撤销栈却多了一步。是的话顺延到最高的看得见的层（当前层或粘贴的原层被视图隐藏时都会走到这）。
fn settle_inserted_layers(page: &Page, change: &mut ChangeSet) -> AppResult<()> {
    if page.view_hidden_layers.is_empty() {
        return Ok(());
    }
    let hidden = |id: &str| {
        page.view_hidden_layers
            .iter()
            .any(|view| view.as_deref() == Some(id))
    };
    let touches_hidden = change
        .elements
        .iter()
        .filter(|c| c.before.is_none())
        .filter_map(|c| c.after.as_ref())
        .any(|e| e.base().layer_id.as_deref().is_some_and(hidden));
    if !touches_hidden {
        return Ok(());
    }
    let target = crate::engine::layers::fallback_active(page);
    if target.as_deref().is_some_and(hidden) {
        return Err(AppError::InvalidInput(
            "没有可编辑的图层，请先显示并解锁图层或新建图层".to_string(),
        ));
    }
    for element in change
        .elements
        .iter_mut()
        .filter(|c| c.before.is_none())
        .filter_map(|c| c.after.as_mut())
    {
        let base = crate::engine::protection::base_mut(element);
        if base.layer_id.as_deref().is_some_and(hidden) {
            base.layer_id.clone_from(&target);
        }
    }
    Ok(())
}

fn commit_change_record(
    editor: &mut Editor,
    mut change: ChangeSet,
    merge_key: Option<String>,
    kind: Option<HistoryKind>,
    preserve_selection: bool,
) -> AppResult<()> {
    // 只读查看模式：一律空变更，不入栈、不落库
    if editor.read_only {
        return Ok(());
    }
    edit::abandon_gesture(editor);
    if change.is_empty() {
        return Ok(());
    }
    // 改过一下，打开时「跳过了几个坏元素」的提示就不用再挂着了
    editor.doc.repair_notes.clear();
    // 统一拦住插入、粘贴、绘制等逐元素新增。图层操作本身仍须能解锁或显示图层。
    if change
        .elements
        .iter()
        .any(|c| c.before.is_none() && c.after.is_some())
    {
        if let Some(id) = &change.page_id {
            if let Some(page) = editor.doc.pages.iter().find(|p| &p.id == id) {
                ensure_insert_layer(page)?;
                settle_inserted_layers(page, &mut change)?;
            }
        }
    }
    // 钻取视图里画出来 / 插入的元素归进被钻取的组：否则它落在钻取范围之外，既不渲染也拾取不到，
    // 用户以为没插上，退出钻取才冒出来。自带编组的（表格、粘贴进来的组）组不变，改把它们登记成
    // 钻取组的子组（`Page.nested_groups`），连同成员一起算在钻取范围内（见 `register_carried`）
    let drill = editor.drill.clone();
    if let Some(drill) = &drill {
        for inserted in change
            .elements
            .iter_mut()
            .filter(|c| c.before.is_none() && c.after.is_some())
        {
            if let Some(after) = inserted.after.as_mut() {
                let base = crate::engine::protection::base_mut(after);
                if base.group_id.is_none() {
                    base.group_id = Some(drill.clone());
                }
            }
        }
    }
    // 这次修改带进来的编组要在变更折成整页快照之前认出来
    let carried = drill
        .as_deref()
        .map(|drill| carried_groups(&change, drill))
        .unwrap_or_default();
    crate::engine::symbol_sheet::sync_changes(&editor.doc, &mut change);
    // 种类与数量在自动扩展把变更折成整页快照之前算：折过之后就只剩「整页都变了」
    let kind = kind.unwrap_or_else(|| HistoryKind::of(&change));
    // 删除、剪切、清空单元格时，容器成员、连接线和公式目标只修复引用。撤销后选中实际
    // 删除的对象和内容被清空的单元格，重做时再由当前页过滤已不存在的对象。
    let targets = match kind {
        HistoryKind::LayerMove => Some(crate::engine::layers::moved_ids(&change)),
        HistoryKind::Delete | HistoryKind::Cut | HistoryKind::TableClear
            if change.elements.iter().any(|c| c.after.is_some()) =>
        {
            Some(
                change
                    .elements
                    .iter()
                    .filter(|c| match (&c.before, &c.after) {
                        (Some(_), None) => true,
                        (Some(Element::Shape(old)), Some(Element::Shape(new))) => {
                            old.table_cell.is_some() && old.text != new.text
                        }
                        _ => false,
                    })
                    .map(|c| c.id.clone())
                    .collect(),
            )
        }
        _ => None,
    };
    // 重映射端口会同时改写连接线，换形数量只统计换掉的图形。
    let count = if kind == HistoryKind::ArrangeReplaceShape {
        change
            .elements
            .iter()
            .filter(|c| matches!(c.after, Some(Element::Shape(_))) && c.before != c.after)
            .count() as u32
    } else if let Some(ids) = &targets {
        ids.len() as u32
    } else {
        history_count(&change)
    };
    // 布局容器：子项排布开着的容器，成员增减、挪动、改大小之后按排布重排，并进同一步修改
    if change.pages.is_empty() {
        let page = active_page(editor)?;
        if crate::engine::containers::has_child_layout(page) {
            let mut updated = page.clone();
            apply_elements(&mut updated.elements, &change.elements);
            if crate::engine::containers::reflow(&mut updated) {
                change = ops::diff_elements(&page.id, &page.elements, &updated.elements);
            }
        }
    }
    if change.pages.is_empty() && change.elements.iter().any(|c|[c.before.as_ref(),c.after.as_ref()].into_iter().flatten().any(|e|matches!(e,Element::Shape(s) if s.part.as_ref().is_some_and(|p|matches!(p.role,crate::engine::diagram_parts::PartRole::Column|crate::engine::diagram_parts::PartRole::Card))))) {
        let page=active_page(editor)?;
        let mut updated=page.clone();
        apply_elements(&mut updated.elements,&change.elements);
        if crate::engine::diagram_parts::sync_status(&mut updated){
            change=ops::diff_elements(&page.id,&page.elements,&updated.elements);
        }
    }
    // 删掉元素之后，折叠记录、动画分步与钻取子组登记里悬空的条目一并清掉，与这次删除折成整页快照
    // （撤销时它们跟着回来）。页面上没有这些数据、或清完没变，就仍是逐元素的修改
    if change.pages.is_empty()
        && change.elements.iter().any(|c| c.after.is_none())
        && change
            .page_id
            .as_deref()
            .and_then(|id| editor.doc.pages.iter().find(|page| page.id == id))
            .is_some_and(|page| {
                !(page.collapsed_groups.is_empty()
                    && page.steps.is_empty()
                    && page.nested_groups.is_empty())
            })
    {
        let page = change
            .page_id
            .as_deref()
            .and_then(|id| editor.doc.pages.iter().find(|page| page.id == id))
            .expect("上面已经找到这一页");
        if let Some(folded) = pruned_page(&editor.doc, page, &change.elements)? {
            change = folded;
        }
    }
    // 在自动扩展折成整页快照前识别单独新建的空文本框。粘贴、再制等保留自己的语义。
    let draft = match change.elements.as_slice() {
        [insert]
            if kind == HistoryKind::Insert
                && insert.before.is_none()
                && matches!(&insert.after, Some(Element::Text(text)) if text.text.content.is_empty()) =>
        {
            Some(insert.id.clone())
        }
        _ => None,
    };
    let expanded_ids = auto_expand(&editor.doc, &mut change);
    if !carried.is_empty() {
        register_carried(editor, &mut change, &carried)?;
    }
    change.apply(&mut editor.doc)?;
    if let Some(id) = draft {
        editor.history.commit_text_draft(change, id);
    } else if preserve_selection
        || matches!(
            kind,
            HistoryKind::ArrangeAlign
                | HistoryKind::ArrangeDistribute
                | HistoryKind::ArrangeReplaceShape
        )
    {
        editor
            .history
            .commit_arrangement(change, merge_key, kind, count, &editor.selection);
    } else if let Some(ids) = targets.or(expanded_ids) {
        editor
            .history
            .commit_arrangement(change, merge_key, kind, count, &ids);
    } else {
        editor.history.commit_as(change, merge_key, kind, count);
    }
    sync_view_hidden(editor);
    Ok(())
}

/// 这次修改里新带上某个组的元素所在的组（按出现次序去重）：插入时自带的组（表格、粘贴进来的组），
/// 或改了组归属之后的新组（钻取里组合出来的）。`drill` 自己、原本就在这个组里的元素不算。
fn carried_groups(change: &ChangeSet, drill: &str) -> Vec<String> {
    let mut carried: Vec<String> = Vec::new();
    for change in &change.elements {
        let Some(after) = change.after.as_ref() else {
            continue;
        };
        let Some(group) = after
            .base()
            .group_id
            .as_deref()
            .filter(|group| *group != drill)
        else {
            continue;
        };
        let already = change
            .before
            .as_ref()
            .and_then(|before| before.base().group_id.as_deref())
            == Some(group);
        if !already && !carried.iter().any(|known| known == group) {
            carried.push(group.to_string());
        }
    }
    carried
}

/// 把逐元素的修改应用到页面副本上，清掉折叠记录 / 动画分步 / 钻取子组登记里悬空的条目。
/// 清完页面级的数据变了才折成整页快照（`Some`）；没变返回 `None`，调用方保留逐元素的修改。
fn pruned_page(
    doc: &Document,
    page: &Page,
    elements: &[ops::ElementChange],
) -> AppResult<Option<ChangeSet>> {
    let mut after = page.clone();
    apply_elements(&mut after.elements, elements);
    crate::engine::groups::prune(&mut after);
    crate::engine::groups::prune_steps(&mut after);
    let same = after.collapsed_groups == page.collapsed_groups
        && after.steps == page.steps
        && after.nested_groups == page.nested_groups;
    (!same).then(|| ops::update_page(doc, after)).transpose()
}

/// 钻取时把这次修改带进来的编组登记成钻取组的子组。已经折成整页快照的补进当前页快照的后像；
/// 还是逐元素修改的，按 [`prune_page_groups`] 的做法应用到页面副本上再折成整页快照。种类与
/// 数量在它之前已经算好，折过也不受影响。
fn register_carried(editor: &Editor, change: &mut ChangeSet, carried: &[String]) -> AppResult<()> {
    let Some(drill) = editor.drill.as_deref() else {
        return Ok(());
    };
    if !change.pages.is_empty() {
        let active = editor
            .doc
            .pages
            .get(editor.doc.active_page)
            .map(|page| page.id.as_str());
        let snapshot = change
            .pages
            .iter_mut()
            .rev()
            .find(|change| Some(change.id.as_str()) == active);
        if let Some(after) = snapshot.and_then(|change| change.after.as_mut()) {
            for group in carried {
                crate::engine::groups::register_nested(after, group, drill);
            }
        }
        return Ok(());
    }
    let page = active_page(editor)?;
    let mut after = page.clone();
    apply_elements(&mut after.elements, &change.elements);
    let mut added = false;
    for group in carried {
        added |= crate::engine::groups::register_nested(&mut after, group, drill);
    }
    if added {
        *change = ops::update_page(&editor.doc, after)?;
    }
    Ok(())
}

/// 组 / 解组之后若把某个折叠组拆没了，连同折叠记录一起写成整页快照（撤销后折叠状态也回来）；
/// 同一处也清掉悬空的动画分步与钻取子组登记。钻取里解组子组时成员归进被钻取的组（否则它们
/// 落在钻取范围之外，看起来像没了）；钻取里组合出的新组登记成钻取子组。页面级的数据没变时
/// 保留逐元素的修改。
pub(crate) fn prune_page_groups(
    editor: &Editor,
    page: &Page,
    mut change: ChangeSet,
) -> AppResult<ChangeSet> {
    if change.elements.is_empty() {
        return Ok(change);
    }
    let drill = editor.drill.as_deref();
    // 钻取里解组：解组前登记在被钻取的组名下的子组，成员出来后归进被钻取的组（只是换了组的成员
    // ——比如被并进别的新组——不动，新组另有登记）
    let nested: HashSet<&str> = drill
        .map(|drill| {
            page.nested_groups
                .iter()
                .filter(|entry| entry.parent == drill)
                .map(|entry| entry.group.as_str())
                .collect()
        })
        .unwrap_or_default();
    let released = |change: &ops::ElementChange| {
        change
            .before
            .as_ref()
            .and_then(|before| before.base().group_id.as_deref())
            .is_some_and(|group| nested.contains(group))
            && change
                .after
                .as_ref()
                .is_some_and(|after| after.base().group_id.is_none())
    };
    if let Some(drill) = drill {
        for change in change.elements.iter_mut().filter(|c| c.after.is_some()) {
            if released(change) {
                if let Some(after) = change.after.as_mut() {
                    ops::set_group(after, Some(drill.to_string()));
                }
            }
        }
    }
    let mut after = page.clone();
    apply_elements(&mut after.elements, &change.elements);
    if let Some(drill) = drill {
        for group in carried_groups(&change, drill) {
            crate::engine::groups::register_nested(&mut after, &group, drill);
        }
    }
    crate::engine::groups::prune(&mut after);
    crate::engine::groups::prune_steps(&mut after);
    let same = after.collapsed_groups == page.collapsed_groups
        && after.steps == page.steps
        && after.nested_groups == page.nested_groups;
    if same {
        Ok(change)
    } else {
        ops::update_page(&editor.doc, after)
    }
}

/// 把会话级的「仅本视图隐藏」同步到每页的临时字段。页面上的快照（历史条目的前后页、
/// 撤销 / 重做换回来的页）可能带着更早的集合，所以每次提交与历史步骤之后都要对一遍。
pub(crate) fn sync_view_hidden(editor: &mut Editor) {
    let hidden = editor.view_hidden_layers.clone();
    let active = editor.doc.active_page;
    let mut drill = editor.drill.clone();
    if let Some(group) = &drill {
        let present = editor
            .doc
            .pages
            .get(active)
            .is_some_and(|page| crate::engine::groups::exists(page, group));
        if !present {
            editor.drill = None;
            drill = None;
        }
    }
    for (index, page) in editor.doc.pages.iter_mut().enumerate() {
        if page.view_hidden_layers != hidden {
            page.view_hidden_layers = hidden.clone();
        }
        let want = (index == active).then(|| drill.clone()).flatten();
        if page.view_drill != want {
            page.view_drill = want;
        }
    }
}

/// 与 [`commit_change`] 相同，另外连带一步文档级修改——文档记住的主题（套用主题时用）：
/// 页面颜色与文档记的主题合成一步撤销。页面上什么都没变（空页套主题）时只要主题变了也入栈。
pub(crate) fn commit_change_with_theme(
    editor: &mut Editor,
    mut change: ChangeSet,
    theme: crate::engine::history::ThemeChange,
) -> AppResult<()> {
    // 只读查看模式：套主题也拦下
    if editor.read_only {
        return Ok(());
    }
    edit::abandon_gesture(editor);
    if !(change.is_empty() || change.is_noop()) {
        crate::engine::symbol_sheet::sync_changes(&editor.doc, &mut change);
        auto_expand(&editor.doc, &mut change);
        change.apply(&mut editor.doc)?;
    }
    editor
        .history
        .commit_with_theme(&mut editor.doc, change, None, Some(theme));
    sync_view_hidden(editor);
    Ok(())
}

/// 同 [`commit_change`]（`kind` 给了就按它归类），另外连带一步文档级修改——页面分节列表
/// （[`crate::engine::history::SectionsChange`]）：页面的归属与分节列表合成一步撤销；页面上
/// 什么都没变、只改了分节列表（重命名分节）也入栈。
pub(crate) fn commit_change_with_sections(
    editor: &mut Editor,
    mut change: ChangeSet,
    sections: Option<crate::engine::history::SectionsChange>,
    kind: Option<HistoryKind>,
) -> AppResult<()> {
    // 只读查看模式：分节操作也拦下
    if editor.read_only {
        return Ok(());
    }
    edit::abandon_gesture(editor);
    let changed_sections = sections
        .as_ref()
        .is_some_and(|sections| sections.before != sections.after);
    if change.is_empty() && !changed_sections {
        return Ok(());
    }
    if !(change.is_empty() || change.is_noop()) {
        crate::engine::symbol_sheet::sync_changes(&editor.doc, &mut change);
        auto_expand(&editor.doc, &mut change);
        change.apply(&mut editor.doc)?;
    }
    editor.history.commit_with_doc(
        &mut editor.doc,
        change,
        None,
        kind,
        sections.map(crate::engine::history::DocChange::sections),
        None,
    );
    sync_view_hidden(editor);
    Ok(())
}

/// 预览和落库都应在自动扩展之前按新位置重算自动端口与平行线。
fn apply_routed_elements(page: &mut Page, change: &ChangeSet) -> bool {
    apply_elements(&mut page.elements, &change.elements);
    crate::engine::flow_routing::settle(page, change)
}

/// 自动扩展：这次修改所在的页面开了「自动扩展」、且修改后内容伸出了页面时，把页面撑大并
/// 把内容挪回页面里。并进同一步修改——撤销这一步，页面尺寸和内容位置一起回去。
/// 折成快照后仍需知道本步操作了哪些对象；由扩页整体平移、自动换端口牵动的邻居不入选。
fn auto_expand(doc: &Document, change: &mut ChangeSet) -> Option<Vec<String>> {
    let page_id = change.page_id.clone()?;
    let index = doc.pages.iter().position(|page| page.id == page_id)?;
    let mut after = doc.pages[index].clone();
    let routed = apply_routed_elements(&mut after, change);
    let Some(expanded) = ops::expand_page_to_content(&after) else {
        if routed {
            change.elements =
                ops::diff_elements(&page_id, &doc.pages[index].elements, &after.elements).elements;
        }
        return None;
    };
    let ids = change
        .elements
        .iter()
        .map(|element| element.id.clone())
        .collect();
    // 页面快照里已经是修改后的内容（必要时还整体挪了位），逐元素的修改不再重放一遍
    change.elements.clear();
    change.pages.push(PageChange {
        id: page_id,
        before: Some(doc.pages[index].clone()),
        after: Some(expanded),
        before_index: Some(index),
        after_index: Some(index),
    });
    Some(ids)
}

/// 提交后自动保存：整份文档落库（页面整组替换），保存成功清掉脏标记。
pub(crate) fn commit_autosave(state: &mut EngineState) -> AppResult<()> {
    let editor = state
        .editor
        .as_mut()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".to_string()))?;
    // 只读查看下文档没动过就不落库：落库会把一份没编辑过的文档标成「已编辑」、刷新修改时间
    if editor.read_only && !editor.dirty {
        return Ok(());
    }
    editor.scene_base.get_mut().take();
    editor.dirty = true;
    if !matches!(
        editor.history.revision,
        Some(crate::engine::history::Revision::Elements(_, _))
    ) {
        editor.numbers.update(&mut editor.doc);
    }
    let doc = &editor.doc;
    state
        .db
        .save_revision(doc, editor.history.revision.as_ref())?;
    editor.history.revision = None;
    editor.dirty = false;
    Ok(())
}

/// 把选择集扩展成整组：选中组里任何一个成员等于选中整组。结果按页面顺序（绘制顺序），
/// 没有成组的元素原样保留。
pub(crate) fn expand_groups(page: &Page, ids: &[String]) -> Vec<String> {
    expand_groups_where(page, ids, |element| {
        !crate::engine::layers::is_hidden(page, element) && !element.base().protection.select
    })
}

/// 范围和批量选择跳过锁定对象。直接点选仍允许选中锁定对象以便解锁。
fn expand_bulk_selection(page: &Page, ids: &[String]) -> Vec<String> {
    expand_groups_where(page, ids, |element| {
        !crate::engine::layers::is_hidden(page, element)
            && !crate::engine::layers::is_locked(page, element)
            && !element.base().protection.select
    })
}

fn expand_groups_where(
    page: &Page,
    ids: &[String],
    include: impl Fn(&Element) -> bool,
) -> Vec<String> {
    let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let groups: HashSet<&str> = page
        .elements
        .iter()
        .filter(|element| wanted.contains(element.base().id.as_str()))
        .filter_map(|element| element.base().group_id.as_deref())
        .collect();
    page.elements
        .iter()
        .filter(|element| {
            let base = element.base();
            wanted.contains(base.id.as_str())
                || base
                    .group_id
                    .as_deref()
                    .is_some_and(|group| groups.contains(group))
        })
        .filter(|element| include(element))
        .map(|element| element.base().id.clone())
        .collect()
}

/// 显示胶点、开始拉线和吸附新端点共用同一条件。已有绑定仍由端口表解析。
fn accepts_new_connection(page: &Page, element: &Element) -> bool {
    !matches!(element, Element::Connector(_))
        && crate::engine::layers::allows_edit(page, element)
        && !element.base().protects(ProtectionAspect::Connect)
}

fn connection_points(page: &Page, element: &Element) -> Vec<crate::engine::geom::Point> {
    if !accepts_new_connection(page, element) {
        return Vec::new();
    }
    let table = match element {
        Element::Shape(shape) => port_geometry::PortTable::of(shape),
        _ => port_geometry::PortTable::from(ShapeKind::Rectangle),
    };
    port_geometry::glue_points(element.base(), table)
}

/// 唯一选中元素的胶点或拐点。「阻止连接」不影响已有连线的拐点编辑。
fn focus_decorations(
    page: &Page,
    selected: &[&Element],
) -> (
    Vec<crate::engine::geom::Point>,
    Vec<crate::engine::geom::Point>,
) {
    let [element] = selected else {
        return (Vec::new(), Vec::new());
    };
    let Element::Connector(connector) = element else {
        return (connection_points(page, element), Vec::new());
    };
    let points = if crate::engine::layers::is_locked(page, element) {
        Vec::new()
    } else if connector.connector == crate::engine::model::ConnectorKind::Freehand {
        connector.samples.clone()
    } else {
        connector.waypoints.clone()
    };
    (Vec::new(), points)
}

/// 只有需要文档时间的日期字段才读库，一批页面共用同一时间点。
pub(super) fn field_context(
    state: &EngineState,
    doc: &Document,
) -> AppResult<crate::engine::page_fields::FieldContext> {
    use crate::engine::page_fields::{FieldContext, PageDateSource};
    let mut ctx = FieldContext {
        count: doc.pages.len(),
        index: doc.active_page,
        title: doc.title.clone(),
        ..FieldContext::default()
    };
    if doc.pages.iter().any(|p| {
        matches!(
            p.fields.as_ref().and_then(|f| f.date),
            Some(PageDateSource::Created | PageDateSource::Edited)
        )
    }) {
        let (created, edited) = state.db.document_times(&doc.id)?;
        ctx.created = created.max(0) as u64 / 1000;
        ctx.edited = edited.max(0) as u64 / 1000;
    }
    Ok(ctx)
}

/// 场景快照：所有编辑命令的统一返回值。前端拿它整页重画（渲染项按元素 id 做 key，
/// DOM 更新交给 React diff）。
pub(crate) fn scene_snapshot(state: &EngineState, zoom: f64) -> AppResult<SceneDto> {
    let editor = state
        .editor
        .as_ref()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".to_string()))?;
    let page = active_page(editor)?;
    let context = field_context(state, &editor.doc)?;
    let env = crate::engine::placeholders::TextEnv::of(page, &context);
    let items = render_preview(
        page,
        &state.fonts,
        editor.render_plan.as_ref(),
        editor.history.gesture_snapshot(),
        &env,
    );
    editor
        .graph
        .replace(crate::engine::scene::SceneGraph::build(page, &items));

    let content_bounds = crate::engine::render::content_extent(&items, None);
    let baseline = (items.len() > 200 && editor.gesture.is_none())
        .then(|| crate::engine::render::SceneBase::new(&items, content_bounds));
    let scene_key = baseline.as_ref().map(|b| b.key.clone());
    editor.scene_base.replace(baseline);
    let frame = scene_frame(editor, page, zoom, items, content_bounds)?;
    let pages = editor
        .doc
        .pages
        .iter()
        .enumerate()
        .map(|(index, page)| page_summary(page, index, &state.fonts, &context))
        .collect();

    let workspace = editor
        .doc
        .template
        .as_deref()
        .and_then(crate::engine::templates::workspace);
    Ok(SceneDto {
        outline: workspace
            .as_ref()
            .and_then(|ws| crate::engine::tree::outline(page, ws)),
        doc: DocSummary {
            id: editor.doc.id.clone(),
            title: editor.doc.title.clone(),
            page_count: editor.doc.pages.len() as u32,
            active_page: editor.doc.active_page as u32,
            // 只读查看时撤销 / 重做都不可用（增量通道也一样拦），按钮照它置灰
            can_undo: !editor.read_only && editor.history.can_undo(),
            can_redo: !editor.read_only && editor.history.can_redo(),
            dirty: editor.dirty,
            can_paste: !editor.clipboard.is_empty(),
            // 文档记住的当前主题：主题画廊照它标出「当前」，撤销套用时跟着回去
            theme: editor.doc.theme.clone(),
            workspace,
        },
        page: page_summary(page, editor.doc.active_page, &state.fonts, &context),
        // 未启用时仍能展开日期样式查看示例。手势帧不为禁用的预览构造列表。
        date_labels: {
            let source = page.fields.as_ref().and_then(|fields| fields.date);
            (source.is_some() || editor.gesture.is_none()).then(|| context.date_labels(source))
        },
        items: frame.items,
        selection: frame.selection,
        marquee: frame.marquee,
        lasso: frame.lasso,
        guides: frame.guides,
        pages,
        glue_points: frame.glue_points,
        waypoints: frame.waypoints,
        gesture_token: editor.gesture.as_ref().map(|_| frame.token),
        scene_key,
        instances: None,
        // 新文字的默认样式取应用设置（「选项」里的默认文字）
        text_defaults: state.settings.text.text_style(),
        connector_defaults: Some(state.settings.connector.clone()),
        content_bounds: frame.content_bounds,
        paper_preview: frame.paper_preview,
        // 撤销 / 重做下拉要的步骤清单：只是历史条目上的种类与数量，不碰快照
        history: Some(editor.history.summary()),
        // 页面上全部图形的自定义连接点：连接点工具照它画标记
        custom_ports: frame.custom_ports,
        // 自定义放映方案随场景下发：页面增删之后，方案里的页面下标总是当下有效的
        slideshows: crate::engine::slideshow::summaries(&editor.doc, &editor.slideshows),
        // 打开时的恢复记录：界面提示一次，第一次修改之后就清掉
        repair_report: (!editor.doc.repair_notes.is_empty())
            .then(|| editor.doc.repair_notes.clone()),
        nav_back: editor.nav.can_back(&editor.doc),
        nav_forward: editor.nav.can_forward(&editor.doc),
        read_only: editor.read_only,
        sections: editor.doc.sections.clone(),
        drill: editor.drill.clone(),
    })
}

/// 全量快照和手势更新共用选择、吸附和控制点计算。
fn scene_frame(
    editor: &Editor,
    page: &Page,
    zoom: f64,
    items: Vec<crate::engine::render::RenderItem>,
    content_bounds: Option<Bounds>,
) -> AppResult<crate::engine::dto::GestureFrame> {
    // 选择集里只有当前页上有的、看得见的元素才算数：别的页的 id（切页时没收干净的现场）画不出
    // 选中框，也不能让它把每一条命令都带失败；藏着的层里的元素不画选中框
    let graph = editor.graph.borrow();
    let independent = graph.independent(page);
    let flat = graph.flat(page);
    let selected: Vec<_> = if flat {
        let mut slots: Vec<_> = editor
            .selection
            .iter()
            .filter_map(|id| graph.get(id).map(|e| e.0))
            .collect();
        slots.sort_unstable();
        slots.dedup();
        slots.into_iter().map(|i| &page.elements[i]).collect()
    } else {
        let ids: HashSet<_> = editor.selection.iter().collect();
        page.elements
            .iter()
            .filter(|element| {
                ids.contains(&element.base().id) && !crate::engine::layers::is_hidden(page, element)
            })
            .collect()
    };
    // 选区里的折叠组按占位框算（与画出来的同一个框），每组合成一个矩形参与选中框，成员本身不逐个参与
    let mut bases: Vec<ElementBase> = Vec::with_capacity(selected.len());
    let mut collapsed: HashSet<&str> = HashSet::new();
    for element in &selected {
        match element
            .base()
            .group_id
            .as_deref()
            .filter(|group| crate::engine::groups::is_collapsed(page, group))
        {
            Some(group) => {
                if collapsed.insert(group) {
                    bases.extend(
                        crate::engine::groups::placeholder_bounds(page, group)
                            .map(crate::engine::groups::placeholder_base),
                    );
                }
            }
            None => bases.push(presented_base(page, element)),
        }
    }
    let mut selection = if selected.is_empty() || bases.is_empty() {
        None
    } else {
        let bases = &bases;
        let mut geometry = selection_geometry(bases, zoom)
            .ok_or_else(|| AppError::InvalidInput("空选区不应有选中框".to_string()))?;
        let movable: Vec<Element> = selected
            .iter()
            .copied()
            .filter(|element| !crate::engine::layers::is_locked(page, element))
            .cloned()
            .collect();
        let partial_grid = crate::engine::table::partial_grid(page, selected.iter().copied());
        // 手柄可用性与实际手势共用约束。表格倍率只影响最小尺寸，起拖时再读取。
        let limits = ResizeLimits::for_selection(&movable, bases.len() > 1, [0.; 2]);
        let collapsed_selection = selected
            .iter()
            .any(|element| crate::engine::groups::collapsed_member(page, element));
        let resizable = !partial_grid && !collapsed_selection && limits.is_some();
        if !resizable {
            geometry.handles.clear();
        } else if let Some(limits) = limits {
            let [lock_w, lock_h] = limits.locked;
            geometry.handles.retain(|handle| match handle.handle {
                Handle::N | Handle::S => !lock_h,
                Handle::E | Handle::W => !lock_w,
                _ => !lock_w && !lock_h,
            });
        }
        // 旋转手柄：选区里没有一个单元转得了时不画（整组操作的口径，与排列、旋转手势一致：
        // 组里任一成员锁了旋转，整组都算转不了）
        let rotatable = !partial_grid
            && !collapsed_selection
            && ops::rotation_members(
                &movable,
                selected.iter().any(|e| !matches!(e, Element::Connector(_))),
            )
            .next()
            .is_some();
        let (can_raise, can_lower) = if flat && selected.len() == 1 {
            let slot = graph.get(&selected[0].base().id).unwrap().0;
            (slot + 1 < page.elements.len(), slot > 0)
        } else {
            ops::reorder_limits(page, &selected)
        };
        let (horizontal_gap, vertical_gap, arrange_count) = ops::selection_gaps(page, bases);
        let (bound_ends, bend_handle) = match selected.as_slice() {
            [Element::Connector(line)] => {
                use crate::engine::model::{ConnectorKind, Endpoint};
                use crate::engine::{render, routing};
                let bound =
                    [&line.start, &line.end].map(|end| matches!(end, Endpoint::Port { .. }));
                let handle = if editor.gesture.is_none()
                    && !crate::engine::layers::is_locked(page, selected[0])
                    && !matches!(
                        line.connector,
                        ConnectorKind::Freehand | ConnectorKind::Bezier | ConnectorKind::Orthogonal
                    ) {
                    let route = routing::flatten(&render::route_of(page, line), 24);
                    routing::polyline_midpoint(&route)
                        .map(|(p, _)| p)
                        .filter(|p| {
                            route
                                .first()
                                .into_iter()
                                .chain(route.last())
                                .chain(&line.waypoints)
                                .all(|q| (p.x - q.x).hypot(p.y - q.y) * zoom > 12.)
                        })
                } else {
                    None
                };
                (Some(bound), handle)
            }
            _ => (None, None),
        };
        let (parallel_count, can_reset_route) = if editor.gesture.is_none() {
            crate::engine::routing::parallel::options(page, &selected)
        } else {
            (None, None)
        };
        let (bound_members, can_detach) = if editor.gesture.is_none() {
            crate::engine::containers::options(page, &selected)
        } else {
            (None, None)
        };
        let auto_members = if bound_members.is_some()
            && !crate::engine::containers::lane_workspace(editor.doc.template.as_deref())
        {
            Some(crate::engine::containers::automatic(page, selected[0]))
        } else {
            None
        };
        // 选中的是布局容器时带它的子项排布，右键菜单照它打勾
        let child_layout = if bound_members.is_some() {
            match selected[0] {
                Element::Shape(s) => s.child_layout.as_deref().copied(),
                _ => None,
            }
        } else {
            None
        };
        let container_hints = match &editor.gesture {
            Some(Gesture::Move {
                containers: Some(drop),
                ..
            }) => drop.hints(page),
            _ => None,
        };
        let reference = arrange::arrange_reference(editor, &movable);
        let mut locked_layers: Vec<_> = selected
            .iter()
            .filter(|e| crate::engine::layers::layer_locked(page, e.base().layer_id.as_deref()))
            .map(|e| crate::engine::layers::layer_of(page, e).map(|l| l.id.clone()))
            .collect();
        locked_layers.dedup();
        Some(SelectionBox {
            container_locks: if editor.gesture.is_none() {
                crate::engine::containers::inherited_locks(page, &movable)
            } else {
                None
            },
            move_pointer: match &editor.gesture {
                Some(Gesture::Move {
                    preview_pointer, ..
                }) => *preview_pointer,
                _ => None,
            },
            layer_targets: editor
                .gesture
                .is_none()
                .then(|| crate::engine::layers::move_targets(page, &selected)),
            locked_layers: (!locked_layers.is_empty()).then_some(locked_layers),
            arrange_count,
            arrange_reference: reference.map(|e| e.base().id.clone()),
            can_replace_shape: match selected.as_slice() {
                [e] => Some(arrange::can_replace_shape(page, e)),
                _ => None,
            },
            arrange_center: if editor.gesture.is_none()
                && selected.iter().any(|e| e.base().group_id.is_some())
            {
                let ids: HashSet<_> = arrange::expanded_selection(page, editor)
                    .into_iter()
                    .collect();
                let expanded: Vec<_> = page
                    .elements
                    .iter()
                    .filter(|e| {
                        ids.contains(&e.base().id) && !crate::engine::layers::is_locked(page, e)
                    })
                    .cloned()
                    .collect();
                ops::position_center(page, &expanded, None)
            } else if reference.is_some() || (editor.gesture.is_none() && selected.len() > 1) {
                ops::position_center(page, &movable, reference)
            } else {
                None
            },
            match_symbol: match selected.as_slice() {
                [element]
                    if editor.gesture.is_none() && arrange::can_match_symbol(page, element) =>
                {
                    Some(element.base().id.clone())
                }
                _ => None,
            },
            mermaid_source: if editor.gesture.is_none() {
                crate::engine::mermaid::selected_source(page, &selected)
            } else {
                None
            },
            // 「按选区局部改图」能不能用：引擎一个判定，右键菜单与功能区只读它（不在代码图里 / 不支持不带）
            local_edit: if editor.gesture.is_none() {
                match crate::engine::mermaid::local_edit(page, &editor.selection) {
                    crate::engine::mermaid::LocalEdit::Yes => Some(true),
                    crate::engine::mermaid::LocalEdit::No
                        if selected.iter().any(|e| e.base().mermaid.is_some()) =>
                    {
                        Some(false)
                    }
                    _ => None,
                }
            } else {
                None
            },
            can_remove: Some(crate::engine::table::has_removal_target(
                page,
                &selected,
                &editor.selection,
            )),
            table_metrics: crate::engine::table::metrics(page, &selected),
            group_actions: Some(if selected.iter().any(|e| e.base().group_id.is_some()) {
                let targets = arrange::group_targets(page, &selected);
                (targets.group, targets.ungroup)
            } else {
                (
                    selected
                        .iter()
                        .filter(|e| !crate::engine::layers::is_locked(page, e))
                        .take(2)
                        .count()
                        == 2,
                    false,
                )
            }),
            auto_members,
            child_layout,
            container_hints,
            bound_members,
            can_detach,
            parallel_count,
            can_reset_route,
            bound_ends,
            bend_handle,
            link_handles: None,
            fold_handles: match selected.as_slice() {
                [element] if !independent && editor.gesture.is_none() => {
                    crate::engine::tree::fold_handles(page, element, zoom)
                }
                _ => None,
            },
            can_boolean: Some(crate::engine::boolean::eligible(page, &selected)),
            smart: crate::engine::smart_shape::selection(page, &selected),
            timeline: crate::engine::timeline::selection(page, &selected),
            tier: crate::engine::diagram_parts::tier_selection(page, &selected),
            members: if editor.gesture.is_none() && selected.len() == 1 {
                let workspace = editor
                    .doc
                    .template
                    .as_deref()
                    .and_then(crate::engine::templates::workspace);
                let category = workspace.as_ref().map(|w| w.category.as_str());
                // 普通流程图也可以从图库添加独立容器。只有泳道及 BPMN 工作区由泳道工具接管。
                let lanes = workspace.as_ref().is_some_and(|w| {
                    w.category == "flowchart"
                        && matches!(w.subcategory.as_str(), "swimlane" | "bpmn")
                });
                let standalone = matches!(selected[0],Element::Shape(s)
                    if s.shape==crate::engine::model::ShapeKind::Container
                        && s.vertical_lane.is_none() && s.stencil.is_none() && s.outline.is_none()
                        && !lanes);
                if standalone || matches!(category, Some("architecture" | "network")) {
                    crate::engine::diagram_parts::enclosed(page, &selected)
                } else {
                    None
                }
            } else {
                None
            },
            structure: crate::engine::structure::info(
                page,
                &selected,
                editor.gesture.is_some(),
                editor
                    .doc
                    .template
                    .as_deref()
                    .and_then(crate::engine::templates::workspace)
                    .as_ref()
                    .map_or("", |ws| &ws.category),
            ),
            branch_members: match selected.as_slice() {
                [Element::Shape(shape)]
                    if editor.gesture.is_none()
                        && !independent
                        && editor
                            .doc
                            .template
                            .as_deref()
                            .and_then(crate::engine::templates::workspace)
                            .is_some_and(|w| matches!(w.category.as_str(), "mindmap" | "org")) =>
                {
                    let tree = crate::engine::tree::Tree::of(page, false);
                    let branch =
                        tree.related(&shape.base.id, crate::engine::tree::TreeScope::Branch);
                    (branch.len() > 1).then(|| {
                        page.elements
                            .iter()
                            .filter(|e| branch.contains(e.base().id.as_str()))
                            .map(|e| e.base().id.clone())
                            .collect()
                    })
                }
                _ => None,
            },
            cause_preview: crate::engine::diagram_parts::cause_preview(page, &selected),
            board_pair: crate::engine::diagram_parts::board_pair(&selected),
            board_target: if matches!(editor.gesture, Some(Gesture::Move { .. })) {
                crate::engine::diagram_parts::board_target(page, &selected)
            } else {
                None
            },
            related_lines: match selected.as_slice() {
                [Element::Shape(shape)]
                    if !independent
                        && matches!(editor.gesture, None | Some(Gesture::Move { .. })) =>
                {
                    crate::engine::tree::related_lines(page, &shape.base.id)
                }
                _ => None,
            },
            can_raise: Some(can_raise),
            can_lower: Some(can_lower),
            horizontal_gap,
            vertical_gap,
            ids: selected
                .iter()
                .map(|element| element.base().id.clone())
                .collect(),
            geometry,
            resizable,
            // 全部锁定：剪切 / 删除 / 排列都动不了；有成组的元素：「取消组合」才有用
            all_locked: selected
                .iter()
                .all(|element| crate::engine::layers::is_locked(page, element)),
            grouped: selected
                .iter()
                .any(|element| element.base().group_id.is_some()),
            rotatable,
        })
    };
    drop(graph);
    let marquee = match &editor.gesture {
        Some(Gesture::Marquee {
            start,
            current,
            lasso: None,
            ..
        }) => Some(Bounds::from_points([*start, *current]).expect("两个点总能构成包围盒")),
        _ => None,
    };
    // 连接线手势期间：吸附目标元素的胶点（前端画 ✕ 标记）优先于选中元素的装饰
    let (mut glue_points, waypoints) = focus_decorations(page, &selected);
    if matches!(
        editor.gesture,
        Some(Gesture::Connect { .. } | Gesture::Endpoint { .. })
    ) {
        glue_points = editor.snap_glue.clone();
    } else if let (Some(selection), [source]) = (&mut selection, selected.as_slice()) {
        if !glue_points.is_empty() {
            selection.link_handles = Some(port_geometry::link_handles(
                source.base(),
                &glue_points,
                zoom,
            ));
        }
    }

    {
        let mut graph = editor.graph.borrow_mut();
        graph.corners = selection.as_ref().map(|s| s.geometry.corners);
        graph.marquee = marquee;
    }
    let paper_preview = match (&editor.gesture, &selection) {
        (None | Some(Gesture::Marquee { .. }), _) => None,
        (_, Some(s)) if ops::expansion_bounds(page, s.geometry.bounds).is_some() => {
            content_bounds.and_then(|b| ops::expansion_bounds(page, b))
        }
        _ => None,
    };
    Ok(crate::engine::dto::GestureFrame {
        scene_key: None,
        history: None,
        token: editor
            .gesture
            .as_ref()
            .map(|_| editor.gesture_token.clone())
            .unwrap_or_default(),
        doc_id: editor.doc.id.clone(),
        page_id: page.id.clone(),
        items,
        dirty: editor.dirty,
        selection,
        marquee,
        lasso: match &editor.gesture {
            Some(Gesture::Marquee { lasso, .. }) => lasso.clone(),
            _ => None,
        },
        guides: editor.guides.clone(),
        glue_points,
        waypoints,
        custom_ports: if flat {
            Vec::new()
        } else {
            custom_port_dots(page)
        },
        content_bounds,
        paper_preview,
    })
}

/// 页面上全部图形的自定义连接点（文档坐标），按页面顺序；连接点工具照它画标记。
fn custom_port_dots(page: &Page) -> Vec<CustomPortDot> {
    page.elements
        .iter()
        .filter_map(|element| match element {
            Element::Shape(shape)
                if crate::engine::layers::allows_edit(page, element) && !shape.base.locked =>
            {
                Some(shape)
            }
            _ => None,
        })
        .flat_map(|shape| {
            port_geometry::custom_port_points(&shape.base, &shape.ports)
                .into_iter()
                .enumerate()
                .map(move |(index, at)| CustomPortDot {
                    element: shape.base.id.clone(),
                    index: index as u32,
                    x: at.x,
                    y: at.y,
                    port: shape.ports.get(index).cloned(),
                })
        })
        .collect()
}

fn page_summary(
    page: &Page,
    index: usize,
    measurer: &dyn TextMeasurer,
    context: &crate::engine::page_fields::FieldContext,
) -> crate::engine::dto::PageSummary {
    let mut context = context.clone();
    context.index = index;
    crate::engine::dto::PageSummary {
        id: page.id.clone(),
        name: page.name.clone(),
        index: index as u32,
        width: page.size.width,
        height: page.size.height,
        background: page.background.clone(),
        auto_expand: page.auto_expand,
        expansion_offset: page.expansion_offset,
        ruler_guides: page.ruler_guides.clone(),
        style_rules: page.style_rules.clone(),
        layers: LayerSummary::of_page(page),
        active_layer: page.active_layer.clone(),
        line_jump: page.line_jump,
        setup: page.setup.clone(),
        // 页面装饰：属性给界面回显，渲染项给画页面的地方照着画
        frame: page.frame.clone(),
        watermark: page.watermark.clone(),
        fields: page.fields.clone(),
        decorations: context.decorations(page, measurer),
        background_image: background_image_ref(page),
        section_id: page.section_id.clone(),
        collapsed_groups: page.collapsed_groups.clone(),
        steps: page.steps.clone(),
    }
}

/// `app_info` 返回：客户端版本与平台。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/AppInfo.ts")]
pub(crate) struct AppInfo {
    pub version: &'static str,
    pub os: &'static str,
    pub arch: &'static str,
}

#[tauri::command]
pub(crate) fn app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

/// 供联调桥调用的 `app_info` 处理函数（与 Tauri 命令同源）。
pub(crate) fn handle_app_info() -> AppResult<AppInfo> {
    Ok(app_info())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_reports_version_and_platform() {
        let info = app_info();
        assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
        assert!(!info.os.is_empty());
        assert!(!info.arch.is_empty());
    }
}
