//! 保护清单（「锁定」下拉里逐项的保护）的命令级测试：每一项保护各有一组「被保护的方面不生效、
//! 未保护的方面照常」，外加锁定优先、整组操作的口径、混合态切换、一步撤销与序列化往返。
//! 这里只经 `handle_*` 处理函数走命令，与桌面 IPC、联调桥同一条路。

use serde_json::json;

use super::arrange::{
    handle_arrange, handle_clipboard, handle_clipboard_export, handle_clipboard_import,
    handle_connected_shape_insert, handle_connector_insert, handle_selection_all,
    handle_selection_by_kind,
};
use super::doc::handle_doc_new;
use super::edit::{
    handle_element_delete, handle_element_insert, handle_gesture_begin, handle_gesture_end,
    handle_gesture_update, handle_glue_points, handle_redo, handle_selection_marquee,
    handle_selection_pick, handle_selection_set, handle_text_insert, handle_undo,
};
use super::style::{
    handle_element_style_set, handle_style_copy, handle_text_commit, handle_text_style_set,
};
use super::text_find::{handle_text_find, handle_text_replace};
use super::theme::handle_theme_apply;
use crate::engine::dto::{
    ArrangeAction, ArrangeRequest, ClipboardAction, ClipboardImportRequest, ClipboardRequest,
    ConnectedInsertRequest, ConnectorInsertRequest, DeleteRequest, ElementIdRequest,
    ElementKindTag, GestureBeginRequest, GestureKind, GesturePoint, InsertShapeRequest,
    MarqueeRequest, NewDocRequest, PickRequest, ReplaceScope, SceneDto, SceneRequest,
    SelectionKindRequest, SelectionSetRequest, StrokePatch, StyleCopyRequest, StyleRequest,
    TextCommitRequest, TextInsertRequest, TextReplaceRequest, TextStylePatch, TextStyleRequest,
    ThemeRequest,
};
use crate::engine::geom::handles::Handle;
use crate::engine::geom::Point;
use crate::engine::model::{
    ConnectorKind, Element, ElementBase, Endpoint, Fill, PortRef, ShapeKind,
};
use crate::engine::protection::{Protection, ProtectionAspect};
use crate::store::EngineState;

// ---------------------------------------------------------------------------
// 替身与辅助
// ---------------------------------------------------------------------------

const RED: &str = "#ff0000";
const BLUE: &str = "#0000ff";
const GREEN: &str = "#00ff00";

fn doc() -> EngineState {
    let mut state = EngineState::in_memory();
    handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
    state
}

/// 在 (x, y) 精确放一个 `w × h` 的矩形（跳过级联偏移），返回 id。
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

/// 在 (x, y) 放一个 `w × h` 的文本框并写入 `content`，返回 id。
fn text_box(state: &mut EngineState, x: f64, y: f64, w: f64, h: f64, content: &str) -> String {
    let id = handle_text_insert(
        state,
        TextInsertRequest {
            content: None,
            wrap: None,
            auto_fit: None,
            x,
            y,
            width: w,
            height: h,
            zoom: 1.0,
            style: None,
        },
    )
    .expect("插入文本框")
    .selection
    .expect("插入后选中")
    .ids[0]
        .clone();
    if !content.is_empty() {
        commit_text(state, &id, content);
    }
    id
}

/// 两个坐标之间插一条直线连接线，返回 id。
fn line(state: &mut EngineState, start: Point, end: Point) -> String {
    handle_connector_insert(
        state,
        ConnectorInsertRequest {
            start,
            end,
            connector: ConnectorKind::Straight,
            zoom: 1.0,
        },
    )
    .expect("插入连接线")
    .selection
    .expect("插入后选中")
    .ids[0]
        .clone()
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

fn element(state: &EngineState, id: &str) -> Element {
    state.editor.as_ref().expect("编辑器").doc.pages[0]
        .elements
        .iter()
        .find(|element| element.base().id == id)
        .expect("元素在页上")
        .clone()
}

fn base(state: &EngineState, id: &str) -> ElementBase {
    element(state, id).base().clone()
}

fn page_len(state: &EngineState) -> usize {
    state.editor.as_ref().expect("编辑器").doc.pages[0]
        .elements
        .len()
}

fn depth(state: &EngineState) -> usize {
    state.editor.as_ref().expect("编辑器").history.depth()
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

/// 嵌套选择：只选这一个成员、不扩成整组（界面上是「嵌套选择」模式下点组成员）。
fn select_member(state: &mut EngineState, id: &str) {
    state.editor.as_mut().expect("编辑器").selection = vec![id.to_string()];
}

fn arrange(state: &mut EngineState, action: ArrangeAction) -> SceneDto {
    handle_arrange(
        state,
        ArrangeRequest {
            transform_target: None,
            action,
            zoom: 1.0,
        },
    )
    .expect("排列")
}

fn protect(state: &mut EngineState, aspect: ProtectionAspect, on: bool) -> SceneDto {
    arrange(
        state,
        ArrangeAction::SetProtection {
            aspect,
            on: Some(on),
        },
    )
}

fn scene(state: &EngineState) -> SceneDto {
    crate::commands::scene_snapshot(state, 1.0).expect("场景")
}

fn at(x: f64, y: f64) -> GesturePoint {
    GesturePoint {
        x,
        y,
        zoom: 1.0,
        shift: false,
        alt: None,
        snap: Some(false),
        hide_ruler_guides: None,
    }
}

/// 走一遍手势：在 `from` 按下、拖到 `to` 松开（不吸附）。
fn gesture(state: &mut EngineState, kind: GestureKind, from: Point, to: Point) -> SceneDto {
    handle_gesture_begin(
        state,
        GestureBeginRequest {
            kind,
            x: from.x,
            y: from.y,
            zoom: 1.0,
            copy: None,
            recognize: None,
            spring: None,
        },
    )
    .expect("开手势");
    handle_gesture_update(state, at(to.x, to.y)).expect("手势帧");
    handle_gesture_end(state, at(to.x, to.y)).expect("收尾")
}

fn move_to(state: &mut EngineState, from: Point, to: Point) -> SceneDto {
    gesture(state, GestureKind::Move { target: None }, from, to)
}

fn pick(state: &mut EngineState, x: f64, y: f64) -> SceneDto {
    handle_selection_pick(
        state,
        PickRequest {
            x,
            y,
            zoom: 1.0,
            additive: false,
            nested: None,
            cycle_after: None,
        },
    )
    .expect("拾取")
}

fn picked_ids(scene: &SceneDto) -> Vec<String> {
    scene
        .selection
        .as_ref()
        .map(|box_| box_.ids.clone())
        .unwrap_or_default()
}

fn fill_of(state: &EngineState, id: &str) -> Option<String> {
    match element(state, id) {
        Element::Shape(shape) => shape.style.fill.color.clone(),
        Element::Text(text) => text.style.fill.color.clone(),
        Element::Connector(_) => None,
        Element::Image(_) => None,
    }
}

fn stroke_of(state: &EngineState, id: &str) -> String {
    match element(state, id) {
        Element::Shape(shape) => shape.style.stroke.color,
        Element::Text(text) => text.style.stroke.color,
        Element::Connector(connector) => connector.style.color,
        Element::Image(image) => image.style.stroke.color,
    }
}

fn text_of(state: &EngineState, id: &str) -> String {
    match element(state, id) {
        Element::Shape(shape) => shape.text.map(|text| text.content).unwrap_or_default(),
        Element::Connector(connector) => {
            connector.text.map(|text| text.content).unwrap_or_default()
        }
        Element::Text(text) => text.text.content,
        Element::Image(_) => String::new(),
    }
}

fn bold(state: &EngineState, id: &str) -> Option<bool> {
    match element(state, id) {
        Element::Shape(shape) => shape.text.as_ref().map(|text| text.style.bold),
        Element::Connector(connector) => connector.text.as_ref().map(|text| text.style.bold),
        Element::Text(text) => Some(text.text.style.bold),
        Element::Image(_) => None,
    }
}

fn text_color(state: &EngineState, id: &str) -> Option<String> {
    match element(state, id) {
        Element::Shape(shape) => shape.text.as_ref().map(|text| text.style.color.clone()),
        Element::Connector(connector) => {
            connector.text.as_ref().map(|text| text.style.color.clone())
        }
        Element::Text(text) => Some(text.text.style.color.clone()),
        Element::Image(_) => None,
    }
}

/// 样式请求：只给出填充色 / 描边色 / 文字色（`None` 的不改）。
fn style(fill: Option<&str>, stroke: Option<&str>, text_color: Option<&str>) -> StyleRequest {
    StyleRequest {
        shadow_size: None,
        flow_animation: None,
        shadow_edit: None,
        replace_colors: None,
        fill_opacity: None,
        fill: fill.map(Fill::solid),
        stroke: stroke.map(|color| StrokePatch {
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
            color: Some(color.to_string()),
            width: None,
            dash: None,
            opacity: None,
        }),
        begin_arrow: None,
        end_arrow: None,
        connector_kind: None,
        avoid: None,
        shadow: None,
        text_color: text_color.map(str::to_string),
        zoom: 1.0,
    }
}

fn set_style(state: &mut EngineState, req: StyleRequest) {
    handle_element_style_set(state, req).expect("样式");
}

/// 文字样式请求：只改加粗 / 字号。
fn text_style(bold: Option<bool>, size: Option<f64>) -> TextStyleRequest {
    TextStyleRequest {
        editing_id: None,
        style: TextStylePatch {
            font_size: size,
            bold,
            ..Default::default()
        },
        zoom: 1.0,
        wrap: None,
        auto_fit: None,
    }
}

fn close(actual: f64, expected: f64) -> bool {
    (actual - expected).abs() < 1e-6
}

fn geometry_is(state: &EngineState, id: &str, x: f64, y: f64, w: f64, h: f64) -> bool {
    let base = base(state, id);
    close(base.x, x) && close(base.y, y) && close(base.width, w) && close(base.height, h)
}

fn handles_of(scene: &SceneDto) -> Vec<Handle> {
    scene
        .selection
        .as_ref()
        .map(|box_| box_.geometry.handles.iter().map(|h| h.handle).collect())
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// 设置保护：混合态、一步撤销
// ---------------------------------------------------------------------------

#[test]
fn set_protection_toggles_by_the_all_on_rule_and_is_one_undo_step() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    let b = rect(&mut state, 300.0, 100.0, 100.0, 50.0);
    select(&mut state, &[&a, &b]);
    let start = depth(&state);

    // 不给 on：按「全开才关，否则开」——都没开 → 全开
    arrange(
        &mut state,
        ArrangeAction::SetProtection {
            aspect: ProtectionAspect::Width,
            on: None,
        },
    );
    assert!(base(&state, &a).protection.width && base(&state, &b).protection.width);
    assert_eq!(depth(&state), start + 1, "两个元素的一步");
    // 再来一次：全开 → 全关
    arrange(
        &mut state,
        ArrangeAction::SetProtection {
            aspect: ProtectionAspect::Width,
            on: None,
        },
    );
    assert!(!base(&state, &a).protection.width && !base(&state, &b).protection.width);

    // 混合态：只给 b 开，再按一下是「开」（全开才关）
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::Width, true);
    select(&mut state, &[&a, &b]);
    arrange(
        &mut state,
        ArrangeAction::SetProtection {
            aspect: ProtectionAspect::Width,
            on: None,
        },
    );
    assert!(
        base(&state, &a).protection.width && base(&state, &b).protection.width,
        "混合态按一下全开"
    );
    // 显式给 on 就按给的来
    protect(&mut state, ProtectionAspect::Width, false);
    assert!(!base(&state, &a).protection.width && !base(&state, &b).protection.width);
    protect(&mut state, ProtectionAspect::Width, true);
    protect(&mut state, ProtectionAspect::Width, true);
    assert!(base(&state, &a).protection.width, "重复设置不碍事");

    // 改完和原来一样（已经是开的再开一次）：不入撤销栈
    let before_noop = depth(&state);
    protect(&mut state, ProtectionAspect::Width, true);
    assert_eq!(depth(&state), before_noop, "没有变化的设置不入撤销栈");

    // 一步撤销：一次设置的两个元素一起回去
    select(&mut state, &[&a, &b]);
    protect(&mut state, ProtectionAspect::Rotation, true);
    let before_undo = depth(&state);
    handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(depth(&state), before_undo - 1);
    assert!(!base(&state, &a).protection.rotation && !base(&state, &b).protection.rotation);
    assert!(base(&state, &a).protection.width, "之前设的不受影响");
}

#[test]
fn clear_protection_removes_every_flag_but_keeps_the_lock() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    select(&mut state, &[&a]);
    for aspect in ProtectionAspect::ALL {
        protect(&mut state, aspect, true);
    }
    arrange(&mut state, ArrangeAction::Lock);
    assert!(base(&state, &a).locked);
    let before = depth(&state);
    arrange(&mut state, ArrangeAction::ClearProtection);
    assert_eq!(depth(&state), before + 1, "取消所有保护是一步");
    let after = base(&state, &a);
    assert!(after.protection.is_empty(), "清单全清");
    assert!(after.locked, "锁定不动");
    handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert!(
        !base(&state, &a).protection.is_empty(),
        "撤销把清单整份要回来"
    );
    // 一项都没开时无事发生，不入撤销栈
    arrange(&mut state, ArrangeAction::ClearProtection);
    arrange(&mut state, ArrangeAction::ClearProtection);
    let clean = depth(&state);
    arrange(&mut state, ArrangeAction::ClearProtection);
    assert_eq!(depth(&state), clean);
}

