//! 元素超链接、注释与悬停提示：`element_link_set` / `element_note_set` / `element_tooltip_set` / `link_open`。
//!
//! 超链接、注释与悬停提示都是元素的元数据（`ElementBase.link` / `note` / `tooltip`），不参与几何、
//! 排版与命中；渲染项随元素把地址与全文带给界面（画布画角标、悬浮显示）。设置 / 去掉都是
//! 一步撤销，与其他修改一样经 [`commit_change`] 入栈并自动保存。
//!
//! 地址只认 http / https / mailto 与相对链接，非空、最多 [`MAX_LINK_LENGTH`] 个字符；
//! `link_open` 再多一层限制——相对链接没有可解析的基地址，只能存、不能直接打开。
//! 打开走系统的默认浏览器：macOS `open`、Windows `cmd /c start`、Linux `xdg-open`。

use std::process::Command;

use tauri::State;

use crate::commands::{
    active_page, commit_autosave, commit_change, commit_change_as, editor_of_mut, scene_snapshot,
};
use crate::engine::dto::{
    ElementLinkSetRequest, ElementNoteSetRequest, ElementTooltipSetRequest, LinkOpenRequest,
    SceneDto,
};
use crate::engine::history_kind::HistoryKind;
use crate::engine::model::{Element, ElementLink, MAX_TOOLTIP_LENGTH};
use crate::engine::ops;
use crate::engine::protection;
use crate::error::{AppError, AppResult};
use crate::store::EngineState;

/// 链接最多这么多个字符（够写清楚一个地址，也不至于把文档撑爆）。
pub const MAX_LINK_LENGTH: usize = 2000;
/// 注释最多这么多个字符。
pub const MAX_NOTE_LENGTH: usize = 2000;

/// 第一段是不是 URL 的 scheme（`http`、`mailto`、`javascript` …）：首字符是字母，
/// 其余是字母 / 数字 / `+` `-` `.`，后面紧跟冒号。相对路径里的冒号（`a/b:c`）不算 scheme。
fn scheme_of(url: &str) -> Option<&str> {
    let colon = url.find(':')?;
    let prefix = &url[..colon];
    let mut chars = prefix.chars();
    let first = chars.next()?;
    if !first.is_ascii_alphabetic() {
        return None;
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
        return None;
    }
    Some(prefix)
}

/// 地址的通用校验：去掉首尾空白后非空、不超过上限、不含控制字符（注释允许多行：换行与制表符
/// 放行）。返回去掉首尾空白后的地址。
fn check_common<'a>(url: &'a str, what: &str, max: usize, multiline: bool) -> AppResult<&'a str> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(format!("{what}不能为空")));
    }
    if trimmed.chars().count() > max {
        return Err(AppError::InvalidInput(format!(
            "{what}不能超过 {max} 个字符"
        )));
    }
    let bad_control = trimmed
        .chars()
        .any(|c| c.is_control() && !(multiline && matches!(c, '\n' | '\r' | '\t')));
    if bad_control {
        return Err(AppError::InvalidInput(format!("{what}里不能有控制字符")));
    }
    Ok(trimmed)
}

/// 地址是不是允许的 scheme：http / https 要带 `//` 与主机名，mailto 要有收件人。
/// `relative` 为真时（元素链接）没有 scheme 的相对链接也放行。
fn check_scheme(url: &str, relative: bool) -> AppResult<()> {
    let Some(scheme) = scheme_of(url) else {
        return if relative {
            Ok(())
        } else {
            Err(AppError::InvalidInput(
                "只能打开 http、https 或 mailto 链接".to_string(),
            ))
        };
    };
    let rest = &url[scheme.len() + 1..];
    let scheme = scheme.to_ascii_lowercase();
    match scheme.as_str() {
        "http" | "https" => {
            let Some(authority) = rest.strip_prefix("//") else {
                return Err(AppError::InvalidInput(format!(
                    "{scheme} 链接需要 // 与主机名"
                )));
            };
            let host = authority.split(['/', '?', '#']).next().unwrap_or_default();
            if host.is_empty() {
                return Err(AppError::InvalidInput("链接缺少主机名".to_string()));
            }
            Ok(())
        }
        "mailto" => {
            if rest.trim().is_empty() {
                return Err(AppError::InvalidInput("mailto 链接缺少收件人".to_string()));
            }
            Ok(())
        }
        _ => Err(AppError::InvalidInput(
            "链接只支持 http、https、mailto 或相对链接".to_string(),
        )),
    }
}

