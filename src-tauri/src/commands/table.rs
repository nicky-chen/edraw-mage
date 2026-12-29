//! 表格命令：`table_insert` 把 `rows × cols` 个内置矩形铺成一张表。
//!
//! 表格没有单独的元素类型：每个单元格是一个「矩形」符号，相邻格边界重合（共享边框看上去
//! 是一条线），全部打同一个组标识，插入后整组选中，整张表是一步撤销。表头行（第 0 行）
//! 用主题派生的浅底、文字加粗。

use serde::Deserialize;
use tauri::State;
use ts_rs::TS;

use crate::commands::{active_page, commit_autosave, commit_change, editor_of_mut, scene_snapshot};
use crate::engine::dto::SceneDto;
use crate::engine::layers;
use crate::engine::model::{new_id, Element, Fill, ShapeElement, ShapeKind, TextAlign, TextProps};
use crate::engine::ops;
use crate::engine::table::{self, TableSpec};
use crate::engine::theme;
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

/// 单元格边框的线宽（pt）。
const TABLE_STROKE_WIDTH: f64 = 1.0;

/// `table_insert` 入参：在给定矩形里铺一张表。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/TableInsertRequest.ts"
)]
pub struct TableInsertRequest {
    /// 行数（1–20）。
    pub rows: u32,
    /// 列数（1–20）。
    pub cols: u32,
    /// 有没有表头行：第 0 行填主题浅底、文字加粗。
    pub header: bool,
    /// 表格左上角（页面坐标）。
    pub x: f64,
    pub y: f64,
    /// 表格外框尺寸（pt）。
    pub width: f64,
    pub height: f64,
    pub zoom: f64,
    /// 当前页最近套用的主题标识：表头底色 / 字色从它取；不给按默认主题。
    #[serde(default)]
    #[ts(optional)]
    pub theme: Option<String>,
    /// 单元格文字（按行列）：给了就填进对应的格，缺的格子留空、多出的行 / 列不要。
    #[serde(default)]
    #[ts(optional)]
    pub values: Option<Vec<Vec<String>>>,
}

/// 每个单元格最多收这么多字（粘贴进来的长文本不至于撑爆格子）。超长拒收、不截断：
/// 截断会悄悄丢字，拒收之后粘贴分发自动退回纯文本（前端也按同一上限先判一遍）。
const MAX_CELL_TEXT: usize = 2000;

/// 单元格文字的上限检查：任一格（去掉首尾空白后，也就是真正落进格子的内容）超过
/// [`MAX_CELL_TEXT`] 就报 `invalid_input`。在动文档之前调，整张表都不插。
fn check_cell_text(rows: &[Vec<String>]) -> AppResult<()> {
    let Some(text) = rows
        .iter()
        .flatten()
        .map(|text| text.trim())
        .find(|text| text.chars().count() > MAX_CELL_TEXT)
    else {
        return Ok(());
    };
    Err(AppError::InvalidInput(format!(
        "单元格的文字超过 {MAX_CELL_TEXT} 字，插不成表格：{}…",
        text.chars().take(20).collect::<String>()
    )))
}

