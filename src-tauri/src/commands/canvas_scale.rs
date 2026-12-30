//! 使用真实模型、字体、图形命中、手势和 SQLite。手动运行，避免普通单测依赖特定硬件和内存。
use super::{handle_native_canvas, prepare, CanvasRequest};
use crate::{
    canvas,
    commands::{self, edit},
    engine::model::{Element, ShapeElement, ShapeKind, TextProps},
    store::EngineState,
};
use serde_json::{from_value, json};
use std::{
    sync::{Arc, Mutex},
    time::Instant,
};

#[test]
#[ignore = "需要硬件 GPU 与大图内存"]
fn large_canvas_pipeline() {
    for n in [10_000, 100_000] {
        let mut state = EngineState::in_memory();
        commands::doc::handle_doc_new(&mut state, from_value(json!({})).unwrap()).unwrap();
        let doc = &mut state.editor.as_mut().unwrap().doc;
        let page = &mut doc.pages[0];
        page.size.width = 144. * 400.;
        page.size.height = 90. * 250.;
        page.elements = (0..n)
            .map(|index| {
                let mut e = ShapeElement::new(
                    20. + (index % 400) as f64 * 144.,
                    20. + (index / 400) as f64 * 90.,
                    96.,
                    48.,
                    ShapeKind::Rectangle,
                );
                e.text = Some(TextProps::new(format!("步骤 {index}"), Default::default()));
                Element::Shape(e)
            })
            .collect();
        let (doc_id, page_id) = (doc.id.clone(), page.id.clone());
        let slot = n / 2;
        let base = page.elements[slot].base().clone();
        let req = CanvasRequest {
            doc_id: doc_id.clone(),
            page_id: page_id.clone(),
            ids: Vec::new(),
            width: 1280,
            height: 800,
            left: 440. - base.x,
            top: 300. - base.y,
            scale: 1.,
            indexed: Some(true),
            surface: None,
            editing: None,
            overlay: Some(1.),
        };
        let start = Instant::now();
        state.db.save_document(doc).unwrap();
        let save = start.elapsed();
        let start = Instant::now();
        let scene = commands::scene_snapshot(&state, 1.).unwrap();
        assert_eq!(scene.items.len(), n);
        let key = scene.scene_key.clone().unwrap();
        let build = start.elapsed();
        drop(scene);
        let query = from_value::<crate::engine::dto::PickRequest>(
            json!({"x":base.x+20.,"y":base.y+20.,"zoom":1,"additive":false}),
        )
        .unwrap();
        let start = Instant::now();
        for _ in 0..1000 {
            assert_eq!(
                edit::handle_scene_hit(&mut state, query.clone())
                    .unwrap()
                    .as_ref(),
                Some(&base.id)
            );
        }
        let hit = start.elapsed() / 1000;
        let start = Instant::now();
        let mut visible = 0;
        for _ in 0..100 {
            visible = handle_native_canvas(&state, &req).unwrap().len();
        }
        let crop = start.elapsed() / 100;
        assert!((1..=150).contains(&visible));
        let interaction = |key: &str, kind: &str, request| {
            from_value(json!({"key":key,"doc_id":doc_id,"page_id":page_id,"action":{"kind":kind,"request":request}})).unwrap()
        };
        let start = Instant::now();
        edit::handle_scene_interaction(
            &mut state,
            interaction(
                &key,
                "pick",
                json!({"x":base.x+20.,"y":base.y+20.,"zoom":1,"additive":false}),
            ),
        )
        .unwrap()
        .unwrap();
        let pick = start.elapsed();
        let start = Instant::now();
        let token = edit::handle_scene_interaction(
            &mut state,
            interaction(
                &key,
                "begin",
                json!({"kind":{"kind":"move"},"x":base.x,"y":base.y,"zoom":1}),
            ),
        )
        .unwrap()
        .unwrap()
        .token;
        let begin = start.elapsed();
        let point = |i| json!({"x":base.x+i as f64,"y":base.y+10.,"zoom":1,"snap":true});
        let shared = Arc::new(Mutex::new(state));
        let mut frames = Vec::new();
        let mut gpu = Vec::new();
        for i in 1..=15 {
            let start = Instant::now();
            let frame = edit::handle_gesture_frame(
                &mut shared.lock().unwrap(),
                from_value(json!({"token":token,"point":point(i)})).unwrap(),
            )
            .unwrap()
            .unwrap();
            frames.push(start.elapsed());
            assert_eq!(frame.items.len(), 1);
            assert!(serde_json::to_vec(&frame).unwrap().len() < 8192);
            let start = Instant::now();
            let bytes = canvas::draw(req.clone(), prepare(&shared, &req).unwrap()).unwrap();
            gpu.push(start.elapsed());
            assert_eq!(bytes.len(), 1280 * 800 * 4);
        }
        frames.sort();
        gpu.sort();
        let mut state = Arc::try_unwrap(shared)
            .ok()
            .expect("共享状态只有本测试持有")
            .into_inner()
            .unwrap();
        let start = Instant::now();
        let done =
            edit::handle_scene_interaction(&mut state, interaction(&token, "end", point(15)))
                .unwrap()
                .unwrap();
        let release = start.elapsed();
        assert_eq!(done.items.len(), 1);
        assert!(done.items[0].x > base.x);
        let start = Instant::now();
        let loaded = state.db.load_document(&doc_id).unwrap().unwrap();
        let reopen = start.elapsed();
        assert_eq!(loaded.pages[0].elements[slot].base().x, done.items[0].x);
        eprintln!("N={n} visible={visible} sqlite_initial={save:?} scene={build:?} hit={hit:?} crop={crop:?} select={pick:?} begin={begin:?} frame_p50={:?} frame_p95={:?} gpu_read_p50={:?} end_save={release:?} reopen={reopen:?}",frames[7],frames[14],gpu[7]);
    }
}

