//! 第 8 批「分组与演示进阶」的命令级测试：组折叠 / 展开与复制重编号、钻取视图的过滤、
//! 动作链接（空地址 / 校验 / 渲染项）、推挤移动（解锁 / 保护 / 撤销）、动画分步；
//! 以及复查修复：折叠后整组选中 / 整组移动 / 占位框选中框、占位代表不收文字、隐藏层成员跟随、
//! 悬空的折叠记录与分步清理、钻取里落进来的表格 / 粘贴的组登记成钻取子组。

use super::arrange::{
    handle_arrange, handle_clipboard, handle_page, handle_selection_all, handle_selection_by_kind,
};
use super::doc::{handle_doc_new, handle_pages_render, handle_view_drill};
use super::edit::{
    handle_element_delete, handle_element_insert, handle_gesture_begin, handle_gesture_end,
    handle_gesture_update, handle_redo, handle_scene_hit, handle_selection_pick,
    handle_selection_set, handle_undo,
};
use super::element_meta::handle_element_link_set;
use super::layers::{handle_layer_add, handle_layer_set};
use super::style::handle_text_commit;
use super::table::{handle_table_insert, TableInsertRequest};
use crate::engine::dto::{
    ArrangeAction, ArrangeRequest, ClipboardAction, ClipboardRequest, ElementLinkSetRequest,
    GestureBeginRequest, GestureKind, GesturePoint, InsertShapeRequest, LayerAddRequest,
    LayerSetRequest, NewDocRequest, PageAction, PageRequest, PickRequest, SceneRequest,
    SelectionKindRequest, SelectionSetRequest, TextCommitRequest, ViewDrillRequest,
};
use crate::engine::geom::Bounds;
use crate::engine::history_kind::HistoryKind;
use crate::engine::model::{Element, LinkAction, Page, PageStep, ShapeKind};
use crate::store::EngineState;

fn doc() -> EngineState {
    let mut state = EngineState::in_memory();
    handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
    state
}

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

fn select(state: &mut EngineState, ids: &[&str]) {
    handle_selection_set(
        state,
        SelectionSetRequest {
            ids: ids.iter().map(|id| id.to_string()).collect(),
            zoom: 1.0,
            nested: None,
        },
    )
    .expect("选择");
}

/// 只选给定的元素，不扩成整组（嵌套选择）。
fn select_nested(state: &mut EngineState, ids: &[&str]) {
    handle_selection_set(
        state,
        SelectionSetRequest {
            ids: ids.iter().map(|id| id.to_string()).collect(),
            zoom: 1.0,
            nested: Some(true),
        },
    )
    .expect("选择");
}

fn arrange(state: &mut EngineState, action: ArrangeAction) -> crate::engine::dto::SceneDto {
    handle_arrange(
        state,
        ArrangeRequest {
            action,
            zoom: 1.0,
            transform_target: None,
        },
    )
    .expect("排列")
}

fn page(state: &EngineState) -> &Page {
    &state.editor.as_ref().expect("编辑器").doc.pages
        [state.editor.as_ref().expect("编辑器").doc.active_page]
}

fn group_id(state: &EngineState, id: &str) -> String {
    page(state)
        .elements
        .iter()
        .find(|element| element.base().id == id)
        .and_then(|element| element.base().group_id.clone())
        .expect("成组的元素")
}

fn history_kind(state: &EngineState) -> HistoryKind {
    state
        .editor
        .as_ref()
        .expect("编辑器")
        .history
        .summary()
        .undo
        .first()
        .expect("有历史")
        .kind
}

#[test]
fn collapsing_a_group_shows_one_placeholder_and_expanding_restores_members() {
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(&mut state, 140.0, 40.0, 60.0, 40.0);
    select(&mut state, &[&a, &b]);
    let scene = arrange(&mut state, ArrangeAction::Group);
    assert_eq!(scene.items.len(), 2);
    let group = group_id(&state, &a);
    assert_eq!(group_id(&state, &b), group);

    let scene = arrange(
        &mut state,
        ArrangeAction::CollapseGroup {
            group: Some(group.clone()),
        },
    );
    assert_eq!(history_kind(&state), HistoryKind::ArrangeCollapse);
    assert_eq!(scene.page.collapsed_groups.len(), 1);
    assert_eq!(scene.page.collapsed_groups[0].group_id, group);
    assert_eq!(scene.items.len(), 1, "成员收成一个占位框");
    // 占位框的文字不写死在引擎里：渲染项只带组与成员数，由界面按语言写标签
    let tag = scene.items[0].placeholder.as_ref().expect("占位标签数据");
    assert_eq!(tag.group, group);
    assert_eq!(tag.count, 2);
    assert_eq!(scene.items[0].raw_text, None);
    assert!(scene.items[0].text.is_empty());
    // 占位框的呈现范围等于两成员的外接框
    assert_eq!(scene.items[0].x, 40.0);
    assert_eq!(scene.items[0].y, 40.0);
    assert_eq!(scene.items[0].width, 160.0);
    assert_eq!(scene.items[0].height, 40.0);
    assert_eq!(
        scene.content_bounds,
        page(&state).elements.iter().fold(
            None,
            |bounds: Option<crate::engine::geom::Bounds>, e| {
                let next = crate::engine::geom::element_bounds(e.base());
                Some(bounds.map_or(next, |b| b.union(next)))
            }
        )
    );

    // 折叠后成员不参与拾取 / 全选 / 内容范围以外的东西，占位框命中选到整组
    handle_selection_set(
        &mut state,
        SelectionSetRequest {
            ids: Vec::new(),
            zoom: 1.0,
            nested: None,
        },
    )
    .unwrap();
    let hit = handle_scene_hit(
        &mut state,
        PickRequest {
            x: 100.0,
            y: 60.0,
            zoom: 1.0,
            additive: false,
            cycle_after: None,
            nested: None,
        },
    )
    .expect("命中")
    .expect("命中占位框");
    assert!(hit == a || hit == b);
    let picked = handle_selection_pick(
        &mut state,
        PickRequest {
            x: 100.0,
            y: 60.0,
            zoom: 1.0,
            additive: false,
            cycle_after: None,
            nested: None,
        },
    )
    .expect("点选");
    let mut ids = picked.selection.unwrap().ids;
    ids.sort();
    let mut expected = vec![a.clone(), b.clone()];
    expected.sort();
    assert_eq!(ids, expected);

    // 全选只选出占位框代表的整组（仍展开成两成员，能整组拖动）
    let all = handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    let mut selected = all.selection.unwrap().ids;
    selected.sort();
    assert_eq!(selected, expected);
    // 非占位框的成员（例如 b 单独）被拾取时不算命中
    let lone = handle_scene_hit(
        &mut state,
        PickRequest {
            x: 150.0,
            y: 60.0,
            zoom: 1.0,
            additive: false,
            cycle_after: None,
            nested: None,
        },
    )
    .unwrap();
    assert!(lone.is_some());

    // 撤销 / 重做：折叠一步可撤销
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert!(undone.page.collapsed_groups.is_empty());
    assert_eq!(undone.items.len(), 2);
    let redone = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(redone.items.len(), 1);

    // 占位框选中后也能直接展开
    let mut selected = vec![];
    selected.extend([a.clone(), b.clone()]);
    select(&mut state, &[&a, &b]);
    let scene = arrange(&mut state, ArrangeAction::ExpandGroup { group: None });
    assert_eq!(history_kind(&state), HistoryKind::ArrangeExpand);
    assert!(scene.page.collapsed_groups.is_empty());
    assert_eq!(scene.items.len(), 2);
}