/// 插入表格：单元格的风格取应用设置的默认形状 / 默认文字，表头的底色取主题。
/// 给了 `values` 时任一格超过 [`MAX_CELL_TEXT`] 字整张拒收（`invalid_input`），文档不动、不入撤销栈。
pub fn handle_table_insert(
    state: &mut EngineState,
    req: TableInsertRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    if let Some(rows) = req.values.as_deref() {
        check_cell_text(rows)?;
    }
    let spec = TableSpec::new(req.rows, req.cols, req.header)?;
    let cells = table::layout(&spec, req.x, req.y, req.width, req.height, None)?;
    let theme = req
        .theme
        .as_deref()
        .and_then(theme::find)
        .or_else(|| theme::find("default"))
        .expect("内置主题表里一定有默认主题");
    let shape_defaults = state.settings.shape.clone();
    let text_defaults = state.settings.text.text_style();
    let (header_fill, header_ink) = table::header_colors(theme, &text_defaults.color);
    // 整张表共用一个组标识：点选任意一格就是选中整张表
    let group = new_id();

    let editor = editor_of_mut(state)?;
    let page = active_page(editor)?;
    let mut elements = Vec::with_capacity(cells.len());
    for cell in cells {
        let mut shape = ShapeElement::new(
            cell.bounds.min_x,
            cell.bounds.min_y,
            cell.bounds.width(),
            cell.bounds.height(),
            ShapeKind::Rectangle,
        );
        let header_cell = spec.header && cell.row == 0;
        // 正文格无填充、表头格浅底；相邻格共用边界，描边重合就是一条线
        shape.style.fill = if header_cell {
            Fill::solid(header_fill.clone())
        } else {
            Fill::none()
        };
        shape.style.stroke.color = shape_defaults.stroke_color.clone();
        shape.style.stroke.width = TABLE_STROKE_WIDTH;
        let mut style = text_defaults.clone();
        // 单元格的文字靠左（表头、正文一样），表头加粗
        style.align = TextAlign::Left;
        if header_cell {
            style.bold = true;
            style.color = header_ink.clone();
        }
        let content = req
            .values
            .as_ref()
            .and_then(|rows| rows.get(cell.row as usize))
            .and_then(|row| row.get(cell.col as usize))
            .map(|text| text.trim())
            .filter(|text| !text.is_empty())
            // 超长的在上面已经拒收，落进格子的就是全文（不再截断）
            .map_or_else(String::new, str::to_string);
        shape.text = Some(TextProps::new(content, style));
        shape.base.group_id = Some(group.clone());
        shape.table_cell = Some(table::CellSpan::single(
            cell.row as usize,
            cell.col as usize,
        ));
        let mut element = Element::Shape(shape);
        // 新表格进当前层
        layers::assign_target(page, &mut element);
        elements.push(element);
    }
    let ids: Vec<String> = elements
        .iter()
        .map(|element| element.base().id.clone())
        .collect();
    let change = ops::insert_elements(page, &elements);
    commit_change(editor, change, None)?;
    editor.selection = ids;
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

#[tauri::command]
pub fn table_insert(state: State<'_, SharedState>, req: TableInsertRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_table_insert(&mut guard, req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::{handle_redo, handle_undo};
    use crate::engine::dto::{NewDocRequest, SceneRequest};
    use crate::engine::history_kind::HistoryKind;
    use crate::engine::model::{Element, FillKind};

    fn state() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建文档");
        state
    }

    fn request(rows: u32, cols: u32, header: bool) -> TableInsertRequest {
        TableInsertRequest {
            rows,
            cols,
            header,
            x: 20.0,
            y: 30.0,
            width: f64::from(cols) * 90.0,
            height: f64::from(rows) * 36.0,
            zoom: 1.0,
            theme: None,
            values: None,
        }
    }

    fn texts(scene: &SceneDto) -> Vec<Vec<&str>> {
        let mut grid: Vec<Vec<&str>> = vec![vec![]; 3];
        for item in shapes(scene) {
            let cell = item.table_cell.as_ref().expect("单元格");
            let row: &mut Vec<&str> = grid.get_mut(cell.row).expect("行号在测试的网格里");
            row.push(item.raw_text.as_deref().unwrap_or_default());
        }
        grid
    }

    #[test]
    fn values_fill_their_cells_and_extra_rows_are_dropped() {
        let mut state = state();
        let mut req = request(2, 2, true);
        req.values = Some(vec![
            vec!["名称".into(), "数量".into()],
            vec!["甲".into()],
            vec!["多出来的一行".into(), "不要".into()],
        ]);
        let scene = handle_table_insert(&mut state, req).expect("插入表格");
        let grid = texts(&scene);
        // 文字落在各自的格子里：第二行第二格没给就是空的，第三行不要
        assert_eq!(grid[0], ["名称", "数量"]);
        assert_eq!(grid[1], ["甲", ""]);
        assert!(grid[2].is_empty());
        assert_eq!(shapes(&scene).len(), 4);
        // 一步撤销撤掉整张表
        let after_undo = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert!(after_undo.items.is_empty());
    }

    #[test]
    fn an_overlong_cell_rejects_the_whole_table_without_touching_the_document() {
        // 任一格超过上限：整张拒收（不截断），文档、撤销栈、脏标记都不动；恰好到上限的收下且是全文
        let mut state = state();
        let before = scene_snapshot(&state, 1.0).expect("场景");
        assert!(!before.doc.dirty);
        let mut req = request(2, 2, false);
        req.values = Some(vec![
            vec!["名称".into(), "数量".into()],
            vec!["甲".repeat(MAX_CELL_TEXT + 1), "2".into()],
        ]);
        let err = handle_table_insert(&mut state, req).expect_err("超长单元格应拒收");
        assert!(
            matches!(err, AppError::InvalidInput(_)),
            "拒收是 invalid_input：{err:?}"
        );
        let after = scene_snapshot(&state, 1.0).expect("场景");
        assert!(after.items.is_empty(), "一个格子都没插");
        assert!(!after.doc.dirty, "不算改动");
        assert_eq!(after.history, before.history, "不入撤销栈");
        assert_eq!(after.selection, before.selection);

        // 恰好 2000 字：收下，而且是全文（以前会被悄悄截成 2000 字，这里钉住不截断之外的上限）
        let mut req = request(1, 1, false);
        req.values = Some(vec![vec!["字".repeat(MAX_CELL_TEXT)]]);
        let scene = handle_table_insert(&mut state, req).expect("恰好到上限");
        let text = shapes(&scene)[0].raw_text.as_deref().expect("有文字");
        assert_eq!(text.chars().count(), MAX_CELL_TEXT);

        // 超出表格范围的多余行里有超长格：一样整张拒收（与前端「没有超长单元格」同口径）
        let mut req = request(1, 1, false);
        req.values = Some(vec![
            vec!["甲".into()],
            vec!["多出来的一行".repeat(MAX_CELL_TEXT / 6 + 1)],
        ]);
        assert!(handle_table_insert(&mut state, req).is_err());
        let again = scene_snapshot(&state, 1.0).expect("场景");
        assert_eq!(again.items.len(), 1, "仍是上一张表");
        assert_eq!(again.history.as_ref().expect("摘要").undo.len(), 1);
    }

    fn shapes(scene: &SceneDto) -> Vec<&crate::engine::render::RenderItem> {
        scene
            .items
            .iter()
            .filter(|item| item.kind == crate::engine::render::RenderItemKind::Shape)
            .collect()
    }

    #[test]
    fn inserts_a_grouped_grid_in_one_undo_step() {
        let mut state = state();
        let scene = handle_table_insert(&mut state, request(3, 2, false)).expect("插入表格");
        let cells = shapes(&scene);
        assert_eq!(cells.len(), 6, "3×2 应有 6 个单元格");
        // 全部打同一个组标识，插入后整组选中
        let group = cells[0].group_id.clone().expect("单元格应成组");
        assert!(cells
            .iter()
            .all(|cell| cell.group_id.as_deref() == Some(&group)));
        let selected = &scene.selection.as_ref().expect("插入后选中整组").ids;
        assert_eq!(selected.len(), 6);
        // 外框就是请求的矩形（180 × 108）
        let outer = cells
            .iter()
            .map(|cell| {
                crate::engine::geom::Bounds::from_rect(cell.x, cell.y, cell.width, cell.height)
            })
            .reduce(|a, b| a.union(b))
            .expect("有单元格");
        assert_eq!(
            outer,
            crate::engine::geom::Bounds::from_rect(20.0, 30.0, 180.0, 108.0)
        );
        // 正文格无填充
        assert!(cells.iter().all(|cell| cell.fill.is_none()));
        // 一步撤销撤掉整张表，重做原样回来
        let after_undo = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert!(after_undo.items.is_empty(), "一步撤销就撤掉整张表");
        let after_redo = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
        assert_eq!(shapes(&after_redo).len(), 6);
    }

    #[test]
    fn the_header_row_is_tinted_and_bold() {
        let mut state = state();
        let scene = handle_table_insert(&mut state, request(2, 2, true)).expect("插入表格");
        let cells = shapes(&scene);
        // 渲染项按插入顺序：前两格是表头行
        let header: Vec<_> = cells.iter().filter(|cell| cell.y == 30.0).collect();
        let body: Vec<_> = cells.iter().filter(|cell| cell.y == 66.0).collect();
        assert_eq!(header.len(), 2);
        assert_eq!(body.len(), 2);
        for cell in &header {
            assert!(cell.fill.is_some(), "表头格应有浅色底");
            assert!(
                cell.text_style.as_ref().is_some_and(|style| style.bold),
                "表头文字应加粗"
            );
        }
        for cell in &body {
            assert!(cell.fill.is_none(), "正文格无填充");
            assert!(
                !cell.text_style.as_ref().is_some_and(|style| style.bold),
                "正文文字不加粗"
            );
        }
    }

    #[test]
    fn follows_the_requested_theme_for_the_header() {
        let mut state = state();
        let mut req = request(1, 2, true);
        req.theme = Some("business".to_string());
        let scene = handle_table_insert(&mut state, req).expect("插入表格");
        // 商务主题的填充第一档是浅蓝
        assert!(shapes(&scene)
            .iter()
            .all(|cell| cell.fill.as_deref() == Some("#e8f1fd")));
        // 未知主题退回默认主题，不报错
        let mut fresh = EngineState::in_memory();
        handle_doc_new(&mut fresh, NewDocRequest::default()).expect("新建文档");
        let mut req = request(1, 1, true);
        req.theme = Some("nope".to_string());
        let scene = handle_table_insert(&mut fresh, req).expect("未知主题按默认");
        assert_eq!(shapes(&scene)[0].fill.as_deref(), Some("#d1e8ff"));
    }

    #[test]
    fn keeps_the_model_fill_none_for_body_cells() {
        let mut state = state();
        handle_table_insert(&mut state, request(2, 2, false)).expect("插入表格");
        let page = active_page(state.editor.as_ref().expect("有编辑器")).expect("有页面");
        for element in &page.elements {
            let Element::Shape(shape) = element else {
                panic!("表格由图形组成");
            };
            assert_eq!(shape.style.fill.kind, FillKind::None);
            assert_eq!(shape.base.width, 90.0);
            assert_eq!(shape.base.height, 36.0);
            assert_eq!(
                shape.base.group_id.as_deref(),
                page.elements[0].base().group_id.as_deref()
            );
        }
    }

    #[test]
    fn rejects_out_of_range_sizes_without_touching_the_document() {
        let mut state = state();
        for (rows, cols) in [(0, 1), (1, 0), (21, 1), (1, 21)] {
            let err = handle_table_insert(&mut state, request(rows, cols, false))
                .expect_err("越界应当拒绝");
            assert_eq!(err.code(), "invalid_input", "{rows}×{cols}");
        }
        let page = active_page(state.editor.as_ref().expect("有编辑器")).expect("有页面");
        assert!(page.elements.is_empty(), "失败的插入不改文档");
        let editor = state.editor.as_ref().expect("有编辑器");
        assert!(!editor.history.can_undo(), "失败的插入不入撤销栈");
    }

    #[test]
    fn rejects_a_broken_rectangle() {
        let mut state = state();
        let mut req = request(1, 1, false);
        req.width = 0.0;
        assert_eq!(
            handle_table_insert(&mut state, req)
                .expect_err("零宽应当拒绝")
                .code(),
            "invalid_input"
        );
    }
    fn edit_grid(
        state: &mut EngineState,
        group: &str,
        action: table::TableAction,
    ) -> AppResult<SceneDto> {
        use crate::engine::dto::{ArrangeAction, ArrangeRequest};
        crate::commands::arrange::handle_arrange(
            state,
            ArrangeRequest {
                transform_target: None,
                action: ArrangeAction::Table {
                    group: group.into(),
                    action,
                },
                zoom: 1.,
            },
        )
    }

    fn arrange(state: &mut EngineState, action: crate::engine::dto::ArrangeAction) -> SceneDto {
        crate::commands::arrange::handle_arrange(
            state,
            crate::engine::dto::ArrangeRequest {
                transform_target: None,
                action,
                zoom: 1.,
            },
        )
        .unwrap()
    }

    fn fit_text(state: &mut EngineState) -> SceneDto {
        crate::commands::style::handle_text_style_set(
            state,
            crate::engine::dto::TextStyleRequest {
                editing_id: None,
                auto_fit: Some(crate::engine::model::AutoFit::ResizeShape),
                style: Default::default(),
                zoom: 1.,
                wrap: None,
            },
        )
        .unwrap()
    }

    fn write_cell(state: &mut EngineState, id: &str, content: &str) -> SceneDto {
        crate::commands::style::handle_text_commit(
            state,
            crate::engine::dto::TextCommitRequest {
                id: id.into(),
                content: content.into(),
                zoom: 1.,
            },
        )
        .unwrap()
    }

    const LONG_VALUE: &str = "一\n二\n三\n四\n五\n六\n七\n八\n九\n十";

    #[test]
    fn automatic_row_height_keeps_the_anchor_and_undo_restores_all_cells() {
        use table::TableAction::Insert;
        for fit_first in [true, false] {
            let mut state = state();
            let grid = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
            let id = &grid.items[0].id;
            state.editor.as_mut().unwrap().selection = vec![id.clone()];
            let (before, after) = if fit_first {
                (fit_text(&mut state), write_cell(&mut state, id, LONG_VALUE))
            } else {
                (write_cell(&mut state, id, LONG_VALUE), fit_text(&mut state))
            };
            let first = &after.items[0];
            assert!(first.height > 36.);
            assert_eq!(first.y, grid.items[0].y);
            assert_eq!(after.items[1].height, first.height);
            assert!((after.items[2].y - first.y - first.height).abs() < 1e-6);
            assert_eq!(after.items[2].height, 36.);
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
            let group = first.group_id.as_deref().unwrap();
            edit_grid(
                &mut state,
                group,
                Insert {
                    column: false,
                    index: 1,
                },
            )
            .unwrap();
        }
    }

    #[test]
    fn merged_text_fills_only_the_missing_height_in_rotated_rows() {
        use table::TableAction::{Merge, Split, Write};
        let mut state = state();
        let grid = handle_table_insert(
            &mut state,
            TableInsertRequest {
                x: 200.,
                y: 200.,
                ..request(3, 2, false)
            },
        )
        .unwrap();
        let group = grid.items[0].group_id.as_deref().unwrap();
        fit_text(&mut state);
        edit_grid(
            &mut state,
            group,
            Merge {
                row: 0,
                col: 0,
                bottom: 1,
                right: 0,
            },
        )
        .unwrap();
        arrange(
            &mut state,
            crate::engine::dto::ArrangeAction::SetRotation { degrees: 37. },
        );
        let scene = edit_grid(
            &mut state,
            group,
            Write {
                row: 0,
                col: 0,
                values: vec![
                    vec![LONG_VALUE.into(), "一\n二\n三\n四".into()],
                    vec![String::new(), "二".into()],
                ],
            },
        )
        .unwrap();
        let cell = |row, col| {
            scene
                .items
                .iter()
                .find(|i| {
                    i.table_cell
                        .as_ref()
                        .is_some_and(|s| (s.row, s.col) == (row, col))
                })
                .unwrap()
        };
        assert!(cell(0, 1).height > 36.);
        assert!(cell(1, 1).height > 36.);
        assert!((cell(0, 0).height - cell(0, 1).height - cell(1, 1).height).abs() < 1e-6);
        assert_eq!(cell(2, 0).height, 36.);
        let split = edit_grid(&mut state, group, Split { row: 0, col: 0 }).unwrap();
        assert_eq!(split.items.len(), 6);
        assert!(split.items.iter().all(|i| i.rotation == 37.));
        for item in &split.items {
            let row = item.table_cell.as_ref().unwrap().row;
            assert!((item.height - cell(row, 1).height).abs() < 1e-6);
        }
    }

    #[test]
    fn row_grows_with_font_and_padding_but_does_not_shrink_on_clear() {
        use crate::engine::dto::{TextStylePatch, TextStyleRequest};
        let mut state = state();
        let grid = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
        let first = &grid.items[0];
        state.editor.as_mut().unwrap().selection = vec![first.id.clone()];
        fit_text(&mut state);
        write_cell(&mut state, &first.id, "一");
        let styled = crate::commands::style::handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    font_size: Some(48.),
                    ..Default::default()
                },
                zoom: 1.,
                auto_fit: None,
                wrap: None,
            },
        )
        .unwrap();
        assert!(styled.items[0].height > 36.);
        assert_eq!(styled.items[0].height, styled.items[1].height);
        let padded = edit_grid(
            &mut state,
            first.group_id.as_deref().unwrap(),
            table::TableAction::Format {
                row: 0,
                col: 0,
                bottom: 0,
                right: 0,
                mode: table::TableFormat::PadWide,
                color: String::new(),
            },
        )
        .unwrap();
        assert!((padded.items[0].height - styled.items[0].height - 8.).abs() < 1e-6);
        assert_eq!(padded.items[0].height, padded.items[1].height);
        let cleared = write_cell(&mut state, &first.id, "");
        assert_eq!(cleared.items[0].height, padded.items[0].height);
    }

    #[test]
    fn blocked_reflow_keeps_text_but_never_tears_the_grid() {
        for (index, lock_height) in [(1, true), (2, false)] {
            let mut state = state();
            let grid = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
            fit_text(&mut state);
            let Element::Shape(s) =
                &mut state.editor.as_mut().unwrap().doc.pages[0].elements[index]
            else {
                panic!()
            };
            s.base.protection.height = lock_height;
            s.base.protection.y = !lock_height;
            let after = write_cell(&mut state, &grid.items[0].id, LONG_VALUE);
            assert_eq!(after.items[0].raw_text.as_deref(), Some(LONG_VALUE));
            for (a, b) in grid.items.iter().zip(after.items.iter()) {
                assert_eq!((a.y, a.height), (b.y, b.height));
            }
        }
    }

    #[test]
    fn replacements_in_all_scopes_keep_the_row_editable() {
        use crate::engine::dto::{ReplaceScope, TextReplaceRequest};
        for scope in [ReplaceScope::Current, ReplaceScope::Page, ReplaceScope::All] {
            let mut state = state();
            let grid = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
            fit_text(&mut state);
            let id = &grid.items[0].id;
            let original = write_cell(&mut state, id, "旧");
            let after = crate::commands::text_find::handle_text_replace(
                &mut state,
                TextReplaceRequest {
                    query: "旧".into(),
                    replacement: LONG_VALUE.into(),
                    scope,
                    element_id: Some(id.clone()),
                    start: Some(0),
                    case_sensitive: false,
                    whole_word: false,
                    zoom: 1.,
                },
            )
            .unwrap();
            assert!(after.items[0].height > 36.);
            assert_eq!(after.items[0].height, after.items[1].height);
            assert_eq!(
                handle_undo(&mut state, SceneRequest { zoom: 1. })
                    .unwrap()
                    .items,
                original.items
            );
        }
    }

    #[test]
    fn numeric_transform_preserves_merged_spans_and_rotation_center() {
        use crate::engine::dto::ArrangeAction::*;
        use table::TableAction::{Merge, Size, Split};
        let mut state = state();
        // 在纸面内部测试，避免页面自动扩展改变文档原点。
        let table = handle_table_insert(
            &mut state,
            TableInsertRequest {
                y: 180.,
                ..request(2, 2, true)
            },
        )
        .unwrap();
        let group = table.items[0].group_id.as_deref().unwrap();
        edit_grid(
            &mut state,
            group,
            Size {
                column: true,
                index: 1,
                end: None,
                value: 60.,
            },
        )
        .unwrap();
        let merged = edit_grid(
            &mut state,
            group,
            Merge {
                row: 0,
                col: 0,
                bottom: 0,
                right: 1,
            },
        )
        .unwrap();
        state.editor.as_mut().unwrap().selection = vec![merged.items[2].id.clone()];
        let resized = arrange(
            &mut state,
            SetSize {
                width: Some(300.),
                height: Some(108.),
                keep_ratio: Some(false),
            },
        );
        assert_eq!(resized.items[0].width, 300.);
        assert_eq!(resized.items[1].width, 180.);
        assert_eq!(resized.items[2].width, 120.);
        let (origin, w, h) = resized.selection.unwrap().table_metrics.unwrap();
        assert_eq!((origin.x, origin.y, w, h), (20., 180., 300., 108.));
        let rotated = arrange(&mut state, SetRotation { degrees: 37. });
        let (origin, w, h) = rotated.selection.unwrap().table_metrics.unwrap();
        assert!((w - 300.).abs() < 1e-6 && (h - 108.).abs() < 1e-6);
        assert!(origin.x < 20. && origin.y < 180.);
        assert!(rotated.items.iter().all(|i| i.rotation == 37.));
        let scaled = arrange(
            &mut state,
            SetSize {
                width: Some(150.),
                height: None,
                keep_ratio: Some(true),
            },
        );
        let (origin, w, h) = scaled.selection.unwrap().table_metrics.unwrap();
        assert!((w - 150.).abs() < 1e-6 && (h - 54.).abs() < 1e-6);
        let (sin, cos) = 37f64.to_radians().sin_cos();
        assert!((origin.x + (w * cos + h * sin) / 2. - 170.).abs() < 1e-6);
        assert!((origin.y + (w * sin + h * cos) / 2. - 234.).abs() < 1e-6);
        let split = edit_grid(&mut state, group, Split { row: 0, col: 0 }).unwrap();
        assert_eq!(split.items.len(), 4);
        for item in &split.items {
            let span = item.table_cell.as_ref().unwrap();
            let expected = if span.col == 0 { 90. } else { 60. };
            assert!((item.width - expected).abs() < 1e-6);
            assert!((item.height - 27.).abs() < 1e-6);
        }
        for expected in [scaled.items, rotated.items, resized.items, merged.items] {
            assert_eq!(
                handle_undo(&mut state, SceneRequest { zoom: 1. })
                    .unwrap()
                    .items,
                expected
            );
        }
    }

    #[test]
    fn minimum_table_size_keeps_merged_columns_splittable_and_the_anchor_stable() {
        use crate::commands::edit::{handle_gesture_begin, handle_gesture_end};
        use crate::engine::dto::{ArrangeAction, GestureBeginRequest, GestureKind, GesturePoint};
        use crate::engine::geom::handles::Handle;
        use table::TableAction::{Merge, Size, Split};
        let mut state = state();
        let grid = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
        let group = grid.items[0].group_id.as_deref().unwrap();
        edit_grid(
            &mut state,
            group,
            Size {
                column: true,
                index: 1,
                end: None,
                value: 60.,
            },
        )
        .unwrap();
        let merged = edit_grid(
            &mut state,
            group,
            Merge {
                row: 0,
                col: 0,
                bottom: 1,
                right: 1,
            },
        )
        .unwrap();
        let before = &merged.items[0];
        let near = |a: f64, b: f64| assert!((a - b).abs() < 1e-7, "{a} != {b}");
        near(before.width, 150.);
        for linked in [false, true] {
            // 不锁比例时 60pt 一列先到下限。锁比例时 36pt 的行先到下限。
            let k = if linked { 1. / 36. } else { 1. / 60. };
            let sized = arrange(
                &mut state,
                ArrangeAction::SetSize {
                    width: Some(1.),
                    height: None,
                    keep_ratio: Some(linked),
                },
            );
            let cell = &sized.items[0];
            near(cell.width, 150. * k);
            near(cell.height, if linked { 2. } else { 72. });
            near(cell.x + cell.width / 2., before.x + 75.);
            near(cell.y + cell.height / 2., before.y + 36.);
            let split = edit_grid(&mut state, group, Split { row: 0, col: 0 }).unwrap();
            assert_eq!(split.items.len(), 4);
            for item in &split.items {
                let column = item.table_cell.as_ref().unwrap().col;
                near(item.width, [90., 60.][column] * k);
                near(item.height, if linked { 1. } else { 36. });
            }
            for expected in [&sized, &merged] {
                assert_eq!(
                    handle_undo(&mut state, SceneRequest { zoom: 1. })
                        .unwrap()
                        .items,
                    expected.items
                );
            }
        }
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Resize {
                    handle: Handle::E,
                    target: None,
                },
                x: before.x + 150.,
                y: before.y + 36.,
                zoom: 1.,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .unwrap();
        let drag = handle_gesture_end(
            &mut state,
            GesturePoint {
                x: before.x - 100.,
                y: before.y + 36.,
                shift: false,
                zoom: 1.,
                alt: None,
                snap: Some(false),
                hide_ruler_guides: None,
            },
        )
        .unwrap();
        near(drag.items[0].x, before.x);
        near(drag.items[0].width, 2.5);
        assert_eq!(
            handle_undo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            merged.items
        );
        assert_eq!(
            handle_redo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            drag.items
        );
    }

    #[test]
    fn mixed_grouping_skips_grid_and_excludes_protected_units() {
        use crate::engine::dto::ArrangeAction::*;
        let mut state = state();
        let grid = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
        assert_eq!(grid.selection.unwrap().group_actions, Some((false, false)));
        for action in [Group, Ungroup] {
            let result = arrange(&mut state, action);
            assert_eq!(result.items, grid.items);
            assert_eq!(result.history, grid.history);
        }
        let editor = state.editor.as_mut().unwrap();
        for x in [350., 460.] {
            let shape = ShapeElement::new(x, 50., 60., 45., ShapeKind::Rectangle);
            editor.selection.push(shape.base.id.clone());
            editor.doc.pages[0].elements.push(Element::Shape(shape));
        }
        let grouped = arrange(&mut state, Group);
        assert_eq!(grouped.items[..4], grid.items);
        assert_eq!(
            grouped.selection.unwrap().group_actions,
            Some((false, true))
        );
        assert!(grouped.items[4].group_id.is_some());
        assert_eq!(grouped.items[4].group_id, grouped.items[5].group_id);
        let again = arrange(&mut state, Group);
        assert_eq!(grouped.history, again.history);
        let split = arrange(&mut state, Ungroup);
        assert_eq!(split.items[..4], grid.items);
        assert!(split.items[4..].iter().all(|i| i.group_id.is_none()));
        assert_eq!(split.selection.unwrap().group_actions, Some((true, false)));
    }

    #[test]
    fn make_same_uses_whole_table_as_both_reference_and_target() {
        use crate::engine::dto::ArrangeAction::*;
        use crate::engine::ops::SameWhat;
        for table_last in [false, true] {
            let mut state = state();
            let grid = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
            let editor = state.editor.as_mut().unwrap();
            let mut shape = ShapeElement::new(450., 50., 120., 96., ShapeKind::Rectangle);
            shape.base.rotation = 32.;
            editor.selection.push(shape.base.id.clone());
            let index = if table_last { 0 } else { 4 };
            editor.doc.pages[0]
                .elements
                .insert(index, Element::Shape(shape));
            let sized = arrange(
                &mut state,
                MakeSame {
                    what: SameWhat::Size,
                },
            );
            let (w, h, angle) = if table_last {
                (180., 72., 0.)
            } else {
                (120., 96., 32.)
            };
            assert_eq!(
                (sized.items[index].width, sized.items[index].height),
                (w, h)
            );
            assert!(sized
                .items
                .iter()
                .filter(|i| i.table_cell.is_some())
                .all(|i| i.width == w / 2. && i.height == h / 2.));
            let rotated = arrange(
                &mut state,
                MakeSame {
                    what: SameWhat::Angle,
                },
            );
            assert!(rotated.items.iter().all(|i| i.rotation == angle));
            state.editor.as_mut().unwrap().selection = grid.selection.unwrap().ids;
            edit_grid(
                &mut state,
                grid.items[0].group_id.as_deref().unwrap(),
                table::TableAction::Insert {
                    column: false,
                    index: 1,
                },
            )
            .unwrap();
        }
    }

    #[test]
    fn protected_member_blocks_partial_numeric_transform() {
        use crate::engine::dto::ArrangeAction::*;
        let mut state = state();
        handle_table_insert(&mut state, request(2, 2, true)).unwrap();
        let cell = &mut state.editor.as_mut().unwrap().doc.pages[0].elements[3];
        let p = &mut crate::engine::protection::base_mut(cell).protection;
        p.width = true;
        p.rotation = true;
        let before = scene_snapshot(&state, 1.).unwrap();
        for action in [
            SetSize {
                width: Some(240.),
                height: None,
                keep_ratio: None,
            },
            SetRotation { degrees: 45. },
        ] {
            let after = arrange(&mut state, action);
            assert_eq!(after.items, before.items);
            assert_eq!(after.history, before.history);
        }
    }

    #[test]
    fn partial_table_selection_keeps_grid_intact_on_drag_copy_and_nudge() {
        use crate::commands::edit::{
            handle_gesture_begin, handle_gesture_end, handle_selection_set,
        };
        use crate::engine::dto::{
            GestureBeginRequest, GestureKind, GesturePoint, SelectionSetRequest,
        };
        let mut state = state();
        let initial = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
        let whole = initial.selection.unwrap();
        assert!(whole.resizable && whole.rotatable);
        let select = |state: &mut EngineState| {
            handle_selection_set(
                state,
                SelectionSetRequest {
                    ids: vec![whole.ids[0].clone()],
                    nested: Some(true),
                    zoom: 1.,
                },
            )
            .unwrap()
            .selection
            .unwrap()
        };
        let cell = select(&mut state);
        assert!(!cell.resizable && !cell.rotatable);
        for kind in [
            GestureKind::Rotate { target: None },
            GestureKind::Resize {
                handle: crate::engine::geom::handles::Handle::Se,
                target: None,
            },
        ] {
            let scene = handle_gesture_begin(
                &mut state,
                GestureBeginRequest {
                    kind,
                    x: 60.,
                    y: 50.,
                    zoom: 1.,
                    copy: None,
                    recognize: None,
                    spring: None,
                },
            )
            .unwrap();
            assert!(scene.gesture_token.is_none());
        }
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 60.,
                y: 50.,
                zoom: 1.,
                copy: Some(true),
                recognize: None,
                spring: None,
            },
        )
        .unwrap();
        let copy = handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 310.,
                y: 50.,
                shift: false,
                zoom: 1.,
                alt: None,
                snap: Some(false),
                hide_ruler_guides: None,
            },
        )
        .unwrap();
        assert_eq!(copy.items.len(), 8);
        assert_eq!(copy.selection.unwrap().ids.len(), 4);
        assert_ne!(copy.items[0].group_id, copy.items[4].group_id);
        for (a, b) in copy.items[..4].iter().zip(&copy.items[4..]) {
            assert_eq!(a.table_cell, b.table_cell);
            assert_eq!(a.x + 250., b.x);
        }
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        select(&mut state);
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        if let Element::Shape(cell) = &mut page.elements[3] {
            cell.base.locked = true;
        }
        let moved = crate::commands::arrange::handle_arrange(
            &mut state,
            crate::engine::dto::ArrangeRequest {
                transform_target: None,
                zoom: 1.,
                action: crate::engine::dto::ArrangeAction::nudge(10., 3.),
            },
        )
        .unwrap();
        for (a, b) in moved.items.iter().zip(initial.items) {
            assert_eq!((a.x, a.y), (b.x, b.y));
        }
    }

    fn clipboard(state: &mut EngineState, action: crate::engine::dto::ClipboardAction) -> SceneDto {
        crate::commands::arrange::handle_clipboard(
            state,
            crate::engine::dto::ClipboardRequest {
                target: None,
                action,
                at: None,
                zoom: 1.,
            },
        )
        .unwrap()
    }

    #[test]
    fn cutting_a_cell_keeps_its_edges_and_restores_contents_in_one_step() {
        use crate::commands::edit::handle_element_delete;
        use crate::engine::dto::{ClipboardAction, ConnectorInsertRequest, DeleteRequest};
        use crate::engine::geom::Point;
        use crate::engine::model::ConnectorKind;
        let mut state = state();
        let grid = handle_table_insert(&mut state, request(2, 2, true)).unwrap();
        let group = grid.items[0].group_id.as_deref().unwrap();
        edit_grid(
            &mut state,
            group,
            table::TableAction::Paste {
                row: 1,
                col: 1,
                text: "021".into(),
            },
        )
        .unwrap();
        let before = crate::commands::arrange::handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(200., 84.),
                end: Point::new(320., 84.),
                connector: ConnectorKind::Straight,
                zoom: 1.,
            },
        )
        .unwrap();
        state.editor.as_mut().unwrap().selection = vec![grid.items[3].id.clone()];
        let cut = clipboard(&mut state, ClipboardAction::Cut);
        assert_eq!(cut.items.len(), 5);
        assert_eq!(cut.items[3].raw_text.as_deref(), Some(""));
        assert_eq!(cut.items[4], before.items[4]);
        assert_eq!(cut.items[3].table_cell, before.items[3].table_cell);
        // 只清了格子、一个元素都没删：这一步是「清空单元格」（数量是清空的格数），不是「剪切元素」
        let step = &cut.history.as_ref().expect("摘要").undo[0];
        assert_eq!(step.kind, HistoryKind::TableClear);
        assert_eq!(step.count, 1);
        // 撤销之后选中的是内容被清空的那一格；重做原样回来
        let undone = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undone.items, before.items);
        assert_eq!(undone.selection.unwrap().ids, [grid.items[3].id.clone()]);
        let redone = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(redone.items, cut.items);
        assert_eq!(redone.selection.unwrap().ids, [grid.items[3].id.clone()]);
        let empty = handle_element_delete(&mut state, DeleteRequest { zoom: 1. }).unwrap();
        assert_eq!(empty.history, cut.history);
        let pasted = clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(pasted.items.len(), 6);
        assert_eq!(pasted.items[5].raw_text.as_deref(), Some("021"));
        let span = pasted.items[5].table_cell.as_ref().unwrap();
        assert_eq!((span.row, span.col), (0, 0));
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(
            handle_undo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            before.items
        );
        state.editor.as_mut().unwrap().selection = grid.selection.unwrap().ids;
        let removed = handle_element_delete(&mut state, DeleteRequest { zoom: 1. }).unwrap();
        assert!(removed.items.is_empty());
        assert_eq!(
            handle_undo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            before.items
        );
    }

    #[test]
    fn deleting_cells_of_a_partial_table_is_recorded_as_clearing_cells() {
        // Delete 键只清格子：种类是「清空单元格」、数量是清掉的格数，撤销后选中这几格
        use crate::commands::edit::handle_element_delete;
        use crate::engine::dto::DeleteRequest;
        let mut state = state();
        let grid = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
        let group = grid.items[0].group_id.as_deref().unwrap();
        edit_grid(
            &mut state,
            group,
            table::TableAction::Paste {
                row: 0,
                col: 0,
                text: "A\tB\nC\tD".into(),
            },
        )
        .unwrap();
        let before = scene_snapshot(&state, 1.).unwrap();
        let picked: Vec<_> = grid.items[..3].iter().map(|i| i.id.clone()).collect();
        state.editor.as_mut().unwrap().selection = picked.clone();
        let deleted = handle_element_delete(&mut state, DeleteRequest { zoom: 1. }).unwrap();
        assert_eq!(deleted.items.len(), 4, "格子都还在，只清了文字");
        assert_eq!(
            deleted
                .items
                .iter()
                .map(|i| i.raw_text.as_deref().unwrap())
                .collect::<Vec<_>>(),
            ["", "", "", "D"]
        );
        let step = &deleted.history.as_ref().unwrap().undo[0];
        assert_eq!(step.kind, HistoryKind::TableClear);
        assert_eq!(step.count, 3, "数量是清掉的格数");
        let restored = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(restored.items, before.items);
        assert_eq!(restored.selection.unwrap().ids, picked);
    }

    #[test]
    fn mixed_delete_clears_only_editable_cells_and_restores_order() {
        use crate::commands::edit::handle_element_delete;
        use crate::engine::dto::DeleteRequest;
        let mut state = state();
        let first = handle_table_insert(&mut state, request(1, 1, false)).unwrap();
        let grid = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
        let group = grid.items[1].group_id.as_deref().unwrap();
        edit_grid(
            &mut state,
            group,
            table::TableAction::Paste {
                row: 0,
                col: 0,
                text: "A\tB\nC\tD".into(),
            },
        )
        .unwrap();
        let editor = state.editor.as_mut().unwrap();
        let items = &mut editor.doc.pages[0].elements;
        if let Element::Shape(cell) = &mut items[1] {
            cell.base.protection.text = true;
        }
        if let Element::Shape(cell) = &mut items[2] {
            cell.base.protection.delete = true;
        }
        editor.selection = grid.items[..4].iter().map(|i| i.id.clone()).collect();
        let before = scene_snapshot(&state, 1.).unwrap();
        let deleted = handle_element_delete(&mut state, DeleteRequest { zoom: 1. }).unwrap();
        assert_eq!(
            deleted
                .items
                .iter()
                .map(|i| i.raw_text.as_deref().unwrap())
                .collect::<Vec<_>>(),
            ["A", "B", "", "D"]
        );
        assert!(deleted.items.iter().all(|i| i.id != first.items[0].id));
        assert_eq!(deleted.history.as_ref().unwrap().undo[0].count, 2);
        // 混选（既删了元素又清了格子）：仍是「删除」，不归到「清空单元格」
        assert_eq!(
            deleted.history.as_ref().unwrap().undo[0].kind,
            HistoryKind::Delete
        );
        let restored = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(restored.items, before.items);
        assert_eq!(
            restored.selection.unwrap().ids,
            [first.items[0].id.clone(), grid.items[3].id.clone()]
        );
        let redone = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(redone.items, deleted.items);
        assert_eq!(
            redone.selection.unwrap().ids,
            std::slice::from_ref(&grid.items[3].id)
        );
        state.editor.as_mut().unwrap().selection = grid.selection.unwrap().ids;
        let blocked = handle_element_delete(&mut state, DeleteRequest { zoom: 1. }).unwrap();
        assert_eq!(blocked.items, deleted.items);
        assert_eq!(blocked.history, deleted.history);
    }

    #[test]
    fn copied_merged_ranges_are_rebased_and_sparse_cells_stay_independently_editable() {
        use crate::engine::dto::ClipboardAction;
        let mut state = state();
        let grid = handle_table_insert(&mut state, request(3, 3, false)).unwrap();
        let group = grid.items[0].group_id.as_deref().unwrap();
        let merged = edit_grid(
            &mut state,
            group,
            table::TableAction::Merge {
                row: 1,
                col: 1,
                bottom: 1,
                right: 2,
            },
        )
        .unwrap();
        state.editor.as_mut().unwrap().selection = merged
            .items
            .iter()
            .filter(|i| {
                i.table_cell
                    .as_ref()
                    .is_some_and(|c| c.row >= 1 && c.col >= 1)
            })
            .map(|i| i.id.clone())
            .collect();
        let copy = clipboard(&mut state, ClipboardAction::Duplicate);
        let block = &copy.items[merged.items.len()..];
        assert_eq!(block.len(), 3);
        let span = block[0].table_cell.as_ref().unwrap();
        assert_eq!((span.row, span.col, span.widths.len()), (0, 0, 2));
        let split = edit_grid(
            &mut state,
            block[0].group_id.as_deref().unwrap(),
            table::TableAction::Split { row: 0, col: 0 },
        )
        .unwrap();
        assert_eq!(split.items.len(), copy.items.len() + 1);
        state.editor.as_mut().unwrap().selection = vec![
            merged.items[0].id.clone(),
            merged.items.last().unwrap().id.clone(),
        ];
        clipboard(&mut state, ClipboardAction::Copy);
        let pasted = clipboard(&mut state, ClipboardAction::Paste);
        let pair = &pasted.items[split.items.len()..];
        assert_eq!(pair.len(), 2);
        assert_ne!(pair[0].group_id, pair[1].group_id);
        for item in pair {
            state.editor.as_mut().unwrap().selection = vec![item.id.clone()];
            edit_grid(
                &mut state,
                item.group_id.as_deref().unwrap(),
                table::TableAction::Insert {
                    column: false,
                    index: 1,
                },
            )
            .unwrap();
        }
    }

    #[test]
    fn range_operations_expand_single_selection_and_keep_history_atomic() {
        use table::{TableAction::*, TableAggregate::*};
        let mut state = state();
        let initial = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
        let group = initial.items[0].group_id.as_deref().unwrap();
        state.editor.as_mut().unwrap().selection = vec![initial.items[1].id.clone()];
        let data = edit_grid(
            &mut state,
            group,
            Write {
                row: 0,
                col: 0,
                values: vec![
                    vec!["a\tb\n001".into(), "0.1".into()],
                    vec!["".into(), " 0.2 ".into()],
                    vec!["end".into(), "8".into()],
                ],
            },
        )
        .unwrap();
        assert_eq!(data.items.len(), 6);
        for (operation, expected) in [(Sum, "0.3"), (Average, "0.15"), (Min, "0.1"), (Max, "0.2")] {
            let result = edit_grid(
                &mut state,
                group,
                Aggregate {
                    row: 0,
                    col: 0,
                    bottom: 1,
                    right: 1,
                    operation,
                },
            )
            .unwrap();
            assert_eq!(result.items.len(), 8);
            assert!(result.items.iter().any(|item| item
                .table_cell
                .as_ref()
                .is_some_and(|s| s.row == 2 && s.col == 1)
                && item.raw_text.as_deref() == Some(expected)));
            let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(undo.items, data.items);
            state.editor.as_mut().unwrap().selection = vec![initial.items[1].id.clone()];
        }
        let before = edit_grid(
            &mut state,
            group,
            Size {
                end: None,
                column: true,
                index: 0,
                value: 110.,
            },
        )
        .unwrap();
        let equal = edit_grid(
            &mut state,
            group,
            Distribute {
                column: true,
                start: 0,
                end: 1,
            },
        )
        .unwrap();
        assert!(equal.items.iter().all(|i| i.width == 100.));
        assert_eq!(
            handle_undo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            before.items
        );
    }

    #[test]
    fn range_conflicts_cannot_partially_write_cells() {
        use table::{TableAction::*, TableAggregate};
        let mut state = state();
        let initial = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
        let group = initial.items[0].group_id.as_deref().unwrap();
        edit_grid(
            &mut state,
            group,
            Merge {
                row: 0,
                col: 0,
                bottom: 0,
                right: 1,
            },
        )
        .unwrap();
        let matrix = |s: &str| Write {
            row: 0,
            col: 0,
            values: vec![vec!["001".into(), s.into()]],
        };
        let written = edit_grid(&mut state, group, matrix("")).unwrap();
        assert_eq!(written.items[0].raw_text.as_deref(), Some("001"));
        for action in [
            matrix("unexpected"),
            Write {
                row: 0,
                col: 0,
                values: vec![vec!["x".into()]],
            },
            Write {
                row: 1,
                col: 1,
                values: vec![vec![String::new(); 20]],
            },
            Aggregate {
                row: 0,
                col: 0,
                bottom: 0,
                right: 1,
                operation: TableAggregate::Sum,
            },
            Aggregate {
                row: 1,
                col: 0,
                bottom: 1,
                right: 1,
                operation: TableAggregate::Max,
            },
            Distribute {
                column: true,
                start: 0,
                end: usize::MAX,
            },
        ] {
            assert!(edit_grid(&mut state, group, action).is_err());
        }
        let scene = scene_snapshot(&state, 1.).unwrap();
        assert_eq!(scene.items, written.items);
        assert_eq!(scene.history, written.history);
    }

    #[test]
    fn formatting_uses_range_edges_and_keeps_cell_interior_pickable() {
        use table::{TableAction::Format, TableFormat as FormatMode};
        let mut state = state();
        let initial = handle_table_insert(&mut state, request(3, 3, false)).unwrap();
        let group = initial.items[0].group_id.as_deref().unwrap();
        let action = |mode| Format {
            row: 0,
            col: 0,
            bottom: 2,
            right: 2,
            mode,
            color: "#eedddd".into(),
        };
        let outside = edit_grid(&mut state, group, action(FormatMode::Outside)).unwrap();
        let edges: Vec<_> = outside
            .items
            .iter()
            .map(|i| i.table_cell.as_ref().unwrap().edges.unwrap())
            .collect();
        assert_eq!(edges, [9, 1, 3, 8, 0, 2, 12, 4, 6]);
        assert_eq!(outside.items[4].stroke_width, 0.);
        assert!(outside.items[0].stroke_outline.is_some());
        let page = &state.editor.as_ref().unwrap().doc.pages[0];
        let middle = &page.elements[4];
        assert!(crate::commands::edit::hit_element(
            page,
            middle,
            crate::engine::geom::element_center(middle.base()),
            1.
        ));
        let diagonal = edit_grid(&mut state, group, action(FormatMode::DiagonalUp)).unwrap();
        assert!(diagonal.items[4].stroke_outline.is_some());
        let wide = edit_grid(&mut state, group, action(FormatMode::PadWide)).unwrap();
        assert_eq!(wide.items[4].text_box.min_x, 4.);
        let padded = edit_grid(&mut state, group, action(FormatMode::PadNone)).unwrap();
        assert_eq!(padded.items[4].text_box.min_x, -4.);
        let bands = edit_grid(&mut state, group, action(FormatMode::BandColumns)).unwrap();
        assert_eq!(bands.items[0].fill.as_deref(), Some("#eedddd"));
        assert_eq!(bands.items[1].fill, None);
        assert_eq!(bands.items[2].fill, bands.items[0].fill);
        let header = edit_grid(&mut state, group, action(FormatMode::Header)).unwrap();
        assert!(header.items[1].text_style.as_ref().unwrap().bold);
        assert!(!header.items[4].text_style.as_ref().unwrap().bold);
        assert_eq!(
            handle_undo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            bands.items
        );
    }

    #[test]
    fn removing_shared_edges_checks_neighbour_protection() {
        let mut state = state();
        let initial = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
        let group = initial.items[0].group_id.as_deref().unwrap();
        let clear = table::TableAction::Format {
            row: 0,
            col: 0,
            bottom: 0,
            right: 0,
            mode: table::TableFormat::None,
            color: String::new(),
        };
        crate::engine::protection::base_mut(
            &mut state.editor.as_mut().unwrap().doc.pages[0].elements[1],
        )
        .protection
        .style = true;
        assert!(edit_grid(&mut state, group, clear.clone()).is_err());
        assert_eq!(scene_snapshot(&state, 1.).unwrap().history, initial.history);
        crate::engine::protection::base_mut(
            &mut state.editor.as_mut().unwrap().doc.pages[0].elements[1],
        )
        .protection
        .style = false;
        let changed = edit_grid(&mut state, group, clear).unwrap();
        assert_eq!(changed.items[1].table_cell.as_ref().unwrap().edges, Some(7));
        assert_eq!(
            changed.items[2].table_cell.as_ref().unwrap().edges,
            Some(14)
        );
        assert_eq!(changed.items[3].table_cell.as_ref().unwrap().edges, None);
    }

    #[test]
    fn rotated_grid_preserves_local_origin_and_cell_directions() {
        use crate::engine::dto::{ArrangeAction, ArrangeRequest};
        use crate::engine::geom::{to_document, Point};
        use table::TableAction::*;
        for degrees in [37., 90., 180., 270.] {
            let mut state = state();
            // 在页内检查锚点，避免向左或向上扩页引起整页平移。
            let initial = handle_table_insert(
                &mut state,
                TableInsertRequest {
                    x: 150.,
                    y: 350.,
                    ..request(2, 3, false)
                },
            )
            .unwrap();
            let group = initial.items[0].group_id.as_deref().unwrap();
            crate::commands::arrange::handle_arrange(
                &mut state,
                ArrangeRequest {
                    transform_target: None,
                    action: ArrangeAction::Rotate { degrees },
                    zoom: 1.,
                },
            )
            .unwrap();
            let origin = |state: &EngineState| {
                let page = &state.editor.as_ref().unwrap().doc.pages[0];
                to_document(page.elements[0].base(), Point::ZERO)
            };
            let anchor = origin(&state);
            for action in [
                Merge {
                    row: 0,
                    col: 0,
                    bottom: 1,
                    right: 1,
                },
                Split { row: 0, col: 0 },
                Insert {
                    column: true,
                    index: 1,
                },
                Size {
                    end: None,
                    column: false,
                    index: 0,
                    value: 64.,
                },
                Distribute {
                    column: false,
                    start: 0,
                    end: 1,
                },
                Write {
                    row: 0,
                    col: 0,
                    values: vec![vec!["5".into()]],
                },
                Aggregate {
                    row: 0,
                    col: 0,
                    bottom: 0,
                    right: 0,
                    operation: table::TableAggregate::Sum,
                },
                Paste {
                    row: 0,
                    col: 0,
                    text: "a\tb\nc\td".into(),
                },
                Delete {
                    end: None,
                    column: true,
                    index: 2,
                },
            ] {
                let updated = edit_grid(&mut state, group, action).unwrap();
                assert!(updated
                    .items
                    .iter()
                    .all(|i| (i.rotation - degrees).abs() < 1e-6));
                assert!(origin(&state).dist(anchor) < 1e-6);
            }
            crate::engine::protection::base_mut(
                &mut state.editor.as_mut().unwrap().doc.pages[0].elements[1],
            )
            .rotation += 5.;
            assert!(edit_grid(
                &mut state,
                group,
                Insert {
                    column: false,
                    index: 1
                }
            )
            .is_err());
        }
    }

    #[test]
    fn ranges_resize_delete_and_undo_in_one_step() {
        use table::TableAction::*;
        let mut state = state();
        let initial = handle_table_insert(&mut state, request(3, 4, false)).unwrap();
        let group = initial.items[0].group_id.as_deref().unwrap();
        let merged = edit_grid(
            &mut state,
            group,
            Merge {
                row: 0,
                col: 0,
                bottom: 0,
                right: 2,
            },
        )
        .unwrap();
        let sized = edit_grid(
            &mut state,
            group,
            Size {
                column: true,
                index: 1,
                end: Some(2),
                value: 122.,
            },
        )
        .unwrap();
        assert_eq!(sized.items[0].width, merged.items[0].width / 3. + 244.);
        for action in [
            Delete {
                column: true,
                index: 0,
                end: Some(3),
            },
            Delete {
                column: false,
                index: 1,
                end: Some(usize::MAX),
            },
            Size {
                column: true,
                index: 2,
                end: Some(1),
                value: 40.,
            },
        ] {
            assert!(edit_grid(&mut state, group, action).is_err());
            assert_eq!(scene_snapshot(&state, 1.).unwrap().items, sized.items);
        }
        let result = edit_grid(
            &mut state,
            group,
            Delete {
                column: true,
                index: 1,
                end: Some(2),
            },
        )
        .unwrap();
        assert_eq!(result.items.len(), 6);
        assert_eq!(result.items[0].id, merged.items[0].id);
        assert_eq!(result.items[0].width, merged.items[0].width / 3.);
        assert_eq!(
            handle_undo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            sized.items
        );
        assert_eq!(
            handle_undo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            merged.items
        );
    }

    #[test]
    fn spanning_columns_keep_sizes_and_reject_partial_edits_atomically() {
        use table::TableAction::*;
        let mut state = state();
        let initial = handle_table_insert(&mut state, request(2, 3, false)).unwrap();
        let group = initial.items[0].group_id.as_deref().unwrap();
        edit_grid(
            &mut state,
            group,
            Size {
                end: None,
                column: true,
                index: 1,
                value: 104.,
            },
        )
        .unwrap();
        let merged = edit_grid(
            &mut state,
            group,
            Merge {
                row: 0,
                col: 0,
                bottom: 1,
                right: 1,
            },
        )
        .unwrap();
        assert_eq!(merged.items.len(), 3);
        assert_eq!(merged.items[0].width, 194.);
        for action in [
            Merge {
                row: 0,
                col: 1,
                bottom: 0,
                right: 2,
            },
            Paste {
                row: 0,
                col: 0,
                text: "A\tB".into(),
            },
            Size {
                end: None,
                column: false,
                index: 3,
                value: 20.,
            },
            Insert {
                column: true,
                index: 200,
            },
        ] {
            assert!(edit_grid(&mut state, group, action).is_err());
            assert_eq!(scene_snapshot(&state, 1.).unwrap().items, merged.items);
        }
        let expanded = edit_grid(
            &mut state,
            group,
            Insert {
                column: true,
                index: 1,
            },
        )
        .unwrap();
        assert_eq!(expanded.items[0].width, 298.);
        let split = edit_grid(&mut state, group, Split { row: 0, col: 0 }).unwrap();
        assert_eq!(split.items.len(), 8);
        assert_eq!(split.items[0].width, 90.);
        assert_eq!(
            handle_undo(&mut state, SceneRequest { zoom: 1. })
                .unwrap()
                .items,
            expanded.items
        );
    }

    #[test]
    fn protected_table_is_unchanged_and_header_is_preserved() {
        use table::TableAction::*;
        let mut state = state();
        let initial = handle_table_insert(&mut state, request(2, 2, true)).unwrap();
        let group = initial.items[0].group_id.as_deref().unwrap();
        let editor = state.editor.as_mut().unwrap();
        let Element::Shape(b) = &mut editor.doc.pages[0].elements[1] else {
            panic!()
        };
        b.base.protection.text = true;
        b.base.protection.width = true;
        let before = scene_snapshot(&state, 1.).unwrap();
        for action in [
            Size {
                end: None,
                column: true,
                index: 1,
                value: 130.,
            },
            Paste {
                row: 0,
                col: 0,
                text: "A\tB".into(),
            },
            Delete {
                end: None,
                column: true,
                index: 1,
            },
        ] {
            assert!(edit_grid(&mut state, group, action).is_err());
            assert_eq!(scene_snapshot(&state, 1.).unwrap().items, before.items);
        }
        let inserted = edit_grid(
            &mut state,
            group,
            Insert {
                column: false,
                index: 1,
            },
        )
        .unwrap();
        assert_eq!(inserted.items.len(), 6);
        assert_eq!(inserted.items[0].fill, initial.items[0].fill);
    }

    #[test]
    fn merging_retargets_an_external_edge_and_row_removal_frees_only_that_end() {
        use crate::engine::dto::ConnectorInsertRequest;
        use crate::engine::geom::Point;
        use crate::engine::model::{ConnectorKind, Endpoint};
        use table::TableAction::*;
        let mut state = state();
        let initial = handle_table_insert(&mut state, request(2, 2, false)).unwrap();
        let group = initial.items[0].group_id.as_deref().unwrap();
        crate::commands::arrange::handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(200., 48.),
                end: Point::new(200., 84.),
                connector: ConnectorKind::Straight,
                zoom: 1.,
            },
        )
        .unwrap();
        state.editor.as_mut().unwrap().selection = initial.selection.unwrap().ids;
        let edge = |state: &EngineState| {
            state.editor.as_ref().unwrap().doc.pages[0]
                .elements
                .iter()
                .find_map(|e| match e {
                    Element::Connector(c) => Some((c.start.clone(), c.end.clone())),
                    _ => None,
                })
                .unwrap()
        };
        let original = edge(&state);
        assert!(
            matches!(&original.0,Endpoint::Port{element_id,..} if element_id==&initial.items[1].id)
        );
        edit_grid(
            &mut state,
            group,
            Merge {
                row: 0,
                col: 0,
                bottom: 0,
                right: 1,
            },
        )
        .unwrap();
        let merged = edge(&state);
        assert!(
            matches!(&merged.0,Endpoint::Port{element_id,..} if element_id==&initial.items[0].id)
        );
        edit_grid(
            &mut state,
            group,
            Delete {
                end: None,
                column: false,
                index: 0,
            },
        )
        .unwrap();
        let after = edge(&state);
        assert!(matches!(after.0, Endpoint::Free { .. }));
        assert_eq!(after.1, original.1);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(edge(&state), merged);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(edge(&state), original);
    }
}