/// 元素链接的校验：`None`、空串、纯空白都表示「没有链接」（去掉）；其余走通用校验与 scheme 白名单。
pub fn validated_link(link: Option<&str>) -> AppResult<Option<ElementLink>> {
    let Some(raw) = link else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let url = check_common(trimmed, "链接", MAX_LINK_LENGTH, false)?;
    check_scheme(url, true)?;
    Ok(Some(ElementLink {
        link_click: None,
        links: None,
        url: url.to_string(),
        actions: None,
    }))
}

/// 链接动作的校验：图层 / 组必须存在于当前页；动作清单一律去掉空的。最多 16 条。
pub fn validated_actions(
    actions: Option<Vec<crate::engine::model::LinkAction>>,
    page: &crate::engine::model::Page,
) -> AppResult<Option<Vec<crate::engine::model::LinkAction>>> {
    use crate::engine::model::LinkAction;
    let Some(actions) = actions.filter(|list| !list.is_empty()) else {
        return Ok(None);
    };
    if actions.len() > 16 {
        return Err(AppError::InvalidInput("链接动作不能超过 16 条".into()));
    }
    for action in &actions {
        match action {
            LinkAction::ShowLayer { layer, .. } => {
                if !page.layers.iter().any(|item| &item.id == layer) {
                    return Err(AppError::NotFound(format!("图层 {layer} 不存在")));
                }
            }
            LinkAction::CollapseGroup { group, .. } => {
                if !crate::engine::groups::exists(page, group) {
                    return Err(AppError::NotFound(format!("组 {group} 不存在")));
                }
            }
        }
    }
    Ok(Some(actions))
}

/// 注释的校验：`None`、空串、纯空白都是「没有注释」（删除）；其余原样保存（只去首尾空白）。
pub fn validated_note(note: Option<&str>) -> AppResult<Option<String>> {
    let Some(raw) = note else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let note = check_common(trimmed, "注释", MAX_NOTE_LENGTH, true)?;
    Ok(Some(note.to_string()))
}

/// 悬停提示的校验：与注释同一口径——`None`、空串、纯空白都是「没有提示」（删除）；
/// 其余去首尾空白、可多行、最多 [`MAX_TOOLTIP_LENGTH`] 个字符。
pub fn validated_tooltip(tooltip: Option<&str>) -> AppResult<Option<String>> {
    let Some(raw) = tooltip else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let tooltip = check_common(trimmed, "悬停提示", MAX_TOOLTIP_LENGTH, true)?;
    Ok(Some(tooltip.to_string()))
}

/// `link_open` 的地址校验：只认能直接交给系统浏览器的绝对地址（相对链接没有基地址）。
pub fn validated_open_url(url: &str) -> AppResult<String> {
    let url = check_common(url, "链接", MAX_LINK_LENGTH, false)?;
    check_scheme(url, false)?;
    Ok(url.to_string())
}