#[test]
fn collapsed_groups_steps_and_link_actions_remap_on_page_copy_and_reidentify() {
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(&mut state, 140.0, 40.0, 60.0, 40.0);
    let layer = handle_layer_add(
        &mut state,
        LayerAddRequest {
            name: Some("动作层".to_string()),
            zoom: 1.0,
        },
    )
    .expect("新建图层")
    .page
    .layers
    .last()
    .unwrap()
    .id
    .clone()
    .expect("命名图层");
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Group);
    let group = group_id(&state, &a);
    arrange(
        &mut state,
        ArrangeAction::CollapseGroup {
            group: Some(group.clone()),
        },
    );
    // 给 a 设一个只有动作、没有地址的链接
    handle_element_link_set(
        &mut state,
        ElementLinkSetRequest {
            ids: Some(vec![a.clone()]),
            link: None,
            zoom: 1.0,
            links: None,
            link_click: None,
            actions: Some(vec![
                LinkAction::ShowLayer {
                    layer: layer.clone(),
                    visible: false,
                },
                LinkAction::CollapseGroup {
                    group: group.clone(),
                    collapsed: false,
                },
            ]),
        },
    )
    .expect("动作链接");
    let scene = handle_page(
        &mut state,
        PageRequest {
            action: PageAction::SetSteps {
                steps: vec![PageStep {
                    ids: vec![a.clone(), b.clone(), "missing".to_string()],
                }],
            },
            zoom: 1.0,
        },
    )
    .expect("设置分步");
    assert_eq!(scene.page.steps.len(), 1);
    assert_eq!(scene.page.steps[0].ids, vec![a.clone(), b.clone()]);

    // 复制页面：折叠组、分步、动作链接都对到副本的新 id
    let scene = handle_page(
        &mut state,
        PageRequest {
            action: PageAction::Duplicate { index: 0 },
            zoom: 1.0,
        },
    )
    .expect("复制页面");
    assert_eq!(scene.pages.len(), 2);
    let copied = page(&state);
    assert_eq!(copied.elements.len(), 2);
    let new_ids: Vec<String> = copied
        .elements
        .iter()
        .map(|element| element.base().id.clone())
        .collect();
    assert!(new_ids.iter().all(|id| *id != a && *id != b));
    assert_eq!(copied.collapsed_groups.len(), 1);
    let new_group = copied.collapsed_groups[0].group_id.clone();
    assert_ne!(new_group, group);
    for element in &copied.elements {
        assert_eq!(element.base().group_id.as_deref(), Some(new_group.as_str()));
    }
    assert_eq!(copied.steps.len(), 1);
    assert_eq!(copied.steps[0].ids, new_ids);
    let copied_link = copied
        .elements
        .iter()
        .find(|element| element.base().link.is_some())
        .and_then(|element| element.base().link.as_ref())
        .expect("副本链接");
    assert_eq!(copied_link.url, "");
    let actions = copied_link.actions.as_ref().expect("动作");
    assert_eq!(
        actions[0],
        LinkAction::ShowLayer {
            layer: layer.clone(),
            visible: false
        }
    );
    assert_eq!(
        actions[1],
        LinkAction::CollapseGroup {
            group: new_group,
            collapsed: false
        }
    );

    // 整份文档 reidentify（导入 / 另存副本）：图层、组、分步、动作都换成新标识
    let mut copy = state.editor.as_ref().unwrap().doc.clone();
    crate::engine::file_format::reidentify(&mut copy, &mut []);
    let copy_page = &copy.pages[0];
    let old_layer = layer;
    let new_layer = copy_page.layers.last().unwrap().id.clone();
    assert_ne!(new_layer, old_layer);
    let new_group = copy_page
        .elements
        .iter()
        .find_map(|element| element.base().group_id.clone())
        .expect("组");
    assert_eq!(copy_page.collapsed_groups[0].group_id, new_group);
    let step_ids = &copy_page.steps[0].ids;
    assert_eq!(step_ids.len(), 2);
    for id in step_ids {
        assert!(copy_page
            .elements
            .iter()
            .any(|element| element.base().id == *id));
    }
    let link = copy_page
        .elements
        .iter()
        .find_map(|element| element.base().link.as_ref())
        .expect("链接");
    let actions = link.actions.as_ref().expect("动作");
    assert_eq!(
        actions[0],
        LinkAction::ShowLayer {
            layer: new_layer,
            visible: false
        }
    );
    match &actions[1] {
        LinkAction::CollapseGroup { group, .. } => assert_eq!(group, &new_group),
        other => panic!("意外动作 {other:?}"),
    }

    // 展开后解组：折叠记录跟着一起清掉，可一步撤销回来
    let mut state2 = doc();
    let c = rect(&mut state2, 40.0, 40.0, 60.0, 40.0);
    let d = rect(&mut state2, 140.0, 40.0, 60.0, 40.0);
    select(&mut state2, &[&c, &d]);
    arrange(&mut state2, ArrangeAction::Group);
    let g = group_id(&state2, &c);
    arrange(&mut state2, ArrangeAction::CollapseGroup { group: Some(g) });
    let scene = arrange(&mut state2, ArrangeAction::Ungroup);
    assert!(scene.page.collapsed_groups.is_empty());
    assert!(page(&state2)
        .elements
        .iter()
        .all(|element| element.base().group_id.is_none()));
    handle_undo(&mut state2, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(page(&state2).collapsed_groups.len(), 1);
}

#[test]
fn drilling_into_a_group_limits_scene_picking_selection_and_content_bounds() {
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(&mut state, 140.0, 40.0, 60.0, 40.0);
    let outside = rect(&mut state, 300.0, 200.0, 60.0, 40.0);
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Group);
    let group = group_id(&state, &a);
    let before_depth = state.editor.as_ref().unwrap().history.summary().undo.len();

    let scene = handle_view_drill(
        &mut state,
        ViewDrillRequest {
            group: Some(group.clone()),
            zoom: 1.0,
        },
    )
    .expect("进入钻取");
    assert_eq!(scene.drill.as_deref(), Some(group.as_str()));
    let ids: Vec<String> = scene.items.iter().map(|item| item.id.clone()).collect();
    assert_eq!(ids.len(), 2);
    assert!(ids.contains(&a) && ids.contains(&b));
    assert!(!ids.contains(&outside));
    // 内容范围也不包含组外元素
    assert_eq!(scene.content_bounds.unwrap().max_x, 200.0);
    // 点组外元素：不命中
    assert_eq!(
        handle_scene_hit(
            &mut state,
            PickRequest {
                x: 330.0,
                y: 220.0,
                zoom: 1.0,
                additive: false,
                cycle_after: None,
                nested: None,
            }
        )
        .unwrap(),
        None
    );
    // 全选与按类型选择只选组内成员
    let all = handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    let mut selected = all.selection.unwrap().ids;
    selected.sort();
    let mut expected = vec![a.clone(), b.clone()];
    expected.sort();
    assert_eq!(selected, expected);
    let shapes = handle_selection_by_kind(
        &mut state,
        SelectionKindRequest {
            kinds: vec![crate::engine::dto::ElementKindTag::Shape],
            zoom: 1.0,
            subtract: None,
            nested: None,
            scope: None,
            layer_ids: None,
        },
    )
    .unwrap();
    assert_eq!(shapes.selection.unwrap().ids.len(), 2);
    // 不改文档、不进撤销栈
    assert_eq!(
        state.editor.as_ref().unwrap().history.summary().undo.len(),
        before_depth
    );
    // 退出钻取：组外元素回来
    let scene = handle_view_drill(
        &mut state,
        ViewDrillRequest {
            group: None,
            zoom: 1.0,
        },
    )
    .unwrap();
    assert_eq!(scene.drill, None);
    assert_eq!(scene.items.len(), 3);
    assert!(handle_view_drill(
        &mut state,
        ViewDrillRequest {
            group: Some("nope".to_string()),
            zoom: 1.0
        }
    )
    .is_err());
}

