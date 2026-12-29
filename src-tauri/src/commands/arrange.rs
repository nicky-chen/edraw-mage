//! 排列类命令：全选、按类型选择、排列（微调 / 层级 / 翻转 / 锁定 / 组合 / 对齐分布）、剪贴板
//! （含与系统剪贴板互通的导出 / 导入）、页面操作、连接线插入。全部返回场景快照；改到文档的
//! 命令随后自动保存草稿。
//!
//! 微调和指针拖动按当前选区移动，允许组内编辑。其他排列操作在命令层扩展到整组。
//! 对齐、分布、层级调整把组合当一个单元：外接框取全体成员的，整组一起动。
//! 层级调整与取消组合遇到组里有锁定成员时整组不动（锁定的元素不跟着走）。
//! 对齐可以相对页面（单选也能用）；只选了锁定元素时排列操作是空变更、不报错。
//!
//! 保护清单（「锁定」下拉里逐项的保护，见 `engine::protection`）：锁定之下每个元素还可以单独保护
//! 某几个方面。命令遇到被保护的元素一律静默跳过（与锁定元素的处理一致）——只作用在未保护的那
//! 一部分上，全部被保护时是空变更、不报错、不入撤销栈。整组操作的口径：平移 / 对齐 / 分布 / 旋转
//! 按排列单元算，单元里任一成员的某一方面被保护，整个单元在这一方面不动（`units_allowing`）；
//! 取消组合看整个组（任一成员开着就不行）；删除、剪切只跳过被保护的那个元素。
//! `SetProtection` / `ClearProtection` 设置与清掉保护清单，走 `commit_change`、一步撤销。

use std::collections::HashSet;
use tauri::State;

use crate::commands::edit::{
    abandon_gesture, after_structural_change, connection_target, movable_selected, translate_wire,
};
use crate::commands::{
    active_page, commit_autosave, commit_change, commit_change_as, commit_change_record,
    commit_change_with_sections, editor_of_mut, expand_bulk_selection, prune_page_groups,
    scene_snapshot,
};
use crate::engine::dto::{
    ArrangeAction, ArrangeRequest, ArrangeTarget, ClipboardAction, ClipboardImportRequest,
    ClipboardRequest, ConnectedInsertRequest, ConnectorInsertRequest, ElementKindTag, PageAction,
    PageRequest, PasteBlock, SceneDto, SceneRequest, ScratchAddRequest, ScratchItem,
    ScratchPutRequest, ScratchRemoveRequest, SelectionKindRequest,
};
use crate::engine::geom::{element_center, rotate_vector, union_bounds, Bounds, Point};
use crate::engine::history_kind::HistoryKind;
use crate::engine::layers;
use crate::engine::model::{
    new_id, ConnectorElement, ConnectorKind, Element, ElementBase, Endpoint, LineStyle, Page,
    PageSize, PortRef, ShapeElement, TextElement, TextProps, TextStyle,
};
use crate::engine::ops;
use crate::engine::ports;
use crate::engine::protection::{base_mut, Protection, ProtectionAspect};
use crate::engine::render;
use crate::engine::stencil;
use crate::engine::text::TextMeasurer;
use crate::error::{AppError, AppResult};
use crate::store::{Editor, EngineState, SharedState};

/// 粘贴 / 再制时副本相对原件的错位（pt）：连续粘贴每次再错开一格。
const PASTE_OFFSET: f64 = 20.0;
/// 粘贴进来的纯文本按行拆成文本框时，相邻两行之间的间隔（pt）。
const TEXT_LINE_GAP: f64 = 4.0;
/// 「+」快速添加时新图形与来源之间留的间距（pt）。
const QUICK_ADD_GAP: f64 = 40.0;
/// 新图形离来源至少这么多个屏幕像素：「+」画在离图形边缘 18 屏幕像素处，缩得很小时
/// 40pt 撑不到一个按钮，新图形要再让开，才不会正好压在「+」上。
const QUICK_ADD_CLEAR_SCREEN: f64 = 40.0;
/// 「分散重叠」不给间距时两两之间留的间距（pt）。
const SPREAD_GAP: f64 = 16.0;

/// 全选当前页的未锁定元素（成组的按整组选）；藏着的层里的不算；「阻止选中」的也跳过——
/// 它对拾取而言等同于隐藏，全选不该把点不到的东西选中（程序设置的选择集 `selection_set` 不受此限）。
pub fn handle_selection_all(state: &mut EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        let ids: Vec<String> = page
            .elements
            .iter()
            .filter(|element| {
                !layers::is_locked(page, element)
                    && !layers::is_hidden(page, element)
                    && !crate::engine::groups::hidden_by_collapse(page, element)
                    && !element.base().protection.select
            })
            .map(|element| element.base().id.clone())
            .collect();
        // 折叠组只画出占位代表：先按整组扩开（跳过藏着的层里的、锁定的），再展开成全部成员——
        // 折叠组要整组一起动，藏在层里的成员也跟着（与点选占位框一致）
        let expanded = expand_bulk_selection(page, &ids);
        editor.selection = crate::engine::groups::expand_collapsed(page, &expanded);
    }
    scene_snapshot(state, req.zoom)
}

/// 「按类型选择」：选中当前页上指定种类的未锁定元素（成组的按整组选）；「阻止选中」的元素跳过
/// （同「全选」）。一种都没给就什么都不选。
pub fn handle_selection_by_kind(
    state: &mut EngineState,
    req: SelectionKindRequest,
) -> AppResult<SceneDto> {
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        if req.subtract == Some(true) {
            let selection = crate::engine::tree::subtract_kinds(
                page,
                &editor.selection,
                &req.kinds,
                req.nested.unwrap_or(false),
            );
            editor.selection = selection;
            return scene_snapshot(state, req.zoom);
        }
        let related = if let Some(scope) = req.scope {
            let departments = editor.doc.template.as_deref() == Some("org_dept");
            let tree = crate::engine::tree::Tree::of(page, departments);
            Some(
                editor
                    .selection
                    .iter()
                    .flat_map(|id| tree.related(id, scope))
                    .collect::<std::collections::HashSet<_>>(),
            )
        } else {
            None
        };
        let ids: Vec<String> = page
            .elements
            .iter()
            .filter(|element| {
                !layers::is_locked(page, element)
                    && !layers::is_hidden(page, element)
                    && !crate::engine::groups::hidden_by_collapse(page, element)
                    && !element.base().protection.select
                    && if let Some(related) = &related {
                        related.contains(element.base().id.as_str())
                    } else {
                        match &req.layer_ids {
                            None => req.kinds.contains(&ElementKindTag::of(element)),
                            Some(ids) => {
                                let layer =
                                    layers::layer_of(page, element).map(|layer| layer.id.as_str());
                                ids.iter().any(|id| id.as_deref() == layer)
                            }
                        }
                    }
            })
            .map(|element| element.base().id.clone())
            .collect();
        // 先按整组扩开，再把命中的占位代表展开成折叠组的全部成员（藏在层里的也算）
        let expanded = if req.nested.unwrap_or(false) {
            ids
        } else {
            expand_bulk_selection(page, &ids)
        };
        editor.selection = crate::engine::groups::expand_collapsed(page, &expanded);
    }
    scene_snapshot(state, req.zoom)
}

#[derive(serde::Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LayoutPreview.ts")]
pub struct LayoutPreview {
    pub page: crate::engine::dto::PagePreview,
    pub count: u32,
    /// 「自动」排法试算后选中的那一种；指定了排法时不带。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub resolved: Option<crate::engine::layout::LayoutMode>,
}
pub fn handle_smart_preview(
    state: &mut EngineState,
    req: ArrangeAction,
) -> AppResult<Option<crate::engine::dto::PagePreview>> {
    let editor = state
        .editor
        .as_ref()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".into()))?;
    let mut page = active_page(editor)?.clone();
    match req {
        ArrangeAction::SmartInsert { .. } | ArrangeAction::Precision { .. } => {
            let (changes, _) = plan_arrange(editor, &page, req)?;
            if changes.is_empty() {
                return Ok(None);
            }
            ops::apply_elements(&mut page.elements, &changes.elements);
            page.elements
                .retain(|e| changes.elements.iter().any(|c| c.id == e.base().id));
            page.background_image = None;
            page.frame = None;
            page.watermark = None;
        }
        ArrangeAction::Floor {
            ref id,
            at,
            data,
            all,
        } => {
            let changes = crate::engine::floor::plan(
                &page,
                &editor.selection,
                id.as_deref(),
                at,
                data,
                all == Some(true),
            )?;
            ops::apply_elements(&mut page.elements, &changes.elements);
            page.elements.retain(|e| {
                id.as_deref() == Some(e.base().id.as_str())
                    || changes.elements.iter().any(|c| c.id == e.base().id)
            });
            page.background_image = None;
            page.frame = None;
            page.watermark = None;
        }
        ArrangeAction::DataMap { ref data } => {
            let changes = crate::engine::data_map::plan(&page, &editor.selection, data)?;
            ops::apply_elements(&mut page.elements, &changes.elements);
            page.elements.retain(|e| match &data.group {
                Some(group) => e.base().group_id.as_ref() == Some(group),
                None => changes
                    .elements
                    .iter()
                    .any(|change| change.id == e.base().id),
            });
            page.background_image = None;
            page.frame = None;
            page.watermark = None;
        }
        ArrangeAction::Timeline { ref data } => {
            // 与确认共用字段校验、文字和图像重排逻辑。只取本系列，不混入同页其他时间线。
            if !editor.selection.iter().any(|id| {
                ports::find_element(&page, id)
                    .and_then(|e| e.base().timeline.as_ref())
                    .is_some_and(|f| f.series == data.series)
            }) {
                return Ok(None);
            }
            let series = data.series.clone();
            let (changes, _) = plan_arrange(editor, &page, req)?;
            ops::apply_elements(&mut page.elements, &changes.elements);
            page.elements.retain(|e| {
                e.base()
                    .timeline
                    .as_ref()
                    .is_some_and(|field| field.series == series)
            });
            page.background_image = None;
            page.frame = None;
            page.watermark = None;
        }
        ArrangeAction::SmartShape {
            source,
            rule,
            repeated_symbol,
            main_symbol,
        } => {
            let Some(changes) = crate::engine::smart_shape::edit(
                &page,
                &expanded_selection(&page, editor),
                &source,
                rule,
                repeated_symbol.as_ref(),
                main_symbol.as_ref(),
            ) else {
                return Ok(None);
            };
            ops::apply_elements(&mut page.elements, &changes.elements);
            let Some(group) = page
                .elements
                .iter()
                .find(|e| e.base().id == source)
                .and_then(|e| e.base().group_id.clone())
            else {
                return Ok(None);
            };
            page.elements
                .retain(|e| e.base().group_id.as_ref() == Some(&group));
        }
        _ => return Ok(None),
    }
    if let Some(fitted) = ops::fit_page_to_content(&page) {
        page = fitted;
    }
    Ok(Some(super::doc::page_preview(
        state,
        editor.doc.active_page,
        &page,
        super::field_context(state, &editor.doc)?,
    )))
}

#[tauri::command]
pub fn smart_preview(
    state: State<'_, SharedState>,
    req: ArrangeAction,
) -> AppResult<Option<crate::engine::dto::PagePreview>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_smart_preview(&mut guard, req)
}

use crate::engine::structure::{
    self, StructureAction, StructureHint, StructurePreview, StructureProbe,
};
pub fn handle_structure_preview(
    state: &mut EngineState,
    req: StructureProbe,
) -> AppResult<Option<StructurePreview>> {
    let editor = editor_of_mut(state)?;
    let page = active_page(editor)?;
    let ids = expanded_selection(page, editor);
    let change = match req {
        StructureProbe::Action(action) => return Ok(structure::preview(page, &ids, &action)),
        StructureProbe::Hint(hint) => match hint {
            StructureHint::Library { request } => {
                if !layers::is_usable(page, page.active_layer.as_deref()) {
                    return Ok(None);
                }
                let (shape, target) = super::edit::shape_at_insert_position(page, &request)?;
                let mut element = Element::Shape(shape);
                layers::assign_target(page, &mut element);
                let change = ops::insert_elements(page, &[element]);
                // 落线插入：告诉画布松开会接进哪条线，拖经时高亮它
                let split = super::edit::split_target(page, &request);
                return Ok(structure::preview_change(page, &change).map(|mut preview| {
                    preview.target = target;
                    preview.split = split;
                    preview
                }));
            }
            StructureHint::Candidate { request } => {
                if ids.as_slice() != std::slice::from_ref(&request.source) {
                    return Ok(None);
                }
                connected_change(editor, &request)?
                    .map(|plan| plan.0)
                    .unwrap_or_default()
            }
            StructureHint::InsertCell {
                group,
                column,
                index,
            } => crate::engine::table::edit(
                page,
                &ids,
                &group,
                crate::engine::table::TableAction::Insert { column, index },
            )?,
            StructureHint::Reflow { right } => crate::engine::org::reflow(page, &ids, right)?,
            StructureHint::AtSource { id, action } => {
                return Ok(structure::preview(page, &[id], &action));
            }
            StructureHint::Inspect { id } => {
                let Some(node) =
                    ports::find_element(page, &id).filter(|e| !layers::is_hidden(page, e))
                else {
                    return Ok(None);
                };
                let ws = editor
                    .doc
                    .template
                    .as_deref()
                    .and_then(crate::engine::templates::workspace);
                let inspection = structure::info(
                    page,
                    &[node],
                    false,
                    ws.as_ref().map_or("", |w| &w.category),
                );
                let target = ws
                    .as_ref()
                    .filter(|w| matches!(w.category.as_str(), "network" | "architecture"))
                    .filter(|_| {
                        node.base().group_id.is_some()
                            || crate::engine::diagram_parts::enclosed(page, &[node]).is_some()
                    })
                    .map(|_| crate::engine::geom::element_bounds(node.base()));
                return Ok(Some(StructurePreview {
                    target,
                    inspection,
                    ..Default::default()
                }));
            }
        },
    };
    Ok(structure::preview_change(page, &change))
}
#[tauri::command]
pub fn structure_preview(
    state: State<'_, SharedState>,
    req: StructureProbe,
) -> AppResult<Option<StructurePreview>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_structure_preview(&mut guard, req)
}
pub fn handle_layout_preview(
    state: &mut EngineState,
    req: crate::engine::layout::LayoutPlan,
) -> AppResult<LayoutPreview> {
    let editor = state
        .editor
        .as_ref()
        .ok_or_else(|| AppError::NotFound("尚未打开文档".into()))?;
    let mut page = active_page(editor)?.clone();
    let ids = expanded_selection(&page, editor);
    let resolved = (req.mode == crate::engine::layout::LayoutMode::Auto)
        .then(|| crate::engine::layout::resolved_mode(&page, &ids, &req))
        .transpose()?;
    let changes = crate::engine::layout::arrange(&page, &ids, &req)?;
    let count = changes.elements.len() as u32;
    if !changes.is_empty() {
        super::apply_routed_elements(&mut page, &changes);
        if let Some(grown) = ops::expand_page_to_content(&page) {
            page = grown;
        }
    }
    Ok(LayoutPreview {
        page: super::doc::page_preview(
            state,
            editor.doc.active_page,
            &page,
            super::field_context(state, &editor.doc)?,
        ),
        count,
        resolved,
    })
}
#[tauri::command]
pub fn layout_preview(
    state: State<'_, SharedState>,
    req: crate::engine::layout::LayoutPlan,
) -> AppResult<LayoutPreview> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_layout_preview(&mut guard, req)
}
fn check_photo(state: &EngineState, photo: &crate::engine::org::CardPhoto) -> AppResult<()> {
    if photo.width == 0
        || photo.height == 0
        || !state
            .db
            .matches_image(&photo.asset_id, photo.width, photo.height)?
    {
        return Err(AppError::InvalidInput("无效的卡片照片".into()));
    }
    Ok(())
}

pub fn handle_arrange(state: &mut EngineState, req: ArrangeRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    if let ArrangeAction::SetCardPhoto {
        photo: Some(photo), ..
    } = &req.action
    {
        check_photo(state, photo)?;
    }
    {
        let (editor, fonts) = super::editor_with_fonts(state)?;
        let page = active_page(editor)?;
        // 锁定之后选择集保留：功能区要据此显示「解除锁定」。锁定的东西不参与拖动 / 缩放 / 排列
        // （各命令只动未锁定的元素），选中框也不画缩放手柄
        // 对齐 / 分布与移动同形（都只改位置）：历史的种类得由命令给
        let mut kind = super::history::arrange_history_kind(&req.action);
        // 组合 / 解组：种类按动作给，别等变更内容判——解组子组时成员归进别的组，折成整页快照之后
        // 内容判出来会成了「组合」
        match &req.action {
            ArrangeAction::Group => {
                kind.get_or_insert(HistoryKind::ArrangeGroup);
            }
            ArrangeAction::Ungroup => {
                kind.get_or_insert(HistoryKind::ArrangeUngroup);
            }
            _ => {}
        }
        let collapsing = matches!(req.action, ArrangeAction::CollapseGroup { .. });
        let table_group = match &req.action {
            ArrangeAction::Table { group, .. } => Some(group.clone()),
            _ => None,
        };
        let smart_source = match &req.action {
            ArrangeAction::SmartShape { source, .. } => Some(source.clone()),
            _ => None,
        };
        let split_region =
            matches!(&req.action, ArrangeAction::DataMap { data } if data.split.is_some());
        let select_inserted = matches!(
            req.action,
            ArrangeAction::Boolean { .. }
                | ArrangeAction::DataMap { .. }
                | ArrangeAction::Floor { .. }
                | ArrangeAction::Precision { .. }
                | ArrangeAction::SmartInsert { .. }
        );
        let structured = matches!(
            req.action,
            ArrangeAction::Structure {
                action: StructureAction::Symbol { .. } | StructureAction::Field { .. }
            }
        );
        let select_first = matches!(
            req.action,
            ArrangeAction::Structure {
                action: StructureAction::Symbol { .. }
                    | StructureAction::Event { .. }
                    | StructureAction::Splice { .. }
            } | ArrangeAction::AddCause { .. }
                | ArrangeAction::Pyramid { .. }
                | ArrangeAction::Lane { .. }
                | ArrangeAction::TopicRelation { .. }
                | ArrangeAction::Task {
                    action: crate::engine::gantt::TaskAction::Duplicate
                        | crate::engine::gantt::TaskAction::InsertRow { .. },
                    ..
                }
        );
        let inserting_task = matches!(
            req.action,
            ArrangeAction::Task {
                action: crate::engine::gantt::TaskAction::InsertRow { .. },
                ..
            }
        );
        let removing_task = matches!(
            req.action,
            ArrangeAction::Task {
                action: crate::engine::gantt::TaskAction::RemoveRow,
                ..
            }
        );
        let next_event = if matches!(
            req.action,
            ArrangeAction::Structure {
                action: StructureAction::RemoveEvent
            }
        ) {
            let selected = editor
                .selection
                .first()
                .and_then(|id| ports::find_element(page, id));
            selected
                .and_then(|e| e.base().timeline.as_ref())
                .and_then(|f| {
                    let target = if f.index.saturating_add(1) < f.count {
                        f.index + 1
                    } else {
                        f.index.saturating_sub(1)
                    };
                    page.elements
                        .iter()
                        .find(|e| {
                            e.base().timeline.as_ref().is_some_and(|n| {
                                n.series == f.series
                                    && n.index == target
                                    && n.role == crate::engine::timeline::TimelineRole::Event
                            })
                        })
                        .map(|e| e.base().id.clone())
                })
        } else {
            None
        };
        let fit_cells =
            matches!(&req.action, ArrangeAction::Table { action, .. } if action.refits_text());
        let preserve_selection = matches!(
            req.action,
            ArrangeAction::Nudge { .. }
                | ArrangeAction::MakeSame { .. }
                | ArrangeAction::Flip { .. }
                | ArrangeAction::SetSize { .. }
                | ArrangeAction::SetCenter { .. }
                | ArrangeAction::SetRotation { .. }
                | ArrangeAction::Rotate { .. }
                | ArrangeAction::PackContainer { .. }
                | ArrangeAction::BindContents
                | ArrangeAction::ReleaseContents
                | ArrangeAction::DetachMember
                | ArrangeAction::SetAutoMembers { .. }
                | ArrangeAction::SetChildLayout { .. }
                | ArrangeAction::Lock
                | ArrangeAction::Unlock
                | ArrangeAction::SetProtection { .. }
                | ArrangeAction::ClearProtection
        );
        let rotate_together = matches!(req.action, ArrangeAction::Rotate { .. });
        let transform = rotate_together
            || matches!(
                req.action,
                ArrangeAction::SetSize { .. }
                    | ArrangeAction::MakeSame { .. }
                    | ArrangeAction::SetRotation { .. }
            );
        let follow_routes = (transform && !rotate_together)
            || matches!(
                req.action,
                ArrangeAction::Align { .. }
                    | ArrangeAction::Distribute { .. }
                    | ArrangeAction::SetGap { .. }
                    | ArrangeAction::Flip { .. }
                    | ArrangeAction::Spread { .. }
            );
        let (mut change, merge_key) = plan_arrange(editor, page, req.action)?;
        if transform {
            if let Some(area) = transform_area(page, req.transform_target)? {
                // 先计算工作表联动的尺寸，再判断能否放下。位置公式与边界修正
                // 冲突时，不能靠隐式删除公式或重新撑出纸面来满足输入。
                crate::engine::symbol_sheet::sync_changes(&editor.doc, &mut change);
                let linked = change.elements.iter().any(
                    |c| matches!(&c.after, Some(Element::Shape(s)) if s.sheet_formulas.is_some()),
                );
                ops::constrain_transform(&mut change, area, rotate_together);
                if linked && !change.is_empty() {
                    let mut synced = change.clone();
                    crate::engine::symbol_sheet::sync_changes(&editor.doc, &mut synced);
                    if synced != change {
                        change = ops::ChangeSet::default();
                    }
                }
            }
        }
        if follow_routes {
            // 先识别节点操作，自动跟随的拐点不能把旋转记成“调整拐点”。
            kind.get_or_insert_with(|| HistoryKind::of(&change));
            ops::follow_arranged_routes(page, &mut change);
        }
        if fit_cells {
            change = super::style::fit_table_rows(fonts, page, change);
        }
        let next_event = next_event.filter(|_| !change.is_empty());
        let inserted: Vec<_> = if select_inserted || select_first {
            change
                .elements
                .iter()
                .filter(|c| {
                    if split_region {
                        c.before
                            .as_ref()
                            .is_some_and(|e| e.base().group_id.is_some())
                            && c.after
                                .as_ref()
                                .is_some_and(|e| e.base().group_id.is_none())
                    } else {
                        c.before.is_none() && c.after.is_some()
                    }
                })
                .filter(|c| {
                    !inserting_task
                        || matches!(&c.after, Some(Element::Shape(s)) if s.task.is_some())
                })
                .take(if select_first { 1 } else { usize::MAX })
                .map(|c| c.id.clone())
                .collect()
        } else {
            Vec::new()
        };
        commit_change_record(editor, change, merge_key, kind, preserve_selection)?;
        if let Some(group) = table_group {
            editor.selection = active_page(editor)?
                .elements
                .iter()
                .filter(|el| el.base().group_id.as_ref() == Some(&group))
                .map(|el| el.base().id.clone())
                .collect();
        }
        if collapsing {
            // 折叠后成员都藏着：选区里命中占位代表的展开成整组（与点选占位框的结果一致）——
            // 之后拖动占位框整组一起动，藏在层里的成员也在选区里
            let page = active_page(editor)?;
            let expanded = crate::engine::groups::expand_collapsed(page, &editor.selection);
            editor.selection = expanded;
        }
        if let Some(id) = smart_source {
            let page = active_page(editor)?;
            if let Some(group) = page
                .elements
                .iter()
                .find(|e| e.base().id == id && editor.selection.contains(&id))
                .and_then(|e| e.base().group_id.as_ref())
            {
                editor.selection = page
                    .elements
                    .iter()
                    .filter(|e| e.base().group_id.as_ref() == Some(group))
                    .map(|e| e.base().id.clone())
                    .collect();
            }
        }
        if removing_task {
            editor.selection.clear();
        }
        if let Some(id) = next_event {
            editor.selection = vec![id];
        }
        if !inserted.is_empty() {
            editor.selection = inserted;
        }
        if structured {
            editor.selection = expanded_selection(active_page(editor)?, editor);
        }
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// `ids` 里可以整块动的元素：没成组的直接算；成组的要全组都在 `ids` 里（层级调整与取消组合以组
/// 为单位，组里有成员动不了就整组不动）。
fn whole_units<'a>(page: &Page, ids: &[&'a str]) -> Vec<&'a str> {
    let wanted: HashSet<_> = ids.iter().copied().collect();
    let blocked: HashSet<_> = page
        .elements
        .iter()
        .filter(|e| !wanted.contains(e.base().id.as_str()))
        .filter_map(|e| e.base().group_id.as_deref())
        .collect();
    page.elements
        .iter()
        .filter(|e| {
            !e.base()
                .group_id
                .as_deref()
                .is_some_and(|g| blocked.contains(g))
        })
        .filter_map(|e| wanted.get(e.base().id.as_str()).copied())
        .collect()
}

/// 表格用组标识维护网格。已有普通组不能通过重新组合绕过锁定或取消组合保护。
pub(super) struct GroupTargets<'a> {
    ids: Vec<&'a str>,
    pub group: bool,
    pub ungroup: bool,
}

pub(super) fn group_targets<'a>(page: &'a Page, selection: &[&Element]) -> GroupTargets<'a> {
    let selected: HashSet<_> = selection.iter().map(|e| e.base().id.as_str()).collect();
    let mut groups: HashSet<_> = selection
        .iter()
        .filter_map(|e| e.base().group_id.as_deref())
        .collect();
    let mut loose = 0;
    let mut ids = Vec::new();
    for e in &page.elements {
        let b = e.base();
        if let Some(group) = b.group_id.as_deref() {
            if groups.contains(group)
                && (crate::engine::table::grid_id(e).is_some()
                    || layers::is_locked(page, e)
                    || layers::is_hidden(page, e)
                    || b.protection.ungroup)
            {
                groups.remove(group);
            }
        } else if selected.contains(b.id.as_str())
            && !layers::is_locked(page, e)
            && !layers::is_hidden(page, e)
        {
            loose += 1;
            ids.push(b.id.as_str());
        }
    }
    if !groups.is_empty() {
        ids.extend(
            page.elements
                .iter()
                .filter(|e| {
                    e.base()
                        .group_id
                        .as_deref()
                        .is_some_and(|g| groups.contains(g))
                })
                .map(|e| e.base().id.as_str()),
        );
    }
    GroupTargets {
        ids,
        group: loose + groups.len() >= 2,
        ungroup: !groups.is_empty(),
    }
}

/// 组内任一成员被保护时整个单元不动。
fn units_allowing<'a>(
    page: &Page,
    elements: &'a [Element],
    aspect: ProtectionAspect,
) -> Vec<&'a str> {
    let axis = usize::from(aspect == ProtectionAspect::Y);
    elements
        .iter()
        .zip(crate::engine::containers::selection_axes(page, elements))
        .filter(|(_, axes)| axes[axis])
        .map(|(element, _)| element.base().id.as_str())
        .collect()
}

/// 点击加选把先选的对象留在末位。框选和全选按绘制顺序，沿用最上层对象。
/// 成组的对象仍按整个组合定位，表格按整表换算尺寸。
pub(super) fn arrange_reference<'a>(
    editor: &Editor,
    selected: &'a [Element],
) -> Option<&'a Element> {
    if selected.len() < 2 || selected.iter().any(|e| e.base().group_id.is_some()) {
        return None;
    }
    let id = editor.selection.last()?;
    selected
        .iter()
        .find(|e| e.base().id == *id && !matches!(e, Element::Connector(_)))
}

pub(super) fn can_replace_shape(page: &Page, element: &Element) -> bool {
    let Element::Shape(s) = element else {
        return false;
    };
    !layers::is_hidden(page, element)
        && !layers::is_locked(page, element)
        && !s.base.protects(ProtectionAspect::Style)
        && !s.base.protects(ProtectionAspect::Select)
        && s.base.group_id.is_none()
        && s.outline.is_none()
        && s.part.is_none()
        && s.smart.is_none()
        && s.task.is_none()
        && s.table_cell.is_none()
        && s.gantt_header.is_none()
        && s.vertical_lane.is_none()
        && s.map_part.is_none()
        && s.floor.is_none()
        && s.sheet_formulas.is_none()
        && (s.shape != crate::engine::model::ShapeKind::Container
            || !page
                .elements
                .iter()
                .any(|e| e.base().container_id.as_ref() == Some(&s.base.id)))
}

pub(super) fn can_match_symbol(page: &Page, element: &Element) -> bool {
    matches!(element, Element::Shape(s) if s.photo.is_none() && s.auto_members.is_none()
        && !s.base.protection.group_style)
        && can_replace_shape(page, element)
}

/// 选区对齐返回 None，不受页面边距影响。
pub(super) fn arrangement_page_bounds(
    page: &Page,
    target: ArrangeTarget,
) -> AppResult<Option<Bounds>> {
    let (left, right, top, bottom) = match target {
        ArrangeTarget::Selection => return Ok(None),
        ArrangeTarget::Page => (0., 0., 0., 0.),
        ArrangeTarget::PageMarginsMm {
            left,
            right,
            top,
            bottom,
        } => {
            if [left, right, top, bottom]
                .iter()
                .any(|v| !(0.0..=1000.0).contains(v))
            {
                return Err(AppError::InvalidInput("页边距超出范围".into()));
            }
            (left, right, top, bottom)
        }
    };
    const PT_PER_MM: f64 = 72.0 / 25.4;
    // 与画布的 marginGuide 同一口径。页边距之和超出纸面时该轴不可排列。
    Ok(Some(Bounds::from_rect(
        left * PT_PER_MM,
        top * PT_PER_MM,
        (page.size.width - (left + right) * PT_PER_MM).max(0.0),
        (page.size.height - (top + bottom) * PT_PER_MM).max(0.0),
    )))
}

pub(super) fn transform_area(
    page: &Page,
    target: Option<ArrangeTarget>,
) -> AppResult<Option<Bounds>> {
    let target = target
        .filter(|t| *t != ArrangeTarget::Selection)
        .or_else(|| (!page.auto_expand).then_some(ArrangeTarget::Page));
    arrangement_page_bounds(page, target.unwrap_or_default())
}

/// 折叠 / 展开作用的组：没给 id 时取当前选择集里唯一的组。
fn resolve_group(page: &Page, group: Option<&str>, selection: &[String]) -> AppResult<String> {
    if let Some(group) = group {
        if !crate::engine::groups::exists(page, group) {
            return Err(AppError::NotFound(format!("组 {group} 不存在")));
        }
        return Ok(group.to_string());
    }
    let wanted: HashSet<&str> = selection.iter().map(String::as_str).collect();
    let mut groups: Vec<String> = page
        .elements
        .iter()
        .filter(|element| wanted.contains(element.base().id.as_str()))
        .filter_map(|element| element.base().group_id.clone())
        .collect();
    groups.sort();
    groups.dedup();
    match groups.len() {
        0 => Err(AppError::InvalidInput("请先选中一个组".to_string())),
        1 => Ok(groups.remove(0)),
        _ => Err(AppError::InvalidInput("一次只能操作一个组".to_string())),
    }
}