#[test]
fn protection_commands_on_an_empty_selection_do_nothing() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    select(&mut state, &[]);
    let before = depth(&state);
    protect(&mut state, ProtectionAspect::Width, true);
    arrange(&mut state, ArrangeAction::ClearProtection);
    assert_eq!(depth(&state), before);
    assert!(base(&state, &a).protection.is_empty());
}

#[test]
fn protection_survives_lock_and_unlock_and_is_carried_by_copies() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    select(&mut state, &[&a]);
    protect(&mut state, ProtectionAspect::Width, true);
    arrange(&mut state, ArrangeAction::Lock);
    // 锁定是一把全锁：即使清单只锁了宽，移动、旋转、删除也都不行
    move_to(
        &mut state,
        Point::new(120.0, 110.0),
        Point::new(150.0, 130.0),
    );
    assert!(geometry_is(&state, &a, 100.0, 100.0, 100.0, 50.0));
    arrange(&mut state, ArrangeAction::Rotate { degrees: 90.0 });
    handle_element_delete(&mut state, DeleteRequest { zoom: 1.0 }).expect("删除");
    assert_eq!(page_len(&state), 1, "锁定的删不掉");
    assert_eq!(base(&state, &a).rotation, 0.0);
    // 全部锁定时保护清单照样可看可改
    select(&mut state, &[&a]);
    protect(&mut state, ProtectionAspect::Height, true);
    assert!(base(&state, &a).protection.height);
    // 解除锁定后回到清单的口径：只剩宽锁着
    arrange(&mut state, ArrangeAction::Unlock);
    assert!(!base(&state, &a).locked);
    move_to(
        &mut state,
        Point::new(120.0, 110.0),
        Point::new(150.0, 130.0),
    );
    assert!(
        geometry_is(&state, &a, 130.0, 120.0, 100.0, 50.0),
        "没锁位置的能挪"
    );
    // 副本带着保护清单
    handle_clipboard(
        &mut state,
        ClipboardRequest {
            target: None,
            action: ClipboardAction::Duplicate,
            zoom: 1.0,
            at: None,
        },
    )
    .expect("再制");
    let copies: Vec<Element> = state.editor.as_ref().expect("编辑器").doc.pages[0]
        .elements
        .iter()
        .filter(|element| element.base().id != a)
        .cloned()
        .collect();
    assert_eq!(copies.len(), 1);
    assert!(
        copies[0].base().protection.width && copies[0].base().protection.height,
        "副本带着保护清单"
    );
}

