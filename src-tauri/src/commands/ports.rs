//! 连接点工具：给图形加 / 移动 / 删除自定义连接点，重置连接点。返回场景快照；每种各是一步撤销。
//!
//! 自定义连接点排在元素固定端口表（`ports::PortTable`）里几何来源自带的端口之后，
//! `PortRef::Index { index }` 的下标跟着数。删掉一个连接点时，钉在它上面的连接线不能跳到别的点上：
//! 钉在被删掉那个点上的，端点留在原地、改成按比例坐标记（仍跟着图形走）；钉在后面几个上的，
//! 下标跟着前移。这些改写和删除本身落在同一步撤销里。

use tauri::State;

use crate::commands::{active_page, commit_autosave, commit_change, editor_of_mut, scene_snapshot};
use crate::engine::dto::{PortsAction, PortsEditRequest, SceneDto};
use crate::engine::geom::Point;
use crate::engine::model::{CustomPort, Element, Endpoint, Page, PortRef, ShapeElement};
use crate::engine::ops;
use crate::engine::ports::{self, PortTable};
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

pub fn handle_ports_edit(state: &mut EngineState, req: PortsEditRequest) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let change = plan_ports_edit(&page, &req.action)?;
        commit_change(editor, change, None)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, req.zoom)
}

/// 一次连接点修改的变更：图形自己，加上钉在它的自定义连接点上的连接线（删除 / 重置时要改写端点）。
pub(crate) fn plan_ports_edit(page: &Page, action: &PortsAction) -> AppResult<ops::ChangeSet> {
    match action {
        PortsAction::Define { id, index, port } => {
            let mut shape = editable_shape(page, id)?.clone();
            let mut port = port.clone();
            port.name = port
                .name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            if !(0.0..=1.0).contains(&port.x)
                || !(0.0..=1.0).contains(&port.y)
                || port
                    .name
                    .as_ref()
                    .is_some_and(|s| s.chars().count() > 64 || s.contains(char::is_control))
            {
                return Err(AppError::InvalidInput("连接点的比例坐标或名称无效".into()));
            }
            if let Some(index) = index {
                *shape
                    .ports
                    .get_mut(*index as usize)
                    .ok_or_else(|| AppError::NotFound(format!("连接点 {index} 不存在")))? = port;
            } else {
                shape.ports.push(port);
            }
            ops::update_elements(page, &[Element::Shape(shape)])
        }
        PortsAction::Distribute { id, count } => {
            if !(2..=128).contains(count) {
                return Err(AppError::InvalidInput("连接点等分数须在 2–128 之间".into()));
            }
            let mut shape = editable_shape(page, id)?.clone();
            ports::distribute_custom_ports(&mut shape, *count);
            ops::update_elements(page, &[Element::Shape(shape)])
        }
        PortsAction::Add { id, point } => {
            let mut shape = editable_shape(page, id)?.clone();
            let ratio = ports::ratio_of(&shape.base, *point);
            shape.ports.push(CustomPort {
                x: ratio.x,
                y: ratio.y,
                name: None,
            });
            ops::update_elements(page, &[Element::Shape(shape)])
        }
        PortsAction::Move { id, index, point } => {
            let mut shape = editable_shape(page, id)?.clone();
            let ratio = ports::ratio_of(&shape.base, *point);
            let port = shape
                .ports
                .get_mut(*index as usize)
                .ok_or_else(|| AppError::NotFound(format!("连接点 {} 不存在", index)))?;
            port.x = ratio.x;
            port.y = ratio.y;
            ops::update_elements(page, &[Element::Shape(shape)])
        }
        PortsAction::Remove { id, index } => remove_custom_ports(page, id, Some(*index)),
        PortsAction::Reset { id } => remove_custom_ports(page, id, None),
    }
}

/// 目标图形：必须是当前页上未锁定的图形。连接点工具只管图形——文本框、连接线没有自定义连接点。
pub(super) fn editable_shape<'a>(page: &'a Page, id: &str) -> AppResult<&'a ShapeElement> {
    match ports::find_element(page, id) {
        Some(element @ Element::Shape(_))
            if crate::engine::layers::is_locked(page, element)
                || crate::engine::layers::is_hidden(page, element) =>
        {
            Err(AppError::InvalidInput(
                "图形已锁定，不能改它的连接点".to_string(),
            ))
        }
        Some(Element::Shape(shape)) => Ok(shape),
        Some(_) => Err(AppError::InvalidInput(format!(
            "元素 {id} 不是图形，没有自定义连接点"
        ))),
        None => Err(AppError::NotFound(format!("图形 {id} 不存在"))),
    }
}

