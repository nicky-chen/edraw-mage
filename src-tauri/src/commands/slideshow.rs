//! 「视图 → 幻灯片 → 自定义幻灯片」的命令：`slideshow_list`（读方案）/ `slideshow_save`（新建或
//! 改一套方案）/ `slideshow_remove`（删一套方案）。
//!
//! 方案是文档级设置：不经 `commit_change`、不进撤销栈，改了直接落库。顺序是「先在副本上改、
//! 再写库、最后才换内存里的列表」——校验不过或写库失败时，内存与库都是原样，不留半成品。
//! 方案随场景一起下发（`SceneDto::slideshows`）；`slideshow_list` 是给只要方案列表的调用方
//! （联调冒烟、调试）留的只读入口，演示本身不动文档。
//!
//! `handle_*` 是与传输层无关的处理函数（只拿 `EngineState`）；`#[tauri::command]`
//! 只负责取状态锁后转调，浏览器联调桥调用的是同一批 `handle_*`。

use tauri::State;

use crate::commands::scene_snapshot;
use crate::engine::dto::{
    SceneDto, SlideshowRemoveRequest, SlideshowSaveRequest, SlideshowSummary,
};
use crate::engine::slideshow;
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

fn no_document() -> AppError {
    AppError::NotFound("尚未打开文档".to_string())
}

/// 当前文档的全部方案（名字 + 此刻要播放的页面下标），按保存先后。
pub fn handle_slideshow_list(state: &EngineState) -> AppResult<Vec<SlideshowSummary>> {
    let editor = state.editor.as_ref().ok_or_else(no_document)?;
    Ok(slideshow::summaries(&editor.doc, &editor.slideshows))
}

/// 新建或改一套方案，落库后返回带最新方案列表的场景。
pub fn handle_slideshow_save(
    state: &mut EngineState,
    req: SlideshowSaveRequest,
) -> AppResult<SceneDto> {
    let editor = state.editor.as_mut().ok_or_else(no_document)?;
    // 只读查看：方案是文档级设置，这次查看里不改
    if editor.read_only {
        return scene_snapshot(state, req.zoom);
    }
    let mut next = editor.slideshows.clone();
    slideshow::save_with_regions(
        &mut next,
        req.id.as_deref(),
        &req.name,
        &editor.doc,
        &req.pages,
        req.regions,
    )?;
    state.db.save_slideshows(&editor.doc.id, &next)?;
    editor.slideshows = next;
    scene_snapshot(state, req.zoom)
}

/// 删一套方案，落库后返回带最新方案列表的场景。
pub fn handle_slideshow_remove(
    state: &mut EngineState,
    req: SlideshowRemoveRequest,
) -> AppResult<SceneDto> {
    let editor = state.editor.as_mut().ok_or_else(no_document)?;
    if editor.read_only {
        return scene_snapshot(state, req.zoom);
    }
    let mut next = editor.slideshows.clone();
    slideshow::remove(&mut next, &req.id)?;
    state.db.save_slideshows(&editor.doc.id, &next)?;
    editor.slideshows = next;
    scene_snapshot(state, req.zoom)
}

#[tauri::command]
pub fn slideshow_list(state: State<'_, SharedState>) -> AppResult<Vec<SlideshowSummary>> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_slideshow_list(&guard)
}

#[tauri::command]
pub fn slideshow_save(
    state: State<'_, SharedState>,
    req: SlideshowSaveRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_slideshow_save(&mut guard, req)
}