#[test]
fn indexed_snap_cancel_and_history_match_full_page() {
    use crate::engine::{render, snap};
    let mut state = EngineState::in_memory();
    commands::doc::handle_doc_new(&mut state, from_value(json!({})).unwrap()).unwrap();
    let editor = state.editor.as_mut().unwrap();
    let page = &mut editor.doc.pages[0];
    page.elements = (0..260)
        .map(|i| {
            let mut e = ShapeElement::new(
                (i % 20) as f64 * 40.,
                (i / 20) as f64 * 35.,
                22.,
                if i % 33 == 0 { 117. } else { 17. },
                ShapeKind::Rectangle,
            );
            if i % 17 == 0 {
                e.base.rotation = 30.;
            }
            Element::Shape(e)
        })
        .collect();
    let slot = 90;
    editor.selection = vec![page.elements[slot].base().id.clone()];
    editor.numbers.update(&mut editor.doc);
    state.db.save_document(&editor.doc).unwrap();
    let scene = commands::scene_snapshot(&state, 1.).unwrap();
    let stationary: Vec<_> = scene
        .items
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != slot)
        .map(|(_, e)| e.within_content(None))
        .collect();
    let id = &scene.items[slot].id;
    {
        let graph = state.editor.as_ref().unwrap().graph.borrow();
        assert_eq!(
            graph.fixed(id),
            stationary
                .iter()
                .copied()
                .reduce(crate::engine::geom::Bounds::union)
        );
        for i in 0..35 {
            let b = crate::engine::geom::Bounds::from_rect(
                (i * 91 % 707) as f64,
                (i * 63 % 313) as f64,
                51.,
                26.,
            );
            let candidates = graph.snap_candidates(slot, b, 5.);
            assert_eq!(
                snap::snap_move(b, &candidates, 5.),
                snap::snap_move(b, &stationary, 5.)
            );
        }
    }
    let run = |state: &mut EngineState, key: &str, kind: &str, request| {
        edit::handle_scene_interaction(state,from_value(json!({"key":key,"doc_id":scene.doc.id,"page_id":scene.page.id,"action":{"kind":kind,"request":request}})).unwrap()).unwrap().unwrap()
    };
    let mut key = scene.scene_key.unwrap();
    for cancel in [true, false] {
        let start = run(
            &mut state,
            &key,
            "begin",
            json!({"kind":{"kind":"move"},"x":400,"y":140,"zoom":1}),
        );
        let point = json!({"x":451,"y":175,"zoom":1,"snap":false});
        let delta = edit::handle_gesture_frame(
            &mut state,
            from_value(json!({"token":start.token,"point":point})).unwrap(),
        )
        .unwrap()
        .unwrap();
        assert_eq!(delta.items[0].x, 451.);
        let done = if cancel {
            run(&mut state, &start.token, "cancel", json!({"zoom":1}))
        } else {
            run(&mut state, &start.token, "end", point)
        };
        key = done.scene_key.unwrap();
        let editor = state.editor.as_ref().unwrap();
        let page = &editor.doc.pages[0];
        assert_eq!(page.elements.len(), 260);
        assert_eq!(editor.history.can_undo(), !cancel);
        assert_eq!(
            editor.graph.borrow().get(id).unwrap().1.x,
            if cancel { 400. } else { 451. }
        );
        assert_eq!(
            done.content_bounds,
            render::content_extent(
                &render::render_page(
                    page,
                    &state.fonts,
                    &crate::engine::placeholders::TextEnv::bare()
                ),
                None
            )
        );
    }
    let delta = run(&mut state, &key, "undo", json!({"zoom":1}));
    assert_eq!(delta.items, vec![scene.items[slot].clone()]);
    let delta = run(
        &mut state,
        &delta.scene_key.unwrap(),
        "redo",
        json!({"zoom":1}),
    );
    assert_eq!(delta.items.len(), 1);
    assert_eq!(delta.items[0].x, 451.);
    let restored = edit::handle_undo(&mut state, from_value(json!({"zoom":1})).unwrap()).unwrap();
    assert_eq!(restored.items, scene.items);
    let redone = edit::handle_redo(&mut state, from_value(json!({"zoom":1})).unwrap()).unwrap();
    assert_eq!(redone.items[slot].x, 451.);
    let loaded = state.db.load_document(&scene.doc.id).unwrap().unwrap();
    assert_eq!(loaded.pages[0].elements[slot].base().x, 451.);
}