/// 删掉图形上的自定义连接点：`removed` 是下标，`None` 是全部（重置）。同时改写钉在它们上面的连接线：
/// 钉在被删掉那个点上的端点留在原地（改成比例点），钉在后面几个上的下标前移。
fn remove_custom_ports(page: &Page, id: &str, removed: Option<u32>) -> AppResult<ops::ChangeSet> {
    let shape = editable_shape(page, id)?;
    if removed.is_some_and(|index| index as usize >= shape.ports.len()) {
        let index = removed.expect("上面已确认有值");
        return Err(AppError::NotFound(format!("连接点 {index} 不存在")));
    }
    // 排在被删掉那个点（全部重置时是第一个）之后的自定义连接点，下标都要前移
    let first_removed = removed.map_or(0, |index| index as usize);
    let base_count = PortTable::of(shape).base_count();
    let mut updated = shape.clone();
    match removed {
        Some(index) => {
            updated.ports.remove(index as usize);
        }
        None => updated.ports.clear(),
    }
    let mut changes: Vec<Element> = vec![Element::Shape(updated)];
    for element in &page.elements {
        let Element::Connector(connector) = element else {
            continue;
        };
        // 锁定的连接线照样改写：这是保住它钉在哪个点上的修补，不是拖动
        let mut copy = connector.clone();
        let mut changed = false;
        for end in [&mut copy.start, &mut copy.end] {
            let Endpoint::Port {
                element_id,
                port: PortRef::Index { index },
            } = end
            else {
                continue;
            };
            if element_id != id {
                continue;
            }
            // 下标落在几何来源自带的端口上、或越界（旧引用）：不动
            let Some(at) = (*index as usize).checked_sub(base_count) else {
                continue;
            };
            let Some(custom) = shape.ports.get(at) else {
                continue;
            };
            // 钉在被删掉的那个点上（全部重置时是任何一个）：留在原地，改成按比例坐标记
            // （位置、出线方向都不变）
            if removed.is_none_or(|removed| removed as usize == at) {
                *end = Endpoint::Port {
                    element_id: id.to_string(),
                    port: PortRef::Ratio {
                        point: Point::new(custom.x, custom.y),
                    },
                };
                changed = true;
            } else if at > first_removed {
                // 排在后面的：仍钉在同一个点上，下标前移一位
                *index -= 1;
                changed = true;
            }
        }
        if changed {
            changes.push(Element::Connector(copy));
        }
    }
    crate::engine::symbol_sheet::remove_ports(
        page,
        &mut changes,
        id,
        base_count + first_removed + 1,
        removed.is_none(),
    );
    ops::update_elements(page, &changes)
}

