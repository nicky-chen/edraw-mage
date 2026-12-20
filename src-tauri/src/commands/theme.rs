//! 主题与字体命令：给当前页套用内置主题、列出内置主题、列出某个主题的快速样式、列出系统字体族。
//! 都不碰 `AppHandle`；桌面 IPC 与联调桥共用。

use tauri::State;

use crate::commands::{commit_autosave, commit_change_as, editor_of_mut, scene_snapshot};
use crate::engine::dto::{QuickStyleCatalog, QuickStyleRequest, SceneDto, ThemeRequest};
use crate::engine::history_kind::HistoryKind;
use crate::engine::theme::{self, ThemeSummary};
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

/// 给当前页套用内置主题（可撤销）：形状填充按先后轮换取色，描边 / 文字 / 连接线换成主题色。
pub fn handle_theme_apply(state: &mut EngineState, req: ThemeRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let theme = theme::find(&req.theme)
            .ok_or_else(|| AppError::InvalidInput(format!("没有名为 {} 的主题", req.theme)))?;
        let page = editor
            .doc
            .pages
            .get(editor.doc.active_page)
            .ok_or_else(|| AppError::NotFound("当前页不存在".to_string()))?
            .clone();
        // 套主题与改样式同形（整页的填充、线条、文字色一起换）：种类由命令给
        commit_change_as(
            editor,
            theme::apply(&page, theme),
            None,
            HistoryKind::ThemeApply,
        )?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 内置主题目录（标识 + 配色）。
pub fn handle_theme_catalog() -> Vec<ThemeSummary> {
    theme::catalog()
}

/// 某个主题的快速样式（图形 / 连接线 / 文本框三类）；`theme` 没给或是默认主题时取默认配色。
/// 主题不存在报 `invalid_input`。只读，不需要打开文档。
pub fn handle_quick_style_catalog(req: QuickStyleRequest) -> AppResult<QuickStyleCatalog> {
    let theme = match req.theme.as_deref() {
        None | Some("") | Some("default") => theme::find("default"),
        Some(id) => theme::find(id),
    }
    .ok_or_else(|| {
        AppError::InvalidInput(format!("没有名为 {} 的主题", req.theme.unwrap_or_default()))
    })?;
    Ok(theme::quick_styles(theme))
}

/// 系统里可用的字体族名（排序、去重）。
pub fn handle_font_families(state: &EngineState) -> AppResult<Vec<String>> {
    Ok(state.fonts.families())
}

#[tauri::command]
pub fn theme_apply(state: State<'_, SharedState>, req: ThemeRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_theme_apply(&mut guard, req)
}

#[tauri::command]
pub fn theme_catalog() -> AppResult<Vec<ThemeSummary>> {
    Ok(handle_theme_catalog())
}

#[tauri::command]
pub fn quick_style_catalog(req: QuickStyleRequest) -> AppResult<QuickStyleCatalog> {
    handle_quick_style_catalog(req)
}

#[tauri::command]
pub fn font_families(state: State<'_, SharedState>) -> AppResult<Vec<String>> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_font_families(&guard)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::handle_element_insert;
    use crate::engine::dto::{InsertShapeRequest, NewDocRequest, SceneRequest};

    fn state_with_rect() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: crate::engine::model::ShapeKind::Rectangle,
                x: 10.0,
                y: 10.0,
                width: 60.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
            },
        )
        .expect("插入");
        state
    }

    #[test]
    fn theme_recolors_the_page_and_is_undoable() {
        let mut state = state_with_rect();
        let scene = handle_theme_apply(
            &mut state,
            ThemeRequest {
                theme: "violet".to_string(),
                zoom: 1.0,
            },
        )
        .expect("套用主题");
        assert_eq!(scene.items[0].fill.as_deref(), Some("#f8f4fd"));
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let scene = crate::commands::doc::handle_scene_get(&state, SceneRequest { zoom: 1.0 })
            .expect("读场景");
        assert_eq!(
            scene.items[0].fill.as_deref(),
            Some("#ffffff"),
            "撤销回到原色"
        );
    }

    #[test]
    fn unknown_theme_is_an_input_error() {
        let mut state = state_with_rect();
        assert!(handle_theme_apply(
            &mut state,
            ThemeRequest {
                theme: "nope".to_string(),
                zoom: 1.0
            }
        )
        .is_err());
    }

    #[test]
    fn quick_style_catalog_follows_the_requested_theme_and_defaults() {
        // 没给主题 / 给了默认主题：都是默认配色
        let implicit = handle_quick_style_catalog(QuickStyleRequest { theme: None }).expect("目录");
        let explicit = handle_quick_style_catalog(QuickStyleRequest {
            theme: Some("default".to_string()),
        })
        .expect("目录");
        assert_eq!(implicit, explicit);
        assert!(implicit.shape.len() >= 8);
        assert!(implicit.connector.len() >= 8);
        assert!(implicit.text.len() >= 8);
        // 套了主题之后换一套
        let business = handle_quick_style_catalog(QuickStyleRequest {
            theme: Some("business".to_string()),
        })
        .expect("目录");
        assert_ne!(business, implicit);
        assert_eq!(
            business.shape[4].fill.color.as_deref(),
            Some("#0b5ed7"),
            "主色实底用主题的主色"
        );
        // 未知主题是输入错误
        let err = handle_quick_style_catalog(QuickStyleRequest {
            theme: Some("nope".to_string()),
        })
        .expect_err("未知主题");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn catalog_and_font_families_are_available() {
        assert_eq!(handle_theme_catalog().len(), theme::THEMES.len());
        let state = EngineState::in_memory();
        assert!(!handle_font_families(&state).expect("字体").is_empty());
    }
}