#[test]
fn clipboard_json_round_trips_the_protection_list_and_reads_old_data() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    select(&mut state, &[&a]);
    protect(&mut state, ProtectionAspect::Delete, true);
    protect(&mut state, ProtectionAspect::Ungroup, true);
    handle_clipboard(
        &mut state,
        ClipboardRequest {
            target: None,
            action: ClipboardAction::Copy,
            zoom: 1.0,
            at: None,
        },
    )
    .expect("复制");
    let exported = handle_clipboard_export(&mut state).expect("导出");
    assert!(exported.contains(r#""protection""#), "{exported}");
    handle_clipboard_import(
        &mut state,
        ClipboardImportRequest {
            rich: None,
            target: None,
            json: Some(exported),
            text: None,
            within: None,
            zoom: 1.0,
        },
    )
    .expect("导入");
    let imported = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[1].clone();
    assert!(imported.base().protection.delete && imported.base().protection.ungroup);
    // 保护清单出现之前复制的数据（没有这个字段）照样读得进来，按全不保护
    let old = json!([{
        "type": "shape",
        "base": {
            "id": "old1", "x": 10.0, "y": 10.0, "width": 40.0, "height": 40.0,
            "rotation": 0.0, "locked": false, "group_id": null
        },
        "shape": "rectangle",
        "style": { "fill": { "kind": "solid", "color": "#ffffff" },
                   "stroke": { "color": "#191919", "width": 1.0, "dash": "solid" } },
        "text": null
    }]);
    handle_clipboard_import(
        &mut state,
        ClipboardImportRequest {
            rich: None,
            target: None,
            json: Some(old.to_string()),
            text: None,
            within: None,
            zoom: 1.0,
        },
    )
    .expect("导入旧数据");
    // 粘贴进来的副本换了新 id：页面上多出来的那一个就是它
    assert_eq!(page_len(&state), 3);
    let pasted = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[2].clone();
    assert_ne!(pasted.base().id, "old1");
    assert!(pasted.base().protection.is_empty(), "旧数据按全不保护");
}

// ---------------------------------------------------------------------------
// 宽 / 高 / 纵横比
// ---------------------------------------------------------------------------

/// 选区里唯一那个 100×50 的矩形，左上角在 (100, 100)。东边手柄在 (208, 125)，南边手柄在 (150, 158)。
fn sized_rect() -> (EngineState, String) {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    select(&mut state, &[&a]);
    (state, a)
}

#[test]
fn locked_width_blocks_the_east_handle_and_the_width_field_but_height_still_resizes() {
    let (mut state, a) = sized_rect();
    protect(&mut state, ProtectionAspect::Width, true);

    // 拖东边手柄把宽拉到 148：宽不动
    gesture(
        &mut state,
        GestureKind::Resize {
            handle: Handle::E,
            target: None,
        },
        Point::new(208.0, 125.0),
        Point::new(258.0, 125.0),
    );
    assert!(
        geometry_is(&state, &a, 100.0, 100.0, 100.0, 50.0),
        "宽锁着：东边手柄拉不动"
    );
    // 拖南边手柄把高拉到 100（手柄离元素边 8pt，指针扣掉它才贴到边上）：高照常改
    gesture(
        &mut state,
        GestureKind::Resize {
            handle: Handle::S,
            target: None,
        },
        Point::new(150.0, 158.0),
        Point::new(150.0, 208.0),
    );
    assert!(
        geometry_is(&state, &a, 100.0, 100.0, 100.0, 100.0),
        "高照常改"
    );
    // 拖东南角：只有高跟着指针（左上角不动）
    gesture(
        &mut state,
        GestureKind::Resize {
            handle: Handle::Se,
            target: None,
        },
        Point::new(208.0, 208.0),
        Point::new(258.0, 258.0),
    );
    assert!(
        geometry_is(&state, &a, 100.0, 100.0, 100.0, 150.0),
        "拖角只改没锁的那一维"
    );
    // 没锁的方面照常：位置能挪
    move_to(
        &mut state,
        Point::new(150.0, 120.0),
        Point::new(180.0, 120.0),
    );
    assert!(geometry_is(&state, &a, 130.0, 100.0, 100.0, 150.0));

    // 「大小」面板：宽锁着
    arrange(
        &mut state,
        ArrangeAction::SetSize {
            width: Some(300.0),
            height: Some(40.0),
            keep_ratio: None,
        },
    );
    assert!(
        geometry_is(&state, &a, 130.0, 100.0, 100.0, 40.0),
        "面板里改宽不生效、高生效"
    );
    arrange(
        &mut state,
        ArrangeAction::SetSize {
            width: Some(300.0),
            height: None,
            keep_ratio: None,
        },
    );
    assert!(
        geometry_is(&state, &a, 130.0, 100.0, 100.0, 40.0),
        "只给宽：什么都不动"
    );

    // 选区框：还能改高，所以可缩放；只画上下两个边手柄（拖角要两维一起改，不画）
    let shown = scene(&state);
    let selection = shown.selection.as_ref().expect("有选中");
    assert!(selection.resizable);
    assert_eq!(handles_of(&shown), vec![Handle::N, Handle::S]);
    assert!(selection.rotatable, "旋转没锁");
}

#[test]
fn locked_height_blocks_the_south_handle_and_the_height_field_but_width_still_resizes() {
    let (mut state, a) = sized_rect();
    protect(&mut state, ProtectionAspect::Height, true);
    gesture(
        &mut state,
        GestureKind::Resize {
            handle: Handle::S,
            target: None,
        },
        Point::new(150.0, 158.0),
        Point::new(150.0, 258.0),
    );
    assert!(
        geometry_is(&state, &a, 100.0, 100.0, 100.0, 50.0),
        "高锁着拖不动"
    );
    gesture(
        &mut state,
        GestureKind::Resize {
            handle: Handle::E,
            target: None,
        },
        Point::new(208.0, 125.0),
        Point::new(258.0, 125.0),
    );
    assert!(
        geometry_is(&state, &a, 100.0, 100.0, 150.0, 50.0),
        "宽照常改"
    );
    arrange(
        &mut state,
        ArrangeAction::SetSize {
            width: None,
            height: Some(90.0),
            keep_ratio: None,
        },
    );
    assert!(
        geometry_is(&state, &a, 100.0, 100.0, 150.0, 50.0),
        "只给高：什么都不动"
    );
    let shown = scene(&state);
    assert!(shown.selection.as_ref().expect("有选中").resizable);
    assert_eq!(handles_of(&shown), vec![Handle::E, Handle::W]);
}

#[test]
fn locked_aspect_ratio_forces_proportional_scaling() {
    let (mut state, a) = sized_rect();
    protect(&mut state, ProtectionAspect::Aspect, true);
    // 拖东边手柄把宽拉到 200：高按比例到 100（等同于一直按着 Shift）
    gesture(
        &mut state,
        GestureKind::Resize {
            handle: Handle::E,
            target: None,
        },
        Point::new(208.0, 125.0),
        Point::new(308.0, 125.0),
    );
    assert!(
        geometry_is(&state, &a, 100.0, 75.0, 200.0, 100.0),
        "等比缩放"
    );
    // 「大小」面板：给了不成比例的宽高，按宽为基准保持比例
    arrange(
        &mut state,
        ArrangeAction::SetSize {
            width: Some(300.0),
            height: Some(10.0),
            keep_ratio: None,
        },
    );
    assert!(
        geometry_is(&state, &a, 100.0, 75.0, 300.0, 150.0),
        "以宽为基准"
    );
    // 选区框照旧可缩放（等比），八个手柄都在
    let shown = scene(&state);
    assert!(shown.selection.as_ref().expect("有选中").resizable);
    assert_eq!(handles_of(&shown).len(), 8);
    // 「调整为一样」也遵守：向一个 40×200 的图形看齐时保持自己的比例
    let reference = rect(&mut state, 500.0, 100.0, 40.0, 200.0);
    select(&mut state, &[&a, &reference]);
    arrange(
        &mut state,
        ArrangeAction::MakeSame {
            what: crate::engine::ops::SameWhat::Width,
        },
    );
    assert!(
        geometry_is(&state, &a, 100.0, 75.0, 40.0, 20.0),
        "等宽时高跟着比例走"
    );
}

#[test]
fn resizing_a_mixed_lock_selection_uses_the_entire_handle_frame() {
    let (mut state, a) = sized_rect();
    let b = rect(&mut state, 300., 100., 100., 50.);
    arrange(&mut state, ArrangeAction::Lock);
    select(&mut state, &[&a, &b]);
    let before = depth(&state);
    let kind = GestureKind::Resize {
        handle: Handle::E,
        target: None,
    };
    let start = Point::new(400., 125.);
    gesture(&mut state, kind.clone(), start, start);
    assert_eq!(depth(&state), before);
    gesture(&mut state, kind, start, Point::new(430., 125.));
    assert!(geometry_is(&state, &a, 100., 100., 110., 50.));
    assert!(geometry_is(&state, &b, 300., 100., 100., 50.));
    assert_eq!(depth(&state), before + 1);
    handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
    assert!(geometry_is(&state, &a, 100., 100., 100., 50.));
    handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
    assert!(geometry_is(&state, &a, 100., 100., 110., 50.));
}

#[test]
fn rotated_multiple_selection_with_one_locked_dimension_has_no_resize_handles() {
    for (aspect, available) in [
        (ProtectionAspect::Width, vec![Handle::N, Handle::S]),
        (ProtectionAspect::Height, vec![Handle::E, Handle::W]),
    ] {
        let (mut state, a) = sized_rect();
        arrange(&mut state, ArrangeAction::SetRotation { degrees: 30. });
        let b = rect(&mut state, 300., 100., 100., 50.);
        select(&mut state, &[&a]);
        let single = protect(&mut state, aspect, true);
        assert_eq!(handles_of(&single), available);
        select(&mut state, &[&a, &b]);
        let both = scene(&state);
        let selection = both.selection.as_ref().unwrap();
        assert!(!selection.resizable && selection.rotatable);
        assert!(handles_of(&both).is_empty());
        let before = depth(&state);
        gesture(
            &mut state,
            GestureKind::Resize {
                handle: available[0],
                target: None,
            },
            Point::new(200., 100.),
            Point::new(180., 70.),
        );
        assert_eq!(depth(&state), before);
        let restored = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert!(restored.selection.as_ref().unwrap().resizable);
        assert_eq!(handles_of(&restored).len(), 8);
    }
}

#[test]
fn width_and_height_both_locked_leave_nothing_resizable() {
    let (mut state, a) = sized_rect();
    protect(&mut state, ProtectionAspect::Width, true);
    protect(&mut state, ProtectionAspect::Height, true);
    gesture(
        &mut state,
        GestureKind::Resize {
            handle: Handle::Se,
            target: None,
        },
        Point::new(208.0, 158.0),
        Point::new(358.0, 308.0),
    );
    assert!(geometry_is(&state, &a, 100.0, 100.0, 100.0, 50.0));
    let shown = scene(&state);
    assert!(
        !shown.selection.as_ref().expect("有选中").resizable,
        "选区不可缩放"
    );
    // 纵横比锁着而某一维也锁着：另一维要保持比例，同样什么都改不了
    select(&mut state, &[&a]);
    protect(&mut state, ProtectionAspect::Height, false);
    protect(&mut state, ProtectionAspect::Aspect, true);
    assert!(!scene(&state).selection.expect("有选中").resizable);
    arrange(
        &mut state,
        ArrangeAction::SetSize {
            width: None,
            height: Some(200.0),
            keep_ratio: None,
        },
    );
    assert!(geometry_is(&state, &a, 100.0, 100.0, 100.0, 50.0));
}

// ---------------------------------------------------------------------------
// 位置
// ---------------------------------------------------------------------------

#[test]
fn locked_horizontal_position_lets_the_move_gesture_go_vertical_only() {
    let (mut state, a) = sized_rect();
    protect(&mut state, ProtectionAspect::X, true);
    // 拖 (30, 20)：只有竖直分量生效
    move_to(
        &mut state,
        Point::new(150.0, 125.0),
        Point::new(180.0, 145.0),
    );
    assert!(
        geometry_is(&state, &a, 100.0, 120.0, 100.0, 50.0),
        "横着不动、竖着照常"
    );
    // 纯水平的拖动完全不动
    move_to(
        &mut state,
        Point::new(150.0, 145.0),
        Point::new(190.0, 145.0),
    );
    assert!(geometry_is(&state, &a, 100.0, 120.0, 100.0, 50.0));
    // 两维都锁着：怎么拖都不动
    protect(&mut state, ProtectionAspect::Y, true);
    move_to(
        &mut state,
        Point::new(150.0, 145.0),
        Point::new(220.0, 245.0),
    );
    assert!(geometry_is(&state, &a, 100.0, 120.0, 100.0, 50.0));

    // 对照：只锁竖直位置时横着能挪
    protect(&mut state, ProtectionAspect::X, false);
    move_to(
        &mut state,
        Point::new(150.0, 145.0),
        Point::new(180.0, 175.0),
    );
    assert!(
        geometry_is(&state, &a, 130.0, 120.0, 100.0, 50.0),
        "只锁竖直：横着照常"
    );
}

#[test]
fn position_locks_apply_to_nudge_align_distribute_and_the_position_fields() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    let b = rect(&mut state, 300.0, 200.0, 100.0, 50.0);
    select(&mut state, &[&a]);
    protect(&mut state, ProtectionAspect::X, true);
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::Y, true);
    select(&mut state, &[&a, &b]);

    // 方向键微调：a 只吃竖直分量、b 只吃水平分量
    arrange(&mut state, ArrangeAction::nudge(10.0, 7.0));
    assert!(geometry_is(&state, &a, 100.0, 107.0, 100.0, 50.0));
    assert!(geometry_is(&state, &b, 310.0, 200.0, 100.0, 50.0));

    // 「位置」输入框：X 只挪得了 b，Y 只挪得了 a
    arrange(
        &mut state,
        ArrangeAction::SetPosition {
            x: Some(50.0),
            y: None,
        },
    );
    assert!(
        geometry_is(&state, &a, 100.0, 107.0, 100.0, 50.0),
        "a 的水平位置锁着"
    );
    assert!(
        geometry_is(&state, &b, 260.0, 200.0, 100.0, 50.0),
        "b 跟着挪"
    );

    // 对齐：左对齐是横向的，a 不动；上对齐是纵向的，b 不动
    let a_before = base(&state, &a);
    arrange(
        &mut state,
        ArrangeAction::Align {
            alignment: crate::engine::ops::Alignment::Left,
            target: crate::engine::dto::ArrangeTarget::Selection,
        },
    );
    assert_eq!(
        base(&state, &a).x,
        a_before.x,
        "左对齐挪不动水平位置锁着的 a"
    );
    let b_before = base(&state, &b);
    arrange(
        &mut state,
        ArrangeAction::Align {
            alignment: crate::engine::ops::Alignment::Top,
            target: crate::engine::dto::ArrangeTarget::Selection,
        },
    );
    assert_eq!(
        base(&state, &b).y,
        b_before.y,
        "上对齐挪不动垂直位置锁着的 b"
    );

    // 分布：横向分布跳过 a、纵向分布跳过 b（它们不占「中间」的名额），其余的照常铺开
    let c = rect(&mut state, 500.0, 400.0, 100.0, 50.0);
    let d = rect(&mut state, 700.0, 100.0, 100.0, 50.0);
    select(&mut state, &[&a, &b, &c, &d]);
    let a_before = base(&state, &a);
    let b_before = base(&state, &b);
    arrange(
        &mut state,
        ArrangeAction::Distribute {
            axis: crate::engine::ops::DistributeAxis::Horizontal,
            basis: None,
            target: crate::engine::dto::ArrangeTarget::Page,
        },
    );
    assert_eq!(base(&state, &a).x, a_before.x, "横向分布不动 a");
    assert_ne!(base(&state, &d).x, 700.0, "其余的照常横向铺开");
    arrange(
        &mut state,
        ArrangeAction::Distribute {
            axis: crate::engine::ops::DistributeAxis::Vertical,
            basis: None,
            target: crate::engine::dto::ArrangeTarget::Page,
        },
    );
    assert_eq!(base(&state, &b).y, b_before.y, "纵向分布不动 b");
    assert_ne!(
        base(&state, &a).y,
        a_before.y,
        "a 的垂直位置没锁：跟着纵向铺开"
    );
}

