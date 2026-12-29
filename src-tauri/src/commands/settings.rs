//! 应用设置命令：`app_settings_get` / `app_settings_set`。
//!
//! `handle_*` 是与传输层无关的处理函数（只拿 `EngineState`）；`#[tauri::command]`
//! 只负责取状态锁后转调，浏览器联调桥调用的是同一批 `handle_*`。
//!
//! 设置不是文档状态：写库不进撤销栈，也不触发文档的自动保存。设置项接在哪里用，
//! 这里的测试逐条钉着（默认文字 / 形状 / 连接线 / 页面、撤销层数）。

use tauri::State;

use crate::engine::dto::{AppSettings, StyleDefaultRequest};
use crate::error::AppResult;
use crate::store::{EngineState, SharedState};

#[derive(serde::Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ViewPreferences.ts")]
pub struct ViewPreferences {
    pub edits: Vec<(String, Option<String>)>,
}

pub fn handle_view_preferences(
    state: &mut EngineState,
    req: ViewPreferences,
) -> AppResult<Vec<(String, String)>> {
    state.db.view_preferences(&req.edits)
}

#[tauri::command]
pub fn view_preferences(
    state: State<'_, SharedState>,
    req: ViewPreferences,
) -> AppResult<Vec<(String, String)>> {
    handle_view_preferences(
        &mut *state
            .lock()
            .map_err(|_| crate::error::AppError::StateLock)?,
        req,
    )
}

/// 当前生效的应用设置（状态里的缓存：打开库时从 `app_settings` 表读进来）。
pub fn handle_app_settings_get(state: &EngineState) -> AppResult<AppSettings> {
    Ok(state.settings.clone())
}

/// 整体写回应用设置：先落库，再刷新缓存——落库失败时缓存不动，内存与库里的设置始终一致。
/// 越界的值先夹到合法范围，返回的是最终生效的那一份。
///
/// 撤销层数对已经打开的文档立即生效；文字 / 形状 / 连接线 / 页面的默认值在下一次新建时用上，
/// 已经画好的内容不变。
pub fn handle_app_settings_set(
    state: &mut EngineState,
    settings: AppSettings,
) -> AppResult<AppSettings> {
    let has_bindings = settings
        .key_bindings
        .as_ref()
        .is_some_and(|keys| !keys.is_empty());
    let mut settings = settings.normalized();
    if settings.mcp_enabled {
        if settings
            .mcp_token
            .as_deref()
            .is_none_or(|token| token.len() < 16)
        {
            settings.mcp_token = Some(format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            ));
        }
    } else {
        settings.mcp_token = None;
    }
    // 读取旧库时容错，写入不合法的自定义键位时则保留上一份，不能误当作恢复默认。
    if has_bindings && settings.key_bindings.is_none() {
        return Err(crate::error::AppError::InvalidInput(
            "自定义快捷键数量或长度超限".into(),
        ));
    }
    state.db.save_app_settings(&settings)?;
    state.settings = settings.clone();
    if let Some(editor) = state.editor.as_mut() {
        editor.history.set_limit(settings.history_limit as usize);
    }
    crate::mcp::sync_desktop(settings.mcp_enabled, settings.mcp_token.clone());
    Ok(settings)
}

pub fn handle_style_default_set(
    state: &mut EngineState,
    req: StyleDefaultRequest,
) -> AppResult<AppSettings> {
    let mut next = state.settings.clone();
    match req {
        StyleDefaultRequest::Connector { style } => next.connector = style,
        StyleDefaultRequest::Font { family } => next.text.font_family = family,
    }
    handle_app_settings_set(state, next)
}

#[tauri::command]
pub fn style_default_set(
    state: State<'_, SharedState>,
    req: StyleDefaultRequest,
) -> AppResult<AppSettings> {
    let mut guard = state
        .lock()
        .map_err(|_| crate::error::AppError::StateLock)?;
    handle_style_default_set(&mut guard, req)
}

#[tauri::command]
pub fn app_settings_get(state: State<'_, SharedState>) -> AppResult<AppSettings> {
    let guard = state
        .lock()
        .map_err(|_| crate::error::AppError::StateLock)?;
    handle_app_settings_get(&guard)
}