#[tauri::command]
pub fn ports_edit(state: State<'_, SharedState>, req: PortsEditRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_ports_edit(&mut guard, req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::{
        connection_target, handle_gesture_begin, handle_gesture_cancel, handle_gesture_end,
        handle_gesture_update, handle_glue_points, handle_redo, handle_undo,
    };
    use crate::engine::dto::{
        ElementIdRequest, GestureBeginRequest, GestureKind, GesturePoint, NewDocRequest,
        SceneRequest,
    };
    use crate::engine::model::{ConnectorElement, ConnectorKind, LineStyle, ShapeKind};
    use crate::engine::render;
    use crate::engine::routing::Route;

    /// 新建文档，页面上放一个矩形 (100,100) 200×100；返回它的 id。
    fn doc_with_rect() -> (EngineState, String) {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = put_rect(&mut state, 100.0, 100.0, 200.0, 100.0);
        (state, id)
    }

    /// 直接往页面上放一个矩形（不经插入命令，不会被级联偏移挪走）。
    fn put_rect(state: &mut EngineState, x: f64, y: f64, w: f64, h: f64) -> String {
        let element = Element::Shape(ShapeElement::new(x, y, w, h, ShapeKind::Rectangle));
        let id = element.base().id.clone();
        state
            .editor
            .as_mut()
            .expect("编辑器")
            .doc
            .pages
            .last_mut()
            .expect("页面")
            .elements
            .push(element);
        id
    }

    fn page(state: &EngineState) -> Page {
        state.editor.as_ref().expect("编辑器").doc.pages[0].clone()
    }

    fn shape_of(state: &EngineState, id: &str) -> ShapeElement {
        match ports::find_element(&page(state), id).expect("图形") {
            Element::Shape(shape) => shape.clone(),
            _ => panic!("应是图形"),
        }
    }

    fn connector_of(state: &EngineState, id: &str) -> ConnectorElement {
        match ports::find_element(&page(state), id).expect("连接线") {
            Element::Connector(connector) => connector.clone(),
            _ => panic!("应是连接线"),
        }
    }

    /// 放一条连接线：两端任选 `Endpoint`。
    fn put_line(
        state: &mut EngineState,
        start: Endpoint,
        end: Endpoint,
        kind: ConnectorKind,
    ) -> String {
        let connector = ConnectorElement {
            base: crate::engine::model::ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: kind,
            start,
            end,
            waypoints: Vec::new(),
            style: LineStyle::default(),
            text: None,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
            avoid: true,
        };
        let id = connector.base.id.clone();
        state
            .editor
            .as_mut()
            .expect("编辑器")
            .doc
            .pages
            .last_mut()
            .expect("页面")
            .elements
            .push(Element::Connector(connector));
        id
    }

    fn index_port(element: &str, index: u32) -> Endpoint {
        Endpoint::Port {
            element_id: element.to_string(),
            port: PortRef::Index { index },
        }
    }

    fn edit(state: &mut EngineState, action: PortsAction) -> SceneDto {
        handle_ports_edit(state, PortsEditRequest { action, zoom: 1.0 }).expect("连接点修改")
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

    fn begin(state: &mut EngineState, kind: GestureKind, x: f64, y: f64) {
        handle_gesture_begin(
            state,
            GestureBeginRequest {
                kind,
                x,
                y,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开手势");
    }

    fn undo(state: &mut EngineState) {
        handle_undo(state, SceneRequest { zoom: 1.0 }).expect("撤销");
    }

    fn redo(state: &mut EngineState) {
        handle_redo(state, SceneRequest { zoom: 1.0 }).expect("重做");
    }

    fn custom_port(state: &EngineState, element: &str, index: u32) -> Option<(f64, f64)> {
        scene_dots(state)
            .custom_ports
            .iter()
            .find(|dot| dot.element == element && dot.index == index)
            .map(|dot| (dot.x, dot.y))
    }

    fn scene_dots(state: &EngineState) -> SceneDto {
        scene_snapshot(state, 1.0).expect("场景")
    }

    fn assert_point(actual: (f64, f64), expected: (f64, f64)) {
        assert!(
            (actual.0 - expected.0).abs() < 1e-6 && (actual.1 - expected.1).abs() < 1e-6,
            "{actual:?} ≠ {expected:?}"
        );
    }

    /// 端点此刻解析出来的位置。
    fn resolved(state: &EngineState, line: &str, start_side: bool) -> Point {
        let page = page(state);
        let connector = connector_of(state, line);
        let (start, end, _, _) = render::connector_ends(&page.elements, &connector);
        if start_side {
            start
        } else {
            end
        }
    }

    #[test]
    fn precise_named_port_keeps_its_line_through_update_and_undo() {
        let (mut state, rect) = doc_with_rect();
        let define = |index, x, name: &str| PortsAction::Define {
            id: rect.clone(),
            index,
            port: CustomPort {
                x,
                y: 0.25,
                name: Some(name.into()),
            },
        };
        let created = edit(&mut state, define(None, 0.0, "  RX  "));
        let dot = &created.custom_ports[0];
        assert_eq!(dot.port.as_ref().unwrap().name.as_deref(), Some("RX"));
        assert_point((dot.x, dot.y), (100., 125.));
        let line = put_line(
            &mut state,
            index_port(&rect, 4),
            Endpoint::Free {
                point: Point::new(440., 125.),
            },
            ConnectorKind::Orthogonal,
        );
        edit(&mut state, define(Some(0), 1.0, "TX"));
        assert_eq!(resolved(&state, &line, true), Point::new(300., 125.));
        undo(&mut state);
        assert_eq!(resolved(&state, &line, true), Point::new(100., 125.));
        assert_eq!(shape_of(&state, &rect).ports[0].name.as_deref(), Some("RX"));
        redo(&mut state);
        let id = state.editor.as_ref().unwrap().doc.id.clone();
        let stored = state.db.load_document(&id).unwrap().unwrap();
        let mut page = stored.pages[0].clone();
        assert_eq!(
            crate::commands::custom_port_dots(&page)[0]
                .port
                .as_ref()
                .unwrap()
                .name
                .as_deref(),
            Some("TX")
        );
        for invalid in [
            define(Some(1), 1., ""),
            define(None, -0.01, ""),
            define(None, f64::NAN, ""),
            define(None, 0.1, &"点".repeat(65)),
        ] {
            assert!(plan_ports_edit(&page, &invalid).is_err());
        }
        if let Element::Shape(s) = &mut page.elements[0] {
            s.base.branch_hidden = true;
        }
        assert!(crate::commands::custom_port_dots(&page).is_empty());
    }

    #[test]
    fn a_new_port_follows_the_builtin_ones_in_the_table() {
        let (mut state, rect) = doc_with_rect();
        edit(
            &mut state,
            PortsAction::Add {
                id: rect.clone(),
                point: Point::new(150.0, 100.0),
            },
        );
        // 存成比例坐标：矩形左上角 (100,100)、200×100，点 (150,100) 是 (0.25, 0)
        let shape = shape_of(&state, &rect);
        assert_eq!(shape.ports.len(), 1);
        assert!((shape.ports[0].x - 0.25).abs() < 1e-9 && shape.ports[0].y.abs() < 1e-9);
        // 表里的第 4 个（前四个是四边中点）
        let glue =
            handle_glue_points(&mut state, ElementIdRequest { id: rect.clone() }).expect("胶点");
        assert_eq!(glue.len(), 5);
        assert_point((glue[4].x, glue[4].y), (150.0, 100.0));
        // 场景带着它的位置，连接点工具照它画标记
        assert_eq!(custom_port(&state, &rect, 0), Some((150.0, 100.0)));
        // 再加一个排在后面
        edit(
            &mut state,
            PortsAction::Add {
                id: rect.clone(),
                point: Point::new(300.0, 160.0),
            },
        );
        let glue =
            handle_glue_points(&mut state, ElementIdRequest { id: rect.clone() }).expect("胶点");
        assert_eq!(glue.len(), 6);
        assert_point((glue[5].x, glue[5].y), (300.0, 160.0));
        assert_eq!(custom_port(&state, &rect, 1), Some((300.0, 160.0)));
    }

    #[test]
    fn ports_added_on_a_rotated_flipped_shape_resolve_back_to_the_click() {
        let (mut state, rect) = doc_with_rect();
        // 顺时针转 90°、水平翻转：元素框 (100,100) 200×100 的中心是 (200,150)，
        // 转了以后图形在屏幕上占 (150,50) 100×200
        {
            let page = state
                .editor
                .as_mut()
                .expect("编辑器")
                .doc
                .pages
                .last_mut()
                .expect("页面");
            if let Element::Shape(shape) = &mut page.elements[0] {
                shape.base.rotation = 90.0;
                shape.base.flip_h = true;
            }
        }
        // 点在屏幕上矩形的上边中点 (200,50)：存下来的比例坐标按镜像之前的元素框记
        let at = Point::new(200.0, 50.0);
        edit(
            &mut state,
            PortsAction::Add {
                id: rect.clone(),
                point: at,
            },
        );
        // 加在哪，连接点就在哪
        assert_eq!(custom_port(&state, &rect, 0), Some((200.0, 50.0)));
        // `PortRef::Index { index: 4 }` 解析到同一个位置
        let elements = page(&state).elements;
        let point =
            ports::resolve_endpoint(&elements, &index_port(&rect, 4), Point::ZERO).expect("解析");
        assert_point((point.x, point.y), (200.0, 50.0));
    }

    #[test]
    fn a_port_clicking_within_a_point_of_the_edge_lands_on_the_edge() {
        let (mut state, rect) = doc_with_rect();
        edit(
            &mut state,
            PortsAction::Add {
                id: rect.clone(),
                point: Point::new(140.0, 100.8),
            },
        );
        let shape = shape_of(&state, &rect);
        assert!(shape.ports[0].y.abs() < 1e-9, "贴到上边：{:?}", shape.ports);
        assert!((shape.ports[0].x - 0.2).abs() < 1e-9);
        // 框外的点夹回框里
        edit(
            &mut state,
            PortsAction::Add {
                id: rect.clone(),
                point: Point::new(900.0, -50.0),
            },
        );
        let shape = shape_of(&state, &rect);
        assert_eq!((shape.ports[1].x, shape.ports[1].y), (1.0, 0.0));
    }

    #[test]
    fn only_unlocked_shapes_take_custom_ports() {
        let (mut state, rect) = doc_with_rect();
        // 文本框不是图形
        let text = Element::Text(crate::engine::model::TextElement {
            base: crate::engine::model::ElementBase::new(0.0, 0.0, 100.0, 20.0),
            text: crate::engine::model::TextProps {
                content: "x".to_string(),
                style: Default::default(),
                auto_fit: crate::engine::model::AutoFit::None,
                wrap: true,
            },
            style: Default::default(),
        });
        let text_id = text.base().id.clone();
        state
            .editor
            .as_mut()
            .expect("编辑器")
            .doc
            .pages
            .last_mut()
            .expect("页面")
            .elements
            .push(text);
        let error = handle_ports_edit(
            &mut state,
            PortsEditRequest {
                action: PortsAction::Add {
                    id: text_id.clone(),
                    point: Point::new(10.0, 10.0),
                },
                zoom: 1.0,
            },
        )
        .expect_err("文本框没有自定义连接点");
        assert_eq!(error.code(), "invalid_input");
        // 锁定的图形不改
        {
            let page = state
                .editor
                .as_mut()
                .expect("编辑器")
                .doc
                .pages
                .last_mut()
                .expect("页面");
            if let Element::Shape(shape) = &mut page.elements[0] {
                shape.base.locked = true;
            }
        }
        let error = handle_ports_edit(
            &mut state,
            PortsEditRequest {
                action: PortsAction::Add {
                    id: rect.clone(),
                    point: Point::new(10.0, 10.0),
                },
                zoom: 1.0,
            },
        )
        .expect_err("锁定");
        assert_eq!(error.code(), "invalid_input");
        assert!(shape_of(&state, &rect).ports.is_empty());
    }

    #[test]
    fn replace_maps_both_fixed_and_custom_terminals_in_one_step() {
        use crate::engine::dto::{ArrangeAction, ArrangeRequest};
        let (mut state, rect) = doc_with_rect();
        edit(
            &mut state,
            PortsAction::Add {
                id: rect.clone(),
                point: Point::new(150., 100.),
            },
        );
        let id = put_line(
            &mut state,
            index_port(&rect, 1),
            index_port(&rect, 4),
            ConnectorKind::Orthogonal,
        );
        state.editor.as_mut().unwrap().selection = vec![rect.clone()];
        let changed = crate::commands::arrange::handle_arrange(
            &mut state,
            ArrangeRequest {
                transform_target: None,
                action: ArrangeAction::ReplaceShape {
                    shape: ShapeKind::LogicAnd,
                    stencil: None,
                },
                zoom: 1.,
            },
        )
        .unwrap();
        assert_eq!(
            changed.history.as_ref().unwrap().undo[0].kind,
            crate::engine::history_kind::HistoryKind::ArrangeReplaceShape
        );
        assert_eq!(changed.history.as_ref().unwrap().undo[0].count, 1);
        let line = connector_of(&state, &id);
        assert_eq!(line.start, index_port(&rect, 2));
        assert_eq!(line.end, index_port(&rect, 3));
        undo(&mut state);
        assert_eq!(
            state.editor.as_ref().unwrap().selection,
            std::slice::from_ref(&rect)
        );
        let line = connector_of(&state, &id);
        assert_eq!(line.start, index_port(&rect, 1));
        assert_eq!(line.end, index_port(&rect, 4));
        redo(&mut state);
        assert_eq!(
            state.editor.as_ref().unwrap().selection,
            std::slice::from_ref(&rect)
        );
        assert_eq!(connector_of(&state, &id).end, index_port(&rect, 3));
    }

    #[test]
    fn add_and_move_undo_and_redo_as_single_steps() {
        let (mut state, rect) = doc_with_rect();
        edit(
            &mut state,
            PortsAction::Add {
                id: rect.clone(),
                point: Point::new(150.0, 100.0),
            },
        );
        edit(
            &mut state,
            PortsAction::Move {
                id: rect.clone(),
                index: 0,
                point: Point::new(160.0, 100.0),
            },
        );
        assert_eq!(custom_port(&state, &rect, 0), Some((160.0, 100.0)));
        undo(&mut state);
        assert_eq!(custom_port(&state, &rect, 0), Some((150.0, 100.0)));
        redo(&mut state);
        assert_eq!(custom_port(&state, &rect, 0), Some((160.0, 100.0)));
        undo(&mut state);
        undo(&mut state);
        assert!(
            shape_of(&state, &rect).ports.is_empty(),
            "两次撤销回到加之前"
        );
        redo(&mut state);
        assert_eq!(custom_port(&state, &rect, 0), Some((150.0, 100.0)));
    }

    #[test]
    fn dragging_a_port_moves_it_and_is_one_undo_step() {
        let (mut state, rect) = doc_with_rect();
        edit(
            &mut state,
            // 离上边 0.4pt：贴到边上
            point_action(&rect, 150.0, 100.4),
        );
        assert_eq!(custom_port(&state, &rect, 0), Some((150.0, 100.0)));
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        // 按在连接点上（偏 2pt）、拖到 (180,120)：连接点按「指针 − 抓取偏移」走
        begin(
            &mut state,
            GestureKind::Port {
                element: rect.clone(),
                index: 0,
            },
            152.0,
            102.0,
        );
        // 按下那一刻不动
        assert_eq!(custom_port(&state, &rect, 0), Some((150.0, 100.0)));
        handle_gesture_update(&mut state, at(182.0, 122.0)).expect("手势帧");
        assert_eq!(custom_port(&state, &rect, 0), Some((180.0, 120.0)));
        handle_gesture_end(&mut state, at(182.0, 122.0)).expect("收尾");
        assert_eq!(custom_port(&state, &rect, 0), Some((180.0, 120.0)));
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth + 1,
            "拖动是一步撤销"
        );
        undo(&mut state);
        assert_eq!(custom_port(&state, &rect, 0), Some((150.0, 100.0)));
        // 取消：回到拖动前
        begin(
            &mut state,
            GestureKind::Port {
                element: rect.clone(),
                index: 0,
            },
            150.0,
            100.0,
        );
        handle_gesture_update(&mut state, at(190.0, 130.0)).expect("手势帧");
        assert_eq!(custom_port(&state, &rect, 0), Some((190.0, 130.0)));
        handle_gesture_cancel(&mut state, SceneRequest { zoom: 1.0 }).expect("取消");
        assert_eq!(custom_port(&state, &rect, 0), Some((150.0, 100.0)));
        // 不存在的下标 / 不存在的图形：报错
        let error = handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Port {
                    element: rect.clone(),
                    index: 3,
                },
                x: 0.0,
                y: 0.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect_err("下标超界");
        assert_eq!(error.code(), "not_found");
        let error = handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Port {
                    element: "ghost".to_string(),
                    index: 0,
                },
                x: 0.0,
                y: 0.0,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect_err("图形不存在");
        assert_eq!(error.code(), "not_found");
    }

    fn point_action(rect: &str, x: f64, y: f64) -> PortsAction {
        PortsAction::Add {
            id: rect.to_string(),
            point: Point::new(x, y),
        }
    }

    #[test]
    fn removing_a_port_keeps_the_connectors_on_it_in_place() {
        let (mut state, rect) = doc_with_rect();
        edit(&mut state, point_action(&rect, 150.0, 100.0));
        edit(&mut state, point_action(&rect, 180.0, 100.0));
        edit(&mut state, point_action(&rect, 300.0, 130.0));
        // 一条线钉在 1 号自定义连接点上，另一条钉在 2 号上
        let on_second = put_line(
            &mut state,
            index_port(&rect, 5),
            Endpoint::Free {
                point: Point::new(180.0, 40.0),
            },
            ConnectorKind::Orthogonal,
        );
        let on_third = put_line(
            &mut state,
            index_port(&rect, 6),
            Endpoint::Free {
                point: Point::new(380.0, 130.0),
            },
            ConnectorKind::Curved,
        );
        let before: Vec<Route> = [&on_second, &on_third]
            .iter()
            .map(|line| render::route_of(&page(&state), &connector_of(&state, line)))
            .collect();
        let before_ends = [
            resolved(&state, &on_second, true),
            resolved(&state, &on_third, true),
        ];

        // 删掉 1 号：钉在它上面的留在原地（改成比例点），钉在 2 号上的仍钉在 2 号上（下标前移）
        edit(
            &mut state,
            PortsAction::Remove {
                id: rect.clone(),
                index: 1,
            },
        );
        assert_eq!(shape_of(&state, &rect).ports.len(), 2);
        let second = connector_of(&state, &on_second);
        assert_eq!(
            second.start,
            Endpoint::Port {
                element_id: rect.clone(),
                port: PortRef::Ratio {
                    point: Point::new(0.4, 0.0)
                }
            },
            "钉在被删掉的点上：留在原地，改成比例点"
        );
        let third = connector_of(&state, &on_third);
        assert_eq!(
            third.start,
            index_port(&rect, 5),
            "排在后面的：仍钉在同一个点上，下标前移"
        );
        // 两端都没挪，路线也没变
        for (line, before) in [&on_second, &on_third].iter().zip(before_ends) {
            assert_point(
                (
                    resolved(&state, line, true).x,
                    resolved(&state, line, true).y,
                ),
                (before.x, before.y),
            );
        }
        for (line, before) in [&on_second, &on_third].iter().zip(&before) {
            assert_eq!(
                &render::route_of(&page(&state), &connector_of(&state, line)),
                before,
                "删掉一个连接点，钉着的连接线原地不动、路线不变"
            );
        }
        // 一次撤销：连接点和两条线的端点一起回来
        undo(&mut state);
        assert_eq!(shape_of(&state, &rect).ports.len(), 3);
        assert_eq!(connector_of(&state, &on_second).start, index_port(&rect, 5));
        assert_eq!(connector_of(&state, &on_third).start, index_port(&rect, 6));
        redo(&mut state);
        assert_eq!(shape_of(&state, &rect).ports.len(), 2);
        assert!(matches!(
            connector_of(&state, &on_second).start,
            Endpoint::Port {
                port: PortRef::Ratio { .. },
                ..
            }
        ));
    }

    #[test]
    fn removing_a_port_moves_later_references_even_when_pinned_on_the_other_end() {
        // 钉在自定义连接点上的那一端在终点：同样按端点所在的那一侧改写
        let (mut state, rect) = doc_with_rect();
        edit(&mut state, point_action(&rect, 150.0, 100.0));
        edit(&mut state, point_action(&rect, 180.0, 100.0));
        let line = put_line(
            &mut state,
            Endpoint::Free {
                point: Point::new(20.0, 20.0),
            },
            index_port(&rect, 5),
            ConnectorKind::Straight,
        );
        let before = render::route_of(&page(&state), &connector_of(&state, &line));
        edit(
            &mut state,
            PortsAction::Remove {
                id: rect.clone(),
                index: 0,
            },
        );
        assert_eq!(connector_of(&state, &line).end, index_port(&rect, 4));
        assert_eq!(
            render::route_of(&page(&state), &connector_of(&state, &line)),
            before
        );
    }

    #[test]
    fn distribute_respects_existing_ports_and_undo() {
        let (mut state, id) = doc_with_rect();
        let action = PortsAction::Distribute {
            id: id.clone(),
            count: 6,
        };
        let first = edit(&mut state, action.clone());
        // 200×100 周长 600，顶部与底部中点已有，六个等分位置新增四角。
        assert_eq!(shape_of(&state, &id).ports.len(), 4);
        let repeat = edit(&mut state, action);
        assert_eq!(first.history, repeat.history);
        assert_eq!(first.custom_ports, repeat.custom_ports);
        undo(&mut state);
        assert!(shape_of(&state, &id).ports.is_empty());
    }

    #[test]
    fn reset_clears_every_custom_port_and_leaves_connectors_where_they_were() {
        let (mut state, rect) = doc_with_rect();
        for x in [150.0, 180.0, 300.0] {
            edit(
                &mut state,
                point_action(&rect, x, 100.0 + (x - 150.0) / 3.0),
            );
        }
        let first = put_line(
            &mut state,
            index_port(&rect, 4),
            Endpoint::Free {
                point: Point::new(60.0, 60.0),
            },
            ConnectorKind::Orthogonal,
        );
        let last = put_line(
            &mut state,
            index_port(&rect, 6),
            Endpoint::Free {
                point: Point::new(400.0, 160.0),
            },
            ConnectorKind::Curved,
        );
        let before: Vec<Route> = [&first, &last]
            .iter()
            .map(|line| render::route_of(&page(&state), &connector_of(&state, line)))
            .collect();
        edit(&mut state, PortsAction::Reset { id: rect.clone() });
        assert!(shape_of(&state, &rect).ports.is_empty());
        assert!(scene_dots(&state).custom_ports.is_empty());
        for (line, before) in [&first, &last].iter().zip(before) {
            assert!(matches!(
                connector_of(&state, line).start,
                Endpoint::Port {
                    port: PortRef::Ratio { .. },
                    ..
                }
            ));
            assert_eq!(
                render::route_of(&page(&state), &connector_of(&state, line)),
                before
            );
        }
        undo(&mut state);
        assert_eq!(shape_of(&state, &rect).ports.len(), 3);
        assert_eq!(connector_of(&state, &first).start, index_port(&rect, 4));
        assert_eq!(connector_of(&state, &last).start, index_port(&rect, 6));
        // 没有自定义连接点的图形：重置是空修改，不入撤销栈
        edit(&mut state, PortsAction::Reset { id: rect.clone() });
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        edit(&mut state, PortsAction::Reset { id: rect.clone() });
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth
        );
    }

    #[test]
    fn a_connector_can_be_drawn_from_a_custom_port() {
        let (mut state, rect) = doc_with_rect();
        edit(&mut state, point_action(&rect, 300.0, 130.0));
        // 从自定义连接点拉线：手势的起点就是表里的第 5 个端口（下标 4）
        begin(
            &mut state,
            GestureKind::Connect {
                start: index_port(&rect, 4),
                connector: None,
                plain: None,
                avoid: None,
                freehand: None,
            },
            300.0,
            130.0,
        );
        handle_gesture_end(&mut state, at(420.0, 130.0)).expect("收尾");
        let line = last_element_id(&state);
        let (start, end, start_dir, _) =
            render::connector_ends(&page(&state).elements, &connector_of(&state, &line));
        assert_point((start.x, start.y), (300.0, 130.0));
        assert_point((end.x, end.y), (420.0, 130.0));
        // 出线方向朝路线上的下一点
        let dir = start_dir.expect("钉在图形上的端点有出线方向");
        assert!(dir.x > 0.999 && dir.y.abs() < 1e-6, "{dir:?}");
        // 拖端点拖到自定义连接点跟前：吸上去
        let (target, glue) = connection_target(&page(&state), "", Point::new(296.0, 134.0), 1.0);
        assert_eq!(target, index_port(&rect, 4), "自定义连接点也是胶点，能吸");
        assert_eq!(glue.len(), 5);
    }

    #[test]
    fn glue_points_of_a_shape_with_custom_ports_can_start_a_stroke() {
        // 胶点（极速连接）里带着自定义连接点：悬浮到图形上就能从它拉线
        let (mut state, rect) = doc_with_rect();
        edit(&mut state, point_action(&rect, 150.0, 100.0));
        let glue =
            handle_glue_points(&mut state, ElementIdRequest { id: rect.clone() }).expect("胶点");
        begin(
            &mut state,
            GestureKind::Connect {
                start: index_port(&rect, glue.len() as u32 - 1),
                connector: None,
                plain: None,
                avoid: None,
                freehand: None,
            },
            150.0,
            100.0,
        );
        handle_gesture_end(&mut state, at(150.0, 40.0)).expect("收尾");
        let line = last_element_id(&state);
        let (start, ..) =
            render::connector_ends(&page(&state).elements, &connector_of(&state, &line));
        assert_point((start.x, start.y), (150.0, 100.0));
    }

    fn last_element_id(state: &EngineState) -> String {
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .last()
            .expect("连接线")
            .base()
            .id
            .clone()
    }

    #[test]
    fn custom_ports_come_after_the_declared_ports_of_a_stencil_symbol() {
        const PACK: &str = r#"{"schema":2,"source":{"id":"custom_ports_test","name":"c.xml","license":"Apache-2.0"},
            "stencils":[{"id":"card","name":"Card","width":40,"height":40,"aspect":"variable",
                         "outline":"M0 0 H1 V1 H0 Z","details":"","filled":true,
                         "connections":[{"x":1,"y":0.5,"perimeter":false,"name":"E"},
                                        {"x":0.5,"y":1,"perimeter":false,"name":"S"}]}]}"#;
        let _guard = crate::engine::stencil::library_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        crate::engine::stencil::register(
            crate::engine::stencil::StencilPack::parse(PACK).expect("合法的包"),
        )
        .expect("装载");
        let (mut state, card) = doc_with_rect();
        {
            let page = state
                .editor
                .as_mut()
                .expect("编辑器")
                .doc
                .pages
                .last_mut()
                .expect("页面");
            if let Element::Shape(shape) = &mut page.elements[0] {
                shape.stencil = Some("custom_ports_test/card".to_string());
            }
        }
        let glue =
            handle_glue_points(&mut state, ElementIdRequest { id: card.clone() }).expect("胶点");
        assert_eq!(glue.len(), 2, "声明了连接点的符号：端口数是声明数");
        edit(&mut state, point_action(&card, 100.0, 150.0));
        let glue =
            handle_glue_points(&mut state, ElementIdRequest { id: card.clone() }).expect("胶点");
        assert_eq!(glue.len(), 3, "自定义连接点与声明点并存，排在它们后面");
        // 0、1 号是声明点 E (300,150)、S (200,200)；2 号是自定义的 (100,150)
        assert_point((glue[0].x, glue[0].y), (300.0, 150.0));
        assert_point((glue[1].x, glue[1].y), (200.0, 200.0));
        assert_point((glue[2].x, glue[2].y), (100.0, 150.0));
        // 删掉自定义连接点：声明点不受影响
        edit(
            &mut state,
            PortsAction::Remove {
                id: card.clone(),
                index: 0,
            },
        );
        assert_eq!(
            handle_glue_points(&mut state, ElementIdRequest { id: card.clone() })
                .expect("胶点")
                .len(),
            2
        );
    }

    #[test]
    fn ports_and_samples_survive_saving_and_reloading() {
        let (mut state, rect) = doc_with_rect();
        edit(&mut state, point_action(&rect, 150.0, 100.0));
        // 一条自由曲线 + 采样点
        begin(
            &mut state,
            GestureKind::Connect {
                start: Endpoint::Free {
                    point: Point::new(20.0, 20.0),
                },
                connector: None,
                plain: None,
                avoid: None,
                freehand: Some(true),
            },
            20.0,
            20.0,
        );
        handle_gesture_update(&mut state, at(40.0, 40.0)).expect("手势帧");
        handle_gesture_end(&mut state, at(60.0, 60.0)).expect("收尾");
        let id = state.editor.as_ref().expect("编辑器").doc.id.clone();
        let stored = state.db.load_document(&id).expect("读库").expect("在库");
        let back = &stored.pages[0].elements;
        assert!(matches!(
            &back[0],
            Element::Shape(shape) if shape.ports.len() == 1
        ));
        let Element::Connector(connector) = &back[1] else {
            panic!("第二个元素应是连接线");
        };
        assert_eq!(connector.connector, ConnectorKind::Freehand);
        // 中途的 (40,40) 记成了采样点；收尾时紧挨终点的那个被去掉
        assert_eq!(connector.samples.len(), 1, "{:?}", connector.samples);
        assert_point(
            (connector.samples[0].x, connector.samples[0].y),
            (40.0, 40.0),
        );
    }
}
