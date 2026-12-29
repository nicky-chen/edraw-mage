//! 第 7 批「文档管理」的命令级测试：页面分节的增 / 改名 / 移动 / 删除与一步撤销、复制文档重编号
//! 分节 id、文档标签的整理与往返、只读缩略图（有 / 没有打开的编辑器）、便签簿存取与贴入、
//! 「仅本视图隐藏」图层只影响编辑画布（拾取 / 内容范围 / 撤销重做后仍在，导出与放映照文档显隐）。

use super::arrange::{
    handle_page, handle_scratch_add, handle_scratch_list, handle_scratch_put, handle_scratch_remove,
};
use super::doc::{
    handle_doc_list, handle_doc_new, handle_doc_set_tags, handle_doc_thumbnail, handle_pages_render,
};
use super::edit::{
    handle_element_delete, handle_element_insert, handle_redo, handle_scene_hit,
    handle_selection_set, handle_undo,
};
use super::export::handle_export_svg;
use super::layers::{handle_layer_add, handle_layer_set};
use super::scene_snapshot;
use crate::engine::dto::{
    DeleteRequest, DocSetTagsRequest, DocThumbnailRequest, DocumentMeta, InsertShapeRequest,
    LayerAddRequest, LayerSetRequest, NewDocRequest, PageAction, PageRequest, PickRequest,
    SceneRequest, ScratchAddRequest, ScratchPutRequest, ScratchRemoveRequest, SelectionSetRequest,
};
use crate::engine::model::{Document, DocumentSection, Element, Page, PageSize, ShapeKind};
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

fn page(state: &mut EngineState, action: PageAction) -> crate::engine::dto::SceneDto {
    handle_page(state, PageRequest { action, zoom: 1.0 }).expect("页面操作")
}

#[test]
fn section_actions_are_single_undo_steps_and_keep_the_active_page() {
    let mut state = doc();
    page(&mut state, PageAction::Add);
    page(&mut state, PageAction::Add);
    let scene = page(&mut state, PageAction::Switch { index: 0 });
    assert_eq!(scene.pages.len(), 3);
    let page_ids: Vec<String> = scene.pages.iter().map(|p| p.id.clone()).collect();

    // 新建分节：从第 2 页起（这里覆盖后两页）归入新节
    let scene = page(
        &mut state,
        PageAction::NewSection {
            index: 1,
            name: "后半".to_string(),
        },
    );
    assert_eq!(scene.sections.len(), 1);
    assert_eq!(scene.sections[0].name, "后半");
    let section_id = scene.sections[0].id.clone();
    assert_eq!(scene.pages[0].section_id, None);
    assert_eq!(
        scene.pages[1].section_id.as_deref(),
        Some(section_id.as_str())
    );
    assert_eq!(
        scene.pages[2].section_id.as_deref(),
        Some(section_id.as_str())
    );
    let history = scene.history.clone().expect("历史");
    assert_eq!(
        history.undo[0].kind,
        crate::engine::history_kind::HistoryKind::SectionAdd
    );
    assert_eq!(history.undo[0].count, 0);

    // 重命名分节：页面上什么都没变也算一步
    let before_depth = history.undo.len();
    let scene = page(
        &mut state,
        PageAction::RenameSection {
            section: section_id.clone(),
            name: "新名字".to_string(),
        },
    );
    assert_eq!(scene.sections[0].name, "新名字");
    assert_eq!(
        scene.history.clone().expect("历史").undo.len(),
        before_depth + 1
    );
    assert_eq!(
        scene.history.clone().expect("历史").undo[0].kind,
        crate::engine::history_kind::HistoryKind::SectionRename
    );
    // 撤销回到旧名，再重做回新名
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(undone.sections[0].name, "后半");
    let redone = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
    assert_eq!(redone.sections[0].name, "新名字");

    // 把第 1 页（未分节）移进这一节：落到节里（最终位置 1），仍停在第 1 页
    let scene = page(
        &mut state,
        PageAction::MoveToSection {
            index: 0,
            section: Some(section_id.clone()),
            to: Some(1),
        },
    );
    let order: Vec<&str> = scene.pages.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(
        order,
        vec![
            page_ids[1].as_str(),
            page_ids[0].as_str(),
            page_ids[2].as_str()
        ]
    );
    assert!(scene
        .pages
        .iter()
        .all(|p| p.section_id.as_deref() == Some(section_id.as_str())));
    assert_eq!(
        scene.history.clone().expect("历史").undo[0].kind,
        crate::engine::history_kind::HistoryKind::SectionAssign
    );
    // 撤销把页面顺序与归属一起还原（当前仍按页面 id 认在第 1 页？页面顺序还原后 active 跟着）
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    let order: Vec<&str> = undone.pages.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(
        order,
        vec![
            page_ids[0].as_str(),
            page_ids[1].as_str(),
            page_ids[2].as_str()
        ]
    );
    assert_eq!(undone.pages[0].section_id, None);

    // 移出分节：先移出一页，节还在；再把最后一页移出，空节一起删掉
    let scene = page(
        &mut state,
        PageAction::MoveToSection {
            index: 1,
            section: None,
            to: None,
        },
    );
    assert_eq!(scene.sections.len(), 1, "节里还有一页，保留");
    assert_eq!(scene.pages[1].section_id, None);
    let scene = page(
        &mut state,
        PageAction::MoveToSection {
            index: 2,
            section: None,
            to: None,
        },
    );
    assert!(scene.sections.is_empty(), "最后一页也移走后空节被去掉");
    assert_eq!(scene.pages[2].section_id, None);
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(undone.sections.len(), 1);
    assert_eq!(
        undone.pages[2].section_id.as_deref(),
        Some(section_id.as_str())
    );
}