#[tauri::command]
pub fn app_settings_set(
    state: State<'_, SharedState>,
    settings: AppSettings,
) -> AppResult<AppSettings> {
    let mut guard = state
        .lock()
        .map_err(|_| crate::error::AppError::StateLock)?;
    handle_app_settings_set(&mut guard, settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::arrange::{handle_connector_insert, handle_page};
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::{handle_element_insert, handle_gesture_begin, handle_text_insert};
    use crate::commands::style::{handle_text_commit, handle_text_style_set};
    use crate::engine::dto::{
        ConnectorInsertRequest, DefaultConnectorSettings, DefaultPageSettings,
        DefaultShapeSettings, DefaultTextSettings, GestureBeginRequest, GestureKind,
        InsertShapeRequest, NewDocRequest, PageAction, PageOrientation, PageRequest,
        TextCommitRequest, TextInsertRequest, TextStylePatch, TextStyleRequest,
    };
    use crate::engine::geom::Point;
    use crate::engine::model::TextAlign;
    use crate::engine::model::{
        Arrowhead, ConnectorKind, DashStyle, Element, Endpoint, FillKind, LineStyle, ShapeKind,
    };

    /// 改过的设置：每一项都动了，默认值里挑不出相同的值。
    fn changed() -> AppSettings {
        AppSettings {
            text: DefaultTextSettings {
                font_family: "PingFang SC".to_string(),
                font_size: 14.0,
                color: "#017fff".to_string(),
                bold: true,
                italic: true,
                underline: true,
            },
            shape: DefaultShapeSettings {
                fill_color: "#d9ecff".to_string(),
                stroke_color: "#0b5ed7".to_string(),
            },
            connector: DefaultConnectorSettings {
                kind: ConnectorKind::Curved,
                end_arrow: Arrowhead::Open,
                width: 2.5,
                dash: DashStyle::Dash,
            },
            page: DefaultPageSettings {
                size: "Letter".to_string(),
                orientation: PageOrientation::Portrait,
            },
            history_limit: 120,
            key_bindings: None,
            dictionary: None,
            freehand_smoothing: false,
            mcp_enabled: false,
            mcp_token: None,
        }
    }

    #[test]
    fn shortcut_bindings_roundtrip_and_reject_overflow_without_reset() {
        let mut state = EngineState::in_memory();
        let mut settings = changed();
        let keys: Vec<_> = (0..256)
            .map(|i| (format!("command.{i}"), format!("key.{i}")))
            .collect();
        settings.key_bindings = Some(keys);
        let saved = set(&mut state, settings.clone());
        assert_eq!(saved, settings);
        settings
            .key_bindings
            .as_mut()
            .unwrap()
            .push(("extra".into(), "mod+j".into()));
        assert!(handle_app_settings_set(&mut state, settings.clone()).is_err());
        settings.key_bindings = Some(vec![("a".repeat(65), "mod+j".into())]);
        assert!(handle_app_settings_set(&mut state, settings.clone()).is_err());
        assert_eq!(state.settings, saved);
        assert_eq!(state.db.load_app_settings().unwrap(), saved);
        settings.key_bindings = Some(vec![]);
        assert!(set(&mut state, settings).key_bindings.is_none());
    }

    fn set(state: &mut EngineState, settings: AppSettings) -> AppSettings {
        handle_app_settings_set(state, settings).expect("写入设置")
    }

    /// 新建文档（当前没有文档时）。
    fn new_doc(state: &mut EngineState) {
        if state.editor.is_none() {
            handle_doc_new(state, NewDocRequest::default()).expect("新建文档");
        }
    }

    fn insert_shape(state: &mut EngineState, shape: ShapeKind) -> String {
        new_doc(state);
        let scene = handle_element_insert(
            state,
            InsertShapeRequest {
                shape,
                x: 100.0,
                y: 100.0,
                width: 100.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入图形");
        // 插入后自动选中的就是新图形
        scene.selection.expect("选中").ids[0].clone()
    }

    /// 当前页上指定 id 的元素。
    fn element_of(state: &EngineState, id: &str) -> Element {
        state
            .editor
            .as_ref()
            .expect("编辑器")
            .doc
            .pages
            .iter()
            .flat_map(|page| page.elements.iter())
            .find(|element| element.base().id == id)
            .expect("元素")
            .clone()
    }

    // ---- 读写与缓存 ----

    #[test]
    fn get_returns_the_defaults_on_a_fresh_state() {
        let state = EngineState::in_memory();
        assert_eq!(
            handle_app_settings_get(&state).expect("读取设置"),
            AppSettings::default()
        );
    }

    #[test]
    fn set_persists_to_the_database_and_refreshes_the_cache() {
        let mut state = EngineState::in_memory();
        let saved = set(&mut state, changed());
        assert_eq!(saved, changed());
        // 缓存刷新了
        assert_eq!(
            handle_app_settings_get(&state).expect("读取设置"),
            changed()
        );
        // 也真的落库了
        assert_eq!(
            state.db.load_app_settings().expect("读库"),
            changed(),
            "设置要落进 app_settings 表"
        );
    }

    #[test]
    fn set_normalizes_out_of_range_values_before_storing() {
        let mut state = EngineState::in_memory();
        let saved = set(
            &mut state,
            AppSettings {
                history_limit: 0,
                shape: DefaultShapeSettings {
                    fill_color: "oops".to_string(),
                    stroke_color: "#191919".to_string(),
                },
                ..AppSettings::default()
            },
        );
        assert_eq!(saved.history_limit, crate::engine::dto::MIN_HISTORY_LIMIT);
        assert_eq!(saved.shape.fill_color, "#ffffff");
        assert_eq!(state.settings, saved, "缓存里是夹过的值");
        assert_eq!(state.db.load_app_settings().expect("读库"), saved);
    }

    #[test]
    fn settings_are_read_back_when_the_state_is_created() {
        // 缓存是「打开库时读一次」：库里已有的设置，建状态时就带进来，不用谁再调一次读取
        let mut db = crate::database::Database::open_in_memory().expect("memory db");
        db.save_app_settings(&changed()).expect("写库");
        let state = EngineState::new(db);
        assert_eq!(state.settings, changed());
    }

    #[test]
    fn design_choices_only_change_future_defaults() {
        let mut state = EngineState::in_memory();
        new_doc(&mut state);
        set(&mut state, changed());
        let before = crate::commands::scene_snapshot(&state, 1.0).unwrap();
        let mut expected = changed();
        expected.text.font_family = "Example".into();
        let updated = handle_style_default_set(
            &mut state,
            StyleDefaultRequest::Font {
                family: " Example ".into(),
            },
        )
        .unwrap();
        assert_eq!(updated, expected);
        expected.connector = DefaultConnectorSettings::default();
        handle_style_default_set(
            &mut state,
            StyleDefaultRequest::Connector {
                style: expected.connector.clone(),
            },
        )
        .unwrap();
        assert_eq!(state.db.load_app_settings().unwrap(), expected);
        let after = crate::commands::scene_snapshot(&state, 1.0).unwrap();
        assert_eq!(after.connector_defaults, Some(expected.connector));
        assert_eq!(after.text_defaults, expected.text.text_style());
        assert_eq!(after.history, before.history);
        assert_eq!(after.items, before.items);
        assert_eq!(after.selection, before.selection);
    }

    // ---- 默认文字 ----

    #[test]
    fn scene_text_defaults_follow_the_settings() {
        let mut state = EngineState::in_memory();
        new_doc(&mut state);
        let scene = crate::commands::scene_snapshot(&state, 1.0).expect("场景");
        assert_eq!(
            scene.text_defaults,
            DefaultTextSettings::default().text_style()
        );

        set(&mut state, changed());
        let scene = crate::commands::scene_snapshot(&state, 1.0).expect("场景");
        let text = &changed().text;
        assert_eq!(scene.text_defaults.font_family, text.font_family);
        assert_eq!(scene.text_defaults.font_size, text.font_size);
        assert_eq!(scene.text_defaults.color, text.color);
        assert!(scene.text_defaults.bold && scene.text_defaults.italic);
        assert!(scene.text_defaults.underline);
        // 没在「默认文字」里设的项（对齐、行距）仍是模型的初始值
        assert_eq!(scene.text_defaults.align, TextAlign::Center);
    }

    #[test]
    fn new_text_boxes_use_the_default_text_style() {
        let mut state = EngineState::in_memory();
        set(&mut state, changed());
        new_doc(&mut state);
        let scene = handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 100.0,
                y: 100.0,
                width: 160.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("插入文本框");
        let id = &scene.selection.as_ref().expect("选中").ids[0];
        let Element::Text(text) = element_of(&state, id) else {
            panic!("应是文本框")
        };
        assert_eq!(text.text.style, changed().text.text_style());
    }

    #[test]
    fn a_shape_without_text_takes_the_default_text_style_as_its_base() {
        let mut state = EngineState::in_memory();
        set(&mut state, changed());
        let id = insert_shape(&mut state, ShapeKind::Rectangle);

        // 只改字号：字体、颜色、加粗这些没给的项来自默认文字，不是模型的初始值
        handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    font_size: Some(18.0),
                    ..empty_text_patch()
                },
                zoom: 1.0,
                wrap: None,
                auto_fit: None,
            },
        )
        .expect("文字样式");
        let Element::Shape(shape) = element_of(&state, &id) else {
            panic!("应是图形")
        };
        let style = shape.text.as_ref().expect("挂上了空文字").style.clone();
        assert_eq!(style.font_size, 18.0);
        assert_eq!(style.font_family, "PingFang SC");
        assert_eq!(style.color, "#017fff");
        assert!(style.bold);

        // 直接在图形里输入文字（没先设过字体）：新建的文字同样用默认文字
        let mut fresh = EngineState::in_memory();
        set(&mut fresh, changed());
        let id = insert_shape(&mut fresh, ShapeKind::Rectangle);
        handle_text_commit(
            &mut fresh,
            TextCommitRequest {
                id: id.clone(),
                content: "开始".to_string(),
                zoom: 1.0,
            },
        )
        .expect("提交文字");
        let Element::Shape(shape) = element_of(&fresh, &id) else {
            panic!("应是图形")
        };
        assert_eq!(
            shape.text.as_ref().expect("有文字").style,
            changed().text.text_style()
        );
    }

    fn empty_text_patch() -> TextStylePatch {
        TextStylePatch::default()
    }

    // ---- 默认形状 ----

    #[test]
    fn new_shapes_use_the_default_shape_colors() {
        let mut state = EngineState::in_memory();
        set(&mut state, changed());
        let id = insert_shape(&mut state, ShapeKind::Rectangle);
        let Element::Shape(shape) = element_of(&state, &id) else {
            panic!("应是图形")
        };
        assert_eq!(shape.style.fill.color.as_deref(), Some("#d9ecff"));
        assert_eq!(shape.style.stroke.color, "#0b5ed7");
        assert_eq!(
            shape.style.stroke.width, 1.0,
            "线宽不归「默认形状」管，保持原值"
        );

        // 线形符号（大括号这类）照旧不填充，只换线条颜色
        let brace = insert_shape(&mut state, ShapeKind::BraceLeft);
        let Element::Shape(shape) = element_of(&state, &brace) else {
            panic!("应是图形")
        };
        assert_eq!(shape.style.fill.kind, FillKind::None);
        assert_eq!(shape.style.fill.color, None);
        assert_eq!(shape.style.stroke.color, "#0b5ed7");
    }

    // ---- 默认连接线 ----

    #[test]
    fn connector_insert_takes_arrow_width_and_dash_from_the_settings() {
        let mut state = EngineState::in_memory();
        set(&mut state, changed());
        new_doc(&mut state);
        let scene = handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point { x: 10.0, y: 10.0 },
                end: Point { x: 90.0, y: 50.0 },
                // 请求里显式给了线型：照请求走，默认线型只管没指定的时候
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("插入连接线");
        let id = &scene.selection.as_ref().expect("选中").ids[0];
        let Element::Connector(connector) = element_of(&state, id) else {
            panic!("应是连接线")
        };
        assert_eq!(connector.connector, ConnectorKind::Straight);
        assert_eq!(connector.style.width, 2.5);
        assert_eq!(connector.style.dash, DashStyle::Dash);
        assert_eq!(connector.style.end_arrow, Arrowhead::Open);
        assert_eq!(connector.style.begin_arrow, Arrowhead::None);
    }

    #[test]
    fn the_connect_gesture_takes_kind_arrow_width_and_dash_from_the_settings() {
        let mut state = EngineState::in_memory();
        set(&mut state, changed());
        new_doc(&mut state);
        let scene = handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Connect {
                    start: Endpoint::Free {
                        point: Point { x: 10.0, y: 10.0 },
                    },
                    connector: None,
                    plain: None,
                    avoid: None,
                    freehand: None,
                },
                x: 10.0,
                y: 10.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始拉线");
        let id = &scene.selection.as_ref().expect("选中").ids[0];
        let Element::Connector(connector) = element_of(&state, id) else {
            panic!("应是连接线")
        };
        assert_eq!(connector.connector, ConnectorKind::Curved);
        assert_eq!(connector.style, changed().connector.line_style());
    }

    #[test]
    fn connector_defaults_match_the_old_hard_coded_values() {
        // 没改过设置时：连接线工具拉出来的仍是直角线、终点三角箭头，与引入设置之前一致
        let mut state = EngineState::in_memory();
        new_doc(&mut state);
        let scene = handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Connect {
                    start: Endpoint::Free {
                        point: Point { x: 10.0, y: 10.0 },
                    },
                    connector: None,
                    plain: None,
                    avoid: None,
                    freehand: None,
                },
                x: 10.0,
                y: 10.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开始拉线");
        let id = &scene.selection.as_ref().expect("选中").ids[0];
        let Element::Connector(connector) = element_of(&state, id) else {
            panic!("应是连接线")
        };
        assert_eq!(connector.connector, ConnectorKind::Orthogonal);
        assert_eq!(connector.style, LineStyle::default());
    }

    // ---- 默认页面 ----

    #[test]
    fn new_documents_and_added_pages_use_the_default_page_size() {
        let mut state = EngineState::in_memory();
        set(&mut state, changed());
        let scene = handle_doc_new(&mut state, NewDocRequest::default()).expect("新建文档");
        // Letter 纵向 612×792
        assert_eq!((scene.page.width, scene.page.height), (612.0, 792.0));
        assert_eq!(
            state.db.load_document(&scene.doc.id).expect("读库"),
            state.editor.as_ref().map(|editor| editor.doc.clone()),
            "新文档的页面尺寸随文档落库"
        );

        // 「加页」的新页面与默认页面同尺寸
        let scene = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Add,
                zoom: 1.0,
            },
        )
        .expect("加页");
        assert_eq!((scene.page.width, scene.page.height), (612.0, 792.0));
        assert_eq!(scene.pages.len(), 2);

        // 没改过设置：仍是 A4 横向
        let mut fresh = EngineState::in_memory();
        let scene = handle_doc_new(&mut fresh, NewDocRequest::default()).expect("新建文档");
        assert_eq!((scene.page.width, scene.page.height), (842.0, 595.0));
    }

    // ---- 撤销层数 ----

    fn commit_three_inserts(state: &mut EngineState) {
        for index in 0..3 {
            handle_element_insert(
                state,
                InsertShapeRequest {
                    shape: ShapeKind::Rectangle,
                    x: 100.0 * index as f64,
                    y: 100.0,
                    width: 40.0,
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
        }
    }

    #[test]
    fn the_history_limit_caps_the_undo_stack_of_documents_opened_after_the_change() {
        let mut state = EngineState::in_memory();
        set(
            &mut state,
            AppSettings {
                history_limit: 2,
                ..AppSettings::default()
            },
        );
        new_doc(&mut state);
        commit_three_inserts(&mut state);
        let history = &state.editor.as_ref().expect("编辑器").history;
        assert_eq!(history.depth(), 2, "撤销栈只留 2 步");
        assert_eq!(history.limit(), 2);
    }

    #[test]
    fn the_history_limit_applies_to_an_already_open_document() {
        let mut state = EngineState::in_memory();
        new_doc(&mut state);
        commit_three_inserts(&mut state);
        assert_eq!(state.editor.as_ref().expect("编辑器").history.depth(), 3);

        // 文档开着的时候把层数改成 1：已经入栈的步骤马上按新上限丢
        set(
            &mut state,
            AppSettings {
                history_limit: 1,
                ..AppSettings::default()
            },
        );
        let history = &state.editor.as_ref().expect("编辑器").history;
        assert_eq!(history.limit(), 1);
        assert_eq!(history.depth(), 1, "多出来的旧步骤立即丢掉");
    }

    #[test]
    fn without_any_change_the_history_limit_is_the_old_default() {
        let mut state = EngineState::in_memory();
        new_doc(&mut state);
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.limit(),
            crate::engine::history::DEFAULT_HISTORY_LIMIT
        );
    }

    #[test]
    fn mcp_switch_generates_a_token_on_enable_and_clears_it_on_disable() {
        let mut state = EngineState::in_memory();
        let mut want = state.settings.clone();
        want.mcp_enabled = true;
        want.mcp_token = None;
        let saved = handle_app_settings_set(&mut state, want).expect("打开 MCP");
        let token = saved.mcp_token.clone().expect("自动生成访问令牌");
        assert!(token.len() >= 32, "{token}");
        assert_eq!(
            state.db.load_app_settings().unwrap().mcp_token,
            Some(token.clone())
        );
        // 已开着时保留同一个令牌（界面保存其它设置不会换令牌）
        let mut again = saved.clone();
        again.history_limit = 40;
        let saved = handle_app_settings_set(&mut state, again).expect("保存其它设置");
        assert_eq!(saved.mcp_token, Some(token.clone()));
        // 关闭即清掉令牌；再打开会换一个新的
        let mut off = saved.clone();
        off.mcp_enabled = false;
        let saved = handle_app_settings_set(&mut state, off).expect("关闭 MCP");
        assert!(saved.mcp_token.is_none());
        assert!(state.db.load_app_settings().unwrap().mcp_token.is_none());
        let mut on = saved;
        on.mcp_enabled = true;
        let next = handle_app_settings_set(&mut state, on).unwrap();
        assert!(next.mcp_token.is_some());
        assert_ne!(next.mcp_token, Some(token));
    }
}
