//! 「高级」选项卡的命令：查找和替换（`text_find` / `text_replace`）与形状统计（`doc_stats`）。
//!
//! 原文只在引擎里——`RenderItem.text` 是排版后的行，不能拿它搜，所以查找、替换、计数都在这里做。
//! 一次替换经 `commit_change` 入撤销栈：哪怕跨了好几页也是一步，撤销一步整体回去。

use tauri::State;

use crate::commands::{commit_autosave, commit_change_as, scene_snapshot};
use crate::engine::dto::{
    PageStats, ReplaceScope, SceneDto, TextFindRequest, TextHit, TextReplaceRequest,
};
use crate::engine::history_kind::HistoryKind;
use crate::engine::layers;
use crate::engine::model::{Document, Element, Page, TextProps};
use crate::engine::ops::{self, ChangeSet, PageChange};
use crate::engine::text::TextMeasurer;
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

/// 一次匹配在原文里的位置：起始字符下标与长度，都按 Unicode 字符数。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Match {
    start: usize,
    len: usize,
}

/// 匹配选项。
#[derive(Debug, Clone, Copy)]
struct Options {
    case_sensitive: bool,
    whole_word: bool,
}

impl Options {
    fn new(case_sensitive: bool, whole_word: bool) -> Self {
        Self {
            case_sensitive,
            whole_word,
        }
    }
}

/// 两个字符在给定规则下算不算同一个：区分大小写就逐字比；不区分时按 Unicode 简单大小写折叠比
/// （逐字符比，偏移量不会因为折叠后长度变了而错位）。
fn chars_equal(a: char, b: char, case_sensitive: bool) -> bool {
    a == b || (!case_sensitive && a.to_lowercase().eq(b.to_lowercase()))
}

/// 单词字符：字母 / 数字 / 下划线。中日韩文字也是字母——「全字匹配」的意思是不匹配更长的词里
/// 的一部分，对中文同理（搜「节点」不会命中「开始节点」）。
fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// `text` 里全部匹配的位置（按出现先后，互不重叠）。空查找内容、或文字比查找内容还短，没有匹配。
fn find_matches(text: &[char], query: &[char], opts: Options) -> Vec<Match> {
    if query.is_empty() || text.len() < query.len() {
        return Vec::new();
    }
    let mut matches = Vec::new();
    for start in 0..=text.len() - query.len() {
        let candidate = &text[start..start + query.len()];
        if !candidate
            .iter()
            .zip(query)
            .all(|(a, b)| chars_equal(*a, *b, opts.case_sensitive))
        {
            continue;
        }
        let end = start + query.len();
        if opts.whole_word {
            let before = start == 0 || !is_word_char(text[start - 1]);
            let after = end == text.len() || !is_word_char(text[end]);
            if !before || !after {
                continue;
            }
        }
        matches.push(Match {
            start,
            len: query.len(),
        });
    }
    matches
}

/// 元素自带的文字（图形 / 连接线上的标注，或文本框的正文）；没有就是 `None`。
fn text_of(element: &Element) -> Option<&TextProps> {
    match element {
        Element::Shape(shape) => shape.text.as_ref(),
        Element::Connector(connector) => connector.text.as_ref(),
        Element::Text(text) => Some(&text.text),
        Element::Image(_) => None,
    }
}

fn text_mut(element: &mut Element) -> Option<&mut TextProps> {
    match element {
        Element::Shape(shape) => shape.text.as_mut(),
        Element::Connector(connector) => connector.text.as_mut(),
        Element::Text(text) => Some(&mut text.text),
        Element::Image(_) => None,
    }
}

/// 把 `text` 里的匹配换成 `replacement`（匹配按字符下标给出，互不重叠）。
fn replace_matches(text: &[char], matches: &[Match], replacement: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    for matched in matches {
        out.extend(text[cursor..matched.start].iter());
        out.push_str(replacement);
        cursor = matched.start + matched.len;
    }
    out.extend(text[cursor..].iter());
    out
}