#[test]
fn moving_a_page_across_a_section_boundary_takes_it_into_the_neighbouring_section() {
    use crate::engine::dto::SceneDto;
    use crate::engine::history_kind::HistoryKind;
    // 页面顺序 + 各页归属，一起比
    let shape = |scene: &SceneDto| {
        (
            scene.pages.iter().map(|p| p.id.clone()).collect::<Vec<_>>(),
            scene
                .pages
                .iter()
                .map(|p| p.section_id.clone())
                .collect::<Vec<_>>(),
        )
    };
    // 同一节的页面必须连成一段（否则节头会重复出现）
    let contiguous = |scene: &SceneDto| {
        for (index, page) in scene.pages.iter().enumerate() {
            let Some(section) = &page.section_id else {
                continue;
            };
            let same = |i: usize| scene.pages[i].section_id.as_ref() == Some(section);
            assert!(
                (index == 0 || same(index - 1))
                    || (index + 1 < scene.pages.len() && same(index + 1)),
                "节 {section} 的页面不连续：{:?}",
                scene
                    .pages
                    .iter()
                    .map(|p| p.section_id.clone())
                    .collect::<Vec<_>>()
            );
        }
    };

    let mut state = doc();
    for _ in 0..3 {
        page(&mut state, PageAction::Add);
    }
    // 后两页归入一节：[p0 ·, p1 ·, p2 S, p3 S]
    let scene = page(
        &mut state,
        PageAction::NewSection {
            index: 2,
            name: "尾节".to_string(),
        },
    );
    let section = scene.sections[0].id.clone();
    let ids: Vec<String> = scene.pages.iter().map(|p| p.id.clone()).collect();
    let some = || Some(section.clone());
    assert_eq!(
        shape(&scene),
        (
            vec![
                ids[0].clone(),
                ids[1].clone(),
                ids[2].clone(),
                ids[3].clone()
            ],
            vec![None, None, some(), some()]
        )
    );
    let depth = scene.history.as_ref().expect("历史").undo.len();

    // 右移越过节边界：落点的邻页在节里，页面跟着归进那一节
    let scene = page(&mut state, PageAction::Move { index: 1, to: 2 });
    assert_eq!(
        shape(&scene),
        (
            vec![
                ids[0].clone(),
                ids[2].clone(),
                ids[1].clone(),
                ids[3].clone()
            ],
            vec![None, some(), some(), some()]
        )
    );
    contiguous(&scene);
    // 一步撤销、种类是移动页面（不是「移到分节」）；撤销把顺序与归属一起还原，重做再回去
    let history = scene.history.clone().expect("历史");
    assert_eq!(history.undo.len(), depth + 1, "一步");
    assert_eq!(history.undo[0].kind, HistoryKind::PageMove);
    assert_eq!(history.undo[0].count, 0);
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(
        shape(&undone),
        (
            vec![
                ids[0].clone(),
                ids[1].clone(),
                ids[2].clone(),
                ids[3].clone()
            ],
            vec![None, None, some(), some()]
        )
    );
    let redone = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
    assert_eq!(shape(&redone).1, vec![None, some(), some(), some()]);
    // 落库的也是归属改过之后的样子
    let stored = state
        .db
        .load_document(&scene.doc.id)
        .expect("读库")
        .expect("文档在库里");
    assert_eq!(
        stored
            .pages
            .iter()
            .map(|p| p.section_id.clone())
            .collect::<Vec<_>>(),
        vec![None, some(), some(), some()]
    );

    // 左移进未分节区：节头那页归出去、归属变 None，节里还有页所以节还在
    let scene = page(&mut state, PageAction::Move { index: 1, to: 0 });
    assert_eq!(
        shape(&scene),
        (
            vec![
                ids[2].clone(),
                ids[0].clone(),
                ids[1].clone(),
                ids[3].clone()
            ],
            vec![None, None, some(), some()]
        )
    );
    assert_eq!(scene.sections.len(), 1, "节里还有两页，保留");
    assert_eq!(
        scene.history.as_ref().expect("历史").undo[0].kind,
        HistoryKind::PageMove
    );
    contiguous(&scene);
    // 同节里挪动照旧只换位置、也是「移动页面」
    let depth = scene.history.as_ref().expect("历史").undo.len();
    let scene = page(&mut state, PageAction::Move { index: 3, to: 2 });
    assert_eq!(
        shape(&scene),
        (
            vec![
                ids[2].clone(),
                ids[0].clone(),
                ids[3].clone(),
                ids[1].clone()
            ],
            vec![None, None, some(), some()]
        )
    );
    assert_eq!(scene.history.as_ref().expect("历史").undo.len(), depth + 1);
    assert_eq!(
        scene.history.as_ref().expect("历史").undo[0].kind,
        HistoryKind::PageMove
    );
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(
        shape(&undone),
        (
            vec![
                ids[2].clone(),
                ids[0].clone(),
                ids[1].clone(),
                ids[3].clone()
            ],
            vec![None, None, some(), some()]
        )
    );

    // 只有一页的节：把它左移出去，节空了就一并去掉；撤销把节和归属一起还原
    let mut state = doc();
    page(&mut state, PageAction::Add);
    let scene = page(
        &mut state,
        PageAction::NewSection {
            index: 1,
            name: "独节".to_string(),
        },
    );
    let section = scene.sections[0].id.clone();
    let ids: Vec<String> = scene.pages.iter().map(|p| p.id.clone()).collect();
    let scene = page(&mut state, PageAction::Move { index: 1, to: 0 });
    assert!(scene.sections.is_empty(), "空节被裁掉");
    assert_eq!(
        shape(&scene),
        (vec![ids[1].clone(), ids[0].clone()], vec![None, None])
    );
    assert_eq!(
        scene.history.as_ref().expect("历史").undo[0].kind,
        HistoryKind::PageMove
    );
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(undone.sections.len(), 1);
    assert_eq!(undone.sections[0].id, section);
    assert_eq!(
        shape(&undone),
        (
            vec![ids[0].clone(), ids[1].clone()],
            vec![None, Some(section.clone())]
        )
    );
    let redone = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
    assert!(redone.sections.is_empty());
    assert_eq!(
        shape(&redone),
        (vec![ids[1].clone(), ids[0].clone()], vec![None, None])
    );
}