/// 算出排列操作的变更；第二个返回值是撤销合并键（连续微调并成一步）。
fn plan_arrange(
    editor: &Editor,
    page: &Page,
    action: ArrangeAction,
) -> AppResult<(ops::ChangeSet, Option<String>)> {
    // 微调与拖动一样尊重组内选区。其余排列命令按整组执行。
    let selected = match &action {
        ArrangeAction::Nudge { .. } => editor.selection.clone(),
        ArrangeAction::ReplaceMatching { source, .. } => {
            let sample = page
                .elements
                .iter()
                .find(|e| e.base().id == *source && can_match_symbol(page, e));
            let Some(Element::Shape(sample)) =
                sample.filter(|_| editor.selection.as_slice() == std::slice::from_ref(source))
            else {
                return Ok((ops::ChangeSet::default(), None));
            };
            page.elements
                .iter()
                .filter(|e| {
                    can_match_symbol(page, e)
                        && matches!(e, Element::Shape(s)
                if s.shape == sample.shape && s.stencil == sample.stencil)
                })
                .map(|e| e.base().id.clone())
                .collect()
        }
        _ => expanded_selection(page, editor),
    };
    let all_ids: HashSet<&str> = selected.iter().map(String::as_str).collect();
    let mut movable = if matches!(action, ArrangeAction::Nudge { .. }) {
        let mut selected = super::edit::moving_selection(page, editor);
        ops::include_manual_routes(page, &mut selected);
        selected
    } else {
        page.elements
            .iter()
            .filter(|element| {
                all_ids.contains(element.base().id.as_str())
                    && !layers::is_locked(page, element)
                    && !layers::is_hidden(page, element)
            })
            .cloned()
            .collect()
    };
    let layout = matches!(
        action,
        ArrangeAction::Align { .. }
            | ArrangeAction::Distribute { .. }
            | ArrangeAction::SetGap { .. }
    );
    let position = matches!(
        action,
        ArrangeAction::SetPosition { .. } | ArrangeAction::SetCenter { .. }
    );
    let translate = layout || position || matches!(action, ArrangeAction::Nudge { .. });
    let wires_only = translate && !ops::selection_has_boxes(page, &all_ids);
    if translate
        && !wires_only
        && (layout || movable.iter().all(|e| matches!(e, Element::Connector(_))))
    {
        // 混选时，双端绑定的线不能独自占一个排列位置。容器和组内路线仍随所属单元，
        // 其他手工路线待节点落位后由 follow_arranged_routes 按实际位移补齐。
        movable
            .retain(|e| (layout && e.base().group_id.is_some()) || ops::bound_nodes(e).is_none());
    }
    let movable_ids: Vec<&str> = movable
        .iter()
        .map(|element| element.base().id.as_str())
        .collect();
    let mut change = match action {
        ArrangeAction::Precision { at, data } => crate::engine::precision::plan(page, at, data)?,
        ArrangeAction::SmartInsert {
            at,
            ref rule,
            ref repeated_symbol,
            ref main_symbol,
        } => {
            if !editor.selection.is_empty() {
                ops::ChangeSet::default()
            } else {
                crate::engine::smart_shape::insert(
                    page,
                    at,
                    rule.clone(),
                    repeated_symbol,
                    main_symbol.as_ref(),
                )
                .unwrap_or_default()
            }
        }
        ArrangeAction::Floor {
            ref id,
            at,
            data,
            all,
        } => crate::engine::floor::plan(
            page,
            &editor.selection,
            id.as_deref(),
            at,
            data,
            all == Some(true),
        )?,
        ArrangeAction::DataMap { ref data } => {
            crate::engine::data_map::plan(page, &editor.selection, data)?
        }
        ArrangeAction::SeparateLines { .. } | ArrangeAction::ResetRoute => {
            let targets: Vec<_> = page
                .elements
                .iter()
                .filter(|e| all_ids.contains(e.base().id.as_str()))
                .collect();
            let spacing = match action {
                ArrangeAction::SeparateLines { spacing } => Some(spacing),
                _ => None,
            };
            crate::engine::routing::parallel::edit(page, &targets, spacing)?
        }
        ArrangeAction::SetBranchFold {
            ref source,
            upstream,
            folded,
        } => crate::engine::tree::set_fold(page, &selected, source, upstream, folded)?,
        ArrangeAction::SmartShape {
            ref source,
            ref rule,
            ref repeated_symbol,
            ref main_symbol,
        } => crate::engine::smart_shape::edit(
            page,
            &selected,
            source,
            rule.clone(),
            repeated_symbol.as_ref(),
            main_symbol.as_ref(),
        )
        .unwrap_or_default(),
        ArrangeAction::Structure { ref action } => structure::plan(page, &selected, action)
            .map(|(change, _)| change)
            .unwrap_or_default(),
        ArrangeAction::AddCause { ref title } => {
            crate::engine::diagram_parts::add_cause(page, &selected, title).unwrap_or_default()
        }
        ArrangeAction::CheckItem { state } => {
            crate::engine::diagram_parts::check_item(page, &selected, state).unwrap_or_default()
        }
        ArrangeAction::Pyramid { ref action } => {
            crate::engine::diagram_parts::pyramid(page, &selected, action.clone())
                .unwrap_or_default()
        }
        ArrangeAction::Timeline { ref data } => {
            let fields: Vec<_> = page
                .elements
                .iter()
                .filter(|e| all_ids.contains(&e.base().id.as_str()))
                .collect();
            crate::engine::timeline::edit(page, &fields, data).ok_or_else(|| {
                AppError::InvalidInput("时间线数据已变化、内容无效或字段受到保护".into())
            })?
        }
        ArrangeAction::TopicMark { mark } => {
            crate::engine::topic_numbers::mark(page, &selected, mark).unwrap_or_default()
        }
        ArrangeAction::TopicRelation { ref target } => {
            crate::engine::branches::relate(page, &selected, target).unwrap_or_default()
        }
        ArrangeAction::TopicNumbers { rule } => {
            crate::engine::topic_numbers::set(page, &selected, rule).unwrap_or_default()
        }
        ArrangeAction::Task { ref id, ref action } => {
            let change = (selected == std::slice::from_ref(id))
                .then(|| crate::engine::gantt::edit(page, &selected, action.clone()))
                .flatten();
            if matches!(
                action,
                crate::engine::gantt::TaskAction::Extend { .. }
                    | crate::engine::gantt::TaskAction::Axis { .. }
                    | crate::engine::gantt::TaskAction::Plan { .. }
                    | crate::engine::gantt::TaskAction::InsertRow { .. }
                    | crate::engine::gantt::TaskAction::ChangeLevel { .. }
                    | crate::engine::gantt::TaskAction::RemoveRow
                    | crate::engine::gantt::TaskAction::Import { .. }
                    | crate::engine::gantt::TaskAction::Rollup { .. }
            ) {
                change.ok_or_else(|| {
                    AppError::InvalidInput(
                        "无法更新任务计划，请检查任务依赖、日期范围或保护状态".into(),
                    )
                })?
            } else {
                change.unwrap_or_default()
            }
        }
        ArrangeAction::Table {
            ref group,
            ref action,
        } => crate::engine::table::edit(page, &selected, group, action.clone())?,
        ArrangeAction::Lane { action } => crate::engine::lanes::edit(page, &selected, action),
        ArrangeAction::Boolean {
            operation,
            keep_originals,
        } => crate::engine::boolean::apply(
            page,
            &selected,
            operation,
            keep_originals.unwrap_or(false),
        )?,
        ArrangeAction::SetCardPhoto { ref id, ref photo } => {
            crate::engine::org::set_photo(page, &movable, id, photo.clone())?
        }
        ArrangeAction::BindContents
        | ArrangeAction::SetAutoMembers { .. }
        | ArrangeAction::SetChildLayout { .. }
        | ArrangeAction::ReleaseContents
        | ArrangeAction::DetachMember => crate::engine::containers::edit(page, &selected, &action)?,
        ArrangeAction::PackContainer { mode } => {
            crate::engine::layout::pack_container(page, &selected, mode)?
        }
        ArrangeAction::SetDataRule { ref rule } => {
            crate::engine::shape_data::apply_rule(page, &movable, rule.as_ref())?
        }
        ArrangeAction::MapCards {
            ref property,
            ref rows,
        } => crate::engine::org::update(page, property.as_deref(), rows)?,
        ArrangeAction::OutlineLevel {
            ref id,
            ref parent,
            promote,
        } => editor
            .doc
            .template
            .as_deref()
            .and_then(crate::engine::templates::workspace)
            .filter(|_| selected.len() == 1 && selected[0] == *id)
            .and_then(|ws| structure::outline_level(page, &ws, id, parent, promote))
            .unwrap_or_default(),
        ArrangeAction::ReflowBranch { right } => {
            crate::engine::org::reflow(page, &selected, right)?
        }
        ArrangeAction::AutoLayout { ref plan } => {
            crate::engine::layout::arrange(page, &selected, plan)?
        }
        // 分散重叠只推压着的单元：连接线不占位置，钉在两端上的线待节点落位后重新布线
        ArrangeAction::Spread { gap } => {
            crate::engine::layout::spread(page, &selected, gap.unwrap_or(SPREAD_GAP))?
        }
        ArrangeAction::Nudge { dx, dy, target } => {
            let limits = arrangement_page_bounds(page, target.unwrap_or_default())?
                .and_then(|area| ops::page_movement_limits(page, &movable, area));
            let Point { x: dx, y: dy } =
                ops::MovementLimits::constrain(Point::new(dx, dy), limits.as_ref());
            // 仅选连接线时方向键精确平移，微调距离通常小于吸附半径，不自动吸回。
            // 保护清单：水平 / 垂直位置被锁的单元在那一维不动（另一维照常）
            let nudged: Vec<Element> = movable
                .iter()
                .zip(ops::translation_axes(&movable))
                .filter_map(|(element, [x, y])| {
                    let (dx, dy) = (if x { dx } else { 0.0 }, if y { dy } else { 0.0 });
                    (dx != 0.0 || dy != 0.0).then(|| {
                        if wires_only {
                            translate_wire(page, element, Point::new(dx, dy))
                        } else {
                            ops::move_element(element, dx, dy)
                        }
                    })
                })
                .collect();
            ops::update_elements(page, &nudged)?
        }
        // 层级调整以组为块：组里有锁定的成员时整组不动
        ArrangeAction::Reorder { order } => {
            let reorderable = whole_units(page, &movable_ids);
            ops::reorder_elements(page, &reorderable, order)?
        }
        // 翻转作用于图形与图片：文字不镜像（文本框翻了也看不出来，不算一次修改），连接线没有正反
        ArrangeAction::Flip { horizontal } => {
            let flipped: Vec<Element> = movable
                .iter()
                .filter(|element| matches!(element, Element::Shape(_) | Element::Image(_)))
                .map(|element| {
                    let mut element = element.clone();
                    let base = match &mut element {
                        Element::Shape(shape) => &mut shape.base,
                        Element::Image(image) => &mut image.base,
                        // 过滤器只放行图形与图片
                        _ => unreachable!(),
                    };
                    if horizontal {
                        base.flip_h = !base.flip_h;
                    } else {
                        base.flip_v = !base.flip_v;
                    }
                    element
                })
                .collect();
            ops::update_elements(page, &flipped)?
        }
        ArrangeAction::Rotate { degrees } => {
            // 保护清单：旋转被锁的单元不跟着转（整组操作的口径）；旋转中心照旧按全部可动元素的包围盒算
            let center = union_bounds(
                &movable
                    .iter()
                    .map(|element| crate::engine::render::presented_base(page, element))
                    .collect::<Vec<_>>(),
            )
            .map(|bounds| bounds.center());
            let has_boxes = ops::selection_has_boxes(page, &all_ids);
            ops::include_manual_routes(page, &mut movable);
            let rotated: Vec<Element> = match center {
                Some(center) => ops::rotation_members(&movable, has_boxes)
                    .map(|element| ops::rotate_element(element, center, degrees))
                    .collect(),
                None => Vec::new(),
            };
            ops::update_elements(page, &rotated)?
        }
        ArrangeAction::Lock | ArrangeAction::Unlock => {
            let locked = matches!(action, ArrangeAction::Lock);
            let updated: Vec<Element> = page
                .elements
                .iter()
                .filter(|element| all_ids.contains(&element.base().id.as_str()))
                // 锁定图层里的元素，自己的锁定开关不参与：锁定随图层走，也只能解锁图层
                .filter(|element| !layers::layer_locked(page, element.base().layer_id.as_deref()))
                .cloned()
                .map(|element| {
                    let mut element = element;
                    match &mut element {
                        Element::Shape(shape) => shape.base.locked = locked,
                        Element::Connector(connector) => connector.base.locked = locked,
                        Element::Text(text) => text.base.locked = locked,
                        Element::Image(image) => image.base.locked = locked,
                    }
                    element
                })
                .collect();
            ops::update_elements(page, &updated)?
        }
        // 组合 / 解组对不上当前选择集（不足两个可组的元素、选中的都没成组）就什么都不做：
        // 这是按钮可点但无事发生的情形，不该弹错误
        ArrangeAction::Group | ArrangeAction::Ungroup => {
            let targets = group_targets(page, &movable.iter().collect::<Vec<_>>());
            let change = match action {
                ArrangeAction::Group if targets.group => {
                    ops::group_elements(page, &targets.ids, &new_id())?
                }
                ArrangeAction::Ungroup if targets.ungroup => {
                    ops::ungroup_elements(page, &targets.ids)?
                }
                _ => ops::ChangeSet::default(),
            };
            prune_page_groups(editor, page, change)?
        }
        ArrangeAction::CollapseGroup { ref group } => {
            let group = resolve_group(page, group.as_deref(), &editor.selection)?;
            match crate::engine::groups::collapse(page, &group) {
                Some(after) => ops::update_page(&editor.doc, after)?,
                None => ops::ChangeSet::default(),
            }
        }
        ArrangeAction::ExpandGroup { ref group } => {
            let group = resolve_group(page, group.as_deref(), &editor.selection)?;
            match crate::engine::groups::expand(page, &group) {
                Some(after) => ops::update_page(&editor.doc, after)?,
                None => ops::ChangeSet::default(),
            }
        }
        ArrangeAction::Align { alignment, target } => {
            // 保护清单：水平 / 垂直位置被锁的单元不跟着这一次对齐（按对齐的方向算），但照旧参与
            // 「对齐到哪」。只选了锁定元素、或能动的全被保护：没有可动的东西，是空变更（不报
            // 「至少选中一个元素」）
            let moving = units_allowing(
                page,
                &movable,
                match alignment {
                    ops::Alignment::Left | ops::Alignment::Center | ops::Alignment::Right => {
                        ProtectionAspect::X
                    }
                    ops::Alignment::Top | ops::Alignment::Middle | ops::Alignment::Bottom => {
                        ProtectionAspect::Y
                    }
                },
            );
            if moving.is_empty() {
                ops::ChangeSet::default()
            } else {
                // 相对选区：对齐到整份选择集的包围盒（锁定的元素参与「对齐到哪」，但不移动）；
                // 组合按整组算一个单元，成员一起平移。相对页面：对齐到页面的边与中线。
                let bounds = match arrangement_page_bounds(page, target)? {
                    None => {
                        let targets: Vec<ElementBase> = page
                            .elements
                            .iter()
                            .filter(|element| all_ids.contains(&element.base().id.as_str()))
                            .map(|element| crate::engine::render::presented_base(page, element))
                            .collect();
                        union_bounds(&targets).ok_or_else(|| {
                            AppError::InvalidInput("对齐需要至少选中一个元素".to_string())
                        })?
                    }
                    Some(bounds) => bounds,
                };
                ops::align_to_bounds(page, &moving, alignment, bounds)?
            }
        }
        ArrangeAction::SetGap { axis, gap, target } => {
            let ids = units_allowing(
                page,
                &movable,
                match axis {
                    ops::DistributeAxis::Horizontal => ProtectionAspect::X,
                    ops::DistributeAxis::Vertical => ProtectionAspect::Y,
                },
            );
            let frame = arrangement_page_bounds(page, target.unwrap_or_default())?;
            ops::set_gap(page, &whole_units(page, &ids), axis, gap, frame)?
        }
        ArrangeAction::Distribute {
            axis,
            basis,
            target,
        } => {
            // 保护清单：位置沿这条轴被锁的单元不跟着分布（留在原处，也不占「中间」的名额）。
            // 不足三个单元（组合算一个）就没有「中间」可言：按钮可点但无事发生，不弹错误、不入撤销栈
            let moving = units_allowing(
                page,
                &movable,
                match axis {
                    crate::engine::ops::DistributeAxis::Horizontal => ProtectionAspect::X,
                    crate::engine::ops::DistributeAxis::Vertical => ProtectionAspect::Y,
                },
            );
            if ops::translation_units(page, &moving)?.len() < 3 {
                ops::ChangeSet::default()
            } else {
                let span = arrangement_page_bounds(page, target)?.map(|bounds| match axis {
                    ops::DistributeAxis::Horizontal => (bounds.min_x, bounds.max_x),
                    ops::DistributeAxis::Vertical => (bounds.min_y, bounds.max_y),
                });
                if span.is_some_and(|(start, end)| start >= end) {
                    return Ok((ops::ChangeSet::default(), None));
                }
                ops::distribute_with(page, &moving, axis, basis, span)?
            }
        }
        ArrangeAction::ReplaceMatching {
            ref shape,
            ref stencil,
            ..
        }
        | ArrangeAction::ReplaceShape {
            ref shape,
            ref stencil,
        } => {
            // 组合不能整体换形状（换了组里每个图形都成了同一个形状）：先取消组合再换
            if page.elements.iter().any(|element| {
                all_ids.contains(&element.base().id.as_str()) && element.base().group_id.is_some()
            }) {
                return Err(AppError::InvalidInput(
                    "不能替换组合里的图形，请先取消组合".to_string(),
                ));
            }
            // 选中的没有图形（只有连接线或文本框）：没有可换的东西
            if !page.elements.iter().any(|element| {
                all_ids.contains(&element.base().id.as_str())
                    && matches!(element, Element::Shape(_))
            }) {
                return Err(AppError::InvalidInput(
                    "只能替换图形，连接线和文本框不能换形状".to_string(),
                ));
            }
            if matches!(action, ArrangeAction::ReplaceShape { .. })
                && (selected.len() != 1
                    || !matches!(movable.as_slice(), [e] if can_replace_shape(page, e)))
            {
                return Ok((ops::ChangeSet::default(), None));
            }
            // 换成符号包里的符号：先确认它装载着，免得换出一个画不出来的图形
            if let Some(key) = stencil {
                if stencil::lookup(key).is_none() {
                    return Err(AppError::NotFound(format!("符号 {key} 没有装载")));
                }
            }
            let mut replaced: Vec<Element> = movable
                .iter()
                .map(|element| {
                    let mut element = element.clone();
                    if let Element::Shape(target) = &mut element {
                        if target.shape == *shape && &target.stencil == stencil {
                            return element;
                        }
                        target.shape = *shape;
                        target.stencil = stencil.clone();
                        target.auto_members = crate::engine::containers::default_auto_members(
                            target,
                            editor.doc.template.as_deref(),
                        );
                    }
                    element
                })
                .collect();
            ports::remap_replaced_ports(page, &mut replaced);
            ops::update_elements(page, &replaced)?
        }
        ArrangeAction::SetSize {
            width,
            height,
            keep_ratio,
        } => ops::resize_elements(page, &movable_ids, width, height, keep_ratio)?,
        ArrangeAction::SetPosition { x, y } | ArrangeAction::SetCenter { x, y, .. } => {
            for value in [x, y].into_iter().flatten() {
                if !value.is_finite() {
                    return Err(AppError::InvalidInput("位置必须是有限数字".to_string()));
                }
            }
            ops::position_elements(
                page,
                &movable_ids,
                x,
                y,
                matches!(action, ArrangeAction::SetCenter { .. }),
                match action {
                    ArrangeAction::SetCenter {
                        target: Some(target),
                        ..
                    } => arrangement_page_bounds(page, target)?,
                    _ => None,
                },
                ops::position_center(page, &movable, arrange_reference(editor, &movable)),
            )
        }
        ArrangeAction::SetRotation { degrees } => {
            ops::rotate_elements_to(page, &movable_ids, degrees)?
        }
        // 与大小面板及主选框共用同一个参照。组合按整组展开后的绘制顺序处理。
        ArrangeAction::MakeSame { what } => {
            let reference = arrange_reference(editor, &movable)
                .or_else(|| selected.last().and_then(|id| ports::find_element(page, id)));
            match reference {
                Some(reference) => ops::match_geometry(page, &movable_ids, reference, what)?,
                None => ops::ChangeSet::default(),
            }
        }
        // 保护清单作用于选区里的全部元素（锁定的也算：全部锁定时清单照样可看可改）。不给 `on`
        // 时按「全开才关，否则开」切换：全部元素都开着就关，有一部分没开（含混合态）就开。
        // 没有选中元素、或改完和原来一样时是空变更，不入撤销栈。
        ArrangeAction::SetProtection { aspect, on } => {
            let selected: Vec<Element> = page
                .elements
                .iter()
                .filter(|element| {
                    layers::allows_edit(page, element)
                        && all_ids.contains(&element.base().id.as_str())
                })
                .cloned()
                .collect();
            let on = on.unwrap_or(
                !selected
                    .iter()
                    .all(|element| element.base().protection.has(aspect)),
            );
            let updated: Vec<Element> = selected
                .into_iter()
                .map(|mut element| {
                    base_mut(&mut element).protection.set(aspect, on);
                    element
                })
                .collect();
            ops::update_elements(page, &updated)?
        }
        // 取消所有保护：清掉选区里全部元素的保护清单（`locked` 不动）。一项都没开的元素不进修改
        ArrangeAction::ClearProtection => {
            let updated: Vec<Element> = page
                .elements
                .iter()
                .filter(|element| {
                    layers::allows_edit(page, element)
                        && all_ids.contains(&element.base().id.as_str())
                        && !element.base().protection.is_empty()
                })
                .cloned()
                .map(|mut element| {
                    base_mut(&mut element).protection = Protection::default();
                    element
                })
                .collect();
            ops::update_elements(page, &updated)?
        }
    };
    if wires_only && (layout || position) {
        // 排列单元的位移以呈现框为准，绑定线的占位框本身不参与绘制。
        // 从原始路线应用一次同样的位移，避免重算端口或把折点移动两次。
        for entry in &mut change.elements {
            if let (Some(before), Some(after)) = (&entry.before, &mut entry.after) {
                let delta = Point::new(
                    after.base().x - before.base().x,
                    after.base().y - before.base().y,
                );
                *after = translate_wire(page, before, delta);
            }
        }
        change.elements.retain(|c| c.before != c.after);
    }
    // 连续微调并成一步撤销：合并键带上页面与选择集——换页或换选择集之后的微调是另一步，
    // 不能并到不相关的那一步里（并不进去还会把修改丢掉）
    let merge_key = match (&action, &change.page_id) {
        (ArrangeAction::Nudge { .. }, Some(page_id)) => {
            let mut ids: Vec<&str> = selected.iter().map(String::as_str).collect();
            ids.sort_unstable();
            Some(format!("nudge:{page_id}:{}", ids.join(",")))
        }
        _ => None,
    };
    Ok((change, merge_key))
}

/// 整组排列用的当前页元素 id（页面顺序）。
pub(super) fn expanded_selection(page: &Page, editor: &Editor) -> Vec<String> {
    super::expand_groups_where(page, &editor.selection, |element| {
        !layers::is_hidden(page, element)
    })
}

pub fn handle_clipboard(state: &mut EngineState, req: ClipboardRequest) -> AppResult<SceneDto> {
    super::check_target(state, req.target.as_ref())?;
    let zoom = req.zoom;
    let modified = {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        match req.action {
            ClipboardAction::Copy => {
                // 锁定的元素不复制：锁定的意思是「别动它」，多选里带着它复制时只带走没锁的
                let mut copied = crate::engine::containers::with_contents(
                    &page,
                    movable_selected(&page, editor),
                );
                if !copied.is_empty() {
                    super::edit::prepare_clipboard(&page, &mut copied);
                    editor.clipboard = copied;
                    editor.paste_count = 0;
                }
                false
            }
            ClipboardAction::Cut => super::edit::delete_selection(editor, &page, true)?,
            ClipboardAction::Paste => paste_clipboard(editor, req.at)?,
            ClipboardAction::Duplicate => {
                let mut originals: Vec<Element> = crate::engine::containers::with_contents(
                    &page,
                    movable_selected(&page, editor),
                );
                if originals.is_empty() {
                    false
                } else {
                    super::edit::prepare_clipboard(&page, &mut originals);
                    let copies = ops::clone_for_paste(&page, &originals, PASTE_OFFSET, None);
                    let ids: Vec<String> = copies
                        .iter()
                        .map(|element| element.base().id.clone())
                        .collect();
                    // 再制的内容同时进剪贴板：随后的「粘贴」接着往下错开
                    editor.clipboard = originals;
                    editor.paste_count = 1;
                    commit_change_as(
                        editor,
                        ops::insert_elements(&page, &copies),
                        None,
                        HistoryKind::Duplicate,
                    )?;
                    editor.selection = ids;
                    true
                }
            }
        }
    };
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, zoom)
}

/// 粘贴应用内剪贴板：副本相对原件错开一格（连续粘贴逐次多错开），选中副本。
/// 给了 `at`（「粘贴到此处」）就把剪贴板内容的包围盒中心落到这个点上，不再逐次错位。
/// 返回文档是否变了（剪贴板是空的就什么都不做）。
fn paste_clipboard(editor: &mut Editor, at: Option<Point>) -> AppResult<bool> {
    let page = active_page(editor)?.clone();
    if editor.clipboard.is_empty() {
        return Ok(false);
    }
    let next_count = editor.paste_count + usize::from(at.is_none());
    let step = PASTE_OFFSET * next_count as f64;
    let mut copies = ops::clone_for_paste(&page, &editor.clipboard, step, at);
    // 逐个判定原层是否可写，避免把副本放进隐藏或锁定的层。
    for copy in &mut copies {
        layers::settle(&page, copy);
    }
    let ids: Vec<String> = copies
        .iter()
        .map(|element| element.base().id.clone())
        .collect();
    // 剪切 / 粘贴 / 再制落下来的与删除 / 插入同形：种类由命令给（「粘贴到此处」与系统剪贴板的
    // 导入也走这里，同样算粘贴）
    commit_change_as(
        editor,
        ops::insert_elements(&page, &copies),
        None,
        HistoryKind::Paste,
    )?;
    editor.paste_count = next_count;
    editor.selection = ids;
    Ok(true)
}

/// 导出应用内剪贴板的内容（元素数组的 JSON）。系统剪贴板的读写在前端，引擎只经这里把内容交出去。
pub fn handle_clipboard_export(state: &mut EngineState) -> AppResult<String> {
    let editor = editor_of_mut(state)?;
    Ok(serde_json::to_string(&editor.clipboard)?)
}

/// 把系统剪贴板上的内容交给引擎的剪贴板，随后等价于一次粘贴：
/// - `json`：`clipboard_export` 导出的图形数据（不是本产品的格式就报 `invalid_input`）；
/// - `text`：纯文本，按行拆成文本框（每个非空行一个，空行留出一行的间隔），落在 `within`
///   （当前可视区，页面坐标）的左上角，没给可视区就落在页面左上角，宽度取那一片的宽度；
/// - `rich`：富文本块（文字 + 图片），按先后从同一落点往下排，见 [`rich_as_elements`]。
///
/// 交进来的内容与剪贴板里已有的一模一样时（同一个应用里刚复制就粘贴）不重置错位计数，
/// 结果与普通粘贴完全一致。只读查看下静默返回场景：应用内剪贴板不动，富文本里的图片
/// 也就不会先存进资源表（它在 `commit_change` 的只读守卫之前就写库）。
pub fn handle_clipboard_import(
    state: &mut EngineState,
    req: ClipboardImportRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    if state.editor.as_ref().is_some_and(|editor| editor.read_only) {
        return scene_snapshot(state, zoom);
    }
    super::check_target(state, req.target.as_ref())?;
    let page_size = active_page(editor_of_mut(state)?)?.size;
    let area = req
        .within
        .unwrap_or_else(|| Bounds::from_rect(0.0, 0.0, page_size.width, page_size.height));
    let mut imported = if let Some(blocks) = req.rich.as_deref() {
        rich_as_elements(state, blocks, area)?
    } else {
        match (req.json.as_deref(), req.text.as_deref()) {
            (Some(json), _) => import_elements(json)?,
            (None, Some(text)) => {
                let elements = text_as_elements(&state.fonts, text, area);
                if elements.is_empty() {
                    return Err(AppError::InvalidInput("剪贴板里没有文字".to_string()));
                }
                elements
            }
            (None, None) => {
                return Err(AppError::InvalidInput(
                    "没有可粘贴的内容：需要图形数据或文字".to_string(),
                ));
            }
        }
    };
    validate_imported(state, &imported)?;
    let modified = {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        super::ensure_insert_layer(page)?;
        // 纯文本没有原图层，和新建文本框一样进当前层。
        if req.json.is_none() {
            for item in &mut imported {
                layers::assign_target(page, item);
            }
        }
        crate::engine::table::normalize_clipboard(&mut imported);
        if editor.clipboard != imported {
            editor.clipboard = imported;
            editor.paste_count = 0;
        }
        paste_clipboard(editor, None)?
    };
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, zoom)
}

/// 校验导入的图形引用的图片 / 填充图 / 附件都还在库里。
fn validate_imported(state: &EngineState, imported: &[Element]) -> AppResult<()> {
    for item in imported {
        if let Some(pic) = item.fill_image() {
            let (width, height) = pic.pixel_size();
            if !pic.valid_dimensions() || !state.db.matches_image(&pic.asset_id, width, height)? {
                return Err(AppError::InvalidInput("剪贴板中的填充图片缺失".into()));
            }
        }
        if let Element::Image(image) = item {
            if !state
                .db
                .matches_image(&image.asset_id, image.pixel_width, image.pixel_height)?
            {
                return Err(AppError::InvalidInput("剪贴板中的图片缺失".into()));
            }
        }
        if let Element::Shape(card) = item {
            if let Some(photo) = &card.photo {
                check_photo(state, photo)?;
            }
        }
        if let Some(fields) = &item.base().properties {
            crate::engine::shape_data::validate(fields)?;
        }
        if let Some(files) = &item.base().attachments {
            use crate::engine::attachment;
            attachment::validate(files)?;
            for f in files {
                if !state
                    .db
                    .load_asset(&f.asset_id)?
                    .is_some_and(|a| a.mime == attachment::MIME && a.data.len() == f.size as usize)
                {
                    return Err(AppError::InvalidInput("剪贴板中的附件缺失".into()));
                }
            }
        }
    }
    Ok(())
}

fn scratch_items(state: &EngineState) -> AppResult<Vec<ScratchItem>> {
    Ok(state
        .db
        .list_scratch()?
        .into_iter()
        .map(|record| ScratchItem {
            count: serde_json::from_str::<Vec<Element>>(&record.data)
                .map(|elements| elements.len() as u32)
                .unwrap_or(0),
            id: record.id,
            created_at: record.created_at,
        })
        .collect())
}

/// 便签簿列表：存下来的图形片段（元素数 + 存入时间），新的在前。
pub fn handle_scratch_list(state: &mut EngineState) -> AppResult<Vec<ScratchItem>> {
    scratch_items(state)
}

/// 把当前选中的图形按 `clipboard_export` 的格式存进便签簿，返回最新的列表。
pub fn handle_scratch_add(
    state: &mut EngineState,
    _req: ScratchAddRequest,
) -> AppResult<Vec<ScratchItem>> {
    let json = {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        let mut copied =
            crate::engine::containers::with_contents(page, movable_selected(page, editor));
        if copied.is_empty() {
            return Err(AppError::InvalidInput(
                "先选中要存入便签簿的图形".to_string(),
            ));
        }
        super::edit::prepare_clipboard(page, &mut copied);
        serde_json::to_string(&copied)?
    };
    state.db.add_scratch(&json)?;
    scratch_items(state)
}

/// 删掉一条便签，返回最新的列表。
pub fn handle_scratch_remove(
    state: &mut EngineState,
    req: ScratchRemoveRequest,
) -> AppResult<Vec<ScratchItem>> {
    if !state.db.remove_scratch(&req.id)? {
        return Err(AppError::NotFound(format!("便签 {} 不存在", req.id)));
    }
    scratch_items(state)
}

/// 把便签里存的图形片段贴进当前页（`x` / `y` 给了就落到那个点），一步粘贴撤销。
pub fn handle_scratch_put(state: &mut EngineState, req: ScratchPutRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    // 只读查看：贴便签是修改，连应用内剪贴板与选区都不动
    if state.editor.as_ref().is_some_and(|editor| editor.read_only) {
        return scene_snapshot(state, zoom);
    }
    let data = state
        .db
        .get_scratch(&req.id)?
        .ok_or_else(|| AppError::NotFound(format!("便签 {} 不存在", req.id)))?;
    let mut imported = import_elements(&data)?;
    validate_imported(state, &imported)?;
    let at = match (req.x, req.y) {
        (Some(x), Some(y)) => Some(Point::new(x, y)),
        _ => None,
    };
    let modified = {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?;
        super::ensure_insert_layer(page)?;
        crate::engine::table::normalize_clipboard(&mut imported);
        editor.clipboard = imported;
        editor.paste_count = 0;
        paste_clipboard(editor, at)?
    };
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, zoom)
}

/// 解析 `clipboard_export` 导出的图形数据；读不出元素数组就不是本产品的格式。
fn import_elements(json: &str) -> AppResult<Vec<Element>> {
    serde_json::from_str(json)
        .map_err(|_| AppError::InvalidInput("剪贴板里的内容不是本产品的图形数据".to_string()))
}

/// 纯文本按行拆成文本框，从 `area` 的左上角竖着排下去；高度按文字量好（文本框高度跟着内容走）。
fn text_as_elements(measurer: &dyn TextMeasurer, text: &str, area: Bounds) -> Vec<Element> {
    let mut elements = Vec::new();
    let mut y = area.min_y;
    for line in text.split('\n').map(|line| line.trim_end_matches('\r')) {
        if line.trim().is_empty() {
            // 空行不放文本框，只把后面的内容往下挪一行（按上一个文本框的高）
            if let Some(Element::Text(previous)) = elements.last() {
                y += previous.base.height + TEXT_LINE_GAP;
            }
            continue;
        }
        let props = TextProps::for_text_box(line, TextStyle::default());
        let height = render::text_block_height(measurer, &props, area.width());
        elements.push(Element::Text(TextElement {
            base: ElementBase::new(area.min_x, y, area.width(), height),
            text: props,
            style: Default::default(),
        }));
        y += height + TEXT_LINE_GAP;
    }
    elements
}

/// 富文本块从 `area` 的左上角往下排：文字块是一个文本框（宽度取 `area` 的宽，高度按文字量好、
/// 随文字走），图片块的字节先存进资源表、再等比缩到 `area` 的宽度以内且每边不超过
/// [`super::image::MAX_IMAGE_SIDE`]；块与块之间留一行的间隔。认不出的图片跳过，
/// 一块都落不下来报 `invalid_input`。
fn rich_as_elements(
    state: &mut EngineState,
    blocks: &[PasteBlock],
    area: Bounds,
) -> AppResult<Vec<Element>> {
    let mut elements = Vec::new();
    let mut y = area.min_y;
    for block in blocks {
        match block {
            PasteBlock::Text { text } => {
                if text.trim().is_empty() {
                    continue;
                }
                let props = TextProps::for_text_box(text.trim(), TextStyle::default());
                let height = render::text_block_height(&state.fonts, &props, area.width());
                elements.push(Element::Text(TextElement {
                    base: ElementBase::new(area.min_x, y, area.width(), height),
                    text: props,
                    style: Default::default(),
                }));
                y += height + TEXT_LINE_GAP;
            }
            PasteBlock::Image { data_url } => {
                let Ok((format, pixels, bytes)) = crate::engine::image::parse_data_url(data_url)
                else {
                    continue;
                };
                let (width, height) = super::image::display_size(
                    pixels,
                    (area.width(), super::image::MAX_IMAGE_SIDE),
                );
                let asset_id = new_id();
                state.db.insert_asset(&crate::database::AssetRecord {
                    id: asset_id.clone(),
                    mime: format.mime.to_string(),
                    width: pixels.width,
                    height: pixels.height,
                    data: bytes,
                })?;
                elements.push(Element::Image(crate::engine::model::ImageElement::new(
                    ElementBase::new(area.min_x, y, width, height),
                    asset_id,
                    format.mime,
                    pixels.width,
                    pixels.height,
                    "",
                )));
                y += height + TEXT_LINE_GAP;
            }
        }
    }
    if elements.is_empty() {
        return Err(AppError::InvalidInput(
            "剪贴板里没有可粘贴的内容".to_string(),
        ));
    }
    Ok(elements)
}

fn transfer_pages(
    state: &mut EngineState,
    source: &str,
    pages: &[String],
    target: Option<&str>,
    title: Option<&str>,
    keep: bool,
) -> AppResult<()> {
    use crate::engine::{file_format::reidentify, model::Document};
    let editor = editor_of_mut(state)?;
    let doc = &editor.doc;
    let ids: std::collections::HashSet<_> = pages.iter().collect();
    let mut selected: Vec<_> = doc
        .pages
        .iter()
        .filter(|p| ids.contains(&p.id))
        .cloned()
        .collect();
    if doc.id != source
        || target == Some(source)
        || pages.is_empty()
        || ids.len() != pages.len()
        || selected.len() != pages.len()
        || (!keep && selected.len() == doc.pages.len())
    {
        return Err(AppError::InvalidInput(
            "请重新选择要移动的页面，原文件至少保留一页".into(),
        ));
    }
    // 带上这些页面引用的分节（换新标识），目标文档里分节也跟着过去
    let carried_sections = crate::engine::sections::carry_sections(&mut selected, &doc.sections);
    let mut copy = Document {
        id: String::new(),
        pages: selected,
        active_page: 0,
        title: String::new(),
        theme: doc.theme.clone(),
        sections: carried_sections,
        template: doc.template.clone(),
        repair_notes: Vec::new(),
    };
    let mut change = ops::ChangeSet::default();
    let remaining = if keep {
        None
    } else {
        for page in &copy.pages {
            change.pages.extend(ops::delete_page(doc, &page.id)?.pages);
        }
        let mut after = doc.clone();
        change.apply(&mut after)?;
        let current = active_page(editor)?;
        after.active_page = after
            .pages
            .iter()
            .position(|p| p.id == current.id)
            .unwrap_or_else(|| {
                doc.pages[..doc.active_page]
                    .iter()
                    .filter(|p| !ids.contains(&p.id))
                    .count()
                    .saturating_sub(1)
            });
        Some(after)
    };
    // 同一批的页面一起换标识，跨页链接和图层归属才会一起更新。
    reidentify(&mut copy, &mut []);
    let (target, start) = if let Some(id) = target {
        if !state
            .db
            .list_documents()?
            .iter()
            .any(|d| d.open && d.id == id)
        {
            return Err(AppError::InvalidInput("目标文件已关闭".into()));
        }
        let mut dest = state
            .db
            .load_document(id)?
            .ok_or_else(|| AppError::NotFound("目标文件不存在".into()))?;
        let start = dest.pages.len();
        dest.sections.extend(std::mem::take(&mut copy.sections));
        for mut page in copy.pages {
            let base = page.name.clone();
            let mut suffix = 2;
            while dest.pages.iter().any(|other| other.name == page.name) {
                page.name = format!("{base} ({suffix})");
                suffix += 1;
            }
            dest.pages.push(page);
        }
        (dest, Some(start))
    } else {
        let name = title.unwrap_or_default().trim();
        if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
            return Err(AppError::InvalidInput("文件名无效".into()));
        }
        copy.title = name.to_owned();
        (copy, None)
    };
    // 相同 change 已在副本上完整执行过。事务失败时内存、选区和撤销栈均不动。
    state
        .db
        .transfer_pages(remaining.as_ref(), &target, start)?;
    if let Some(after) = remaining {
        let editor = editor_of_mut(state)?;
        // 移走的页面让源文档里的某些分节空掉了：随同一步去掉
        let removed: Vec<String> = ids.iter().map(|id| (*id).clone()).collect();
        let sections = crate::engine::sections::after_removing(&editor.doc, &removed);
        commit_change_with_sections(
            editor,
            change,
            Some(sections),
            Some(HistoryKind::PageDelete),
        )?;
        editor.doc.active_page = after.active_page;
        after_structural_change(editor);
        editor.scene_base.get_mut().take();
        editor.history.revision = None;
        editor.dirty = false;
    }
    Ok(())
}

/// 页面命令（加页 / 切页 / 重命名 / 删除 / 复制 / 移动 / 尺寸 / 背景 / 装饰 / 传入）。
/// 凡换过当前页（切页、加页、复制页、删当前页、传入页……），换之前那一页记进导航栈——状态栏的
/// 后退能退回来；`nav_back` / `nav_forward` 自己切页时不经过这里，不再压栈。
pub fn handle_page(state: &mut EngineState, req: PageRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let before = state
        .editor
        .as_ref()
        .and_then(|editor| editor.doc.pages.get(editor.doc.active_page))
        .map(|page| page.id.clone());
    let mut scene = handle_page_inner(state, req)?;
    let mut cleared_drill = false;
    if let (Some(before), Some(editor)) = (before, state.editor.as_mut()) {
        let now = editor
            .doc
            .pages
            .get(editor.doc.active_page)
            .map(|page| page.id.clone());
        if now.is_some() && now.as_deref() != Some(before.as_str()) {
            editor.nav.push(&before);
            // 换了页就不留在原来那一页的钻取里
            if editor.drill.take().is_some() {
                super::sync_view_hidden(editor);
                cleared_drill = true;
            }
            // 场景是压栈之前拍的快照：导航的可用状态要按压栈之后补上
            scene.nav_back = editor.nav.can_back(&editor.doc);
            scene.nav_forward = editor.nav.can_forward(&editor.doc);
        }
    }
    if cleared_drill {
        scene = scene_snapshot(state, zoom)?;
    }
    Ok(scene)
}

/// 页面导航：后退（`back` 为真）或前进一页。按页面 id 认；已经删掉的页跳过。
/// 自己切页不压栈（反向压进另一条栈）。切到哪里就停在那里、落库记一下上次所在页。
pub fn handle_nav(state: &mut EngineState, back: bool, req: SceneRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let editor = editor_of_mut(state)?;
    abandon_gesture(editor);
    let Some(current) = editor
        .doc
        .pages
        .get(editor.doc.active_page)
        .map(|page| page.id.clone())
    else {
        return scene_snapshot(state, zoom);
    };
    let mut target = None;
    {
        let stack = if back {
            &mut editor.nav.back
        } else {
            &mut editor.nav.forward
        };
        while let Some(id) = stack.pop() {
            if id == current {
                continue;
            }
            if let Some(index) = editor.doc.pages.iter().position(|page| page.id == id) {
                target = Some(index);
                break;
            }
        }
    }
    if let Some(index) = target {
        if back {
            editor.nav.forward.push(current);
        } else {
            editor.nav.back.push(current);
        }
        editor.doc.active_page = index;
        editor.drill = None;
        super::sync_view_hidden(editor);
        after_structural_change(editor);
        let id = editor.doc.id.clone();
        state.db.remember_page(&id, index)?;
    }
    scene_snapshot(state, zoom)
}

pub fn handle_nav_back(state: &mut EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    handle_nav(state, true, req)
}

