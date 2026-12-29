//! 历史命令：一次撤销 / 重做多步（快捷访问栏的撤销 / 重做下拉里点某一行）。
//!
//! 一步的撤销 / 重做在 `edit.rs`（`undo` / `redo`，快捷键走的也是那两条）；这里是它们的多次
//! 连做：每一步照常出栈、搬去另一条栈，先后次序保留——对用户是一次操作，撤销栈里中间的步骤
//! 一条不丢，之后可以一步一步重做回去，也可以再一次跳回来。
//!
//! 历史下拉的步骤清单随每个场景下发（`SceneDto.history`，见 `commands::scene_snapshot`）。

use tauri::State;

use crate::commands::edit::{abandon_gesture, after_history_step};
use crate::commands::{commit_autosave, editor_of_mut, scene_snapshot};
use crate::engine::dto::{
    ArrangeAction, GestureBeginRequest, GestureKind, HistoryJumpRequest, HistoryTop, SceneDto,
};
use crate::engine::history::History;
use crate::engine::history_kind::HistoryKind;
use crate::error::AppResult;
use crate::store::{EngineState, SharedState};

/// 手势落成的那一步是什么：手势 diff 出来只是「元素变了 / 多了几个」，是拖动还是拖动复制、
/// 是新拉一条线还是改接端点，只有发起手势的命令知道。框选不入历史，种类给不上。
pub(crate) fn gesture_history_kind(req: &GestureBeginRequest) -> HistoryKind {
    match &req.kind {
        GestureKind::Move { .. } => {
            if req.copy.unwrap_or(false) {
                HistoryKind::Duplicate
            } else {
                HistoryKind::Move
            }
        }
        GestureKind::Resize { .. } => HistoryKind::Resize,
        GestureKind::Rotate { .. } => HistoryKind::Rotate,
        GestureKind::Marquee { .. } | GestureKind::Lasso { .. } => HistoryKind::Edit,
        GestureKind::Connect { .. } => HistoryKind::ConnectorInsert,
        GestureKind::Endpoint { .. } => HistoryKind::ConnectorEndpoint,
        GestureKind::Bend { .. } | GestureKind::RouteEdit { .. } => HistoryKind::ConnectorWaypoint,
        // 拖图形上的自定义连接点：改的是图形自身，按「编辑」记
        GestureKind::Port { .. } | GestureKind::TextBlock { .. } => HistoryKind::Edit,
        GestureKind::Crop { .. } => HistoryKind::Crop,
    }
}

/// 排列操作落成的那一步是什么：对齐 / 分布与移动同形（都只改位置），得由命令给；
/// 其余排列操作按变更内容就判得出来（翻转、锁定、组合、层级……），返回 `None`。
pub(crate) fn arrange_history_kind(action: &ArrangeAction) -> Option<HistoryKind> {
    use crate::engine::lanes::LaneAction;
    match action {
        ArrangeAction::ReplaceMatching { .. } | ArrangeAction::ReplaceShape { .. } => {
            Some(HistoryKind::ArrangeReplaceShape)
        }
        ArrangeAction::Task {
            action: crate::engine::gantt::TaskAction::Duplicate,
            ..
        } => Some(HistoryKind::Duplicate),
        ArrangeAction::Task {
            action: crate::engine::gantt::TaskAction::InsertRow { .. },
            ..
        } => Some(HistoryKind::Insert),
        ArrangeAction::Task {
            action: crate::engine::gantt::TaskAction::RemoveRow,
            ..
        }
        | ArrangeAction::Structure {
            action: crate::engine::structure::Action::RemoveEvent,
        } => Some(HistoryKind::Delete),
        ArrangeAction::Structure {
            action: crate::engine::structure::Action::Event { .. },
        } => Some(HistoryKind::Insert),
        ArrangeAction::Timeline { .. }
        | ArrangeAction::Table { .. }
        | ArrangeAction::Task { .. } => Some(HistoryKind::Edit),
        ArrangeAction::Lane { action } => Some(match action {
            LaneAction::Absorb | LaneAction::Transpose => HistoryKind::Edit,
            LaneAction::Duplicate => HistoryKind::Duplicate,
            LaneAction::Add | LaneAction::Divider { .. } => HistoryKind::Insert,
            _ => HistoryKind::Resize,
        }),
        ArrangeAction::PackContainer { .. }
        | ArrangeAction::BindContents
        | ArrangeAction::SetAutoMembers { .. }
        | ArrangeAction::ReleaseContents
        | ArrangeAction::DetachMember => Some(HistoryKind::Edit),
        ArrangeAction::SetCardPhoto { .. } => Some(HistoryKind::Edit),
        ArrangeAction::SetDataRule { .. } | ArrangeAction::MapCards { .. } => {
            Some(HistoryKind::ShapeData)
        }
        ArrangeAction::ReflowBranch { .. } | ArrangeAction::OutlineLevel { .. } => {
            Some(HistoryKind::Edit)
        }
        ArrangeAction::TopicRelation { .. } => Some(HistoryKind::Insert),
        ArrangeAction::TopicMark { .. }
        | ArrangeAction::SetBranchFold { .. }
        | ArrangeAction::SmartShape { .. }
        | ArrangeAction::Boolean { .. } => Some(HistoryKind::Edit),
        ArrangeAction::Align { .. } => Some(HistoryKind::ArrangeAlign),
        ArrangeAction::Distribute { .. } | ArrangeAction::SetGap { .. } => {
            Some(HistoryKind::ArrangeDistribute)
        }
        ArrangeAction::Spread { .. } => Some(HistoryKind::ArrangeSpread),
        ArrangeAction::CollapseGroup { .. } => Some(HistoryKind::ArrangeCollapse),
        ArrangeAction::ExpandGroup { .. } => Some(HistoryKind::ArrangeExpand),
        _ => None,
    }
}

pub fn handle_undo_to(state: &mut EngineState, req: HistoryJumpRequest) -> AppResult<SceneDto> {
    jump(state, req, false)
}

pub fn handle_redo_to(state: &mut EngineState, req: HistoryJumpRequest) -> AppResult<SceneDto> {
    jump(state, req, true)
}

/// 撤销栈的深度与栈顶那一步的种类、数量是否都对得上 [`HistoryTop`]（三样缺一不可）。
fn top_matches(history: &History, top: &HistoryTop) -> bool {
    history.undo_depth() == top.depth
        && history
            .top()
            .is_some_and(|entry| entry.kind == top.kind && entry.count == top.count)
}