// 每组四个带固定端口的节点、两条相交的避障线和一个需要绕开的障碍。
#[test]
#[ignore = "大规模连接线、跳线与复杂特效专项"]
fn dense_routes_and_effects() {
    use crate::engine::model::*;
    let mut state = EngineState::in_memory();
    commands::doc::handle_doc_new(&mut state, from_value(json!({})).unwrap()).unwrap();
    let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
    connect_groups(page, 1500);
    for jump in [None, Some(LineJumpStyle::Arc)] {
        page.line_jump = jump;
        let start = Instant::now();
        let items = crate::engine::render::render_page(
            page,
            &state.fonts,
            &crate::engine::placeholders::TextEnv::bare(),
        );
        let elapsed = start.elapsed();
        assert_eq!(items.len(), 10500);
        let paths: Vec<_> = items
            .iter()
            .filter(|i| i.kind == crate::engine::render::RenderItemKind::Connector)
            .map(|i| i.path.as_deref().unwrap())
            .collect();
        assert_eq!(paths.len(), 3000);
        assert!(paths.iter().all(|p| !p.is_empty()));
        let sample = paths.iter().take(2).collect::<Vec<_>>();
        eprintln!("routes=3000 jump={jump:?} elapsed={elapsed:?} sample={sample:?}");
    }
    check_edge_move(&mut state, 4, true);
    let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
    page.elements.clear();
    page.line_jump = None;
    for i in 0..240 {
        let mut s = ShapeElement::new(
            (i % 20) as f64 * 64. + 6.,
            (i / 20) as f64 * 60. + 6.,
            50.,
            40.,
            ShapeKind::Rectangle,
        );
        s.style.shadow = Some(Shadow {
            shadow_kind: [
                ShadowKind::Outer,
                ShadowKind::Perspective,
                ShadowKind::Inner,
            ][i % 3],
            ..Default::default()
        });
        let fill = &mut s.style.fill;
        fill.color = Some("#3366cc".into());
        if i % 2 == 0 {
            fill.kind = FillKind::Gradient;
            fill.gradient = Some(LinearGradientFill {
                to: "#66ccff".into(),
                angle: 35.,
            });
        } else {
            fill.kind = FillKind::Pattern;
            fill.tile = Some(TileFill {
                style: TileStyle::Vertical,
                background: "#ffffff".into(),
            });
        }
        page.elements.push(Element::Shape(s));
    }
    let items = crate::engine::render::render_page(
        page,
        &state.fonts,
        &crate::engine::placeholders::TextEnv::bare(),
    );
    let req = CanvasRequest {
        doc_id: String::new(),
        page_id: String::new(),
        ids: vec![],
        width: 1280,
        height: 720,
        left: 0.,
        top: 0.,
        scale: 1.,
        indexed: None,
        surface: None,
        editing: None,
        overlay: None,
    };
    let draw = |items| {
        canvas::draw(
            req.clone(),
            canvas::Batch {
                items,
                ..Default::default()
            },
        )
        .unwrap()
    };
    draw(vec![items[0].clone()]);
    let start = Instant::now();
    let pixels = draw(items.clone());
    let cold = start.elapsed();
    assert!(
        pixels
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|p| p[3] > 0)
            .count()
            > 400000
    );
    let start = Instant::now();
    let again = draw(items.clone());
    let warm = start.elapsed();
    assert_eq!(pixels, again);
    let mut moved = items;
    for item in &mut moved {
        item.x += 2.;
    }
    let start = Instant::now();
    let changed = draw(moved);
    let moved = start.elapsed();
    assert_ne!(pixels, changed);
    eprintln!("effects=240 cold={cold:?} warm={warm:?} moved={moved:?}");
}