#[test]
fn link_actions_validate_targets_and_render_without_a_url() {
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(&mut state, 140.0, 40.0, 60.0, 40.0);
    let layer = handle_layer_add(
        &mut state,
        LayerAddRequest {
            name: Some("目标层".to_string()),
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
    .expect("命名图层");
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Group);
    let group = group_id(&state, &a);

    // 动作引用不存在的图层 / 组：报错且不改元素
    let err = handle_element_link_set(
        &mut state,
        ElementLinkSetRequest {
            ids: Some(vec![a.clone()]),
            link: None,
            zoom: 1.0,
            links: None,
            link_click: None,
            actions: Some(vec![LinkAction::ShowLayer {
                layer: "nope".to_string(),
                visible: true,
            }]),
        },
    )
    .unwrap_err();
    assert_eq!(err.code(), "not_found");
    assert!(page(&state)
        .elements
        .iter()
        .find(|element| element.base().id == a)
        .unwrap()
        .base()
        .link
        .is_none());

    // 只有动作、地址为空：允许；渲染项带 link_actions，link 为空
    let scene = handle_element_link_set(
        &mut state,
        ElementLinkSetRequest {
            ids: Some(vec![a.clone()]),
            link: Some(String::new()),
            zoom: 1.0,
            links: None,
            link_click: Some(crate::engine::model::LinkClick::Hyperlink),
            actions: Some(vec![
                LinkAction::ShowLayer {
                    layer: layer.clone(),
                    visible: true,
                },
                LinkAction::CollapseGroup {
                    group: group.clone(),
                    collapsed: true,
                },
            ]),
        },
    )
    .unwrap();
    let item = scene.items.iter().find(|item| item.id == a).unwrap();
    assert_eq!(item.link, None);
    assert_eq!(item.link_actions.as_ref().unwrap().len(), 2);
    assert_eq!(
        item.link_actions.as_ref().unwrap()[1],
        LinkAction::CollapseGroup {
            group: group.clone(),
            collapsed: true
        }
    );
    // 地址仍可以填；带着两个动作一起保存
    let scene = handle_element_link_set(
        &mut state,
        ElementLinkSetRequest {
            ids: Some(vec![a.clone()]),
            link: Some("https://example.com".to_string()),
            zoom: 1.0,
            links: None,
            link_click: None,
            actions: Some(vec![LinkAction::ShowLayer {
                layer: layer.clone(),
                visible: false,
            }]),
        },
    )
    .unwrap();
    let item = scene.items.iter().find(|item| item.id == a).unwrap();
    assert_eq!(item.link.as_deref(), Some("https://example.com"));
    assert_eq!(item.link_actions.as_ref().unwrap().len(), 1);
    // 去掉链接也去掉动作
    let scene = handle_element_link_set(
        &mut state,
        ElementLinkSetRequest {
            ids: Some(vec![a.clone()]),
            link: None,
            zoom: 1.0,
            links: None,
            link_click: None,
            actions: None,
        },
    )
    .unwrap();
    let item = scene.items.iter().find(|item| item.id == a).unwrap();
    assert_eq!(item.link, None);
    assert_eq!(item.link_actions, None);
}

#[test]
fn spring_move_pushes_overlapped_shapes_and_is_part_of_the_same_undo_step() {
    let mut state = doc();
    let a = rect(&mut state, 10.0, 10.0, 40.0, 40.0);
    let b = rect(&mut state, 60.0, 10.0, 40.0, 40.0);
    let c = rect(&mut state, 60.0, 100.0, 40.0, 40.0);
    // 把 c 锁水平位置：被压到也不推
    {
        let editor = state.editor.as_mut().unwrap();
        for element in &mut editor.doc.pages[editor.doc.active_page].elements {
            if element.base().id == c {
                crate::engine::protection::base_mut(element).protection.x = true;
            }
        }
    }
    select(&mut state, &[&a]);
    handle_gesture_begin(
        &mut state,
        GestureBeginRequest {
            kind: GestureKind::Move { target: None },
            x: 30.0,
            y: 30.0,
            zoom: 1.0,
            copy: None,
            recognize: None,
            spring: Some(true),
        },
    )
    .expect("开始拖动");
    // 向右拖 20：A 的新框 30..70 压到 B（60..100）宽 10、高 40 → 沿 x 推出 10
    let scene = handle_gesture_update(
        &mut state,
        GesturePoint {
            x: 50.0,
            y: 30.0,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: Some(false),
            hide_ruler_guides: None,
        },
    )
    .unwrap();
    let x_of = |scene: &crate::engine::dto::SceneDto, id: &str| {
        scene.items.iter().find(|item| item.id == id).unwrap().x
    };
    assert_eq!(x_of(&scene, &a), 30.0);
    assert_eq!(x_of(&scene, &b), 70.0);
    // 拖回原位：B 跟着复原
    let scene = handle_gesture_update(
        &mut state,
        GesturePoint {
            x: 30.0,
            y: 30.0,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: Some(false),
            hide_ruler_guides: None,
        },
    )
    .unwrap();
    assert_eq!(x_of(&scene, &b), 60.0);
    // 再拖一次并松开：A 与 B 的位移同一步撤销
    let scene = handle_gesture_update(
        &mut state,
        GesturePoint {
            x: 50.0,
            y: 30.0,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: Some(false),
            hide_ruler_guides: None,
        },
    )
    .unwrap();
    assert_eq!(x_of(&scene, &b), 70.0);
    let scene = handle_gesture_end(
        &mut state,
        GesturePoint {
            x: 50.0,
            y: 30.0,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: Some(false),
            hide_ruler_guides: None,
        },
    )
    .unwrap();
    assert_eq!(x_of(&scene, &b), 70.0);
    assert_eq!(history_kind(&state), HistoryKind::Move);
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(x_of(&undone, &a), 10.0);
    assert_eq!(x_of(&undone, &b), 60.0);

    // 受位置保护的元素不被推
    let mut state2 = doc();
    let p = rect(&mut state2, 10.0, 10.0, 40.0, 40.0);
    let q = rect(&mut state2, 60.0, 10.0, 40.0, 40.0);
    {
        let editor = state2.editor.as_mut().unwrap();
        for element in &mut editor.doc.pages[editor.doc.active_page].elements {
            if element.base().id == q {
                crate::engine::protection::base_mut(element).protection.x = true;
            }
        }
    }
    select(&mut state2, &[&p]);
    handle_gesture_begin(
        &mut state2,
        GestureBeginRequest {
            kind: GestureKind::Move { target: None },
            x: 30.0,
            y: 30.0,
            zoom: 1.0,
            copy: None,
            recognize: None,
            spring: Some(true),
        },
    )
    .unwrap();
    let scene = handle_gesture_update(
        &mut state2,
        GesturePoint {
            x: 50.0,
            y: 30.0,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: Some(false),
            hide_ruler_guides: None,
        },
    )
    .unwrap();
    assert_eq!(x_of(&scene, &q), 60.0);
    assert_eq!(
        page(&state2)
            .elements
            .iter()
            .find(|e| e.base().id == q)
            .unwrap()
            .base()
            .x,
        60.0
    );
}

#[test]
fn page_steps_are_cleaned_recorded_in_history_and_ride_page_previews() {
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(&mut state, 140.0, 40.0, 60.0, 40.0);
    select(&mut state, &[&a, &b]);
    let scene = handle_page(
        &mut state,
        PageRequest {
            action: PageAction::SetSteps {
                steps: vec![
                    PageStep {
                        ids: vec![a.clone(), a.clone(), "missing".to_string()],
                    },
                    PageStep { ids: Vec::new() },
                    PageStep {
                        ids: vec![b.clone()],
                    },
                ],
            },
            zoom: 1.0,
        },
    )
    .expect("设置分步");
    assert_eq!(history_kind(&state), HistoryKind::PageSteps);
    assert_eq!(
        scene.page.steps,
        vec![
            PageStep {
                ids: vec![a.clone()]
            },
            PageStep {
                ids: vec![b.clone()]
            }
        ]
    );
    let pages = handle_pages_render(&state, false).expect("预览");
    assert_eq!(pages[0].steps, scene.page.steps);
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert!(undone.page.steps.is_empty());
    let redone = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(redone.page.steps.len(), 2);
    // 同样的值再设一次：空修改、不入栈
    let depth = state.editor.as_ref().unwrap().history.summary().undo.len();
    let scene = handle_page(
        &mut state,
        PageRequest {
            action: PageAction::SetSteps {
                steps: redone.page.steps.clone(),
            },
            zoom: 1.0,
        },
    )
    .unwrap();
    assert_eq!(scene.page.steps.len(), 2);
    assert_eq!(
        state.editor.as_ref().unwrap().history.summary().undo.len(),
        depth
    );
    // 元素被删之后分步里它的 id 一并清掉，一步不剩的丢掉；撤销删除时分步跟着回来
    select(&mut state, &[&a]);
    handle_element_delete(&mut state, crate::engine::dto::DeleteRequest { zoom: 1.0 }).unwrap();
    assert_eq!(
        page(&state).steps,
        vec![PageStep {
            ids: vec![b.clone()]
        }]
    );
    handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(
        page(&state).steps,
        vec![
            PageStep {
                ids: vec![a.clone()]
            },
            PageStep {
                ids: vec![b.clone()]
            }
        ]
    );
    assert!(page(&state)
        .elements
        .iter()
        .any(|element| element.base().id == b));
    let _ = Element::base;
}

#[test]
fn spring_move_on_a_big_page_keeps_pushed_shapes_in_the_same_undo_step() {
    let mut state = doc();
    let a = rect(&mut state, 10.0, 10.0, 40.0, 40.0);
    let b = rect(&mut state, 60.0, 10.0, 40.0, 40.0);
    // 页面超过 200 个元素、没有连接线 / 组 / 图层：移动手势本该走「只记被拖元素」的大图快路径
    for index in 0..205 {
        let column = index % 10;
        let row = index / 10;
        rect(
            &mut state,
            500.0 + column as f64 * 60.0,
            500.0 + row as f64 * 60.0,
            40.0,
            40.0,
        );
    }
    select(&mut state, &[&a]);
    let point = |x: f64| GesturePoint {
        x,
        y: 30.0,
        zoom: 1.0,
        shift: false,
        alt: None,
        snap: Some(false),
        hide_ruler_guides: None,
    };
    handle_gesture_begin(
        &mut state,
        GestureBeginRequest {
            kind: GestureKind::Move { target: None },
            x: 30.0,
            y: 30.0,
            zoom: 1.0,
            copy: None,
            recognize: None,
            spring: Some(true),
        },
    )
    .unwrap();
    let x_of = |scene: &crate::engine::dto::SceneDto, id: &str| {
        scene.items.iter().find(|item| item.id == id).unwrap().x
    };
    let scene = handle_gesture_update(&mut state, point(50.0)).unwrap();
    assert_eq!(x_of(&scene, &a), 30.0);
    assert_eq!(x_of(&scene, &b), 70.0, "被推的元素这一帧就要在场景里");
    let scene = handle_gesture_end(&mut state, point(50.0)).unwrap();
    assert_eq!(x_of(&scene, &b), 70.0);
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(x_of(&undone, &a), 10.0);
    assert_eq!(x_of(&undone, &b), 60.0, "撤销一步把被推的也还原");
}

#[test]
fn spring_move_leaves_connectors_and_group_members_alone() {
    use crate::engine::model::{ConnectorElement, ConnectorKind, ElementBase, Endpoint, LineStyle};
    let mut state = doc();
    let a = rect(&mut state, 10.0, 10.0, 40.0, 40.0);
    let member = rect(&mut state, 60.0, 10.0, 40.0, 40.0);
    let other = rect(&mut state, 140.0, 10.0, 40.0, 40.0);
    select(&mut state, &[&member, &other]);
    arrange(&mut state, ArrangeAction::Group);
    // 一条从选区新框里穿过去的自由连线
    let wire = Element::Connector(ConnectorElement {
        base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
        connector: ConnectorKind::Straight,
        start: Endpoint::Free {
            point: crate::engine::geom::Point::new(0.0, 30.0),
        },
        end: Endpoint::Free {
            point: crate::engine::geom::Point::new(90.0, 30.0),
        },
        waypoints: Vec::new(),
        style: LineStyle::default(),
        text: None,
        avoid: true,
        added: None,
        lane_divider: None,
        topic_relation: None,
        detached_dirs: None,
        parallel: None,
        flow_animation: None,
        samples: Vec::new(),
    });
    let wire_id = wire.base().id.clone();
    state.editor.as_mut().unwrap().doc.pages[0]
        .elements
        .push(wire);
    select(&mut state, &[&a]);
    handle_gesture_begin(
        &mut state,
        GestureBeginRequest {
            kind: GestureKind::Move { target: None },
            x: 30.0,
            y: 30.0,
            zoom: 1.0,
            copy: None,
            recognize: None,
            spring: Some(true),
        },
    )
    .unwrap();
    let scene = handle_gesture_update(
        &mut state,
        GesturePoint {
            x: 50.0,
            y: 30.0,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: Some(false),
            hide_ruler_guides: None,
        },
    )
    .unwrap();
    let x_of = |id: &str| scene.items.iter().find(|item| item.id == id).unwrap().x;
    assert_eq!(x_of(&a), 30.0);
    assert_eq!(x_of(&member), 60.0, "组里的成员不推");
    let Element::Connector(still) = page(&state)
        .elements
        .iter()
        .find(|e| e.base().id == wire_id)
        .unwrap()
    else {
        unreachable!()
    };
    assert_eq!(
        still.start,
        Endpoint::Free {
            point: crate::engine::geom::Point::new(0.0, 30.0)
        },
        "连线不推"
    );
}

#[test]
fn collapsing_selects_the_placeholder_and_inserts_while_drilling_join_the_group() {
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(&mut state, 140.0, 40.0, 60.0, 40.0);
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Group);
    let group = group_id(&state, &a);
    // 二次点击进组、只选了一个成员再折叠：选区换成占位代表，看不见的成员不留在选区里
    select(&mut state, &[&a]);
    let scene = arrange(
        &mut state,
        ArrangeAction::CollapseGroup {
            group: Some(group.clone()),
        },
    );
    let _placeholder = scene.items[0].id.clone();
    // 二次点击进组、只选了一个成员再折叠：选区展开成整组（与点选占位框的结果一致），
    // 折叠后整组一起动
    let mut expected = vec![a.clone(), b.clone()];
    expected.sort();
    let mut selected = state.editor.as_ref().unwrap().selection.clone();
    selected.sort();
    assert_eq!(selected, expected);
    // 钻取这个组时画出来的图形归进组里：钻取视图里看得见
    arrange(
        &mut state,
        ArrangeAction::ExpandGroup {
            group: Some(group.clone()),
        },
    );
    handle_view_drill(
        &mut state,
        ViewDrillRequest {
            group: Some(group.clone()),
            zoom: 1.0,
        },
    )
    .unwrap();
    let c = rect(&mut state, 240.0, 40.0, 60.0, 40.0);
    assert_eq!(group_id(&state, &c), group);
    let scene = super::scene_snapshot(&state, 1.0).unwrap();
    assert!(
        scene.items.iter().any(|item| item.id == c),
        "钻取视图里看得见新画的"
    );
}

