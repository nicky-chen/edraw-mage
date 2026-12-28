//! 主题与字体命令：给当前页套用内置主题的某一组配色方案、列出内置主题、列出某个主题（方案）的快速样式、
//! 列出系统字体族。都不碰 `AppHandle`；桌面 IPC 与联调桥共用。

use crate::engine::dto::{SavedStyleRequest, SavedTheme, SavedThemeRequest, ThemeExtras};
use tauri::State;

use crate::commands::{commit_autosave, commit_change_with_theme, editor_of_mut, scene_snapshot};
use crate::engine::dto::{QuickStyleCatalog, QuickStyleRequest, SceneDto, ThemeRequest};
use crate::engine::history::ThemeChange;
use crate::engine::model::AppliedTheme;
use crate::engine::theme::{self, ThemeSummary};
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

fn validate_extras(extras: &ThemeExtras) -> AppResult<()> {
    if let Some(color) = &extras.connector {
        theme::validate_color(color, "连接线")?;
    }
    if extras.font.as_ref().is_some_and(|s| {
        s.trim().is_empty() || s.chars().count() > 128 || s.chars().any(char::is_control)
    }) || extras.width.is_some_and(|w| !(0.1..=20.).contains(&w))
    {
        return Err(AppError::InvalidInput("主题字体或线宽无效".into()));
    }
    Ok(())
}

pub fn handle_saved_themes(
    state: &mut EngineState,
    req: SavedThemeRequest,
) -> AppResult<Vec<SavedTheme>> {
    match req {
        SavedThemeRequest::List => {}
        SavedThemeRequest::Remove { name } => state.db.remove_theme(&name)?,
        SavedThemeRequest::Save { mut preset } => {
            preset.name = preset.name.trim().to_owned();
            if preset.name.is_empty()
                || preset.name.chars().count() > 60
                || preset.name.chars().any(char::is_control)
            {
                return Err(AppError::InvalidInput("主题名称无效".into()));
            }
            let base = theme::find(&preset.theme)
                .ok_or_else(|| AppError::InvalidInput("主题不存在".into()))?;
            theme::resolve_scheme(base, None, Some(preset.scheme))?;
            validate_extras(&preset.extras)?;
            state.db.save_theme(&preset)?;
        }
    }
    state.db.saved_themes()
}

#[tauri::command]
pub fn saved_themes(
    state: State<'_, SharedState>,
    req: SavedThemeRequest,
) -> AppResult<Vec<SavedTheme>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_saved_themes(&mut guard, req)
}

fn requested_scheme(
    req: &ThemeRequest,
    current: Option<&AppliedTheme>,
) -> AppResult<(&'static theme::Scheme, u32)> {
    let theme = theme::find(&req.theme)
        .ok_or_else(|| AppError::InvalidInput(format!("没有名为 {} 的主题", req.theme)))?;
    theme::resolve_scheme(theme, current, req.scheme)
}

fn theme_changes(
    state: &EngineState,
    page: &crate::engine::model::Page,
    scheme: &theme::Scheme,
    req: &ThemeRequest,
) -> AppResult<crate::engine::ops::ChangeSet> {
    let Some(extras) = &req.extras else {
        return Ok(theme::apply(page, scheme));
    };
    validate_extras(extras)?;
    let mut changes = theme::apply_custom(page, scheme, extras);
    if extras.font.is_some() {
        for item in &mut changes.elements {
            if let Some(after) = item.after.as_mut() {
                super::style::fit_to_text(&state.fonts, page, std::slice::from_mut(after));
            }
        }
        changes = super::style::fit_table_rows(&state.fonts, page, changes);
    }
    Ok(changes)
}

/// 仅读取当前页。使用与正式套用相同的配色及保护规则，不动选择、历史与数据库。
pub fn handle_theme_preview(
    state: &mut EngineState,
    req: ThemeRequest,
) -> AppResult<crate::engine::dto::PagePreview> {
    let editor = state
        .editor
        .as_ref()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".into()))?;
    let (scheme, _) = requested_scheme(&req, editor.doc.theme.as_ref())?;
    let mut page = super::active_page(editor)?.clone();
    let changes = theme_changes(state, &page, scheme, &req)?;
    crate::engine::ops::apply_elements(&mut page.elements, &changes.elements);
    Ok(super::doc::page_preview(
        state,
        editor.doc.active_page,
        &page,
        super::field_context(state, &editor.doc)?,
    ))
}