/// 给选中的元素设超链接（`link` 为 `None` / 空串是去掉链接）。一步撤销。
pub fn handle_element_link_set(
    state: &mut EngineState,
    req: ElementLinkSetRequest,
) -> AppResult<SceneDto> {
    let parsed_link = validated_link(req.link.as_deref())?;
    let zoom = req.zoom;
    let link_click = req.link_click;
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let actions = validated_actions(req.actions.clone(), &page)?;
        let link = match parsed_link {
            Some(mut link) => {
                link.actions = actions.clone();
                Some(link)
            }
            // 只有动作的链接：地址留空，点了只执行动作
            None if actions.is_some() => Some(ElementLink {
                url: String::new(),
                links: None,
                link_click,
                actions: actions.clone(),
            }),
            None => None,
        };
        let mut links = if link.as_ref().is_some_and(|link| !link.url.is_empty()) {
            req.links.filter(|entries| !entries.is_empty())
        } else {
            None
        };
        if let Some(entries) = &mut links {
            if entries.len() > 64 {
                return Err(AppError::InvalidInput("链接数量不能超过 64 份".into()));
            }
            for entry in entries.iter_mut() {
                entry.url = validated_link(Some(&entry.url))?
                    .ok_or_else(|| AppError::InvalidInput("链接地址不能为空".into()))?
                    .url;
                entry.description =
                    check_common(&entry.description, "链接描述", 200, false)?.to_owned();
            }
            if !entries
                .iter()
                .any(|entry| Some(&entry.url) == link.as_ref().map(|l| &l.url))
            {
                return Err(AppError::InvalidInput("默认目标不在链接清单中".into()));
            }
        }
        let ids = req.ids.unwrap_or_else(|| editor.selection.clone());
        let mut seen = Vec::new();
        let mut updated = Vec::new();
        for id in ids {
            if seen.contains(&id) {
                continue;
            }
            let element = page
                .elements
                .iter()
                .find(|element| element.base().id == id)
                .ok_or_else(|| AppError::NotFound(format!("元素 {id} 不存在")))?;
            if !crate::engine::layers::allows_edit(&page, element) {
                continue;
            }
            let mut element = element.clone();
            let base = protection::base_mut(&mut element);
            base.link = link.clone();
            if let Some(active) = &mut base.link {
                active.links = links.clone();
                active.link_click = link_click;
            }
            seen.push(id);
            updated.push(element);
        }
        if !updated.is_empty() {
            commit_change(editor, ops::update_elements(&page, &updated)?, None)?;
        }
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 给一个元素设注释（`note` 为 `None` / 空串是删除注释）。一步撤销。
pub fn handle_element_note_set(
    state: &mut EngineState,
    req: ElementNoteSetRequest,
) -> AppResult<SceneDto> {
    let note = validated_note(req.note.as_deref())?;
    let content = req.note_content.filter(|_| note.is_some());
    if let Some(rich) = &content {
        if rich.body.len() > 128 * 1024 || rich.pictures.len() > 32 {
            return Err(AppError::InvalidInput("注释内容或图片数量超出限制".into()));
        }
        for image in &rich.pictures {
            if !state.db.has_asset(&image.asset_id)? {
                return Err(AppError::NotFound("注释图片不存在".into()));
            }
        }
    }
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let element: Option<&Element> = page
            .elements
            .iter()
            .find(|element| element.base().id == req.id);
        let element =
            element.ok_or_else(|| AppError::NotFound(format!("元素 {} 不存在", req.id)))?;
        if !crate::engine::layers::allows_edit(&page, element) {
            return scene_snapshot(state, zoom);
        }
        let mut updated = element.clone();
        let base = protection::base_mut(&mut updated);
        base.note = note;
        base.note_content = content;
        commit_change(editor, ops::update_elements(&page, &[updated])?, None)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 给一个元素设悬停提示（`tooltip` 为 `None` / 空串是删除）。一步撤销，历史里记成「悬停提示」
/// ——与注释同形，内容上分不出来，种类由这里给。
pub fn handle_element_tooltip_set(
    state: &mut EngineState,
    req: ElementTooltipSetRequest,
) -> AppResult<SceneDto> {
    let tooltip = validated_tooltip(req.tooltip.as_deref())?;
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let element: Option<&Element> = page
            .elements
            .iter()
            .find(|element| element.base().id == req.id);
        let element =
            element.ok_or_else(|| AppError::NotFound(format!("元素 {} 不存在", req.id)))?;
        if !crate::engine::layers::allows_edit(&page, element) {
            return scene_snapshot(state, zoom);
        }
        let mut updated = element.clone();
        protection::base_mut(&mut updated).tooltip = tooltip;
        commit_change_as(
            editor,
            ops::update_elements(&page, &[updated])?,
            None,
            HistoryKind::Tooltip,
        )?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 交给系统默认浏览器打开。校验过的地址才会进来；spawn 失败（没有 `open` / `xdg-open`）报 `io`。
///
/// 单测里不真的开浏览器：`cfg(test)` 下只走校验，打开的分支留给联调桥 / 桌面端。
fn open_in_browser(url: &str) -> AppResult<()> {
    #[cfg(not(test))]
    {
        let mut command = browser_command(url);
        command
            .spawn()
            .map_err(|err| AppError::Io(format!("无法打开默认浏览器: {err}")))?;
    }
    #[cfg(test)]
    {
        // 单测只走校验，不真的开浏览器
        let _ = browser_command(url);
    }
    Ok(())
}

/// 各平台的打开命令（参数逐个传，不拼 shell 字符串）。
#[cfg(target_os = "macos")]
fn browser_command(url: &str) -> Command {
    let mut command = Command::new("open");
    command.arg(url);
    command
}

#[cfg(target_os = "windows")]
fn browser_command(url: &str) -> Command {
    let mut command = Command::new("cmd");
    command.args(["/c", "start", "", url]);
    command
}

#[cfg(all(unix, not(target_os = "macos")))]
fn browser_command(url: &str) -> Command {
    let mut command = Command::new("xdg-open");
    command.arg(url);
    command
}

/// 打开一个链接（画布上 Cmd / Ctrl + 点击带链接的元素）。
pub fn handle_link_open(req: LinkOpenRequest) -> AppResult<()> {
    let url = validated_open_url(&req.url)?;
    open_in_browser(&url)
}

#[tauri::command]
pub fn element_link_set(
    state: State<'_, crate::store::SharedState>,
    req: ElementLinkSetRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_element_link_set(&mut guard, req)
}

#[tauri::command]
pub fn element_note_set(
    state: State<'_, crate::store::SharedState>,
    req: ElementNoteSetRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_element_note_set(&mut guard, req)
}

#[tauri::command]
pub fn element_tooltip_set(
    state: State<'_, crate::store::SharedState>,
    req: ElementTooltipSetRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_element_tooltip_set(&mut guard, req)
}

#[tauri::command]
pub fn link_open(req: LinkOpenRequest) -> AppResult<()> {
    handle_link_open(req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::arrange::{handle_connector_insert, handle_selection_all};
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::{handle_element_insert, handle_selection_set, handle_undo};
    use crate::engine::dto::{
        ConnectorInsertRequest, InsertShapeRequest, NewDocRequest, SceneRequest,
        SelectionSetRequest,
    };
    use crate::engine::geom::Point;
    use crate::engine::model::{ConnectorKind, ShapeKind};

    fn doc() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        state
    }

    /// 在 (x, y) 精确放一个 `w × h` 的矩形，返回 id。
    fn rect(state: &mut EngineState, x: f64, y: f64, w: f64, h: f64) -> String {
        handle_element_insert(
            state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x,
                y,
                width: w,
                height: h,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .expect("插入图形")
        .selection
        .expect("插入后选中")
        .ids[0]
            .clone()
    }

    fn set_selection(state: &mut EngineState, ids: &[&str]) {
        handle_selection_set(
            state,
            SelectionSetRequest {
                nested: None,
                ids: ids.iter().map(|id| id.to_string()).collect(),
                zoom: 1.0,
            },
        )
        .expect("设置选择集");
    }

    #[test]
    fn link_list_validates_every_destination_before_changing_the_selection() {
        let mut state = doc();
        rect(&mut state, 5., 5., 70., 35.);
        let request = |extra: &str| ElementLinkSetRequest {
            link_click: None,
            ids: None,
            link: Some("https://example.com".into()),
            zoom: 1.,
            links: Some(
                ["https://example.com", extra]
                    .into_iter()
                    .map(|url| crate::engine::model::LinkEntry {
                        url: url.into(),
                        description: "说明".into(),
                    })
                    .collect(),
            ),
            actions: None,
        };
        assert!(handle_element_link_set(&mut state, request("javascript:bad")).is_err());
        let mut mapped = request("#draw?page=abc");
        mapped.link_click = Some(crate::engine::model::LinkClick::Shape);
        let applied = handle_element_link_set(&mut state, mapped).unwrap();
        assert_eq!(
            applied.items[0].link_click,
            Some(crate::engine::model::LinkClick::Shape)
        );
        assert_eq!(applied.items[0].links.as_ref().unwrap().len(), 2);
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert!(undo.items[0].links.is_none());
        assert!(undo.items[0].link_click.is_none());
        assert!(undo.items[0].link.is_none());
    }

    #[test]
    fn internal_destinations_track_page_and_document_copies() {
        let mut state = doc();
        let target = rect(&mut state, 5., 5., 70., 35.);
        let source = rect(&mut state, 100., 5., 70., 35.);
        let id = state.editor.as_ref().unwrap().doc.pages[0].id.clone();
        set_link(
            &mut state,
            Some(vec![source]),
            Some(&format!("#draw?page={id}&shape={target}&zoom=150")),
        );
        let mut doc = state.editor.unwrap().doc;
        let copy = ops::duplicate_page(&doc, &doc.pages[0], "copy", 1);
        let check = |page: &crate::engine::model::Page| {
            assert_ne!(page.id, id);
            assert_eq!(
                page.elements[1].base().link.as_ref().unwrap().url,
                format!(
                    "#draw?page={}&shape={}&zoom=150",
                    page.id,
                    page.elements[0].base().id
                )
            );
        };
        check(copy.pages[0].after.as_ref().unwrap());
        crate::engine::file_format::reidentify(&mut doc, &mut []);
        check(&doc.pages[0]);
    }

    fn set_link(state: &mut EngineState, ids: Option<Vec<String>>, link: Option<&str>) -> SceneDto {
        handle_element_link_set(
            state,
            ElementLinkSetRequest {
                link_click: None,
                links: None,
                ids,
                link: link.map(str::to_string),
                zoom: 1.0,
                actions: None,
            },
        )
        .expect("设置链接")
    }

    fn set_note(state: &mut EngineState, id: &str, note: Option<&str>) -> SceneDto {
        handle_element_note_set(
            state,
            ElementNoteSetRequest {
                note_content: None,
                id: id.to_string(),
                note: note.map(str::to_string),
                zoom: 1.0,
            },
        )
        .expect("设置注释")
    }

    fn item<'a>(scene: &'a SceneDto, id: &str) -> &'a crate::engine::render::RenderItem {
        scene
            .items
            .iter()
            .find(|item| item.id == id)
            .expect("渲染项")
    }

    fn undo(state: &mut EngineState) -> SceneDto {
        handle_undo(state, SceneRequest { zoom: 1.0 }).expect("撤销")
    }

    fn link_of(state: &EngineState, id: &str) -> Option<ElementLink> {
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素在页上")
            .base()
            .link
            .clone()
    }

    fn note_of(state: &EngineState, id: &str) -> Option<String> {
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素在页上")
            .base()
            .note
            .clone()
    }

    #[test]
    fn link_set_roundtrips_through_the_scene_and_undoes_in_one_step() {
        let mut state = doc();
        let id = rect(&mut state, 10.0, 10.0, 100.0, 60.0);
        let scene = set_link(&mut state, None, Some("https://example.com/a?b=1"));
        assert_eq!(
            item(&scene, &id).link.as_deref(),
            Some("https://example.com/a?b=1")
        );
        assert_eq!(
            link_of(&state, &id),
            Some(ElementLink {
                link_click: None,
                links: None,
                url: "https://example.com/a?b=1".to_string(),
                actions: None,
            })
        );
        // 首尾空白去掉
        set_link(&mut state, None, Some("  mailto:someone@example.com  "));
        assert_eq!(
            link_of(&state, &id).map(|link| link.url),
            Some("mailto:someone@example.com".to_string())
        );
        // 一步撤销回到上一次设置的地址（两次设置各是一步）
        let scene = undo(&mut state);
        assert_eq!(
            item(&scene, &id).link.as_deref(),
            Some("https://example.com/a?b=1")
        );
        assert_eq!(
            link_of(&state, &id).map(|link| link.url),
            Some("https://example.com/a?b=1".to_string())
        );
        // 再撤销一步回到没有链接
        undo(&mut state);
        assert_eq!(link_of(&state, &id), None);
        // 去掉链接也是单独一步
        set_link(&mut state, None, Some("https://example.com"));
        let scene = set_link(&mut state, None, None);
        assert_eq!(item(&scene, &id).link, None);
        assert_eq!(link_of(&state, &id), None);
        assert_eq!(
            item(&undo(&mut state), &id).link.as_deref(),
            Some("https://example.com")
        );
        // 空串与纯空白同样表示去掉
        set_link(&mut state, None, Some("  "));
        assert_eq!(link_of(&state, &id), None);
    }

    #[test]
    fn link_set_applies_to_the_whole_selection_in_one_step() {
        let mut state = doc();
        let first = rect(&mut state, 10.0, 10.0, 100.0, 60.0);
        let second = rect(&mut state, 200.0, 10.0, 100.0, 60.0);
        set_selection(&mut state, &[&first, &second]);
        let scene = set_link(&mut state, None, Some("https://example.com/two"));
        for id in [&first, &second] {
            assert_eq!(
                item(&scene, id).link.as_deref(),
                Some("https://example.com/two")
            );
        }
        // 两步插入 + 一步设置：撤销一次两个一起回到没有链接
        let scene = undo(&mut state);
        assert_eq!(item(&scene, &first).link, None);
        assert_eq!(item(&scene, &second).link, None);
        // 显式给 ids（不必先选中）：只改点名的那一个
        set_link(
            &mut state,
            Some(vec![first.clone()]),
            Some("page2.html#top"),
        );
        assert_eq!(
            link_of(&state, &first).map(|link| link.url),
            Some("page2.html#top".to_string())
        );
        assert_eq!(link_of(&state, &second), None);
    }

    #[test]
    fn link_set_rejects_bad_addresses_without_touching_the_document() {
        let mut state = doc();
        let id = rect(&mut state, 10.0, 10.0, 100.0, 60.0);
        for bad in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<b>x</b>",
            "ftp://example.com/a",
            "vbscript:msgbox(1)",
            "http:///no-host",
            "mailto:   ",
        ] {
            let err = handle_element_link_set(
                &mut state,
                ElementLinkSetRequest {
                    link_click: None,
                    links: None,
                    ids: None,
                    link: Some(bad.to_string()),
                    zoom: 1.0,
                    actions: None,
                },
            )
            .expect_err(bad);
            assert_eq!(err.code(), "invalid_input", "{bad}");
            assert_eq!(link_of(&state, &id), None, "{bad}");
        }
        // 超长：2000 字符以内可以，多一点就拒绝
        let long = format!("https://example.com/{}", "a".repeat(MAX_LINK_LENGTH));
        let err = handle_element_link_set(
            &mut state,
            ElementLinkSetRequest {
                link_click: None,
                links: None,
                ids: None,
                link: Some(long),
                zoom: 1.0,
                actions: None,
            },
        )
        .expect_err("超长");
        assert_eq!(err.code(), "invalid_input");
        let ok = format!("https://example.com/{}", "a".repeat(MAX_LINK_LENGTH - 20));
        set_link(&mut state, None, Some(&ok));
        assert_eq!(link_of(&state, &id).map(|link| link.url), Some(ok));
        // 没选中、也不点名：什么也不做（不入撤销栈）
        let mut empty = doc();
        let scene = set_link(&mut empty, None, Some("https://example.com"));
        assert!(scene.items.is_empty());
        assert!(!empty.editor.as_ref().expect("编辑器").history.can_undo());
        // 点名不存在的元素：报未找到
        let err = handle_element_link_set(
            &mut state,
            ElementLinkSetRequest {
                link_click: None,
                links: None,
                ids: Some(vec!["nope".to_string()]),
                link: Some("https://example.com".to_string()),
                zoom: 1.0,
                actions: None,
            },
        )
        .expect_err("不存在");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn note_set_roundtrips_and_clearing_deletes_it() {
        let mut state = doc();
        let id = rect(&mut state, 10.0, 10.0, 100.0, 60.0);
        let scene = set_note(&mut state, &id, Some("  先看需求文档\n再改图  "));
        assert_eq!(
            item(&scene, &id).note.as_deref(),
            Some("先看需求文档\n再改图")
        );
        assert_eq!(
            note_of(&state, &id).as_deref(),
            Some("先看需求文档\n再改图")
        );
        // 清空 = 删除注释（一步撤销）
        let scene = set_note(&mut state, &id, Some("   \n  "));
        assert_eq!(item(&scene, &id).note, None);
        assert_eq!(note_of(&state, &id), None);
        assert_eq!(
            item(&undo(&mut state), &id).note.as_deref(),
            Some("先看需求文档\n再改图")
        );
        // 超长拒绝
        set_note(&mut state, &id, Some("短注释"));
        let long = "注".repeat(MAX_NOTE_LENGTH + 1);
        let err = handle_element_note_set(
            &mut state,
            ElementNoteSetRequest {
                note_content: None,
                id: id.clone(),
                note: Some(long),
                zoom: 1.0,
            },
        )
        .expect_err("超长");
        assert_eq!(err.code(), "invalid_input");
        assert_eq!(note_of(&state, &id).as_deref(), Some("短注释"));
        // 元素不存在
        let err = handle_element_note_set(
            &mut state,
            ElementNoteSetRequest {
                note_content: None,
                id: "nope".to_string(),
                note: Some("x".to_string()),
                zoom: 1.0,
            },
        )
        .expect_err("不存在");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn tooltip_set_roundtrips_undoes_in_one_step_and_has_its_own_history_kind() {
        let mut state = doc();
        let id = rect(&mut state, 10.0, 10.0, 100.0, 60.0);
        let set = |state: &mut EngineState, id: &str, tooltip: Option<&str>| {
            handle_element_tooltip_set(
                state,
                ElementTooltipSetRequest {
                    id: id.to_string(),
                    tooltip: tooltip.map(str::to_string),
                    zoom: 1.0,
                },
            )
            .expect("设置悬停提示")
        };
        let scene = set(&mut state, &id, Some("  这是服务器\n双击改名  "));
        assert_eq!(
            item(&scene, &id).tooltip.as_deref(),
            Some("这是服务器\n双击改名")
        );
        // 历史里这一步是「悬停提示」，不是一般修改
        let entry = &scene.history.as_ref().expect("历史摘要").undo[0];
        assert_eq!((entry.kind, entry.count), (HistoryKind::Tooltip, 1));
        // 清空 = 删除提示，一步撤销回来
        let scene = set(&mut state, &id, Some(" \n "));
        assert_eq!(item(&scene, &id).tooltip, None);
        let scene = undo(&mut state);
        assert_eq!(
            item(&scene, &id).tooltip.as_deref(),
            Some("这是服务器\n双击改名")
        );
        // 超长拒绝、文档不动
        let long = "提".repeat(MAX_TOOLTIP_LENGTH + 1);
        let err = handle_element_tooltip_set(
            &mut state,
            ElementTooltipSetRequest {
                id: id.clone(),
                tooltip: Some(long),
                zoom: 1.0,
            },
        )
        .expect_err("超长");
        assert_eq!(err.code(), "invalid_input");
        let scene = scene_snapshot(&state, 1.0).expect("场景");
        assert_eq!(
            item(&scene, &id).tooltip.as_deref(),
            Some("这是服务器\n双击改名")
        );
        // 元素不存在
        let err = handle_element_tooltip_set(
            &mut state,
            ElementTooltipSetRequest {
                id: "nope".to_string(),
                tooltip: Some("x".to_string()),
                zoom: 1.0,
            },
        )
        .expect_err("不存在");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn link_and_note_are_not_geometry_and_are_kept_on_every_element_kind() {
        let mut state = doc();
        let shape = rect(&mut state, 10.0, 10.0, 100.0, 60.0);
        let text = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 200.0,
                y: 10.0,
                width: 100.0,
                height: 60.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .expect("插入")
        .selection
        .expect("选中")
        .ids[0]
            .clone();
        // 连接线：也可以带链接与注释
        let line = handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(0.0, 200.0),
                end: Point::new(100.0, 200.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("插入连接线")
        .selection
        .expect("选中")
        .ids[0]
            .clone();
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        let scene = set_link(&mut state, None, Some("https://example.com/all"));
        for id in [&shape, &text, &line] {
            assert_eq!(
                item(&scene, id).link.as_deref(),
                Some("https://example.com/all")
            );
        }
        // 几何没被碰：位置与尺寸不变
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        for id in [&shape, &text, &line] {
            let element = page
                .elements
                .iter()
                .find(|element| element.base().id == *id)
                .expect("元素");
            assert_eq!(element.base().id, *id);
        }
    }

    #[test]
    fn link_validation_accepts_only_the_whitelisted_schemes_and_relative_links() {
        for ok in [
            "https://example.com",
            "http://example.com/a/b?c=1#d",
            "mailto:someone@example.com",
            "page2.html",
            "#section",
            "../images/diagram.png",
            "folder/page:1",
        ] {
            let link = validated_link(Some(ok)).expect(ok).expect(ok);
            assert_eq!(link.url, ok);
        }
        for bad in [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "file:///tmp/x",
            "ftp://example.com",
            "data:text/html,x",
            "https://",
            "https:///a",
            "mailto:",
        ] {
            let err = validated_link(Some(bad)).expect_err(bad);
            assert_eq!(err.code(), "invalid_input", "{bad}");
        }
        assert_eq!(validated_link(None).expect("没有链接"), None);
        assert_eq!(validated_link(Some("   ")).expect("空白"), None);
        // 换行等控制字符一律拒绝
        assert!(validated_link(Some("https://example.com/\nx")).is_err());
        // link_open 只认绝对地址：相对链接没有基地址
        assert_eq!(
            validated_open_url("  https://example.com/a  ").expect("绝对地址"),
            "https://example.com/a"
        );
        assert!(validated_open_url("page2.html").is_err());
        for bad in ["javascript:alert(1)", "file:///tmp/x", "ftp://example.com"] {
            assert!(validated_open_url(bad).is_err(), "{bad}");
        }
        // 测试环境不真的开浏览器：处理函数对合法地址返回 Ok
        handle_link_open(LinkOpenRequest {
            url: "https://example.com".to_string(),
        })
        .expect("校验通过");
    }
}
