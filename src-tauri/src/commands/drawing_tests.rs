//! 第 6 批「手绘与演示」的命令级测试：笔迹平滑（设置开关）、手绘识别落图形 / 直线 / 箭头、
//! 橡皮擦的只读命中查询、油漆桶填面（封闭面 / 无面静默 / 一步撤销 / 只读保护）。
//! 这里只经 `handle_*` 处理函数走命令，与桌面 IPC、联调桥同一条路。

use super::doc::handle_doc_new;
use super::edit::{
    handle_bucket_fill, handle_element_insert, handle_eraser_hits, handle_gesture_begin,
    handle_gesture_end, handle_gesture_update, handle_undo,
};
use super::scene_snapshot;
use crate::engine::dto::{
    BucketFillRequest, EraserHitsRequest, GestureBeginRequest, GestureKind, GesturePoint,
    InsertShapeRequest, NewDocRequest, SceneRequest,
};
use crate::engine::geom::Point;
use crate::engine::history_kind::HistoryKind;
use crate::engine::model::{Element, Endpoint, ShapeKind};
use crate::error::AppError;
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

fn begin_freehand(state: &mut EngineState, start: Point, recognize: Option<bool>) {
    handle_gesture_begin(
        state,
        GestureBeginRequest {
            kind: GestureKind::Connect {
                start: Endpoint::Free { point: start },
                connector: None,
                plain: Some(true),
                avoid: None,
                freehand: Some(true),
            },
            x: start.x,
            y: start.y,
            zoom: 1.0,
            copy: None,
            recognize,
            spring: None,
        },
    )
    .expect("起笔");
}