#[tauri::command]
pub fn slideshow_remove(
    state: State<'_, SharedState>,
    req: SlideshowRemoveRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_slideshow_remove(&mut guard, req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::arrange::handle_page;
    use crate::commands::doc::{
        handle_doc_new, handle_doc_open, handle_doc_restore, handle_scene_get, new_editor,
    };
    use crate::commands::edit::handle_undo;
    use crate::engine::dto::{
        DocOpenRequest, NewDocRequest, PageAction, PageRequest, SceneRequest,
    };

    fn new_doc(state: &mut EngineState, title: &str) -> SceneDto {
        handle_doc_new(
            state,
            NewDocRequest {
                template: None,
                title: Some(title.to_string()),
            },
        )
        .expect("new doc")
    }

    fn page(state: &mut EngineState, action: PageAction) -> SceneDto {
        handle_page(state, PageRequest { action, zoom: 1.0 }).expect("page action")
    }

    fn request(id: Option<&str>, name: &str, pages: &[u32]) -> SlideshowSaveRequest {
        SlideshowSaveRequest {
            regions: None,
            id: id.map(str::to_string),
            name: name.to_string(),
            pages: pages.to_vec(),
            zoom: 1.0,
        }
    }

    fn save(state: &mut EngineState, id: Option<&str>, name: &str, pages: &[u32]) -> SceneDto {
        handle_slideshow_save(state, request(id, name, pages)).expect("save plan")
    }

    fn remove(state: &mut EngineState, id: &str) -> SceneDto {
        handle_slideshow_remove(
            state,
            SlideshowRemoveRequest {
                id: id.to_string(),
                zoom: 1.0,
            },
        )
        .expect("remove plan")
    }

    /// 三页的文档（页面「页面-1 / 2 / 3」，当前停在最后一页）。
    fn three_pages(state: &mut EngineState) {
        new_doc(state, "文档");
        page(state, PageAction::Add);
        page(state, PageAction::Add);
    }

    type Shape = Vec<(String, Vec<u32>)>;

    /// 每套方案的（名字，页面下标），断言顺序与内容用。
    fn shape(plans: &[SlideshowSummary]) -> Shape {
        plans
            .iter()
            .map(|plan| (plan.name.clone(), plan.pages.clone()))
            .collect()
    }

    /// 期望值：`[("名字", &[下标…]), …]`。
    fn want(list: &[(&str, &[u32])]) -> Shape {
        list.iter()
            .map(|(name, pages)| (name.to_string(), pages.to_vec()))
            .collect()
    }

    fn listed(state: &EngineState) -> Shape {
        shape(&handle_slideshow_list(state).expect("list"))
    }

    #[test]
    fn a_new_document_has_no_plans() {
        let mut state = EngineState::in_memory();
        new_doc(&mut state, "新文档");
        assert_eq!(listed(&state), want(&[]));
        assert!(handle_scene_get(&state, SceneRequest { zoom: 1.0 })
            .expect("scene")
            .slideshows
            .is_empty());
    }

    #[test]
    fn plans_are_saved_listed_renamed_reordered_and_removed() {
        let mut state = EngineState::in_memory();
        three_pages(&mut state);

        let scene = save(&mut state, None, " 第一套 ", &[0, 1]);
        let first = scene.slideshows[0].id.clone();
        assert_eq!(
            shape(&scene.slideshows),
            want(&[("第一套", &[0, 1])]),
            "名字去掉首尾空白"
        );
        // 内存里的那份记的是页面 id（不是下标）
        let stored = state.editor.as_ref().expect("editor").slideshows.clone();
        assert_eq!(stored.len(), 1);
        assert_eq!(
            (stored[0].id.as_str(), stored[0].name.as_str()),
            (first.as_str(), "第一套")
        );
        let page_ids: Vec<String> = state
            .editor
            .as_ref()
            .expect("editor")
            .doc
            .pages
            .iter()
            .take(2)
            .map(|page| page.id.clone())
            .collect();
        assert_eq!(stored[0].pages, page_ids);

        let second = save(&mut state, None, "第二套", &[2]).slideshows[1]
            .id
            .clone();
        assert_ne!(first, second);
        assert_eq!(
            listed(&state),
            want(&[("第一套", &[0, 1]), ("第二套", &[2])]),
            "新方案排在后面；slideshow_list 与场景下发的是同一份"
        );

        // 重命名：还是那一套，只换名字
        let scene = save(&mut state, Some(&first), "汇报", &[0, 1]);
        assert_eq!(scene.slideshows.len(), 2);
        assert_eq!(scene.slideshows[0].id, first);
        // 改顺序：同一页可以重复
        let scene = save(&mut state, Some(&second), "第二套", &[2, 0, 2]);
        assert_eq!(
            shape(&scene.slideshows),
            want(&[("汇报", &[0, 1]), ("第二套", &[2, 0, 2])])
        );
        // 场景里带的也是这一份
        assert_eq!(
            shape(
                &handle_scene_get(&state, SceneRequest { zoom: 1.0 })
                    .expect("scene")
                    .slideshows
            ),
            shape(&scene.slideshows)
        );

        let scene = remove(&mut state, &first);
        assert_eq!(shape(&scene.slideshows), want(&[("第二套", &[2, 0, 2])]));
        assert_eq!(listed(&state), want(&[("第二套", &[2, 0, 2])]));
    }

    #[test]
    fn invalid_requests_are_rejected_and_change_nothing() {
        let mut state = EngineState::in_memory();
        three_pages(&mut state);
        let id = save(&mut state, None, "方案", &[0]).slideshows[0]
            .id
            .clone();
        let before = handle_slideshow_list(&state).expect("list");

        for (what, req, code) in [
            ("名字是空白", request(Some(&id), "", &[0]), "invalid_input"),
            ("名字全是空格", request(None, "   ", &[0]), "invalid_input"),
            (
                "一页都没选",
                request(Some(&id), "空的", &[]),
                "invalid_input",
            ),
            (
                "下标越界",
                request(Some(&id), "越界", &[0, 3]),
                "invalid_input",
            ),
            (
                "要改的方案不存在",
                request(Some("ghost"), "幽灵", &[0]),
                "not_found",
            ),
        ] {
            let err = handle_slideshow_save(&mut state, req).expect_err(what);
            assert_eq!(err.code(), code, "{what}");
            assert_eq!(
                handle_slideshow_list(&state).expect("list"),
                before,
                "{what}：列表不动"
            );
        }
        let err = handle_slideshow_remove(
            &mut state,
            SlideshowRemoveRequest {
                id: "ghost".to_string(),
                zoom: 1.0,
            },
        )
        .expect_err("删不存在的方案");
        assert_eq!(err.code(), "not_found");
        assert_eq!(handle_slideshow_list(&state).expect("list"), before);
    }

    #[test]
    fn plan_changes_are_not_undo_steps() {
        let mut state = EngineState::in_memory();
        three_pages(&mut state);
        let scene = save(&mut state, None, "方案", &[0]);
        let id = scene.slideshows[0].id.clone();
        // 加了两页：撤销栈里只有加页那两步
        assert!(scene.doc.can_undo);
        let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("undo");
        assert_eq!(undone.doc.page_count, 2, "撤销的是加页，不是存方案");
        assert_eq!(listed(&state), want(&[("方案", &[0])]), "撤销不动方案");

        let scene = remove(&mut state, &id);
        assert_eq!(scene.doc.page_count, 2, "删方案也不入撤销栈");
        assert!(!scene.doc.dirty, "方案走自己的落库路径，不把文档标成未保存");
        assert_eq!(listed(&state), want(&[]));
    }

    #[test]
    fn plans_follow_pages_through_delete_reorder_and_undo() {
        let mut state = EngineState::in_memory();
        three_pages(&mut state);
        let id = save(&mut state, None, "全程", &[0, 1, 2]).slideshows[0]
            .id
            .clone();

        // 删掉第 2 页：方案跳过它（按页面 id 认页，不是按下标）
        page(&mut state, PageAction::Delete { index: 1 });
        assert_eq!(listed(&state), want(&[("全程", &[0, 1])]));
        // 撤销删页：那一页自己回到方案里
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("undo");
        assert_eq!(listed(&state), want(&[("全程", &[0, 1, 2])]));
        // 把第 3 页挪到最前：方案跟着页面走
        page(&mut state, PageAction::Move { index: 2, to: 0 });
        assert_eq!(
            listed(&state),
            want(&[("全程", &[1, 2, 0])]),
            "原第 3 页现在是第 0 页"
        );
        // 复制第 0 页（原第 3 页）：副本插在源页后面、是新页面（新的 id），不在方案里——
        // 方案里的原第 1、2 页各往后挪一位
        page(&mut state, PageAction::Duplicate { index: 0 });
        let plans = handle_slideshow_list(&state).expect("list");
        assert_eq!(shape(&plans), want(&[("全程", &[2, 3, 0])]));
        assert_eq!(plans[0].id, id, "页面怎么动，方案的标识不变");
    }

    #[test]
    fn plans_require_an_open_document() {
        let state = EngineState::in_memory();
        assert_eq!(
            handle_slideshow_list(&state).expect_err("no doc").code(),
            "not_found"
        );
        let mut state = EngineState::in_memory();
        assert_eq!(
            handle_slideshow_save(&mut state, request(None, "方案", &[0]))
                .expect_err("no doc")
                .code(),
            "not_found"
        );
        assert_eq!(
            handle_slideshow_remove(
                &mut state,
                SlideshowRemoveRequest {
                    id: "x".to_string(),
                    zoom: 1.0
                }
            )
            .expect_err("no doc")
            .code(),
            "not_found"
        );
        assert!(state.editor.is_none());
    }

    #[test]
    fn a_rebuilt_session_reads_the_plans_back_from_the_database() {
        // 内存里的列表只是库里的行的映像：照库重新建一次会话，读回的是同一份
        let mut state = EngineState::in_memory();
        three_pages(&mut state);
        let scene = save(&mut state, None, "方案", &[1, 0]);
        let doc_id = scene.doc.id.clone();
        let doc = state.db.load_document(&doc_id).expect("load").expect("doc");
        let rebuilt = new_editor(&state, doc);
        assert_eq!(
            shape(&slideshow::summaries(&rebuilt.doc, &rebuilt.slideshows)),
            want(&[("方案", &[1, 0])])
        );
        // 新文档的会话没有方案（不会把别的文档的带过来）
        let blank = new_doc(&mut state, "另一份");
        assert!(blank.slideshows.is_empty());
    }

    #[test]
    fn plans_belong_to_their_document_and_survive_a_restart() {
        // 「重开应用」的现场：库落盘、引擎状态重建
        let path = std::env::temp_dir()
            .join(format!(
                "edraw-mage-slideshows-{}",
                uuid::Uuid::new_v4().simple()
            ))
            .join("data")
            .join(crate::database::DB_FILE_NAME);
        let open = || EngineState::new(crate::database::Database::open(&path).expect("file db"));
        let first_id;
        let second_id;
        {
            let mut state = open();
            first_id = new_doc(&mut state, "甲").doc.id;
            second_id = new_doc(&mut state, "乙").doc.id;
            let scene = save(&mut state, None, "乙的方案", &[0, 0]);
            let plan_id = scene.slideshows[0].id.clone();
            // 切到甲：它没有方案；再切回乙：方案还在，标识不变
            let back = handle_doc_open(
                &mut state,
                DocOpenRequest {
                    id: first_id.clone(),
                    zoom: 1.0,
                },
            )
            .expect("open first");
            assert!(back.scene.slideshows.is_empty());
            let again = handle_doc_open(
                &mut state,
                DocOpenRequest {
                    id: second_id.clone(),
                    zoom: 1.0,
                },
            )
            .expect("open second");
            assert_eq!(
                shape(&again.scene.slideshows),
                want(&[("乙的方案", &[0, 0])])
            );
            assert_eq!(again.scene.slideshows[0].id, plan_id);
        }
        // 重开：恢复的是最后打开的乙，方案跟着回来
        let mut state = open();
        let restored = handle_doc_restore(&mut state)
            .expect("restore")
            .expect("open doc");
        assert_eq!(restored.doc.id, second_id);
        assert_eq!(shape(&restored.slideshows), want(&[("乙的方案", &[0, 0])]));
        assert!(state
            .db
            .load_slideshows(&first_id)
            .expect("load")
            .is_empty());
        // Windows 不许删还开着的文件：先丢掉装着连接的状态，再清临时目录
        drop(state);
        std::fs::remove_dir_all(path.parent().and_then(|p| p.parent()).expect("root"))
            .expect("cleanup");
    }
}