// ---------------------------------------------------------------------------
// 批 8 · 通用组折叠的复查修复
// ---------------------------------------------------------------------------

fn sorted(mut ids: Vec<String>) -> Vec<String> {
    ids.sort();
    ids
}

fn position(state: &EngineState, id: &str) -> (f64, f64) {
    let element = page(state)
        .elements
        .iter()
        .find(|element| element.base().id == id)
        .expect("元素还在");
    (element.base().x, element.base().y)
}

fn undo_depth(state: &EngineState) -> usize {
    state
        .editor
        .as_ref()
        .expect("编辑器")
        .history
        .summary()
        .undo
        .len()
}

/// 从 (x, y) 拖到 (to_x, to_y) 并松开。
fn drag(state: &mut EngineState, from: (f64, f64), to: (f64, f64)) -> crate::engine::dto::SceneDto {
    let point = |(x, y)| GesturePoint {
        x,
        y,
        zoom: 1.0,
        shift: false,
        alt: None,
        snap: Some(false),
        hide_ruler_guides: None,
    };
    handle_gesture_begin(
        state,
        GestureBeginRequest {
            kind: GestureKind::Move { target: None },
            x: from.0,
            y: from.1,
            zoom: 1.0,
            copy: None,
            recognize: None,
            spring: None,
        },
    )
    .expect("开始拖动");
    handle_gesture_update(state, point(to)).expect("拖动");
    handle_gesture_end(state, point(to)).expect("松开")
}