/// 替换元素文字里的匹配，返回改过的元素；没有匹配返回 `None`。
/// `only` 给出起始字符时只认这一处（当前命中）。
/// 保护清单里「阻止编辑文本」的元素不替换（查找照样找得到它）。
fn replace_element(
    measurer: &dyn TextMeasurer,
    element: &Element,
    query: &[char],
    replacement: &str,
    opts: Options,
    only: Option<usize>,
) -> Option<Element> {
    if element
        .base()
        .protects(crate::engine::protection::ProtectionAspect::Text)
    {
        return None;
    }
    let chars: Vec<char> = text_of(element)?.content.chars().collect();
    let matches = find_matches(&chars, query, opts);
    let matches = match only {
        None => matches,
        Some(start) => vec![matches.into_iter().find(|matched| matched.start == start)?],
    };
    if matches.is_empty() {
        return None;
    }
    let content = replace_matches(&chars, &matches, replacement);
    let mut updated = element.clone();
    text_mut(&mut updated)?.content = content;
    super::style::fit_to_text(measurer, std::slice::from_mut(&mut updated));
    Some(updated)
}

/// 替换一页里的全部匹配（元素级修改；没有匹配就是空修改）。
fn replace_in_page(
    measurer: &dyn TextMeasurer,
    page: &Page,
    query: &[char],
    replacement: &str,
    opts: Options,
) -> AppResult<ChangeSet> {
    let updated: Vec<Element> = page
        .elements
        .iter()
        // 藏着的层里的文字看不见，也不替换
        .filter(|element| !layers::is_hidden(page, element))
        .filter_map(|element| replace_element(measurer, element, query, replacement, opts, None))
        .collect();
    ops::update_elements(page, &updated)
}

/// 替换全部页面：一次修改跨多页时用整页快照表达（一个 [`ChangeSet`] 里放多个页面变更），
/// 这样一次替换就是撤销栈里的一步。没被改到的页面不进修改。
fn replace_everywhere(
    measurer: &dyn TextMeasurer,
    doc: &Document,
    query: &[char],
    replacement: &str,
    opts: Options,
) -> ChangeSet {
    let pages = doc
        .pages
        .iter()
        .enumerate()
        .filter_map(|(index, page)| {
            let elements: Vec<Element> = page
                .elements
                .iter()
                // 藏着的层里的文字看不见，也不替换：原样留着
                .map(|element| {
                    if layers::is_hidden(page, element) {
                        element.clone()
                    } else {
                        replace_element(measurer, element, query, replacement, opts, None)
                            .unwrap_or_else(|| element.clone())
                    }
                })
                .collect();
            if elements == page.elements {
                return None;
            }
            Some(PageChange {
                id: page.id.clone(),
                before: Some(page.clone()),
                after: Some(Page {
                    elements,
                    ..page.clone()
                }),
                before_index: Some(index),
                after_index: Some(index),
            })
        })
        .collect();
    ChangeSet {
        pages,
        page_id: None,
        elements: Vec::new(),
    }
}

fn no_document() -> AppError {
    AppError::NotFound("尚未打开文档".to_string())
}

/// 查找：全部页面、全部带文字的元素，按页序、元素顺序、出现位置排。藏着的层里的文字找不到。
pub fn handle_text_find(state: &EngineState, req: TextFindRequest) -> AppResult<Vec<TextHit>> {
    let editor = state.editor.as_ref().ok_or_else(no_document)?;
    let opts = Options::new(req.case_sensitive, req.whole_word);
    let query: Vec<char> = req.query.chars().collect();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let query = &query[..];
    let mut hits = Vec::new();
    for (page_index, page) in editor.doc.pages.iter().enumerate() {
        for element in page
            .elements
            .iter()
            .filter(|element| !layers::is_hidden(page, element))
        {
            let chars: Vec<char> = text_of(element)
                .map(|props| props.content.chars().collect())
                .unwrap_or_default();
            hits.extend(
                find_matches(&chars, query, opts)
                    .into_iter()
                    .map(|matched| TextHit {
                        page_index: page_index as u32,
                        element_id: element.base().id.clone(),
                        start: matched.start as u32,
                        len: matched.len as u32,
                    }),
            );
        }
    }
    Ok(hits)
}