/// 一次撤销 / 重做至多 `req.steps` 步。比栈里有的步数多就到头为止；没有可跳的步骤时文档不动、
/// 也不报错（与栈空时按一次撤销一致）。收尾与一步的撤销 / 重做相同：回到发生修改的那一页、
/// 选择集换成最早那一步改动之后还在页上的元素、落库一次。
///
/// 带了 `expect_top` 时先核对撤销栈的栈顶（撤销提示条按场景摘要算出那一步、随「撤销」交回来）：
/// 对不上说明栈顶已经不是调用方看到的那一步——慢命令在「引擎已提交、场景还没回包」期间又落了
/// 一步，无条件撤会撤错——直接返回场景，不动文档、不落库、不进重做栈。
fn jump(state: &mut EngineState, req: HistoryJumpRequest, redo: bool) -> AppResult<SceneDto> {
    // 只读查看模式：多步撤销 / 重做同样不动文档
    if state.editor.as_ref().is_some_and(|editor| editor.read_only) {
        return scene_snapshot(state, req.zoom);
    }
    if let Some(top) = req.expect_top.as_ref() {
        if !state
            .editor
            .as_ref()
            .is_some_and(|editor| top_matches(&editor.history, top))
        {
            return scene_snapshot(state, req.zoom);
        }
    }
    let modified = {
        let editor = editor_of_mut(state)?;
        abandon_gesture(editor);
        let steps = req.steps as usize;
        let applied = if redo {
            editor.history.redo_to(&mut editor.doc, steps)?
        } else {
            editor.history.undo_to(&mut editor.doc, steps)?
        };
        let modified = applied.is_some();
        after_history_step(editor, applied, redo);
        modified
    };
    // 一步都没跳：文档没变，不必落库
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, req.zoom)
}

#[tauri::command]
pub fn undo_to(state: State<'_, SharedState>, req: HistoryJumpRequest) -> AppResult<SceneDto> {
    let mut guard = state
        .lock()
        .map_err(|_| crate::error::AppError::StateLock)?;
    handle_undo_to(&mut guard, req)
}