// ---------------------------------------------------------------------------
// 旋转
// ---------------------------------------------------------------------------

#[test]
fn locked_rotation_blocks_the_handle_the_menu_and_the_angle_field() {
    let (mut state, a) = sized_rect();
    protect(&mut state, ProtectionAspect::Rotation, true);
    // 旋转手柄：没有手势
    gesture(
        &mut state,
        GestureKind::Rotate { target: None },
        Point::new(150.0, 76.0),
        Point::new(210.0, 125.0),
    );
    assert_eq!(base(&state, &a).rotation, 0.0, "拖旋转手柄不转");
    assert!(geometry_is(&state, &a, 100.0, 100.0, 100.0, 50.0));
    // 「旋转」下拉与「大小」里的角度
    arrange(&mut state, ArrangeAction::Rotate { degrees: 90.0 });
    arrange(&mut state, ArrangeAction::SetRotation { degrees: 45.0 });
    assert_eq!(base(&state, &a).rotation, 0.0);
    // 选区框标明不可旋转（前端不画旋转手柄），缩放手柄照旧
    let shown = scene(&state);
    assert!(!shown.selection.as_ref().expect("有选中").rotatable);
    assert_eq!(handles_of(&shown).len(), 8);
    // 没锁的方面照常：能挪、能改大小、能改样式
    move_to(
        &mut state,
        Point::new(150.0, 125.0),
        Point::new(180.0, 125.0),
    );
    assert!(geometry_is(&state, &a, 130.0, 100.0, 100.0, 50.0));
    set_style(&mut state, style(Some(RED), None, None));
    assert_eq!(fill_of(&state, &a).as_deref(), Some(RED));
    // 对照：没锁旋转的转得动
    protect(&mut state, ProtectionAspect::Rotation, false);
    arrange(&mut state, ArrangeAction::Rotate { degrees: 90.0 });
    assert!(close(base(&state, &a).rotation, 90.0));
    assert!(scene(&state).selection.expect("有选中").rotatable);
}

// ---------------------------------------------------------------------------
// 连接线的起点 / 终点
// ---------------------------------------------------------------------------

#[test]
fn locked_endpoints_cannot_be_dragged_or_reconnected_and_stay_put_when_the_line_moves() {
    let mut state = doc();
    let c = line(
        &mut state,
        Point::new(100.0, 100.0),
        Point::new(300.0, 100.0),
    );
    protect(&mut state, ProtectionAspect::Start, true);
    // 拖起点：没有手势，起点不动
    gesture(
        &mut state,
        GestureKind::Endpoint {
            connector: c.clone(),
            start_side: true,
        },
        Point::new(100.0, 100.0),
        Point::new(60.0, 160.0),
    );
    let (start, end) = ends_of(&state, &c);
    assert_eq!((start.x, start.y), (100.0, 100.0), "起点锁着拖不走");
    assert_eq!((end.x, end.y), (300.0, 100.0));
    // 拖终点：照常
    gesture(
        &mut state,
        GestureKind::Endpoint {
            connector: c.clone(),
            start_side: false,
        },
        Point::new(300.0, 100.0),
        Point::new(360.0, 160.0),
    );
    let (start, end) = ends_of(&state, &c);
    assert_eq!((end.x, end.y), (360.0, 160.0), "终点没锁：拖得动");
    assert_eq!((start.x, start.y), (100.0, 100.0));
    // 整条线挪动：拐点与终点跟着走，锁着的起点留在原处
    move_to(
        &mut state,
        Point::new(230.0, 130.0),
        Point::new(260.0, 150.0),
    );
    let (start, end) = ends_of(&state, &c);
    assert_eq!((start.x, start.y), (100.0, 100.0), "整条线挪动时起点不动");
    assert_eq!((end.x, end.y), (390.0, 180.0), "终点跟着走");
    // 方向键微调同理
    arrange(&mut state, ArrangeAction::nudge(5.0, 5.0));
    let (start, end) = ends_of(&state, &c);
    assert_eq!((start.x, start.y), (100.0, 100.0));
    assert_eq!((end.x, end.y), (395.0, 185.0));
    // 对照：终点锁了之后终点也留下；都没锁时整条线一起走
    protect(&mut state, ProtectionAspect::End, true);
    arrange(&mut state, ArrangeAction::nudge(1.0, 1.0));
    let (start, end) = ends_of(&state, &c);
    assert_eq!((start.x, start.y), (100.0, 100.0));
    assert_eq!((end.x, end.y), (395.0, 185.0), "终点也锁着");
    protect(&mut state, ProtectionAspect::Start, false);
    protect(&mut state, ProtectionAspect::End, false);
    arrange(&mut state, ArrangeAction::nudge(2.0, 0.0));
    let (start, end) = ends_of(&state, &c);
    assert_eq!((start.x, start.y), (102.0, 100.0), "都没锁：整条线一起走");
    assert_eq!((end.x, end.y), (397.0, 185.0));
}

/// 连接线两端在文档坐标里的位置。
fn ends_of(state: &EngineState, id: &str) -> (Point, Point) {
    let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
    let Element::Connector(connector) = page
        .elements
        .iter()
        .find(|element| element.base().id == id)
        .expect("连接线")
    else {
        panic!("应是连接线");
    };
    let (start, end, _, _) = crate::engine::render::connector_ends(&page.elements, connector);
    (start, end)
}

// ---------------------------------------------------------------------------
// 取消组合
// ---------------------------------------------------------------------------

#[test]
fn ungroup_is_blocked_when_any_member_protects_it() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    let b = rect(&mut state, 300.0, 100.0, 100.0, 50.0);
    // 成组之前只给 b 开「阻止取消组合」（成组之后排列命令一律扩成整组，没法只改一个成员）
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::Ungroup, true);
    assert!(!base(&state, &a).protection.ungroup && base(&state, &b).protection.ungroup);
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Group);
    assert!(base(&state, &a).group_id.is_some());
    // 组里任一成员开着，整个组都不能取消组合
    let before = depth(&state);
    arrange(&mut state, ArrangeAction::Ungroup);
    assert!(base(&state, &a).group_id.is_some(), "不能取消组合");
    assert_eq!(depth(&state), before, "静默跳过，不入撤销栈");
    // 选中的只有没开的那个成员（排列会把它扩成整组）也不行：看的是整个组
    select(&mut state, &[&a]);
    arrange(&mut state, ArrangeAction::Ungroup);
    assert!(base(&state, &a).group_id.is_some());
    // 关掉之后就能取消组合了
    protect(&mut state, ProtectionAspect::Ungroup, false);
    arrange(&mut state, ArrangeAction::Ungroup);
    assert!(base(&state, &a).group_id.is_none(), "取消组合");
    assert!(base(&state, &b).group_id.is_none());
}

// ---------------------------------------------------------------------------
// 文字
// ---------------------------------------------------------------------------

fn doc_with_labelled_shape() -> (EngineState, String) {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 200.0, 100.0);
    commit_text(&mut state, &a, "开始节点");
    select(&mut state, &[&a]);
    (state, a)
}