#[test]
fn deleting_or_duplicating_a_section_page_updates_sections_in_the_same_step() {
    let mut state = doc();
    page(&mut state, PageAction::Add);
    let scene = page(
        &mut state,
        PageAction::NewSection {
            index: 1,
            name: "尾节".to_string(),
        },
    );
    let section_id = scene.sections[0].id.clone();
    // 复制页 2 带着分节
    let scene = page(&mut state, PageAction::Duplicate { index: 1 });
    assert_eq!(scene.pages.len(), 3);
    assert_eq!(
        scene.pages[2].section_id.as_deref(),
        Some(section_id.as_str())
    );
    // 删掉尾节的两页（第一页删掉后还留着节，第二页删掉后空节一并去掉）
    let scene = page(&mut state, PageAction::Delete { index: 2 });
    assert_eq!(scene.sections.len(), 1, "节里还有页，保留");
    let scene = page(&mut state, PageAction::Delete { index: 1 });
    assert!(scene.sections.is_empty(), "最后一页删掉，空节一起走");
    assert_eq!(scene.pages.len(), 1);
    // 一步撤销：页面与分节一起回来
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(undone.pages.len(), 2);
    assert_eq!(undone.sections.len(), 1);
    assert_eq!(
        undone.pages[1].section_id.as_deref(),
        Some(section_id.as_str())
    );
}