#[tauri::command]
pub fn redo_to(state: State<'_, SharedState>, req: HistoryJumpRequest) -> AppResult<SceneDto> {
    let mut guard = state
        .lock()
        .map_err(|_| crate::error::AppError::StateLock)?;
    handle_redo_to(&mut guard, req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::arrange::{
        handle_arrange, handle_clipboard, handle_connected_shape_insert, handle_connector_insert,
        handle_page,
    };
    use crate::commands::doc::{handle_doc_new, handle_scene_get};
    use crate::commands::edit::{
        handle_element_delete, handle_element_insert, handle_gesture_begin, handle_gesture_end,
        handle_gesture_update, handle_selection_set, handle_text_insert, handle_undo,
    };
    use crate::commands::settings::handle_app_settings_set;
    use crate::commands::style::{
        handle_element_style_set, handle_style_copy, handle_text_commit, handle_text_style_set,
    };
    use crate::commands::text_find::handle_text_replace;
    use crate::commands::theme::handle_theme_apply;
    use crate::engine::dto::{
        ArrangeRequest, ArrangeTarget, ClipboardImportRequest, ClipboardRequest,
        ConnectedInsertRequest, ConnectorInsertRequest, DeleteRequest, GesturePoint, HistoryEntry,
        InsertShapeRequest, NewDocRequest, PageRequest, ReplaceScope, SceneRequest,
        SelectionSetRequest, StrokePatch, StyleCopyRequest, StyleRequest, TextCommitRequest,
        TextInsertRequest, TextReplaceRequest, TextStylePatch, TextStyleRequest, ThemeRequest,
    };
    use crate::engine::geom::handles::Handle;
    use crate::engine::geom::Point;
    use crate::engine::model::{ConnectorKind, Fill, FillKind, ShapeKind};
    use crate::engine::ops::{Alignment, SameWhat};
    use crate::engine::{dto::AppSettings, dto::PageAction, ops::Reorder};

    /// 新建一份空白文档（A4 横向，新页面默认开着自动扩展）。
    fn new_doc() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        state
    }

    fn scene(state: &mut EngineState) -> SceneDto {
        handle_scene_get(state, SceneRequest { zoom: 1.0 }).expect("场景")
    }

    /// 一条栈上的步骤（最近的在前）：(种类, 数量)。
    type Steps = Vec<(HistoryKind, u32)>;

    /// 撤销栈（最近的在前）与重做栈（下一步在前）。
    fn rows(state: &mut EngineState) -> (Steps, Steps) {
        let summary = history(state);
        let row = |entry: HistoryEntry| (entry.kind, entry.count);
        (
            summary.undo.into_iter().map(row).collect(),
            summary.redo.into_iter().map(row).collect(),
        )
    }

    /// 当前场景里的历史摘要。
    fn history(state: &mut EngineState) -> crate::engine::dto::HistorySummary {
        scene(state).history.expect("打开着文档就有历史摘要")
    }

    /// 撤销栈上只剩最后落下的那一步时的 (种类, 数量)。
    fn last_step(state: &mut EngineState) -> (HistoryKind, u32) {
        let (undo, redo) = rows(state);
        assert!(redo.is_empty(), "刚落下一步时没有可重做的");
        *undo.first().expect("有一步")
    }

    /// 当前选中的元素 id。
    fn selected(state: &EngineState) -> String {
        state.editor.as_ref().expect("编辑器").selection[0].clone()
    }

    /// 插入一个矩形（左上角在 (x, y)，100×50），插入后它是选中的。
    fn insert_rect(state: &mut EngineState, x: f64, y: f64) -> String {
        handle_element_insert(
            state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x,
                y,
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
        .expect("插入");
        selected(state)
    }

    fn select(state: &mut EngineState, ids: &[&str]) {
        handle_selection_set(
            state,
            SelectionSetRequest {
                nested: None,
                ids: ids.iter().map(|id| id.to_string()).collect(),
                zoom: 1.0,
            },
        )
        .expect("选中");
    }

    fn arrange(state: &mut EngineState, action: ArrangeAction) {
        handle_arrange(
            state,
            ArrangeRequest {
                transform_target: None,
                action,
                zoom: 1.0,
            },
        )
        .expect("排列");
    }

    fn clipboard(state: &mut EngineState, action: crate::engine::dto::ClipboardAction) {
        handle_clipboard(
            state,
            ClipboardRequest {
                target: None,
                action,
                zoom: 1.0,
                at: None,
            },
        )
        .expect("剪贴板");
    }

    fn page(state: &mut EngineState, action: PageAction) {
        handle_page(state, PageRequest { action, zoom: 1.0 }).expect("页面");
    }

    fn style(state: &mut EngineState, req: StyleRequest) {
        handle_element_style_set(state, req).expect("样式");
    }

    fn fill() -> Fill {
        Fill {
            image: None,
            kind: FillKind::None,
            color: None,
            gradient: None,
            opacity: 1.0,
            tone: None,
            end_tone: None,
            tile: None,
        }
    }

    fn stroke(color: Option<&str>) -> StrokePatch {
        StrokePatch {
            corner_radius: None,
            line_cap: None,
            arrow_scale: None,
            begin_arrow_scale: None,
            end_arrow_scale: None,
            sketch: None,
            compound: None,
            line_gradient: None,
            clear_line_gradient: None,
            line_gradient_angle: None,
            line_gradient_to: None,
            color: color.map(str::to_string),
            width: None,
            dash: None,
            opacity: None,
        }
    }

    /// 什么都没给的样式请求底子：只改给出的项。
    fn style_request(fill: Option<Fill>, stroke: Option<StrokePatch>) -> StyleRequest {
        StyleRequest {
            shadow_size: None,
            flow_animation: None,
            shadow_edit: None,
            replace_colors: None,
            fill_opacity: None,
            fill,
            stroke,
            begin_arrow: None,
            end_arrow: None,
            connector_kind: None,
            shadow: None,
            zoom: 1.0,
            avoid: None,
            text_color: None,
        }
    }

    fn text_style(state: &mut EngineState, bold: bool) {
        handle_text_style_set(
            state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    bold: Some(bold),
                    ..empty_text_patch()
                },
                zoom: 1.0,
                auto_fit: None,
                wrap: None,
            },
        )
        .expect("文字样式");
    }

    fn empty_text_patch() -> TextStylePatch {
        TextStylePatch::default()
    }

    fn commit_text(state: &mut EngineState, id: &str, content: &str) {
        handle_text_commit(
            state,
            TextCommitRequest {
                id: id.to_string(),
                content: content.to_string(),
                zoom: 1.0,
            },
        )
        .expect("提交文字");
    }

    fn at(x: f64, y: f64) -> GesturePoint {
        GesturePoint {
            x,
            y,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: None,
            hide_ruler_guides: None,
        }
    }

    fn begin(state: &mut EngineState, kind: GestureKind, x: f64, y: f64, copy: Option<bool>) {
        handle_gesture_begin(
            state,
            GestureBeginRequest {
                kind,
                x,
                y,
                zoom: 1.0,
                copy,
                recognize: None,
                spring: None,
            },
        )
        .expect("开手势");
    }

    /// 走完一次手势：按下、中间几帧、松开。
    fn gesture(
        state: &mut EngineState,
        kind: GestureKind,
        path: &[(f64, f64)],
        copy: Option<bool>,
    ) {
        let &(x, y) = &path[0];
        begin(state, kind, x, y, copy);
        for &(x, y) in &path[1..] {
            handle_gesture_update(state, at(x, y)).expect("手势帧");
        }
        let &(x, y) = path.last().expect("至少一帧");
        handle_gesture_end(state, at(x, y)).expect("收尾");
    }

    #[test]
    fn a_fresh_document_has_an_empty_history_and_the_configured_limit() {
        let mut state = new_doc();
        assert_eq!(rows(&mut state), (vec![], vec![]));
        assert_eq!(history(&mut state).limit, 60);
        // 「选项」里改了撤销层数：摘要跟着变
        let settings = AppSettings {
            history_limit: 3,
            ..AppSettings::default()
        };
        handle_app_settings_set(&mut state, settings).expect("设置");
        assert_eq!(history(&mut state).limit, 3);
    }

    #[test]
    fn inserting_styling_and_editing_text_each_leave_a_readable_step() {
        let mut state = new_doc();
        let shape_id = insert_rect(&mut state, 100.0, 100.0);
        assert_eq!(last_step(&mut state), (HistoryKind::Insert, 1));

        style(&mut state, style_request(Some(fill()), None));
        assert_eq!(last_step(&mut state), (HistoryKind::StyleFill, 1));
        style(
            &mut state,
            style_request(None, Some(stroke(Some("#ff0000")))),
        );
        assert_eq!(last_step(&mut state), (HistoryKind::StyleStroke, 1));
        // 填充与线条一起换：归「更改样式」
        style(
            &mut state,
            style_request(
                Some(Fill {
                    image: None,
                    kind: FillKind::Solid,
                    color: Some("#00ff00".to_string()),
                    gradient: None,
                    opacity: 1.0,
                    tone: None,
                    end_tone: None,
                    tile: None,
                }),
                Some(stroke(Some("#0000ff"))),
            ),
        );
        assert_eq!(last_step(&mut state), (HistoryKind::StyleSet, 1));

        text_style(&mut state, true);
        assert_eq!(last_step(&mut state), (HistoryKind::TextStyle, 1));
        commit_text(&mut state, &shape_id, "开始节点");
        assert_eq!(last_step(&mut state), (HistoryKind::TextEdit, 1));

        handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 300.0,
                y: 300.0,
                width: 120.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框");
        assert_eq!(last_step(&mut state), (HistoryKind::Insert, 1));

        // 没有匹配的替换：不落历史
        handle_text_replace(
            &mut state,
            TextReplaceRequest {
                query: "不存在的词".to_string(),
                replacement: "x".to_string(),
                case_sensitive: false,
                whole_word: false,
                scope: ReplaceScope::Page,
                element_id: None,
                start: None,
                zoom: 1.0,
            },
        )
        .expect("替换");
        let before = rows(&mut state).0.len();
        handle_text_replace(
            &mut state,
            TextReplaceRequest {
                query: "节点".to_string(),
                replacement: "步骤".to_string(),
                case_sensitive: false,
                whole_word: false,
                scope: ReplaceScope::All,
                element_id: None,
                start: None,
                zoom: 1.0,
            },
        )
        .expect("替换");
        assert_eq!(
            rows(&mut state).0.len(),
            before + 1,
            "有匹配的替换是一步（跨页也是）"
        );
        assert_eq!(last_step(&mut state), (HistoryKind::TextReplace, 1));

        // 全部步骤从最近到最早
        let (undo, _) = rows(&mut state);
        assert_eq!(
            undo,
            vec![
                (HistoryKind::TextReplace, 1),
                (HistoryKind::Insert, 1),
                (HistoryKind::TextEdit, 1),
                (HistoryKind::TextStyle, 1),
                (HistoryKind::StyleSet, 1),
                (HistoryKind::StyleStroke, 1),
                (HistoryKind::StyleFill, 1),
                (HistoryKind::Insert, 1),
            ]
        );
    }

    #[test]
    fn clipboard_arrange_and_page_commands_are_classified_by_their_meaning() {
        use crate::engine::dto::ClipboardAction;
        use HistoryKind::*;
        let mut state = new_doc();
        let a = insert_rect(&mut state, 10.0, 10.0);
        let b = insert_rect(&mut state, 200.0, 10.0);
        let c = insert_rect(&mut state, 400.0, 10.0);
        clipboard(&mut state, ClipboardAction::Copy);
        clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(last_step(&mut state), (Paste, 1));
        clipboard(&mut state, ClipboardAction::Duplicate);
        assert_eq!(last_step(&mut state), (Duplicate, 1));
        clipboard(&mut state, ClipboardAction::Cut);
        assert_eq!(last_step(&mut state), (Cut, 1));
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");

        select(&mut state, &[&a]);
        arrange(&mut state, ArrangeAction::nudge(1.0, 0.0));
        assert_eq!(last_step(&mut state), (Move, 1), "方向键微调是移动");
        // 连续微调并成一步：列表里只有一行
        arrange(&mut state, ArrangeAction::nudge(1.0, 0.0));
        let count = rows(&mut state).0.len();
        assert_eq!(last_step(&mut state), (Move, 1));
        assert_eq!(rows(&mut state).0.len(), count);

        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToFront,
            },
        );
        // 把一个元素置顶：邻居只让位，不能算作本次操作的对象
        assert_eq!(last_step(&mut state), (ArrangeReorder, 1));
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        assert_eq!(last_step(&mut state), (ArrangeFlip, 1));
        arrange(&mut state, ArrangeAction::Rotate { degrees: 90.0 });
        assert_eq!(last_step(&mut state), (Rotate, 1));
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: Some(80.0),
                height: Some(40.0),
                keep_ratio: None,
            },
        );
        assert_eq!(last_step(&mut state), (Resize, 1));
        arrange(&mut state, ArrangeAction::Lock);
        assert_eq!(last_step(&mut state), (ArrangeLock, 1));
        select(&mut state, &[&a]);
        arrange(&mut state, ArrangeAction::Unlock);
        assert_eq!(last_step(&mut state), (ArrangeUnlock, 1));
        arrange(
            &mut state,
            ArrangeAction::ReplaceShape {
                shape: ShapeKind::Ellipse,
                stencil: None,
            },
        );
        assert_eq!(last_step(&mut state), (ArrangeReplaceShape, 1));

        select(&mut state, &[&a, &b]);
        arrange(&mut state, ArrangeAction::Group);
        assert_eq!(last_step(&mut state), (ArrangeGroup, 2));
        arrange(&mut state, ArrangeAction::Ungroup);
        assert_eq!(last_step(&mut state), (ArrangeUngroup, 2));
        // 对齐 / 分布：改的只是位置，但种类由命令给
        select(&mut state, &[&a, &b, &c]);
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: Alignment::Top,
                target: ArrangeTarget::Selection,
            },
        );
        // 数量是真正挪动了的元素数：已经贴着目标线的不用动，不计
        assert_eq!(last_step(&mut state), (ArrangeAlign, 2));
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: crate::engine::ops::DistributeAxis::Horizontal,
                basis: None,
                target: ArrangeTarget::Selection,
            },
        );
        // 等距分布：两端不动，只有中间的那一个挪了
        assert_eq!(last_step(&mut state), (ArrangeDistribute, 1));

        // 格式刷：把 a 的样式套到 b 上（a 先换个填充，否则套过去也没有变化、不落历史）
        select(&mut state, &[&a]);
        style(&mut state, style_request(Some(fill()), None));
        handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source: a.clone(),
                targets: vec![b.clone()],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        assert_eq!(last_step(&mut state), (StyleCopy, 1));

        handle_theme_apply(
            &mut state,
            ThemeRequest {
                extras: None,
                theme: "violet".to_string(),
                scheme: None,
                zoom: 1.0,
            },
        )
        .expect("主题");
        // 页上此刻有 5 个元素（a、b、c、粘贴与再制各一个），套主题时全部换了色
        assert_eq!(scene(&mut state).items.len(), 5);
        assert_eq!(last_step(&mut state), (ThemeApply, 5));

        // 连接线：按坐标插入一条，再从 a 快速添加一个相连的图形
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(110.0, 35.0),
                end: Point::new(200.0, 35.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        assert_eq!(last_step(&mut state), (ConnectorInsert, 1));
        handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                branch: None,
                source: a.clone(),
                port: 1,
                shape: ShapeKind::Ellipse,
                zoom: 1.0,
                force_new: None,
                free_end: None,
            },
        )
        .expect("快速添加");
        assert_eq!(last_step(&mut state), (Insert, 2), "图形连同连接线");

        // 页面操作
        page(&mut state, PageAction::Add);
        assert_eq!(last_step(&mut state), (PageAdd, 0));
        page(
            &mut state,
            PageAction::Rename {
                index: 1,
                name: "第二页".to_string(),
            },
        );
        assert_eq!(last_step(&mut state), (PageRename, 0));
        page(
            &mut state,
            PageAction::Resize {
                width: 1000.0,
                height: 700.0,
            },
        );
        assert_eq!(last_step(&mut state), (PageResize, 0));
        page(
            &mut state,
            PageAction::Background {
                color: Some("#fff8ef".to_string()),
            },
        );
        assert_eq!(last_step(&mut state), (PageBackground, 0));
        page(&mut state, PageAction::SetAutoExpand { enabled: false });
        assert_eq!(last_step(&mut state), (PageAutoExpand, 0));
        // 适应到绘图得页上有东西：切回第一页做，再回第二页删掉它
        page(&mut state, PageAction::Switch { index: 0 });
        page(&mut state, PageAction::FitToDrawing);
        // 适应到绘图：页面尺寸与全部元素的位置一起变，数量是页上的 8 个元素
        assert_eq!(scene(&mut state).items.len(), 8);
        assert_eq!(last_step(&mut state), (PageFit, 8));
        page(&mut state, PageAction::Switch { index: 1 });
        page(&mut state, PageAction::Delete { index: 1 });
        assert_eq!(last_step(&mut state), (PageDelete, 0));

        // 删除：选中的与钉在它们上面的连接线一起
        select(&mut state, &[&a]);
        handle_element_delete(&mut state, DeleteRequest { zoom: 1.0 }).expect("删除");
        assert_eq!(last_step(&mut state), (Delete, 2));
    }

    #[test]
    fn duplicating_and_moving_pages_leave_rows_of_their_own_kinds() {
        use HistoryKind::*;
        let mut state = new_doc();
        insert_rect(&mut state, 10.0, 10.0);
        page(&mut state, PageAction::Add);
        page(&mut state, PageAction::Add);
        // 复制第一页（页上有一个图形）：副本插到它之后并切过去，记的是「复制页面」而不是「新建页面」
        page(&mut state, PageAction::Duplicate { index: 0 });
        let scene = scene(&mut state);
        assert_eq!(scene.doc.active_page, 1);
        assert_eq!(scene.doc.page_count, 4);
        assert_eq!(last_step(&mut state), (PageDuplicate, 0));
        // 移动页面：最后一页挪到最前。内容判得出是换位（拿掉 + 插回两条记录），记「移动页面」
        page(&mut state, PageAction::Move { index: 3, to: 0 });
        assert_eq!(last_step(&mut state), (PageMove, 0));
        // 挪到原处是空修改：不落历史
        let depth = rows(&mut state).0.len();
        page(&mut state, PageAction::Move { index: 0, to: 0 });
        assert_eq!(rows(&mut state).0.len(), depth);
        // 一次撤销两步：页数回去，两步原样排在重做栈里（最后撤销的「复制页面」最先重做）
        let back = handle_undo_to(&mut state, jump(2)).expect("撤销到");
        assert_eq!(back.doc.page_count, 3);
        assert_eq!(rows(&mut state).1, vec![(PageDuplicate, 0), (PageMove, 0)]);
    }

    #[test]
    fn pasting_at_a_point_or_from_the_system_clipboard_counts_as_paste() {
        use crate::engine::dto::ClipboardAction;
        let mut state = new_doc();
        insert_rect(&mut state, 10.0, 10.0);
        clipboard(&mut state, ClipboardAction::Copy);
        // 「粘贴到此处」：副本的中心落到给定的点上，仍是粘贴
        handle_clipboard(
            &mut state,
            ClipboardRequest {
                target: None,
                action: ClipboardAction::Paste,
                zoom: 1.0,
                at: Some(Point::new(300.0, 300.0)),
            },
        )
        .expect("粘贴到此处");
        assert_eq!(last_step(&mut state), (HistoryKind::Paste, 1));
        // 系统剪贴板上的文字：按行拆成两个文本框粘贴进来，一步「粘贴」、数量 2
        crate::commands::arrange::handle_clipboard_import(
            &mut state,
            ClipboardImportRequest {
                rich: None,
                target: None,
                json: None,
                text: Some("第一行\n第二行".to_string()),
                within: None,
                zoom: 1.0,
            },
        )
        .expect("导入");
        assert_eq!(scene(&mut state).items.len(), 4);
        assert_eq!(last_step(&mut state), (HistoryKind::Paste, 2));
    }

    #[test]
    fn position_rotation_and_make_same_commands_are_classified_by_what_changed() {
        use HistoryKind::*;
        let mut state = new_doc();
        let a = insert_rect(&mut state, 10.0, 10.0);
        let b = insert_rect(&mut state, 300.0, 10.0);
        // 设置位置 / 设置旋转：改的只是位置、角度，按内容就判得出来
        select(&mut state, &[&a]);
        arrange(
            &mut state,
            ArrangeAction::SetPosition {
                x: Some(50.0),
                y: Some(60.0),
            },
        );
        assert_eq!(last_step(&mut state), (Move, 1));
        arrange(&mut state, ArrangeAction::SetRotation { degrees: 30.0 });
        assert_eq!(last_step(&mut state), (Rotate, 1));
        // 调整为一样：以叠在上面的 b 为准，a 向它看齐（宽度 → 调整大小，角度 → 旋转）
        select(&mut state, &[&b]);
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: Some(160.0),
                height: None,
                keep_ratio: None,
            },
        );
        assert_eq!(last_step(&mut state), (Resize, 1));
        select(&mut state, &[&a, &b]);
        arrange(
            &mut state,
            ArrangeAction::MakeSame {
                what: SameWhat::Width,
            },
        );
        assert_eq!(last_step(&mut state), (Resize, 1));
        arrange(
            &mut state,
            ArrangeAction::MakeSame {
                what: SameWhat::Angle,
            },
        );
        assert_eq!(last_step(&mut state), (Rotate, 1));
    }

    #[test]
    fn gestures_leave_exactly_one_row_of_their_own_kind() {
        use HistoryKind::*;
        let mut state = new_doc();
        let _ = insert_rect(&mut state, 100.0, 100.0);
        let b = insert_rect(&mut state, 300.0, 100.0);
        let depth = rows(&mut state).0.len();

        // 拖动：中间各帧不落历史，松开落一行
        begin(
            &mut state,
            GestureKind::Move { target: None },
            120.0,
            110.0,
            None,
        );
        for x in [130.0, 140.0, 150.0] {
            handle_gesture_update(&mut state, at(x, 110.0)).expect("手势帧");
        }
        assert_eq!(rows(&mut state).0.len(), depth, "手势进行中不落历史");
        handle_gesture_end(&mut state, at(150.0, 110.0)).expect("收尾");
        assert_eq!(rows(&mut state).0.len(), depth + 1);
        assert_eq!(last_step(&mut state), (Move, 1));

        // 按住 Ctrl / Cmd 拖：落成的是再制，不是插入
        gesture(
            &mut state,
            GestureKind::Move { target: None },
            &[(120.0, 110.0), (130.0, 110.0), (170.0, 140.0)],
            Some(true),
        );
        assert_eq!(last_step(&mut state), (Duplicate, 1));

        select(&mut state, &[&b]);
        gesture(
            &mut state,
            GestureKind::Resize {
                handle: Handle::Se,
                target: None,
            },
            &[(400.0, 150.0), (430.0, 180.0)],
            None,
        );
        assert_eq!(last_step(&mut state), (Resize, 1));
        gesture(
            &mut state,
            GestureKind::Rotate { target: None },
            &[(350.0, 20.0), (430.0, 75.0)],
            None,
        );
        assert_eq!(last_step(&mut state), (Rotate, 1));

        // 新拉一条连接线、改接端点、拖拐点
        gesture(
            &mut state,
            GestureKind::Connect {
                start: crate::engine::model::Endpoint::Port {
                    element_id: b.clone(),
                    port: crate::engine::model::PortRef::Auto,
                },
                connector: None,
                plain: None,
                freehand: None,
                avoid: None,
            },
            &[(400.0, 100.0), (500.0, 60.0)],
            None,
        );
        assert_eq!(last_step(&mut state), (ConnectorInsert, 1));
        let connector = selected(&state);
        gesture(
            &mut state,
            GestureKind::Endpoint {
                connector: connector.clone(),
                start_side: false,
            },
            &[(500.0, 60.0), (560.0, 80.0)],
            None,
        );
        assert_eq!(last_step(&mut state), (ConnectorEndpoint, 1));
        gesture(
            &mut state,
            GestureKind::Bend {
                connector,
                index: None,
            },
            &[(530.0, 72.0), (530.0, 140.0)],
            None,
        );
        assert_eq!(last_step(&mut state), (ConnectorWaypoint, 1));
    }

    fn jump(steps: u32) -> HistoryJumpRequest {
        HistoryJumpRequest {
            steps,
            zoom: 1.0,
            expect_top: None,
        }
    }

    /// 带栈顶校验的跳步请求：`top` 是调用方看到的那一步（撤销栈的深度 + 栈顶的种类与数量）。
    fn jump_expecting(steps: u32, top: HistoryTop) -> HistoryJumpRequest {
        HistoryJumpRequest {
            steps,
            zoom: 1.0,
            expect_top: Some(top),
        }
    }

    #[test]
    fn a_checked_jump_only_moves_when_the_top_of_the_undo_stack_is_the_step_the_caller_saw() {
        use HistoryKind::*;
        let mut state = new_doc();
        insert_rect(&mut state, 10.0, 10.0);
        insert_rect(&mut state, 300.0, 10.0);
        let id = insert_rect(&mut state, 10.0, 200.0);
        select(&mut state, &[&id]);
        handle_element_delete(&mut state, DeleteRequest { zoom: 1.0 }).expect("删除");
        // 撤销栈（最近的在前）：删除（栈顶）、插入、插入、插入——深度 4；页面上剩 2 个图形
        let full = vec![(Delete, 1), (Insert, 1), (Insert, 1), (Insert, 1)];
        assert_eq!(rows(&mut state).0, full);
        let seen = HistoryTop {
            depth: 4,
            kind: Delete,
            count: 1,
        };
        let inserts = vec![(Insert, 1), (Insert, 1), (Insert, 1)];

        // 栈顶对得上：照常撤掉那一步删除
        let back = handle_undo_to(&mut state, jump_expecting(1, seen)).expect("带校验的撤销");
        assert_eq!(back.items.len(), 3, "删掉的图形回来了");
        assert_eq!(rows(&mut state), (inserts.clone(), vec![(Delete, 1)]));
        handle_redo_to(&mut state, jump(1)).expect("重做");
        assert_eq!(rows(&mut state).0, full);

        // 深度 / 种类 / 数量任一对不上：不动文档、不入重做栈、不落库、不报错
        let before = scene(&mut state);
        for wrong in [
            HistoryTop {
                depth: 3,
                kind: Delete,
                count: 1,
            },
            HistoryTop {
                depth: 4,
                kind: Cut,
                count: 1,
            },
            HistoryTop {
                depth: 4,
                kind: Delete,
                count: 2,
            },
        ] {
            let scene = handle_undo_to(&mut state, jump_expecting(1, wrong)).expect("对不上不报错");
            assert_eq!(scene.items, before.items, "{wrong:?}");
            assert_eq!(scene.history, before.history, "{wrong:?}");
            assert_eq!(scene.doc.dirty, before.doc.dirty, "{wrong:?}");
        }
        assert_eq!(rows(&mut state).0, full, "撤销栈原样");

        // 重做同样认：先退一步让重做栈有东西，带过期的栈顶来重做不动、带当前的栈顶才重做
        handle_undo_to(&mut state, jump(1)).expect("撤销");
        let undone = scene(&mut state);
        let kept = handle_redo_to(&mut state, jump_expecting(1, seen)).expect("带校验的重做");
        assert_eq!(kept.items, undone.items, "栈顶对不上：不重做");
        assert_eq!(kept.history, undone.history);
        let current = HistoryTop {
            depth: 3,
            kind: Insert,
            count: 1,
        };
        let forward = handle_redo_to(&mut state, jump_expecting(1, current)).expect("重做");
        assert_eq!(
            forward.items.len(),
            2,
            "对得上：重做回去，删掉的那一步又没了"
        );
        assert_eq!(rows(&mut state).0, full);

        // 真实的场景：慢命令在「引擎已提交、场景还没回包」期间又落了一步，提示条拿旧摘要来撤——
        // 栈顶已经不是那一步，新的那一步不能被撤掉
        insert_rect(&mut state, 600.0, 10.0);
        let mut deep = vec![(Insert, 1)];
        deep.extend(full.iter().copied());
        assert_eq!(rows(&mut state).0, deep);
        let scene = handle_undo_to(&mut state, jump_expecting(1, seen)).expect("过期的提示");
        assert_eq!(scene.items.len(), 3, "新落的那一步还在");
        assert_eq!(rows(&mut state), (deep, vec![]), "不入重做栈");
        // 按现在的栈顶来就能撤
        let fresh = HistoryTop {
            depth: 5,
            kind: Insert,
            count: 1,
        };
        let back = handle_undo_to(&mut state, jump_expecting(1, fresh)).expect("撤销");
        assert_eq!(back.items.len(), 2, "新落的那一步撤掉了");
        assert_eq!(rows(&mut state).0.len(), 4);
    }

    #[test]
    fn undo_and_redo_move_rows_between_the_two_lists_in_order() {
        use HistoryKind::*;
        let mut state = new_doc();
        insert_rect(&mut state, 10.0, 10.0);
        let id = insert_rect(&mut state, 300.0, 10.0);
        select(&mut state, &[&id]);
        arrange(&mut state, ArrangeAction::nudge(5.0, 0.0));
        commit_text(&mut state, &id, "说明");
        assert_eq!(
            rows(&mut state),
            (
                vec![(TextEdit, 1), (Move, 1), (Insert, 1), (Insert, 1)],
                vec![],
            )
        );

        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        // 最晚撤销的那一步最先重做：重做列表的下一项是它
        assert_eq!(
            rows(&mut state),
            (
                vec![(Insert, 1), (Insert, 1)],
                vec![(Move, 1), (TextEdit, 1)],
            )
        );
        let one = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let summary = one.history.expect("摘要");
        assert_eq!(summary.undo.len(), 1, "命令返回的场景里就带着更新后的摘要");
        assert_eq!(summary.redo.len(), 3);
        assert_eq!(
            rows(&mut state),
            (
                vec![(Insert, 1)],
                vec![(Insert, 1), (Move, 1), (TextEdit, 1)],
            )
        );
        crate::commands::edit::handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
        assert_eq!(
            rows(&mut state),
            (
                vec![(Insert, 1), (Insert, 1)],
                vec![(Move, 1), (TextEdit, 1)],
            )
        );
        // 新修改清空重做栈
        commit_text(&mut state, &id, "改了");
        let (undo, redo) = rows(&mut state);
        assert_eq!(redo, vec![]);
        assert_eq!(undo.len(), 3, "撤销栈回到两步插入 + 这次的文字");
    }

    #[test]
    fn jumping_back_and_forth_through_the_commands_restores_the_scene_and_the_stacks() {
        use HistoryKind::*;
        let mut state = new_doc();
        let id = insert_rect(&mut state, 100.0, 100.0);
        gesture(
            &mut state,
            GestureKind::Move { target: None },
            &[(120.0, 110.0), (170.0, 160.0)],
            None,
        );
        style(&mut state, style_request(Some(fill()), None));
        commit_text(&mut state, &id, "开始节点");
        let before = scene(&mut state);
        let undo_rows = vec![(TextEdit, 1), (StyleFill, 1), (Move, 1), (Insert, 1)];
        assert_eq!(rows(&mut state).0, undo_rows);

        // 撤销下拉里点第 2 行（改样式那一步）：一次退两步，回到「移动之后」
        let back = handle_undo_to(&mut state, jump(2)).expect("撤销到");
        assert!(back.doc.can_undo);
        assert!(back.doc.can_redo);
        assert_eq!(
            rows(&mut state),
            (
                // 撤销列表：最近的（移动）在前
                vec![(Move, 1), (Insert, 1)],
                // 最后撤销的（改样式）最先重做，排在最前
                vec![(StyleFill, 1), (TextEdit, 1)],
            )
        );
        // 场景确实回到了那一步之后：元素位置是移动后的，样式与文字是改之前的
        let item = &back.items[0];
        assert_eq!((item.x, item.y), (150.0, 150.0), "移动还在");
        assert_ne!(item.fill, before.items[0].fill, "填充退回去了");
        assert!(item.text.is_empty(), "文字退回去了");

        // 重做下拉里点第 2 行：一次前进两步，场景与跳转前一致，撤销栈原样回来
        let again = handle_redo_to(&mut state, jump(2)).expect("重做到");
        assert_eq!(again.items, before.items, "渲染项与跳转前一致");
        assert_eq!(again.page, before.page);
        assert_eq!(rows(&mut state), (undo_rows.clone(), vec![]));

        // 一次退到头，再一步一步走回来：还是同一处
        let bottom = handle_undo_to(&mut state, jump(99)).expect("全部撤销");
        assert!(bottom.items.is_empty(), "回到刚新建时的空页面");
        assert!(!bottom.doc.can_undo);
        for _ in 0..4 {
            crate::commands::edit::handle_redo(&mut state, SceneRequest { zoom: 1.0 })
                .expect("重做");
        }
        let restored = scene(&mut state);
        assert_eq!(restored.items, before.items);
        assert_eq!(restored.page, before.page);
        assert_eq!(rows(&mut state), (undo_rows, vec![]));
    }

    #[test]
    fn jumping_more_than_there_is_stops_at_the_end_and_zero_steps_is_a_noop() {
        let mut state = new_doc();
        // 空栈上跳转：不报错、文档不动、不算改动
        let empty = handle_undo_to(&mut state, jump(5)).expect("空栈上跳转");
        assert!(!empty.doc.dirty);
        assert_eq!(empty.history.as_ref().expect("摘要").redo.len(), 0);
        assert!(handle_redo_to(&mut state, jump(2))
            .expect("空栈上重做")
            .items
            .is_empty());

        insert_rect(&mut state, 10.0, 10.0);
        // 零步：空操作，历史不动
        let zero = handle_undo_to(&mut state, jump(0)).expect("零步");
        assert_eq!(zero.history.as_ref().expect("摘要").undo.len(), 1);
        assert_eq!(zero.items.len(), 1);
        // 比栈里的步数多：到头为止
        let bottom = handle_undo_to(&mut state, jump(99)).expect("全部撤销");
        assert_eq!(bottom.history.as_ref().expect("摘要").undo.len(), 0);
        assert!(bottom.items.is_empty());
        // 退到头之后再退：什么都不发生，重做栈不被消耗
        let again = handle_undo_to(&mut state, jump(3)).expect("再退");
        assert_eq!(again.history.as_ref().expect("摘要").redo.len(), 1);
        assert!(!again.doc.dirty, "一步都没跳：不算改动");
        handle_redo_to(&mut state, jump(99)).expect("全部重做");
        let past = handle_redo_to(&mut state, jump(4)).expect("重做过头");
        assert_eq!(past.history.as_ref().expect("摘要").undo.len(), 1);
        assert_eq!(past.items.len(), 1);
    }

    #[test]
    fn a_jump_saves_the_document_and_lands_on_the_page_of_the_earliest_step() {
        let mut state = new_doc();
        insert_rect(&mut state, 10.0, 10.0);
        page(&mut state, PageAction::Add);
        assert_eq!(scene(&mut state).doc.active_page, 1, "加页后切到新页");
        insert_rect(&mut state, 300.0, 10.0);

        // 一次退两步（新页上插入的图形、加页）：回到第一页，库里也是撤销后的样子
        let back = handle_undo_to(&mut state, jump(2)).expect("撤销到");
        assert_eq!(back.doc.active_page, 0);
        assert_eq!(back.doc.page_count, 1);
        assert!(!back.doc.dirty, "跳转之后落过库");
        let stored = state
            .db
            .load_document(&back.doc.id)
            .expect("读库")
            .expect("文档在库里");
        assert_eq!(stored.pages.len(), 1, "库里也是撤销后的样子");

        // 只退一步（新页上插入的图形）：还在第二页
        handle_redo_to(&mut state, jump(2)).expect("重做到");
        let one = handle_undo_to(&mut state, jump(1)).expect("撤销一步");
        assert_eq!(one.doc.active_page, 1);
        assert_eq!(one.doc.page_count, 2);
        // 回去：又落在发生修改的那一页
        let forward = handle_redo_to(&mut state, jump(2)).expect("重做到");
        assert_eq!(forward.doc.active_page, 1);
    }

    #[test]
    fn page_history_keeps_the_open_canvas_and_selection_when_reordering_other_tabs() {
        let mut state = new_doc();
        let id = insert_rect(&mut state, 100., 100.);
        let first = scene(&mut state).page.id;
        page(&mut state, PageAction::Add);
        page(&mut state, PageAction::Add);
        page(&mut state, PageAction::Switch { index: 0 });
        select(&mut state, &[&id]);
        page(&mut state, PageAction::Move { index: 2, to: 0 });
        let back = handle_undo_to(&mut state, jump(1)).unwrap();
        assert_eq!(back.page.id, first);
        assert_eq!(back.doc.active_page, 0);
        assert_eq!(selected(&state), id);
        let forward = handle_redo_to(&mut state, jump(1)).unwrap();
        assert_eq!(forward.page.id, first);
        assert_eq!(forward.doc.active_page, 1);
        assert_eq!(selected(&state), id);

        // 跳转先恢复第一页的背景，再撤销页签换位。定位必须沿用中间一步的当前页。
        page(
            &mut state,
            PageAction::Background {
                color: Some("#fff8ef".into()),
            },
        );
        page(&mut state, PageAction::Switch { index: 2 });
        let back = handle_undo_to(&mut state, jump(2)).unwrap();
        assert_eq!(back.page.id, first);
        assert_eq!(back.doc.active_page, 0);
        assert!(back.page.background.is_none());
        page(&mut state, PageAction::Switch { index: 2 });
        let forward = handle_redo_to(&mut state, jump(2)).unwrap();
        assert_eq!(forward.page.id, first);
        assert_eq!(forward.doc.active_page, 1);
        assert_eq!(forward.page.background.as_deref(), Some("#fff8ef"));
    }

    #[test]
    fn page_history_returns_to_the_left_neighbor_when_the_current_page_disappears() {
        let mut state = new_doc();
        let first = scene(&mut state).page.id;
        page(&mut state, PageAction::Add);
        let last = scene(&mut state).page.id;
        page(&mut state, PageAction::Switch { index: 0 });
        page(&mut state, PageAction::Duplicate { index: 0 });
        let middle = scene(&mut state).page.id;
        let back = handle_undo_to(&mut state, jump(1)).unwrap();
        assert_eq!(back.page.id, first);
        assert_eq!(back.pages[1].id, last);
        assert_eq!(handle_redo_to(&mut state, jump(1)).unwrap().page.id, middle);
        page(&mut state, PageAction::Delete { index: 1 });
        assert_eq!(scene(&mut state).page.id, first);
        assert_eq!(handle_undo_to(&mut state, jump(1)).unwrap().page.id, middle);
        assert_eq!(handle_redo_to(&mut state, jump(1)).unwrap().page.id, first);
        handle_undo_to(&mut state, jump(1)).unwrap();
        page(&mut state, PageAction::Switch { index: 2 });
        let forward = handle_redo_to(&mut state, jump(1)).unwrap();
        assert_eq!(forward.page.id, last);
        assert_eq!(forward.doc.active_page, 1);
    }

    #[test]
    fn auto_expand_does_not_hide_what_the_step_really_was() {
        // 页面默认开着自动扩展：把图形画到页外，那一步会被折成整页快照——种类与数量在折之前
        // 已经算好，列表里仍是「插入 1 个元素」
        let mut state = new_doc();
        let width = scene(&mut state).page.width;
        let id = insert_rect(&mut state, width + 50.0, 100.0);
        assert_eq!(last_step(&mut state), (HistoryKind::Insert, 1));
        assert!(scene(&mut state).page.width > width, "页面确实撑大了");

        select(&mut state, &[&id]);
        arrange(&mut state, ArrangeAction::nudge(30.0, 0.0));
        assert_eq!(last_step(&mut state), (HistoryKind::Move, 1));

        // 撤销这两步：页面尺寸跟着回去
        handle_undo_to(&mut state, jump(2)).expect("撤销到");
        let undone = scene(&mut state);
        assert_eq!(undone.page.width, width);
        assert!(undone.items.is_empty());
    }

    #[test]
    fn expanding_commands_and_gestures_reselect_only_their_own_objects() {
        let mut state = new_doc();
        let anchor = insert_rect(&mut state, 100., 100.);
        let before = scene(&mut state);
        let added = insert_rect(&mut state, -50., 150.);
        let expanded = scene(&mut state);
        assert!(expanded.page.width > before.page.width);
        assert_ne!(expanded.items[0].x, before.items[0].x);
        let back = handle_undo_to(&mut state, jump(1)).unwrap();
        assert_eq!(back.items, before.items);
        assert!(back.selection.is_none());
        let forward = handle_redo_to(&mut state, jump(1)).unwrap();
        assert_eq!(forward.selection.unwrap().ids, [added]);

        select(&mut state, &[&anchor]);
        gesture(
            &mut state,
            GestureKind::Move { target: None },
            &[(180., 110.), (180., -80.)],
            Some(true),
        );
        let copy = scene(&mut state);
        assert!(copy.page.height > expanded.page.height);
        let copy_ids = copy.selection.unwrap().ids;
        assert_eq!(copy_ids.len(), 1);
        assert_ne!(copy_ids[0], anchor);
        let back = handle_undo_to(&mut state, jump(2)).unwrap();
        assert_eq!(back.items, before.items);
        let forward = handle_redo_to(&mut state, jump(2)).unwrap();
        assert_eq!(forward.items, copy.items);
        assert_eq!(forward.selection.unwrap().ids, copy_ids);
    }

    #[test]
    fn the_summary_and_the_jumps_travel_over_the_bridge_as_json() {
        let state = std::sync::Arc::new(std::sync::Mutex::new(new_doc()));
        let state_ref = &state;
        crate::ipc_bridge::call(
            state_ref,
            "element_insert",
            serde_json::json!({ "req": { "shape": "rectangle", "x": 10.0, "y": 10.0, "width": 50.0, "height": 30.0, "zoom": 1.0 } }),
        )
        .expect("插入");
        let scene = crate::ipc_bridge::call(
            state_ref,
            "scene_get",
            serde_json::json!({ "req": { "zoom": 1.0 } }),
        )
        .expect("场景");
        assert_eq!(
            scene["history"],
            serde_json::json!({
                "undo": [{ "kind": "insert", "count": 1 }],
                "redo": [],
                "limit": 60,
            })
        );
        let back = crate::ipc_bridge::call(
            state_ref,
            "undo_to",
            serde_json::json!({ "req": { "steps": 1, "zoom": 1.0 } }),
        )
        .expect("undo_to");
        assert_eq!(back["history"]["undo"], serde_json::json!([]));
        assert_eq!(back["history"]["redo"][0]["kind"], "insert");
        let forward = crate::ipc_bridge::call(
            state_ref,
            "redo_to",
            serde_json::json!({ "req": { "steps": 1, "zoom": 1.0 } }),
        )
        .expect("redo_to");
        assert_eq!(forward["items"].as_array().expect("渲染项").len(), 1);
        assert_eq!(forward["history"]["undo"][0]["count"], 1);
        // 入参缺失：与别的命令一样是 invalid_input
        let err = crate::ipc_bridge::call(state_ref, "undo_to", serde_json::json!({}))
            .expect_err("缺入参");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn expect_top_travels_over_the_bridge_and_old_requests_without_it_still_jump() {
        // 栈顶是「插入 1 个元素」、深度 1；`expect_top` 按种类的稳定键走 JSON
        let state = std::sync::Arc::new(std::sync::Mutex::new(new_doc()));
        let state_ref = &state;
        crate::ipc_bridge::call(
            state_ref,
            "element_insert",
            serde_json::json!({ "req": { "shape": "rectangle", "x": 10.0, "y": 10.0, "width": 50.0, "height": 30.0, "zoom": 1.0 } }),
        )
        .expect("插入");
        let mismatched = crate::ipc_bridge::call(
            state_ref,
            "undo_to",
            serde_json::json!({ "req": { "steps": 1, "zoom": 1.0, "expect_top": { "depth": 1, "kind": "delete", "count": 1 } } }),
        )
        .expect("对不上不报错");
        assert_eq!(mismatched["history"]["undo"][0]["kind"], "insert", "没撤");
        assert_eq!(mismatched["history"]["redo"], serde_json::json!([]));
        let matched = crate::ipc_bridge::call(
            state_ref,
            "undo_to",
            serde_json::json!({ "req": { "steps": 1, "zoom": 1.0, "expect_top": { "depth": 1, "kind": "insert", "count": 1 } } }),
        )
        .expect("对得上");
        assert_eq!(matched["history"]["undo"], serde_json::json!([]));
        // 旧请求不带 `expect_top`：照旧不校验
        crate::ipc_bridge::call(
            state_ref,
            "redo_to",
            serde_json::json!({ "req": { "steps": 1, "zoom": 1.0 } }),
        )
        .expect("重做");
        let legacy = crate::ipc_bridge::call(
            state_ref,
            "undo_to",
            serde_json::json!({ "req": { "steps": 1, "zoom": 1.0 } }),
        )
        .expect("旧请求");
        assert_eq!(legacy["history"]["undo"], serde_json::json!([]));
        // 种类键不认识：与别的坏入参一样是 invalid_input
        let err = crate::ipc_bridge::call(
            state_ref,
            "undo_to",
            serde_json::json!({ "req": { "steps": 1, "zoom": 1.0, "expect_top": { "depth": 0, "kind": "nope", "count": 1 } } }),
        )
        .expect_err("坏种类键");
        assert_eq!(err.code(), "invalid_input");
    }
}
