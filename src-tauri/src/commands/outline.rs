//! 大纲成图命令：`outline_parse`（解析 + 预览，不动文档）/ `outline_insert`（一步撤销：按文本更新
//! 一张代码生成的思维导图，或在页面空白处插一张新的）。大纲的解析在 `engine::outline_text`，
//! 排布走 Mermaid 的 mindmap 编译器，生成的图带着那份代码，之后还能这样按文本更新。
//!
//! `handle_*` 是与传输层无关的处理函数（只拿 `EngineState`）；`#[tauri::command]`
//! 只负责取状态锁后转调，浏览器联调桥调用的是同一批 `handle_*`。

use serde::{Deserialize, Serialize};
use tauri::State;
use ts_rs::TS;

use crate::commands::{
    active_page, commit_autosave, commit_change, editor_of_mut, mermaid::insert_diagram,
    scene_snapshot,
};
use crate::engine::dto::{PagePreview, SceneDto};
use crate::engine::geom::{Bounds, Point};
use crate::engine::mermaid::{self, MermaidIssue, MermaidStyle};
use crate::engine::outline_text::{self, OutlineIssue};
use crate::engine::placement;
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

/// `outline_parse` 入参：大纲文本；顶层有好几个条目时用 `root` 当中心主题（不给就报问题）。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/OutlineTextRequest.ts"
)]
pub struct OutlineTextRequest {
    pub text: String,
    #[serde(default)]
    #[ts(optional)]
    pub root: Option<String>,
}

/// `outline_insert` 入参：在 `OutlineTextRequest` 之外，`replace` 给了一张代码生成的思维导图的
/// 来源元素 id 时就地更新它（手工改过的样式照旧），不给就在页面空白处插一张新的。
/// `at` 是新图中心（页面坐标）：粘贴进来的大纲落在当前可视区，而不是每次都去页面中心。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/OutlineInsertRequest.ts"
)]
pub struct OutlineInsertRequest {
    pub text: String,
    #[serde(default)]
    #[ts(optional)]
    pub root: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub replace: Option<String>,
    pub zoom: f64,
    #[serde(default)]
    #[ts(optional)]
    pub at: Option<Point>,
}

/// `outline_parse` 返回：问题（行号 + 原因，与 Mermaid 同一种）、主题数与预览（有问题时没有）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/OutlineParseResult.ts"
)]
pub struct OutlineParseResult {
    pub issues: Vec<MermaidIssue>,
    /// 主题数（含中心）。
    pub topics: usize,
    pub preview: Option<PagePreview>,
}

/// 一份大纲编译出来的东西：代码（随图保存）、主题数与排好的元素。
struct Built {
    code: String,
    topics: usize,
    diagram: mermaid::MermaidDiagram,
}

fn compile(
    text: &str,
    root: Option<&str>,
    fonts: &dyn crate::engine::text::TextMeasurer,
    style: &MermaidStyle,
) -> Result<Built, OutlineIssue> {
    let topic = outline_text::parse(text, root)?;
    let code = outline_text::to_mermaid(&topic);
    let diagram = mermaid::build(&code, fonts, style);
    Ok(Built {
        code,
        topics: topic.count(),
        diagram,
    })
}

fn line_of(line: u32, message: &str) -> String {
    format!("第 {line} 行：{message}")
}

/// 解析大纲（不动文档、不需要打开文档）：有问题就报出来，没有就给出预览。
pub fn handle_outline_parse(
    state: &EngineState,
    req: OutlineTextRequest,
) -> AppResult<OutlineParseResult> {
    let style = MermaidStyle::from_settings(&state.settings);
    match compile(&req.text, req.root.as_deref(), &state.fonts, &style) {
        Err(issue) => Ok(OutlineParseResult {
            issues: vec![MermaidIssue {
                line: issue.line,
                message: issue.message,
            }],
            topics: 0,
            preview: None,
        }),
        Ok(built) => {
            let preview = (!built.diagram.elements.is_empty()).then(|| {
                super::mermaid::preview_of(
                    state,
                    &built.diagram.elements,
                    built.diagram.width,
                    built.diagram.height,
                )
            });
            Ok(OutlineParseResult {
                issues: built.diagram.issues,
                topics: built.topics,
                preview,
            })
        }
    }
}