#[test]
fn inline_format_targets_one_selected_member_and_preserves_the_selection() {
    let (mut state, a) = doc_with_labelled_shape();
    let b = rect(&mut state, 330., 120., 100., 60.);
    commit_text(&mut state, &b, "另一项");
    let mut req = text_style(Some(true), None);
    req.editing_id = Some(a.clone());
    select(&mut state, &[&b]);
    let original = depth(&state);
    handle_text_style_set(&mut state, req.clone()).unwrap();
    assert_eq!(depth(&state), original);
    select(&mut state, &[&a]);
    protect(&mut state, ProtectionAspect::GroupStyle, true);
    select(&mut state, &[&b, &a]);
    let selected = picked_ids(&scene(&state));
    let before = depth(&state);
    let styled = handle_text_style_set(&mut state, req.clone()).unwrap();
    assert_eq!(picked_ids(&styled), selected);
    assert_eq!(bold(&state, &a), Some(true));
    assert_eq!(bold(&state, &b), Some(false));
    assert_eq!(depth(&state), before + 1);
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
    assert_eq!(picked_ids(&undone), selected);
    assert_eq!(bold(&state, &a), Some(false));
    for aspect in [ProtectionAspect::Style, ProtectionAspect::Text] {
        select(&mut state, &[&a]);
        protect(&mut state, aspect, true);
        select(&mut state, &[&a, &b]);
        let before = depth(&state);
        handle_text_style_set(&mut state, req.clone()).unwrap();
        assert_eq!(depth(&state), before);
        assert_eq!(bold(&state, &a), Some(false));
        assert_eq!(bold(&state, &b), Some(false));
        select(&mut state, &[&a]);
        protect(&mut state, aspect, false);
    }
}

#[test]
fn protected_text_cannot_be_edited_or_restyled() {
    let (mut state, a) = doc_with_labelled_shape();
    protect(&mut state, ProtectionAspect::Text, true);
    // 提交文字不生效
    commit_text(&mut state, &a, "改过的文字");
    assert_eq!(text_of(&state, &a), "开始节点", "文字提交不生效");
    // 文字样式不生效（字体、加粗、文字色）
    handle_text_style_set(&mut state, text_style(Some(true), Some(20.0))).expect("文字样式");
    assert_eq!(bold(&state, &a), Some(false), "加粗不生效");
    set_style(&mut state, style(None, None, Some(RED)));
    assert_eq!(
        text_color(&state, &a).as_deref(),
        Some("#191919"),
        "文字色不生效"
    );
    // 查找照样找得到，整页替换静默跳过它，替换当前命中说明原因
    let hits = handle_text_find(
        &state,
        crate::engine::dto::TextFindRequest {
            query: "开始".to_string(),
            case_sensitive: false,
            whole_word: false,
        },
    )
    .expect("查找");
    assert_eq!(hits.len(), 1, "查找照样找得到");
    handle_text_replace(
        &mut state,
        TextReplaceRequest {
            query: "开始".to_string(),
            replacement: "结束".to_string(),
            case_sensitive: false,
            whole_word: false,
            scope: ReplaceScope::Page,
            element_id: None,
            start: None,
            zoom: 1.0,
        },
    )
    .expect("整页替换");
    assert_eq!(text_of(&state, &a), "开始节点", "替换不生效");
    let err = handle_text_replace(
        &mut state,
        TextReplaceRequest {
            query: "开始".to_string(),
            replacement: "结束".to_string(),
            case_sensitive: false,
            whole_word: false,
            scope: ReplaceScope::Current,
            element_id: Some(a.clone()),
            start: Some(0),
            zoom: 1.0,
        },
    )
    .expect_err("替换当前命中");
    assert_eq!(err.code(), "invalid_input");
    // 没锁的方面照常：填充、线条、位置都能改
    set_style(&mut state, style(Some(RED), Some(BLUE), None));
    assert_eq!(fill_of(&state, &a).as_deref(), Some(RED));
    assert_eq!(stroke_of(&state, &a), BLUE);
    move_to(
        &mut state,
        Point::new(200.0, 150.0),
        Point::new(230.0, 150.0),
    );
    assert_eq!(base(&state, &a).x, 130.0);
    // 对照：关掉之后文字能改
    protect(&mut state, ProtectionAspect::Text, false);
    commit_text(&mut state, &a, "改过的文字");
    assert_eq!(text_of(&state, &a), "改过的文字");
    handle_text_style_set(&mut state, text_style(Some(true), None)).expect("文字样式");
    assert_eq!(bold(&state, &a), Some(true));
}

// ---------------------------------------------------------------------------
// 选中 / 边缘拾取
// ---------------------------------------------------------------------------

#[test]
fn protected_select_is_invisible_to_picking_marquee_and_select_all() {
    let mut state = doc();
    let a = rect(&mut state, 0.0, 0.0, 100.0, 50.0);
    // b 与 a 完全重叠、压在上面：平时点到的是 b
    let b = rect(&mut state, 0.0, 0.0, 100.0, 50.0);
    assert_eq!(picked_ids(&pick(&mut state, 50.0, 25.0)), vec![b.clone()]);
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::Select, true);
    // 点不到：点到的是它下面的 a
    assert_eq!(
        picked_ids(&pick(&mut state, 50.0, 25.0)),
        vec![a.clone()],
        "对拾取而言等同于隐藏"
    );
    // 框选框不进
    let boxed = handle_selection_marquee(
        &mut state,
        MarqueeRequest {
            x: -20.0,
            y: -20.0,
            width: 200.0,
            height: 100.0,
            contains: true,
            zoom: 1.0,
            nested: None,
        },
    )
    .expect("框选");
    assert_eq!(picked_ids(&boxed), vec![a.clone()]);
    // 全选、按类型选择都跳过它
    assert_eq!(
        picked_ids(&handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选")),
        vec![a.clone()]
    );
    assert_eq!(
        picked_ids(
            &handle_selection_by_kind(
                &mut state,
                SelectionKindRequest {
                    subtract: None,
                    nested: None,
                    scope: None,
                    layer_ids: None,
                    kinds: vec![ElementKindTag::Shape],
                    zoom: 1.0,
                },
            )
            .expect("按类型选择")
        ),
        vec![a.clone()]
    );
    // 程序设置的选择集不受限（界面回显、别的入口要它）
    select(&mut state, &[&b]);
    assert_eq!(
        scene(&state).selection.expect("有选中").ids,
        vec![b.clone()]
    );
    // 锁定不算阻止选中：锁定的元素照旧点得到（才能选中它去解除锁定）
    protect(&mut state, ProtectionAspect::Select, false);
    arrange(&mut state, ArrangeAction::Lock);
    assert_eq!(picked_ids(&pick(&mut state, 50.0, 25.0)), vec![b.clone()]);
}

#[test]
fn edge_pick_only_hits_the_interior_beyond_the_edge_band() {
    let mut state = doc();
    let a = rect(&mut state, 0.0, 0.0, 100.0, 50.0);
    // 对照：平时描边外 3pt 也能点中
    assert_eq!(picked_ids(&pick(&mut state, 103.0, 25.0)), vec![a.clone()]);
    select(&mut state, &[&a]);
    protect(&mut state, ProtectionAspect::EdgePick, true);
    // 边缘带 = 描边半宽 0.5 + 4 屏幕像素 = 4.5pt：描边外、描边上、描边内 4pt 都点不到
    for (x, y) in [
        (103.0, 25.0),
        (100.0, 25.0),
        (96.0, 25.0),
        (50.0, 3.0),
        (-1.0, 25.0),
    ] {
        assert!(
            pick(&mut state, x, y).selection.is_none(),
            "({x}, {y}) 在边缘带里，点不到"
        );
    }
    // 往里一点就点得到
    assert_eq!(picked_ids(&pick(&mut state, 95.0, 25.0)), vec![a.clone()]);
    assert_eq!(picked_ids(&pick(&mut state, 50.0, 25.0)), vec![a.clone()]);
    // 放大到 200%：带宽跟着缩到 2.5pt
    let zoomed = handle_selection_pick(
        &mut state,
        PickRequest {
            x: 98.0,
            y: 25.0,
            zoom: 2.0,
            additive: false,
            nested: None,
            cycle_after: None,
        },
    )
    .expect("拾取");
    assert!(zoomed.selection.is_none(), "2pt 还在带里");
    let zoomed = handle_selection_pick(
        &mut state,
        PickRequest {
            x: 97.0,
            y: 25.0,
            zoom: 2.0,
            additive: false,
            nested: None,
            cycle_after: None,
        },
    )
    .expect("拾取");
    assert_eq!(picked_ids(&zoomed), vec![a.clone()], "3pt 出了带");

    // 文本框同理
    let t = text_box(&mut state, 300.0, 0.0, 120.0, 40.0, "说明");
    select(&mut state, &[&t]);
    protect(&mut state, ProtectionAspect::EdgePick, true);
    assert!(
        pick(&mut state, 418.0, 20.0).selection.is_none(),
        "贴着边框点不到"
    );
    assert_eq!(picked_ids(&pick(&mut state, 410.0, 20.0)), vec![t.clone()]);

    // 空心图形本来就只能点线：描边照旧点得到，内部照旧点不到
    select(&mut state, &[&a]);
    handle_element_style_set(
        &mut state,
        StyleRequest {
            fill: Some(Fill::none()),
            ..style(None, None, None)
        },
    )
    .expect("去填充");
    assert_eq!(fill_of(&state, &a), None);
    assert_eq!(
        picked_ids(&pick(&mut state, 100.0, 25.0)),
        vec![a.clone()],
        "空心：点线"
    );
    assert!(
        pick(&mut state, 50.0, 25.0).selection.is_none(),
        "空心：内部点不穿"
    );
}

// ---------------------------------------------------------------------------
// 删除
// ---------------------------------------------------------------------------