fn connect_groups(page: &mut crate::engine::model::Page, count: usize) {
    use crate::engine::model::*;
    for i in 0..count {
        let (x, y) = ((i % 50) as f64 * 520., (i / 50) as f64 * 420.);
        let mut node = |dx, dy, port| {
            let s = ShapeElement::new(x + dx, y + dy, 40., 32., ShapeKind::Rectangle);
            let element_id = s.base.id.clone();
            page.elements.push(Element::Shape(s));
            Endpoint::Port {
                element_id,
                port: PortRef::Index { index: port },
            }
        };
        let a = node(0., 160., 1);
        let b = node(360., 160., 3);
        let c = node(180., 0., 2);
        let d = node(180., 320., 0);
        node(80., 160., 0);
        for (start, end) in [(a, b), (c, d)] {
            page.elements.push(Element::Connector(ConnectorElement {
                base: ElementBase::new(0., 0., 0., 0.),
                connector: ConnectorKind::Orthogonal,
                start,
                end,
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
            }));
        }
    }
}

fn check_edge_move(state: &mut EngineState, slot: usize, large: bool) {
    use crate::engine::render;
    let editor = state.editor.as_mut().unwrap();
    editor.selection = vec![editor.doc.pages[0].elements[slot].base().id.clone()];
    editor.numbers.update(&mut editor.doc);
    state.db.save_document(&editor.doc).unwrap();
    let scene = commands::scene_snapshot(state, 1.).unwrap();
    let run = |state: &mut EngineState, key: &str, kind: &str, request| {
        edit::handle_scene_interaction(state,from_value(json!({"key":key,"doc_id":scene.doc.id,"page_id":scene.page.id,"action":{"kind":kind,"request":request}})).unwrap()).unwrap().unwrap()
    };
    let mut key = scene.scene_key.unwrap();
    let mut times = Vec::new();
    let mut largest = 0;
    for cancel in [true, false] {
        let start = run(
            state,
            &key,
            "begin",
            json!({"kind":{"kind":"move"},"x":80,"y":160,"zoom":1}),
        );
        let mut point = json!({});
        for (x, y) in [
            (80, 48),
            (610, 175),
            (715, 155),
            (90, 130),
            (83, 157),
            (90, 60),
        ] {
            point = json!({"x":x,"y":y,"zoom":1,"snap":true});
            let t = Instant::now();
            let delta = edit::handle_gesture_frame(
                state,
                from_value(json!({"token":start.token,"point":point})).unwrap(),
            )
            .unwrap()
            .unwrap();
            times.push(t.elapsed());
            largest = largest.max(delta.items.len());
            assert!(
                delta.items.len() < 12,
                "局部移动回传了 {} 个图元",
                delta.items.len()
            );
            let editor = state.editor.as_ref().unwrap();
            if !large || x == 610 {
                let page = &editor.doc.pages[0];
                let all = render::render_page(
                    page,
                    &state.fonts,
                    &crate::engine::placeholders::TextEnv::bare(),
                );
                let selection = delta.selection.as_ref().unwrap();
                assert_eq!(
                    (selection.can_raise.unwrap(), selection.can_lower.unwrap()),
                    crate::engine::ops::reorder_limits(page, &[&page.elements[slot]])
                );
                assert_eq!(delta.custom_ports, commands::custom_port_dots(page));
                assert_eq!(delta.content_bounds, render::content_extent(&all, None));
                let graph = editor.graph.borrow();
                for (initial, item) in scene.items.iter().zip(&all) {
                    assert_eq!(
                        delta
                            .items
                            .iter()
                            .find(|e| e.id == item.id)
                            .unwrap_or(initial),
                        item
                    );
                    assert_eq!(&graph.get(&item.id).unwrap().1, item);
                }
            }
        }
        let done = if cancel {
            run(state, &start.token, "cancel", json!({"zoom":1}))
        } else {
            run(state, &start.token, "end", point)
        };
        key = done.scene_key.unwrap();
        let editor = state.editor.as_ref().unwrap();
        let all = render::render_page(
            &editor.doc.pages[0],
            &state.fonts,
            &crate::engine::placeholders::TextEnv::bare(),
        );
        let graph = editor.graph.borrow();
        for item in &all {
            assert_eq!(&graph.get(&item.id).unwrap().1, item);
        }
    }
    times.sort();
    eprintln!(
        "edge_drag frames={} p50={:?} largest={largest}",
        times.len(),
        times[times.len() / 2]
    );
    let restored = edit::handle_undo(state, from_value(json!({"zoom":1})).unwrap()).unwrap();
    assert!(restored.items == scene.items);
}