pub fn handle_nav_forward(state: &mut EngineState, req: SceneRequest) -> AppResult<SceneDto> {
    handle_nav(state, false, req)
}

fn handle_page_inner(state: &mut EngineState, req: PageRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let page_defaults = state.settings.page.clone();
    {
        let editor = editor_of_mut(state)?;
        abandon_gesture(editor);
        // 只读查看：会改文档的页面操作（含移到其它文件、边框 / 水印的会话式提交）一律不做，
        // 也不压导航栈、不落库；切页照常
        if editor.read_only && !matches!(&req.action, PageAction::Switch { .. }) {
            return scene_snapshot(state, zoom);
        }
        match req.action {
            PageAction::Transfer {
                source,
                pages,
                target,
                title,
                keep,
            } => {
                transfer_pages(
                    state,
                    &source,
                    &pages,
                    target.as_deref(),
                    title.as_deref(),
                    keep,
                )?;
                return scene_snapshot(state, zoom);
            }
            PageAction::EditGuide {
                page_id,
                axis,
                from,
                to,
            } => {
                let original = active_page(editor)?;
                if original.id == page_id {
                    if let Some(after) = crate::engine::snap::edit_guide(original, axis, from, to)?
                    {
                        let changes = ops::update_page(&editor.doc, after)?;
                        commit_change_as(editor, changes, None, HistoryKind::PageGuide)?;
                    }
                }
            }
            PageAction::SetPageFields { fields } => {
                if fields.format >= 18 {
                    return Err(AppError::InvalidInput("未知日期格式".into()));
                }
                let fields = (fields.number.is_some() || fields.date.is_some()).then_some(fields);
                let mut changes = ops::ChangeSet::default();
                for page in &editor.doc.pages {
                    if page.fields != fields {
                        let after = Page {
                            fields: fields.clone(),
                            ..page.clone()
                        };
                        changes
                            .pages
                            .extend(ops::update_page(&editor.doc, after)?.pages);
                    }
                }
                commit_change_as(editor, changes, None, HistoryKind::PageFields)?;
            }
            PageAction::Setup {
                width,
                height,
                auto_expand,
                setup,
                line_jump,
                all,
            } => {
                validate_page_size(width, height)?;
                if !(1..=1_000_000).contains(&setup.scale)
                    || setup.paper.as_ref().is_some_and(|id| id.len() > 128)
                {
                    return Err(AppError::InvalidInput("无效的比例尺或纸型".to_string()));
                }
                let mut changes = ops::ChangeSet::default();
                for (index, original) in editor.doc.pages.iter().enumerate() {
                    if !all && index != editor.doc.active_page {
                        continue;
                    }
                    let after = Page {
                        size: PageSize { width, height },
                        auto_expand,
                        line_jump,
                        setup: Some(setup.clone()),
                        ..original.clone()
                    };
                    if &after != original {
                        changes
                            .pages
                            .extend(ops::update_page(&editor.doc, after)?.pages);
                    }
                }
                commit_change_as(editor, changes, None, HistoryKind::PageSetup)?;
            }
            PageAction::Resize { width, height } => {
                validate_page_size(width, height)?;
                let page_id = active_page(editor)?.id.clone();
                let size = PageSize { width, height };
                commit_change(
                    editor,
                    ops::set_page_size(&editor.doc, &page_id, size)?,
                    None,
                )?;
            }
            PageAction::Background { color } => {
                let after = Page {
                    background: color,
                    ..active_page(editor)?.clone()
                };
                commit_change(editor, ops::update_page(&editor.doc, after)?, None)?;
            }
            PageAction::SetAutoExpand { enabled } => {
                let page_id = active_page(editor)?.id.clone();
                commit_change(
                    editor,
                    ops::set_page_auto_expand(&editor.doc, &page_id, enabled)?,
                    None,
                )?;
            }
            PageAction::FitToDrawing => {
                let after = ops::fit_page_to_content(active_page(editor)?).ok_or_else(|| {
                    AppError::InvalidInput("页面上还没有图形，没有可适应的内容".to_string())
                })?;
                commit_change(editor, ops::update_page(&editor.doc, after)?, None)?;
            }
            PageAction::Add => {
                // 新页面用「选项」里的默认页面尺寸（不跟着当前页走）
                let size = page_defaults.page_size();
                let index = editor.doc.active_page + 1;
                let mut page = Page::new(next_page_name(&editor.doc), size);
                page.fields = active_page(editor)?.fields.clone();
                commit_change(
                    editor,
                    ops::insert_page(&editor.doc, page, Some(index)),
                    None,
                )?;
                editor.doc.active_page = index;
                after_structural_change(editor);
            }
            PageAction::Switch { index } => {
                let index = page_index(editor.doc.pages.len(), index)?;
                let id = editor.doc.id.clone();
                // 上次落库失败时先重试，不能把尚未保存的内容当作纯导航。
                if editor.dirty {
                    commit_autosave(state)?;
                }
                state.db.remember_page(&id, index)?;
                let editor = editor_of_mut(state)?;
                editor.doc.active_page = index;
                after_structural_change(editor);
                return scene_snapshot(state, zoom);
            }
            PageAction::Rename { index, name } => {
                let name = name.trim();
                if name.is_empty() {
                    return Err(AppError::InvalidInput("页面名不能为空".to_string()));
                }
                let index = page_index(editor.doc.pages.len(), index)?;
                let current = &editor.doc.pages[index];
                let (page_id, unchanged) = (current.id.clone(), current.name == name);
                if !unchanged {
                    commit_change(editor, ops::rename_page(&editor.doc, &page_id, name)?, None)?;
                }
            }
            PageAction::Delete { index } => {
                let index = page_index(editor.doc.pages.len(), index)?;
                if editor.doc.pages.len() == 1 {
                    return Err(AppError::InvalidInput(
                        "文档至少保留一页，不能删除最后一页".to_string(),
                    ));
                }
                let page_id = editor.doc.pages[index].id.clone();
                let change = ops::delete_page(&editor.doc, &page_id)?;
                // 删掉某一节的最后一页时，这个空节随同一步去掉
                let sections = crate::engine::sections::after_removing(
                    &editor.doc,
                    std::slice::from_ref(&page_id),
                );
                commit_change_with_sections(editor, change, Some(sections), None)?;
                if editor.doc.active_page >= index {
                    editor.doc.active_page = editor.doc.active_page.saturating_sub(1);
                }
                after_structural_change(editor);
            }
            PageAction::Duplicate { index } => {
                let index = page_index(editor.doc.pages.len(), index)?;
                // 副本的名字取下一个不重名的默认页名；插到源页之后并切过去
                let source = editor.doc.pages[index].clone();
                let name = next_page_name(&editor.doc);
                // 副本落下来的与加页同形：复制页面的种类由命令给
                commit_change_as(
                    editor,
                    ops::duplicate_page(&editor.doc, &source, &name, index + 1),
                    None,
                    HistoryKind::PageDuplicate,
                )?;
                editor.doc.active_page = index + 1;
                after_structural_change(editor);
            }
            PageAction::Move { index, to } => {
                let index = page_index(editor.doc.pages.len(), index)?;
                let to = page_index(editor.doc.pages.len(), to)?;
                // 挪完还停在原来那一页：按页面 id 认，不按下标
                let active_id = editor
                    .doc
                    .pages
                    .get(editor.doc.active_page)
                    .map(|page| page.id.clone());
                let page_id = editor.doc.pages[index].id.clone();
                // 落点在别的节里（越过了节边界）：页面跟着归进落点邻页所在的节——位置与归属一次改，
                // 「同一节的页面连续」的不变量才不会破（否则节头会重复出现）；同节里挪动照旧只换位置
                let landing_section = editor
                    .doc
                    .pages
                    .get(to)
                    .and_then(|page| page.section_id.clone());
                if landing_section != editor.doc.pages[index].section_id {
                    let edit = crate::engine::sections::move_to_section(
                        &editor.doc,
                        index,
                        landing_section.as_deref(),
                        Some(to),
                    )?;
                    commit_change_with_sections(
                        editor,
                        edit.change,
                        Some(edit.sections),
                        Some(HistoryKind::PageMove),
                    )?;
                } else {
                    commit_change(editor, ops::move_page(&editor.doc, &page_id, to)?, None)?;
                }
                if let Some(active_id) = active_id {
                    if let Some(at) = editor
                        .doc
                        .pages
                        .iter()
                        .position(|page| page.id == active_id)
                    {
                        editor.doc.active_page = at;
                    }
                }
                after_structural_change(editor);
            }
            PageAction::NewSection { index, name } => {
                let index = page_index(editor.doc.pages.len(), index)?;
                let edit = crate::engine::sections::new_section(&editor.doc, index, &name)?;
                commit_change_with_sections(
                    editor,
                    edit.change,
                    Some(edit.sections),
                    Some(HistoryKind::SectionAdd),
                )?;
            }
            PageAction::RenameSection { section, name } => {
                let edit = crate::engine::sections::rename_section(&editor.doc, &section, &name)?;
                commit_change_with_sections(
                    editor,
                    edit.change,
                    Some(edit.sections),
                    Some(HistoryKind::SectionRename),
                )?;
            }
            PageAction::MoveToSection { index, section, to } => {
                let index = page_index(editor.doc.pages.len(), index)?;
                let to = to
                    .map(|to| page_index(editor.doc.pages.len(), to))
                    .transpose()?;
                let active_id = editor
                    .doc
                    .pages
                    .get(editor.doc.active_page)
                    .map(|page| page.id.clone());
                let edit = crate::engine::sections::move_to_section(
                    &editor.doc,
                    index,
                    section.as_deref(),
                    to,
                )?;
                commit_change_with_sections(
                    editor,
                    edit.change,
                    Some(edit.sections),
                    Some(HistoryKind::SectionAssign),
                )?;
                // 挪完还停在原来那一页：按页面 id 认，不按下标
                if let Some(active_id) = active_id {
                    if let Some(at) = editor
                        .doc
                        .pages
                        .iter()
                        .position(|page| page.id == active_id)
                    {
                        editor.doc.active_page = at;
                    }
                }
                after_structural_change(editor);
            }
            PageAction::SetLineJump { style } => {
                // 跳线样式是页面属性：与背景色一样整页更新，进撤销栈
                let after = Page {
                    line_jump: style,
                    ..active_page(editor)?.clone()
                };
                commit_change(editor, ops::update_page(&editor.doc, after)?, None)?;
            }
            PageAction::SetStyleRules { rules } => {
                // 页面属性：整页更新、一步撤销。空数组按没有规则存（不落空列）
                crate::engine::style_rules::validate(&rules)?;
                let after = Page {
                    style_rules: (!rules.is_empty()).then_some(rules),
                    ..active_page(editor)?.clone()
                };
                commit_change_as(
                    editor,
                    ops::update_page(&editor.doc, after)?,
                    None,
                    HistoryKind::ShapeData,
                )?;
            }
            PageAction::SetSteps { steps } => {
                // 页面属性：滤掉页面上已经不在的元素 id 与重复；空步丢掉。整页更新、一步撤销。
                let page = active_page(editor)?.clone();
                let valid: std::collections::HashSet<String> = page
                    .elements
                    .iter()
                    .map(|element| element.base().id.clone())
                    .collect();
                let mut seen = std::collections::HashSet::new();
                let mut cleaned = Vec::new();
                for step in steps {
                    let ids: Vec<String> = step
                        .ids
                        .into_iter()
                        .filter(|id| valid.contains(id) && seen.insert(id.clone()))
                        .collect();
                    if !ids.is_empty() {
                        cleaned.push(crate::engine::model::PageStep { ids });
                    }
                }
                let after = Page {
                    steps: cleaned,
                    ..page
                };
                commit_change_as(
                    editor,
                    ops::update_page(&editor.doc, after)?,
                    None,
                    HistoryKind::PageSteps,
                )?;
            }
            PageAction::SetFrame { frame, session } => {
                // 引擎侧收一遍：界面送来的越界值、画不出东西的组合在这里定形
                let frame = frame.and_then(|frame| frame.sanitized());
                let after = Page {
                    frame,
                    ..active_page(editor)?.clone()
                };
                commit_page_decoration(
                    editor,
                    ops::update_page(&editor.doc, after)?,
                    session.as_deref(),
                    SESSION_KEY_FRAME,
                )?;
            }
            PageAction::SetWatermark { watermark, session } => {
                let watermark = watermark.and_then(|watermark| watermark.sanitized());
                let after = Page {
                    watermark,
                    ..active_page(editor)?.clone()
                };
                commit_page_decoration(
                    editor,
                    ops::update_page(&editor.doc, after)?,
                    session.as_deref(),
                    SESSION_KEY_WATERMARK,
                )?;
            }
            PageAction::SetBackgroundImage { image } => {
                // 只是页面属性：整页快照更新，进撤销栈；空资源 / 非法的原始尺寸当作「没有」
                let image = image.filter(|image| {
                    !image.asset_id.is_empty()
                        && image.width.is_finite()
                        && image.width > 0.0
                        && image.height.is_finite()
                        && image.height > 0.0
                });
                let after = Page {
                    background_image: image,
                    ..active_page(editor)?.clone()
                };
                commit_change(editor, ops::update_page(&editor.doc, after)?, None)?;
            }
        }
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 校验直接调整与页面设置共用的物理尺寸。
fn validate_page_size(width: f64, height: f64) -> AppResult<()> {
    if !(50.0..=20_000.0).contains(&width) || !(50.0..=20_000.0).contains(&height) {
        return Err(AppError::InvalidInput(
            "页面尺寸需在 50–20000 pt 之间".to_string(),
        ));
    }
    Ok(())
}

fn page_index(len: usize, index: u32) -> AppResult<usize> {
    let index = index as usize;
    if index >= len {
        return Err(AppError::NotFound(format!("页面 {index} 不存在")));
    }
    Ok(index)
}

/// 「边框和标题选项」对话框的会话键：对话框里连续的调整并入同一步撤销。
const SESSION_KEY_FRAME: &str = "page.frame";
/// 「自定义水印」对话框的会话键。
const SESSION_KEY_WATERMARK: &str = "page.watermark";

/// 页面装饰的提交：普通提交（下拉里选预置，没有会话标识）或会话式（对话框里连续调整——
/// 并入同一步撤销、不看时间窗；取消 / Esc 由前端撤销这一步收掉）。会话键带上每次打开的
/// 会话标识：两次打开对话框的调整不并成一步。
fn commit_page_decoration(
    editor: &mut Editor,
    change: ops::ChangeSet,
    session: Option<&str>,
    key: &str,
) -> AppResult<()> {
    // 会话式提交不经过 commit_change：只读的中央守卫管不到这里，自己判
    if editor.read_only {
        return Ok(());
    }
    match session {
        Some(session) => {
            crate::commands::edit::abandon_gesture(editor);
            // 与 commit_change 同一条路：先应用到文档，再入撤销栈（commit_session 只入栈）
            change.apply(&mut editor.doc)?;
            editor
                .history
                .commit_session(change, format!("{key}:{session}"));
            Ok(())
        }
        None => commit_change(editor, change, None),
    }
}

/// 下一个不重名的默认页名（「页面-N」）。
fn next_page_name(doc: &crate::engine::model::Document) -> String {
    let mut n = 1;
    loop {
        let name = format!("页面-{n}");
        if doc.pages.iter().all(|page| page.name != name) {
            return name;
        }
        n += 1;
    }
}

/// 按两端坐标插入连接线：端点落在形状 / 文本上就钉到最近的胶点，否则是自由端。
pub fn handle_connector_insert(
    state: &mut EngineState,
    req: ConnectorInsertRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    // 线型照请求里给的走；终点箭头、线宽、虚线取应用设置的「默认连接线」
    let connector_defaults = state.settings.connector.line_style();
    {
        let editor = editor_of_mut(state)?;
        let page = active_page(editor)?.clone();
        let (start, _) = connection_target(&page, "", req.start, zoom);
        let (end, _) = connection_target(&page, "", req.end, zoom);
        let mut element = Element::Connector(ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: req.connector,
            start,
            end,
            waypoints: Vec::new(),
            style: connector_defaults,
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
        // 新连接线进当前层
        layers::assign_target(&page, &mut element);
        let id = element.base().id.clone();
        commit_change(editor, ops::insert_elements(&page, &[element]), None)?;
        editor.selection = vec![id];
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 悬浮「+」快速添加：在来源图形第 `port` 边（0=上，1=右，2=下，3=左，按图形画出来的样子数）的
/// 外侧放一个同尺寸的新图形，并连上连接线。来源镜像过时按镜像之后的样子算：点右边那个「+」
/// 新图形就出现在右边，连接线落在朝右的那个端口上。
pub fn handle_connected_shape_insert(
    state: &mut EngineState,
    req: ConnectedInsertRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    {
        let editor = editor_of_mut(state)?;
        abandon_gesture(editor);
        // 接不上（线头已经钉在图形上、这一端受保护……）就是空操作：现场不动、选择集不换
        if let Some((change, shape_id)) = connected_change(editor, &req)? {
            commit_change(editor, change, None)?;
            editor.selection = vec![shape_id];
        }
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 快速添加的变更与新图形的 id。`free_end`（双击悬空的线头）接不上时是 `None`。
fn connected_change(
    editor: &Editor,
    req: &ConnectedInsertRequest,
) -> AppResult<Option<(ops::ChangeSet, String)>> {
    let zoom = req.zoom;
    let page = active_page(editor)?;
    // 双击悬空的线头：在线头上接一个新图形（`source` 是连接线的 id，`port` 0 = 起点、1 = 终点）
    if req.free_end.unwrap_or(false) {
        return attach_to_end(page, req);
    }
    let Some(element @ Element::Shape(source)) = ports::find_element(page, &req.source) else {
        return Err(AppError::NotFound(format!(
            "元素 {} 不存在或不是图形",
            req.source
        )));
    };
    // 「阻止连接」：不能从它身上拉出新连接线（界面上不显示它的「+」，这里是给程序调用的兜底）
    if !super::accepts_new_connection(page, element) {
        return Err(AppError::InvalidInput(
            "这个图形设置了「阻止连接」，不能从它拉出连接线".to_string(),
        ));
    }
    let workspace = editor
        .doc
        .template
        .as_deref()
        .and_then(crate::engine::templates::workspace);
    if let Some(action) = req.branch {
        let ws = workspace
            .as_ref()
            .ok_or_else(|| AppError::InvalidInput("缺少图种".into()))?;
        return crate::engine::branches::insert(page, ws, source, action).map(Some);
    }
    // 来源的固定端口表（几何来源 + 自定义连接点）：端口与胶点都从它取
    let table = ports::PortTable::of(source);
    // 「+」所在的边是按图形画出来的样子数的：朝外方向就是这个方向随来源旋转
    let side = req.port % ports::DEFAULT_PORT_COUNT;
    let outward = match side {
        0 => Point::new(0.0, -1.0),
        1 => Point::new(1.0, 0.0),
        2 => Point::new(0.0, 1.0),
        _ => Point::new(-1.0, 0.0),
    };
    let normal = rotate_vector(outward, source.base.rotation);
    // 来源上的端口：朝这条边最对得上的那个固定端口（内置形状就是这条边自己的胶点；镜像过的
    // 元素按翻转之后的端口算，声明了连接点或加了自定义连接点的取最朝向这一侧的那个）
    let port = ports::port_facing(&source.base, table.clone(), normal).unwrap_or(side);
    let glue = ports::glue_points(&source.base, table)
        .get(port as usize)
        .copied()
        .unwrap_or_else(|| element_center(&source.base));
    // 新图形不旋转、与来源同尺寸：中心在胶点外「间距 + 沿法向的半宽」处
    let (half_w, half_h) = (source.base.width / 2.0, source.base.height / 2.0);
    let reach = (half_w / normal.x.abs()).min(half_h / normal.y.abs());
    let gap = QUICK_ADD_GAP.max(QUICK_ADD_CLEAR_SCREEN / zoom.max(f64::MIN_POSITIVE));
    // 固定页正前方连一个图形都放不下时，按发起侧排在旁边。两图同侧接线，
    // 避免新图贴住纸边后，折线还要从另一侧绕过两张图。
    let vertical = normal.y.abs() >= normal.x.abs();
    let (at, limit, direction, extent) = if vertical {
        (glue.y, page.size.height, normal.y, source.base.height)
    } else {
        (glue.x, page.size.width, normal.x, source.base.width)
    };
    let available = if direction > 0. { limit - at } else { at };
    let alongside = !page.auto_expand && workspace.is_none() && available < extent + 3.;
    // 外侧的落点上已经有一个能连的图形：不新建，直接把来源连到它上面（按住 Alt 才一定新建）。
    // 并排摆放（固定页放不下）与图种（branch）的插入不走这条：前者的落点在纸外，
    // 后者的槽位有自己的规则
    if !alongside && req.branch.is_none() && !req.force_new.unwrap_or(false) {
        let probe = glue.add(normal.scale(gap));
        if let Some(found) = connect_to_existing(page, element, port, normal, probe, zoom) {
            return Ok(Some(found));
        }
    }
    let center = if alongside {
        glue.sub(normal.scale(reach))
    } else {
        glue.add(normal.scale(gap + reach))
    };

    let mut shape = ShapeElement::new(
        center.x - half_w,
        center.y - half_h,
        source.base.width,
        source.base.height,
        req.shape,
    );
    // 样式跟来源一致，连出来的图颜色统一
    shape.style = source.style.clone();
    // 按钮序号属于来源的局部坐标。新图保持正向，接线与找空位都按旋转后的方向。
    let facing = if alongside { normal } else { normal.scale(-1.) };
    let incoming = ports::port_facing(&shape.base, ports::PortTable::of(&shape), facing)
        .map(|index| PortRef::Index { index })
        .unwrap_or(PortRef::Auto);
    let (connector, style) = if let Some(ws) = workspace {
        crate::engine::branches::find_slot(page, &mut shape, if vertical { 2 } else { 1 }, 1.);
        crate::engine::branches::link_style(&ws)
    } else {
        crate::engine::placement::place_connected(page, &mut shape, vertical);
        (ConnectorKind::Orthogonal, LineStyle::default())
    };
    let shape_id = shape.base.id.clone();
    let connector = ConnectorElement {
        base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
        connector,
        start: Endpoint::Port {
            element_id: req.source.clone(),
            port: PortRef::Index { index: port },
        },
        end: Endpoint::Port {
            element_id: shape_id.clone(),
            port: incoming,
        },
        waypoints: Vec::new(),
        style,
        text: None,
        avoid: true,
        added: None,
        lane_divider: None,
        topic_relation: None,
        detached_dirs: None,
        parallel: None,
        flow_animation: None,
        samples: Vec::new(),
    };
    // 新图形和这条连接线都进当前层
    let mut new = [Element::Shape(shape), Element::Connector(connector)];
    for element in &mut new {
        layers::assign_target(page, element);
    }
    Ok(Some((ops::insert_elements(page, &new), shape_id)))
}

/// 双击悬空的线头：新图形顺着线头的走向摆在前面，线头改钉在它上面，与新建同一步撤销。
/// 线头钉在图形上、或这条线的这一端不能改（锁了、保护了、成组……）时什么都不做（`None`）。
/// 返回变更与新图形的 id。
fn attach_to_end(
    page: &Page,
    req: &ConnectedInsertRequest,
) -> AppResult<Option<(ops::ChangeSet, String)>> {
    let Some(element @ Element::Connector(_)) = ports::find_element(page, &req.source) else {
        return Err(AppError::NotFound(format!(
            "元素 {} 不存在或不是连接线",
            req.source
        )));
    };
    let gap = QUICK_ADD_GAP.max(QUICK_ADD_CLEAR_SCREEN / req.zoom.max(f64::MIN_POSITIVE));
    let Some((shape, line)) =
        crate::engine::splice::at_end(page, element, req.port == 1, req.shape, gap)
    else {
        return Ok(None);
    };
    let shape_id = shape.base.id.clone();
    // 新图形进当前层
    let mut added = Element::Shape(shape);
    layers::assign_target(page, &mut added);
    let mut change = ops::update_elements(page, &[Element::Connector(line)])?;
    // `merge` 只在两份变更不属于同一页时拒绝；这里的两份都来自同一页
    change.merge(ops::insert_elements(page, &[added])).ok();
    Ok(Some((change, shape_id)))
}

/// 点「+」时落点周围这么大范围内（屏幕像素）最上层的那个能连的图形就是连接目标。
const QUICK_ADD_REACH_SCREEN: f64 = 40.0;

/// 快速添加的落点附近已经有一个能连的图形：不新建，返回「来源第 `port` 个端口 → 它」的连接线变更
/// 与新连接线的 id。从上层往下找，要它就在落点附近、没锁定、没藏在层里、接受连接、不是来源自己
/// 或来源的容器，且不与来源相交。目标上的端口取最朝着来源的那一个。
fn connect_to_existing(
    page: &Page,
    source: &Element,
    port: u32,
    outward: Point,
    probe: Point,
    zoom: f64,
) -> Option<(ops::ChangeSet, String)> {
    let reach = QUICK_ADD_REACH_SCREEN / zoom.max(f64::MIN_POSITIVE);
    let near = Bounds::from_rect(probe.x - reach, probe.y - reach, 2.0 * reach, 2.0 * reach);
    let source_box = crate::engine::geom::element_bounds(source.base());
    // 擦到边不算相交（与参考软件一致）：紧挨着来源并排贴着的图形不会被落点的搜索框扫到
    let overlaps = |a: Bounds, b: Bounds| {
        a.min_x < b.max_x && a.max_x > b.min_x && a.min_y < b.max_y && a.max_y > b.min_y
    };
    let target = page.elements.iter().rev().find(|candidate| {
        let base = candidate.base();
        let bounds = crate::engine::geom::element_bounds(base);
        !matches!(candidate, Element::Connector(_))
            && base.id != source.base().id
            && !base.locked
            && super::accepts_new_connection(page, candidate)
            && source.base().container_id.as_deref() != Some(base.id.as_str())
            && overlaps(bounds, near)
            && !overlaps(bounds, source_box)
    })?;
    let base = target.base();
    // 非图形（文本框、图片）按矩形的四个端口算
    let table = match target {
        Element::Shape(shape) => ports::PortTable::of(shape),
        _ => ports::PortTable::from(crate::engine::model::ShapeKind::Rectangle),
    };
    let incoming = ports::port_facing(base, table, outward.scale(-1.0))
        .map(|index| PortRef::Index { index })
        .unwrap_or(PortRef::Auto);
    let connector = ConnectorElement {
        base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
        connector: ConnectorKind::Orthogonal,
        start: Endpoint::Port {
            element_id: source.base().id.clone(),
            port: PortRef::Index { index: port },
        },
        end: Endpoint::Port {
            element_id: base.id.clone(),
            port: incoming,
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
    };
    let connector_id = connector.base.id.clone();
    let mut element = Element::Connector(connector);
    layers::assign_target(page, &mut element);
    Some((ops::insert_elements(page, &[element]), connector_id))
}

// ---------------------------------------------------------------------------
// Tauri 命令薄封装
// ---------------------------------------------------------------------------

macro_rules! scene_command {
    ($command:ident, $handler:ident, $request:ty) => {
        #[tauri::command]
        pub fn $command(state: State<'_, SharedState>, req: $request) -> AppResult<SceneDto> {
            let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
            $handler(&mut guard, req)
        }
    };
}

scene_command!(selection_all, handle_selection_all, SceneRequest);
scene_command!(
    selection_by_kind,
    handle_selection_by_kind,
    SelectionKindRequest
);

#[tauri::command]
pub fn clipboard_export(state: State<'_, SharedState>) -> AppResult<String> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_clipboard_export(&mut guard)
}

scene_command!(
    clipboard_import,
    handle_clipboard_import,
    ClipboardImportRequest
);

#[tauri::command]
pub fn scratch_list(state: State<'_, SharedState>) -> AppResult<Vec<ScratchItem>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_scratch_list(&mut guard)
}

#[tauri::command]
pub fn scratch_add(
    state: State<'_, SharedState>,
    req: ScratchAddRequest,
) -> AppResult<Vec<ScratchItem>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_scratch_add(&mut guard, req)
}

#[tauri::command]
pub fn scratch_remove(
    state: State<'_, SharedState>,
    req: ScratchRemoveRequest,
) -> AppResult<Vec<ScratchItem>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_scratch_remove(&mut guard, req)
}

scene_command!(scratch_put, handle_scratch_put, ScratchPutRequest);
scene_command!(arrange, handle_arrange, ArrangeRequest);
scene_command!(clipboard, handle_clipboard, ClipboardRequest);
scene_command!(page, handle_page, PageRequest);
scene_command!(nav_back, handle_nav_back, SceneRequest);
scene_command!(nav_forward, handle_nav_forward, SceneRequest);
scene_command!(
    connector_insert,
    handle_connector_insert,
    ConnectorInsertRequest
);
scene_command!(
    connected_shape_insert,
    handle_connected_shape_insert,
    ConnectedInsertRequest
);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::{
        handle_element_insert, handle_gesture_begin, handle_redo, handle_selection_pick,
        handle_undo,
    };
    use crate::engine::decoration::{
        FrameDate, FrameSides, PageFrame, TitlePosition, Watermark, WatermarkLayout,
    };
    use crate::engine::dto::ConnectorInsertRequest;
    use crate::engine::dto::HistoryEntry;
    use crate::engine::dto::{
        GestureBeginRequest, GestureKind, GesturePoint, InsertShapeRequest, NewDocRequest,
        PickRequest,
    };
    use crate::engine::model::ShapeKind;
    use crate::engine::ops::{DistributeBasis, Reorder, SameWhat};
    use crate::engine::shapes::Geometry;

    /// 新建文档并横排插入 `count` 个 40×40 矩形（页面上按下标 0.. 排列，间距 50）。
    fn state_with_rects(count: usize) -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        for index in 0..count {
            handle_element_insert(
                &mut state,
                InsertShapeRequest {
                    shape: ShapeKind::Rectangle,
                    x: 10.0 + index as f64 * 50.0,
                    y: 10.0,
                    width: 40.0,
                    height: 40.0,
                    zoom: 1.0,
                    stencil: None,
                    within: None,
                    exact: None,
                    square: None,
                    onto: None,
                },
            )
            .expect("插入");
        }
        state
    }

    /// 当前页元素的几何快照（按页面顺序）。
    fn snapshot(state: &EngineState) -> Vec<ElementBase> {
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .map(|element| element.base().clone())
            .collect()
    }

    /// 按容差比较位置（旋转带浮点误差）。
    fn assert_xy(base: &ElementBase, x: f64, y: f64) {
        assert!(
            (base.x - x).abs() < 1e-9 && (base.y - y).abs() < 1e-9,
            "({}, {}) ≠ ({x}, {y})",
            base.x,
            base.y
        );
    }

    fn page_len(state: &EngineState) -> usize {
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .len()
    }

    /// 按页面下标选中元素。
    fn select(state: &mut EngineState, indexes: &[usize]) {
        let editor = state.editor.as_mut().expect("编辑器");
        let ids: Vec<String> = indexes
            .iter()
            .map(|&index| editor.doc.pages[0].elements[index].base().id.clone())
            .collect();
        editor.selection = ids;
    }

    fn arrange(state: &mut EngineState, action: ArrangeAction) -> SceneDto {
        handle_arrange(
            state,
            ArrangeRequest {
                transform_target: None,
                action,
                zoom: 1.0,
            },
        )
        .expect("排列")
    }

    fn smart(source: &str, count: u8) -> ArrangeAction {
        use crate::engine::smart_shape::{SmartLayout, SmartRule};
        ArrangeAction::SmartShape {
            source: source.into(),
            main_symbol: None,
            repeated_symbol: None,
            rule: SmartRule {
                layout: SmartLayout::Linear,
                count,
                columns: 2,
                vertical: false,
                reverse: false,
                gap_x: 10.,
                gap_y: 20.,
                angle: 0.,
                sweep: 360.,
                diameter: 200.,
                odd: Some("#aabbcc".into()),
                even: None,
            },
        }
    }

    #[test]
    fn smart_from_library_centers_new_members_and_rejects_stale_selection() {
        use crate::engine::smart_shape::SmartSymbol;
        let mut state = state_with_rects(0);
        let at = Point::new(350., 300.);
        let action = |stencil, count| {
            let ArrangeAction::SmartShape { rule, .. } = smart("", count) else {
                unreachable!()
            };
            ArrangeAction::SmartInsert {
                at,
                rule,
                repeated_symbol: SmartSymbol {
                    shape: ShapeKind::Diamond,
                    stencil,
                },
                main_symbol: Some(SmartSymbol {
                    shape: ShapeKind::Ellipse,
                    stencil: None,
                }),
            }
        };
        for invalid in [action(None, 1), action(Some("missing/symbol".into()), 3)] {
            assert!(handle_smart_preview(&mut state, invalid.clone())
                .unwrap()
                .is_none());
            assert!(arrange(&mut state, invalid).items.is_empty());
        }
        let req = action(None, 3);
        let preview = handle_smart_preview(&mut state, req.clone())
            .unwrap()
            .unwrap();
        assert_eq!(preview.items.len(), 4);
        assert_eq!(page_len(&state), 0);
        let created = arrange(&mut state, req.clone());
        assert_eq!(created.selection.unwrap().ids.len(), 4);
        let page = &state.editor.as_ref().unwrap().doc.pages[0];
        assert_eq!(ops::elements_center(page, &page.elements), Some(at));
        assert!(handle_smart_preview(&mut state, req.clone())
            .unwrap()
            .is_none());
        assert_eq!(arrange(&mut state, req).items.len(), 4);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(page_len(&state), 0);
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(page_len(&state), 4);
    }

    #[test]
    fn smart_gallery_adds_main_and_replaces_copies_atomically() {
        use crate::engine::smart_shape::SmartSymbol;
        let mut state = state_with_rects(1);
        let before = snapshot(&state);
        let id = &before[0].id;
        let action = |stencil| {
            let mut req = smart(id, 3);
            if let ArrangeAction::SmartShape {
                repeated_symbol,
                main_symbol,
                ..
            } = &mut req
            {
                *repeated_symbol = Some(SmartSymbol {
                    shape: ShapeKind::Diamond,
                    stencil: None,
                });
                *main_symbol = Some(SmartSymbol {
                    shape: ShapeKind::Ellipse,
                    stencil,
                });
            }
            req
        };
        assert!(
            handle_smart_preview(&mut state, action(Some("missing/symbol".into())))
                .unwrap()
                .is_none()
        );
        let preview = handle_smart_preview(&mut state, action(None))
            .unwrap()
            .unwrap();
        assert_eq!(preview.items.len(), 4);
        assert_eq!(snapshot(&state), before);
        let result = arrange(&mut state, action(None));
        assert_eq!(result.selection.unwrap().ids.len(), 4);
        assert_eq!(&result.items[0].id, id);
        assert!(result.items[..3]
            .iter()
            .all(|item| item.shape == Some(ShapeKind::Diamond)));
        assert_eq!(result.items[3].shape, Some(ShapeKind::Ellipse));
        assert!(handle_smart_preview(&mut state, action(None))
            .unwrap()
            .is_none());
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(snapshot(&state), before);
    }

    #[test]
    fn timeline_previews_use_only_the_selected_series_and_leave_the_page_intact() {
        use crate::engine::{templates, timeline};
        let mut state = EngineState::in_memory();
        let mut doc = templates::document_of("timeline_h_icon").unwrap();
        let page = &mut doc.pages[0];
        let index = page
            .elements
            .iter()
            .position(|e| {
                e.base()
                    .timeline
                    .as_ref()
                    .is_some_and(|f| f.role == timeline::TimelineRole::Icon)
            })
            .unwrap();
        let mut data = timeline::selection(page, &[&page.elements[index]]).unwrap();
        data.rows.swap(0, 1);
        data.rows[1].event = "核验预览".into();
        let count = page.elements.len();
        page.elements.extend(
            templates::document_of("timeline_v_photo")
                .unwrap()
                .pages
                .remove(0)
                .elements,
        );
        state.editor = Some(Editor::new(doc));
        select(&mut state, &[index]);
        let doc = state.editor.as_ref().unwrap().doc.clone();
        let preview =
            handle_smart_preview(&mut state, ArrangeAction::Timeline { data: data.clone() })
                .unwrap()
                .unwrap();
        assert_eq!(preview.items.len(), count);
        assert!(preview
            .items
            .iter()
            .any(|i| i.raw_text.as_deref() == Some("核验预览")));
        let icon = handle_structure_preview(
            &mut state,
            StructureProbe::Action(StructureAction::TimelineIcon {
                id: doc.pages[0].elements[index].base().id.clone(),
                shape: ShapeKind::Rectangle,
            }),
        )
        .unwrap()
        .unwrap();
        assert_eq!(icon.outlines.len(), 1);
        data.series = "other".into();
        assert!(
            handle_smart_preview(&mut state, ArrangeAction::Timeline { data })
                .unwrap()
                .is_none()
        );
        let stale = StructureAction::TimelineIcon {
            id: "other".into(),
            shape: ShapeKind::Rectangle,
        };
        assert!(
            handle_structure_preview(&mut state, StructureProbe::Action(stale.clone()))
                .unwrap()
                .is_none()
        );
        assert!(structure::plan(
            &doc.pages[0],
            &state.editor.as_ref().unwrap().selection,
            &stale
        )
        .is_none());
        assert_eq!(state.editor.as_ref().unwrap().doc, doc);
    }

    #[test]
    fn smart_preview_is_read_only_and_members_survive_reflow() {
        let mut state = state_with_rects(1);
        let before = snapshot(&state);
        let id = &before[0].id;
        let preview = handle_smart_preview(&mut state, smart(id, 4))
            .unwrap()
            .unwrap();
        assert_eq!(preview.items.len(), 4);
        assert_eq!(snapshot(&state), before);
        let result = arrange(&mut state, smart(id, 4));
        let ids = result.selection.unwrap().ids;
        assert_eq!(ids.len(), 4);
        assert_eq!(result.items[0].fill.as_deref(), Some("#aabbcc"));
        assert_xy(&snapshot(&state)[3], 160., 10.);
        let mut update = smart(id, 5);
        if let ArrangeAction::SmartShape { rule, .. } = &mut update {
            rule.odd = None;
        }
        let edited = arrange(&mut state, update);
        assert_eq!(edited.selection.unwrap().ids[..4], ids);
        assert_eq!(edited.items[0].fill, edited.items[1].fill);
        assert_eq!(edited.items[0].fill, edited.items[4].fill);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(snapshot(&state).len(), 4);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(snapshot(&state), before);
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        select(&mut state, &[0, 1, 2, 3]);
        arrange(&mut state, ArrangeAction::Ungroup);
        assert!(state.editor.unwrap().doc.pages[0].elements.iter().all(
            |e| matches!(e,Element::Shape(s) if s.smart.is_none() && s.base.group_id.is_none())
        ));
    }

    #[test]
    fn smart_rejects_protected_sources_and_keeps_connected_members() {
        use crate::engine::model::PortRef;
        let mut state = state_with_rects(1);
        let id = snapshot(&state)[0].id.clone();
        arrange(&mut state, smart(&id, 65));
        arrange(&mut state, smart(&id, 1));
        arrange(&mut state, ArrangeAction::Lock);
        arrange(&mut state, smart(&id, 4));
        assert_eq!(page_len(&state), 1);
        arrange(&mut state, ArrangeAction::Unlock);
        arrange(&mut state, smart(&id, 4));
        let last = snapshot(&state)[3].id.clone();
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(180., 30.),
                end: Point::new(250., 30.),
                connector: ConnectorKind::Straight,
                zoom: 1.,
            },
        )
        .unwrap();
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        let Element::Connector(c) = &mut page.elements[4] else {
            panic!()
        };
        c.start = Endpoint::Port {
            element_id: last,
            port: PortRef::Auto,
        };
        select(&mut state, &[0, 1, 2, 3]);
        let result = arrange(&mut state, smart(&id, 2));
        assert_eq!(result.selection.unwrap().smart.unwrap().minimum, 4);
        assert_eq!(page_len(&state), 5);
    }

    #[test]
    fn boolean_regions_hit_test_and_undo() {
        use crate::engine::{boolean::BooleanOp::*, geom::hit::hit_shape};
        for (operation, count, hits) in [
            (Union, 1, [true, true, true]),
            (Combine, 1, [true, false, true]),
            (Intersect, 1, [false, true, false]),
            (Split, 3, [true, true, true]),
            (ClipTop, 1, [true, false, false]),
            (ClipBottom, 1, [false, false, true]),
        ] {
            let mut state = state_with_rects(2);
            let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
            base_mut(&mut page.elements[1]).x = 30.0;
            let before = page.elements.clone();
            select(&mut state, &[1, 0]);
            let scene = arrange(
                &mut state,
                ArrangeAction::Boolean {
                    operation,
                    keep_originals: None,
                },
            );
            assert_eq!(scene.items.len(), count, "{operation:?}");
            assert_eq!(scene.selection.unwrap().ids.len(), count);
            let page = &state.editor.as_ref().unwrap().doc.pages[0];
            for (x, expected) in [20., 40., 60.].into_iter().zip(hits) {
                let inside = page
                    .elements
                    .iter()
                    .filter(|e| {
                        let Element::Shape(s) = e else { panic!() };
                        hit_shape(
                            &s.base,
                            Geometry::of(s),
                            0.0,
                            Point::new(x, 25.0),
                            true,
                            0.0,
                        )
                    })
                    .count();
                assert_eq!(inside, usize::from(expected), "{operation:?} x={x}");
            }
            handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
            assert_eq!(state.editor.as_ref().unwrap().doc.pages[0].elements, before);
            let redone = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
            assert_eq!(redone.items.len(), count);
        }
    }
    #[test]
    fn boolean_keep_originals_inserts_above_selection_without_moving_ports() {
        use crate::engine::{
            boolean::BooleanOp::*,
            model::{Layer, PortRef},
        };
        for operation in [Union, Combine, Intersect, Split, ClipTop, ClipBottom] {
            let mut state = state_with_rects(3);
            handle_connector_insert(
                &mut state,
                ConnectorInsertRequest {
                    start: Point::new(30., 30.),
                    end: Point::new(130., 30.),
                    connector: ConnectorKind::Straight,
                    zoom: 1.,
                },
            )
            .unwrap();
            let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
            base_mut(&mut page.elements[1]).x = 30.;
            page.layers.push(Layer {
                id: "L".into(),
                name: "L".into(),
                visible: true,
                locked: false,
                printable: None,
            });
            for el in &mut page.elements {
                base_mut(el).layer_id = Some("L".into());
            }
            let start = Endpoint::Port {
                element_id: page.elements[0].base().id.clone(),
                port: PortRef::Index { index: 1 },
            };
            let Element::Connector(c) = &mut page.elements[3] else {
                panic!()
            };
            c.start = start;
            let originals = page.elements.clone();
            select(&mut state, &[1, 0]);
            let scene = arrange(
                &mut state,
                ArrangeAction::Boolean {
                    operation,
                    keep_originals: Some(true),
                },
            );
            let after = state.editor.as_ref().unwrap().doc.pages[0].elements.clone();
            let n = if operation == Split { 3 } else { 1 };
            assert_eq!(after[..2], originals[..2]);
            assert_eq!(after[2 + n..], originals[2..]);
            let inserted = &after[2..2 + n];
            assert!(inserted
                .iter()
                .all(|e| e.base().layer_id.as_deref() == Some("L")));
            assert_eq!(
                scene.selection.unwrap().ids,
                inserted
                    .iter()
                    .map(|e| e.base().id.clone())
                    .collect::<Vec<_>>()
            );
            handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(
                state.editor.as_ref().unwrap().doc.pages[0].elements,
                originals
            );
            handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(state.editor.as_ref().unwrap().doc.pages[0].elements, after);
        }
    }

    #[test]
    fn boolean_keep_originals_skips_protected_and_empty_results() {
        use crate::engine::boolean::BooleanOp;
        for protected in [false, true] {
            let mut state = state_with_rects(2);
            let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
            base_mut(&mut page.elements[1]).protection.width = protected;
            select(&mut state, &[1, 0]);
            let scene = arrange(
                &mut state,
                ArrangeAction::Boolean {
                    operation: if protected {
                        BooleanOp::Union
                    } else {
                        BooleanOp::Intersect
                    },
                    keep_originals: Some(true),
                },
            );
            assert_eq!(scene.items.len(), 2);
            assert_eq!(scene.history.unwrap().undo.len(), 2);
            assert_eq!(scene.selection.unwrap().ids.len(), 2);
        }
    }

    #[test]
    fn boolean_hole_survives_save_and_connection_targets_result() {
        use crate::engine::{boolean::BooleanOp, geom::hit::hit_shape, model::PortRef};
        let mut state = state_with_rects(3);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30., 30.),
                end: Point::new(130., 30.),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .unwrap();
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        let base = base_mut(&mut page.elements[1]);
        base.x = 20.;
        base.y = 20.;
        base.width = 20.;
        base.height = 20.;
        base.rotation = 45.;
        let original = page.elements.clone();
        select(&mut state, &[0, 1]);
        let scene = arrange(
            &mut state,
            ArrangeAction::Boolean {
                operation: BooleanOp::Combine,
                keep_originals: None,
            },
        );
        let result = scene.selection.unwrap().ids[0].clone();
        let page = &state.editor.as_ref().unwrap().doc.pages[0];
        let saved: Page = serde_json::from_str(&serde_json::to_string(page).unwrap()).unwrap();
        let Element::Shape(s) = &saved.elements[0] else {
            panic!()
        };
        assert!(!hit_shape(
            &s.base,
            Geometry::of(s),
            0.0,
            Point::new(30., 30.),
            true,
            0.0
        ));
        assert!(hit_shape(
            &s.base,
            Geometry::of(s),
            0.0,
            Point::new(13., 13.),
            true,
            0.0
        ));
        let Element::Connector(line) = &saved.elements[2] else {
            panic!()
        };
        assert!(
            matches!(&line.start,Endpoint::Port{element_id,port:PortRef::Auto} if element_id==&result)
        );
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        assert_eq!(
            state.editor.as_ref().unwrap().doc.pages[0].elements,
            original
        );
    }

    fn clipboard(state: &mut EngineState, action: ClipboardAction) -> SceneDto {
        handle_clipboard(
            state,
            ClipboardRequest {
                target: None,
                action,
                zoom: 1.0,
                at: None,
            },
        )
        .expect("剪贴板")
    }

    fn clipboard_at(
        state: &mut EngineState,
        action: ClipboardAction,
        at: Option<Point>,
    ) -> SceneDto {
        handle_clipboard(
            state,
            ClipboardRequest {
                target: None,
                action,
                zoom: 1.0,
                at,
            },
        )
        .expect("剪贴板")
    }

    fn page(state: &mut EngineState, action: PageAction) -> SceneDto {
        handle_page(state, PageRequest { action, zoom: 1.0 }).expect("页面操作")
    }

    #[test]
    fn transfer_pages_checks_ids_and_preserves_both_documents_on_failure() {
        let mut state = state_with_rects(1);
        page(&mut state, PageAction::Add);
        let original = state.editor.as_ref().unwrap().doc.clone();
        let ids: Vec<_> = original.pages.iter().map(|p| p.id.clone()).collect();
        for (list, target) in [
            (vec![], None),
            (ids.clone(), None),
            (vec![ids[0].clone(); 2], None),
            (vec![ids[0].clone()], Some("missing")),
            (vec![ids[0].clone()], Some(original.id.as_str())),
        ] {
            assert!(
                transfer_pages(&mut state, &original.id, &list, target, Some("new"), false)
                    .is_err()
            );
            assert_eq!(state.editor.as_ref().unwrap().doc, original);
            assert_eq!(
                state.db.load_document(&original.id).unwrap().unwrap(),
                original
            );
            assert_eq!(state.db.list_documents().unwrap().len(), 1);
        }
        transfer_pages(
            &mut state,
            &original.id,
            &ids[..1],
            None,
            Some("copy"),
            false,
        )
        .unwrap();
        let documents = state.db.list_documents().unwrap();
        assert_eq!(documents.len(), 2);
        let other = documents.iter().find(|d| d.id != original.id).unwrap();
        let dest = state.db.load_document(&other.id).unwrap().unwrap();
        assert_ne!(dest.pages[0].id, original.pages[0].id);
        assert_ne!(
            dest.pages[0].elements[0].base().id,
            original.pages[0].elements[0].base().id
        );
        assert_eq!(
            state
                .db
                .load_document(&original.id)
                .unwrap()
                .unwrap()
                .pages
                .len(),
            1
        );
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(
            state.db.load_document(&original.id).unwrap().unwrap().pages,
            original.pages
        );
        assert_eq!(state.db.load_document(&dest.id).unwrap().unwrap(), dest);
    }

    #[test]
    fn select_all_skips_locked_and_expands_groups() {
        let mut state = state_with_rects(3);
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        arrange(&mut state, ArrangeAction::Lock);
        let scene = handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        assert!(scene.selection.is_none(), "全部锁定时选不到东西");

        let mut state = state_with_rects(3);
        // e1 不成组：建组会把成员聚到最高成员的位置上，页面下标随之变化，所以先记下它的 id
        let lone = snapshot(&state)[1].id.clone();
        select(&mut state, &[0, 2]);
        arrange(&mut state, ArrangeAction::Group);
        state.editor.as_mut().expect("编辑器").selection = vec![lone];
        arrange(&mut state, ArrangeAction::Lock);
        let scene = handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        let ids = scene.selection.expect("有选中").ids;
        assert_eq!(ids.len(), 2, "锁定的不选，成组的两个整体选中");
    }

    #[test]
    fn nudge_moves_movable_elements_and_merges_into_one_undo_step() {
        let mut state = state_with_rects(2);
        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Lock);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::nudge(10.0, 5.0));
        arrange(&mut state, ArrangeAction::nudge(10.0, 5.0));
        let items = snapshot(&state);
        assert_eq!((items[0].x, items[0].y), (10.0, 10.0), "锁定的不动");
        assert_eq!((items[1].x, items[1].y), (80.0, 20.0));
        // 两次微调并成一步：撤销一次回到原位
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(snapshot(&state)[1].x, 60.0);
        // 空选区上按方向键不报错
        select(&mut state, &[]);
        arrange(&mut state, ArrangeAction::nudge(1.0, 0.0));
    }

    #[test]
    fn merged_nudges_keep_only_the_first_and_last_coordinate_systems() {
        // 普通→扩页、扩页→普通、左右上下扩页交替。旁边的图形只随纸张原点平移。
        for steps in [
            vec![(-10., 0.), (-10., 0.)],
            vec![(0., -10.), (0., -10.)],
            vec![(-10., 0.), (-10., 0.), (1., 0.), (0., -10.), (950., 720.)],
        ] {
            let mut state = state_with_rects(0);
            insert_rect(&mut state, 12., 6., 40., 40.);
            insert_rect(&mut state, 140., 86., 40., 40.);
            insert_rect(&mut state, 340., 186., 40., 40.);
            select(&mut state, &[1, 0]);
            let before = snapshot_scene(&state);
            for (dx, dy) in steps {
                arrange(&mut state, ArrangeAction::nudge(dx, dy));
            }
            let moved = snapshot_scene(&state);
            let undo = &moved.history.as_ref().unwrap().undo;
            assert_eq!(undo.len(), before.history.as_ref().unwrap().undo.len() + 1);
            assert_eq!(undo[0].count, 2);
            assert_ne!(
                moved.page.width + moved.page.height,
                before.page.width + before.page.height
            );
            let restored = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(restored.page, before.page);
            assert_eq!(restored.items, before.items);
            assert_eq!(restored.selection, before.selection);
            let redone = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(redone.page, moved.page);
            assert_eq!(redone.items, moved.items);
            assert_eq!(redone.selection, moved.selection);
            let saved = state.db.load_document(&redone.doc.id).unwrap().unwrap();
            let current = &state.editor.as_ref().unwrap().doc.pages[0];
            assert_eq!(saved.pages[0].size, current.size);
            assert_eq!(saved.pages[0].elements, current.elements);
            assert_eq!(saved.pages[0].expansion_offset, None);
        }
    }

    #[test]
    fn reversing_a_nudge_does_not_leave_an_empty_history_step() {
        let mut state = state_with_rects(1);
        let before = snapshot_scene(&state);
        arrange(&mut state, ArrangeAction::nudge(1., 0.));
        let after = arrange(&mut state, ArrangeAction::nudge(-1., 0.));
        assert_eq!(after.items, before.items);
        assert_eq!(after.history, before.history);
        let undone = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert!(undone.items.is_empty());
    }

    #[test]
    fn order_capabilities_follow_groups_and_layer_edges() {
        let mut state = state_with_rects(3);
        let limits = |state: &EngineState| {
            let s = snapshot_scene(state).selection.unwrap();
            (s.can_raise.unwrap(), s.can_lower.unwrap())
        };
        select(&mut state, &[0]);
        assert_eq!(limits(&state), (true, false));
        select(&mut state, &[1]);
        assert_eq!(limits(&state), (true, true));
        select(&mut state, &[2]);
        assert_eq!(limits(&state), (false, true));
        select_all(&mut state);
        assert_eq!(limits(&state), (false, false));
        arrange(&mut state, ArrangeAction::Group);
        select(&mut state, &[0]);
        assert_eq!(limits(&state), (false, false));
    }

    #[test]
    fn explicit_gap_uses_group_boundaries_and_undo() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        select_all(&mut state);
        assert_eq!(
            snapshot_scene(&state).selection.unwrap().horizontal_gap,
            Some(10.0)
        );
        let scene = arrange(
            &mut state,
            ArrangeAction::SetGap {
                axis: ops::DistributeAxis::Horizontal,
                gap: 25.0,
                target: None,
            },
        );
        assert_eq!(xs(&state), [10.0, 60.0, 125.0]);
        assert_eq!(scene.selection.unwrap().horizontal_gap, Some(25.0));
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        assert_eq!(xs(&state), [10.0, 60.0, 110.0]);
        select_all(&mut state);
        let scene = arrange(
            &mut state,
            ArrangeAction::SetGap {
                axis: ops::DistributeAxis::Vertical,
                gap: 0.0,
                target: None,
            },
        );
        assert_eq!(scene.selection.unwrap().vertical_gap, Some(0.0));
        assert_eq!(snapshot(&state)[2].y, 50.0);
    }

    #[test]
    fn reorder_moves_the_selection_and_undo_restores_order() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0]);
        let original = state.editor.as_ref().unwrap().selection.clone();
        let front = arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToFront,
            },
        );
        let xs: Vec<f64> = snapshot(&state).iter().map(|item| item.x).collect();
        assert_eq!(xs, [60.0, 110.0, 10.0], "e0 到了最上层");
        assert_eq!(front.history.unwrap().undo[0].count, 1);
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let xs: Vec<f64> = snapshot(&state).iter().map(|item| item.x).collect();
        assert_eq!(xs, [10.0, 60.0, 110.0]);
        assert_eq!(undo.selection.unwrap().ids, original);
        let redo = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        assert_eq!(redo.selection.unwrap().ids, original);
    }

    #[test]
    fn rotate_turns_the_selection_about_its_center() {
        let mut state = state_with_rects(2);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Rotate { degrees: 90.0 });
        let rotated = &snapshot(&state)[1];
        assert!(
            (rotated.rotation - 90.0).abs() < 1e-9,
            "绕自己的中心转：位置不变"
        );
        assert_xy(rotated, 60.0, 10.0);
        // 两个一起转：绕选区包围盒的中心 (85,30) 转半圈，左右互换
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Rotate { degrees: 180.0 });
        let items = snapshot(&state);
        assert_xy(&items[0], 60.0, 10.0);
        assert_xy(&items[1], 10.0, 10.0);
    }

    #[test]
    fn flip_lock_and_unlock_roundtrip() {
        let mut state = state_with_rects(2);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        assert!(snapshot(&state)[1].flip_h);
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        assert!(!snapshot(&state)[1].flip_h, "再翻一次翻回来");
        // 锁定后不能翻转；选择集保留，直接解除锁定
        arrange(&mut state, ArrangeAction::Lock);
        assert_eq!(
            state.editor.as_ref().expect("编辑器").selection.len(),
            1,
            "锁定后选择集保留"
        );
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        assert!(!snapshot(&state)[1].flip_h);
        arrange(&mut state, ArrangeAction::Unlock);
        assert!(!snapshot(&state)[1].locked);
    }

    #[test]
    fn locked_elements_are_not_grouped_or_copied() {
        let mut state = state_with_rects(3);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Lock);
        // 一个锁定的 + 一个没锁定的：不足两个可组的元素，什么都不发生（也不报错）
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        assert!(snapshot(&state).iter().all(|item| item.group_id.is_none()));

        // 两个没锁定的 + 一个锁定的：只有没锁定的进组（按 id 看：建组会把成员聚到一起，下标会变）
        let ids: Vec<String> = (0..3)
            .map(|index| snapshot(&state)[index].id.clone())
            .collect();
        select(&mut state, &[0, 1, 2]);
        arrange(&mut state, ArrangeAction::Group);
        let groups = snapshot(&state);
        let group_of = |index: usize| {
            groups
                .iter()
                .find(|item| item.id == ids[index])
                .expect("元素还在")
                .group_id
                .clone()
        };
        assert!(group_of(0).is_some());
        assert_eq!(group_of(0), group_of(2));
        assert!(group_of(1).is_none(), "锁定的不进组");

        // 复制不带锁定的：剪贴板里只有没锁定的两个
        clipboard(&mut state, ClipboardAction::Copy);
        let editor = state.editor.as_ref().expect("编辑器");
        assert_eq!(editor.clipboard.len(), 2);
        assert!(editor
            .clipboard
            .iter()
            .all(|element| !element.base().locked));
    }

    #[test]
    fn picking_a_group_member_selects_the_whole_group_and_ungroup_dissolves_it() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        let group = snapshot(&state)[0].group_id.clone();
        assert!(group.is_some() && snapshot(&state)[1].group_id == group);

        // 选区在组外时点组成员：整组被选中
        select(&mut state, &[2]);
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 70.0,
                y: 20.0,
                zoom: 1.0,
                additive: false,
                nested: None,
                cycle_after: None,
            },
        )
        .expect("拾取");
        assert_eq!(scene.selection.expect("选中").ids.len(), 2);

        // 整组选中的状态下再点一次成员：进到组里，只选中点到的那个（二次点击进组）
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 70.0,
                y: 20.0,
                zoom: 1.0,
                additive: false,
                nested: None,
                cycle_after: None,
            },
        )
        .expect("拾取");
        let ids = scene.selection.expect("选中").ids;
        assert_eq!(ids.len(), 1, "{ids:?}");
        // 选中的就是点到的那个成员（(70,20) 落在第二个矩形上）
        assert_eq!(ids[0], snapshot(&state)[1].id);

        // 只选了一个元素组合、选中的元素没成组就解组：什么都不发生，也不报错
        select(&mut state, &[2]);
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        arrange(&mut state, ArrangeAction::Group);
        arrange(&mut state, ArrangeAction::Ungroup);
        assert!(snapshot(&state)[2].group_id.is_none());
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth
        );

        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Ungroup);
        assert!(snapshot(&state).iter().all(|item| item.group_id.is_none()));
    }

    #[test]
    fn align_and_distribute_touch_only_movable_elements() {
        let mut state = state_with_rects(3);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::nudge(15.0, 20.0));
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Top,
                target: ArrangeTarget::Selection,
            },
        );
        assert_eq!(snapshot(&state)[1].y, 10.0, "顶对齐到共同包围盒的上边");
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
                basis: None,
                target: ArrangeTarget::Selection,
            },
        );
        assert_eq!(snapshot(&state)[1].x, 60.0, "等距分布回到均匀间隙");

        // 锁定 e0 后左对齐：只有未锁定的元素移动
        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Lock);
        select(&mut state, &[0, 1]);
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Left,
                target: ArrangeTarget::Selection,
            },
        );
        assert_eq!(snapshot(&state)[1].x, 10.0);
    }

    /// 在 (x, y) 处放一个 80×50 的矩形，不找空位（要的就是压在一起）。
    fn stack_rect(state: &mut EngineState, x: f64, y: f64) {
        handle_element_insert(
            state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x,
                y,
                width: 80.0,
                height: 50.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .expect("插入");
    }

    /// 两个矩形只要有一条轴上留出至少 `gap` 就算分开。
    fn apart(a: &ElementBase, b: &ElementBase, gap: f64) -> bool {
        let (a, b) = (
            crate::engine::geom::element_bounds(a),
            crate::engine::geom::element_bounds(b),
        );
        let room = |lo: f64, hi: f64, other_lo: f64, other_hi: f64| {
            if hi <= other_lo {
                other_lo - hi
            } else if other_hi <= lo {
                lo - other_hi
            } else {
                -(hi - lo).min(other_hi - other_lo).max(0.0)
            }
        };
        room(a.min_x, a.max_x, b.min_x, b.max_x) >= gap - 1e-6
            || room(a.min_y, a.max_y, b.min_y, b.max_y) >= gap - 1e-6
    }

    #[test]
    fn the_layout_preview_reports_which_candidate_auto_picked() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 四个图形顺次相连、最后一个连回第一个：成一环
        let mut ids = Vec::new();
        for (x, y) in [(40.0, 40.0), (320.0, 40.0), (140.0, 300.0), (40.0, 180.0)] {
            stack_rect(&mut state, x, y);
            ids.push(
                state.editor.as_ref().unwrap().doc.pages[0]
                    .elements
                    .last()
                    .unwrap()
                    .base()
                    .id
                    .clone(),
            );
        }
        for index in 0..4 {
            handle_connector_insert(
                &mut state,
                ConnectorInsertRequest {
                    start: Point::new(80.0, 65.0),
                    end: Point::new(160.0, 65.0),
                    connector: ConnectorKind::Straight,
                    zoom: 1.0,
                },
            )
            .expect("连接线");
            let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
            let last = page.elements.len() - 1;
            let (Element::Connector(line), true) = (&mut page.elements[last], true) else {
                panic!()
            };
            line.start = Endpoint::Port {
                element_id: ids[index].clone(),
                port: PortRef::Auto,
            };
            line.end = Endpoint::Port {
                element_id: ids[(index + 1) % 4].clone(),
                port: PortRef::Auto,
            };
        }
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        let auto = handle_layout_preview(
            &mut state,
            crate::engine::layout::LayoutPlan {
                mode: crate::engine::layout::LayoutMode::Auto,
                gap: 32.0,
            },
        )
        .expect("预览");
        assert_eq!(
            auto.resolved,
            Some(crate::engine::layout::LayoutMode::Circle)
        );
        assert_eq!(
            auto.count, 4,
            "动的是四个图形；线跟着两端重新布线，不算在里面"
        );
        let explicit = handle_layout_preview(
            &mut state,
            crate::engine::layout::LayoutPlan {
                mode: crate::engine::layout::LayoutMode::Grid,
                gap: 32.0,
            },
        )
        .expect("预览");
        assert_eq!(explicit.resolved, None, "指定了排法就不带");
    }

    /// 一个容器框（200×100，在 (200, 100)）带着三个 60×40 的成员。
    fn frame_with_members(state: &mut EngineState) -> (String, Vec<String>) {
        handle_doc_new(state, NewDocRequest::default()).expect("新建");
        let frame = crate::engine::model::ShapeElement::new(
            200.0,
            100.0,
            200.0,
            100.0,
            ShapeKind::Container,
        );
        let frame_id = frame.base.id.clone();
        let mut ids = Vec::new();
        for (x, y) in [(80.0, 30.0), (420.0, 70.0), (260.0, 380.0)] {
            let mut member =
                crate::engine::model::ShapeElement::new(x, y, 60.0, 40.0, ShapeKind::Rectangle);
            member.base.container_id = Some(frame_id.clone());
            ids.push(member.base.id.clone());
            state.editor.as_mut().unwrap().doc.pages[0]
                .elements
                .push(Element::Shape(member));
        }
        state.editor.as_mut().unwrap().doc.pages[0]
            .elements
            .push(Element::Shape(frame));
        (frame_id, ids)
    }

    /// 把选中的那个元素挪到 (x, y)（左上角）。
    fn move_selected(state: &mut EngineState, x: f64, y: f64) {
        let (cx, cy) = {
            let editor = state.editor.as_ref().unwrap();
            let id = &editor.selection[0];
            let e = editor.doc.pages[0]
                .elements
                .iter()
                .find(|e| e.base().id == *id)
                .unwrap();
            (e.base().x, e.base().y)
        };
        arrange(state, ArrangeAction::nudge(x - cx, y - cy));
    }

    #[test]
    fn a_layout_container_reflows_its_members_on_every_change() {
        let mut state = EngineState::in_memory();
        let (frame, members) = frame_with_members(&mut state);
        let base = |state: &EngineState, id: &str| {
            let e = state.editor.as_ref().unwrap().doc.pages[0]
                .elements
                .iter()
                .find(|e| e.base().id == id)
                .unwrap();
            let b = e.base();
            (b.x, b.y, b.width, b.height)
        };
        select(&mut state, &[3]);
        let laid = arrange(
            &mut state,
            ArrangeAction::SetChildLayout {
                layout: Some(crate::engine::model::ChildLayout::Row { gap: 10.0 }),
            },
        );
        assert_eq!(
            laid.selection.unwrap().child_layout,
            Some(crate::engine::model::ChildLayout::Row { gap: 10.0 })
        );
        // 按现在的 x 排：80 的最左；留白 16、间隔 10、竖直居中 100 + 16 + (68 - 40) / 2
        assert_eq!(base(&state, &members[0]), (216.0, 130.0, 60.0, 40.0));
        assert_eq!(base(&state, &members[2]), (286.0, 130.0, 60.0, 40.0));
        assert_eq!(base(&state, &members[1]), (356.0, 130.0, 60.0, 40.0));
        // 装不下（16 + 60 × 3 + 10 × 2 + 16 = 232 > 200）：容器长大了
        assert_eq!(base(&state, &frame), (200.0, 100.0, 232.0, 100.0));
        // 之后每次修改提交完都重排：把中间的成员拖到最右边，松手后排到末尾
        select(&mut state, &[2]);
        move_selected(&mut state, 900.0, 400.0);
        assert_eq!(
            base(&state, &members[1]),
            (286.0, 130.0, 60.0, 40.0),
            "拖走的那个排到了最后，后面的往前补"
        );
        assert_eq!(base(&state, &members[2]), (356.0, 130.0, 60.0, 40.0));
        // 锁定的成员不参与、不占位：它留在原地，别的成员当它不存在
        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Lock);
        select(&mut state, &[2]);
        move_selected(&mut state, 40.0, 400.0);
        assert_eq!(
            base(&state, &members[0]),
            (216.0, 130.0, 60.0, 40.0),
            "锁着的不动"
        );
        assert_eq!(
            base(&state, &members[2]),
            (216.0, 130.0, 60.0, 40.0),
            "不占位：别的成员照常从最左排起"
        );
        assert_eq!(base(&state, &members[1]), (286.0, 130.0, 60.0, 40.0));
        // 关掉排布：成员留在原地，之后不再跟着排
        select(&mut state, &[3]);
        arrange(&mut state, ArrangeAction::SetChildLayout { layout: None });
        select(&mut state, &[1]);
        move_selected(&mut state, 40.0, 400.0);
        assert_eq!(
            base(&state, &members[1]).0,
            40.0,
            "没有排布了，挪到哪就在哪"
        );
    }

    #[test]
    fn spread_pushes_overlapping_shapes_apart_as_one_undo_step() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 甲、乙压在一起，丙离得远：只有甲乙要动
        stack_rect(&mut state, 100.0, 100.0);
        stack_rect(&mut state, 140.0, 120.0);
        stack_rect(&mut state, 500.0, 100.0);
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        let scene = arrange(&mut state, ArrangeAction::Spread { gap: None });
        let after = snapshot(&state);
        assert!(
            apart(&after[0], &after[1], 16.0),
            "缺省间距 16：{:?} / {:?}",
            after[0],
            after[1]
        );
        assert_xy(&after[2], 500.0, 100.0);
        assert_eq!(
            scene.history.as_ref().expect("历史").undo[0],
            HistoryEntry {
                kind: HistoryKind::ArrangeSpread,
                count: 2
            }
        );
        // 再分散一次：已经分开了，是空变更、不入撤销栈
        let depth = scene
            .history
            .as_ref()
            .map_or(0, |history| history.undo.len());
        let scene = arrange(&mut state, ArrangeAction::Spread { gap: None });
        assert_eq!(scene.history.unwrap().undo.len(), depth);
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let undone = snapshot(&state);
        assert_xy(&undone[0], 100.0, 100.0);
        assert_xy(&undone[1], 140.0, 120.0);
    }

    #[test]
    fn spread_leaves_locked_shapes_and_lone_connectors_alone_and_rejects_an_odd_gap() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        stack_rect(&mut state, 100.0, 100.0);
        stack_rect(&mut state, 140.0, 120.0);
        stack_rect(&mut state, 120.0, 140.0);
        // 丙上钉着一条连到甲的线：线不占位置，跟着两端走
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(160.0, 165.0),
                end: Point::new(140.0, 125.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        {
            let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
            let [.., Element::Shape(a), Element::Shape(c), Element::Connector(line)] =
                page.elements.as_mut_slice()
            else {
                panic!("顺序不对");
            };
            let (a, c) = (a.base.id.clone(), c.base.id.clone());
            line.start = Endpoint::Port {
                element_id: c,
                port: PortRef::Index { index: 0 },
            };
            line.end = Endpoint::Port {
                element_id: a,
                port: PortRef::Index { index: 0 },
            };
        }
        select(&mut state, &[2]);
        arrange(&mut state, ArrangeAction::Lock);
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        let scene = arrange(&mut state, ArrangeAction::Spread { gap: Some(20.0) });
        let after = snapshot(&state);
        assert_xy(&after[2], 120.0, 140.0);
        assert!(apart(&after[0], &after[2], 20.0) && apart(&after[1], &after[2], 20.0));
        let Element::Connector(line) = &state.editor.as_ref().unwrap().doc.pages[0].elements[3]
        else {
            panic!()
        };
        assert!(
            matches!(
                (&line.start, &line.end),
                (Endpoint::Port { .. }, Endpoint::Port { .. })
            ),
            "线还钉在两头"
        );
        let count = scene.history.as_ref().unwrap().undo[0].count;
        assert!(count >= 2, "至少动了甲乙两个：{count}");

        // 只选连接线：没有占位置的单元，空变更、不入撤销栈
        let depth = scene
            .history
            .as_ref()
            .map_or(0, |history| history.undo.len());
        select(&mut state, &[3]);
        let scene = arrange(&mut state, ArrangeAction::Spread { gap: None });
        assert_eq!(scene.history.unwrap().undo.len(), depth);

        let error = handle_arrange(
            &mut state,
            ArrangeRequest {
                transform_target: None,
                action: ArrangeAction::Spread { gap: Some(-1.0) },
                zoom: 1.0,
            },
        )
        .unwrap_err();
        assert!(matches!(error, AppError::InvalidInput(_)), "{error:?}");
    }

    /// 当前页各元素的 x（按页面顺序）。
    fn xs(state: &EngineState) -> Vec<f64> {
        snapshot(state).iter().map(|item| item.x).collect()
    }

    fn ys(state: &EngineState) -> Vec<f64> {
        snapshot(state).iter().map(|item| item.y).collect()
    }

    fn history_depth(state: &EngineState) -> usize {
        state.editor.as_ref().expect("编辑器").history.depth()
    }

    fn select_all(state: &mut EngineState) {
        handle_selection_all(state, SceneRequest { zoom: 1.0 }).expect("全选");
    }

    fn nudge(state: &mut EngineState, dx: f64, dy: f64) {
        arrange(
            state,
            ArrangeAction::Nudge {
                dx,
                dy,
                target: None,
            },
        );
    }

    #[test]
    fn arrangement_history_keeps_unchanged_references_and_selection_order() {
        let mut state = state_with_rects(4);
        select(&mut state, &[2, 0]);
        let ids = state.editor.as_ref().unwrap().selection.clone();
        let visible = snapshot_scene(&state).selection.unwrap().ids;
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Left,
                target: ArrangeTarget::Selection,
            },
        );
        let editor = state.editor.as_ref().unwrap();
        assert_eq!(editor.history.summary().undo[0].count, 1);
        assert!(editor
            .history
            .single_translation(active_page(editor).unwrap(), false)
            .is_none());
        select(&mut state, &[3]);
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.selection.unwrap().ids, visible);
        assert_eq!(state.editor.as_ref().unwrap().selection, ids);
        assert_eq!(xs(&state), [10., 60., 110., 160.]);
        select(&mut state, &[1]);
        let redo = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(redo.selection.unwrap().ids, visible);
        assert_eq!(state.editor.as_ref().unwrap().selection, ids);
        assert_eq!(xs(&state), [10., 60., 10., 160.]);
    }

    #[test]
    fn align_treats_a_group_as_one_unit() {
        // e0、e2 成组（组占 x ∈ [10,150]），e1、e3 各自独立
        let mut state = state_with_rects(4);
        let ids: Vec<String> = (0..4)
            .map(|index| snapshot(&state)[index].id.clone())
            .collect();
        select(&mut state, &[0, 2]);
        arrange(&mut state, ArrangeAction::Group);
        // e3 挪到 200：选择集的右缘是 240（e3 在最上面，下标没变）
        select(&mut state, &[3]);
        nudge(&mut state, 40.0, 0.0);
        select_all(&mut state);
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Right,
                target: ArrangeTarget::Selection,
            },
        );
        // 组整组右移 90（e0 → 100、e2 → 200），组内 100 的错位原样保留；e1、e3 贴到 200。
        // 建组会把成员聚到最高成员的位置上，页面下标和插入顺序不同：按 id 逐个看
        let mut expected = std::collections::HashMap::from([
            (&ids[0], 100.0),
            (&ids[1], 200.0),
            (&ids[2], 200.0),
            (&ids[3], 200.0),
        ]);
        for base in snapshot(&state) {
            let x = expected.remove(&base.id).expect("页面上的元素");
            assert_xy(&base, x, 10.0);
        }
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let mut expected = std::collections::HashMap::from([
            (&ids[0], 10.0),
            (&ids[1], 60.0),
            (&ids[2], 110.0),
            (&ids[3], 200.0),
        ]);
        for base in snapshot(&state) {
            let x = expected.remove(&base.id).expect("页面上的元素");
            assert_xy(&base, x, 10.0);
        }
    }

    #[test]
    fn aligning_a_lone_group_leaves_its_layout_alone() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        let depth = history_depth(&state);
        for alignment in [
            ops::Alignment::Left,
            ops::Alignment::Center,
            ops::Alignment::Right,
            ops::Alignment::Top,
            ops::Alignment::Middle,
            ops::Alignment::Bottom,
        ] {
            arrange(
                &mut state,
                ArrangeAction::Align {
                    alignment,
                    target: ArrangeTarget::Selection,
                },
            );
            assert_eq!(xs(&state), [10.0, 60.0, 110.0], "{alignment:?}");
        }
        assert_eq!(history_depth(&state), depth, "整组原地不动，不入撤销栈");
    }

    #[test]
    fn locked_members_stay_put_while_the_rest_is_arranged() {
        // 组 {e0, e1} 里 e1 是锁定的（存量文档里可能有的状态）；e2 挪低 20
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        if let Some(Element::Shape(shape)) = state.editor.as_mut().expect("编辑器").doc.pages[0]
            .elements
            .get_mut(1)
        {
            shape.base.locked = true;
        }
        select(&mut state, &[2]);
        nudge(&mut state, 0.0, 20.0);
        select_all(&mut state);
        // 底对齐到 70：e0、e2 落到 30，锁定的 e1 原地不动
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Bottom,
                target: ArrangeTarget::Selection,
            },
        );
        assert_eq!(ys(&state), [30.0, 10.0, 30.0]);
        nudge(&mut state, 10.0, 0.0);
        assert_eq!(xs(&state), [20.0, 60.0, 120.0]);
    }

    #[test]
    fn distribute_spaces_groups_as_single_units() {
        // e0、e1 成组（组占 x ∈ [10,100]），e2、e3 各自独立
        let mut state = state_with_rects(4);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        select(&mut state, &[3]);
        nudge(&mut state, 40.0, 0.0);
        select_all(&mut state);
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
                basis: None,
                target: ArrangeTarget::Selection,
            },
        );
        // 三个单元（组 10..100、e2 110..150、e3 200..240）：两个间隙各 30 → e2 挪到 130，组内布局不变
        assert_eq!(xs(&state), [10.0, 60.0, 130.0, 200.0]);
    }

    #[test]
    fn distribute_with_fewer_than_three_units_does_nothing() {
        // 只有两个元素：没有「中间」可言。按钮可点但无事发生——不弹错误、不入撤销栈
        let mut state = state_with_rects(3);
        select(&mut state, &[0]);
        nudge(&mut state, 5.0, 0.0);
        select(&mut state, &[1, 2]);
        let depth = history_depth(&state);
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
                basis: None,
                target: ArrangeTarget::Selection,
            },
        );
        assert_eq!(xs(&state), [15.0, 60.0, 110.0]);
        assert_eq!(history_depth(&state), depth);

        // 三个元素里两个成组：只有两个单元，同样什么都不发生（组合是一个单元，不会被拆开排）
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        select_all(&mut state);
        let depth = history_depth(&state);
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
                basis: None,
                target: ArrangeTarget::Selection,
            },
        );
        assert_eq!(xs(&state), [15.0, 60.0, 110.0]);
        assert_eq!(history_depth(&state), depth);
    }

    #[test]
    fn group_member_nudges_merge_by_actual_selection_and_restore_only_that_member() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        let a = snapshot_id(&state, 0);
        let b = snapshot_id(&state, 1);
        let depth = history_depth(&state);
        let member = |state: &mut EngineState, id: &String| {
            crate::commands::edit::handle_selection_set(
                state,
                crate::engine::dto::SelectionSetRequest {
                    ids: vec![id.clone()],
                    nested: Some(true),
                    zoom: 1.,
                },
            )
            .unwrap();
        };
        member(&mut state, &a);
        nudge(&mut state, 2., 0.);
        nudge(&mut state, 3., 0.);
        member(&mut state, &b);
        nudge(&mut state, -1., 0.);
        assert_eq!(xs(&state), [15., 59., 110.]);
        assert_eq!(history_depth(&state), depth + 2);
        for id in [&b, &a] {
            let scene = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(scene.selection.unwrap().ids, std::slice::from_ref(id));
        }
        assert_eq!(xs(&state), [10., 60., 110.]);
        for id in [&a, &b] {
            let scene = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(scene.selection.unwrap().ids, std::slice::from_ref(id));
        }
        assert_eq!(xs(&state), [15., 59., 110.]);
    }

    #[test]
    fn group_toggle_distinguishes_whole_partial_and_nested_selections() {
        let mut state = state_with_rects(4);
        select(&mut state, &[0, 1, 2]);
        arrange(&mut state, ArrangeAction::Group);
        let toggle = |state: &mut EngineState, x, nested| {
            handle_selection_pick(
                state,
                PickRequest {
                    x,
                    y: 30.,
                    additive: true,
                    nested: Some(nested),
                    zoom: 1.,
                    cycle_after: None,
                },
            )
            .unwrap()
            .selection
            .map(|s| s.ids)
            .unwrap_or_default()
        };
        let (a, b) = (snapshot_id(&state, 0), snapshot_id(&state, 1));
        assert!(toggle(&mut state, 30., false).is_empty());
        assert_eq!(toggle(&mut state, 30., true), std::slice::from_ref(&a));
        assert_eq!(toggle(&mut state, 80., false), [a.clone(), b]);
        assert_eq!(toggle(&mut state, 80., false), [a]);
        select(&mut state, &[0, 1, 2, 3]);
        assert_eq!(toggle(&mut state, 80., true).len(), 3);
        select(&mut state, &[0, 1, 2, 3]);
        assert_eq!(toggle(&mut state, 80., false), [snapshot_id(&state, 3)]);
    }

    #[test]
    fn bulk_selection_does_not_restore_excluded_group_members() {
        let mut state = state_with_rects(4);
        select(&mut state, &[0, 1, 2, 3]);
        arrange(&mut state, ArrangeAction::Group);
        let items = &mut state.editor.as_mut().unwrap().doc.pages[0].elements;
        base_mut(&mut items[1]).protection.select = true;
        base_mut(&mut items[2]).locked = true;
        base_mut(&mut items[3]).branch_hidden = true;
        let first = snapshot_id(&state, 0);
        let all = handle_selection_all(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(all.selection.unwrap().ids, std::slice::from_ref(&first));
        assert_eq!(select_kinds(&mut state, &[ElementKindTag::Shape]), [first]);
    }

    #[test]
    fn default_selection_moves_the_group_and_reorder_always_moves_whole_units() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        let member = snapshot_id(&state, 1);
        crate::commands::edit::handle_selection_set(
            &mut state,
            crate::engine::dto::SelectionSetRequest {
                ids: vec![member],
                nested: None,
                zoom: 1.,
            },
        )
        .unwrap();
        nudge(&mut state, 10.0, 0.0);
        assert_eq!(xs(&state), [20.0, 70.0, 110.0]);
        // 即使只选中一个成员，层级仍整组一起上移，越过 e2，成员保持相对顺序
        select(&mut state, &[1]);
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::Forward,
            },
        );
        assert_eq!(xs(&state), [110.0, 20.0, 70.0]);
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(xs(&state), [20.0, 70.0, 110.0]);
    }

    #[test]
    fn bringing_a_group_forward_steps_over_another_whole_group() {
        // e0 独立，e1 + e2 成组，e3 + e4 成组：最上面的组下移一层，要越过下面那个组整体
        let mut state = state_with_rects(5);
        select(&mut state, &[1, 2]);
        arrange(&mut state, ArrangeAction::Group);
        select(&mut state, &[3, 4]);
        arrange(&mut state, ArrangeAction::Group);
        // 只点了上面那个组的一个成员
        select(&mut state, &[4]);
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::Backward,
            },
        );
        assert_eq!(xs(&state), [10.0, 160.0, 210.0, 60.0, 110.0]);
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(xs(&state), [10.0, 60.0, 110.0, 160.0, 210.0]);
    }

    #[test]
    fn copy_paste_offsets_copies_and_rewires_internal_connectors() {
        let mut state = state_with_rects(2);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30.0, 30.0),
                end: Point::new(80.0, 30.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        assert_eq!(page_len(&state), 3);
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        clipboard(&mut state, ClipboardAction::Copy);

        let scene = clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(page_len(&state), 6);
        assert_eq!(scene.selection.expect("选中副本").ids.len(), 3);
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let copies = &page.elements[3..];
        assert_eq!(
            (copies[0].base().x, copies[0].base().y),
            (30.0, 30.0),
            "副本错开 20"
        );
        let Element::Connector(line) = &copies[2] else {
            panic!("第三个副本应是连接线")
        };
        // 副本连接线的两端钉在副本图形上，而不是原件
        assert!(matches!(
            &line.start,
            Endpoint::Port { element_id, .. } if *element_id == copies[0].base().id
        ));
        assert!(matches!(
            &line.end,
            Endpoint::Port { element_id, .. } if *element_id == copies[1].base().id
        ));
        // 再粘一次：再多错开一格
        clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(page_len(&state), 9);
        assert_eq!(snapshot(&state)[6].x, 50.0, "第二次粘贴再多错开 20");

        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(page_len(&state), 3);
    }

    #[test]
    fn pasting_a_connector_alone_does_not_reconnect_it_to_the_original_shapes() {
        let mut state = state_with_rects(2);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30.0, 30.0),
                end: Point::new(80.0, 30.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        // 只复制那条连接线：粘贴出来的副本两头都是自由端，落在原来的位置上（再错开），
        // 不会钉回原来那两个图形、叠在原件上
        select(&mut state, &[2]);
        clipboard(&mut state, ClipboardAction::Copy);
        clipboard(&mut state, ClipboardAction::Paste);
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Connector(copy) = &page.elements[3] else {
            panic!("第四个元素应是粘贴出来的连接线")
        };
        assert!(
            matches!(copy.start, Endpoint::Free { .. }),
            "{:?}",
            copy.start
        );
        assert!(matches!(copy.end, Endpoint::Free { .. }), "{:?}", copy.end);
        let Endpoint::Free { point: start } = copy.start else {
            unreachable!()
        };
        // 原线起点钉在第一个矩形的右边中点 (50, 30)，副本错开 20
        assert_xy(&ElementBase::new(start.x, start.y, 0.0, 0.0), 70.0, 50.0);
    }

    #[test]
    fn clipboard_captures_external_ports_before_leaving_the_source_page() {
        for action in [
            ClipboardAction::Copy,
            ClipboardAction::Cut,
            ClipboardAction::Duplicate,
        ] {
            let mut state = state_with_rects(2);
            handle_connector_insert(
                &mut state,
                ConnectorInsertRequest {
                    start: Point::new(30., 30.),
                    end: Point::new(80., 30.),
                    connector: ConnectorKind::Straight,
                    zoom: 1.,
                },
            )
            .unwrap();
            select(&mut state, &[2]);
            clipboard(&mut state, action);
            let json = handle_clipboard_export(&mut state).unwrap();
            let elements = import_elements(&json).unwrap();
            let Element::Connector(wire) = &elements[0] else {
                panic!("应当只复制连接线")
            };
            assert_eq!(
                wire.start,
                Endpoint::Free {
                    point: Point::new(50., 30.)
                }
            );
            assert_eq!(
                wire.end,
                Endpoint::Free {
                    point: Point::new(60., 30.)
                }
            );
            page(&mut state, PageAction::Add);
            let pasted = clipboard(&mut state, ClipboardAction::Paste);
            assert_eq!(pasted.items.len(), 1);
            assert_eq!(pasted.items[0].width, 10.);
            handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            let redone = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(redone.items, pasted.items);
        }
    }

    #[test]
    fn cutting_a_shape_takes_its_connectors_along() {
        let mut state = state_with_rects(2);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30.0, 30.0),
                end: Point::new(80.0, 30.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        select(&mut state, &[0]);
        clipboard(&mut state, ClipboardAction::Cut);
        assert_eq!(page_len(&state), 1, "图形和钉在它上面的连接线一起剪走");
        // 粘贴回来：连接线的一头钉在粘贴出来的图形上，另一头（原页面上的另一个图形）降级为自由端
        clipboard(&mut state, ClipboardAction::Paste);
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Connector(line) = &page.elements[2] else {
            panic!("第三个元素应是连接线")
        };
        assert!(matches!(
            line.start,
            Endpoint::Port { ref element_id, .. } if *element_id == page.elements[1].base().id
        ));
        assert!(matches!(line.end, Endpoint::Free { .. }));
    }

    #[test]
    fn duplicate_copies_in_place_offset_and_cut_removes() {
        let mut state = state_with_rects(2);
        select(&mut state, &[1]);
        let scene = clipboard(&mut state, ClipboardAction::Duplicate);
        assert_eq!(page_len(&state), 3);
        assert_eq!(scene.selection.expect("选中副本").ids.len(), 1);
        assert_eq!(snapshot(&state)[2].x, 80.0, "副本在原件右下 20");
        // 再制的内容在剪贴板里：随后的粘贴接着错开
        clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(snapshot(&state)[3].x, 100.0);

        select(&mut state, &[0]);
        clipboard(&mut state, ClipboardAction::Cut);
        assert_eq!(page_len(&state), 3);
        clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(page_len(&state), 4);
        assert_eq!(snapshot(&state)[3].x, 30.0, "剪切下来的原件粘贴时错开 20");
    }

    #[test]
    fn switching_page_remembers_the_page_without_editing_the_document() {
        let mut state = state_with_rects(1);
        let added = page(&mut state, PageAction::Add);
        let id = &added.doc.id;
        let times = state.db.document_times(id).unwrap();
        let switched = page(&mut state, PageAction::Switch { index: 0 });
        assert_eq!(switched.history, added.history);
        assert_eq!(state.db.document_times(id).unwrap(), times);
        let saved = state.db.load_document(id).unwrap().unwrap();
        assert_eq!(saved.active_page, 0);
        assert_eq!(saved.pages[0].elements.len(), 1);
        assert_eq!(saved.pages.len(), 2);
        assert!(!switched.doc.dirty);
    }

    #[test]
    fn nudges_on_different_pages_are_separate_steps_and_undo_returns_to_each_page() {
        let mut state = state_with_rects(1);
        page(&mut state, PageAction::Add);
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 100.0,
                y: 100.0,
                width: 40.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插到第二页");
        // 第一页上微调，切到第二页接着微调：换页后的微调是另一步，不能并进上一步、更不能丢
        page(&mut state, PageAction::Switch { index: 0 });
        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::nudge(10.0, 0.0));
        page(&mut state, PageAction::Switch { index: 1 });
        state.editor.as_mut().expect("编辑器").selection =
            vec![
                state.editor.as_ref().expect("编辑器").doc.pages[1].elements[0]
                    .base()
                    .id
                    .clone(),
            ];
        arrange(&mut state, ArrangeAction::nudge(5.0, 0.0));
        arrange(&mut state, ArrangeAction::nudge(5.0, 0.0));

        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(
            scene.doc.active_page, 1,
            "撤销的是第二页的那一步，就停在第二页"
        );
        assert_eq!((scene.items[0].x, scene.items[0].y), (100.0, 100.0));
        assert_eq!(
            scene.selection.expect("选中").ids.len(),
            1,
            "选择集换成被撤销的那个元素"
        );
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(
            scene.doc.active_page, 0,
            "再撤销退到第一页的那一步，跟回第一页"
        );
        assert_eq!((scene.items[0].x, scene.items[0].y), (10.0, 10.0));
    }

    #[test]
    fn undoing_a_page_delete_brings_back_the_page_and_goes_to_it() {
        let mut state = state_with_rects(1);
        page(&mut state, PageAction::Add);
        let scene = page(&mut state, PageAction::Delete { index: 0 });
        assert_eq!(scene.doc.active_page, 0);
        assert_eq!(scene.page.name, "页面-2");
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(scene.doc.page_count, 2);
        assert_eq!(scene.doc.active_page, 0, "回到恢复出来的那一页");
        assert_eq!(scene.page.name, "页面-1");
        assert_eq!(scene.items.len(), 1, "页面连同它的元素一起回来");
    }

    #[test]
    fn clipboard_is_empty_operations_are_noops() {
        let mut state = state_with_rects(1);
        clipboard(&mut state, ClipboardAction::Paste);
        select(&mut state, &[]);
        clipboard(&mut state, ClipboardAction::Duplicate);
        clipboard(&mut state, ClipboardAction::Cut);
        assert_eq!(page_len(&state), 1);
        assert!(!state.editor.as_ref().expect("编辑器").history.can_redo());
    }

    #[test]
    fn pages_add_switch_rename_delete() {
        let mut state = state_with_rects(1);
        let scene = page(&mut state, PageAction::Add);
        assert_eq!(scene.doc.page_count, 2);
        assert_eq!(scene.doc.active_page, 1);
        assert_eq!(scene.page.name, "页面-2");
        assert_eq!(scene.pages.len(), 2);
        assert!(scene.items.is_empty(), "新页是空的");
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Ellipse,
                x: 100.0,
                y: 100.0,
                width: 40.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("第二页插入");

        let scene = page(&mut state, PageAction::Switch { index: 0 });
        assert_eq!(scene.doc.active_page, 0);
        assert_eq!(scene.items.len(), 1);
        assert!(scene.selection.is_none(), "换页清空选择");

        let scene = page(
            &mut state,
            PageAction::Rename {
                index: 1,
                name: "  流程  ".to_string(),
            },
        );
        assert_eq!(scene.pages[1].name, "流程", "去掉首尾空白");
        let err = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Rename {
                    index: 1,
                    name: "   ".to_string(),
                },
                zoom: 1.0,
            },
        )
        .expect_err("空名");
        assert_eq!(err.code(), "invalid_input");
        let err = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Switch { index: 9 },
                zoom: 1.0,
            },
        )
        .expect_err("越界");
        assert_eq!(err.code(), "not_found");

        // 删掉第 1 页：原来在第 2 页的内容顶到下标 0
        let scene = page(&mut state, PageAction::Delete { index: 0 });
        assert_eq!(scene.doc.page_count, 1);
        assert_eq!(scene.doc.active_page, 0);
        assert_eq!(scene.page.name, "流程");
        assert_eq!(scene.items.len(), 1);
        let err = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Delete { index: 0 },
                zoom: 1.0,
            },
        )
        .expect_err("最后一页");
        assert_eq!(err.code(), "invalid_input");
        // 撤销删页：两页都回来，当前页仍有效
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        let scene = crate::commands::scene_snapshot(&state, 1.0).expect("场景");
        assert_eq!(scene.doc.page_count, 2);
        assert_eq!(scene.doc.active_page, 0);
    }

    #[test]
    fn adding_pages_skips_taken_names() {
        let mut state = state_with_rects(0);
        page(&mut state, PageAction::Add);
        page(&mut state, PageAction::Delete { index: 1 });
        let scene = page(&mut state, PageAction::Add);
        assert_eq!(scene.page.name, "页面-2");
    }

    // ---- context menu & status bar ----

    fn snapshot_scene(state: &EngineState) -> SceneDto {
        crate::commands::scene_snapshot(state, 1.0).expect("场景")
    }

    #[test]
    fn can_paste_follows_the_clipboard() {
        let mut state = state_with_rects(1);
        assert!(
            !snapshot_scene(&state).doc.can_paste,
            "还没复制过：粘贴不可用"
        );
        select(&mut state, &[0]);
        clipboard(&mut state, ClipboardAction::Copy);
        assert!(snapshot_scene(&state).doc.can_paste);
    }

    #[test]
    fn selection_box_reports_all_locked_and_grouped() {
        let mut state = state_with_rects(3);
        // 锁定之后选择集收起：重新选中它（用来解锁）才看得出「全部锁定」
        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Lock);
        state.editor.as_mut().expect("编辑器").selection = vec![snapshot(&state)[0].id.clone()];
        let selection = snapshot_scene(&state).selection.expect("有选中");
        assert!(selection.all_locked, "只有锁定的元素");
        assert!(!selection.grouped);
        assert!(!selection.resizable);

        // 多选里带着没锁的：不算全部锁定
        select(&mut state, &[0, 1]);
        let selection = snapshot_scene(&state).selection.expect("有选中");
        assert!(!selection.all_locked);
        assert!(!selection.grouped, "还没成组");

        // 成组的两个在一起选中：可以取消组合
        select(&mut state, &[1, 2]);
        arrange(&mut state, ArrangeAction::Group);
        let selection = snapshot_scene(&state).selection.expect("有选中");
        assert!(selection.grouped);
        assert!(!selection.all_locked);
    }

    #[test]
    fn fixed_page_paste_offsets_all_copies_inward_without_losing_internal_wires() {
        let mut state = state_with_rects(0);
        page(&mut state, PageAction::SetAutoExpand { enabled: false });
        add_rect(&mut state, 746., 571., 36., 24.);
        add_rect(&mut state, 806., 571., 36., 24.);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(782., 583.),
                end: Point::new(806., 583.),
                connector: ConnectorKind::Straight,
                zoom: 1.,
            },
        )
        .unwrap();
        select_all(&mut state);
        for (i, action) in [
            ClipboardAction::Duplicate,
            ClipboardAction::Paste,
            ClipboardAction::Paste,
        ]
        .into_iter()
        .enumerate()
        {
            let result = clipboard(&mut state, action);
            let idx = (i + 1) * 3;
            let delta = 20. * (i + 1) as f64;
            let boxes = snapshot(&state);
            assert_xy(&boxes[idx], 746. - delta, 571. - delta);
            assert_xy(&boxes[idx + 1], 806. - delta, 571. - delta);
            assert_eq!(result.selection.unwrap().ids.len(), 3);
            let line = connector_at(&state, idx + 2);
            assert!(
                matches!(line.start,Endpoint::Port{element_id,..} if element_id==boxes[idx].id)
            );
            assert!(
                matches!(line.end,Endpoint::Port{element_id,..} if element_id==boxes[idx+1].id)
            );
        }
        clipboard_at(&mut state, ClipboardAction::Paste, Some(Point::new(1., 2.)));
        assert_xy(&snapshot(&state)[12], 0., 0.);
        let saved = snapshot(&state);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(page_len(&state), 12);
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(snapshot(&state), saved);
    }

    #[test]
    fn paste_at_centres_the_clipboard_content_on_the_point() {
        let mut state = state_with_rects(2);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30.0, 30.0),
                end: Point::new(80.0, 30.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        handle_selection_all(&mut state, SceneRequest { zoom: 1.0 }).expect("全选");
        clipboard(&mut state, ClipboardAction::Copy);
        // 剪贴板内容的包围盒：(10..100, 10..50)，中心 (55, 30)
        clipboard_at(
            &mut state,
            ClipboardAction::Paste,
            Some(Point::new(300.0, 200.0)),
        );
        assert_eq!(page_len(&state), 6);
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let copies = &page.elements[3..];
        assert_xy(copies[0].base(), 255.0, 180.0);
        assert_xy(copies[1].base(), 305.0, 180.0);
        // 连接线钉在副本上
        let Element::Connector(line) = &copies[2] else {
            panic!("第三个副本应是连接线")
        };
        assert!(matches!(
            &line.start,
            Endpoint::Port { element_id, .. } if *element_id == copies[0].base().id
        ));
        assert!(matches!(
            &line.end,
            Endpoint::Port { element_id, .. } if *element_id == copies[1].base().id
        ));
        // 同一个点再粘一次：还落在同一个位置（不累积错位）
        clipboard_at(
            &mut state,
            ClipboardAction::Paste,
            Some(Point::new(300.0, 200.0)),
        );
        assert_xy(&snapshot(&state)[6], 255.0, 180.0);
        // 不给位置：照旧逐次错位，而且「粘贴到此处」不算进错位的次数
        clipboard(&mut state, ClipboardAction::Paste);
        assert_xy(&snapshot(&state)[9], 30.0, 30.0);
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(page_len(&state), 3);
    }

    #[test]
    fn duplicating_a_page_clones_its_elements_and_keeps_connectors_on_the_copies() {
        let mut state = state_with_rects(2);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30.0, 30.0),
                end: Point::new(80.0, 30.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        let source = state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .clone();

        let scene = page(&mut state, PageAction::Duplicate { index: 0 });
        assert_eq!(scene.doc.page_count, 2);
        assert_eq!(scene.doc.active_page, 1, "切到副本");
        assert_eq!(scene.pages[1].name, "页面-2");
        assert_eq!(scene.items.len(), 3);
        let pages = &state.editor.as_ref().expect("编辑器").doc.pages;
        let copy = &pages[1].elements;
        assert_eq!(copy.len(), source.len());
        for (original, duplicate) in source.iter().zip(copy) {
            assert_ne!(original.base().id, duplicate.base().id, "id 全新");
            assert_eq!(
                (original.base().x, original.base().y),
                (duplicate.base().x, duplicate.base().y),
                "零偏移"
            );
        }
        // 钉在图形上的连接线仍钉在副本图形上，不回头连到原件
        let Element::Connector(line) = &copy[2] else {
            panic!("第三个元素应是连接线")
        };
        assert!(matches!(
            &line.start,
            Endpoint::Port { element_id, .. } if *element_id == copy[0].base().id
        ));
        assert!(matches!(
            &line.end,
            Endpoint::Port { element_id, .. } if *element_id == copy[1].base().id
        ));
        // 组：整组换成新的组 id，源页的组不变
        let group = copy[0].base().group_id.clone().expect("副本仍成组");
        assert_eq!(copy[1].base().group_id, Some(group.clone()));
        assert_ne!(Some(group), source[0].base().group_id);

        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(scene.doc.page_count, 1);
        assert_eq!(scene.doc.active_page, 0, "回到源页");
        assert_eq!(scene.items.len(), 3);
    }

    #[test]
    fn moving_a_page_reorders_and_undo_restores() {
        let mut state = state_with_rects(1);
        page(&mut state, PageAction::Add);
        page(&mut state, PageAction::Add);
        let names = |state: &EngineState| -> Vec<String> {
            state
                .editor
                .as_ref()
                .expect("编辑器")
                .doc
                .pages
                .iter()
                .map(|page| page.name.clone())
                .collect()
        };
        // 当前停在第 3 页：把它挪到最前，当前页还是这一页
        let scene = page(&mut state, PageAction::Move { index: 2, to: 0 });
        assert_eq!(names(&state), ["页面-3", "页面-1", "页面-2"]);
        assert_eq!(scene.doc.active_page, 0);
        assert_eq!(scene.page.name, "页面-3");
        // 挪到原地：什么都不发生，不入撤销栈
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        page(&mut state, PageAction::Move { index: 0, to: 0 });
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth
        );
        // 撤销：顺序还原，停在被移动的那一页
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(names(&state), ["页面-1", "页面-2", "页面-3"]);
        assert_eq!(scene.doc.active_page, 2);
        assert_eq!(scene.page.name, "页面-3");
        let scene = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
        assert_eq!(names(&state), ["页面-3", "页面-1", "页面-2"]);
        assert_eq!(scene.doc.active_page, 0);

        // 挪的不是当前页：当前页（连同它的内容）不变，只是下标跟着挪
        page(&mut state, PageAction::Switch { index: 1 });
        let scene = page(&mut state, PageAction::Move { index: 2, to: 1 });
        assert_eq!(names(&state), ["页面-3", "页面-2", "页面-1"]);
        assert_eq!(scene.doc.active_page, 2);
        assert_eq!(scene.page.name, "页面-1");
        assert_eq!(scene.items.len(), 1, "内容跟着页面走");
        let err = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Move { index: 0, to: 9 },
                zoom: 1.0,
            },
        )
        .expect_err("目标下标越界");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn connector_insert_glues_to_shapes_or_stays_free() {
        let mut state = state_with_rects(2);
        let scene = handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30.0, 30.0),
                end: Point::new(200.0, 200.0),
                connector: ConnectorKind::Curved,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        assert_eq!(scene.selection.expect("选中").ids.len(), 1);
        let Element::Connector(line) =
            &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[2]
        else {
            panic!("应是连接线")
        };
        assert!(matches!(
            &line.start,
            Endpoint::Port { element_id, port: PortRef::Auto } if page_has(&state, element_id)
        ));
        assert!(matches!(line.end, Endpoint::Free { .. }));
        assert_eq!(line.connector, ConnectorKind::Curved);
    }

    fn page_has(state: &EngineState, id: &str) -> bool {
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .any(|element| element.base().id == id)
    }

    #[test]
    fn quick_add_rotated_source_connects_to_the_facing_port() {
        for turns in 1..4 {
            for side in 0..4 {
                let mut state = state_with_rects(1);
                let base = base_mut(&mut state.editor.as_mut().unwrap().doc.pages[0].elements[0]);
                base.x = 300.;
                base.y = 270.;
                base.rotation = f64::from(turns * 90);
                let source = base.id.clone();
                handle_connected_shape_insert(
                    &mut state,
                    ConnectedInsertRequest {
                        branch: None,
                        source,
                        port: side,
                        shape: ShapeKind::Rectangle,
                        zoom: 1.,
                        force_new: None,
                        free_end: None,
                    },
                )
                .unwrap();
                let line = connector_at(&state, 2);
                assert!(
                    matches!(line.start, Endpoint::Port { port: PortRef::Index { index }, .. } if index == side)
                );
                assert!(
                    matches!(line.end, Endpoint::Port { port: PortRef::Index { index }, .. } if index == (side + turns + 2) % 4)
                );
            }
        }
    }

    #[test]
    fn quick_add_at_fixed_page_edges_keeps_all_three_links_inside() {
        for (side, x, y) in [
            (0, 362., 48.),
            (1, 677., 263.5),
            (2, 362., 479.),
            (3, 47., 263.5),
        ] {
            let mut state = state_with_rects(1);
            let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
            page.auto_expand = false;
            let paper = Bounds::from_rect(0., 0., page.size.width, page.size.height);
            let shape = base_mut(&mut page.elements[0]);
            shape.x = x;
            shape.y = y;
            shape.width = 118.;
            shape.height = 68.;
            let source = shape.id.clone();
            for _ in 0..3 {
                handle_connected_shape_insert(
                    &mut state,
                    ConnectedInsertRequest {
                        branch: None,
                        source: source.clone(),
                        port: side,
                        shape: ShapeKind::Rectangle,
                        zoom: 1.,
                        force_new: None,
                        free_end: None,
                    },
                )
                .unwrap();
                let page = &state.editor.as_ref().unwrap().doc.pages[0];
                for element in &page.elements {
                    if let Element::Connector(c) = element {
                        assert!(
                            matches!(c.end, Endpoint::Port {port: PortRef::Index { index },..} if index == side)
                        );
                        let route = render::route_of(page, c);
                        assert!(
                            paper.contains(render::route_bounds(&route).expand(c.style.width / 2.)),
                            "{side} {route:?}"
                        );
                    }
                }
            }
            let after = snapshot(&state);
            handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(page_len(&state), 5);
            handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(snapshot(&state), after);
        }
    }

    #[test]
    fn quick_add_repeats_avoid_visible_shapes_and_undo_as_one_step() {
        let mut state = state_with_rects(2);
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        page.auto_expand = false;
        page.layers.push(crate::engine::model::Layer {
            id: "hidden".into(),
            name: "Hidden".into(),
            visible: false,
            locked: false,
            printable: None,
        });
        let obstacle = base_mut(&mut page.elements[1]);
        obstacle.x = 90.;
        obstacle.layer_id = Some("hidden".into());
        let source = page.elements[0].base().id.clone();
        let add = |state: &mut EngineState, port, force_new| {
            handle_connected_shape_insert(
                state,
                ConnectedInsertRequest {
                    branch: None,
                    source: source.clone(),
                    port,
                    shape: ShapeKind::Rectangle,
                    zoom: 1.,
                    force_new,
                    free_end: None,
                },
            )
            .unwrap()
        };
        add(&mut state, 1, None);
        // 默认层的新图形与线插在隐藏层之前。
        assert_xy(&snapshot(&state)[1], 90., 10.);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        let obstacle = base_mut(&mut state.editor.as_mut().unwrap().doc.pages[0].elements[1]);
        obstacle.layer_id = None;
        obstacle.locked = true;
        // 锁定的障碍不当连接目标：照旧新建，级联让开它
        add(&mut state, 1, None);
        assert_xy(&snapshot(&state)[2], 90., 56.);
        let before = snapshot(&state);
        // 外侧已经有一个能连的图形：不新建，只把来源连到它上面（选中的是这条新线）
        add(&mut state, 1, None);
        let after = snapshot(&state);
        assert_eq!(after.len(), before.len() + 1, "只多一条连接线");
        assert_xy(&after[4], 0., 0.);
        let line = connector_at(&state, 4);
        assert!(
            matches!(line.start, Endpoint::Port { ref element_id, port: PortRef::Index { index: 1 } } if element_id == &source)
        );
        assert!(
            matches!(line.end, Endpoint::Port { ref element_id, port: PortRef::Index { index: 3 } } if element_id == &after[2].id),
            "连到 (90,56) 那个图形朝着来源的端口"
        );
        assert_eq!(state.editor.as_ref().unwrap().selection, vec![line.base.id]);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(snapshot(&state), before);
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(snapshot(&state), after);
        // 按住 Alt（force_new）：一定新建，级联让开已有的图形
        let count = page_len(&state);
        add(&mut state, 1, Some(true));
        assert_eq!(page_len(&state), count + 2, "新图形 + 连接线");
        let items = snapshot(&state);
        assert!(
            items.iter().any(|item| (item.x, item.y) == (90., 102.)),
            "级联让开已有的图形"
        );
        add(&mut state, 3, None);
        let items = snapshot(&state);
        assert!(
            items.iter().any(|item| item.x >= 0.
                && item.y > 50.
                && (item.width, item.height) == (40., 40.)),
            "左侧的新图形留在纸内"
        );
    }

    #[test]
    fn quick_add_connects_to_the_topmost_shape_already_in_the_way() {
        let mut state = state_with_rects(3);
        // 来源 (10,10,40,40) 的右胶点在 (50,30)，落点在 (90,30)：另外两个矩形都挪到那儿，
        // 后画的那个在上面
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        for at in [1, 2] {
            let other = base_mut(&mut page.elements[at]);
            other.x = 70.;
            other.y = 20.;
        }
        let source = page.elements[0].base().id.clone();
        let top = page.elements[2].base().id.clone();
        let mut request = ConnectedInsertRequest {
            branch: None,
            source: source.clone(),
            port: 1,
            shape: ShapeKind::Rectangle,
            zoom: 1.,
            force_new: None,
            free_end: None,
        };
        handle_connected_shape_insert(&mut state, request.clone()).unwrap();
        assert_eq!(page_len(&state), 4, "没有新建图形，只多一条连接线");
        let line = connector_at(&state, 3);
        assert!(
            matches!(line.start, Endpoint::Port { ref element_id, port: PortRef::Index { index: 1 } } if element_id == &source)
        );
        assert!(
            matches!(line.end, Endpoint::Port { ref element_id, port: PortRef::Index { index: 3 } } if element_id == &top),
            "连到最上面那个图形朝着来源的端口"
        );
        // 按住 Alt：一定新建，级联让开
        request.force_new = Some(true);
        handle_connected_shape_insert(&mut state, request).unwrap();
        assert_eq!(page_len(&state), 6, "新图形 + 连接线");
        assert_xy(&snapshot(&state)[4], 90., 66.);
    }

    /// 页面末尾直接放一条连接线（不走命令）：`ends` 给两端的端点，返回它的 id。
    fn push_connector(
        state: &mut EngineState,
        kind: ConnectorKind,
        start: Endpoint,
        end: Endpoint,
    ) -> String {
        let page = &mut state.editor.as_mut().expect("编辑器").doc.pages[0];
        let line = ConnectorElement {
            base: ElementBase::new(0., 0., 0., 0.),
            connector: kind,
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
        };
        let id = line.base.id.clone();
        page.elements.push(Element::Connector(line));
        id
    }

    fn shape_kind(state: &EngineState, index: usize) -> Option<ShapeKind> {
        match &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index] {
            Element::Shape(shape) => Some(shape.shape),
            _ => None,
        }
    }

    #[test]
    fn dropping_a_shape_onto_a_connector_splices_it_in_as_one_undo_step() {
        let mut state = state_with_rects(3);
        // 甲 (10,10,40,40)、丙挪到 (250,10)，一条直线从甲右胶点 (50,30) 到丙左胶点 (250,30)；
        // 乙正好压在落点上（平时插入会被级联挪开）
        let (a, c) = {
            let page = &mut state.editor.as_mut().expect("编辑器").doc.pages[0];
            base_mut(&mut page.elements[1]).x = 125.;
            base_mut(&mut page.elements[1]).y = 5.;
            base_mut(&mut page.elements[1]).width = 50.;
            base_mut(&mut page.elements[1]).height = 50.;
            base_mut(&mut page.elements[2]).x = 250.;
            (
                page.elements[0].base().id.clone(),
                page.elements[2].base().id.clone(),
            )
        };
        let line_id = push_connector(
            &mut state,
            ConnectorKind::Straight,
            Endpoint::Port {
                element_id: a.clone(),
                port: PortRef::Index { index: 1 },
            },
            Endpoint::Port {
                element_id: c.clone(),
                port: PortRef::Index { index: 3 },
            },
        );
        // 拖经线上 (150,30)：预览报出会接进这条线；拖经空白处：不接
        let mut over = |x: f64, y: f64| {
            handle_structure_preview(
                &mut state,
                crate::engine::structure::StructureProbe::Hint(
                    crate::engine::structure::StructureHint::Library {
                        request: InsertShapeRequest {
                            shape: ShapeKind::Process,
                            x,
                            y,
                            width: 50.,
                            height: 50.,
                            zoom: 1.,
                            within: None,
                            stencil: None,
                            exact: None,
                            square: None,
                            onto: Some(true),
                        },
                    },
                ),
            )
            .unwrap()
        };
        assert_eq!(
            over(125., 5.).unwrap().split.as_deref(),
            Some(line_id.as_str())
        );
        assert!(
            over(125., 5.).unwrap().outlines.len() == 1,
            "新图形的轮廓画在松开处"
        );
        assert_eq!(over(125., 205.).unwrap().split, None);

        let scene = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Process,
                x: 125.,
                y: 5.,
                width: 50.,
                height: 50.,
                zoom: 1.,
                within: None,
                stencil: None,
                exact: None,
                square: None,
                onto: Some(true),
            },
        )
        .unwrap();
        assert_eq!(page_len(&state), 6, "新图形 + 后半段连接线");
        let added = snapshot_id(&state, 4);
        assert_eq!(shape_kind(&state, 4), Some(ShapeKind::Process));
        assert_xy(&snapshot(&state)[4], 125., 5.);
        assert_eq!(
            scene.selection.map(|s| s.ids),
            Some(vec![added.clone()]),
            "选中的是新图形"
        );
        // 原线：甲 → 新图形（朝左的端口）；新线：新图形（朝右的端口）→ 丙
        let head = connector_at(&state, 3);
        assert_eq!(head.base.id, line_id);
        assert!(matches!(head.start, Endpoint::Port { ref element_id, .. } if element_id == &a));
        assert!(
            matches!(head.end, Endpoint::Port { ref element_id, port: PortRef::Index { index: 3 } } if element_id == &added)
        );
        let tail = connector_at(&state, 5);
        assert_ne!(tail.base.id, line_id);
        assert!(
            matches!(tail.start, Endpoint::Port { ref element_id, port: PortRef::Index { index: 1 } } if element_id == &added)
        );
        assert!(
            matches!(tail.end, Endpoint::Port { ref element_id, port: PortRef::Index { index: 3 } } if element_id == &c)
        );
        // 一步撤销回到接线前，重做恢复
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(page_len(&state), 4);
        let restored = connector_at(&state, 3);
        assert!(matches!(restored.end, Endpoint::Port { ref element_id, .. } if element_id == &c));
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(page_len(&state), 6);
        // 没落在线上（onto 开着也没用）：照常插入
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Process,
                x: 125.,
                y: 205.,
                width: 50.,
                height: 50.,
                zoom: 1.,
                within: None,
                stencil: None,
                exact: None,
                square: None,
                onto: Some(true),
            },
        )
        .unwrap();
        assert_eq!(page_len(&state), 7, "只多一个图形，连接线不动");
    }

    #[test]
    fn double_clicking_a_dangling_end_attaches_a_new_shape_and_bound_ends_are_left_alone() {
        let mut state = state_with_rects(1);
        let a = snapshot_id(&state, 0);
        // 从甲右胶点 (50,30) 拉出一条悬空的直线，线头在 (200,30)
        let line_id = push_connector(
            &mut state,
            ConnectorKind::Straight,
            Endpoint::Port {
                element_id: a.clone(),
                port: PortRef::Index { index: 1 },
            },
            Endpoint::Free {
                point: Point::new(200., 30.),
            },
        );
        let attach = |state: &mut EngineState| {
            handle_connected_shape_insert(
                state,
                ConnectedInsertRequest {
                    branch: None,
                    source: line_id.clone(),
                    port: 1,
                    shape: ShapeKind::Rectangle,
                    zoom: 1.,
                    force_new: None,
                    free_end: Some(true),
                },
            )
            .unwrap()
        };
        let scene = attach(&mut state);
        assert_eq!(page_len(&state), 3, "新图形，线还是原来那条");
        let added = snapshot_id(&state, 2);
        // 顺着线头朝右的方向，离线头 40，尺寸照另一头的图形（40×40）
        assert_xy(&snapshot(&state)[2], 240., 10.);
        assert_eq!(shape_kind(&state, 2), Some(ShapeKind::Rectangle));
        let line = connector_at(&state, 1);
        assert!(
            matches!(line.end, Endpoint::Port { ref element_id, port: PortRef::Index { index: 3 } } if element_id == &added),
            "线头钉在新图形朝左的端口上"
        );
        assert_eq!(scene.selection.map(|s| s.ids), Some(vec![added.clone()]));
        // 线头已经钉在图形上：空操作，现场与选择集都不动，也不多出一步撤销
        state.editor.as_mut().unwrap().selection = vec![line_id.clone()];
        let again = attach(&mut state);
        assert_eq!(page_len(&state), 3);
        assert_eq!(again.selection.map(|s| s.ids), Some(vec![line_id.clone()]));
        // 一步撤销：线头回到悬空，新图形拿掉
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(page_len(&state), 2);
        assert!(matches!(connector_at(&state, 1).end, Endpoint::Free { .. }));
    }

    #[test]
    fn quick_add_places_a_connected_shape_outside_the_port() {
        let mut state = state_with_rects(1);
        let source = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0]
            .base()
            .id
            .clone();
        let scene = handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                branch: None,
                source,
                port: 1,
                shape: ShapeKind::RoundedRectangle,
                zoom: 1.0,
                force_new: None,
                free_end: None,
            },
        )
        .expect("快速添加");
        assert_eq!(page_len(&state), 3, "新图形 + 连接线");
        let items = snapshot(&state);
        assert_eq!(
            (items[1].x, items[1].y, items[1].width, items[1].height),
            (90.0, 10.0, 40.0, 40.0),
            "贴在右胶点 (50,30) 外侧 40"
        );
        let Element::Connector(line) =
            &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[2]
        else {
            panic!("应是连接线")
        };
        assert!(matches!(
            (&line.start, &line.end),
            (
                Endpoint::Port {
                    port: PortRef::Index { index: 1 },
                    ..
                },
                Endpoint::Port {
                    port: PortRef::Index { index: 3 },
                    ..
                }
            )
        ));
        assert_eq!(scene.selection.expect("选中新图形").ids.len(), 1);
    }

    #[test]
    fn connect_gesture_snaps_to_glue_points_and_discards_tiny_lines() {
        let mut state = state_with_rects(2);
        let source = state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0]
            .base()
            .id
            .clone();
        let begin = |state: &mut EngineState, x: f64, y: f64| {
            handle_gesture_begin(
                state,
                GestureBeginRequest {
                    kind: GestureKind::Connect {
                        start: Endpoint::Port {
                            element_id: source.clone(),
                            port: PortRef::Index { index: 1 },
                        },
                        connector: None,
                        plain: None,
                        avoid: None,
                        freehand: None,
                    },
                    x,
                    y,
                    zoom: 1.0,
                    copy: None,
                    recognize: None,
                    spring: None,
                },
            )
            .expect("开始")
        };
        // 从 e0 右胶点拉到 e1 左胶点附近：吸附到胶点
        let scene = begin(&mut state, 50.0, 30.0);
        assert_eq!(scene.items.len(), 3, "手势里临时连接线已经在页面上");
        crate::commands::edit::handle_gesture_update(
            &mut state,
            GesturePoint {
                x: 61.0,
                y: 31.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("移动");
        let scene = crate::commands::edit::handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 61.0,
                y: 31.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("结束");
        assert!(scene.selection.is_some());
        assert!(scene.glue_points.is_empty(), "手势结束清掉吸附标记");
        let line = connector_at(&state, 2);
        assert_eq!(
            line.end,
            Endpoint::Port {
                element_id: snapshot_id(&state, 1),
                port: PortRef::Index { index: 3 }
            }
        );

        // 拉了一条太短的线（原地按抬起）：丢弃，不留历史
        let depth_before = state.editor.as_ref().expect("编辑器").history.depth();
        begin(&mut state, 50.0, 30.0);
        crate::commands::edit::handle_gesture_end(
            &mut state,
            GesturePoint {
                x: 51.0,
                y: 30.0,
                zoom: 1.0,
                shift: false,
                alt: None,
                snap: None,
                hide_ruler_guides: None,
            },
        )
        .expect("结束");
        assert_eq!(page_len(&state), 3, "太短的线被拿掉");
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth_before
        );
    }

    fn snapshot_id(state: &EngineState, index: usize) -> String {
        state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index]
            .base()
            .id
            .clone()
    }

    fn connector_at(state: &EngineState, index: usize) -> ConnectorElement {
        match &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index] {
            Element::Connector(connector) => connector.clone(),
            _ => panic!("下标 {index} 应是连接线"),
        }
    }

    #[test]
    fn replace_matching_preserves_the_sample_selection_and_skips_unrelated_shapes() {
        let mut state = state_with_rects(6);
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        page.layers.push(crate::engine::model::Layer {
            printable: None,
            id: "hidden".into(),
            name: "Hidden".into(),
            visible: false,
            locked: false,
        });
        let elems = &mut page.elements;
        base_mut(&mut elems[2]).locked = true;
        base_mut(&mut elems[3]).group_id = Some("group".into());
        base_mut(&mut elems[5]).layer_id = Some("hidden".into());
        if let Element::Shape(s) = &mut elems[4] {
            s.shape = ShapeKind::Diamond;
        }
        let before = elems.clone();
        let source = elems[0].base().id.clone();
        let action = || ArrangeAction::ReplaceMatching {
            source: source.clone(),
            shape: ShapeKind::Ellipse,
            stencil: None,
        };
        select(&mut state, &[1]);
        arrange(&mut state, action());
        assert_eq!(state.editor.as_ref().unwrap().doc.pages[0].elements, before);
        select(&mut state, &[0]);
        let result = arrange(&mut state, action());
        assert_eq!(result.selection.unwrap().ids, std::slice::from_ref(&source));
        let after = &state.editor.as_ref().unwrap().doc.pages[0].elements;
        assert!(after[..2]
            .iter()
            .all(|e| matches!(e,Element::Shape(s) if s.shape==ShapeKind::Ellipse)));
        assert_eq!(after[2..], before[2..]);
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.selection.unwrap().ids, std::slice::from_ref(&source));
        assert_eq!(state.editor.as_ref().unwrap().doc.pages[0].elements, before);
        let redo = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(redo.selection.unwrap().ids, [source]);
    }

    #[test]
    fn container_history_keeps_the_frame_selected_and_never_redeletes_members() {
        use crate::commands::edit::handle_element_delete;
        use crate::engine::dto::DeleteRequest;
        for cut in [false, true] {
            let mut state = state_with_rects(3);
            let elems = &mut state.editor.as_mut().unwrap().doc.pages[0].elements;
            let Element::Shape(frame) = &mut elems[0] else {
                panic!()
            };
            frame.shape = ShapeKind::Container;
            frame.base.width = 210.;
            frame.base.height = 140.;
            let outer = frame.base.id.clone();
            for member in &mut elems[1..] {
                base_mut(member).y = 74.;
            }
            select(&mut state, &[0]);
            let req = || SceneRequest { zoom: 1. };
            let bound = arrange(&mut state, ArrangeAction::BindContents);
            assert_eq!(bound.selection.unwrap().bound_members, Some(2));
            let members = snapshot(&state);
            let frame_only = |scene: SceneDto| {
                assert_eq!(scene.selection.unwrap().ids, std::slice::from_ref(&outer));
            };
            frame_only(handle_undo(&mut state, req()).unwrap());
            frame_only(handle_redo(&mut state, req()).unwrap());
            let released = arrange(&mut state, ArrangeAction::ReleaseContents);
            assert_eq!(released.selection.unwrap().bound_members, Some(0));
            frame_only(handle_undo(&mut state, req()).unwrap());
            assert_eq!(snapshot(&state), members);
            let delete = |state: &mut EngineState| {
                handle_element_delete(state, DeleteRequest { zoom: 1. }).unwrap()
            };
            let removed = if cut {
                let scene = clipboard(&mut state, ClipboardAction::Cut);
                assert_eq!(state.editor.as_ref().unwrap().clipboard.len(), 1);
                scene
            } else {
                delete(&mut state)
            };
            assert_eq!(removed.history.as_ref().unwrap().undo[0].count, 1);
            assert_eq!(removed.items.len(), 2);
            assert!(snapshot(&state).iter().all(|b| b.container_id.is_none()));
            frame_only(handle_undo(&mut state, req()).unwrap());
            assert_eq!(snapshot(&state), members);
            let redone = handle_redo(&mut state, req()).unwrap();
            assert!(redone.selection.is_none());
            let repeated = delete(&mut state);
            assert_eq!(repeated.history, redone.history);
            assert_eq!(repeated.items, removed.items);
        }
    }

    #[test]
    fn empty_container_can_change_shape_without_leaking_automatic_membership() {
        let mut state = state_with_rects(1);
        let replace = |shape| ArrangeAction::ReplaceShape {
            shape,
            stencil: None,
        };
        let frame = arrange(&mut state, replace(ShapeKind::Container));
        let selection = frame.selection.unwrap();
        assert_eq!(selection.auto_members, Some(true));
        assert_eq!(selection.can_replace_shape, Some(true));
        assert!(selection.match_symbol.is_none());
        let plain = arrange(&mut state, replace(ShapeKind::Rectangle));
        assert!(plain.selection.unwrap().match_symbol.is_some());
        let restored = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(restored.selection.unwrap().auto_members, Some(true));
    }

    #[test]
    fn replacement_skips_multi_selection_protected_and_structured_shapes() {
        let mut state = state_with_rects(6);
        let elems = &mut state.editor.as_mut().unwrap().doc.pages[0].elements;
        base_mut(&mut elems[1]).protection.style = true;
        base_mut(&mut elems[2]).protection.group_style = true;
        if let Element::Shape(s) = &mut elems[3] {
            s.outline = Some("M0 0L1 1Z".into());
        }
        if let Element::Shape(s) = &mut elems[4] {
            s.shape = ShapeKind::Container;
        }
        let parent = elems[4].base().id.clone();
        base_mut(&mut elems[5]).container_id = Some(parent);
        let before = elems.clone();
        let source = elems[0].base().id.clone();
        let history = snapshot_scene(&state).history;
        for ids in [vec![0, 1], vec![1], vec![3], vec![4]] {
            select(&mut state, &ids);
            let result = arrange(
                &mut state,
                ArrangeAction::ReplaceShape {
                    shape: ShapeKind::Ellipse,
                    stencil: None,
                },
            );
            assert_ne!(result.selection.unwrap().can_replace_shape, Some(true));
            assert_eq!(result.history, history);
            assert_eq!(state.editor.as_ref().unwrap().doc.pages[0].elements, before);
        }
        select(&mut state, &[0]);
        let batch = arrange(
            &mut state,
            ArrangeAction::ReplaceMatching {
                source,
                shape: ShapeKind::Ellipse,
                stencil: None,
            },
        );
        let after = &state.editor.as_ref().unwrap().doc.pages[0].elements;
        assert_eq!(after[1..5], before[1..5]);
        assert_eq!(batch.history.unwrap().undo[0].count, 2);
        assert_eq!(after[5].base().container_id, before[5].base().container_id);
    }

    #[test]
    fn additive_pick_keeps_the_first_box_as_size_and_position_reference() {
        for (first, second) in [(0, 1), (1, 0)] {
            let mut state = state_with_rects(2);
            base_mut(&mut state.editor.as_mut().unwrap().doc.pages[0].elements[0]).width = 28.;
            let before = snapshot(&state);
            let primary = &before[first];
            let center = element_center(primary);
            let mut pick = |i: usize, additive| {
                let p = element_center(&before[i]);
                handle_selection_pick(
                    &mut state,
                    PickRequest {
                        x: p.x,
                        y: p.y,
                        zoom: 1.,
                        additive,
                        nested: None,
                        cycle_after: None,
                    },
                )
                .unwrap()
            };
            pick(first, false);
            let selection = pick(second, true).selection.unwrap();
            assert_eq!(selection.arrange_reference.as_ref(), Some(&primary.id));
            assert_eq!(selection.arrange_center, Some(center));
            let moved = arrange(
                &mut state,
                ArrangeAction::SetCenter {
                    target: None,
                    x: Some(200.),
                    y: None,
                },
            );
            assert_eq!(moved.selection.unwrap().arrange_center.unwrap().x, 200.);
            for (i, item) in moved.items.iter().enumerate() {
                assert_eq!(item.x, before[i].x + 200. - center.x);
            }
            handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            let sized = arrange(
                &mut state,
                ArrangeAction::MakeSame {
                    what: SameWhat::Width,
                },
            );
            assert!(sized.items.iter().all(|item| item.width == primary.width));
            let undone = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(
                undone.selection.unwrap().arrange_reference.as_ref(),
                Some(&primary.id)
            );
            assert_eq!(snapshot(&state), before);
        }
    }

    #[test]
    fn replace_shape_and_set_size_follow_the_geometry_rules() {
        let mut state = state_with_rects(1);
        arrange(
            &mut state,
            ArrangeAction::ReplaceShape {
                shape: ShapeKind::Ellipse,
                stencil: None,
            },
        );
        assert!(matches!(
            &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0],
            Element::Shape(shape) if shape.shape == ShapeKind::Ellipse
        ));
        // 没旋转：左上角不动
        let before = snapshot(&state)[0].clone();
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: Some(200.0),
                height: Some(30.0),
                keep_ratio: None,
            },
        );
        let after = snapshot(&state)[0].clone();
        assert_xy(&after, before.x, before.y);
        assert_eq!((after.width, after.height), (200.0, 30.0));

        // 旋转过的元素：中心不动、角度不变
        arrange(&mut state, ArrangeAction::Rotate { degrees: 90.0 });
        let center_of =
            |base: &ElementBase| (base.x + base.width / 2.0, base.y + base.height / 2.0);
        let rotated = snapshot(&state)[0].clone();
        let center = center_of(&rotated);
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: Some(80.0),
                height: Some(50.0),
                keep_ratio: None,
            },
        );
        let resized = snapshot(&state)[0].clone();
        let resized_center = center_of(&resized);
        assert!(
            (resized_center.0 - center.0).abs() < 1e-9
                && (resized_center.1 - center.1).abs() < 1e-9
        );
        assert_eq!(resized.rotation, rotated.rotation);
        assert_eq!((resized.width, resized.height), (80.0, 50.0));
    }

    /// 插入一个矩形到给定位置（直接走引擎的插入命令）。
    fn insert_rect(state: &mut EngineState, x: f64, y: f64, width: f64, height: f64) {
        handle_element_insert(
            state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x,
                y,
                width,
                height,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入");
    }

    #[test]
    fn fit_to_drawing_resizes_the_page_around_the_content() {
        let mut state = state_with_rects(0);
        insert_rect(&mut state, 300.0, 200.0, 100.0, 50.0);
        insert_rect(&mut state, 500.0, 400.0, 80.0, 60.0);
        // 内容 (300,200)-(580,460)：页面缩到 320×300，内容挪到左上角（留边距 20）
        let scene = page(&mut state, PageAction::FitToDrawing);
        assert_eq!((scene.page.width, scene.page.height), (320.0, 300.0));
        let first = &scene.items[0];
        let second = &scene.items[1];
        assert_eq!((first.x, first.y), (20.0, 20.0));
        assert_eq!((second.x, second.y), (220.0, 220.0));
        // 撤销：页面与内容一起回去
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!((scene.page.width, scene.page.height), (842.0, 595.0));
        assert_eq!((scene.items[0].x, scene.items[0].y), (300.0, 200.0));

        // 空页没有可适应的内容
        let mut empty = state_with_rects(0);
        let err = handle_page(
            &mut empty,
            PageRequest {
                action: PageAction::FitToDrawing,
                zoom: 1.0,
            },
        )
        .expect_err("空页");
        assert!(matches!(err, AppError::InvalidInput(_)));
    }

    #[test]
    fn auto_expand_grows_the_page_only_when_it_is_on() {
        // 新页面默认开启：内容一伸出页面，页面就跟着长大（内容外留 20pt）
        let mut fresh = state_with_rects(0);
        insert_rect(&mut fresh, 800.0, 560.0, 100.0, 60.0);
        let doc = &fresh.editor.as_ref().expect("编辑器").doc;
        assert!(doc.pages[0].auto_expand);
        assert_eq!(
            (doc.pages[0].size.width, doc.pages[0].size.height),
            (920.0, 640.0)
        );

        // 关闭扩展时，图库拖放向纸内修正，绘图工具仍能按明确坐标画到页外。
        let mut state = state_with_rects(0);
        page(&mut state, PageAction::SetAutoExpand { enabled: false });
        insert_rect(&mut state, 800.0, 560.0, 100.0, 60.0);
        assert_xy(&snapshot(&state)[0], 742., 535.);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 800.,
                y: 560.,
                width: 100.,
                height: 60.,
                zoom: 1.,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .unwrap();
        assert_xy(&snapshot(&state)[0], 800., 560.);
        let size = state.editor.as_ref().expect("编辑器").doc.pages[0].size;
        assert_eq!((size.width, size.height), (842.0, 595.0));

        page(&mut state, PageAction::SetAutoExpand { enabled: true });
        assert!(
            page(&mut state, PageAction::Switch { index: 0 })
                .page
                .auto_expand
        );
        // 再往右下伸出：页面撑到内容外 20pt，内容不动
        insert_rect(&mut state, 900.0, 700.0, 100.0, 60.0);
        let doc = &state.editor.as_ref().expect("编辑器").doc;
        assert_eq!(
            (doc.pages[0].size.width, doc.pages[0].size.height),
            (1020.0, 780.0)
        );
        assert_eq!(doc.pages[0].elements[0].base().x, 800.0, "内容不挪位");
        // 往左上伸出：页面原点固定，只能把内容整体挪回页面里
        insert_rect(&mut state, -50.0, 10.0, 40.0, 40.0);
        let doc = &state.editor.as_ref().expect("编辑器").doc;
        assert_eq!(doc.pages[0].elements[2].base().x, 20.0);
        assert_eq!(
            doc.pages[0].elements[0].base().x,
            870.0,
            "原有内容跟着右移 70"
        );
        assert_eq!(doc.pages[0].size.width, 1090.0);
        // 撤销这一步：内容位置与页面尺寸一起回去
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!((scene.page.width, scene.page.height), (1020.0, 780.0));
        assert_eq!(scene.items.len(), 2);
        assert_eq!(scene.items[0].x, 800.0);
        // 关掉以后不再扩展
        page(&mut state, PageAction::SetAutoExpand { enabled: false });
        insert_rect(&mut state, 5000.0, 5000.0, 40.0, 40.0);
        let doc = &state.editor.as_ref().expect("编辑器").doc;
        assert_eq!(doc.pages[0].size.width, 1020.0);
    }

    #[test]
    fn auto_expand_leaves_content_inside_the_page_where_it_is() {
        // 默认开启时的回归：内容还在页面里、只是离左 / 上边不到 20pt，不是「伸出页面」——
        // 页面不长大，内容也不能被推着走（以前每次非手势的修改都会把它推到离边 20pt 处）
        let mut state = state_with_rects(0);
        insert_rect(&mut state, 5.0, 8.0, 40.0, 40.0);
        assert_xy(&snapshot(&state)[0], 5.0, 8.0);
        let size = state.editor.as_ref().expect("编辑器").doc.pages[0].size;
        assert_eq!(
            (size.width, size.height),
            (842.0, 595.0),
            "页内的内容不撑大页面"
        );
        // 再做一次非手势的修改：位置照旧不动
        arrange(&mut state, ArrangeAction::Lock);
        assert_xy(&snapshot(&state)[0], 5.0, 8.0);
        // 伸到页面右 / 下边之外：只把页面往右下撑大（留 20pt），内容不动
        insert_rect(&mut state, 830.0, 580.0, 60.0, 60.0);
        let doc = &state.editor.as_ref().expect("编辑器").doc;
        assert_eq!(
            (doc.pages[0].size.width, doc.pages[0].size.height),
            (910.0, 660.0)
        );
        assert_xy(&snapshot(&state)[0], 5.0, 8.0);
    }

    #[test]
    fn page_resize_and_background_persist_through_the_database() {
        let mut state = state_with_rects(1);
        let scene = page(
            &mut state,
            PageAction::Resize {
                width: 1000.0,
                height: 700.0,
            },
        );
        assert_eq!((scene.page.width, scene.page.height), (1000.0, 700.0));
        let scene = page(
            &mut state,
            PageAction::Background {
                color: Some("#fff8ef".to_string()),
            },
        );
        assert_eq!(scene.page.background.as_deref(), Some("#fff8ef"));

        // 尺寸不合理被拒绝
        let err = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::Resize {
                    width: 1.0,
                    height: 1.0,
                },
                zoom: 1.0,
            },
        )
        .expect_err("尺寸过小");
        assert!(matches!(err, AppError::InvalidInput(_)));

        // 落库再读回：尺寸与背景都在
        let id = state.editor.as_ref().expect("编辑器").doc.id.clone();
        crate::commands::commit_autosave(&mut state).expect("落库");
        let stored = state.db.load_document(&id).expect("读库").expect("在库");
        assert_eq!(stored.pages[0].size.width, 1000.0);
        assert_eq!(stored.pages[0].background.as_deref(), Some("#fff8ef"));

        let scene = page(&mut state, PageAction::Background { color: None });
        assert!(scene.page.background.is_none(), "None 回到纸面白");
    }

    #[test]
    fn grouping_gathers_the_members_next_to_the_topmost_one() {
        // e0、e2 成组：成员整块落到最高成员（e2）原来的位置上，e1 被挤到下面；撤销后顺序还原
        let mut state = state_with_rects(4);
        let order = |state: &EngineState| -> Vec<String> {
            snapshot(state).iter().map(|base| base.id.clone()).collect()
        };
        let before = order(&state);
        select(&mut state, &[0, 2]);
        arrange(&mut state, ArrangeAction::Group);
        assert_eq!(
            order(&state),
            vec![
                before[1].clone(),
                before[0].clone(),
                before[2].clone(),
                before[3].clone()
            ]
        );
        let groups = snapshot(&state);
        assert!(groups[1].group_id.is_some() && groups[2].group_id == groups[1].group_id);
        assert!(groups[0].group_id.is_none() && groups[3].group_id.is_none());
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(order(&state), before);
        assert!(snapshot(&state).iter().all(|base| base.group_id.is_none()));
    }

    #[test]
    fn align_bound_wires_moves_actual_ends_and_undo_restores_glue() {
        let mut state = state_with_rects(5);
        for x in [50., 100., 200.] {
            handle_connector_insert(
                &mut state,
                ConnectorInsertRequest {
                    start: Point::new(x, 30.),
                    end: Point::new(x + 10., 30.),
                    connector: ConnectorKind::Straight,
                    zoom: 1.,
                },
            )
            .unwrap();
        }
        let original = state.editor.as_ref().unwrap().doc.pages[0].elements.clone();
        for (action, x, y) in [
            (
                ArrangeAction::Align {
                    alignment: ops::Alignment::Left,
                    target: ArrangeTarget::Page,
                },
                0.,
                30.,
            ),
            (
                ArrangeAction::Align {
                    alignment: ops::Alignment::Top,
                    target: ArrangeTarget::Page,
                },
                100.,
                0.,
            ),
            (
                ArrangeAction::Distribute {
                    axis: ops::DistributeAxis::Horizontal,
                    basis: None,
                    target: ArrangeTarget::Selection,
                },
                125.,
                30.,
            ),
            (
                ArrangeAction::SetGap {
                    axis: ops::DistributeAxis::Horizontal,
                    gap: 20.,
                    target: None,
                },
                80.,
                30.,
            ),
            (
                ArrangeAction::SetCenter {
                    x: Some(200.),
                    y: None,
                    target: None,
                },
                170.,
                30.,
            ),
            (
                ArrangeAction::SetPosition {
                    x: None,
                    y: Some(75.),
                },
                100.,
                75.,
            ),
        ] {
            select(&mut state, &[5, 6, 7]);
            let depth = state.editor.as_ref().unwrap().history.depth();
            let scene = arrange(&mut state, action);
            assert_eq!(
                scene.items[6].ends,
                [Point::new(x, y), Point::new(x + 10., y)]
            );
            let c = connector_at(&state, 6);
            assert!(matches!(
                (c.start, c.end),
                (Endpoint::Free { .. }, Endpoint::Free { .. })
            ));
            assert_eq!(state.editor.as_ref().unwrap().history.depth(), depth + 1);
            handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(
                state.editor.as_ref().unwrap().doc.pages[0].elements,
                original
            );
        }
    }

    #[test]
    fn align_wire_respects_mixed_selection_and_protected_ends() {
        let mut state = state_with_rects(3);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(50., 30.),
                end: Point::new(60., 30.),
                connector: ConnectorKind::Straight,
                zoom: 1.,
            },
        )
        .unwrap();
        let left = || ArrangeAction::Align {
            alignment: ops::Alignment::Left,
            target: ArrangeTarget::Page,
        };
        let line = connector_at(&state, 3);
        assert!(matches!(
            (&line.start, &line.end),
            (Endpoint::Port { .. }, Endpoint::Port { .. })
        ));
        select(&mut state, &[2, 3]);
        let moved = arrange(&mut state, left());
        assert_eq!(moved.items[2].x, 0.);
        assert_eq!(connector_at(&state, 3), line);
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        base_mut(&mut page.elements[2]).locked = true;
        let depth = state.editor.as_ref().unwrap().history.depth();
        for action in [left(), ArrangeAction::nudge(10., 10.)] {
            select(&mut state, &[2, 3]);
            arrange(&mut state, action);
            assert_eq!(connector_at(&state, 3), line);
            assert_eq!(state.editor.as_ref().unwrap().history.depth(), depth);
        }
        select(&mut state, &[3]);
        let protection = |aspect, on| ArrangeAction::SetProtection {
            aspect,
            on: Some(on),
        };
        arrange(&mut state, protection(ProtectionAspect::Start, true));
        arrange(&mut state, protection(ProtectionAspect::End, true));
        let depth = state.editor.as_ref().unwrap().history.depth();
        arrange(&mut state, left());
        assert_eq!(state.editor.as_ref().unwrap().history.depth(), depth);
        arrange(&mut state, protection(ProtectionAspect::End, false));
        arrange(&mut state, left());
        let moved = connector_at(&state, 3);
        assert_eq!(moved.start, line.start);
        assert_eq!(
            moved.end,
            Endpoint::Free {
                point: Point::new(10., 30.)
            }
        );
    }

    #[test]
    fn nudging_a_connector_on_its_own_detaches_both_ends() {
        let mut state = state_with_rects(2);
        // 两个矩形 (10..50) 与 (60..100)：连接线两头钉在它们的边上
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(50.0, 30.0),
                end: Point::new(60.0, 30.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let connector = snapshot(&state)[2].id.clone();
        state.editor.as_mut().expect("编辑器").selection = vec![connector];
        let depth = state.editor.as_ref().expect("编辑器").history.depth();
        arrange(&mut state, ArrangeAction::nudge(10.0, 5.0));
        assert_eq!(
            state.editor.as_ref().expect("编辑器").history.depth(),
            depth + 1,
            "整条线微调记一步撤销"
        );
    }

    #[test]
    fn quick_add_keeps_the_new_shape_clear_of_the_button_when_zoomed_out() {
        let mut state = state_with_rects(1);
        let source = snapshot(&state)[0].id.clone();
        // 25%：右胶点在 x = 50，间距至少 40 屏幕像素 ÷ 0.25 = 160pt，新图形不会压在「+」上
        handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                branch: None,
                source,
                port: 1,
                shape: ShapeKind::RoundedRectangle,
                zoom: 0.25,
                force_new: None,
                free_end: None,
            },
        )
        .expect("快速添加");
        assert!(
            snapshot(&state)[1].x >= 50.0 + 160.0 - 1e-9,
            "{}",
            snapshot(&state)[1].x
        );
    }

    /// 把页面上的第一个矩形换成 `shape`（可带镜像标记），返回它的 id。
    fn turn_first_into(
        state: &mut EngineState,
        shape: ShapeKind,
        flip_h: bool,
        flip_v: bool,
    ) -> String {
        let page = &mut state.editor.as_mut().expect("编辑器").doc.pages[0];
        let Element::Shape(element) = &mut page.elements[0] else {
            panic!("应是图形");
        };
        element.shape = shape;
        element.base.flip_h = flip_h;
        element.base.flip_v = flip_v;
        element.base.id.clone()
    }

    /// 快速添加后页面上那条连接线的（起点, 终点）与解析出来的起点坐标。
    fn quick_add_line(state: &EngineState, toward: Point) -> (Endpoint, Endpoint, Point) {
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let Element::Connector(line) = &page.elements[2] else {
            panic!("应是连接线");
        };
        let start =
            ports::resolve_endpoint(&page.elements, &line.start, toward).expect("起点钉在来源上");
        (line.start.clone(), line.end.clone(), start)
    }

    #[test]
    fn quick_add_on_a_flipped_shape_follows_the_side_that_was_clicked() {
        let mut state = state_with_rects(1);
        // 右箭头水平翻转：尖角朝左，箭杆尾部在右边。点右边那个「+」
        let source = turn_first_into(&mut state, ShapeKind::ArrowRight, true, false);
        handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                branch: None,
                source,
                port: 1,
                shape: ShapeKind::Rectangle,
                zoom: 1.0,
                force_new: None,
                free_end: None,
            },
        )
        .expect("快速添加");
        let items = snapshot(&state);
        // 新图形贴在翻转之后右边（箭杆尾部）的外侧
        assert_eq!(
            (items[1].x, items[1].y, items[1].width, items[1].height),
            (90.0, 10.0, 40.0, 40.0)
        );
        // 连接线从朝右的那个端口出来——没翻转时的左胶点（3 号）翻到了右边，
        // 不是镜像之前右边的尖角（旧实现不认镜像，线从左边的尖角横穿箭头过去）
        let (start, end, glue) = quick_add_line(&state, Point::new(200.0, 30.0));
        assert!(matches!(
            (&start, &end),
            (
                Endpoint::Port {
                    port: PortRef::Index { index: 3 },
                    ..
                },
                Endpoint::Port {
                    port: PortRef::Index { index: 3 },
                    ..
                }
            )
        ));
        assert!(
            (glue.x - 50.0).abs() < 1e-6 && (glue.y - 30.0).abs() < 1e-6,
            "{glue:?}"
        );
    }

    #[test]
    fn quick_add_below_a_vertically_flipped_arrow_starts_at_its_tail() {
        let mut state = state_with_rects(1);
        // 下箭头上下翻转：尖角朝上，箭杆尾部在下面。点下面那个「+」
        let source = turn_first_into(&mut state, ShapeKind::ArrowDown, false, true);
        handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                branch: None,
                source,
                port: 2,
                shape: ShapeKind::Rectangle,
                zoom: 1.0,
                force_new: None,
                free_end: None,
            },
        )
        .expect("快速添加");
        let items = snapshot(&state);
        assert_eq!(
            (items[1].x, items[1].y, items[1].width, items[1].height),
            (10.0, 90.0, 40.0, 40.0)
        );
        // 朝下的是没翻转时的上胶点（0 号）；新图形用它自己的上边接回来
        let (start, end, glue) = quick_add_line(&state, Point::new(30.0, 200.0));
        assert!(matches!(
            (&start, &end),
            (
                Endpoint::Port {
                    port: PortRef::Index { index: 0 },
                    ..
                },
                Endpoint::Port {
                    port: PortRef::Index { index: 0 },
                    ..
                }
            )
        ));
        assert!(
            (glue.x - 30.0).abs() < 1e-6 && (glue.y - 50.0).abs() < 1e-6,
            "{glue:?}"
        );
    }

    #[test]
    fn quick_add_on_a_symbol_with_declared_ports_uses_the_declared_port() {
        // 声明顺序是 E、S、W、N 的卡片：朝右的是 0 号声明点。按「四边中点」的 1 号去找就落到了下边
        const PACK: &str = r#"{"schema":2,"source":{"id":"quick_add_ports","name":"q.xml","license":"Apache-2.0"},
            "stencils":[{"id":"card","name":"Card","width":40,"height":40,"aspect":"variable",
                         "outline":"M0 0 H1 V1 H0 Z","details":"","filled":true,
                         "connections":[{"x":1,"y":0.5,"perimeter":false,"name":"E"},
                                        {"x":0.5,"y":1,"perimeter":false,"name":"S"},
                                        {"x":0,"y":0.5,"perimeter":false,"name":"W"},
                                        {"x":0.5,"y":0,"perimeter":false,"name":"N"}]}]}"#;
        stencil::register(stencil::StencilPack::parse(PACK).expect("合法的包")).expect("装载");
        let mut state = state_with_rects(1);
        let source = turn_first_into(&mut state, ShapeKind::Rectangle, false, false);
        let page = &mut state.editor.as_mut().expect("编辑器").doc.pages[0];
        if let Element::Shape(shape) = &mut page.elements[0] {
            shape.stencil = Some("quick_add_ports/card".to_string());
        }
        handle_connected_shape_insert(
            &mut state,
            ConnectedInsertRequest {
                branch: None,
                source,
                port: 1,
                shape: ShapeKind::Rectangle,
                zoom: 1.0,
                force_new: None,
                free_end: None,
            },
        )
        .expect("快速添加");
        let items = snapshot(&state);
        assert_eq!(
            (items[1].x, items[1].y, items[1].width, items[1].height),
            (90.0, 10.0, 40.0, 40.0)
        );
        // 来源用 0 号声明点（右边），新图形是内置矩形、用左边的 3 号接回来
        let (start, end, glue) = quick_add_line(&state, Point::new(200.0, 30.0));
        assert!(matches!(
            (&start, &end),
            (
                Endpoint::Port {
                    port: PortRef::Index { index: 0 },
                    ..
                },
                Endpoint::Port {
                    port: PortRef::Index { index: 3 },
                    ..
                }
            )
        ));
        assert!(
            (glue.x - 50.0).abs() < 1e-6 && (glue.y - 30.0).abs() < 1e-6,
            "{glue:?}"
        );
    }

    // ---- 可用条件与新增的排列动作（参照物、分布基准、尺寸 / 位置 / 旋转 / 调整为一样） ----

    /// 在页面上插入一个任意尺寸的矩形（插到页尾，并选中它）。
    fn add_rect(state: &mut EngineState, x: f64, y: f64, width: f64, height: f64) -> String {
        let scene = handle_element_insert(
            state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x,
                y,
                width,
                height,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入");
        scene.items.last().expect("新图形").id.clone()
    }

    /// 当前页元素的 id（页面顺序）。
    fn ids(state: &EngineState) -> Vec<String> {
        snapshot(state).into_iter().map(|base| base.id).collect()
    }

    fn can_undo(state: &EngineState) -> bool {
        state.editor.as_ref().expect("编辑器").history.can_undo()
    }

    fn try_arrange(state: &mut EngineState, action: ArrangeAction) -> AppResult<SceneDto> {
        handle_arrange(
            state,
            ArrangeRequest {
                transform_target: None,
                action,
                zoom: 1.0,
            },
        )
    }

    #[test]
    fn aligning_only_locked_elements_is_a_no_op_not_an_error() {
        // A-04：明明选着东西，不该弹「至少选中一个元素」
        let mut state = state_with_rects(3);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Lock);
        let before = snapshot(&state);
        let undo_before = can_undo(&state);
        for alignment in [
            ops::Alignment::Left,
            ops::Alignment::Center,
            ops::Alignment::Right,
            ops::Alignment::Top,
            ops::Alignment::Middle,
            ops::Alignment::Bottom,
        ] {
            for target in [ArrangeTarget::Selection, ArrangeTarget::Page] {
                let scene = try_arrange(&mut state, ArrangeAction::Align { alignment, target })
                    .expect("只选了锁定元素时对齐不报错");
                assert!(scene.selection.is_some(), "选择集保留");
            }
        }
        assert_eq!(snapshot(&state), before, "文档不变");
        assert_eq!(can_undo(&state), undo_before, "不入撤销栈");
    }

    #[test]
    fn locked_elements_keep_their_level_and_hold_their_group_together() {
        // A-14：锁定的元素不随层级调整；组里有锁定的成员就整组不解散
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 2]);
        arrange(&mut state, ArrangeAction::Group);
        // 组之上再放一个图形：组要是能动，「置于顶层」就会排到它上面
        let top = add_rect(&mut state, 300.0, 300.0, 40.0, 40.0);
        // 组里的一个成员是锁定的（界面上锁定总是整组一起，这种半锁的组来自旧文档或程序写入）
        {
            let page = &mut state.editor.as_mut().expect("编辑器").doc.pages[0];
            let Element::Shape(locked) = &mut page.elements[1] else {
                panic!("应是图形");
            };
            locked.base.locked = true;
        }
        let before = ids(&state);
        assert_eq!(*before.last().expect("最上面"), top);
        select(&mut state, &[2]);
        // （程序设的选择集只含一个成员：命令层自己扩成整组）
        let scene = arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToFront,
            },
        );
        assert!(scene.selection.is_some());
        assert_eq!(ids(&state), before, "组里有锁定的成员：整组不动");
        for order in [Reorder::ToBack, Reorder::Forward, Reorder::Backward] {
            arrange(&mut state, ArrangeAction::Reorder { order });
            assert_eq!(ids(&state), before, "{order:?} 整组不动");
        }
        // 没锁定的元素照常调层级
        select(&mut state, &[0]);
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToFront,
            },
        );
        let after = ids(&state);
        assert_eq!(
            *after.last().expect("最上面"),
            before[0],
            "没锁定的元素照常置顶"
        );

        // 取消组合：任一成员锁定则整组不动、不报错、不入撤销栈（页面上现在是 [e0][e2][top][e1]，
        // 下标 0、1 是组里的两个成员）
        let group = snapshot(&state)[1].group_id.clone().expect("成组");
        let undo_before = can_undo(&state);
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Ungroup);
        assert_eq!(
            snapshot(&state)[0].group_id,
            Some(group.clone()),
            "整组不动"
        );
        assert_eq!(snapshot(&state)[1].group_id, Some(group), "整组不动");
        assert_eq!(can_undo(&state), undo_before);

        // 解锁之后就能解组
        arrange(&mut state, ArrangeAction::Unlock);
        arrange(&mut state, ArrangeAction::Ungroup);
        assert!(
            snapshot(&state).iter().all(|base| base.group_id.is_none()),
            "解锁后整组解散"
        );
    }

    #[test]
    fn locking_keeps_the_selection_so_it_can_be_unlocked_right_away() {
        let mut state = state_with_rects(2);
        select(&mut state, &[1]);
        let scene = arrange(&mut state, ArrangeAction::Lock);
        let selected = scene.selection.expect("锁定后选择集保留").ids;
        assert_eq!(selected.len(), 1);
        assert!(
            scene.items.iter().any(|item| item.locked),
            "渲染项带出锁定状态"
        );
        // 锁定后翻转不动它
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        assert!(!snapshot(&state)[1].flip_h);
        // 选择集还在：直接解除锁定
        arrange(&mut state, ArrangeAction::Unlock);
        assert!(!snapshot(&state)[1].locked);
    }

    #[test]
    fn replace_shape_refuses_groups_connectors_and_text_boxes() {
        // R-01：组合不能整体换形状
        let mut state = state_with_rects(2);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        let before = snapshot(&state);
        select(&mut state, &[0]);
        let err = try_arrange(
            &mut state,
            ArrangeAction::ReplaceShape {
                shape: ShapeKind::Ellipse,
                stencil: None,
            },
        )
        .expect_err("组合不能替换");
        assert_eq!(err.code(), "invalid_input");
        assert_eq!(snapshot(&state), before);

        // 只选连接线 / 只选文本框：没有可换的东西
        let mut state = state_with_rects(1);
        crate::commands::arrange::handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(200.0, 200.0),
                end: Point::new(300.0, 260.0),
                connector: crate::engine::model::ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let err = try_arrange(
            &mut state,
            ArrangeAction::ReplaceShape {
                shape: ShapeKind::Ellipse,
                stencil: None,
            },
        )
        .expect_err("连接线不能替换");
        assert_eq!(err.code(), "invalid_input");
        crate::commands::edit::handle_text_insert(
            &mut state,
            crate::engine::dto::TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 200.0,
                y: 300.0,
                width: 120.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框");
        let err = try_arrange(
            &mut state,
            ArrangeAction::ReplaceShape {
                shape: ShapeKind::Ellipse,
                stencil: None,
            },
        )
        .expect_err("文本框不能替换");
        assert_eq!(err.code(), "invalid_input");

        // 单个图形照常可换（并带上符号包符号的校验）
        let mut state = state_with_rects(1);
        arrange(
            &mut state,
            ArrangeAction::ReplaceShape {
                shape: ShapeKind::Ellipse,
                stencil: None,
            },
        );
        let Element::Shape(shape) =
            &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[0]
        else {
            panic!("应是图形");
        };
        assert_eq!(shape.shape, ShapeKind::Ellipse);
    }

    #[test]
    fn page_margins_limit_each_axis_and_do_not_move_oversize_units() {
        let mut state = state_with_rects(3);
        select_all(&mut state);
        let page = active_page(state.editor.as_ref().unwrap()).unwrap();
        let size = page.size;
        let target = ArrangeTarget::PageMarginsMm {
            left: (size.width - 30.) * 25.4 / 72.,
            right: 0.,
            top: 12.,
            bottom: 8.,
        };
        let depth = history_depth(&state);
        for action in [
            ArrangeAction::Align {
                alignment: ops::Alignment::Left,
                target,
            },
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
                basis: None,
                target,
            },
        ] {
            arrange(&mut state, action);
            assert_eq!(xs(&state), [10., 60., 110.]);
            assert_eq!(history_depth(&state), depth);
        }
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Top,
                target,
            },
        );
        assert!(ys(&state)
            .iter()
            .all(|y| (y - 12. * 72. / 25.4).abs() < 1e-8));
        assert_eq!(
            active_page(state.editor.as_ref().unwrap()).unwrap().size,
            size
        );
        assert_eq!(history_depth(&state), depth + 1);
    }

    #[test]
    fn page_distribution_keeps_a_wide_middle_shape_inside_the_frame() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        add_rect(&mut state, 10., 10., 40., 40.);
        add_rect(&mut state, 70., 70., 170., 40.);
        add_rect(&mut state, 270., 130., 40., 40.);
        select_all(&mut state);
        let width = active_page(state.editor.as_ref().unwrap())
            .unwrap()
            .size
            .width;
        let target = ArrangeTarget::PageMarginsMm {
            left: 20. * 25.4 / 72.,
            right: (width - 220.) * 25.4 / 72.,
            top: 0.,
            bottom: 0.,
        };
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
                basis: Some(DistributeBasis::Start),
                target,
            },
        );
        let x = xs(&state);
        assert!((x[0] - 20.).abs() < 1e-8);
        assert!(x[1] + 170. <= 220. + 1e-8);
        assert!((2. * x[1] - x[0] - x[2]).abs() < 1e-8);
    }

    #[test]
    fn align_to_page_works_with_a_single_element_and_is_undoable() {
        // 页面 842×595，唯一的元素 40×40 @(10, 10)
        let mut state = state_with_rects(1);
        let page_w = state.editor.as_ref().expect("编辑器").doc.pages[0]
            .size
            .width;
        let page_h = state.editor.as_ref().expect("编辑器").doc.pages[0]
            .size
            .height;
        let centered = |size: f64, page: f64| (page - size) / 2.0;
        for (alignment, x, y) in [
            (ops::Alignment::Left, 0.0, 10.0),
            (ops::Alignment::Center, centered(40.0, page_w), 10.0),
            (ops::Alignment::Right, page_w - 40.0, 10.0),
            // 后三项只动纵向：横向停在上一步的右对齐
            (ops::Alignment::Top, page_w - 40.0, 0.0),
            (
                ops::Alignment::Middle,
                page_w - 40.0,
                centered(40.0, page_h),
            ),
            (ops::Alignment::Bottom, page_w - 40.0, page_h - 40.0),
        ] {
            select(&mut state, &[0]);
            arrange(
                &mut state,
                ArrangeAction::Align {
                    alignment,
                    target: ArrangeTarget::Page,
                },
            );
            assert_xy(&snapshot(&state)[0], x, y);
        }
        // 相对选区：单选时没有可对的，不动
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Left,
                target: ArrangeTarget::Selection,
            },
        );
        assert_xy(&snapshot(&state)[0], page_w - 40.0, page_h - 40.0);
        // 撤销一步回到上一次「垂直居中」
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_xy(&snapshot(&state)[0], page_w - 40.0, centered(40.0, page_h));
        // 空选区上不报错
        select(&mut state, &[]);
        try_arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: ops::Alignment::Left,
                target: ArrangeTarget::Page,
            },
        )
        .expect("空选区不报错");
    }

    #[test]
    fn distributing_by_edge_agrees_with_equal_gaps_when_widths_are_equal() {
        let mut state = state_with_rects(3);
        for basis in [
            None,
            Some(DistributeBasis::Start),
            Some(DistributeBasis::Center),
            Some(DistributeBasis::End),
        ] {
            // 每次都先把中间那个挪歪（上一次分布已经把它放回原处）
            select(&mut state, &[1]);
            arrange(&mut state, ArrangeAction::nudge(8.0, 0.0));
            select(&mut state, &[0, 1, 2]);
            arrange(
                &mut state,
                ArrangeAction::Distribute {
                    axis: ops::DistributeAxis::Horizontal,
                    basis,
                    target: ArrangeTarget::Selection,
                },
            );
            assert_xy(&snapshot(&state)[1], 60.0, 10.0);
        }
    }

    #[test]
    fn distributing_by_edge_uses_the_chosen_edge_when_widths_differ() {
        // e0：40 宽 @10；e1：20 宽 @100；e2：60 宽 @200
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        add_rect(&mut state, 10.0, 50.0, 40.0, 40.0);
        add_rect(&mut state, 100.0, 50.0, 20.0, 40.0);
        add_rect(&mut state, 200.0, 50.0, 60.0, 40.0);
        let spread = |state: &mut EngineState, basis: Option<DistributeBasis>| {
            select(state, &[0, 1, 2]);
            arrange(
                state,
                ArrangeAction::Distribute {
                    axis: ops::DistributeAxis::Horizontal,
                    basis,
                    target: ArrangeTarget::Selection,
                },
            );
            snapshot(state)[1].x
        };
        // 左边线等距：10、105、200
        assert_eq!(spread(&mut state, Some(DistributeBasis::Start)), 105.0);
        // 右边线等距：50、155、260 → 155 − 20
        assert_eq!(spread(&mut state, Some(DistributeBasis::End)), 135.0);
        // 中线等距：30、130、230 → 130 − 10
        assert_eq!(spread(&mut state, Some(DistributeBasis::Center)), 120.0);
        // 等间隙（省略基准）：(250 − 120) / 2 = 65 → 10 + 40 + 65
        assert_eq!(spread(&mut state, None), 115.0);
        // 纵向同理：同高时按底边等距也是不动
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Vertical,
                basis: Some(DistributeBasis::End),
                target: ArrangeTarget::Selection,
            },
        );
        assert_xy(&snapshot(&state)[1], 115.0, 50.0);
    }

    #[test]
    fn distributing_across_the_page_spreads_units_between_the_page_edges() {
        let mut state = state_with_rects(3);
        let page_w = state.editor.as_ref().expect("编辑器").doc.pages[0]
            .size
            .width;
        select(&mut state, &[0, 1, 2]);
        arrange(
            &mut state,
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
                basis: None,
                target: ArrangeTarget::Page,
            },
        );
        // 间隙 = (842 − 120) / 2 = 361：0、401、802
        let xs: Vec<f64> = snapshot(&state).iter().map(|base| base.x).collect();
        assert!(
            (xs[0] - 0.0).abs() < 1e-9
                && (xs[1] - (page_w - 40.0) / 2.0).abs() < 1e-9
                && (xs[2] - (page_w - 40.0)).abs() < 1e-9,
            "{xs:?}"
        );
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(snapshot(&state)[1].x, 60.0, "撤销回到原处");
    }

    #[test]
    fn position_fields_use_each_writable_axis_without_repeated_drift() {
        let mut state = state_with_rects(2);
        let elements = &mut state.editor.as_mut().unwrap().doc.pages[0].elements;
        base_mut(&mut elements[0]).protection.x = true;
        base_mut(&mut elements[1]).protection.y = true;
        base_mut(&mut elements[1]).y = 150.;
        select(&mut state, &[1, 0]);
        let original = snapshot(&state);
        let set = ArrangeAction::SetCenter {
            x: Some(230.),
            y: Some(180.),
            target: None,
        };
        let moved = arrange(&mut state, set.clone());
        assert_xy(&snapshot(&state)[0], 10., 160.);
        assert_xy(&snapshot(&state)[1], 210., 150.);
        let selection = moved.selection.unwrap();
        assert_eq!(selection.arrange_reference, Some(original[0].id.clone()));
        assert_eq!(selection.arrange_center, Some(Point::new(230., 180.)));
        let repeated = arrange(&mut state, set);
        assert_eq!(repeated.items, moved.items);
        assert_eq!(repeated.history, moved.history);
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(
            undo.selection.unwrap().arrange_center,
            Some(Point::new(80., 30.))
        );
        assert_eq!(snapshot(&state), original);
        let redo = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(redo.items, moved.items);
    }

    #[test]
    fn position_fields_exclude_a_protected_group_only_on_its_locked_axis() {
        let mut state = state_with_rects(3);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        base_mut(&mut state.editor.as_mut().unwrap().doc.pages[0].elements[0])
            .protection
            .x = true;
        select(&mut state, &[0, 1, 2]);
        let moved = arrange(
            &mut state,
            ArrangeAction::SetCenter {
                x: Some(230.),
                y: Some(180.),
                target: None,
            },
        );
        assert_eq!(xs(&state), [10., 60., 210.]);
        assert!(moved.items.iter().all(|item| item.y == 160.));
        assert_eq!(
            moved.selection.unwrap().arrange_center,
            Some(Point::new(230., 180.))
        );
    }

    #[test]
    fn fixed_page_size_moves_only_overflowing_units_and_skips_impossible_changes() {
        let mut state = state_with_rects(0);
        page(&mut state, PageAction::SetAutoExpand { enabled: false });
        for x in [6., 360., 756.] {
            add_rect(&mut state, x, 200., 80., 54.);
        }
        select(&mut state, &[0, 1, 2]);
        let before = snapshot(&state);
        let size = |w| ArrangeAction::SetSize {
            width: Some(w),
            height: None,
            keep_ratio: Some(false),
        };
        let depth = history_depth(&state);
        arrange(&mut state, size(152.));
        let after = snapshot(&state);
        assert_xy(&after[0], 0., 200.);
        assert_xy(&after[1], 324., 200.);
        assert_xy(&after[2], 690., 200.);
        assert!(after.iter().all(|b| b.width == 152. && b.height == 54.));
        assert_eq!(history_depth(&state), depth + 1);
        arrange(&mut state, size(900.));
        assert_eq!(history_depth(&state), depth + 1);
        assert_eq!(snapshot(&state), after);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(snapshot(&state), before);
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(snapshot(&state), after);
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        base_mut(&mut page.elements[0]).protection.x = true;
        arrange(&mut state, size(200.));
        assert_eq!(snapshot(&state)[0].width, 152.);
        assert_eq!(snapshot(&state)[1].width, 200.);
        assert_xy(&snapshot(&state)[2], 642., 200.);
    }

    #[test]
    fn toolbar_manual_self_loop_uses_final_node_frame_and_undo_kind() {
        let mut state = state_with_rects(0);
        page(&mut state, PageAction::SetAutoExpand { enabled: false });
        let id = add_rect(&mut state, 100., 200., 80., 40.);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(180., 220.),
                end: Point::new(140., 200.),
                connector: ConnectorKind::Orthogonal,
                zoom: 1.,
            },
        )
        .unwrap();
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        let Element::Connector(c) = &mut page.elements[1] else {
            panic!()
        };
        c.waypoints.push(Point::new(210., 170.));
        let original = page.elements.clone();
        select(&mut state, &[0]);
        let width = |w| ArrangeAction::SetSize {
            width: Some(w),
            height: None,
            keep_ratio: Some(false),
        };
        for (action, expected, kind) in [
            (width(160.), Point::new(280., 170.), HistoryKind::Resize),
            // 加宽后中心被校正到 x=160，不能按校正前的中心映射。
            (width(320.), Point::new(440., 170.), HistoryKind::Resize),
            (
                ArrangeAction::Flip { horizontal: true },
                Point::new(70., 170.),
                HistoryKind::ArrangeFlip,
            ),
            (
                ArrangeAction::Flip { horizontal: false },
                Point::new(210., 270.),
                HistoryKind::ArrangeFlip,
            ),
            (
                ArrangeAction::SetRotation { degrees: 90. },
                Point::new(190., 290.),
                HistoryKind::Rotate,
            ),
        ] {
            let result = arrange(&mut state, action);
            assert_eq!(result.history.unwrap().undo[0].kind, kind);
            assert!(connector_at(&state, 1).waypoints[0].dist(expected) < 1e-7);
            let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(undo.selection.unwrap().ids, std::slice::from_ref(&id));
            assert_eq!(
                state.editor.as_ref().unwrap().doc.pages[0].elements,
                original
            );
            let redo = handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(redo.selection.unwrap().ids, std::slice::from_ref(&id));
            assert_eq!(result.items, redo.items);
            handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        }
        let depth = history_depth(&state);
        arrange(&mut state, width(920.));
        assert_eq!(history_depth(&state), depth);
        assert_eq!(
            state.editor.as_ref().unwrap().doc.pages[0].elements,
            original
        );
    }

    #[test]
    fn align_manual_route_only_follows_equal_unlocked_translations() {
        for (second, locked, expected_x) in
            [(100., false, 491.), (200., false, 210.), (100., true, 210.)]
        {
            let mut state = state_with_rects(0);
            let a = add_rect(&mut state, 100., 200., 80., 40.);
            let b = add_rect(&mut state, second, 400., 80., 40.);
            handle_connector_insert(
                &mut state,
                ConnectorInsertRequest {
                    start: Point::new(140., 240.),
                    end: Point::new(second + 40., 400.),
                    connector: ConnectorKind::Orthogonal,
                    zoom: 1.,
                },
            )
            .unwrap();
            let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
            let Element::Connector(c) = &mut page.elements[2] else {
                panic!()
            };
            c.waypoints.push(Point::new(210., 330.));
            c.base.locked = locked;
            let original = page.elements.clone();
            select(&mut state, &[1, 0]);
            let result = arrange(
                &mut state,
                ArrangeAction::Align {
                    alignment: ops::Alignment::Center,
                    target: ArrangeTarget::Page,
                },
            );
            let selection = result.selection.unwrap();
            assert_eq!(selection.arrange_reference.as_ref(), Some(&a));
            assert_eq!(selection.ids, [a.clone(), b.clone()]);
            assert_eq!(
                connector_at(&state, 2).waypoints,
                [Point::new(expected_x, 330.)]
            );
            handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
            assert_eq!(state.editor.as_ref().unwrap().selection, [b, a]);
            assert_eq!(
                state.editor.as_ref().unwrap().doc.pages[0].elements,
                original
            );
        }
    }

    #[test]
    fn fixed_page_rotation_preserves_the_group_and_manual_wire() {
        let mut state = state_with_rects(0);
        page(&mut state, PageAction::SetAutoExpand { enabled: false });
        add_rect(&mut state, 100., 10., 40., 40.);
        add_rect(&mut state, 300., 10., 40., 40.);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(140., 30.),
                end: Point::new(300., 30.),
                connector: ConnectorKind::Orthogonal,
                zoom: 1.,
            },
        )
        .unwrap();
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        let Element::Connector(c) = &mut page.elements[2] else {
            panic!()
        };
        c.waypoints.push(Point::new(220., 40.));
        let before = page.elements.clone();
        select(&mut state, &[0, 1, 2]);
        let scene = arrange(&mut state, ArrangeAction::Rotate { degrees: 90. });
        let after = snapshot(&state);
        assert_xy(&after[0], 200., 0.);
        assert_xy(&after[1], 200., 200.);
        assert!(connector_at(&state, 2).waypoints[0].dist(Point::new(210., 120.)) < 1e-6);
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.selection.unwrap().ids, scene.selection.unwrap().ids);
        assert_eq!(state.editor.as_ref().unwrap().doc.pages[0].elements, before);
    }

    #[test]
    fn toolbar_size_respects_margins_legacy_overflow_and_auto_expansion() {
        let mut state = state_with_rects(0);
        add_rect(&mut state, 38., 100., 44., 126.);
        let request = ArrangeRequest {
            action: ArrangeAction::SetRotation { degrees: 90. },
            zoom: 1.,
            transform_target: Some(ArrangeTarget::PageMarginsMm {
                left: 12.7,
                top: 10.,
                right: 10.,
                bottom: 10.,
            }),
        };
        let scene = handle_arrange(&mut state, request.clone()).unwrap();
        assert!((scene.selection.unwrap().geometry.bounds.min_x - 36.).abs() < 1e-6);
        assert_eq!(scene.page.width, 842.);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
        base_mut(&mut page.elements[0]).x = 18.;
        let scene = handle_arrange(&mut state, request).unwrap();
        assert!((scene.selection.unwrap().geometry.bounds.min_x - 18.).abs() < 1e-6);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        let original = snapshot(&state);
        let scene = arrange(&mut state, ArrangeAction::SetRotation { degrees: 90. });
        assert!(scene.page.width > 842.);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(snapshot(&state), original);
    }

    #[test]
    fn fixed_page_matching_width_leaves_the_reference_in_place() {
        let mut state = state_with_rects(0);
        page(&mut state, PageAction::SetAutoExpand { enabled: false });
        add_rect(&mut state, 770., 95., 68., 50.);
        add_rect(&mut state, 130., 100., 180., 50.);
        select(&mut state, &[0, 1]);
        let before = snapshot(&state);
        arrange(
            &mut state,
            ArrangeAction::MakeSame {
                what: SameWhat::Width,
            },
        );
        let after = snapshot(&state);
        assert_xy(&after[0], 662., 95.);
        assert_eq!(after[0].width, 180.);
        assert_eq!(after[1], before[1]);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(snapshot(&state), before);
    }

    #[test]
    fn toolbar_size_respects_center_ratio_and_the_actual_movable_selection() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        add_rect(&mut state, 120., 80., 80., 40.);
        add_rect(&mut state, 380., 120., 80., 20.);
        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Lock);
        select(&mut state, &[0, 1]);
        let moved = arrange(
            &mut state,
            ArrangeAction::SetCenter {
                target: None,
                x: Some(350.),
                y: None,
            },
        );
        assert_eq!(
            moved.selection.unwrap().arrange_center,
            Some(Point::new(350., 130.))
        );
        assert_xy(&snapshot(&state)[0], 120., 80.);
        assert_xy(&snapshot(&state)[1], 310., 120.);
        for (width, height, linked, expected) in [
            (Some(120.), None, false, (120., 20.)),
            (None, Some(60.), false, (120., 60.)),
            (Some(80.), None, true, (80., 40.)),
            (None, Some(30.), true, (60., 30.)),
        ] {
            arrange(
                &mut state,
                ArrangeAction::SetSize {
                    width,
                    height,
                    keep_ratio: Some(linked),
                },
            );
            let b = &snapshot(&state)[1];
            assert_eq!((b.width, b.height), expected);
            assert_eq!(element_center(b), Point::new(350., 130.));
        }
        let restored = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(restored.selection.unwrap().ids.len(), 2);
    }

    #[test]
    fn match_height_honors_proportions_and_keeps_the_reference_on_undo() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        add_rect(&mut state, 120., 80., 80., 40.);
        add_rect(&mut state, 380., 120., 80., 20.);
        base_mut(&mut state.editor.as_mut().unwrap().doc.pages[0].elements[0])
            .protection
            .aspect = true;
        select(&mut state, &[0, 1]);
        let matched = arrange(
            &mut state,
            ArrangeAction::MakeSame {
                what: SameWhat::Height,
            },
        );
        assert_eq!(
            (matched.items[0].width, matched.items[0].height),
            (40., 20.)
        );
        assert_eq!(matched.items[1].width, 80.);
        let restored = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(
            restored.selection.unwrap().ids,
            matched.selection.unwrap().ids
        );
        assert_eq!(restored.items[0].height, 40.);
    }

    #[test]
    fn set_size_with_one_dimension_keeps_each_elements_ratio() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        add_rect(&mut state, 10.0, 10.0, 40.0, 40.0);
        add_rect(&mut state, 200.0, 10.0, 80.0, 20.0);
        let sizes = |state: &EngineState| {
            snapshot(state)
                .iter()
                .map(|base| (base.width, base.height))
                .collect::<Vec<_>>()
        };
        select(&mut state, &[0, 1]);
        // 只给宽：高度按各自的比例算
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: Some(100.0),
                height: None,
                keep_ratio: None,
            },
        );
        assert_eq!(sizes(&state), [(100.0, 100.0), (100.0, 25.0)]);
        // 只给高：宽度按各自的比例算
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: None,
                height: Some(50.0),
                keep_ratio: None,
            },
        );
        assert_eq!(sizes(&state), [(50.0, 50.0), (200.0, 50.0)]);
        // 锁定纵横比：以宽为基准，高度按各自比例算（给的高度不用）
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: Some(40.0),
                height: Some(999.0),
                keep_ratio: Some(true),
            },
        );
        assert_eq!(sizes(&state), [(40.0, 40.0), (40.0, 10.0)]);
        // 两个都给、不锁比例：各用各的
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: Some(30.0),
                height: Some(30.0),
                keep_ratio: Some(false),
            },
        );
        assert_eq!(sizes(&state), [(30.0, 30.0), (30.0, 30.0)]);
        // 至少 1pt
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: Some(0.0),
                height: None,
                keep_ratio: None,
            },
        );
        assert_eq!(sizes(&state), [(1.0, 1.0), (1.0, 1.0)]);
        // 两个都不给：空变更，不入撤销栈
        let undo_before = can_undo(&state);
        let before = snapshot(&state);
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: None,
                height: None,
                keep_ratio: Some(true),
            },
        );
        assert_eq!(snapshot(&state), before);
        assert_eq!(can_undo(&state), undo_before);
        // 撤销
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(sizes(&state), [(30.0, 30.0), (30.0, 30.0)]);
    }

    #[test]
    fn old_arrange_requests_still_parse() {
        let parse =
            |json: serde_json::Value| serde_json::from_value::<ArrangeAction>(json).expect("解析");
        assert_eq!(
            parse(serde_json::json!({ "kind": "set_size", "width": 100.0, "height": 50.0 })),
            ArrangeAction::SetSize {
                width: Some(100.0),
                height: Some(50.0),
                keep_ratio: None
            }
        );
        assert_eq!(
            parse(serde_json::json!({ "kind": "align", "alignment": "left" })),
            ArrangeAction::Align {
                alignment: ops::Alignment::Left,
                target: ArrangeTarget::Selection
            }
        );
        assert_eq!(
            parse(serde_json::json!({ "kind": "distribute", "axis": "horizontal" })),
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Horizontal,
                basis: None,
                target: ArrangeTarget::Selection
            }
        );
        assert_eq!(
            parse(serde_json::json!({ "kind": "align", "alignment": "center", "target": "page" })),
            ArrangeAction::Align {
                alignment: ops::Alignment::Center,
                target: ArrangeTarget::Page
            }
        );
        assert_eq!(
            parse(serde_json::json!({
                "kind": "distribute", "axis": "vertical", "basis": "end", "target": "page"
            })),
            ArrangeAction::Distribute {
                axis: ops::DistributeAxis::Vertical,
                basis: Some(DistributeBasis::End),
                target: ArrangeTarget::Page
            }
        );
    }

    #[test]
    fn set_position_puts_the_selection_corner_on_the_page_point_and_is_undoable() {
        let mut state = state_with_rects(2);
        // 选区包围盒 (10, 10)–(100, 50)：e0 @10、e1 @60
        select(&mut state, &[0, 1]);
        arrange(
            &mut state,
            ArrangeAction::SetPosition {
                x: Some(100.0),
                y: Some(200.0),
            },
        );
        assert_xy(&snapshot(&state)[0], 100.0, 200.0);
        assert_xy(&snapshot(&state)[1], 150.0, 200.0);
        // 只给 x：y 不动
        arrange(
            &mut state,
            ArrangeAction::SetPosition {
                x: Some(0.0),
                y: None,
            },
        );
        assert_xy(&snapshot(&state)[0], 0.0, 200.0);
        assert_xy(&snapshot(&state)[1], 50.0, 200.0);
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_xy(&snapshot(&state)[0], 100.0, 200.0);
        // 锁定的不动；只选锁定元素是空变更
        select(&mut state, &[0]);
        arrange(&mut state, ArrangeAction::Lock);
        let before = snapshot(&state);
        let undo_before = can_undo(&state);
        try_arrange(
            &mut state,
            ArrangeAction::SetPosition {
                x: Some(500.0),
                y: Some(500.0),
            },
        )
        .expect("只选了锁定元素不报错");
        assert_eq!(snapshot(&state), before);
        assert_eq!(can_undo(&state), undo_before);
        // 不是数字的位置是输入错误
        assert_eq!(
            try_arrange(
                &mut state,
                ArrangeAction::SetPosition {
                    x: Some(f64::NAN),
                    y: None
                }
            )
            .expect_err("NaN")
            .code(),
            "invalid_input"
        );
    }

    #[test]
    fn set_rotation_turns_each_element_around_its_own_center() {
        let mut state = state_with_rects(2);
        let before = snapshot(&state);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::SetRotation { degrees: 90.0 });
        let rotated = snapshot(&state);
        assert_eq!((rotated[0].rotation, rotated[1].rotation), (90.0, 90.0));
        assert_xy(&rotated[0], before[0].x, before[0].y);
        arrange(&mut state, ArrangeAction::SetRotation { degrees: -90.0 });
        assert_eq!(snapshot(&state)[0].rotation, 270.0, "角度归一到 [0, 360)");
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(snapshot(&state)[0].rotation, 90.0, "撤销");
        // 连接线没有角度可言：跳过；只选连接线是空变更
        crate::commands::arrange::handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(300.0, 300.0),
                end: Point::new(400.0, 360.0),
                connector: crate::engine::model::ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let before = snapshot(&state);
        let undo_before = can_undo(&state);
        arrange(&mut state, ArrangeAction::SetRotation { degrees: 45.0 });
        assert_eq!(snapshot(&state), before);
        assert_eq!(can_undo(&state), undo_before);
    }

    #[test]
    fn make_same_uses_the_primary_selection_across_undo() {
        // e0：40×40；e1：80×20、转了 30°；e2：60×60、转了 45°
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        // 新页面默认开着自动扩展：转了 45° 的基准伸出页面顶边时，内容会被整体挪回页面里。
        // 这里只看排列本身，先把自动扩展关掉。
        state.editor.as_mut().expect("编辑器").doc.pages[0].auto_expand = false;
        add_rect(&mut state, 10.0, 10.0, 40.0, 40.0);
        let middle = add_rect(&mut state, 200.0, 100.0, 80.0, 20.0);
        let reference = add_rect(&mut state, 400.0, 10.0, 60.0, 60.0);
        state.editor.as_mut().expect("编辑器").selection = vec![middle.clone()];
        arrange(&mut state, ArrangeAction::SetRotation { degrees: 30.0 });
        state.editor.as_mut().expect("编辑器").selection = vec![reference.clone()];
        arrange(&mut state, ArrangeAction::SetRotation { degrees: 45.0 });
        let geometry = |state: &EngineState| {
            snapshot(state)
                .iter()
                .map(|base| (base.width, base.height, base.rotation))
                .collect::<Vec<_>>()
        };
        let center = |base: &ElementBase| (base.x + base.width / 2.0, base.y + base.height / 2.0);
        select(&mut state, &[0, 1, 2]);
        arrange(
            &mut state,
            ArrangeAction::MakeSame {
                what: SameWhat::Size,
            },
        );
        assert_eq!(
            geometry(&state),
            [(60.0, 60.0, 0.0), (60.0, 60.0, 30.0), (60.0, 60.0, 45.0)]
        );
        // 旋转过的元素保持中心不动
        assert_eq!(center(&snapshot(&state)[1]), (240.0, 110.0));
        arrange(
            &mut state,
            ArrangeAction::MakeSame {
                what: SameWhat::Angle,
            },
        );
        assert_eq!(geometry(&state)[0].2, 45.0, "角度向基准看齐");
        assert_eq!(geometry(&state)[1].2, 45.0);
        handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(geometry(&state)[0].2, 0.0, "撤销");
        arrange(
            &mut state,
            ArrangeAction::MakeSame {
                what: SameWhat::Width,
            },
        );
        assert_eq!(
            geometry(&state)[0],
            (60.0, 60.0, 0.0),
            "等宽只改宽（已经相等）"
        );
        // 只宽 / 只高：另一个维度不变
        select(&mut state, &[2, 0]);
        state.editor.as_mut().expect("编辑器").selection = vec![reference.clone()];
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: Some(120.0),
                height: None,
                keep_ratio: None,
            },
        );
        let reference = snapshot(&state)[2].clone();
        let _ = reference;
        select(&mut state, &[0, 2]);
        arrange(
            &mut state,
            ArrangeAction::MakeSame {
                what: SameWhat::Width,
            },
        );
        assert_eq!(geometry(&state)[0], (120.0, 60.0, 0.0), "等宽：高不变");
        arrange(
            &mut state,
            ArrangeAction::MakeSame {
                what: SameWhat::Height,
            },
        );
        assert_eq!(geometry(&state)[0], (120.0, 120.0, 0.0), "等高：宽不变");
        // 基准是连接线：没有宽高角度可言，空变更、不报错
        crate::commands::arrange::handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(300.0, 300.0),
                end: Point::new(400.0, 360.0),
                connector: crate::engine::model::ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let before = snapshot(&state);
        select(&mut state, &[0, 1, 2, 3]);
        arrange(
            &mut state,
            ArrangeAction::MakeSame {
                what: SameWhat::Size,
            },
        );
        assert_eq!(snapshot(&state), before, "基准是连接线时什么都不做");
    }

    #[test]
    fn flipping_text_boxes_or_connectors_is_not_a_change() {
        // A-08：文字不镜像，文本框翻了也看不出来——不算一次修改
        let mut state = state_with_rects(1);
        crate::commands::edit::handle_text_insert(
            &mut state,
            crate::engine::dto::TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 200.0,
                y: 200.0,
                width: 120.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框");
        let undo_before = can_undo(&state);
        let before = snapshot(&state);
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        assert_eq!(snapshot(&state), before);
        assert_eq!(can_undo(&state), undo_before, "不入撤销栈");
        // 选了图形 + 文本框：只翻图形
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        let after = snapshot(&state);
        assert!(after[0].flip_h, "图形翻了");
        assert!(!after[1].flip_h, "文本框不翻");
    }

    #[test]
    fn scene_items_carry_lock_and_group_state() {
        // 没成组的元素：group_id 为空、都没锁定；锁定后渲染项带出来
        let mut state = state_with_rects(2);
        let scene = crate::commands::doc::handle_scene_get(&state, SceneRequest { zoom: 1.0 })
            .expect("读场景");
        assert!(scene.items.iter().all(|item| item.group_id.is_none()));
        assert!(scene.items.iter().all(|item| !item.locked));
        select(&mut state, &[1]);
        arrange(&mut state, ArrangeAction::Lock);
        let scene = crate::commands::doc::handle_scene_get(&state, SceneRequest { zoom: 1.0 })
            .expect("读场景");
        assert!(!scene.items[0].locked);
        assert!(scene.items[1].locked, "锁定状态随渲染项下发");
        // 成组的元素带同一个组 id
        arrange(&mut state, ArrangeAction::Unlock);
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        let scene = crate::commands::doc::handle_scene_get(&state, SceneRequest { zoom: 1.0 })
            .expect("读场景");
        let groups: Vec<Option<&str>> = scene
            .items
            .iter()
            .map(|item| item.group_id.as_deref())
            .collect();
        assert_eq!(groups.len(), 2);
        assert!(groups[0].is_some() && groups[0] == groups[1], "{groups:?}");
    }

    // 按类型选择 / 剪贴板导出与导入：绘图工具那一批

    /// 元素的种类名与几何（文本框、连接线、图形都按 base 算；不带 id），用来比较两次粘贴的结果。
    type Outline = (&'static str, (f64, f64, f64, f64));
    fn outlines(state: &EngineState) -> Vec<Outline> {
        state.editor.as_ref().expect("编辑器").doc.pages[0]
            .elements
            .iter()
            .map(|element| {
                let base = element.base();
                let kind = match element {
                    Element::Shape(_) => "shape",
                    Element::Connector(_) => "connector",
                    Element::Text(_) => "text",
                    Element::Image(_) => "image",
                };
                (kind, (base.x, base.y, base.width, base.height))
            })
            .collect()
    }

    /// 页面上最后 `count` 个元素（刚粘贴出来的副本）的种类与几何。
    fn pasted(state: &EngineState, count: usize) -> Vec<Outline> {
        let all = outlines(state);
        all[all.len() - count..].to_vec()
    }

    #[test]
    fn selection_subtraction_only_narrows_the_current_selection() {
        let mut state = state_with_rects(3);
        handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(30., 30.),
                end: Point::new(80., 30.),
                connector: ConnectorKind::Straight,
                zoom: 1.,
            },
        )
        .unwrap();
        let filter = |state: &mut EngineState, nested| {
            handle_selection_by_kind(
                state,
                SelectionKindRequest {
                    scope: None,
                    layer_ids: None,
                    zoom: 1.,
                    kinds: vec![ElementKindTag::Connector],
                    subtract: Some(true),
                    nested: Some(nested),
                },
            )
            .unwrap()
        };
        select(&mut state, &[0, 3]);
        let after = filter(&mut state, false);
        assert_eq!(
            after.selection.unwrap().ids,
            vec![after.items[0].id.clone()]
        );
        assert_eq!(after.items.len(), 4);
        select(&mut state, &[0, 3]);
        arrange(&mut state, ArrangeAction::Group);
        let normal = filter(&mut state, false);
        assert_eq!(normal.selection.unwrap().ids.len(), 2);
        let nested = filter(&mut state, true);
        assert_eq!(nested.selection.unwrap().ids.len(), 1);
        assert_eq!(normal.history, nested.history);
    }

    #[test]
    fn nested_type_selection_excludes_other_members_of_a_mixed_group() {
        let mut state = state_with_rects(1);
        let line = handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(100., 30.),
                end: Point::new(180., 30.),
                connector: ConnectorKind::Straight,
                zoom: 1.,
            },
        )
        .unwrap()
        .selection
        .unwrap()
        .ids;
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        assert_eq!(
            select_kinds(&mut state, &[ElementKindTag::Connector]).len(),
            2
        );
        let nested = handle_selection_by_kind(
            &mut state,
            SelectionKindRequest {
                kinds: vec![ElementKindTag::Connector],
                layer_ids: None,
                scope: None,
                nested: Some(true),
                subtract: None,
                zoom: 1.,
            },
        )
        .unwrap();
        assert_eq!(nested.selection.unwrap().ids, line);
    }

    fn select_kinds(
        state: &mut EngineState,
        kinds: &[crate::engine::dto::ElementKindTag],
    ) -> Vec<String> {
        handle_selection_by_kind(
            state,
            crate::engine::dto::SelectionKindRequest {
                subtract: None,
                nested: None,
                scope: None,
                layer_ids: None,
                kinds: kinds.to_vec(),
                zoom: 1.0,
            },
        )
        .expect("按类型选择")
        .selection
        .map(|selection| selection.ids)
        .unwrap_or_default()
    }

    #[test]
    fn select_by_layer_distinguishes_the_default_layer_and_unknown_ids() {
        let mut state = state_with_rects(2);
        let mut choose = |layers| {
            handle_selection_by_kind(
                &mut state,
                SelectionKindRequest {
                    subtract: None,
                    nested: None,
                    scope: None,
                    layer_ids: Some(layers),
                    kinds: vec![],
                    zoom: 1.0,
                },
            )
            .unwrap()
            .selection
        };
        assert!(choose(vec![Some("missing".into())]).is_none());
        assert_eq!(choose(vec![None]).unwrap().ids.len(), 2);
    }

    #[test]
    fn select_by_kind_picks_unlocked_elements_of_those_kinds_and_expands_groups() {
        use crate::engine::dto::ElementKindTag::{Connector, Shape, Text};
        let mut state = state_with_rects(2);
        // 两个矩形成组；再放一个文本框（锁定）和一条直线连接线
        select(&mut state, &[0, 1]);
        arrange(&mut state, ArrangeAction::Group);
        crate::commands::edit::handle_text_insert(
            &mut state,
            crate::engine::dto::TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 10.0,
                y: 100.0,
                width: 120.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框");
        let text = snapshot(&state)[2].id.clone();
        select(&mut state, &[2]);
        arrange(&mut state, ArrangeAction::Lock);
        handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: Point::new(300.0, 20.0),
                end: Point::new(400.0, 20.0),
                connector: ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线");
        let line = snapshot(&state)[3].id.clone();

        let ids = select_kinds(&mut state, &[Shape]);
        assert_eq!(ids.len(), 2, "两个矩形（成组的按整组）");
        assert_eq!(select_kinds(&mut state, &[Connector]), vec![line]);
        assert!(
            select_kinds(&mut state, &[Text]).is_empty(),
            "锁定的文本框不选"
        );
        // 解锁后就能按类型选到
        state.editor.as_mut().expect("编辑器").selection = vec![text.clone()];
        arrange(&mut state, ArrangeAction::Unlock);
        assert_eq!(select_kinds(&mut state, &[Text]), vec![text]);
        assert_eq!(
            select_kinds(&mut state, &[Shape, Connector, Text]).len(),
            4,
            "两个矩形 + 连接线 + 文本框"
        );
        assert!(
            select_kinds(&mut state, &[]).is_empty(),
            "一种都不给就什么都不选"
        );
    }

    #[test]
    fn clipboard_export_then_import_pastes_identical_copies() {
        let mut state = state_with_rects(2);
        let originals = outlines(&state);
        select(&mut state, &[0, 1]);
        clipboard(&mut state, ClipboardAction::Copy);
        let json = handle_clipboard_export(&mut state).expect("导出");
        assert!(json.starts_with('['), "{json}");

        // 直接粘贴一次：两份副本各偏移 20
        clipboard(&mut state, ClipboardAction::Paste);
        let direct = pasted(&state, 2);
        assert_eq!(direct.len(), 2);
        assert_ne!(direct, originals, "副本相对原件错开");
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(page_len(&state), 2);

        // 清空引擎的剪贴板：普通粘贴无事发生
        state.editor.as_mut().expect("编辑器").clipboard.clear();
        clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(page_len(&state), 2);

        // 把导出的数据导进来再粘贴：与直接粘贴的结果一模一样，选中的是副本
        let scene = handle_clipboard_import(
            &mut state,
            crate::engine::dto::ClipboardImportRequest {
                rich: None,
                target: None,
                json: Some(json),
                text: None,
                within: None,
                zoom: 1.0,
            },
        )
        .expect("导入");
        assert_eq!(page_len(&state), 4);
        assert_eq!(pasted(&state, 2), direct);
        assert_eq!(scene.selection.expect("选中副本").ids.len(), 2);
        // 再普通粘贴：接着往下错开一格（40）
        clipboard(&mut state, ClipboardAction::Paste);
        let again = pasted(&state, 2);
        assert_ne!(again, direct);
        // 撤销两次回到两个原件
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(outlines(&state), originals);
    }

    #[test]
    fn importing_what_is_already_on_the_clipboard_keeps_cascading() {
        let mut state = state_with_rects(1);
        select(&mut state, &[0]);
        clipboard(&mut state, ClipboardAction::Copy);
        let json = handle_clipboard_export(&mut state).expect("导出");
        let import = |state: &mut EngineState, json: String| {
            handle_clipboard_import(
                &mut *state,
                crate::engine::dto::ClipboardImportRequest {
                    rich: None,
                    target: None,
                    json: Some(json),
                    text: None,
                    within: None,
                    zoom: 1.0,
                },
            )
            .expect("导入")
        };
        clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(page_len(&state), 2, "第一份副本偏移 20");
        // 同一份内容再导进来（系统剪贴板读到的正是刚复制的）：等同于普通粘贴，偏移 40
        import(&mut state, json);
        assert_eq!(page_len(&state), 3);
        let third = snapshot(&state)[2].x;
        assert_eq!(third, 10.0 + 40.0, "错位计数接着往下数");
    }

    #[test]
    fn import_rejects_foreign_content() {
        let mut state = state_with_rects(1);
        let mut import = |json: Option<&str>, text: Option<&str>| {
            handle_clipboard_import(
                &mut state,
                crate::engine::dto::ClipboardImportRequest {
                    rich: None,
                    target: None,
                    json: json.map(str::to_string),
                    text: text.map(str::to_string),
                    within: None,
                    zoom: 1.0,
                },
            )
        };
        for (json, text) in [
            (Some(r#"{"not":"elements"}"#), None),
            (Some("[{\"type\":\"nope\"}]"), None),
            (None, None),
            (None, Some("  \n \n")),
        ] {
            let err = import(json, text).expect_err("应拒绝");
            assert_eq!(err.code(), "invalid_input", "{err}");
        }
        assert_eq!(page_len(&state), 1, "被拒绝的导入不碰文档");
    }

    #[test]
    fn imported_text_becomes_one_text_box_per_line_in_a_single_step() {
        let mut state = state_with_rects(0);
        let depth_before = history_depth(&state);
        let scene = handle_clipboard_import(
            &mut state,
            crate::engine::dto::ClipboardImportRequest {
                rich: None,
                target: None,
                json: None,
                text: Some("第一行\n\n第三行\r\n".to_string()),
                within: Some(Bounds::from_rect(100.0, 50.0, 300.0, 400.0)),
                zoom: 1.0,
            },
        )
        .expect("导入文字");
        // 空行不放文本框，只留出一行的间隔：两个文本框，宽度取可视区的宽，高度按文字量好
        assert_eq!(scene.items.len(), 2);
        let items: Vec<(f64, f64, f64, f64, &str)> = scene
            .items
            .iter()
            .map(|item| {
                (
                    item.x,
                    item.y,
                    item.width,
                    item.height,
                    item.raw_text.as_deref().unwrap_or_default(),
                )
            })
            .collect();
        assert_eq!(items[0].3, 20.0, "一行 × 12 + 上下内边距 8");
        assert_eq!(
            items,
            vec![
                // 粘贴的错位 20：落在可视区左上角再偏一格
                (120.0, 70.0, 300.0, 20.0, "第一行"),
                (120.0, 70.0 + 20.0 + 4.0 + 20.0 + 4.0, 300.0, 20.0, "第三行"),
            ]
        );
        assert_eq!(
            scene.items[0].auto_fit,
            crate::engine::model::AutoFit::ResizeShape
        );
        assert_eq!(scene.selection.expect("选中").ids.len(), 2);
        // 一步撤销
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(page_len(&state), 0);
        assert_eq!(history_depth(&state), depth_before);
    }

    #[test]
    fn rich_blocks_lay_out_top_down_in_a_single_step() {
        use crate::engine::render::RenderItemKind;
        let mut state = state_with_rects(0);
        let depth_before = history_depth(&state);
        // 1×1 的 PNG
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
        let scene = handle_clipboard_import(
            &mut state,
            ClipboardImportRequest {
                rich: Some(vec![
                    PasteBlock::Text {
                        text: "标题".into(),
                    },
                    // 空白的文字块与认不出的图片跳过
                    PasteBlock::Text { text: "   ".into() },
                    PasteBlock::Image {
                        data_url: "data:image/png;base64,bm9w".into(),
                    },
                    PasteBlock::Image {
                        data_url: png.into(),
                    },
                ]),
                target: None,
                json: None,
                text: None,
                within: Some(Bounds::from_rect(100.0, 50.0, 300.0, 400.0)),
                zoom: 1.0,
            },
        )
        .expect("导入富文本");
        assert_eq!(scene.items.len(), 2, "文字块一个、图片一块");
        // 顺序照原样：文本框在上，图片紧随其后（错位 20 + 文本框高 20 + 间隔 4）
        assert_eq!(scene.items[0].kind, RenderItemKind::Text);
        assert_eq!(scene.items[0].raw_text.as_deref(), Some("标题"));
        assert_eq!(
            (scene.items[0].x, scene.items[0].y, scene.items[0].width),
            (120.0, 70.0, 300.0)
        );
        assert_eq!(scene.items[1].kind, RenderItemKind::Image);
        assert_eq!(
            (
                scene.items[1].x,
                scene.items[1].y,
                scene.items[1].width,
                scene.items[1].height
            ),
            // 1×1 px 按 96 DPI 是 0.75pt，最小 1pt
            (120.0, 94.0, 1.0, 1.0)
        );
        // 图片的字节进了资源表
        let asset = scene.items[1]
            .href
            .as_deref()
            .and_then(|href| href.strip_prefix("asset:"))
            .expect("资源引用");
        assert!(state.db.load_asset(asset).expect("读资源").is_some());
        // 选中粘进来的两块，一步撤销撤干净
        assert_eq!(scene.selection.expect("选中").ids.len(), 2);
        crate::commands::edit::handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(page_len(&state), 0);
        assert_eq!(history_depth(&state), depth_before);
        // 一块都落不下来：报 invalid_input、文档不动
        let err = handle_clipboard_import(
            &mut state,
            ClipboardImportRequest {
                rich: Some(vec![PasteBlock::Image {
                    data_url: "not a data url".into(),
                }]),
                target: None,
                json: None,
                text: None,
                within: None,
                zoom: 1.0,
            },
        )
        .expect_err("应拒绝");
        assert_eq!(err.code(), "invalid_input", "{err}");
        assert_eq!(page_len(&state), 0);
    }

    #[test]
    fn clipboard_import_in_read_only_mode_stores_no_assets_and_leaves_the_clipboard_alone() {
        // 富文本里的图片在提交之前就写进资源表、导入还会覆盖应用内剪贴板：只读下这两样都不能发生
        let mut state = state_with_rects(0);
        let depth_before = history_depth(&state);
        let assets_before = state.db.asset_count().expect("数资源");
        state.editor.as_mut().unwrap().read_only = true;
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
        let rich = |blocks| ClipboardImportRequest {
            rich: Some(blocks),
            target: None,
            json: None,
            text: None,
            within: Some(Bounds::from_rect(100.0, 50.0, 300.0, 400.0)),
            zoom: 1.0,
        };
        let scene = handle_clipboard_import(
            &mut state,
            rich(vec![
                PasteBlock::Text {
                    text: "标题".into(),
                },
                PasteBlock::Image {
                    data_url: png.into(),
                },
            ]),
        )
        .expect("只读下导入富文本");
        assert!(scene.items.is_empty(), "只读下贴不进来");
        assert!(scene.selection.is_none());
        assert_eq!(
            state.db.asset_count().expect("数资源"),
            assets_before,
            "图片字节不进资源表"
        );
        assert_eq!(history_depth(&state), depth_before, "不入撤销栈");
        // 纯文本与图形数据同理：应用内剪贴板与错位计数都不动
        let plain = ClipboardImportRequest {
            rich: None,
            target: None,
            json: None,
            text: Some("第一行\n第二行".into()),
            within: Some(Bounds::from_rect(100.0, 50.0, 300.0, 400.0)),
            zoom: 1.0,
        };
        let scene = handle_clipboard_import(&mut state, plain.clone()).expect("只读下导入文字");
        assert!(scene.items.is_empty());
        let editor = state.editor.as_ref().unwrap();
        assert!(editor.clipboard.is_empty(), "应用内剪贴板不动");
        assert_eq!(editor.paste_count, 0);
        assert!(!scene.doc.can_paste);
        // 关掉只读：照常贴进来、图片进资源表
        state.editor.as_mut().unwrap().read_only = false;
        let scene = handle_clipboard_import(&mut state, plain).expect("导入文字");
        assert_eq!(scene.items.len(), 2);
        assert_eq!(state.editor.as_ref().unwrap().clipboard.len(), 2);
    }

    // ---- 跳线样式 ----

    /// 两条十字交叉的直角连接线：先横 (0,50)→(200,50)、后竖 (100,0)→(100,200)，交叉在 (100,50)。
    /// 返回 (横线 id, 竖线 id)。
    fn crossed_lines(state: &mut EngineState) -> (String, String) {
        let insert = |state: &mut EngineState, start: Point, end: Point| {
            let scene = super::handle_connector_insert(
                state,
                ConnectorInsertRequest {
                    start,
                    end,
                    connector: crate::engine::model::ConnectorKind::Orthogonal,
                    zoom: 1.0,
                },
            )
            .expect("插入连接线");
            scene.items.last().expect("渲染项").id.clone()
        };
        let horizontal = insert(state, Point::new(0.0, 50.0), Point::new(200.0, 50.0));
        let vertical = insert(state, Point::new(100.0, 0.0), Point::new(100.0, 200.0));
        (horizontal, vertical)
    }

    #[test]
    fn page_fields_follow_the_document_and_survive_undo_and_export() {
        use crate::engine::decoration::Decoration;
        use crate::engine::dto::PageSummary;
        use crate::engine::model::TextAlign;
        use crate::engine::page_fields::{
            PageDatePosition, PageDateSource, PageFields, PageNumberStyle,
        };
        let mut state = state_with_rects(0);
        let initial = page(&mut state, PageAction::Add);
        assert_eq!(initial.date_labels.as_ref().unwrap().len(), 18);
        assert!(initial.page.decorations.is_empty());
        let fields = PageFields {
            number: Some(PageNumberStyle::Total),
            align: TextAlign::Center,
            date: Some(PageDateSource::Created),
            position: PageDatePosition::BottomCenter,
            format: 2,
        };
        let apply = |fields| PageAction::SetPageFields { fields };
        let scene = page(&mut state, apply(fields.clone()));
        let labels = scene.date_labels.unwrap();
        assert_eq!(labels.len(), 18);
        fn check(p: &PageSummary, number: &str, date: &str) {
            let Decoration::Title { lines } = &p.decorations[0] else {
                panic!("missing fields")
            };
            assert_eq!(lines[0].content, number);
            assert_eq!(lines[1].content, date);
            assert!(lines[0].y > lines[1].y);
        }
        check(&scene.pages[0], "1/2", &labels[2]);
        check(&scene.pages[1], "2/2", &labels[2]);
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.pages, initial.pages);
        handle_redo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        let added = page(&mut state, PageAction::Add);
        check(&added.page, "3/3", &labels[2]);
        let moved = page(&mut state, PageAction::Move { index: 2, to: 0 });
        assert_eq!(moved.page.id, added.page.id);
        check(&moved.page, "1/3", &labels[2]);
        let svg = super::super::export::handle_export_svg(&state, Default::default()).unwrap();
        assert!(String::from_utf8(svg).unwrap().contains("1/3"));
        assert!(handle_page(
            &mut state,
            PageRequest {
                zoom: 1.,
                action: apply(PageFields {
                    format: 18,
                    ..fields
                })
            }
        )
        .is_err());
    }

    #[test]
    fn ruler_guides_follow_left_expansion_but_do_not_expand_shrunken_paper() {
        use crate::engine::snap::{visible_guides, Axis};
        let mut state = state_with_rects(0);
        let id = state.editor.as_ref().unwrap().doc.pages[0].id.clone();
        page(
            &mut state,
            PageAction::EditGuide {
                page_id: id,
                axis: Axis::X,
                from: None,
                to: Some(500.),
            },
        );
        insert_rect(&mut state, -60., 60., 40., 40.);
        let active = || &state.editor.as_ref().unwrap().doc.pages[0];
        assert_eq!(visible_guides(active())[0].at, 580.);
        handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        let shrunk = page(
            &mut state,
            PageAction::Resize {
                width: 300.,
                height: 300.,
            },
        );
        assert_eq!(shrunk.page.ruler_guides.unwrap()[0].at, 500.);
        assert!(visible_guides(&state.editor.as_ref().unwrap().doc.pages[0]).is_empty());
    }

    #[test]
    fn ruler_guides_follow_the_page_and_ignore_stale_edits() {
        use crate::engine::snap::Axis;
        let mut state = state_with_rects(1);
        let id = active_page(state.editor.as_ref().unwrap())
            .unwrap()
            .id
            .clone();
        let edit = |from, to| PageAction::EditGuide {
            page_id: id.clone(),
            axis: Axis::X,
            from,
            to,
        };
        let first = page(&mut state, edit(None, Some(20.)));
        assert_eq!(first.page.ruler_guides.as_ref().unwrap()[0].at, 20.);
        let duplicate = page(&mut state, edit(None, Some(20.)));
        assert_eq!(duplicate.history, first.history);
        let moved = page(&mut state, edit(Some(20.), Some(45.)));
        let stale = page(&mut state, edit(Some(20.), None));
        assert_eq!(stale.history, moved.history);
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1. }).unwrap();
        assert_eq!(undo.page.ruler_guides, first.page.ruler_guides);
        let copy = page(&mut state, PageAction::Duplicate { index: 0 });
        assert_eq!(copy.page.ruler_guides, first.page.ruler_guides);
        let other = page(&mut state, edit(Some(20.), None));
        assert_eq!(other.history, copy.history);
        let fit = page(&mut state, PageAction::FitToDrawing);
        let at = fit.page.ruler_guides.unwrap()[0].at;
        assert_eq!(at, fit.items[0].x + 10.);
        page(&mut state, PageAction::Switch { index: 0 });
        let deleted = page(&mut state, edit(Some(20.), None));
        assert!(deleted.page.ruler_guides.is_none());
        assert!(handle_page(
            &mut state,
            PageRequest {
                action: edit(None, Some(-5.)),
                zoom: 1.
            }
        )
        .is_err());
    }

    #[test]
    fn setup_validates_before_changing_pages_and_undoes_them_together() {
        use crate::engine::model::{JumpRule, LineJumpStyle, PageSetup};
        let mut state = state_with_rects(0);
        let original = page(&mut state, PageAction::Add);
        let apply = |scale, all| PageAction::Setup {
            width: 420.5,
            height: 605.25,
            auto_expand: false,
            line_jump: Some(LineJumpStyle::Square),
            setup: PageSetup {
                scale,
                rule: JumpRule::Horizontal,
                paper: None,
            },
            all,
        };
        assert!(handle_page(
            &mut state,
            PageRequest {
                action: apply(0, true),
                zoom: 1.0
            }
        )
        .is_err());
        let current = page(&mut state, apply(10, false));
        assert_eq!(current.pages[0], original.pages[0]);
        assert_eq!(current.page.width, 420.5);
        let result = page(&mut state, apply(50, true));
        assert_eq!(result.page.id, original.page.id);
        for sheet in &result.pages {
            assert_eq!(sheet.setup.as_ref().unwrap().scale, 50);
            assert!(!sheet.auto_expand);
            assert_eq!(sheet.line_jump, Some(LineJumpStyle::Square));
        }
        let undo = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).unwrap();
        assert_eq!(undo.pages, current.pages);
        assert_eq!(
            handle_redo(&mut state, SceneRequest { zoom: 1.0 })
                .unwrap()
                .pages,
            result.pages
        );
    }

    #[test]
    fn set_line_jump_marks_the_top_line_and_undoes() {
        use crate::engine::model::LineJumpStyle;

        let mut state = state_with_rects(0);
        let (horizontal, vertical) = crossed_lines(&mut state);
        // 新页面默认不画
        let scene = page(&mut state, PageAction::Switch { index: 0 });
        assert_eq!(scene.page.line_jump, None);
        assert!(!scene.items[1].path.as_deref().unwrap().contains('A'));

        // 弧形跨线：记号归后画的竖线（层级靠上），先画的横线不画
        let scene = page(
            &mut state,
            PageAction::SetLineJump {
                style: Some(LineJumpStyle::Arc),
            },
        );
        assert_eq!(scene.page.line_jump, Some(LineJumpStyle::Arc));
        assert!(scene.items[1].path.as_deref().unwrap().contains(" A4 4"));
        assert!(!scene.items[0].path.as_deref().unwrap().contains('A'));
        assert_eq!(scene.items[1].id, vertical);
        assert_eq!(scene.items[0].id, horizontal);

        // 撤销：回到不画；重做：弧又回来
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(scene.page.line_jump, None);
        assert!(!scene.items[1].path.as_deref().unwrap().contains('A'));
        let scene = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
        assert_eq!(scene.page.line_jump, Some(LineJumpStyle::Arc));
        assert!(scene.items[1].path.as_deref().unwrap().contains(" A4 4"));

        // 换断口：路径分成两段
        let scene = page(
            &mut state,
            PageAction::SetLineJump {
                style: Some(LineJumpStyle::Gap),
            },
        );
        assert_eq!(scene.page.line_jump, Some(LineJumpStyle::Gap));
        let path = scene.items[1].path.as_deref().unwrap();
        assert!(path.starts_with("M0 0 L0 46 M0 54 L0 200"), "{path}");

        // 设回 None：整条线
        let scene = page(&mut state, PageAction::SetLineJump { style: None });
        assert_eq!(scene.page.line_jump, None);
        assert_eq!(scene.items[1].path.as_deref(), Some("M0 0 L0 200"));
        // 再设一次同样的值：什么都没变，不入撤销栈
        let depth = history_depth(&state);
        page(&mut state, PageAction::SetLineJump { style: None });
        assert_eq!(history_depth(&state), depth);
    }

    #[test]
    fn style_rules_are_a_page_property_applied_at_render_time() {
        use crate::commands::shape_data::ShapeDataRequest;
        use crate::engine::dto::TextCommitRequest;
        use crate::engine::style_rules::{RuleOperator, RuleStyle, StyleRule};
        use crate::error::AppError;

        let mut state = state_with_rects(1);
        let scene = page(&mut state, PageAction::Switch { index: 0 });
        let id = scene.items[0].id.clone();
        let base_fill = scene.items[0].fill.clone();
        crate::commands::style::handle_text_commit(
            &mut state,
            TextCommitRequest {
                id: id.clone(),
                content: "OK".into(),
                zoom: 1.0,
            },
        )
        .expect("输入文字");
        // 请求的字段是模块私有的：照 IPC 的样子经 JSON 构造
        let set_state = |state: &mut EngineState, value: &str| {
            let request: ShapeDataRequest = serde_json::from_value(serde_json::json!({
                "id": &id,
                "zoom": 1.0,
                "fields": [{
                    "name": "state", "kind": "list", "value": value, "prompt": "",
                    "choices": ["doing", "done"], "format": "decimal", "decimals": 0,
                    "grouping": false, "unit": "",
                }],
            }))
            .expect("请求");
            crate::commands::shape_data::handle_shape_data_set(state, request).expect("设置属性");
        };
        let done = StyleRule {
            field: "state".into(),
            op: RuleOperator::Equals,
            value: "done".into(),
            style: RuleStyle {
                fill: Some("#2e7d32".into()),
                line: Some("#1b5e20".into()),
                text: Some("#ffffff".into()),
                bold: Some(true),
            },
            scale: None,
        };
        // 属性不是 done：规则不命中，照元素自己的填充画
        set_state(&mut state, "doing");
        let scene = page(
            &mut state,
            PageAction::SetStyleRules {
                rules: vec![done.clone()],
            },
        );
        assert_eq!(scene.page.style_rules, Some(vec![done.clone()]));
        assert_eq!(scene.items[0].fill, base_fill);
        // 属性改成 done：元素没动，渲染项按规则换色；文字色与加粗也跟着规则走
        set_state(&mut state, "done");
        let scene = page(&mut state, PageAction::Switch { index: 0 });
        assert_eq!(scene.items[0].fill, Some("#2e7d32".into()));
        assert_eq!(scene.items[0].stroke, "#1b5e20");
        let line = &scene.items[0].text[0];
        assert_eq!(
            (line.style.color.as_str(), line.style.bold),
            ("#ffffff", true)
        );
        let echoed = scene.items[0].text_style.clone().expect("回显的文字样式");
        assert_eq!((echoed.color.as_str(), echoed.bold), ("#ffffff", true));

        // 不合法的规则整份不收，页面不变、不入撤销栈
        let mut bad = done.clone();
        bad.style.fill = Some("green".into());
        let depth = history_depth(&state);
        let error = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::SetStyleRules { rules: vec![bad] },
                zoom: 1.0,
            },
        )
        .expect_err("非法颜色");
        assert!(matches!(error, AppError::InvalidInput(_)), "{error:?}");
        assert_eq!(history_depth(&state), depth);

        // 清空：按没有规则存，画回原来的样子；撤销把规则找回来
        let scene = page(&mut state, PageAction::SetStyleRules { rules: Vec::new() });
        assert_eq!(scene.page.style_rules, None);
        assert_eq!(scene.items[0].fill, base_fill);
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(scene.page.style_rules, Some(vec![done.clone()]));
        assert_eq!(scene.items[0].fill, Some("#2e7d32".into()));
        // 同样的规则再设一次：什么都没变，不入撤销栈
        let depth = history_depth(&state);
        page(&mut state, PageAction::SetStyleRules { rules: vec![done] });
        assert_eq!(history_depth(&state), depth);
    }

    #[test]
    fn picking_on_the_jump_arc_selects_that_line() {
        use crate::engine::model::LineJumpStyle;

        let mut state = state_with_rects(0);
        let (_horizontal, vertical) = crossed_lines(&mut state);
        page(
            &mut state,
            PageAction::SetLineJump {
                style: Some(LineJumpStyle::Arc),
            },
        );
        // 弧顶在 (104,50)：竖线向下走，弧朝行进方向的左侧（屏幕右侧）鼓起——点在那儿选中的
        // 是画了记号的这条竖线（描边命中把记号算进去）
        let scene = handle_selection_pick(
            &mut state,
            PickRequest {
                x: 104.0,
                y: 50.0,
                zoom: 1.0,
                additive: false,
                nested: None,
                cycle_after: None,
            },
        )
        .expect("拾取");
        assert_eq!(
            scene.selection.as_ref().expect("选中").ids,
            std::slice::from_ref(&vertical)
        );
    }

    // ---- 页面装饰（边框和标题 / 水印） ----

    /// 一份「四边框 + 右下角标题（带当天日期）」的边框和标题。
    fn sample_frame(text: &str) -> PageFrame {
        PageFrame {
            border: Some(crate::engine::decoration::FrameBorder {
                sides: FrameSides::All,
                color: "#8c95a6".to_string(),
                width: 1.5,
                dash: crate::engine::model::DashStyle::Solid,
                inset: 12.0,
            }),
            title: Some(crate::engine::decoration::FrameTitle {
                text: text.to_string(),
                position: TitlePosition::BottomRight,
                font_size: 12.0,
                color: "#515a6e".to_string(),
                date: Some(FrameDate::Today),
                author: String::new(),
            }),
        }
    }

    #[test]
    fn set_frame_is_undoable_appears_in_scene_and_previews_and_persists() {
        let mut state = state_with_rects(1);
        assert!(page(&mut state, PageAction::Add)
            .page
            .decorations
            .is_empty());

        let scene = page(
            &mut state,
            PageAction::SetFrame {
                frame: Some(sample_frame("流程说明")),
                session: None,
            },
        );
        // 场景里带着原始值（按钮按下态、对话框回显）与算好的装饰
        let frame = scene.page.frame.as_ref().expect("边框和标题");
        assert_eq!(frame.title.as_ref().expect("标题").text, "流程说明");
        assert_eq!(scene.page.decorations.len(), 2, "边框 + 标题");
        assert!(matches!(
            scene.page.decorations[0],
            crate::engine::decoration::Decoration::Frame { .. }
        ));
        // 演示层（PagePreview）也带上装饰
        let previews = crate::commands::doc::handle_pages_render(&state, false).expect("预览");
        assert_eq!(previews[1].decorations.len(), 2);
        assert_eq!(previews[1].frame, scene.page.frame);

        // 撤销一步回到没有边框和标题；重做回来
        let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert!(undone.page.frame.is_none());
        assert!(undone.page.decorations.is_empty());
        let redone = handle_redo(&mut state, SceneRequest { zoom: 1.0 }).expect("重做");
        assert!(redone.page.frame.is_some());

        // 落库再读回：整份边框和标题都在
        let stored = state
            .db
            .load_document(&state.editor.as_ref().expect("编辑器").doc.id)
            .expect("读库")
            .expect("文档");
        assert_eq!(stored.pages[1].frame, redone.page.frame);

        // 「无边框和标题」清掉，撤销也能回去
        let cleared = page(
            &mut state,
            PageAction::SetFrame {
                frame: None,
                session: None,
            },
        );
        assert!(cleared.page.frame.is_none());
        let restored = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert!(restored.page.frame.is_some());
    }

    #[test]
    fn blank_frame_parts_are_sanitized_away() {
        let mut state = state_with_rects(0);
        // 只有边框：留下；边框线宽非法也会收进范围
        let scene = page(
            &mut state,
            PageAction::SetFrame {
                frame: Some(PageFrame {
                    border: Some(crate::engine::decoration::FrameBorder {
                        width: 999.0,
                        ..Default::default()
                    }),
                    title: None,
                }),
                session: None,
            },
        );
        let frame = scene.page.frame.expect("有边框");
        assert_eq!(frame.title, None);
        assert_eq!(frame.border.expect("边框").width, 100.0);

        // 标题什么都没有（无文字 / 日期 / 作者）：标题被清掉，边框留着
        let scene = page(
            &mut state,
            PageAction::SetFrame {
                frame: Some(PageFrame::default()),
                session: None,
            },
        );
        let frame = scene.page.frame.expect("边框还在");
        assert_eq!(frame.title, None, "画不出来的标题被清掉");
        // 边框和标题两项都画不出来：整份按没有算
        let scene = page(
            &mut state,
            PageAction::SetFrame {
                frame: Some(PageFrame {
                    border: None,
                    title: Some(Default::default()),
                }),
                session: None,
            },
        );
        assert!(scene.page.frame.is_none());
    }

    #[test]
    fn session_commits_from_the_dialog_merge_into_one_undo_step() {
        let mut state = state_with_rects(0);
        let depth_before = history_depth(&state);
        // 对话框里的三次调整（session: true）并成一步
        let scene = page(
            &mut state,
            PageAction::SetFrame {
                frame: Some(sample_frame("A")),
                session: Some("dialog-1".to_string()),
            },
        );
        assert!(
            scene.page.frame.is_some(),
            "会话提交也要落到文档上（先应用、再入撤销栈）"
        );
        assert_eq!(scene.page.decorations.len(), 2, "场景里已经有装饰");
        page(
            &mut state,
            PageAction::SetFrame {
                frame: Some(sample_frame("B")),
                session: Some("dialog-1".to_string()),
            },
        );
        page(
            &mut state,
            PageAction::SetFrame {
                frame: None,
                session: Some("dialog-1".to_string()),
            },
        );
        assert_eq!(history_depth(&state), depth_before + 1, "整段算一步");
        // 取消 = 撤销这一步：回到打开前的样子（没有边框和标题）
        let cancelled = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert!(cancelled.page.frame.is_none());
        assert_eq!(history_depth(&state), depth_before);
    }

    #[test]
    fn set_watermark_is_undoable_tiles_the_scene_and_persists() {
        let mut state = state_with_rects(0);
        let scene = page(
            &mut state,
            PageAction::SetWatermark {
                watermark: Some(Watermark {
                    text: "机密".to_string(),
                    opacity: 20.0,
                    layout: WatermarkLayout::Center,
                    ..Default::default()
                }),
                session: None,
            },
        );
        assert_eq!(scene.page.watermark.as_ref().expect("水印").text, "机密");
        // 居中一个：装饰里是一个锚点的水印
        assert_eq!(scene.page.decorations.len(), 1);
        assert!(matches!(
            scene.page.decorations[0],
            crate::engine::decoration::Decoration::Watermark { .. }
        ));
        // 撤销清掉
        let undone = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert!(undone.page.watermark.is_none());
        // 空白文字的水印等于没有
        let blank = page(
            &mut state,
            PageAction::SetWatermark {
                watermark: Some(Watermark {
                    text: "   ".to_string(),
                    ..Default::default()
                }),
                session: None,
            },
        );
        assert!(blank.page.watermark.is_none());
        // 落库读回：平铺的还在
        page(
            &mut state,
            PageAction::SetWatermark {
                watermark: Some(Watermark {
                    text: "副本".to_string(),
                    ..Default::default()
                }),
                session: None,
            },
        );
        let stored = state
            .db
            .load_document(&state.editor.as_ref().expect("编辑器").doc.id)
            .expect("读库")
            .expect("文档");
        assert_eq!(
            stored.pages[0].watermark.as_ref().expect("水印").text,
            "副本"
        );
    }
}