fn point(x: f64, y: f64) -> GesturePoint {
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

/// 拖动笔迹：按顺序把每个点送成一帧手势。
fn drag(state: &mut EngineState, points: &[(f64, f64)]) {
    for &(x, y) in points {
        handle_gesture_update(state, point(x, y)).expect("手势帧");
    }
}

/// 沿折线画一整笔：起笔 → 逐点拖动 → 在最后一个点收笔。
fn draw(state: &mut EngineState, points: &[(f64, f64)], recognize: Option<bool>) {
    assert!(points.len() >= 2);
    begin_freehand(state, Point::new(points[0].0, points[0].1), recognize);
    drag(state, &points[1..points.len() - 1]);
    let last = points[points.len() - 1];
    handle_gesture_end(state, point(last.0, last.1)).expect("收笔");
}

/// 把一条折线加密成足够密的拖动点（相邻点间距 ≤ 6pt，保证每个点都留成采样点）。
fn densify(points: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut out = vec![points[0]];
    for pair in points.windows(2) {
        let (a, b) = (
            Point::new(pair[0].0, pair[0].1),
            Point::new(pair[1].0, pair[1].1),
        );
        let steps = (a.dist(b) / 5.0).ceil().max(1.0) as usize;
        for i in 1..=steps {
            let t = i as f64 / steps as f64;
            out.push((a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
        }
    }
    out
}

fn page(state: &EngineState) -> &crate::engine::model::Page {
    let editor = state.editor.as_ref().expect("编辑器");
    &editor.doc.pages[editor.doc.active_page]
}

fn freehand_samples(state: &EngineState) -> Vec<Point> {
    page(state)
        .elements
        .iter()
        .find_map(|element| match element {
            Element::Connector(connector) => Some(connector.samples.clone()),
            _ => None,
        })
        .expect("自由曲线连接线")
}

fn zigzag() -> Vec<(f64, f64)> {
    vec![
        (100.0, 100.0),
        (120.0, 112.0),
        (140.0, 88.0),
        (160.0, 112.0),
        (180.0, 88.0),
        (200.0, 100.0),
    ]
}

#[test]
fn freehand_smoothing_is_on_by_default_and_irons_out_the_jitter() {
    let mut rough = doc();
    rough.settings.freehand_smoothing = false;
    draw(&mut rough, &densify(&zigzag()), None);
    let unsmoothed = freehand_samples(&rough);

    let mut smooth = doc();
    assert!(smooth.settings.freehand_smoothing, "默认开着");
    draw(&mut smooth, &densify(&zigzag()), None);
    let smoothed = freehand_samples(&smooth);

    assert_eq!(smoothed.len(), unsmoothed.len(), "采样点个数不变");
    let deviation = |samples: &[Point]| {
        samples
            .iter()
            .map(|p| (p.y - 100.0).abs())
            .fold(0.0, f64::max)
    };
    assert!(deviation(&unsmoothed) > 8.0, "没平滑的锯齿保持原样");
    assert!(
        deviation(&smoothed) < deviation(&unsmoothed) - 1.0,
        "平滑后抖幅变小：{:?} → {:?}",
        deviation(&unsmoothed),
        deviation(&smoothed)
    );
    // 端点不漂：连接线两头的自由端点还是起笔 / 收笔的位置
    for state in [&rough, &smooth] {
        let connector = page(state)
            .elements
            .iter()
            .find_map(|element| match element {
                Element::Connector(connector) => Some(connector),
                _ => None,
            })
            .expect("连接线");
        let Endpoint::Free { point: start } = connector.start else {
            panic!("起点是自由点");
        };
        assert!((start.x - 100.0).abs() < 1e-6 && (start.y - 100.0).abs() < 1e-6);
    }
}

fn circle_points(cx: f64, cy: f64, r: f64) -> Vec<(f64, f64)> {
    // 画一圈再收回起点附近（首尾闭合）
    (0..=40)
        .map(|i| {
            let angle = std::f64::consts::TAU * (i % 40) as f64 / 40.0;
            (cx + r * angle.cos(), cy + r * angle.sin())
        })
        .collect()
}

#[test]
fn a_sketched_circle_lands_as_an_ellipse_shape_in_one_undo_step_and_the_stroke_style_comes_along() {
    let mut state = doc();
    draw(&mut state, &circle_points(300.0, 200.0, 80.0), Some(true));
    let elements = &page(&state).elements;
    assert_eq!(elements.len(), 1, "曲线换成了一个图形");
    let Element::Shape(shape) = &elements[0] else {
        panic!("落成图形：{elements:?}");
    };
    assert_eq!(shape.shape, ShapeKind::Ellipse);
    assert!(shape.stencil.is_none() && shape.outline.is_none());
    assert!((shape.base.x - 220.0).abs() < 6.0, "位置 {:?}", shape.base);
    assert!(
        (shape.base.width - 160.0).abs() < 12.0,
        "宽 {:?}",
        shape.base.width
    );
    assert!((shape.base.height - 160.0).abs() < 12.0);
    // 线型带过去：颜色与线宽照自由曲线的默认线型，不填充
    assert_eq!(
        shape.style.stroke.width,
        crate::engine::model::LineStyle::default().width
    );
    assert_eq!(
        shape.style.stroke.color,
        crate::engine::model::LineStyle::default().color
    );
    assert_eq!(shape.style.fill.kind, crate::engine::model::FillKind::None);
    // 一步撤销：种类 Insert，数量 1；撤销后页面回到空白
    let scene = scene_snapshot(&state, 1.0).expect("场景");
    let history = scene.history.expect("历史摘要");
    assert_eq!(history.undo.len(), 1);
    assert_eq!(history.undo[0].kind, HistoryKind::Insert);
    assert_eq!(history.undo[0].count, 1);
    assert_eq!(scene.selection.expect("选中新图形").ids.len(), 1);
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert!(undone.items.is_empty(), "撤销后没有元素");
}

#[test]
fn a_sketched_straight_stroke_becomes_a_straight_connector_and_an_arrow_gets_an_arrowhead() {
    let mut state = doc();
    let line: Vec<(f64, f64)> = (0..=20).map(|i| (60.0 + i as f64 * 10.0, 80.0)).collect();
    draw(&mut state, &line, Some(true));
    let connector = page(&state)
        .elements
        .iter()
        .find_map(|element| match element {
            Element::Connector(connector) => Some(connector),
            _ => None,
        })
        .expect("连接线");
    assert_eq!(
        connector.connector,
        crate::engine::model::ConnectorKind::Straight
    );
    assert!(connector.samples.is_empty(), "拉直后不带采样点");
    assert_eq!(
        connector.style.end_arrow,
        crate::engine::model::Arrowhead::None,
        "直线两头都没箭头"
    );
    handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");

    // 箭头：主干加末端往回收的两条倒刺
    let mut arrow: Vec<(f64, f64)> = (0..=20).map(|i| (60.0 + i as f64 * 10.0, 200.0)).collect();
    arrow.push((240.0, 172.0));
    arrow.push((260.0, 200.0));
    arrow.push((240.0, 228.0));
    draw(&mut state, &densify(&arrow), Some(true));
    let connector = page(&state)
        .elements
        .iter()
        .find_map(|element| match element {
            Element::Connector(connector) => Some(connector),
            _ => None,
        })
        .expect("连接线");
    assert_eq!(
        connector.connector,
        crate::engine::model::ConnectorKind::Straight
    );
    assert_ne!(
        connector.style.end_arrow,
        crate::engine::model::Arrowhead::None,
        "箭头带终点箭头"
    );
    let Endpoint::Free { point: end } = connector.end else {
        panic!("终点自由");
    };
    assert!(
        (end.x - 260.0).abs() < 5.0 && (end.y - 200.0).abs() < 5.0,
        "箭尖在 ({}, {})",
        end.x,
        end.y
    );
}

#[test]
fn an_unrecognizable_stroke_or_one_without_the_switch_stays_a_freehand_curve() {
    let mut state = doc();
    // 锯齿线认不出来 → 照旧自由曲线
    draw(&mut state, &densify(&zigzag()), Some(true));
    let connector = page(&state)
        .elements
        .iter()
        .find_map(|element| match element {
            Element::Connector(connector) => Some(connector),
            _ => None,
        })
        .expect("连接线");
    assert_eq!(
        connector.connector,
        crate::engine::model::ConnectorKind::Freehand
    );
    assert!(!connector.samples.is_empty());
    handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");

    // 开关没开：圆圈也照旧曲线
    draw(&mut state, &circle_points(300.0, 200.0, 80.0), None);
    let connector = page(&state)
        .elements
        .iter()
        .find_map(|element| match element {
            Element::Connector(connector) => Some(connector),
            _ => None,
        })
        .expect("连接线");
    assert_eq!(
        connector.connector,
        crate::engine::model::ConnectorKind::Freehand
    );
}

#[test]
fn eraser_hits_is_read_only_and_skips_locked_or_protected_elements() {
    let mut state = doc();
    let id = rect(&mut state, 100.0, 100.0, 120.0, 80.0);
    let before = scene_snapshot(&state, 1.0).expect("场景");
    assert_eq!(
        before.history.as_ref().expect("历史").undo.len(),
        1,
        "只有插入那一步"
    );
    let path = vec![Point::new(60.0, 140.0), Point::new(260.0, 140.0)];
    let hits =
        handle_eraser_hits(&mut state, EraserHitsRequest { path: path.clone() }).expect("查询命中");
    assert_eq!(hits, vec![id.clone()]);
    let after = scene_snapshot(&state, 1.0).expect("场景");
    assert_eq!(after.items, before.items, "只读：文档没动");
    assert_eq!(after.history, before.history, "不入历史");
    assert_eq!(after.selection, before.selection, "不改选择");

    // 锁定的不算；受「删除」保护的也不算
    {
        let editor = state.editor.as_mut().expect("编辑器");
        let Element::Shape(shape) = &mut editor.doc.pages[0].elements[0] else {
            unreachable!()
        };
        shape.base.locked = true;
    }
    assert!(
        handle_eraser_hits(&mut state, EraserHitsRequest { path: path.clone() })
            .unwrap()
            .is_empty()
    );
    {
        let editor = state.editor.as_mut().expect("编辑器");
        let Element::Shape(shape) = &mut editor.doc.pages[0].elements[0] else {
            unreachable!()
        };
        shape.base.locked = false;
        shape.base.protection.delete = true;
    }
    assert!(handle_eraser_hits(&mut state, EraserHitsRequest { path })
        .unwrap()
        .is_empty());
}

#[test]
fn bucket_fill_lands_a_polygon_shape_in_one_step_and_is_silent_without_a_face() {
    let mut state = doc();
    let outline_id = rect(&mut state, 100.0, 100.0, 200.0, 120.0);
    let filled = handle_bucket_fill(
        &mut state,
        BucketFillRequest {
            x: 200.0,
            y: 160.0,
            fill: "#ff8800".to_string(),
            zoom: 1.0,
        },
    )
    .expect("填面");
    assert_eq!(filled.items.len(), 2, "多出多边形图形");
    let shape = page(&state)
        .elements
        .iter()
        .find_map(|element| match element {
            Element::Shape(shape) if shape.base.id != outline_id => Some(shape),
            _ => None,
        })
        .expect("多边形图形");
    let outline = shape.outline.as_deref().expect("带点集的单位框路径");
    assert!(
        outline.starts_with('M') && outline.ends_with('Z'),
        "{outline}"
    );
    assert_eq!(shape.style.fill.kind, crate::engine::model::FillKind::Solid);
    assert_eq!(shape.style.fill.color.as_deref(), Some("#ff8800"));
    assert_eq!(shape.style.stroke.width, 0.0, "无描边");
    assert!((shape.base.x - 100.0).abs() < 0.01 && (shape.base.y - 100.0).abs() < 0.01);
    assert!((shape.base.width - 200.0).abs() < 0.01);
    assert!((shape.base.height - 120.0).abs() < 0.01);
    let history = filled.history.expect("历史摘要");
    assert_eq!(history.undo.len(), 2);
    assert_eq!(history.undo[0].kind, HistoryKind::Insert);
    assert_eq!(history.undo[0].count, 1);

    // 面外：静默，不动文档、不入历史
    let silent = handle_bucket_fill(
        &mut state,
        BucketFillRequest {
            x: 900.0,
            y: 900.0,
            fill: "#ff8800".to_string(),
            zoom: 1.0,
        },
    )
    .expect("无面不报错");
    assert_eq!(silent.items.len(), 2);
    assert_eq!(silent.history.expect("历史").undo.len(), 2);

    // 一步撤销回到填面之前
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(undone.items.len(), 1);
    assert_eq!(undone.items[0].id, outline_id);

    // 非法颜色报错
    let error = handle_bucket_fill(
        &mut state,
        BucketFillRequest {
            x: 200.0,
            y: 160.0,
            fill: "oops".to_string(),
            zoom: 1.0,
        },
    )
    .expect_err("非法颜色");
    assert!(matches!(error, AppError::InvalidInput(_)), "{error:?}");
}

#[test]
fn bucket_fill_and_eraser_do_not_change_the_document_in_read_only_mode() {
    let mut state = doc();
    let id = rect(&mut state, 100.0, 100.0, 200.0, 120.0);
    state.editor.as_mut().expect("编辑器").read_only = true;
    let filled = handle_bucket_fill(
        &mut state,
        BucketFillRequest {
            x: 200.0,
            y: 160.0,
            fill: "#ff8800".to_string(),
            zoom: 1.0,
        },
    )
    .expect("只读下不报错");
    assert_eq!(filled.items.len(), 1, "只读不落图形");
    assert_eq!(filled.selection.expect("选中").ids, vec![id.clone()]);
    assert_eq!(filled.history.expect("历史").undo.len(), 1);
    // 橡皮擦命中查询照常（只读），不改文档
    let hits = handle_eraser_hits(
        &mut state,
        EraserHitsRequest {
            path: vec![Point::new(60.0, 140.0), Point::new(260.0, 140.0)],
        },
    )
    .expect("查询命中");
    assert_eq!(hits, vec![id]);
}