#[test]
fn protected_delete_survives_delete_and_cut_but_can_be_copied() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    let b = rect(&mut state, 300.0, 100.0, 100.0, 50.0);
    // 钉在 b 上的一条连接线：b 删不掉，这条线也跟着留下
    let c = line(
        &mut state,
        Point::new(350.0, 125.0),
        Point::new(600.0, 125.0),
    );
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::Delete, true);
    // 只选 a、b：连接线没选中，它钉在 b 上，b 删不掉它就跟着留下
    select(&mut state, &[&a, &b]);
    let before = depth(&state);
    handle_element_delete(&mut state, DeleteRequest { zoom: 1.0 }).expect("删除");
    assert_eq!(page_len(&state), 2, "a 删掉了，b 留下");
    assert!(state.editor.as_ref().expect("编辑器").doc.pages[0]
        .elements
        .iter()
        .any(|element| element.base().id == b));
    assert_eq!(depth(&state), before + 1, "删 a 是一步");
    // 只选它一个时删除是空变更
    select(&mut state, &[&b]);
    let protected = scene(&state).selection.unwrap();
    assert!(!protected.all_locked);
    assert_eq!(protected.can_remove, Some(false));
    let before = depth(&state);
    handle_element_delete(&mut state, DeleteRequest { zoom: 1.0 }).expect("删除");
    assert_eq!(depth(&state), before, "没有可删的：不入撤销栈");
    assert_eq!(page_len(&state), 2);

    // 剪切：只剪走没保护的
    select(&mut state, &[&c, &b]);
    assert_eq!(scene(&state).selection.unwrap().can_remove, Some(true));
    handle_clipboard(
        &mut state,
        ClipboardRequest {
            target: None,
            action: ClipboardAction::Cut,
            zoom: 1.0,
            at: None,
        },
    )
    .expect("剪切");
    assert!(
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .any(|element| element.base().id == b),
        "b 剪不走"
    );
    assert_eq!(
        state.editor.as_ref().expect("编辑器").clipboard.len(),
        1,
        "剪贴板里只有连接线"
    );
    // 复制、再制不带删除保护的意思：照常带着它
    select(&mut state, &[&b]);
    handle_clipboard(
        &mut state,
        ClipboardRequest {
            target: None,
            action: ClipboardAction::Copy,
            zoom: 1.0,
            at: None,
        },
    )
    .expect("复制");
    assert_eq!(state.editor.as_ref().expect("编辑器").clipboard.len(), 1);
    // 清空文本框的文字也不把它收走
    let t = text_box(&mut state, 500.0, 300.0, 120.0, 40.0, "临时说明");
    select(&mut state, &[&t]);
    protect(&mut state, ProtectionAspect::Delete, true);
    commit_text(&mut state, &t, "");
    assert!(
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .any(|element| element.base().id == t),
        "删不掉的文本框清空后留着（空的）"
    );
    assert_eq!(text_of(&state, &t), "");
    // 对照：没保护的文本框清空就收走
    let u = text_box(&mut state, 500.0, 400.0, 120.0, 40.0, "临时说明");
    commit_text(&mut state, &u, "");
    assert!(!state.editor.as_ref().expect("编辑器").doc.pages[0]
        .elements
        .iter()
        .any(|element| element.base().id == u));
}

// ---------------------------------------------------------------------------
// 连接
// ---------------------------------------------------------------------------

#[test]
fn protected_connect_has_no_glue_points_and_pulls_no_new_line() {
    check_new_connections(false);
    check_new_connections(true);
}

fn check_new_connections(lock: bool) {
    let mut state = doc();
    let a = rect(&mut state, 0.0, 0.0, 100.0, 50.0);
    // 已经钉在它上面的一条连接线（下边胶点 → 自由端）：之后它设了「阻止连接」，这条线照常
    let existing = line(&mut state, Point::new(50.0, 50.0), Point::new(600.0, 300.0));
    assert!(matches!(
        element(&state, &existing),
        Element::Connector(connector) if matches!(&connector.start, Endpoint::Port { element_id, .. } if *element_id == a)
    ));
    select(&mut state, &[&a]);
    // 对照：平时有四个胶点，单独选中时场景带着它们
    assert_eq!(
        handle_glue_points(&mut state, ElementIdRequest { id: a.clone() })
            .expect("胶点")
            .len(),
        4
    );
    assert_eq!(scene(&state).glue_points.len(), 4);
    if lock {
        arrange(&mut state, ArrangeAction::Lock);
    } else {
        protect(&mut state, ProtectionAspect::Connect, true);
    }
    assert!(
        handle_glue_points(&mut state, ElementIdRequest { id: a.clone() })
            .expect("胶点")
            .is_empty(),
        "胶点不显示"
    );
    assert!(scene(&state).glue_points.is_empty());
    let before = page_len(&state);

    // 从它的胶点拉线：没有手势，页面上不会多出临时连接线
    let begin = handle_gesture_begin(
        &mut state,
        GestureBeginRequest {
            kind: GestureKind::Connect {
                start: Endpoint::Port {
                    element_id: a.clone(),
                    port: PortRef::Index { index: 1 },
                },
                connector: None,
                plain: None,
                avoid: None,
                freehand: None,
            },
            x: 100.0,
            y: 25.0,
            zoom: 1.0,
            copy: None,
            recognize: None,
            spring: None,
        },
    )
    .expect("拉线");
    assert_eq!(begin.items.len(), before, "拉不出新连接线");
    assert!(state.editor.as_ref().expect("编辑器").gesture.is_none());
    handle_gesture_end(&mut state, at(200.0, 25.0)).expect("迟到的收尾无事可做");
    assert_eq!(page_len(&state), before);

    // 别的连接线的端点拖过去不吸它
    let c = line(&mut state, Point::new(300.0, 0.0), Point::new(400.0, 0.0));
    gesture(
        &mut state,
        GestureKind::Endpoint {
            connector: c.clone(),
            start_side: false,
        },
        Point::new(400.0, 0.0),
        Point::new(50.0, 25.0),
    );
    assert!(
        matches!(
            element(&state, &c),
            Element::Connector(connector) if matches!(connector.end, Endpoint::Free { .. })
        ),
        "落在它上面也是自由端，不钉上去"
    );
    // 按两点插入连接线：端点落在它上面也不钉
    let d = line(&mut state, Point::new(50.0, 25.0), Point::new(700.0, 25.0));
    assert!(matches!(
        element(&state, &d),
        Element::Connector(connector) if matches!(connector.start, Endpoint::Free { .. })
    ));
    // 「+」快速添加拒绝从它拉线
    let err = handle_connected_shape_insert(
        &mut state,
        ConnectedInsertRequest {
            branch: None,
            source: a.clone(),
            port: 1,
            shape: ShapeKind::Rectangle,
            zoom: 1.0,
            force_new: None,
            free_end: None,
        },
    )
    .expect_err("快速添加");
    assert_eq!(err.code(), "invalid_input");
    assert_eq!(page_len(&state), before + 2, "页面上只有 c、d 两条线");

    // 已有的连接线照常：还钉在它上面，图形挪动时线跟着走
    select(&mut state, &[&a]);
    if lock {
        let unlocked = arrange(&mut state, ArrangeAction::Unlock);
        assert_eq!(unlocked.glue_points.len(), 4);
    }
    move_to(&mut state, Point::new(50.0, 25.0), Point::new(90.0, 65.0));
    let (start, _) = ends_of(&state, &existing);
    assert!(
        close(start.x, 90.0) && close(start.y, 90.0),
        "线跟着图形走（还是钉在它下边的胶点上）：{start:?}"
    );
}

// ---------------------------------------------------------------------------
// 样式 / 组合样式 / 组合填充 / 主题
// ---------------------------------------------------------------------------

#[test]
fn protected_style_ignores_style_text_style_quick_style_and_the_format_brush() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    commit_text(&mut state, &a, "来源");
    let b = rect(&mut state, 300.0, 100.0, 100.0, 50.0);
    commit_text(&mut state, &b, "目标");
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::Style, true);

    // 样式：a 改了、b 没改
    select(&mut state, &[&a, &b]);
    set_style(&mut state, style(Some(RED), Some(BLUE), Some(GREEN)));
    assert_eq!(fill_of(&state, &a).as_deref(), Some(RED));
    assert_eq!(stroke_of(&state, &a), BLUE);
    assert_eq!(text_color(&state, &a).as_deref(), Some(GREEN));
    assert_eq!(
        fill_of(&state, &b).as_deref(),
        Some("#ffffff"),
        "b 的填充没动"
    );
    assert_eq!(stroke_of(&state, &b), "#191919", "b 的线条没动");
    assert_eq!(
        text_color(&state, &b).as_deref(),
        Some("#191919"),
        "b 的文字色没动"
    );
    // 只选它自己也不生效（「样式」不分单选 / 多选）
    select(&mut state, &[&b]);
    set_style(&mut state, style(Some(GREEN), None, None));
    assert_eq!(fill_of(&state, &b).as_deref(), Some("#ffffff"));
    // 文字样式不生效
    handle_text_style_set(&mut state, text_style(Some(true), Some(20.0))).expect("文字样式");
    assert_eq!(bold(&state, &b), Some(false));
    // 格式刷：从 a 刷到 b，b 不吃
    handle_style_copy(
        &mut state,
        StyleCopyRequest {
            source: a.clone(),
            targets: vec![b.clone()],
            zoom: 1.0,
        },
    )
    .expect("格式刷");
    assert_eq!(
        fill_of(&state, &b).as_deref(),
        Some("#ffffff"),
        "格式刷不生效"
    );
    assert_eq!(bold(&state, &b), Some(false));
    // 没锁的方面照常：文字能改、能挪、套主题会重新着色（主题另有一项）
    commit_text(&mut state, &b, "改过的文字");
    assert_eq!(text_of(&state, &b), "改过的文字");
    handle_theme_apply(
        &mut state,
        ThemeRequest {
            extras: None,
            theme: "violet".to_string(),
            scheme: None,
            zoom: 1.0,
        },
    )
    .expect("套主题");
    assert_eq!(
        fill_of(&state, &b).as_deref(),
        Some("#efe7fb"),
        "主题不归「样式」管"
    );
    // 对照：关掉之后样式生效
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::Style, false);
    set_style(&mut state, style(Some(GREEN), None, None));
    assert_eq!(fill_of(&state, &b).as_deref(), Some(GREEN));
}