#[tauri::command]
pub fn theme_preview(
    state: State<'_, SharedState>,
    req: ThemeRequest,
) -> AppResult<crate::engine::dto::PagePreview> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_theme_preview(&mut guard, req)
}

/// 给当前页套用内置主题的某一组配色方案（可撤销）：形状填充按先后轮换取色，描边 / 文字 / 连接线
/// 换成方案的颜色。方案不给时沿用文档当前记的（换了主题就用第 0 组）。
/// 文档同时记住这次的主题与方案：与页面颜色是同一步撤销，也随文档落库。
pub fn handle_theme_apply(state: &mut EngineState, req: ThemeRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        let (scheme, scheme_index) = requested_scheme(&req, editor.doc.theme.as_ref())?;
        let page = editor
            .doc
            .pages
            .get(editor.doc.active_page)
            .ok_or_else(|| AppError::NotFound("当前页不存在".to_string()))?
            .clone();
        let changes = theme_changes(state, &page, scheme, &req)?;
        let editor = editor_of_mut(state)?;
        commit_change_with_theme(
            editor,
            changes,
            ThemeChange {
                before: editor.doc.theme.clone(),
                after: Some(AppliedTheme {
                    id: req.theme.clone(),
                    scheme: scheme_index,
                }),
            },
        )?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

pub fn handle_saved_styles(
    state: &mut EngineState,
    req: SavedStyleRequest,
) -> AppResult<QuickStyleCatalog> {
    match req {
        SavedStyleRequest::List => {}
        SavedStyleRequest::Rename { id, name } => {
            let name = name.trim();
            if name.is_empty() || name.chars().count() > 60 || name.chars().any(char::is_control) {
                return Err(AppError::InvalidInput("样式名称无效".into()));
            }
            state.db.rename_style(&id, name)?;
        }
        SavedStyleRequest::Remove { id } => state.db.remove_style(&id)?,
        SavedStyleRequest::Save { element } => {
            let text = state.settings.text.color.clone();
            let editor = editor_of_mut(state)?;
            if editor.selection.as_slice() != [element.as_str()] || editor.gesture.is_some() {
                return Err(AppError::InvalidInput("请选择单个元素并完成编辑".into()));
            }
            let selected = super::active_page(editor)?
                .elements
                .iter()
                .find(|el| el.base().id == element)
                .ok_or_else(|| AppError::NotFound("元素不存在".into()))?;
            let (family, style) = theme::capture_style(selected, &text)
                .ok_or_else(|| AppError::InvalidInput("图片没有快速样式".into()))?;
            state.db.save_style(family, &style)?;
        }
    }
    state.db.saved_styles()
}

#[tauri::command]
pub fn saved_styles(
    state: State<'_, SharedState>,
    req: SavedStyleRequest,
) -> AppResult<QuickStyleCatalog> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_saved_styles(&mut guard, req)
}

/// 内置主题目录（标识 + 各个配色方案；顶上的配色是默认方案的）。
pub fn handle_theme_catalog() -> Vec<ThemeSummary> {
    theme::catalog()
}