fn pick(state: &mut EngineState, x: f64, y: f64) -> crate::engine::dto::SceneDto {
    handle_selection_pick(
        state,
        PickRequest {
            x,
            y,
            zoom: 1.0,
            additive: false,
            cycle_after: None,
            nested: None,
        },
    )
    .expect("点选")
}

fn collapse(state: &mut EngineState, group: &str) -> crate::engine::dto::SceneDto {
    arrange(
        state,
        ArrangeAction::CollapseGroup {
            group: Some(group.to_string()),
        },
    )
}

fn add_layer(state: &mut EngineState, name: &str) -> String {
    handle_layer_add(
        state,
        LayerAddRequest {
            name: Some(name.to_string()),
            zoom: 1.0,
        },
    )
    .expect("新建图层")
    .page
    .layers
    .last()
    .unwrap()
    .id
    .clone()
    .expect("命名图层")
}

/// 建一个两成员的组并折叠，返回 (a, b, 组)。
fn collapsed_pair(state: &mut EngineState) -> (String, String, String) {
    let a = rect(state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(state, 140.0, 40.0, 60.0, 40.0);
    select(state, &[&a, &b]);
    arrange(state, ArrangeAction::Group);
    let group = group_id(state, &a);
    collapse(state, &group);
    (a, b, group)
}

#[test]
fn collapsing_keeps_the_whole_group_movable_and_the_selection_box_is_the_placeholder() {
    let mut state = doc();
    let (a, b, group) = collapsed_pair(&mut state);
    // 折叠后选区是整组成员（与点选占位框的结果一致），不再只剩代表元素
    assert_eq!(
        sorted(state.editor.as_ref().unwrap().selection.clone()),
        sorted(vec![a.clone(), b.clone()])
    );
    // 选中框就是占位框：成员本身不逐个参与（不然会多出成员自己的旋转 / 尺寸）
    let scene = super::scene_snapshot(&state, 1.0).unwrap();
    assert_eq!(scene.items.len(), 1);
    let item = &scene.items[0];
    assert_eq!(
        item.placeholder.as_ref().map(|tag| tag.group.as_str()),
        Some(group.as_str())
    );
    let selection = scene.selection.as_ref().expect("有选中框");
    assert_eq!(
        selection.geometry.bounds,
        Bounds::from_rect(item.x, item.y, item.width, item.height),
        "选中框几何等于占位框"
    );
    assert_eq!(
        (item.x, item.y, item.width, item.height),
        (40.0, 40.0, 160.0, 40.0)
    );
    assert!(!selection.resizable, "折叠组没有缩放手柄");
    assert_eq!(
        sorted(selection.ids.clone()),
        sorted(vec![a.clone(), b.clone()]),
        "选中框的 ids 还是整组"
    );

    // 直接拖占位框（按下点落在两个成员之间的空隙里）：两个成员同步移动
    let scene = drag(&mut state, (120.0, 60.0), (140.0, 90.0));
    assert_eq!(position(&state, &a), (60.0, 70.0));
    assert_eq!(position(&state, &b), (160.0, 70.0));
    let moved = &scene.items[0];
    assert_eq!(
        (moved.x, moved.y, moved.width, moved.height),
        (60.0, 70.0, 160.0, 40.0),
        "占位框跟着成员走"
    );
    assert_eq!(history_kind(&state), HistoryKind::Move);
    // 一步撤销：两个成员一起复原
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(position(&state, &a), (40.0, 40.0));
    assert_eq!(position(&state, &b), (140.0, 40.0));
    assert_eq!((undone.items[0].x, undone.items[0].width), (40.0, 160.0));

    // 代表元素是连接线时（连接线排在成员最前面）整组也一起动
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(&mut state, 140.0, 40.0, 60.0, 40.0);
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Group);
    let group = group_id(&state, &a);
    use crate::engine::model::{ConnectorElement, ConnectorKind, ElementBase, Endpoint, LineStyle};
    let wire = Element::Connector(ConnectorElement {
        base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
        connector: ConnectorKind::Straight,
        start: Endpoint::Free {
            point: crate::engine::geom::Point::new(60.0, 80.0),
        },
        end: Endpoint::Free {
            point: crate::engine::geom::Point::new(180.0, 80.0),
        },
        waypoints: Vec::new(),
        style: LineStyle::default(),
        text: None,
        avoid: true,
        added: None,
        lane_divider: None,
        topic_relation: None,
        detached_dirs: None,
        parallel: None,
        flow_animation: None,
        samples: Vec::new(),
    });
    let wire_id = wire.base().id.clone();
    {
        let editor = state.editor.as_mut().unwrap();
        let elements = &mut editor.doc.pages[editor.doc.active_page].elements;
        let mut wire = wire;
        crate::engine::ops::set_group(&mut wire, Some(group.clone()));
        elements.insert(0, wire);
    }
    let scene = collapse(&mut state, &group);
    assert_eq!(scene.items.len(), 1);
    assert_eq!(scene.items[0].id, wire_id, "连接线排在最前面就是占位代表");
    assert_eq!(
        scene.items[0].placeholder.as_ref().map(|tag| tag.count),
        Some(3)
    );
    pick(&mut state, 100.0, 45.0);
    assert_eq!(
        sorted(state.editor.as_ref().unwrap().selection.clone()),
        sorted(vec![wire_id.clone(), a.clone(), b.clone()])
    );
    drag(&mut state, (100.0, 45.0), (130.0, 45.0));
    assert_eq!(position(&state, &a), (70.0, 40.0));
    assert_eq!(position(&state, &b), (170.0, 40.0));
    let Element::Connector(moved) = page(&state)
        .elements
        .iter()
        .find(|element| element.base().id == wire_id)
        .unwrap()
    else {
        unreachable!()
    };
    assert_eq!(
        moved.start,
        Endpoint::Free {
            point: crate::engine::geom::Point::new(90.0, 80.0)
        }
    );
}