#[test]
fn group_style_and_group_fill_only_apply_when_the_element_is_selected_alone() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    let b = rect(&mut state, 300.0, 100.0, 100.0, 50.0);
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::GroupStyle, true);

    // 多选套样式：a 改了，b 不动
    select(&mut state, &[&a, &b]);
    set_style(&mut state, style(Some(RED), Some(BLUE), None));
    assert_eq!(fill_of(&state, &a).as_deref(), Some(RED));
    assert_eq!(
        fill_of(&state, &b).as_deref(),
        Some("#ffffff"),
        "多选：b 不跟着套"
    );
    // 只选中它自己：照常
    select(&mut state, &[&b]);
    set_style(&mut state, style(Some(RED), Some(BLUE), None));
    assert_eq!(fill_of(&state, &b).as_deref(), Some(RED), "单选：照常套");

    // 「组合填充」：多选时只有填充不生效，线条与文字照常
    protect(&mut state, ProtectionAspect::GroupStyle, false);
    protect(&mut state, ProtectionAspect::GroupFill, true);
    set_style(&mut state, style(Some("#ffffff"), Some("#191919"), None));
    select(&mut state, &[&a, &b]);
    set_style(&mut state, style(Some(GREEN), Some(BLUE), Some(GREEN)));
    assert_eq!(fill_of(&state, &a).as_deref(), Some(GREEN));
    assert_eq!(
        fill_of(&state, &b).as_deref(),
        Some("#ffffff"),
        "多选：b 的填充不跟着套"
    );
    assert_eq!(stroke_of(&state, &b), BLUE, "多选：b 的线条照常套");
    assert_eq!(
        text_color(&state, &b).as_deref(),
        Some(GREEN),
        "多选：b 的文字色照常套"
    );
    select(&mut state, &[&b]);
    set_style(&mut state, style(Some(RED), None, None));
    assert_eq!(
        fill_of(&state, &b).as_deref(),
        Some(RED),
        "单选：填充照常套"
    );

    // 格式刷一次刷多个：锁了「组合样式」的不吃；锁了「组合填充」的只把填充还原
    let c = rect(&mut state, 500.0, 100.0, 100.0, 50.0);
    handle_style_copy(
        &mut state,
        StyleCopyRequest {
            source: a.clone(),
            targets: vec![b.clone(), c.clone()],
            zoom: 1.0,
        },
    )
    .expect("格式刷");
    assert_eq!(stroke_of(&state, &b), BLUE, "b 的线条刷上了");
    assert_eq!(
        fill_of(&state, &b).as_deref(),
        Some(RED),
        "b 的填充还原回去"
    );
    assert_eq!(stroke_of(&state, &c), BLUE, "c 整套刷上");
    assert_eq!(fill_of(&state, &c).as_deref(), Some(GREEN));
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::GroupFill, false);
    protect(&mut state, ProtectionAspect::GroupStyle, true);
    set_style(&mut state, style(Some("#ffffff"), Some("#191919"), None));
    handle_style_copy(
        &mut state,
        StyleCopyRequest {
            source: a.clone(),
            targets: vec![b.clone(), c.clone()],
            zoom: 1.0,
        },
    )
    .expect("格式刷");
    assert_eq!(
        fill_of(&state, &b).as_deref(),
        Some("#ffffff"),
        "多选格式刷：b 整套不吃"
    );
    assert_eq!(fill_of(&state, &c).as_deref(), Some(GREEN), "c 照常");
}

#[test]
fn protected_theme_keeps_its_colors_and_does_not_take_a_color_slot() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    let b = rect(&mut state, 300.0, 100.0, 100.0, 50.0);
    let c = rect(&mut state, 500.0, 100.0, 100.0, 50.0);
    commit_text(&mut state, &b, "标题");
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::Theme, true);
    handle_theme_apply(
        &mut state,
        ThemeRequest {
            extras: None,
            theme: "violet".to_string(),
            scheme: None,
            zoom: 1.0,
        },
    )
    .expect("套主题");
    // b 保持原色（填充、描边、文字），也不占形状的取色序号：a、c 依次取第 0、1 个填充色
    assert_eq!(
        fill_of(&state, &b).as_deref(),
        Some("#ffffff"),
        "b 不重新着色"
    );
    assert_eq!(stroke_of(&state, &b), "#191919");
    assert_eq!(text_color(&state, &b).as_deref(), Some("#191919"));
    assert_eq!(fill_of(&state, &a).as_deref(), Some("#f8f4fd"));
    assert_eq!(fill_of(&state, &c).as_deref(), Some("#efe7fb"));
    // 对照：没保护的全部按顺序取色
    let mut plain = doc();
    for x in [100.0, 300.0, 500.0] {
        rect(&mut plain, x, 100.0, 100.0, 50.0);
    }
    handle_theme_apply(
        &mut plain,
        ThemeRequest {
            extras: None,
            theme: "violet".to_string(),
            scheme: None,
            zoom: 1.0,
        },
    )
    .expect("套主题");
    let fills: Vec<Option<String>> = plain.editor.as_ref().expect("编辑器").doc.pages[0]
        .elements
        .iter()
        .map(|element| match element {
            Element::Shape(shape) => shape.style.fill.color.clone(),
            _ => None,
        })
        .collect();
    assert_eq!(
        fills,
        vec![
            Some("#f8f4fd".to_string()),
            Some("#efe7fb".to_string()),
            Some("#d3bdf3".to_string())
        ]
    );
    // 套主题撤销时连没重新着色的 b 一起回到原样（b 本来就没变）
    handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(fill_of(&state, &a).as_deref(), Some("#ffffff"));
    assert_eq!(fill_of(&state, &c).as_deref(), Some("#ffffff"));
}

// ---------------------------------------------------------------------------
// 整组操作的口径
// ---------------------------------------------------------------------------

#[test]
fn a_group_is_a_unit_no_member_moves_on_a_protected_axis() {
    let mut state = doc();
    let a = rect(&mut state, 100.0, 100.0, 100.0, 50.0);
    let b = rect(&mut state, 300.0, 100.0, 100.0, 50.0);
    // 成组之前只给 b 锁水平位置、宽与旋转（成组之后排列命令一律扩成整组，没法只改一个成员）
    select(&mut state, &[&b]);
    protect(&mut state, ProtectionAspect::X, true);
    protect(&mut state, ProtectionAspect::Width, true);
    protect(&mut state, ProtectionAspect::Rotation, true);
    assert!(!base(&state, &a).protection.x && base(&state, &b).protection.x);
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Group);
    assert!(base(&state, &a).group_id.is_some());

    // 整组都不能横着动（a 被 b 带住），竖着照常
    arrange(&mut state, ArrangeAction::nudge(10.0, 7.0));
    assert!(
        geometry_is(&state, &a, 100.0, 107.0, 100.0, 50.0),
        "a 被 b 带住：只竖着动"
    );
    assert!(geometry_is(&state, &b, 300.0, 107.0, 100.0, 50.0));
    move_to(
        &mut state,
        Point::new(150.0, 125.0),
        Point::new(190.0, 155.0),
    );
    assert!(
        geometry_is(&state, &a, 100.0, 137.0, 100.0, 50.0),
        "拖动同理"
    );
    assert!(geometry_is(&state, &b, 300.0, 137.0, 100.0, 50.0));

    // 整组缩放：任一成员锁了宽，整组横向不动，纵向照常（这里高翻倍）
    let frame = scene(&state).selection.expect("有选中").geometry.bounds;
    let anchor = Point::new(frame.max_x + 8.0, frame.max_y + 8.0);
    gesture(
        &mut state,
        GestureKind::Resize {
            handle: Handle::Se,
            target: None,
        },
        anchor,
        Point::new(anchor.x + 100.0, anchor.y + 50.0),
    );
    assert!(
        geometry_is(&state, &b, 300.0, 137.0, 100.0, 100.0),
        "宽不变、高翻倍"
    );
    assert!(
        geometry_is(&state, &a, 100.0, 137.0, 100.0, 100.0),
        "a 跟着整组只竖着缩放"
    );

    // 整组旋转：任一成员锁了旋转，整组都不转；旋转手柄也不画
    let before = (base(&state, &a), base(&state, &b));
    arrange(&mut state, ArrangeAction::Rotate { degrees: 90.0 });
    assert_eq!(base(&state, &a), before.0, "a 被 b 带住：不转");
    assert_eq!(base(&state, &b), before.1);
    assert!(!scene(&state).selection.expect("有选中").rotatable);

    // 嵌套选择只选 a：场景里就只有 a（a 自己没锁，单独拖它能横着走）
    select_member(&mut state, &a);
    assert_eq!(
        scene(&state).selection.expect("有选中").ids,
        vec![a.clone()]
    );
    assert!(scene(&state).selection.expect("有选中").rotatable);

    // 取消组合之后各算各的：a 横着能动、能转，b 都不动
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Ungroup);
    assert!(base(&state, &a).group_id.is_none());
    arrange(&mut state, ArrangeAction::nudge(10.0, 0.0));
    assert!(
        geometry_is(&state, &a, 110.0, 137.0, 100.0, 100.0),
        "a 横着动了"
    );
    assert!(
        geometry_is(&state, &b, 300.0, 137.0, 100.0, 100.0),
        "b 自己锁着：不动"
    );
    let before_b = base(&state, &b);
    arrange(&mut state, ArrangeAction::Rotate { degrees: 90.0 });
    assert_ne!(base(&state, &a).rotation, 0.0, "a 转了");
    assert_eq!(base(&state, &b), before_b, "b 锁了旋转：不转");
    assert!(
        scene(&state).selection.expect("有选中").rotatable,
        "a 还能转"
    );
}

// ---------------------------------------------------------------------------
// 命令契约：新旧请求都读得进来
// ---------------------------------------------------------------------------

#[test]
fn protection_actions_parse_from_json_with_and_without_on() {
    for (json, expected) in [
        (
            json!({"kind": "set_protection", "aspect": "width", "on": true}),
            ArrangeAction::SetProtection {
                aspect: ProtectionAspect::Width,
                on: Some(true),
            },
        ),
        (
            json!({"kind": "set_protection", "aspect": "edge_pick"}),
            ArrangeAction::SetProtection {
                aspect: ProtectionAspect::EdgePick,
                on: None,
            },
        ),
        (
            json!({"kind": "clear_protection"}),
            ArrangeAction::ClearProtection,
        ),
    ] {
        let parsed: ArrangeAction = serde_json::from_value(json).expect("解析");
        assert_eq!(parsed, expected);
    }
    assert_eq!(
        ProtectionAspect::ALL.len(),
        18,
        "清单共 18 项（第 19 项「取消所有保护」是动作）"
    );
    assert_eq!(Protection::default(), Protection::default());
}