/// 替换：一次替换是一步撤销。`scope` 决定换哪些——当前命中 / 当前活动页 / 全部页面。
/// 替换后的重排版由渲染管线完成；文本框的高度跟着新内容走（与提交文字时一样）。
pub fn handle_text_replace(
    state: &mut EngineState,
    req: TextReplaceRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let query: Vec<char> = req.query.chars().collect();
    if query.is_empty() {
        return Err(AppError::InvalidInput("查找内容不能为空".to_string()));
    }
    let opts = Options::new(req.case_sensitive, req.whole_word);
    {
        // 字体度量只读，与编辑会话的可变借用互不妨碍
        let EngineState { editor, fonts, .. } = state;
        let editor = editor.as_mut().ok_or_else(no_document)?;
        let change = match req.scope {
            ReplaceScope::Current => {
                let element_id = req
                    .element_id
                    .as_deref()
                    .filter(|id| !id.is_empty())
                    .ok_or_else(|| {
                        AppError::InvalidInput("替换当前命中需要指定它所在的元素".to_string())
                    })?;
                let start = req.start.ok_or_else(|| {
                    AppError::InvalidInput("替换当前命中需要指定它的位置".to_string())
                })?;
                let page = editor
                    .doc
                    .pages
                    .iter()
                    .find(|page| {
                        page.elements.iter().any(|element| {
                            element.base().id == element_id && !layers::is_hidden(page, element)
                        })
                    })
                    .ok_or_else(|| AppError::NotFound(format!("元素 {element_id} 不存在")))?;
                let element = page
                    .elements
                    .iter()
                    .find(|element| element.base().id == element_id)
                    .expect("上面按它找到的页");
                // 「阻止编辑文本」的元素：这一处替换不了，说明原因（整页 / 全部替换是静默跳过它）
                if element
                    .base()
                    .protects(crate::engine::protection::ProtectionAspect::Text)
                {
                    return Err(AppError::InvalidInput(
                        "这段文字设置了「阻止编辑文本」，不能替换".to_string(),
                    ));
                }
                let updated = replace_element(
                    fonts,
                    element,
                    &query,
                    &req.replacement,
                    opts,
                    Some(start as usize),
                )
                .ok_or_else(|| AppError::NotFound("这一处文字已经变了，请重新查找".to_string()))?;
                ops::update_elements(page, &[updated])?
            }
            ReplaceScope::Page => {
                let index = editor.doc.active_page;
                replace_in_page(
                    fonts,
                    &editor.doc.pages[index],
                    &query,
                    &req.replacement,
                    opts,
                )?
            }
            ReplaceScope::All => {
                replace_everywhere(fonts, &editor.doc, &query, &req.replacement, opts)
            }
        };
        // 「全部替换」用整页快照，判出来只是编辑文字：这里是查找和替换里的替换
        commit_change_as(editor, change, None, HistoryKind::TextReplace)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 形状统计：只统计每页可见的图形 / 连接线 / 文本框 / 图片个数（成组的成员各算一个，锁定的也算）。
pub fn handle_doc_stats(state: &EngineState) -> AppResult<Vec<PageStats>> {
    let editor = state.editor.as_ref().ok_or_else(no_document)?;
    Ok(editor
        .doc
        .pages
        .iter()
        .enumerate()
        .map(|(index, page)| {
            let mut stats = PageStats {
                index: index as u32,
                name: page.name.clone(),
                shapes: 0,
                connectors: 0,
                texts: 0,
                images: 0,
            };
            for element in &page.elements {
                if layers::is_hidden(page, element) {
                    continue;
                }
                match element {
                    Element::Shape(_) => stats.shapes += 1,
                    Element::Connector(_) => stats.connectors += 1,
                    Element::Text(_) => stats.texts += 1,
                    Element::Image(_) => stats.images += 1,
                }
            }
            stats
        })
        .collect())
}

#[tauri::command]
pub fn text_find(state: State<'_, SharedState>, req: TextFindRequest) -> AppResult<Vec<TextHit>> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_text_find(&guard, req)
}

#[tauri::command]
pub fn text_replace(state: State<'_, SharedState>, req: TextReplaceRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_text_replace(&mut guard, req)
}

#[tauri::command]
pub fn doc_stats(state: State<'_, SharedState>) -> AppResult<Vec<PageStats>> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_doc_stats(&guard)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::{handle_doc_new, handle_scene_get};
    use crate::commands::edit::{
        handle_element_insert, handle_redo, handle_text_insert, handle_undo,
    };
    use crate::commands::style::handle_text_commit;
    use crate::engine::dto::{
        InsertShapeRequest, NewDocRequest, SceneRequest, TextCommitRequest, TextInsertRequest,
    };
    use crate::engine::model::ShapeKind;
    use crate::engine::render::RenderItemKind;

    const ZOOM: f64 = 1.0;

    /// 当前页场景里某个元素的文字（排版后的行拼起来）。
    fn content_of(state: &EngineState, id: &str) -> String {
        handle_scene_get(state, SceneRequest { zoom: ZOOM })
            .expect("读场景")
            .items
            .iter()
            .find(|item| item.id == id)
            .map(|item| {
                item.text
                    .iter()
                    .map(|line| line.content.clone())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default()
    }

    /// 给一个图形写上文字，返回它的 id。
    fn shape_with_text(state: &mut EngineState, x: f64, content: &str) -> String {
        let scene = handle_element_insert(
            state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x,
                y: 10.0,
                width: 120.0,
                height: 60.0,
                zoom: ZOOM,
                stencil: None,
                within: None,
                exact: None,
                square: None,
            },
        )
        .expect("插入图形");
        let id = scene.selection.expect("插入后选中").ids[0].clone();
        commit(state, &id, content);
        id
    }

    /// 插入一个文本框并写入内容，返回它的 id。
    fn text_box(state: &mut EngineState, x: f64, content: &str) -> String {
        let scene = handle_text_insert(
            state,
            TextInsertRequest {
                wrap: None,
                auto_fit: None,
                x,
                y: 120.0,
                width: 160.0,
                height: 40.0,
                zoom: ZOOM,
                style: None,
            },
        )
        .expect("插入文本框");
        // 插入后自动选中的就是它（页面上可能已经有别的元素，不能取第一个渲染项）
        let id = scene.selection.expect("插入后选中").ids[0].clone();
        commit(state, &id, content);
        id
    }

    fn commit(state: &mut EngineState, id: &str, content: &str) {
        handle_text_commit(
            state,
            TextCommitRequest {
                id: id.to_string(),
                content: content.to_string(),
                zoom: ZOOM,
            },
        )
        .expect("提交文字");
    }

    /// 两个图形 + 一个文本框，第一页的文字里「节点」出现 5 次（含大小写不同的英文）。
    fn state_with_texts() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        shape_with_text(&mut state, 10.0, "开始节点 Node");
        shape_with_text(&mut state, 150.0, "结束节点 node");
        text_box(&mut state, 300.0, "中间节点 NODE");
        state
    }

    fn find(
        state: &EngineState,
        query: &str,
        case_sensitive: bool,
        whole_word: bool,
    ) -> Vec<TextHit> {
        handle_text_find(
            state,
            TextFindRequest {
                query: query.to_string(),
                case_sensitive,
                whole_word,
            },
        )
        .expect("查找")
    }

    #[derive(Default)]
    struct Replace<'a> {
        query: &'a str,
        replacement: &'a str,
        case_sensitive: bool,
        whole_word: bool,
        scope: Option<ReplaceScope>,
        element_id: Option<&'a str>,
        start: Option<u32>,
    }

    fn replace(state: &mut EngineState, req: Replace<'_>) -> AppResult<SceneDto> {
        handle_text_replace(
            state,
            TextReplaceRequest {
                query: req.query.to_string(),
                replacement: req.replacement.to_string(),
                case_sensitive: req.case_sensitive,
                whole_word: req.whole_word,
                scope: req.scope.unwrap_or(ReplaceScope::All),
                element_id: req.element_id.map(str::to_string),
                start: req.start,
                zoom: ZOOM,
            },
        )
    }

    fn ids_of(state: &EngineState) -> Vec<String> {
        handle_scene_get(state, SceneRequest { zoom: ZOOM })
            .expect("读场景")
            .items
            .iter()
            .map(|item| item.id.clone())
            .collect()
    }

    fn undo(state: &mut EngineState) {
        handle_undo(state, SceneRequest { zoom: ZOOM }).expect("撤销");
    }

    #[test]
    fn find_lists_every_hit_in_page_element_and_position_order() {
        let state = state_with_texts();
        let ids = ids_of(&state);
        let hits = find(&state, "节点", false, false);
        assert_eq!(
            hits,
            vec![
                TextHit {
                    page_index: 0,
                    element_id: ids[0].clone(),
                    start: 2,
                    len: 2
                },
                TextHit {
                    page_index: 0,
                    element_id: ids[1].clone(),
                    start: 2,
                    len: 2
                },
                TextHit {
                    page_index: 0,
                    element_id: ids[2].clone(),
                    start: 2,
                    len: 2
                },
            ],
            "图形上的文字、文本框的正文都能搜到，按页内元素顺序排；偏移从「开始」之后起算"
        );
        // 同一个元素里的多处命中各算一个，按出现位置排
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = text_box(&mut state, 10.0, "a-b-a-b");
        assert_eq!(
            find(&state, "a", false, false)
                .into_iter()
                .map(|hit| (hit.element_id, hit.start, hit.len))
                .collect::<Vec<_>>(),
            vec![(id.clone(), 0, 1), (id, 4, 1)]
        );
    }

    #[test]
    fn find_offsets_count_characters_not_bytes() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 中文每个 3 字节、emoji 4 字节：偏移一律按字符数
        let id = text_box(&mut state, 10.0, "你好🙂世界 ok");
        let hits = find(&state, "ok", false, false);
        assert_eq!(hits.len(), 1);
        assert_eq!(
            (hits[0].element_id.clone(), hits[0].start, hits[0].len),
            (id, 6, 2)
        );
    }

    #[test]
    fn find_matches_shapes_connectors_and_text_boxes_on_every_page() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let first = shape_with_text(&mut state, 10.0, "目标");
        crate::commands::arrange::handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: crate::engine::geom::Point { x: 0.0, y: 0.0 },
                end: crate::engine::geom::Point { x: 200.0, y: 200.0 },
                connector: crate::engine::model::ConnectorKind::Straight,
                zoom: ZOOM,
            },
        )
        .expect("连接线");
        let connector = ids_of(&state)[1].clone();
        commit(&mut state, &connector, "目标");
        crate::commands::arrange::handle_page(
            &mut state,
            crate::engine::dto::PageRequest {
                action: crate::engine::dto::PageAction::Add,
                zoom: ZOOM,
            },
        )
        .expect("加页");
        let second = text_box(&mut state, 10.0, "这也是目标");
        let hits = find(&state, "目标", false, false);
        assert_eq!(hits.len(), 3);
        assert_eq!(
            hits.iter().map(|hit| hit.page_index).collect::<Vec<_>>(),
            vec![0, 0, 1],
            "按页序"
        );
        assert_eq!(hits[0].element_id, first);
        assert_eq!(hits[1].element_id, connector, "连接线上的标注也能搜到");
        assert_eq!(hits[2].element_id, second);
    }

    #[test]
    fn find_respects_case_sensitivity() {
        let state = state_with_texts();
        // 默认不区分大小写：Node / node / NODE 都算
        assert_eq!(find(&state, "node", false, false).len(), 3);
        // 区分大小写：只有小写的那一个
        let hits = find(&state, "node", true, false);
        assert_eq!(hits.len(), 1);
        assert_eq!(content_of(&state, &hits[0].element_id), "结束节点 node");
        // 区分大小写时中文照常
        assert_eq!(find(&state, "节点", true, false).len(), 3);
    }

    #[test]
    fn find_whole_word_skips_hits_inside_longer_words() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        text_box(&mut state, 10.0, "cat catalog concat _cat cat.");
        let starts = |whole_word: bool| {
            find(&state, "cat", false, whole_word)
                .into_iter()
                .map(|hit| hit.start)
                .collect::<Vec<_>>()
        };
        assert_eq!(starts(false), vec![0, 4, 15, 20, 24], "不加全字：5 处都算");
        assert_eq!(
            starts(true),
            vec![0, 24],
            "全字：只认开头的那一个与句号前的那一个（前后挨着字母或下划线的都不算）"
        );
        // 中文同理：不命中更长的词里的一部分
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        text_box(&mut state, 10.0, "开始节点 节点");
        assert_eq!(find(&state, "节点", false, true).len(), 1);
        assert_eq!(find(&state, "节点", false, false).len(), 2);
    }

    #[test]
    fn find_with_an_empty_query_returns_nothing() {
        let state = state_with_texts();
        assert!(find(&state, "", false, false).is_empty());
        // 比任何一段文字都长的查找内容、只含空格的查找内容：找不到，也不该出事
        assert!(find(&state, "开始节点 Node 节点 节点 节点 节点", false, false).is_empty());
        assert!(find(&state, "  ", false, false).is_empty());
    }

    #[test]
    fn find_without_a_document_is_a_not_found_error() {
        let state = EngineState::in_memory();
        let err = handle_text_find(
            &state,
            TextFindRequest {
                query: "x".to_string(),
                case_sensitive: false,
                whole_word: false,
            },
        )
        .expect_err("没有文档");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn replace_current_hit_changes_only_that_one() {
        let mut state = state_with_texts();
        let ids = ids_of(&state);
        let hits = find(&state, "节点", false, false);
        let scene = replace(
            &mut state,
            Replace {
                query: "节点",
                replacement: "步骤",
                scope: Some(ReplaceScope::Current),
                element_id: Some(&hits[1].element_id),
                start: Some(hits[1].start),
                ..Default::default()
            },
        )
        .expect("替换当前命中");
        assert_eq!(content_of(&state, &ids[0]), "开始节点 Node", "别的元素不动");
        assert_eq!(content_of(&state, &ids[1]), "结束步骤 node");
        assert_eq!(content_of(&state, &ids[2]), "中间节点 NODE");
        assert!(scene.doc.can_undo);
    }

    #[test]
    fn replace_on_the_page_leaves_other_pages_alone() {
        let mut state = state_with_texts();
        let ids = ids_of(&state);
        crate::commands::arrange::handle_page(
            &mut state,
            crate::engine::dto::PageRequest {
                action: crate::engine::dto::PageAction::Add,
                zoom: ZOOM,
            },
        )
        .expect("加页");
        let other = text_box(&mut state, 10.0, "另一页的节点");
        replace(
            &mut state,
            Replace {
                query: "节点",
                replacement: "步骤",
                scope: Some(ReplaceScope::Page),
                ..Default::default()
            },
        )
        .expect("替换本页");
        assert_eq!(
            content_of(&state, &other),
            "另一页的步骤",
            "换的是当前活动页"
        );
        crate::commands::arrange::handle_page(
            &mut state,
            crate::engine::dto::PageRequest {
                action: crate::engine::dto::PageAction::Switch { index: 0 },
                zoom: ZOOM,
            },
        )
        .expect("回到第一页");
        assert_eq!(content_of(&state, &ids[0]), "开始节点 Node", "别的页不动");
    }

    #[test]
    fn replace_everywhere_is_a_single_undo_step_across_pages() {
        let mut state = state_with_texts();
        let ids = ids_of(&state);
        crate::commands::arrange::handle_page(
            &mut state,
            crate::engine::dto::PageRequest {
                action: crate::engine::dto::PageAction::Add,
                zoom: ZOOM,
            },
        )
        .expect("加页");
        let second_page = text_box(&mut state, 10.0, "节点节点");
        let depth_before = state.editor.as_ref().expect("编辑器").history.depth();

        replace(
            &mut state,
            Replace {
                query: "节点",
                replacement: "步骤",
                scope: Some(ReplaceScope::All),
                ..Default::default()
            },
        )
        .expect("全部替换");
        assert_eq!(content_of(&state, &second_page), "步骤步骤");
        assert!(find(&state, "节点", false, false).is_empty());
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth_before + 1,
            "跨页的全部替换只占撤销栈的一步"
        );

        // 撤销一步：两页的文字一起回去；当前页还停在第二页
        undo(&mut state);
        assert_eq!(content_of(&state, &second_page), "节点节点");
        crate::commands::arrange::handle_page(
            &mut state,
            crate::engine::dto::PageRequest {
                action: crate::engine::dto::PageAction::Switch { index: 0 },
                zoom: ZOOM,
            },
        )
        .expect("回到第一页");
        assert_eq!(content_of(&state, &ids[0]), "开始节点 Node");
        assert_eq!(content_of(&state, &ids[1]), "结束节点 node");
        assert_eq!(content_of(&state, &ids[2]), "中间节点 NODE");

        // 重做：一步全部再换回来
        handle_redo(&mut state, SceneRequest { zoom: ZOOM }).expect("重做");
        assert_eq!(content_of(&state, &ids[0]), "开始步骤 Node");
        assert_eq!(content_of(&state, &ids[1]), "结束步骤 node");
        assert_eq!(content_of(&state, &ids[2]), "中间步骤 NODE");
    }

    #[test]
    fn replace_follows_case_and_whole_word_options() {
        let mut state = state_with_texts();
        let ids = ids_of(&state);
        replace(
            &mut state,
            Replace {
                query: "node",
                replacement: "N",
                case_sensitive: true,
                scope: Some(ReplaceScope::All),
                ..Default::default()
            },
        )
        .expect("区分大小写替换");
        assert_eq!(content_of(&state, &ids[0]), "开始节点 Node", "大写的不动");
        assert_eq!(content_of(&state, &ids[1]), "结束节点 N");
        assert_eq!(content_of(&state, &ids[2]), "中间节点 NODE");

        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = text_box(&mut state, 10.0, "cat catalog");
        replace(
            &mut state,
            Replace {
                query: "cat",
                replacement: "dog",
                whole_word: true,
                scope: Some(ReplaceScope::All),
                ..Default::default()
            },
        )
        .expect("全字替换");
        assert_eq!(
            content_of(&state, &id),
            "dog catalog",
            "只换全字匹配的那一个"
        );
    }

    #[test]
    fn replace_with_nothing_to_change_leaves_the_document_and_history_alone() {
        let mut state = state_with_texts();
        let ids = ids_of(&state);
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        let scene = replace(
            &mut state,
            Replace {
                query: "不存在的词",
                replacement: "x",
                scope: Some(ReplaceScope::All),
                ..Default::default()
            },
        )
        .expect("没有匹配");
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth,
            "什么都没换的替换不入撤销栈"
        );
        assert_eq!(content_of(&state, &ids[0]), "开始节点 Node");
        assert_eq!(scene.doc.page_count, 1);
    }

    #[test]
    fn replace_rejects_bad_requests_without_touching_the_document() {
        let mut state = state_with_texts();
        let ids = ids_of(&state);
        let depth = state.editor.as_ref().expect("编辑器").history.depth();

        let empty = replace(
            &mut state,
            Replace {
                query: "",
                replacement: "x",
                scope: Some(ReplaceScope::All),
                ..Default::default()
            },
        )
        .expect_err("空查找内容");
        assert_eq!(empty.code(), "invalid_input");

        let missing = replace(
            &mut state,
            Replace {
                query: "节点",
                replacement: "x",
                scope: Some(ReplaceScope::Current),
                ..Default::default()
            },
        )
        .expect_err("没给当前命中");
        assert_eq!(missing.code(), "invalid_input");

        let stale = replace(
            &mut state,
            Replace {
                query: "节点",
                replacement: "x",
                scope: Some(ReplaceScope::Current),
                element_id: Some(&ids[0]),
                start: Some(5),
                ..Default::default()
            },
        )
        .expect_err("位置对不上");
        assert_eq!(stale.code(), "not_found");

        let gone = replace(
            &mut state,
            Replace {
                query: "节点",
                replacement: "x",
                scope: Some(ReplaceScope::Current),
                element_id: Some("no-such-element"),
                start: Some(0),
                ..Default::default()
            },
        )
        .expect_err("元素不存在");
        assert_eq!(gone.code(), "not_found");

        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth,
            "被拒绝的替换不入撤销栈"
        );
        assert_eq!(content_of(&state, &ids[0]), "开始节点 Node");
    }

    #[test]
    fn replace_keeps_a_text_box_height_in_step_with_its_content() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let id = text_box(&mut state, 10.0, "a");
        let before = handle_scene_get(&state, SceneRequest { zoom: ZOOM })
            .expect("读场景")
            .items
            .into_iter()
            .find(|item| item.id == id)
            .expect("文本框");
        let long = "很长的文字".repeat(20);
        replace(
            &mut state,
            Replace {
                query: "a",
                replacement: &long,
                scope: Some(ReplaceScope::All),
                ..Default::default()
            },
        )
        .expect("替换");
        let after = handle_scene_get(&state, SceneRequest { zoom: ZOOM })
            .expect("读场景")
            .items
            .into_iter()
            .find(|item| item.id == id)
            .expect("文本框");
        assert!(
            after.height > before.height,
            "文字变多后文本框跟着长高：{} → {}",
            before.height,
            after.height
        );
        assert_eq!(after.kind, RenderItemKind::Text);
        // 撤销后高度一起回去
        undo(&mut state);
        let restored = handle_scene_get(&state, SceneRequest { zoom: ZOOM })
            .expect("读场景")
            .items
            .into_iter()
            .find(|item| item.id == id)
            .expect("文本框");
        assert_eq!((restored.height, restored.y), (before.height, before.y));
    }

    #[test]
    fn replace_without_a_document_is_a_not_found_error() {
        let mut state = EngineState::in_memory();
        let err = replace(
            &mut state,
            Replace {
                query: "x",
                replacement: "y",
                scope: Some(ReplaceScope::All),
                ..Default::default()
            },
        )
        .expect_err("没有文档");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn stats_count_shapes_connectors_and_text_boxes_per_page() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        shape_with_text(&mut state, 10.0, "带文字的图形");
        text_box(&mut state, 300.0, "文本框");
        text_box(&mut state, 300.0, "另一个文本框");
        crate::commands::arrange::handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: crate::engine::geom::Point { x: 0.0, y: 0.0 },
                end: crate::engine::geom::Point { x: 200.0, y: 200.0 },
                connector: crate::engine::model::ConnectorKind::Straight,
                zoom: ZOOM,
            },
        )
        .expect("连接线");
        crate::commands::arrange::handle_page(
            &mut state,
            crate::engine::dto::PageRequest {
                action: crate::engine::dto::PageAction::Add,
                zoom: ZOOM,
            },
        )
        .expect("加页");
        shape_with_text(&mut state, 10.0, "第二页的图形");
        let stats = handle_doc_stats(&state).expect("统计");
        assert_eq!(stats.len(), 2);
        assert_eq!(stats[0].name, "页面-1");
        assert_eq!(
            (stats[0].shapes, stats[0].connectors, stats[0].texts),
            (1, 1, 2)
        );
        assert_eq!(
            (
                stats[1].index,
                stats[1].shapes,
                stats[1].connectors,
                stats[1].texts
            ),
            (1, 1, 0, 0)
        );
        let pages = &mut state.editor.as_mut().unwrap().doc.pages;
        pages[0].default_layer.locked = true;
        crate::engine::protection::base_mut(&mut pages[0].elements[0]).branch_hidden = true;
        pages[1].default_layer.visible = false;
        let visible = handle_doc_stats(&state).unwrap();
        assert_eq!(
            (visible[0].shapes, visible[0].connectors, visible[0].texts),
            (0, 1, 2)
        );
        assert_eq!(visible[1].shapes, 0);
        // 只读：不动活动页，也不入撤销栈
        assert_eq!(state.editor.as_ref().expect("编辑器").doc.active_page, 1);
    }

    #[test]
    fn stats_without_a_document_is_a_not_found_error() {
        let state = EngineState::in_memory();
        assert_eq!(
            handle_doc_stats(&state).expect_err("没有文档").code(),
            "not_found"
        );
    }
}