#[test]
fn text_commit_on_the_placeholder_representative_leaves_the_members_untouched() {
    let mut state = doc();
    let (a, _, _) = collapsed_pair(&mut state);
    let placeholder = super::scene_snapshot(&state, 1.0).unwrap().items[0]
        .id
        .clone();
    assert_eq!(placeholder, a, "占位代表是第一个成员");
    let depth = undo_depth(&state);
    // 双击占位框不该把标签写进代表元素：文字提交静默不生效
    let scene = handle_text_commit(
        &mut state,
        TextCommitRequest {
            id: placeholder.clone(),
            content: "组（2 个元素）".to_string(),
            zoom: 1.0,
        },
    )
    .unwrap();
    assert!(scene.items.iter().all(|item| item.raw_text.is_none()));
    for element in &page(&state).elements {
        let Element::Shape(shape) = element else {
            continue;
        };
        assert!(shape.text.is_none(), "成员文字不变");
    }
    assert_eq!(undo_depth(&state), depth, "不进撤销栈");
    assert!(scene.items[0].placeholder.is_some());
}

#[test]
fn collapsed_members_in_a_hidden_layer_follow_the_placeholder_but_locked_layers_stay() {
    let mut state = doc();
    let (a, b, group) = collapsed_pair(&mut state);
    // 展开再把 b 挪进一个隐藏层（成组的元素命令层整组一起走，这里直接改归属再按层分段）
    arrange(
        &mut state,
        ArrangeAction::ExpandGroup {
            group: Some(group.clone()),
        },
    );
    let hidden = add_layer(&mut state, "藏层");
    {
        let editor = state.editor.as_mut().unwrap();
        let page = &mut editor.doc.pages[editor.doc.active_page];
        for element in &mut page.elements {
            if element.base().id == b {
                crate::engine::layers::set_layer(element, Some(hidden.clone()));
            }
        }
        crate::engine::layers::sort_by_layer(page);
    }
    handle_layer_set(
        &mut state,
        LayerSetRequest {
            id: Some(hidden),
            visible: Some(false),
            locked: None,
            active: None,
            zoom: 1.0,
            printable: None,
            view_only: None,
        },
    )
    .unwrap();
    let scene = collapse(&mut state, &group);
    assert_eq!(
        scene.items.len(),
        1,
        "藏起来的成员不当占位代表，占位框照常渲染"
    );
    assert_eq!(scene.items[0].id, a);

    // 点占位框：藏在层里的成员也在选区里，拖动时两个成员位移相同
    pick(&mut state, 100.0, 60.0);
    assert_eq!(
        sorted(state.editor.as_ref().unwrap().selection.clone()),
        sorted(vec![a.clone(), b.clone()])
    );
    drag(&mut state, (100.0, 60.0), (125.0, 85.0));
    assert_eq!(position(&state, &a), (65.0, 65.0));
    assert_eq!(
        position(&state, &b),
        (165.0, 65.0),
        "隐藏层里的成员位移相同"
    );
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(undone.items.len(), 1);
    assert_eq!(position(&state, &b), (140.0, 40.0));

    // 锁定层里的成员不动，其余成员照常走（成组的元素命令层整组一起走，先建组再把 c 挪进锁定层）
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let c = rect(&mut state, 240.0, 40.0, 60.0, 40.0);
    select(&mut state, &[&a, &c]);
    arrange(&mut state, ArrangeAction::Group);
    let group = group_id(&state, &a);
    let locked = add_layer(&mut state, "锁层");
    {
        let editor = state.editor.as_mut().unwrap();
        let page = &mut editor.doc.pages[editor.doc.active_page];
        for element in &mut page.elements {
            if element.base().id == c {
                crate::engine::layers::set_layer(element, Some(locked.clone()));
            }
        }
        crate::engine::layers::sort_by_layer(page);
    }
    handle_layer_set(
        &mut state,
        LayerSetRequest {
            id: Some(locked),
            visible: None,
            locked: Some(true),
            active: None,
            zoom: 1.0,
            printable: None,
            view_only: None,
        },
    )
    .unwrap();
    let scene = collapse(&mut state, &group);
    assert_eq!(scene.items.len(), 1);
    assert_eq!(scene.items[0].id, a, "锁定层里的成员不当占位代表");
    let before = position(&state, &c);
    pick(&mut state, 100.0, 60.0);
    assert_eq!(
        sorted(state.editor.as_ref().unwrap().selection.clone()),
        sorted(vec![a.clone(), c.clone()])
    );
    drag(&mut state, (100.0, 60.0), (110.0, 60.0));
    assert_eq!(position(&state, &a), (50.0, 40.0), "没锁的成员照常移动");
    assert_eq!(position(&state, &c), before, "锁定层里的成员不动");
}