/// 某个主题某一组方案的快速样式（图形 / 连接线 / 文本框三类）；`theme` 没给或是默认主题时取默认主题，
/// `scheme` 没给是第 0 组。主题或方案不存在报 `invalid_input`。只读，不需要打开文档。
pub fn handle_quick_style_catalog(req: QuickStyleRequest) -> AppResult<QuickStyleCatalog> {
    let theme = match req.theme.as_deref() {
        None | Some("") | Some("default") => theme::find("default"),
        Some(id) => theme::find(id),
    }
    .ok_or_else(|| {
        AppError::InvalidInput(format!("没有名为 {} 的主题", req.theme.unwrap_or_default()))
    })?;
    let index = req.scheme.unwrap_or(0);
    let scheme = theme.scheme(index).ok_or_else(|| {
        AppError::InvalidInput(format!("主题 {} 没有下标为 {index} 的配色方案", theme.id))
    })?;
    Ok(theme::quick_styles(scheme))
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
                onto: None,
            },
        )
        .expect("插入");
        state
    }

    fn apply_theme(state: &mut EngineState, theme: &str, scheme: Option<u32>) -> SceneDto {
        handle_theme_apply(
            state,
            ThemeRequest {
                extras: None,
                theme: theme.to_string(),
                zoom: 1.0,
                scheme,
            },
        )
        .expect("套用主题")
    }

    fn scene_of(state: &EngineState) -> SceneDto {
        crate::commands::doc::handle_scene_get(state, SceneRequest { zoom: 1.0 }).expect("读场景")
    }

    fn recorded(scene: &SceneDto) -> Option<(String, u32)> {
        scene
            .doc
            .theme
            .as_ref()
            .map(|theme| (theme.id.clone(), theme.scheme))
    }

    #[test]
    fn preview_matches_apply_without_altering_the_editor() {
        let mut state = state_with_rect();
        let before = serde_json::to_value(scene_of(&state)).unwrap();
        let request = |scheme| ThemeRequest {
            extras: None,
            theme: "business".into(),
            scheme: Some(scheme),
            zoom: 1.0,
        };
        let preview = handle_theme_preview(&mut state, request(1)).unwrap();
        assert!(handle_theme_preview(&mut state, request(999)).is_err());
        assert_eq!(serde_json::to_value(scene_of(&state)).unwrap(), before);
        let applied = handle_theme_apply(&mut state, request(1)).unwrap();
        assert_eq!(
            serde_json::to_value(preview.items).unwrap(),
            serde_json::to_value(applied.items).unwrap()
        );
        assert_eq!(
            applied.history.unwrap().undo.len(),
            before["history"]["undo"].as_array().unwrap().len() + 1
        );
    }

    #[test]
    fn theme_recolors_the_page_and_is_undoable() {
        let mut state = state_with_rect();
        let scene = apply_theme(&mut state, "violet", None);
        assert_eq!(scene.items[0].fill.as_deref(), Some("#f8f4fd"));
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let scene = scene_of(&state);
        assert_eq!(
            scene.items[0].fill.as_deref(),
            Some("#ffffff"),
            "撤销回到原色"
        );
    }

    #[test]
    fn unknown_theme_is_an_input_error() {
        let mut state = state_with_rect();
        let err = handle_theme_apply(
            &mut state,
            ThemeRequest {
                extras: None,
                theme: "nope".to_string(),
                zoom: 1.0,
                scheme: None,
            },
        )
        .expect_err("未知主题");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn applying_a_theme_records_it_and_its_scheme_in_the_document() {
        let mut state = state_with_rect();
        // 新文档没记主题
        assert_eq!(scene_of(&state).doc.theme, None);
        let scene = apply_theme(&mut state, "business", None);
        assert_eq!(
            recorded(&scene),
            Some(("business".to_string(), 0)),
            "默认第 0 组"
        );
        assert_eq!(scene.items[0].fill.as_deref(), Some("#e8f1fd"));

        // 指定第 1 组：页面换一套颜色，文档记的方案跟着变
        let scene = apply_theme(&mut state, "business", Some(1));
        assert_eq!(recorded(&scene), Some(("business".to_string(), 1)));
        assert_eq!(scene.items[0].fill.as_deref(), Some("#16243a"));
        assert_eq!(scene.items[0].stroke, "#a9c8f2");

        // 不给方案、文档记的还是这套主题：沿用第 1 组；换了主题：从第 0 组开始
        let scene = apply_theme(&mut state, "business", None);
        assert_eq!(
            recorded(&scene),
            Some(("business".to_string(), 1)),
            "沿用当前方案"
        );
        assert_eq!(scene.items[0].fill.as_deref(), Some("#16243a"));
        let scene = apply_theme(&mut state, "warm", None);
        assert_eq!(
            recorded(&scene),
            Some(("warm".to_string(), 0)),
            "换了主题用第 0 组"
        );
        assert_eq!(scene.items[0].fill.as_deref(), Some("#fff8ef"));
    }

    #[test]
    fn out_of_range_scheme_is_an_input_error_and_leaves_the_document_alone() {
        // 全新文档（还没画过东西）：撤销栈是空的，才能断言「失败的套用不入栈」
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let before = scene_of(&state);
        assert!(!before.doc.can_undo);
        let err = handle_theme_apply(
            &mut state,
            ThemeRequest {
                extras: None,
                theme: "business".to_string(),
                zoom: 1.0,
                scheme: Some(5),
            },
        )
        .expect_err("方案越界");
        assert_eq!(err.code(), "invalid_input");
        let after = scene_of(&state);
        assert_eq!(after.doc.theme, before.doc.theme);
        assert!(!after.doc.can_undo, "失败的套用不入撤销栈");
    }

    #[test]
    fn undo_takes_the_page_colors_and_the_recorded_theme_back_together() {
        let mut state = state_with_rect();
        apply_theme(&mut state, "fresh", None);
        let scheme_two = apply_theme(&mut state, "business", Some(1));
        assert_eq!(recorded(&scheme_two), Some(("business".to_string(), 1)));
        assert_eq!(scheme_two.items[0].fill.as_deref(), Some("#16243a"));

        // 撤销：颜色回到上一套主题，文档记的主题与方案一起回去
        let undone = crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 })
            .expect("撤销");
        assert_eq!(recorded(&undone), Some(("fresh".to_string(), 0)));
        assert_eq!(undone.items[0].fill.as_deref(), Some("#f2fbf4"));
        // 再撤销一次回到没套过主题
        let undone = crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 })
            .expect("撤销");
        assert_eq!(undone.doc.theme, None);
        assert_eq!(undone.items[0].fill.as_deref(), Some("#ffffff"));
        // 重做：两步都回来
        let redone = crate::commands::edit::handle_redo(&mut state, SceneRequest { zoom: 1.0 })
            .expect("重做");
        assert_eq!(recorded(&redone), Some(("fresh".to_string(), 0)));
        let redone = crate::commands::edit::handle_redo(&mut state, SceneRequest { zoom: 1.0 })
            .expect("重做");
        assert_eq!(recorded(&redone), Some(("business".to_string(), 1)));
        assert_eq!(redone.items[0].fill.as_deref(), Some("#16243a"));
    }

    #[test]
    fn applying_a_theme_on_an_empty_page_is_still_recorded_and_undoable() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let scene = apply_theme(&mut state, "night", Some(1));
        assert!(scene.items.is_empty(), "空页上没有东西可上色");
        assert_eq!(recorded(&scene), Some(("night".to_string(), 1)));
        assert!(scene.doc.can_undo, "只有文档记的主题变了，也算一步");
        // 再套一次同样的主题与方案：什么都没变，不入撤销栈
        let again = apply_theme(&mut state, "night", Some(1));
        assert_eq!(recorded(&again), Some(("night".to_string(), 1)));
        assert_eq!(again.doc.can_undo, scene.doc.can_undo);
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(scene_of(&state).doc.theme, None, "撤销后不再记主题");
    }

    #[test]
    fn the_recorded_theme_is_saved_and_comes_back_when_the_document_is_reopened() {
        let mut state = state_with_rect();
        apply_theme(&mut state, "violet", Some(1));
        // 落库：内存库里的文档行带着主题与方案
        let id = state.editor.as_ref().expect("编辑器").doc.id.clone();
        let stored = state.db.load_document(&id).expect("读库").expect("已落库");
        let stored = stored.theme.expect("库里记着主题");
        assert_eq!((stored.id.as_str(), stored.scheme), ("violet", 1));

        // 关掉标签再从「打开」里找回来：场景带出同一套主题与方案
        crate::commands::doc::handle_doc_close(
            &mut state,
            crate::engine::dto::DocCloseRequest {
                id: id.clone(),
                zoom: 1.0,
                successor_id: None,
            },
        )
        .expect("关闭");
        let opened = crate::commands::doc::handle_doc_open(
            &mut state,
            crate::engine::dto::DocOpenRequest { id, zoom: 1.0 },
        )
        .expect("打开");
        assert_eq!(recorded(&opened.scene), Some(("violet".to_string(), 1)));
    }

    #[test]
    fn a_document_whose_recorded_theme_is_unknown_still_opens() {
        // 库里记的主题标识在当前版本里已经没有了（或方案下标越界）：文档照常打开，摘要原样带出，
        // 再套主题时不会被旧值带偏
        let mut state = state_with_rect();
        apply_theme(&mut state, "business", Some(1));
        let editor = state.editor.as_mut().expect("编辑器");
        editor.doc.theme = Some(AppliedTheme {
            id: "gone".to_string(),
            scheme: 9,
        });
        assert_eq!(
            recorded(&scene_of(&state)),
            Some(("gone".to_string(), 9)),
            "摘要原样带出，界面自己退回默认主题"
        );
        let scene = apply_theme(&mut state, "business", None);
        assert_eq!(recorded(&scene), Some(("business".to_string(), 0)));
    }

    #[test]
    fn saved_styles_are_local_deduplicated_and_independent_from_history() {
        let mut state = state_with_rect();
        let before = scene_of(&state);
        let element = before.items[0].id.clone();
        let save = || SavedStyleRequest::Save {
            element: element.clone(),
        };
        let saved = handle_saved_styles(&mut state, save()).unwrap();
        assert_eq!(saved.shape.len(), 1);
        assert_eq!(saved.shape[0].fill.color, before.items[0].fill);
        assert_eq!(handle_saved_styles(&mut state, save()).unwrap(), saved);
        let rename = |name: &str| SavedStyleRequest::Rename {
            id: saved.shape[0].id.clone(),
            name: name.into(),
        };
        for invalid in [" ", "含\n换行", &"字".repeat(61)] {
            assert!(handle_saved_styles(&mut state, rename(invalid)).is_err());
        }
        assert!(handle_saved_styles(
            &mut state,
            SavedStyleRequest::Rename {
                id: "missing".into(),
                name: "样式".into()
            }
        )
        .is_err());
        let saved = handle_saved_styles(&mut state, rename("  浅色标题 ")).unwrap();
        assert_eq!(saved.shape[0].name.as_deref(), Some("浅色标题"));
        assert_eq!(handle_saved_styles(&mut state, save()).unwrap(), saved);
        assert!(handle_saved_styles(
            &mut state,
            SavedStyleRequest::Save {
                element: "missing".into()
            }
        )
        .is_err());
        assert_eq!(scene_of(&state).history, before.history);
        state.editor = None;
        assert_eq!(
            handle_saved_styles(&mut state, SavedStyleRequest::List).unwrap(),
            saved
        );
        let cleared = handle_saved_styles(
            &mut state,
            SavedStyleRequest::Remove {
                id: saved.shape[0].id.clone(),
            },
        )
        .unwrap();
        assert!(cleared.shape.is_empty());
    }

    #[test]
    fn quick_style_catalog_follows_the_requested_theme_and_defaults() {
        // 没给主题 / 给了默认主题：都是默认配色
        let implicit = handle_quick_style_catalog(QuickStyleRequest::default()).expect("目录");
        let explicit = handle_quick_style_catalog(QuickStyleRequest {
            theme: Some("default".to_string()),
            scheme: None,
        })
        .expect("目录");
        assert_eq!(implicit, explicit);
        assert!(implicit.shape.len() >= 8);
        assert!(implicit.connector.len() >= 8);
        assert!(implicit.text.len() >= 8);
        // 套了主题之后换一套
        let business = handle_quick_style_catalog(QuickStyleRequest {
            theme: Some("business".to_string()),
            scheme: None,
        })
        .expect("目录");
        assert_ne!(business, implicit);
        assert_eq!(
            business
                .shape
                .iter()
                .find(|item| item.id == "solid")
                .unwrap()
                .fill
                .color
                .as_deref(),
            Some("#0b5ed7"),
            "主色实底用主题的主色"
        );
        // 未知主题是输入错误
        let err = handle_quick_style_catalog(QuickStyleRequest {
            theme: Some("nope".to_string()),
            scheme: None,
        })
        .expect_err("未知主题");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn quick_style_catalog_follows_the_requested_scheme() {
        // 同一套主题的两组方案各有各的快速样式：第 1 组的主色实底与第 0 组不同
        let light = handle_quick_style_catalog(QuickStyleRequest {
            theme: Some("business".to_string()),
            scheme: Some(0),
        })
        .expect("目录");
        let dark = handle_quick_style_catalog(QuickStyleRequest {
            theme: Some("business".to_string()),
            scheme: Some(1),
        })
        .expect("目录");
        assert_eq!(
            light
                .shape
                .iter()
                .find(|item| item.id == "solid")
                .unwrap()
                .fill
                .color
                .as_deref(),
            Some("#0b5ed7")
        );
        assert_eq!(
            dark.shape
                .iter()
                .find(|item| item.id == "solid")
                .unwrap()
                .fill
                .color
                .as_deref(),
            Some("#3f7ed8")
        );
        assert_ne!(light, dark);
        // 方案越界是输入错误
        let err = handle_quick_style_catalog(QuickStyleRequest {
            theme: Some("business".to_string()),
            scheme: Some(3),
        })
        .expect_err("方案越界");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn catalog_and_font_families_are_available() {
        assert_eq!(handle_theme_catalog().len(), theme::THEMES.len());
        let state = EngineState::in_memory();
        assert!(!handle_font_families(&state).expect("字体").is_empty());
    }
}