#[test]
fn copying_a_document_reidentifies_section_ids_and_page_references() {
    let mut doc = Document::new("文档", PageSize::A4_LANDSCAPE);
    doc.pages.push(Page::new("页面-2", PageSize::A4_LANDSCAPE));
    doc.sections.push(DocumentSection {
        id: "sec-1".to_string(),
        name: "第一节".to_string(),
    });
    doc.pages[0].section_id = Some("sec-1".to_string());
    doc.pages[1].section_id = Some("missing".to_string());
    crate::engine::file_format::reidentify(&mut doc, &mut []);
    assert_eq!(doc.sections.len(), 1);
    assert_eq!(doc.sections[0].name, "第一节");
    let new_id = doc.sections[0].id.clone();
    assert_ne!(new_id, "sec-1");
    assert_eq!(doc.pages[0].section_id.as_deref(), Some(new_id.as_str()));
    assert_eq!(doc.pages[1].section_id, None, "指向已不存在的分节清掉");
}

#[test]
fn tags_are_normalized_and_round_trip_through_the_document_list() {
    let mut state = doc();
    let id = state.editor.as_ref().expect("编辑器").doc.id.clone();
    let list = handle_doc_set_tags(
        &mut state,
        DocSetTagsRequest {
            id: id.clone(),
            tags: vec![
                " 设计 ".to_string(),
                String::new(),
                "v2".to_string(),
                "设计".to_string(),
            ],
        },
    )
    .expect("设标签");
    let meta: &DocumentMeta = &list[0];
    assert_eq!(meta.tags, vec!["设计".to_string(), "v2".to_string()]);
    assert_eq!(handle_doc_list(&state).expect("列表"), list);

    // 太长 / 控制字符 / 太多都报 invalid_input
    for bad in [
        vec!["x".repeat(41)],
        vec!["a\nb".to_string()],
        (0..33).map(|i| format!("t{i}")).collect::<Vec<_>>(),
    ] {
        let err = handle_doc_set_tags(
            &mut state,
            DocSetTagsRequest {
                id: id.clone(),
                tags: bad,
            },
        )
        .expect_err("非法标签");
        assert!(
            matches!(err, crate::error::AppError::InvalidInput(_)),
            "{err:?}"
        );
    }
    // 清空标签
    let list = handle_doc_set_tags(
        &mut state,
        DocSetTagsRequest {
            id: id.clone(),
            tags: vec![],
        },
    )
    .expect("清空");
    assert!(list[0].tags.is_empty());
    assert!(handle_doc_set_tags(
        &mut state,
        DocSetTagsRequest {
            id: "missing".to_string(),
            tags: vec!["a".to_string()],
        },
    )
    .is_err());
}

#[test]
fn doc_thumbnail_is_read_only_and_works_without_an_open_editor() {
    let mut state = doc();
    rect(&mut state, 100.0, 100.0, 80.0, 60.0);
    let before = scene_snapshot(&state, 1.0).expect("场景");
    let id = before.doc.id.clone();
    let preview =
        handle_doc_thumbnail(&state, DocThumbnailRequest { id: id.clone() }).expect("缩略图");
    assert_eq!(preview.id, before.page.id);
    assert!(!preview.items.is_empty());
    let after = scene_snapshot(&state, 1.0).expect("场景");
    assert_eq!(after.items, before.items, "只读：不换场景");
    assert_eq!(after.history, before.history);
    assert_eq!(after.selection, before.selection);

    // 没有打开任何编辑器也能取（直接从库里读）
    let mut bare = EngineState::in_memory();
    let mut saved = Document::new("库里的", PageSize::A4_LANDSCAPE);
    saved.pages[0]
        .elements
        .push(Element::Shape(crate::engine::model::ShapeElement::new(
            10.0,
            10.0,
            60.0,
            40.0,
            ShapeKind::Rectangle,
        )));
    bare.db.insert_document(&saved, "blank").expect("入库");
    let preview = handle_doc_thumbnail(
        &bare,
        DocThumbnailRequest {
            id: saved.id.clone(),
        },
    )
    .expect("无编辑器缩略图");
    assert_eq!(preview.id, saved.pages[0].id);
    assert_eq!(preview.items.len(), 1);
    assert!(handle_doc_thumbnail(
        &bare,
        DocThumbnailRequest {
            id: "missing".to_string(),
        },
    )
    .is_err());
}