#[test]
fn deleting_the_last_member_of_a_collapsed_group_clears_its_record_and_undo_restores_it() {
    let mut state = doc();
    let (a, b, group) = collapsed_pair(&mut state);
    // 先删一个（选择集按成员给，不扩组）：组还有成员，折叠记录留着，占位代表顺延
    select_nested(&mut state, &[&a]);
    handle_element_delete(&mut state, crate::engine::dto::DeleteRequest { zoom: 1.0 }).unwrap();
    assert_eq!(page(&state).collapsed_groups.len(), 1);
    let scene = super::scene_snapshot(&state, 1.0).unwrap();
    assert_eq!(scene.items.len(), 1);
    assert_eq!(scene.items[0].id, b);
    // 再删最后一个：组没了，悬空的折叠记录一并清掉
    select_nested(&mut state, &[&b]);
    handle_element_delete(&mut state, crate::engine::dto::DeleteRequest { zoom: 1.0 }).unwrap();
    assert!(page(&state).elements.is_empty());
    assert!(
        page(&state).collapsed_groups.is_empty(),
        "悬空的折叠记录清掉"
    );
    assert!(super::scene_snapshot(&state, 1.0).unwrap().items.is_empty());
    // 撤销：成员与折叠记录一起回来
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(undone.items.len(), 1);
    assert_eq!(undone.items[0].id, b);
    assert_eq!(page(&state).collapsed_groups.len(), 1);
    assert_eq!(page(&state).collapsed_groups[0].group_id, group);
    let redone = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert!(redone.page.collapsed_groups.is_empty());
}

#[test]
fn marquee_and_select_all_expand_a_collapsed_group_including_members_in_a_hidden_layer() {
    let mut state = doc();
    let (a, b, group) = collapsed_pair(&mut state);
    arrange(
        &mut state,
        ArrangeAction::ExpandGroup {
            group: Some(group.clone()),
        },
    );
    let hidden = add_layer(&mut state, "藏层");
    {
        let editor = state.editor.as_mut().unwrap();
        let page = &mut editor.doc.pages[editor.doc.active_page];
        for element in &mut page.elements {
            if element.base().id == b {
                crate::engine::layers::set_layer(element, Some(hidden.clone()));
            }
        }
        crate::engine::layers::sort_by_layer(page);
    }
    handle_layer_set(
        &mut state,
        LayerSetRequest {
            id: Some(hidden),
            visible: Some(false),
            locked: None,
            active: None,
            zoom: 1.0,
            printable: None,
            view_only: None,
        },
    )
    .unwrap();
    collapse(&mut state, &group);
    handle_selection_set(
        &mut state,
        SelectionSetRequest {
            ids: Vec::new(),
            zoom: 1.0,
            nested: None,
        },
    )
    .unwrap();
    // 全选与按类型选择：先按整组扩开再展开占位代表，隐藏层里的成员也在选区里
    handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(
        sorted(state.editor.as_ref().unwrap().selection.clone()),
        sorted(vec![a.clone(), b.clone()])
    );
    select(&mut state, &[]);
    handle_selection_by_kind(
        &mut state,
        SelectionKindRequest {
            kinds: vec![crate::engine::dto::ElementKindTag::Shape],
            zoom: 1.0,
            subtract: None,
            nested: None,
            scope: None,
            layer_ids: None,
        },
    )
    .unwrap();
    assert_eq!(
        sorted(state.editor.as_ref().unwrap().selection.clone()),
        sorted(vec![a.clone(), b.clone()])
    );
    // 框选：框住占位框（a 所在的那一半）就把整组选上
    super::edit::handle_selection_marquee(
        &mut state,
        crate::engine::dto::MarqueeRequest {
            x: 30.0,
            y: 30.0,
            width: 80.0,
            height: 60.0,
            contains: false,
            nested: None,
            zoom: 1.0,
        },
    )
    .unwrap();
    assert_eq!(
        sorted(state.editor.as_ref().unwrap().selection.clone()),
        sorted(vec![a.clone(), b.clone()])
    );
}

// ---------------------------------------------------------------------------
// 批 9 · 钻取里粘贴的组 / 表格看不见
// ---------------------------------------------------------------------------

fn drill(state: &mut EngineState, group: Option<&str>) -> crate::engine::dto::SceneDto {
    handle_view_drill(
        state,
        ViewDrillRequest {
            group: group.map(str::to_string),
            zoom: 1.0,
        },
    )
    .expect("钻取")
}

fn clipboard(state: &mut EngineState, action: ClipboardAction) -> crate::engine::dto::SceneDto {
    handle_clipboard(
        state,
        ClipboardRequest {
            action,
            zoom: 1.0,
            at: None,
            target: None,
        },
    )
    .expect("剪贴板")
}

fn insert_table(state: &mut EngineState) -> String {
    let scene = handle_table_insert(
        state,
        TableInsertRequest {
            rows: 2,
            cols: 2,
            header: true,
            x: 240.0,
            y: 40.0,
            width: 160.0,
            height: 60.0,
            zoom: 1.0,
            theme: None,
            values: None,
        },
    )
    .expect("插入表格");
    let cell = scene
        .items
        .iter()
        .find(|item| item.table_cell.is_some())
        .expect("单元格")
        .id
        .clone();
    group_id(state, &cell)
}

#[test]
fn tables_and_pasted_groups_inserted_while_drilling_stay_in_the_drill_scope() {
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(&mut state, 140.0, 40.0, 60.0, 40.0);
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Group);
    let group = group_id(&state, &a);
    clipboard(&mut state, ClipboardAction::Copy);
    drill(&mut state, Some(&group));

    // 钻取里插入的表格：自带编组，登记成钻取组的子组，钻取视图里看得见
    let table = insert_table(&mut state);
    let scene = super::scene_snapshot(&state, 1.0).unwrap();
    assert_eq!(scene.items.len(), 2 + 4, "两个成员 + 四个单元格");
    assert!(scene
        .items
        .iter()
        .filter(|item| item.table_cell.is_some())
        .all(|item| page(&state).elements.iter().any(|e| e.base().id == item.id)));
    assert_eq!(
        page(&state).nested_groups,
        vec![crate::engine::model::NestedGroup {
            group: table.clone(),
            parent: group.clone()
        }]
    );

    // 钻取里粘贴一个组：副本带着新组 id，同样登记成子组、看得见
    let depth = undo_depth(&state);
    clipboard(&mut state, ClipboardAction::Paste);
    let pasted = state.editor.as_ref().unwrap().selection.clone();
    assert_eq!(pasted.len(), 2);
    let pasted_group = group_id(&state, &pasted[0]);
    assert_ne!(pasted_group, group);
    let scene = super::scene_snapshot(&state, 1.0).unwrap();
    assert_eq!(scene.items.len(), 2 + 4 + 2);
    assert!(pasted
        .iter()
        .all(|id| scene.items.iter().any(|item| &item.id == id)));
    let nested = &page(&state).nested_groups;
    assert_eq!(nested.len(), 2);
    assert!(nested
        .iter()
        .any(|entry| entry.group == pasted_group && entry.parent == group));

    // 退出钻取：都还在
    let scene = drill(&mut state, None);
    assert_eq!(scene.items.len(), 2 + 4 + 2);
    // 撤销粘贴：副本与它的登记一起消失；重做：回来、再进钻取仍看得见
    handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(
        super::scene_snapshot(&state, 1.0).unwrap().items.len(),
        2 + 4
    );
    assert_eq!(page(&state).nested_groups.len(), 1);
    let redone = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(redone.items.len(), 2 + 4 + 2);
    assert_eq!(page(&state).nested_groups.len(), 2);
    assert_eq!(undo_depth(&state), depth + 1);
    let scene = drill(&mut state, Some(&group));
    assert_eq!(scene.items.len(), 2 + 4 + 2);
    // 钻取里新画的、没编组的元素照旧归进钻取组
    let c = rect(&mut state, 300.0, 200.0, 60.0, 40.0);
    assert_eq!(group_id(&state, &c), group);
    assert_eq!(page(&state).nested_groups.len(), 2);
}