#[test]
fn format_brush_preserves_protected_labels_but_applies_unprotected_channels() {
    let mut state = doc();
    let a = rect(&mut state, 10., 20., 80., 50.);
    let b = rect(&mut state, 130., 20., 80., 50.);
    let c = text_box(&mut state, 20., 100., 130., 24., "文字");
    let d = line(&mut state, Point::new(10., 170.), Point::new(250., 170.));
    commit_text(&mut state, &a, "原节点");
    commit_text(&mut state, &d, "原标注");
    select(&mut state, &[&a, &b, &c, &d]);
    protect(&mut state, ProtectionAspect::Text, true);
    let source = text_box(&mut state, 20., 220., 100., 24., "来源");
    handle_text_style_set(&mut state, text_style(Some(true), Some(22.))).unwrap();
    set_style(&mut state, style(Some(RED), Some(BLUE), Some(GREEN)));
    let before = scene(&state);
    let brush = |ids: &[&str]| StyleCopyRequest {
        source: source.clone(),
        targets: ids.iter().map(|id| id.to_string()).collect(),
        zoom: 1.,
    };
    let unchanged = handle_style_copy(&mut state, brush(&[&a, &b, &d])).unwrap();
    assert_eq!(unchanged.history, before.history);
    assert_eq!(unchanged.items, before.items);
    let applied = handle_style_copy(&mut state, brush(&[&a, &b, &c, &d])).unwrap();
    assert_eq!(
        applied.history.unwrap().undo.len(),
        before.history.unwrap().undo.len() + 1
    );
    assert_eq!(fill_of(&state, &c).as_deref(), Some(RED));
    assert_eq!(stroke_of(&state, &c), BLUE);
    assert_eq!(bold(&state, &c), Some(false));
    assert_eq!(bold(&state, &b), None);
    for id in [&a, &b, &c, &d] {
        assert_ne!(text_color(&state, id).as_deref(), Some(GREEN));
    }
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
    assert_eq!(undone.items, before.items);
}

#[test]
fn format_brush_transfers_label_styles_without_copying_content_or_route() {
    use crate::engine::model::TextPath;
    let mut state = doc();
    let source = line(&mut state, Point::new(20., 60.), Point::new(300., 60.));
    commit_text(&mut state, &source, "来源");
    let mut patch = text_style(Some(true), Some(23.));
    patch.style.text_path = Some(TextPath::Above);
    handle_text_style_set(&mut state, patch).unwrap();
    set_style(
        &mut state,
        StyleRequest {
            flow_animation: Some(true),
            ..style(None, Some(RED), Some(BLUE))
        },
    );

    let a = rect(&mut state, 70., 200., 80., 40.);
    let b = rect(&mut state, 350., 200., 80., 40.);
    commit_text(&mut state, &a, "原节点");
    let wire = line(&mut state, Point::new(150., 220.), Point::new(350., 220.));
    let protected = line(&mut state, Point::new(80., 350.), Point::new(320., 350.));
    protect(&mut state, ProtectionAspect::Style, true);
    let text = text_box(&mut state, 30., 440., 200., 24., "原文");
    let before = scene(&state);
    let endpoints = ends_of(&state, &wire);
    let request = || StyleCopyRequest {
        source: source.clone(),
        targets: vec![a.clone(), text.clone(), wire.clone(), protected.clone()],
        zoom: 1.,
    };
    let after = handle_style_copy(&mut state, request()).unwrap();
    assert_eq!(
        after.history.as_ref().unwrap().undo.len(),
        before.history.as_ref().unwrap().undo.len() + 1
    );
    assert_eq!(ends_of(&state, &wire), endpoints);
    let Element::Connector(target) = element(&state, &wire) else {
        panic!()
    };
    assert!(matches!(target.start, Endpoint::Port { ref element_id, .. } if element_id == &a));
    assert!(matches!(target.end, Endpoint::Port { ref element_id, .. } if element_id == &b));
    assert_eq!(target.flow_animation, Some(true));
    let preset = target.text.unwrap();
    assert!(preset.content.is_empty());
    assert_eq!(preset.style.text_path, Some(TextPath::Above));
    for (id, content) in [(&a, "原节点"), (&text, "原文")] {
        let item = after.items.iter().find(|i| i.id == *id).unwrap();
        let style = item.text_style.as_ref().unwrap();
        assert_eq!(item.raw_text.as_deref(), Some(content));
        assert_eq!(style.text_path, None);
        assert_eq!(style.font_size, 23.);
        assert_eq!(style.color, BLUE);
    }
    assert_eq!(after.items[4], before.items[4]);
    assert_eq!(
        handle_style_copy(&mut state, request()).unwrap().history,
        after.history
    );
    assert_eq!(
        handle_undo(&mut state, SceneRequest { zoom: 1. })
            .unwrap()
            .items,
        before.items
    );
    assert_eq!(
        handle_redo(&mut state, SceneRequest { zoom: 1. })
            .unwrap()
            .items,
        after.items
    );
    commit_text(&mut state, &wire, "新标注");
    assert_eq!(text_color(&state, &wire).as_deref(), Some(BLUE));
    select(&mut state, &[&a]);
    handle_text_style_set(&mut state, text_style(None, Some(14.))).unwrap();
    handle_style_copy(
        &mut state,
        StyleCopyRequest {
            source: a,
            targets: vec![wire.clone()],
            zoom: 1.,
        },
    )
    .unwrap();
    let Element::Connector(target) = element(&state, &wire) else {
        panic!()
    };
    let label = target.text.unwrap();
    assert_eq!(label.content, "新标注");
    assert_eq!(label.style.text_path, Some(TextPath::Above));
    assert_eq!(label.style.font_size, 14.);
    assert_eq!(target.flow_animation, Some(true));
}

#[test]
fn format_brush_does_not_refit_manually_sized_text_when_only_paint_changes() {
    let mut state = doc();
    let source = text_box(&mut state, 60., 120., 160., 30., "源");
    set_style(&mut state, style(Some(RED), Some(BLUE), Some(GREEN)));
    let target = text_box(&mut state, 320., 200., 160., 30., "目标");
    arrange(
        &mut state,
        ArrangeAction::SetSize {
            width: Some(160.),
            height: Some(90.),
            keep_ratio: Some(false),
        },
    );
    let before = base(&state, &target);
    assert_eq!(before.height, 90.);
    let brush = || StyleCopyRequest {
        source: source.clone(),
        targets: vec![target.clone()],
        zoom: 1.,
    };
    handle_style_copy(&mut state, brush()).unwrap();
    assert_eq!(base(&state, &target), before);
    assert_eq!(text_color(&state, &target).as_deref(), Some(GREEN));
    handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
    select(&mut state, &[&target]);
    protect(&mut state, ProtectionAspect::Text, true);
    let protected = base(&state, &target);
    handle_style_copy(&mut state, brush()).unwrap();
    assert_eq!(base(&state, &target), protected);
    assert_ne!(text_color(&state, &target).as_deref(), Some(GREEN));
    assert_eq!(fill_of(&state, &target).as_deref(), Some(RED));
}

#[test]
fn format_brush_changes_connector_kind_using_the_target_route() {
    let mut state = doc();
    let a = line(&mut state, Point::new(20., 20.), Point::new(230., 160.));
    let b = line(&mut state, Point::new(20., 220.), Point::new(230., 240.));
    let stroke = |kind| StyleRequest {
        connector_kind: Some(kind),
        ..style(None, None, None)
    };
    let brush = |source: &str| StyleCopyRequest {
        source: source.into(),
        targets: vec![a.clone()],
        zoom: 1.,
    };
    let endpoints = ends_of(&state, &a);
    set_style(&mut state, stroke(ConnectorKind::Bezier));
    handle_style_copy(&mut state, brush(&b)).unwrap();
    let Element::Connector(curve) = element(&state, &a) else {
        panic!()
    };
    assert_eq!(curve.waypoints.len(), 2);
    assert_eq!(ends_of(&state, &a), endpoints);
    select(&mut state, &[&b]);
    set_style(&mut state, stroke(ConnectorKind::Freehand));
    handle_style_copy(&mut state, brush(&b)).unwrap();
    let Element::Connector(free) = element(&state, &a) else {
        panic!()
    };
    assert!(free.waypoints.is_empty());
    assert!(!free.samples.is_empty());
    select(&mut state, &[&b]);
    set_style(&mut state, stroke(ConnectorKind::Straight));
    handle_style_copy(&mut state, brush(&b)).unwrap();
    let Element::Connector(straight) = element(&state, &a) else {
        panic!()
    };
    assert!(straight.samples.is_empty() && straight.waypoints.is_empty());
    assert_eq!(ends_of(&state, &a), endpoints);
}

#[test]
fn mixed_locks_and_protections_restore_the_whole_selection_in_order() {
    for action in [
        ArrangeAction::Lock,
        ArrangeAction::Unlock,
        ArrangeAction::SetProtection {
            aspect: ProtectionAspect::Width,
            on: Some(true),
        },
        ArrangeAction::ClearProtection,
    ] {
        let mut state = doc();
        let a = rect(&mut state, 20., 20., 80., 50.);
        let b = rect(&mut state, 120., 20., 80., 50.);
        let c = rect(&mut state, 220., 20., 80., 50.);
        protect(&mut state, ProtectionAspect::Width, true);
        arrange(&mut state, ArrangeAction::Lock);
        // 点选次序和页面顺序不同，主选项也不是本次唯一改动的元素。
        let ids = vec![c, b, a];
        state.editor.as_mut().unwrap().selection = ids.clone();
        let before = scene(&state);
        let after = arrange(&mut state, action);
        assert_ne!(before.items, after.items);
        select(&mut state, &[]);
        let undone = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undone.items, before.items);
        assert_eq!(state.editor.as_ref().unwrap().selection, ids);
        select(&mut state, &[]);
        let redone = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(redone.items, after.items);
        assert_eq!(state.editor.as_ref().unwrap().selection, ids);
    }
}