#[test]
fn scratchpad_saves_the_selection_and_pastes_into_the_page_as_one_step() {
    let mut state = doc();
    let original = rect(&mut state, 100.0, 100.0, 80.0, 60.0);
    assert!(handle_scratch_list(&mut state).expect("列表").is_empty());
    let history_before = scene_snapshot(&state, 1.0).expect("场景").history;
    let list =
        handle_scratch_add(&mut state, ScratchAddRequest { zoom: None }).expect("存进便签簿");
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].count, 1);
    let scratch_id = list[0].id.clone();
    // 存便签不动文档、不入历史
    let after_add = scene_snapshot(&state, 1.0).expect("场景");
    assert_eq!(after_add.items.len(), 1);
    assert_eq!(after_add.history, history_before);

    // 把便签贴到 (500, 300)：副本中心落在这个点，一步 Paste 撤销
    let scene = handle_scratch_put(
        &mut state,
        ScratchPutRequest {
            id: scratch_id.clone(),
            x: Some(500.0),
            y: Some(300.0),
            zoom: 1.0,
        },
    )
    .expect("贴便签");
    assert_eq!(scene.items.len(), 2);
    let pasted = scene
        .items
        .iter()
        .find(|item| item.id != original)
        .expect("副本");
    let cx = pasted.x + pasted.width / 2.0;
    let cy = pasted.y + pasted.height / 2.0;
    assert!(
        (cx - 500.0).abs() < 1.5 && (cy - 300.0).abs() < 1.5,
        "中心 ({cx}, {cy})"
    );
    let history = scene.history.clone().expect("历史");
    assert_eq!(
        history.undo[0].kind,
        crate::engine::history_kind::HistoryKind::Paste
    );
    assert_eq!(history.undo[0].count, 1);
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(undone.items.len(), 1);

    // 删掉便签后列表为空；再取报 not_found
    assert!(handle_scratch_remove(
        &mut state,
        ScratchRemoveRequest {
            id: scratch_id.clone()
        }
    )
    .expect("删便签")
    .is_empty());
    assert!(handle_scratch_put(
        &mut state,
        ScratchPutRequest {
            id: scratch_id.clone(),
            x: None,
            y: None,
            zoom: 1.0,
        },
    )
    .is_err());
    assert!(handle_scratch_remove(&mut state, ScratchRemoveRequest { id: scratch_id }).is_err());

    // 什么都没选：存便签报 invalid_input
    let scene = handle_selection_set(
        &mut state,
        SelectionSetRequest {
            ids: vec![],
            zoom: 1.0,
            nested: None,
        },
    )
    .expect("清选");
    assert!(scene.selection.is_none());
    let err =
        handle_scratch_add(&mut state, ScratchAddRequest { zoom: None }).expect_err("空选区不能存");
    assert!(
        matches!(err, crate::error::AppError::InvalidInput(_)),
        "{err:?}"
    );
}

fn scene_sections_first(state: &EngineState) -> Option<String> {
    state
        .editor
        .as_ref()
        .unwrap()
        .doc
        .sections
        .first()
        .map(|section| section.id.clone())
}

fn view_only(
    state: &mut EngineState,
    id: Option<&str>,
    hidden: bool,
) -> crate::engine::dto::SceneDto {
    handle_layer_set(
        state,
        LayerSetRequest {
            id: id.map(str::to_string),
            visible: None,
            locked: None,
            active: None,
            zoom: 1.0,
            printable: None,
            view_only: Some(hidden),
        },
    )
    .expect("仅本视图隐藏")
}

