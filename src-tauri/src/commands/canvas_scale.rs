//! 使用真实模型、字体、图形命中、手势和 SQLite。手动运行，避免普通单测依赖特定硬件和内存。
use super::{handle_native_canvas, prepare, CanvasRequest};
use crate::{
    canvas,
    commands::{self, edit},
    engine::model::{Element, ShapeElement, ShapeKind, TextProps},
    store::EngineState,
};
use serde_json::{from_value, json};
use std::{sync::Mutex, time::Instant};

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
        let shared = Mutex::new(state);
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
        let mut state = shared.into_inner().unwrap();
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
            render::content_extent(&render::render_page(page, &state.fonts), None)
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