/// 插入：`replace` 给了就按文本更新那张图（一步撤销），否则在页面中心附近找空位放一张新的，
/// 新元素处于选中态，一步撤销。大纲有问题就整张不插，报出第一条（带行号）。
pub fn handle_outline_insert(
    state: &mut EngineState,
    req: OutlineInsertRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let style = MermaidStyle::from_settings(&state.settings);
    let built = compile(&req.text, req.root.as_deref(), &state.fonts, &style)
        .map_err(|issue| AppError::InvalidInput(line_of(issue.line, &issue.message)))?;
    if let Some(issue) = built.diagram.issues.first() {
        return Err(AppError::InvalidInput(line_of(issue.line, &issue.message)));
    }
    if built.diagram.elements.is_empty() {
        return Err(AppError::InvalidInput("大纲里没有可绘制的内容".to_string()));
    }
    let mut elements = built.diagram.elements;
    mermaid::attach_source_with_keys(&mut elements, built.code, &built.diagram.keys);
    if let Some(owner) = req.replace {
        // 就地更新：这张图的所有成员都换掉（选择集按成员给，手上有别的选中也不碍事）
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        let members: Vec<String> = page
            .elements
            .iter()
            .filter(|e| e.base().mermaid.as_ref().is_some_and(|m| m.owner == owner))
            .map(|e| e.base().id.clone())
            .collect();
        if members.is_empty() {
            return Err(AppError::NotFound(format!(
                "要更新的图（{owner}）不在当前页上"
            )));
        }
        let (changes, ids) = mermaid::regenerate(&editor.doc, page, &members, &owner, &elements)
            .ok_or_else(|| {
                AppError::InvalidInput(
                    "这张图不完整、已受保护或存在外部关联，不能按文本更新；可以插入一张新图".into(),
                )
            })?;
        commit_change(editor, changes, None)?;
        editor.selection = ids;
        commit_autosave(state)?;
        return scene_snapshot(state, zoom);
    }
    // 给了落点（粘贴）：图的中心就放过去，与 Mermaid 粘贴同一口径
    if let Some(at) = req.at {
        return insert_diagram(state, &elements, Some(at), zoom);
    }
    // 新插一张：整图的矩形从页面中心起找空位（与图库点击插入同一套级联），再整体摆过去
    let page = active_page(editor_of_mut(state)?)?.clone();
    let wanted = Bounds::from_rect(
        page.size.width / 2.0 - built.diagram.width / 2.0,
        page.size.height / 2.0 - built.diagram.height / 2.0,
        built.diagram.width,
        built.diagram.height,
    );
    let (rect, _, _) = placement::place(&page, wanted, None);
    insert_diagram(state, &elements, Some(rect.center()), zoom)
}

#[tauri::command]
pub fn outline_parse(
    state: State<'_, SharedState>,
    req: OutlineTextRequest,
) -> AppResult<OutlineParseResult> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_outline_parse(&guard, req)
}