#[test]
fn view_only_hidden_layers_affect_only_the_editor_canvas_and_survive_undo() {
    let mut state = doc();
    let base = rect(&mut state, 100.0, 100.0, 60.0, 60.0);
    let layer_id = handle_layer_add(
        &mut state,
        LayerAddRequest {
            name: Some("视图层".to_string()),
            zoom: 1.0,
        },
    )
    .expect("新图层")
    .page
    .active_layer
    .expect("当前层");
    let hidden_shape = rect(&mut state, 300.0, 100.0, 60.0, 60.0);
    let scene = scene_snapshot(&state, 1.0).expect("场景");
    assert_eq!(scene.items.len(), 2);
    let depth = scene.history.clone().expect("历史").undo.len();
    let bounds_before = scene.content_bounds.expect("内容范围");
    assert!(bounds_before.max_x > 350.0);

    // 仅本视图隐藏这一层：编辑场景里它消失、选区里的成员被移除、内容范围缩小、历史不动
    let scene = view_only(&mut state, Some(&layer_id), true);
    assert_eq!(scene.items.len(), 1);
    assert_eq!(scene.items[0].id, base);
    assert!(scene.selection.is_none(), "藏起来的成员从选择集里出去");
    assert_eq!(
        scene.history.clone().expect("历史").undo.len(),
        depth,
        "不占撤销步"
    );
    let summary = scene
        .page
        .layers
        .iter()
        .find(|layer| layer.id.as_deref() == Some(layer_id.as_str()))
        .expect("图层摘要");
    assert!(summary.view_hidden);
    assert!(summary.visible, "文档级可见性没变");
    assert!(!scene.page.layers[0].view_hidden);
    assert!(scene.content_bounds.expect("内容范围").max_x < 200.0);
    // 点不到隐藏层里的图形；可见的还是能点中
    assert_eq!(
        handle_scene_hit(
            &mut state,
            PickRequest {
                x: 330.0,
                y: 130.0,
                zoom: 1.0,
                additive: false,
                nested: None,
                cycle_after: None,
            },
        )
        .expect("命中"),
        None
    );
    assert_eq!(
        handle_scene_hit(
            &mut state,
            PickRequest {
                x: 130.0,
                y: 130.0,
                zoom: 1.0,
                additive: false,
                nested: None,
                cycle_after: None,
            },
        )
        .expect("命中"),
        Some(base.clone())
    );
    // 隐藏层里的元素不能被直接选中
    assert!(handle_selection_set(
        &mut state,
        SelectionSetRequest {
            ids: vec![hidden_shape.clone()],
            zoom: 1.0,
            nested: None,
        },
    )
    .is_err());

    // 放映 / 打印 / 预览照文档的显隐（两份都在）
    assert_eq!(
        handle_pages_render(&state, false).expect("渲染")[0]
            .items
            .len(),
        2
    );
    // 导出照文档显隐：隐藏状态下导出的 SVG 与取消隐藏后导出的完全一样
    let hidden_svg = handle_export_svg(&state, Default::default()).expect("导出");
    // 期间删掉可见的图形再撤销 / 重做，隐藏状态不能被历史快照盖掉
    handle_selection_set(
        &mut state,
        SelectionSetRequest {
            ids: vec![base.clone()],
            zoom: 1.0,
            nested: None,
        },
    )
    .expect("选中可见的基础图形");
    let deleted = handle_element_delete(&mut state, DeleteRequest { zoom: 1.0 }).expect("删除");
    assert!(deleted.items.is_empty(), "可见的删了，藏着的本来就不画");
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(undone.items.len(), 1);
    assert_eq!(undone.items[0].id, base);
    assert!(undone
        .page
        .layers
        .iter()
        .any(|layer| layer.id.as_deref() == Some(layer_id.as_str()) && layer.view_hidden));
    let redone = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
    assert!(redone.items.is_empty());
    assert!(redone
        .page
        .layers
        .iter()
        .any(|layer| layer.id.as_deref() == Some(layer_id.as_str()) && layer.view_hidden));
    // 再撤销回来，页面回到隐藏时的内容
    handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销删除");

    // 取消隐藏：两份都回来、导出与隐藏状态逐字节一致
    let scene = view_only(&mut state, Some(&layer_id), false);
    assert_eq!(scene.items.len(), 2);
    assert!(scene.items.iter().any(|item| item.id == hidden_shape));
    let visible_svg = handle_export_svg(&state, Default::default()).expect("导出");
    assert_eq!(hidden_svg, visible_svg, "导出不看仅本视图隐藏");

    // 默认层也能仅本视图隐藏
    let scene = view_only(&mut state, None, true);
    assert_eq!(scene.items.len(), 1, "默认层藏起来后只剩图层里的图形");
    assert_eq!(scene.items[0].id, hidden_shape);
    assert!(scene.page.layers[0].view_hidden);
    let scene = view_only(&mut state, None, false);
    assert_eq!(scene.items.len(), 2);
}