#[test]
fn local_route_updates_match_full_repaint() {
    use crate::engine::model::LineJumpStyle;
    for jump in [None, Some(LineJumpStyle::Arc), Some(LineJumpStyle::Gap)] {
        for slot in [0, 4] {
            let mut state = EngineState::in_memory();
            commands::doc::handle_doc_new(&mut state, from_value(json!({})).unwrap()).unwrap();
            let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
            connect_groups(page, 36);
            page.line_jump = jump;
            check_edge_move(&mut state, slot, false);
        }
    }
}

#[test]
fn flow_preview_matches_settled_page_through_interaction_and_full_update() {
    use crate::engine::{model::LineJumpStyle, render};
    for jump in [None, Some(LineJumpStyle::Arc), Some(LineJumpStyle::Gap)] {
        let mut state = EngineState::in_memory();
        commands::templates::handle_doc_new_from_template(
            &mut state,
            from_value(json!({"template":"order","zoom":1})).unwrap(),
        )
        .unwrap();
        let editor = state.editor.as_mut().unwrap();
        let page = &mut editor.doc.pages[0];
        page.line_jump = jump;
        page.auto_expand = false;
        let original_count = page.elements.len();
        connect_groups(page, 36);
        for e in &mut page.elements[original_count..] {
            crate::engine::protection::base_mut(e).y += 1200.;
        }
        let pay = &page.elements[2].base();
        let (x, y) = (pay.x, pay.y);
        editor.selection = vec![pay.id.clone()];
        editor.numbers.update(&mut editor.doc);
        state.db.save_document(&editor.doc).unwrap();
        let scene = commands::scene_snapshot(&state, 1.).unwrap();
        let run = |state: &mut EngineState, key: &str, kind: &str, request| {
            edit::handle_scene_interaction(state,from_value(json!({"key":key,"doc_id":scene.doc.id,"page_id":scene.page.id,"action":{"kind":kind,"request":request}})).unwrap()).unwrap().unwrap()
        };
        let mut key = scene.scene_key.unwrap();
        for finish in ["cancel", "end"] {
            let start = run(
                &mut state,
                &key,
                "begin",
                json!({"kind":{"kind":"move"},"x":x,"y":y,"zoom":1}),
            );
            let frame = |state: &mut EngineState, point| {
                edit::handle_gesture_frame(
                    state,
                    from_value(json!({"token":start.token,"point":point})).unwrap(),
                )
                .unwrap()
                .unwrap()
            };
            let point = json!({"x":354,"y":585,"zoom":1,"snap":false});
            let initial = frame(&mut state, point.clone());
            assert!(initial.items.len() < original_count);
            let home = frame(&mut state, json!({"x":x,"y":y,"zoom":1,"snap":false}));
            for item in &home.items {
                assert_eq!(item, scene.items.iter().find(|e| e.id == item.id).unwrap());
            }
            let last = frame(&mut state, point.clone());
            assert_eq!(last.items, initial.items);
            let editor = state.editor.as_ref().unwrap();
            let live = render::render_page(
                &editor.doc.pages[0],
                &state.fonts,
                &crate::engine::placeholders::TextEnv::bare(),
            );
            assert!(
                last.items.iter().any(|item| live
                    .iter()
                    .any(|old| old.id == item.id && old.ends != item.ends)),
                "测试落点必须触发换边"
            );
            let done = run(&mut state, &start.token, finish, point.clone());
            key = done.scene_key.unwrap();
            let after = render::render_page(
                &state.editor.as_ref().unwrap().doc.pages[0],
                &state.fonts,
                &crate::engine::placeholders::TextEnv::bare(),
            );
            if finish == "cancel" {
                assert!(done.items.is_empty());
                assert_eq!(after, scene.items);
            } else {
                assert_eq!(last.items, done.items);
                assert_eq!(last.content_bounds, done.content_bounds);
                for (original, item) in scene.items.iter().zip(after) {
                    assert_eq!(
                        last.items
                            .iter()
                            .find(|v| v.id == item.id)
                            .unwrap_or(original),
                        &item
                    );
                }
                assert_eq!(done.history.unwrap().undo[0].count, 1);
            }
        }
        let restored =
            edit::handle_undo(&mut state, from_value(json!({"zoom":1})).unwrap()).unwrap();
        assert_eq!(restored.items, scene.items);
        for kind in [
            json!({"kind":"move"}),
            json!({"kind":"resize","handle":"se"}),
            json!({"kind":"rotate"}),
        ] {
            edit::handle_gesture_begin(
                &mut state,
                from_value(json!({"kind":kind,"x":x,"y":y,"zoom":1})).unwrap(),
            )
            .unwrap();
            let point = json!({"x":354,"y":585,"zoom":1,"snap":false});
            let preview =
                edit::handle_gesture_update(&mut state, from_value(point.clone()).unwrap())
                    .unwrap();
            let settled = edit::handle_gesture_end(&mut state, from_value(point).unwrap()).unwrap();
            assert_ne!(scene.items, settled.items);
            assert_eq!(preview.items, settled.items);
            let restored =
                edit::handle_undo(&mut state, from_value(json!({"zoom":1})).unwrap()).unwrap();
            assert_eq!(restored.items, scene.items);
        }
    }
}