#[test]
fn ungrouping_a_nested_subgroup_while_drilling_joins_the_drill_group_and_grouping_registers_one() {
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(&mut state, 140.0, 40.0, 60.0, 40.0);
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Group);
    let group = group_id(&state, &a);
    clipboard(&mut state, ClipboardAction::Copy);
    drill(&mut state, Some(&group));
    // 钻取里粘贴进来的组登记成子组
    clipboard(&mut state, ClipboardAction::Paste);
    let pasted = state.editor.as_ref().unwrap().selection.clone();
    assert_eq!(pasted.len(), 2);
    let pasted_group = group_id(&state, &pasted[0]);
    assert_eq!(
        page(&state).nested_groups,
        vec![crate::engine::model::NestedGroup {
            group: pasted_group.clone(),
            parent: group.clone()
        }]
    );

    // 钻取里「取消组合」这个子组：成员归进钻取组（而不是落在钻取范围之外），登记一并清掉
    let scene = arrange(&mut state, ArrangeAction::Ungroup);
    assert_eq!(scene.items.len(), 2 + 2, "解组后成员仍看得见");
    assert!(scene.items.iter().all(|item| item.placeholder.is_none()));
    assert!(page(&state).nested_groups.is_empty());
    for id in &pasted {
        assert_eq!(group_id(&state, id), group);
    }
    assert_eq!(history_kind(&state), HistoryKind::ArrangeUngroup);
    // 撤销：子组与登记一起回来；重做再去掉
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert_eq!(undone.items.len(), 2 + 2);
    assert_eq!(page(&state).nested_groups.len(), 1);
    assert_eq!(page(&state).nested_groups[0].group, pasted_group);
    handle_redo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    assert!(page(&state).nested_groups.is_empty());

    // 钻取里对成员「组合」：再粘贴两个组（各自登记成子组），把它们并成一个新组——新组登记成
    // 钻取子组，成员仍在钻取范围内；被并掉的旧子组登记清掉
    clipboard(&mut state, ClipboardAction::Paste);
    let second = state.editor.as_ref().unwrap().selection.clone();
    let second_group = group_id(&state, &second[0]);
    clipboard(&mut state, ClipboardAction::Paste);
    let third = state.editor.as_ref().unwrap().selection.clone();
    let third_group = group_id(&state, &third[0]);
    assert_eq!(page(&state).nested_groups.len(), 2);
    select(&mut state, &[&second[0], &third[0]]);
    let scene = arrange(&mut state, ArrangeAction::Group);
    let new_group = group_id(&state, &second[0]);
    assert_ne!(new_group, group);
    assert_ne!(new_group, second_group);
    assert_eq!(
        group_id(&state, &third[0]),
        new_group,
        "两个子组并成一个新组"
    );
    assert_eq!(group_id(&state, &a), group, "钻取组自己不动");
    assert_eq!(history_kind(&state), HistoryKind::ArrangeGroup);
    assert_eq!(
        page(&state).nested_groups,
        vec![crate::engine::model::NestedGroup {
            group: new_group.clone(),
            parent: group.clone()
        }]
    );
    // a、b 与解组后归进钻取组的两个副本，加上并成新组的四个副本
    assert_eq!(scene.items.len(), 2 + 2 + 4, "钻取里全都看得见");
    // 退出再进入钻取：子组照样在范围内
    drill(&mut state, None);
    let scene = drill(&mut state, Some(&group));
    assert_eq!(scene.items.len(), 2 + 2 + 4);
    // 撤销组合：登记跟着回去
    handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
    let mut restored: Vec<(String, String)> = page(&state)
        .nested_groups
        .iter()
        .map(|entry| (entry.group.clone(), entry.parent.clone()))
        .collect();
    restored.sort();
    let mut expected = vec![
        (second_group.clone(), group.clone()),
        (third_group.clone(), group.clone()),
    ];
    expected.sort();
    assert_eq!(restored, expected);
}

#[test]
fn nested_groups_remap_on_page_copy_and_reidentify() {
    let mut state = doc();
    let a = rect(&mut state, 40.0, 40.0, 60.0, 40.0);
    let b = rect(&mut state, 140.0, 40.0, 60.0, 40.0);
    select(&mut state, &[&a, &b]);
    arrange(&mut state, ArrangeAction::Group);
    let group = group_id(&state, &a);
    drill(&mut state, Some(&group));
    let table = insert_table(&mut state);
    clipboard(&mut state, ClipboardAction::Copy);
    drill(&mut state, None);

    // 复制页面：钻取子组登记对到副本的新组 id
    let scene = handle_page(
        &mut state,
        PageRequest {
            action: PageAction::Duplicate { index: 0 },
            zoom: 1.0,
        },
    )
    .expect("复制页面");
    assert_eq!(scene.pages.len(), 2);
    let group_of_shape = |element: &Element| -> Option<String> {
        match element {
            Element::Shape(shape) => shape.base.group_id.clone(),
            _ => None,
        }
    };
    let copied = page(&state);
    let new_group = copied
        .elements
        .iter()
        .find(|element| matches!(element, Element::Shape(shape) if shape.table_cell.is_none()))
        .and_then(group_of_shape)
        .expect("副本的组");
    assert_ne!(new_group, group);
    let new_table = copied
        .elements
        .iter()
        .find(|element| matches!(element, Element::Shape(shape) if shape.table_cell.is_some()))
        .and_then(group_of_shape)
        .expect("副本的表格组");
    assert_ne!(new_table, table);
    assert_eq!(
        copied.nested_groups,
        vec![crate::engine::model::NestedGroup {
            group: new_table.clone(),
            parent: new_group.clone()
        }]
    );

    // 整份文档 reidentify：同样映射
    let mut copy = state.editor.as_ref().unwrap().doc.clone();
    crate::engine::file_format::reidentify(&mut copy, &mut []);
    let copy_page = &copy.pages[0];
    let copy_group = copy_page
        .elements
        .iter()
        .find(|element| matches!(element, Element::Shape(shape) if shape.table_cell.is_none()))
        .and_then(|element| element.base().group_id.clone())
        .expect("组");
    let copy_table = copy_page
        .elements
        .iter()
        .find(|element| matches!(element, Element::Shape(shape) if shape.table_cell.is_some()))
        .and_then(|element| element.base().group_id.clone())
        .expect("表格组");
    assert_eq!(
        copy_page.nested_groups,
        vec![crate::engine::model::NestedGroup {
            group: copy_table.clone(),
            parent: copy_group.clone()
        }]
    );
    assert_ne!(copy_group, group);
}