#[test]
fn new_elements_skip_a_view_hidden_active_layer() {
    let mut state = doc();
    let layer_id = handle_layer_add(
        &mut state,
        LayerAddRequest {
            name: Some("视图层".to_string()),
            zoom: 1.0,
        },
    )
    .expect("新图层")
    .page
    .active_layer
    .expect("当前层");
    // 把当前层「仅本视图隐藏」后画一个图形：不能落进看不见的层里（画了没反应、撤销栈却多一步）
    view_only(&mut state, Some(&layer_id), true);
    let shape = rect(&mut state, 100.0, 100.0, 60.0, 60.0);
    let scene = scene_snapshot(&state, 1.0).expect("场景");
    assert!(
        scene.items.iter().any(|item| item.id == shape),
        "新图形看得见"
    );
    let layer_of = state
        .editor
        .as_ref()
        .unwrap()
        .doc
        .pages
        .iter()
        .flat_map(|page| &page.elements)
        .find(|e| e.base().id == shape)
        .and_then(|e| e.base().layer_id.clone());
    assert_ne!(layer_of, Some(layer_id.clone()));
}

#[test]
fn undoing_a_section_change_on_another_page_keeps_the_current_page() {
    let mut state = doc();
    page(&mut state, PageAction::Add);
    page(&mut state, PageAction::Add);
    assert_eq!(
        page(&mut state, PageAction::Switch { index: 2 })
            .doc
            .active_page,
        2
    );
    // 停在第 3 页，从前面的页建一个新节，再撤销：当前页不该被切走
    let scene = page(
        &mut state,
        PageAction::NewSection {
            index: 0,
            name: "头节".to_string(),
        },
    );
    assert_eq!(scene.sections.len(), 1);
    assert_eq!(scene.doc.active_page, 2);
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert!(undone.sections.is_empty());
    assert_eq!(undone.doc.active_page, 2, "撤销分节改动不切页");
    // 把第 1 页移出 / 移进分节同理
    page(
        &mut state,
        PageAction::NewSection {
            index: 0,
            name: "头节".to_string(),
        },
    );
    let section = scene_sections_first(&state);
    let scene = page(
        &mut state,
        PageAction::MoveToSection {
            index: 2,
            section,
            to: None,
        },
    );
    assert_eq!(scene.doc.active_page, 2, "命令执行时停在原页");
    let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
    assert_eq!(undone.doc.active_page, 2, "撤销移进分节不切页");
}

#[test]
fn scratch_notes_cannot_be_pasted_in_read_only_mode() {
    let mut state = doc();
    let original = rect(&mut state, 100.0, 100.0, 80.0, 60.0);
    let list =
        handle_scratch_add(&mut state, ScratchAddRequest { zoom: None }).expect("存进便签簿");
    let scratch_id = list[0].id.clone();
    state.editor.as_mut().unwrap().read_only = true;
    let scene = handle_scratch_put(
        &mut state,
        ScratchPutRequest {
            id: scratch_id,
            x: Some(500.0),
            y: Some(300.0),
            zoom: 1.0,
        },
    )
    .expect("贴便签");
    assert_eq!(scene.items.len(), 1, "只读下贴不进来");
    assert_eq!(scene.items[0].id, original);
    let editor = state.editor.as_ref().unwrap();
    assert!(editor.clipboard.is_empty(), "只读下连应用内剪贴板都不动");
    assert!(editor.selection.is_empty() || editor.selection == vec![original.clone()]);
}