#[tauri::command]
pub fn outline_insert(
    state: State<'_, SharedState>,
    req: OutlineInsertRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_outline_insert(&mut guard, req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::{handle_selection_set, handle_undo};
    use crate::engine::dto::{NewDocRequest, SceneRequest, SelectionSetRequest};
    use crate::engine::render::RenderItemKind;

    const OUTLINE: &str = "项目计划\n  需求\n    调研\n    访谈\n  设计\n";
    const GROWN: &str = "项目计划\n  需求\n    调研\n      访谈\n  设计\n  开发\n";

    fn insert(state: &mut EngineState, text: &str, replace: Option<&str>) -> SceneDto {
        handle_outline_insert(
            state,
            OutlineInsertRequest {
                text: text.into(),
                root: None,
                replace: replace.map(str::to_string),
                zoom: 1.0,
                at: None,
            },
        )
        .expect("插入")
    }

    fn centers(scene: &SceneDto) -> Vec<(f64, f64)> {
        scene
            .items
            .iter()
            .filter(|item| item.kind == RenderItemKind::Shape)
            .map(|item| (item.x + item.width / 2.0, item.y + item.height / 2.0))
            .collect()
    }

    #[test]
    fn insert_at_puts_the_new_mindmap_around_the_given_point() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let at = |state: &mut EngineState, at: Option<Point>| {
            handle_outline_insert(
                state,
                OutlineInsertRequest {
                    text: OUTLINE.into(),
                    root: None,
                    replace: None,
                    zoom: 1.0,
                    at,
                },
            )
            .expect("插入")
        };
        // 不给落点：图在页面中心附近（默认页面 842×595）
        let home = at(&mut state, None);
        let ids = home.selection.as_ref().expect("新图选中").ids.clone();
        let (x, y) = bounds_center(&home, &ids);
        assert!(
            (x - 421.0).abs() < 60.0 && (y - 297.5).abs() < 60.0,
            "{x} {y}"
        );
        // 给了落点：整张图的中心就在那（不找空位、不夹回页面，与 Mermaid 粘贴同一口径）。
        // 只量这次插进去的那张图（插入后它处于选中态），页面上还有上一张
        let placed = at(
            &mut state,
            Some(Point {
                x: 1000.0,
                y: 1200.0,
            }),
        );
        let ids = placed.selection.as_ref().expect("新图选中").ids.clone();
        let (x, y) = bounds_center(&placed, &ids);
        assert!(
            (x - 1000.0).abs() < 2.0 && (y - 1200.0).abs() < 2.0,
            "{x} {y}"
        );
    }

    /// 这几个元素（图形 + 连接线）的外接框中心。
    fn bounds_center(scene: &SceneDto, ids: &[String]) -> (f64, f64) {
        let bounds = scene
            .items
            .iter()
            .filter(|item| ids.contains(&item.id))
            .map(|item| Bounds::from_rect(item.x, item.y, item.width, item.height))
            .reduce(|a, b| a.union(b))
            .expect("有元素");
        (
            bounds.min_x + bounds.width() / 2.0,
            bounds.min_y + bounds.height() / 2.0,
        )
    }

    #[test]
    fn parse_previews_a_valid_outline_and_reports_problems_with_a_line() {
        let state = EngineState::in_memory();
        let parse = |text: &str, root: Option<&str>| {
            handle_outline_parse(
                &state,
                OutlineTextRequest {
                    text: text.into(),
                    root: root.map(str::to_string),
                },
            )
            .unwrap()
        };
        let ok = parse(OUTLINE, None);
        assert!(ok.issues.is_empty(), "{:?}", ok.issues);
        assert_eq!(ok.topics, 5);
        assert_eq!(ok.preview.expect("有预览").items.len(), 9, "五个主题四条线");

        let split = parse("甲\n乙\n", None);
        assert_eq!(split.topics, 0);
        assert!(split.preview.is_none());
        assert_eq!((split.issues.len(), split.issues[0].line), (1, 2));

        let wrapped = parse("甲\n乙\n", Some("计划"));
        assert!(wrapped.issues.is_empty());
        assert_eq!(wrapped.topics, 3);
    }

    #[test]
    fn insert_puts_a_new_mindmap_on_the_page_in_one_undo_step() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let scene = insert(&mut state, OUTLINE, None);
        assert_eq!(scene.selection.expect("新图处于选中态").ids.len(), 9);
        let page = state.editor.as_ref().unwrap().doc.pages[0].clone();
        let owner = &page.elements[0].base().id;
        assert!(
            page.elements.iter().all(|e| e
                .base()
                .mermaid
                .as_ref()
                .is_some_and(|m| m.owner == *owner)),
            "整张图都记着来源，第一个元素是来源"
        );
        // 大纲有问题就整张不插，报出第一条的行号
        let error = handle_outline_insert(
            &mut state,
            OutlineInsertRequest {
                text: "甲\n乙\n".into(),
                root: None,
                replace: None,
                zoom: 1.0,
                at: None,
            },
        )
        .unwrap_err();
        assert!(
            matches!(error, AppError::InvalidInput(ref message) if message.contains("第 2 行")),
            "{error}"
        );
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        assert_eq!(
            state.editor.as_ref().unwrap().doc.pages[0].elements.len(),
            0,
            "一步撤销整张图都没了"
        );
    }

    #[test]
    fn a_bad_outline_is_rejected_before_anything_changes() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let error = handle_outline_insert(
            &mut state,
            OutlineInsertRequest {
                text: "  \n\n".into(),
                root: None,
                replace: None,
                zoom: 1.0,
                at: None,
            },
        )
        .unwrap_err();
        assert!(
            matches!(error, AppError::InvalidInput(ref message) if message.contains("第 1 行")),
            "{error}"
        );
        // 来源不在这一页上就明说
        let error = handle_outline_insert(
            &mut state,
            OutlineInsertRequest {
                text: OUTLINE.into(),
                root: None,
                replace: Some("nope".into()),
                zoom: 1.0,
                at: None,
            },
        )
        .unwrap_err();
        assert!(matches!(error, AppError::NotFound(_)), "{error}");
    }

    #[test]
    fn replace_regenerates_a_generated_mindmap_in_place() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let first = insert(&mut state, OUTLINE, None);
        let owner = first.selection.as_ref().unwrap().ids[0].clone();
        // 多两个主题：整张图还摆在原来的位置（包围盒中心不动），主题围着中心重排
        let middle = |scene: &SceneDto| {
            let xs = scene
                .items
                .iter()
                .filter(|item| item.kind == RenderItemKind::Shape);
            let min_x = xs.clone().map(|i| i.x).fold(f64::MAX, f64::min);
            let max_x = xs.clone().map(|i| i.x + i.width).fold(f64::MIN, f64::max);
            let min_y = xs.clone().map(|i| i.y).fold(f64::MAX, f64::min);
            let max_y = xs.map(|i| i.y + i.height).fold(f64::MIN, f64::max);
            ((min_x + max_x) / 2.0, (min_y + max_y) / 2.0)
        };
        let updated = insert(&mut state, GROWN, Some(&owner));
        assert_eq!(centers(&updated).len(), 6);
        let (bx, by) = middle(&first);
        let (ux, uy) = middle(&updated);
        assert!(
            (ux - bx).abs() < 1.0 && (uy - by).abs() < 1.0,
            "({bx},{by}) → ({ux},{uy})"
        );
        // 来源换到新图的第一个元素上，整张图还是一体的
        let owner = updated.selection.as_ref().unwrap().ids[0].clone();
        let page = state.editor.as_ref().unwrap().doc.pages[0].clone();
        assert!(
            page.elements.iter().all(|e| e
                .base()
                .mermaid
                .as_ref()
                .is_some_and(|m| m.owner == owner && m.count == 11)),
            "还是同一张图"
        );
        // 手上选着别的元素也不碍事：更新照常，选择集换成新图的成员
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: Vec::new(),
                zoom: 1.0,
            },
        )
        .unwrap();
        let again = insert(&mut state, OUTLINE, Some(&owner));
        assert_eq!(centers(&again).len(), 5);
        assert_eq!(again.selection.unwrap().ids.len(), 9);
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        assert_eq!(
            state.editor.as_ref().unwrap().doc.pages[0].elements.len(),
            11,
            "撤销一次回到多两个主题的那版"
        );
    }
}
