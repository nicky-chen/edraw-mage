//! 原文只保存在一个成员上。复制时来源随图元重新编号，不会借副本改到原图。
use crate::engine::{
    geom::Point,
    layers,
    model::{Arrowhead, DashStyle, Document, Element, Endpoint, LineStyle, Page, ShapeKind},
    ops,
    protection::base_mut,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/MermaidMember.ts")]
pub struct MermaidMember {
    pub owner: String,
    pub count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub code: Option<String>,
    /// 这个元素在来源代码里的稳定键（`node:<标识>` / `edge:<序号>` / `cluster:<序号>`…），
    /// 按选区局部改图时用来认「对上的」元素；旧文档没有。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub key: Option<String>,
}

/// 同 [`attach_source`]，另把每个元素的来源稳定键记在它的成员信息上。
pub fn attach_source_with_keys(elements: &mut [Element], code: String, keys: &[Option<String>]) {
    let Some(first) = elements.first() else {
        return;
    };
    let owner = first.base().id.clone();
    let count = elements.len();
    let mut code = Some(code);
    for (index, e) in elements.iter_mut().enumerate() {
        base_mut(e).mermaid = Some(Box::new(MermaidMember {
            owner: owner.clone(),
            count,
            code: code.take(),
            key: keys.get(index).cloned().flatten(),
        }));
    }
}

fn member(e: &Element, owner: &str) -> bool {
    e.base().mermaid.as_ref().is_some_and(|m| m.owner == owner)
}

pub fn selected_source(page: &Page, selected: &[&Element]) -> Option<(String, String)> {
    let owner = &selected.first()?.base().mermaid.as_ref()?.owner;
    if !selected.iter().all(|e| member(e, owner)) {
        return None;
    }
    let anchor = page
        .elements
        .iter()
        .find(|e| e.base().id == *owner && member(e, owner) && !layers::is_hidden(page, e))?;
    let code = anchor.base().mermaid.as_ref()?.code.as_ref()?;
    (code.len() <= super::MAX_CODE_BYTES).then(|| (owner.clone(), code.clone()))
}

/// 按选区局部改图的计划：源图的所有者、要替换的选中元素、稳定编号 → 旧元素 id、源码头。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditPlan {
    pub owner: String,
    pub selected: Vec<String>,
    /// 发给模型的稳定编号（`n1`、`n2`…）→ 旧元素 id。
    pub stable: HashMap<String, String>,
    /// 原图的图类型声明行（流程图保留方向，其余用 `flowchart TD`）。
    pub header: String,
}

/// 按选区局部改图的落地结果（一步撤销用的变更集、结果选区、更新后的图所有者与源码）。
pub struct EditOutcome {
    pub change: ops::ChangeSet,
    pub selection: Vec<String>,
    pub owner: String,
    pub code: String,
}

fn quote_label(text: &str) -> String {
    text.replace('"', "#quot;")
        .replace('\r', "")
        .replace('\n', "<br/>")
}

fn endpoint_stable(end: &Endpoint, ids: &HashMap<&str, String>) -> Option<String> {
    match end {
        Endpoint::Port { element_id, .. } => ids.get(element_id.as_str()).cloned(),
        _ => None,
    }
}

fn connector_label(element: &Element) -> String {
    match element {
        Element::Connector(c) => c
            .text
            .as_ref()
            .map(|t| t.content.trim().to_string())
            .unwrap_or_default(),
        _ => String::new(),
    }
}

fn connector_ends(element: &Element) -> (Option<String>, Option<String>) {
    let Element::Connector(c) = element else {
        return (None, None);
    };
    let one = |end: &Endpoint| match end {
        Endpoint::Port { element_id, .. } => Some(element_id.clone()),
        _ => None,
    };
    (one(&c.start), one(&c.end))
}

fn element_center(base: &crate::engine::model::ElementBase) -> Point {
    Point::new(base.x + base.width / 2.0, base.y + base.height / 2.0)
}

/// 原图是流程图时返回它的图类型声明行（保留方向）。按选区局部改图只对流程图做：时序图、思维导图等的
/// 版式没法用一张子图合回去，整图源码也不能改写成流程图。
pub fn flowchart_header(code: &str) -> Option<String> {
    code.lines().map(str::trim).find_map(|line| {
        let lower = line.to_ascii_lowercase();
        ["flowchart", "graph"].iter().find_map(|word| {
            lower
                .strip_prefix(word)
                .filter(|rest| rest.is_empty() || rest.starts_with([' ', '\t', ';']))
                .map(|_| line.to_string())
        })
    })
}

/// 局部改图会改写选中的元素：锁定、带保护清单或所在层不可编辑的都不做。
fn editable(page: &Page, element: &Element) -> bool {
    layers::allows_edit(page, element)
        && !element.base().locked
        && element.base().protection.is_empty()
}

/// 选区能不能「按选区局部改图」——命令层发请求之前、场景快照给右键菜单置灰，用的都是这一个判定。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalEdit {
    /// 能：选区在同一张流程图代码图里、全部可编辑，而且至少有一个节点。
    Yes,
    /// 不能：那张图不是流程图（时序图、思维导图……的版式没法用一张子图合回去）。给界面一个明确的
    /// 「不支持」，别让它以为是选区选错了。
    Unsupported,
    /// 不能：选区不在同一张代码图里、只有连接线，或者里面有锁定 / 受保护的元素。
    No,
}

/// 选区（按 id）里的元素与那张代码图的所有者：选区非空、且全部是同一张代码图的成员才返回。
fn selection_owner<'a>(page: &'a Page, selection: &[String]) -> Option<(Vec<&'a Element>, String)> {
    let wanted: HashSet<&str> = selection.iter().map(String::as_str).collect();
    let selected: Vec<&Element> = page
        .elements
        .iter()
        .filter(|e| wanted.contains(e.base().id.as_str()))
        .collect();
    let owner = selected.first()?.base().mermaid.as_ref()?.owner.clone();
    if !selected
        .iter()
        .all(|e| e.base().mermaid.as_ref().is_some_and(|m| m.owner == owner))
    {
        return None;
    }
    Some((selected, owner))
}

/// 所有者（原文所在的那个元素）要在页面上、没被藏起来；返回它存的原文。
fn anchored_code<'a>(page: &'a Page, owner: &str) -> Option<&'a str> {
    page.elements
        .iter()
        .find(|e| {
            e.base().id == owner
                && e.base().mermaid.as_ref().is_some_and(|m| m.owner == owner)
                && !layers::is_hidden(page, e)
        })?
        .base()
        .mermaid
        .as_ref()?
        .code
        .as_deref()
}

pub fn local_edit(page: &Page, selection: &[String]) -> LocalEdit {
    let Some((selected, owner)) = selection_owner(page, selection) else {
        return LocalEdit::No;
    };
    // 源码是流程图才做：别的图的版式合不回去
    let Some(code) = anchored_code(page, &owner) else {
        return LocalEdit::No;
    };
    if flowchart_header(code).is_none() {
        return LocalEdit::Unsupported;
    }
    if selected.iter().any(|e| !editable(page, e)) {
        return LocalEdit::No;
    }
    // 至少有一个节点（非连接线）
    if !selected.iter().any(|e| !matches!(e, Element::Connector(_))) {
        return LocalEdit::No;
    }
    LocalEdit::Yes
}

/// 把选中的一部分代码图摘成一张带稳定编号（`n1`、`n2`…）的 Mermaid 子图，供按选区局部改图发给模型。
/// 只认同一张代码生成的流程图里的元素，且选区里至少有一个节点（非连接线）；连线的两端都在选中的节点里才带上。
pub fn edit_subgraph(page: &Page, selection: &[String]) -> Option<(EditPlan, String)> {
    if local_edit(page, selection) != LocalEdit::Yes {
        return None;
    }
    let (selected, owner) = selection_owner(page, selection)?;
    let header = flowchart_header(anchored_code(page, &owner)?)?;
    let nodes: Vec<&Element> = selected
        .iter()
        .copied()
        .filter(|e| !matches!(e, Element::Connector(_)))
        .collect();
    let mut stable = HashMap::new();
    let mut ids: HashMap<&str, String> = HashMap::new();
    let mut lines = Vec::new();
    for (index, node) in nodes.iter().enumerate() {
        let sid = format!("n{}", index + 1);
        lines.push(node_line(node, &sid, "  "));
        stable.insert(sid.clone(), node.base().id.clone());
        ids.insert(node.base().id.as_str(), sid);
    }
    let mut selected_ids: Vec<String> = nodes.iter().map(|e| e.base().id.clone()).collect();
    for connector in selected
        .iter()
        .copied()
        .filter(|e| matches!(e, Element::Connector(_)))
    {
        let Element::Connector(c) = connector else {
            continue;
        };
        let (Some(a), Some(b)) = (
            endpoint_stable(&c.start, &ids),
            endpoint_stable(&c.end, &ids),
        ) else {
            continue;
        };
        let label = c
            .text
            .as_ref()
            .map(|t| t.content.trim().replace(['|', '\n', '\r'], " "))
            .filter(|text| !text.is_empty());
        let syntax = edge_syntax(&c.style);
        if let Some(label) = label {
            lines.push(format!("  {a} {syntax}|{label}| {b}"));
        } else {
            lines.push(format!("  {a} {syntax} {b}"));
        }
        selected_ids.push(connector.base().id.clone());
    }
    let code = format!("{header}\n{}\n", lines.join("\n"));
    Some((
        EditPlan {
            owner,
            selected: selected_ids,
            stable,
            header,
        },
        code,
    ))
}

fn sanitize_id(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        .collect()
}

/// 把模型返回的子图合回原图（「保留位置」模式）：对上的节点只换文字（位置、尺寸、手工样式与数据都留着），
/// 新增的排在这张图所在层的末尾、落在原选区附近，被删的移除（挂在上面的连接线按删除元素的规矩办）；
/// 未选中的元素不动；整图源码重新排一份（子图与节点标识都保留），一步撤销。
/// `fit` 由命令层给：换了文字的元素按「随文字调整」的规矩重新定高。
pub fn apply_selection_edit(
    page: &Page,
    plan: &EditPlan,
    new: &[Element],
    new_keys: &[Option<String>],
    fit: &dyn Fn(&Page, &mut [Element]),
) -> Option<EditOutcome> {
    if plan.selected.is_empty() || new.is_empty() {
        return None;
    }
    let selected: HashSet<&str> = plan.selected.iter().map(String::as_str).collect();
    let old_selected: Vec<&Element> = plan
        .selected
        .iter()
        .map(|id| page.elements.iter().find(|e| e.base().id == *id))
        .collect::<Option<Vec<_>>>()?;
    if old_selected.iter().any(|e| !editable(page, e)) {
        return None;
    }
    let old_members: Vec<&Element> = page
        .elements
        .iter()
        .filter(|e| member(e, &plan.owner))
        .collect();
    if old_members.is_empty() {
        return None;
    }
    let owner_layer = page
        .elements
        .iter()
        .find(|e| e.base().id == plan.owner)?
        .base()
        .layer_id
        .clone();
    // 新旧选区的中心对齐：模型排出来的整块跟着原选区落
    let selected_owned: Vec<Element> = old_selected.iter().map(|e| (*e).clone()).collect();
    let old_center = ops::elements_center(page, &selected_owned)?;
    let mut scratch = page.clone();
    scratch.elements = new.to_vec();
    let new_center = ops::elements_center(&scratch, new)?;
    let shift = Point::new(old_center.x - new_center.x, old_center.y - new_center.y);
    let moved: Vec<Element> = new
        .iter()
        .map(|e| ops::translate_element(e, shift.x, shift.y))
        .collect();
    let mut compiled_to_final: HashMap<String, String> = HashMap::new();
    let mut matched_old: HashSet<String> = HashSet::new();
    let mut replacements: HashMap<String, Element> = HashMap::new();
    let mut refit: Vec<Element> = Vec::new();
    let mut extras: Vec<Element> = Vec::new();
    let mut final_keys: HashMap<String, String> = HashMap::new();
    let mut selection_ids: Vec<String> = Vec::new();
    // 先认节点：返回的源码里带 `node:<稳定编号>` 的元素对回选中的旧节点，只换文字
    for (index, element) in moved.iter().enumerate() {
        if matches!(element, Element::Connector(_)) {
            continue;
        }
        let compiled_id = element.base().id.clone();
        let key = new_keys.get(index).cloned().flatten();
        let stable = key.as_deref().and_then(|k| k.strip_prefix("node:"));
        let matched = stable
            .and_then(|stable| plan.stable.get(stable))
            .filter(|id| selected.contains(id.as_str()) && !matched_old.contains(id.as_str()))
            .and_then(|old_id| page.elements.iter().find(|e| e.base().id == *old_id))
            .filter(|old| !matches!(old, Element::Connector(_)));
        let Some(old) = matched else {
            let mut fresh = element.clone();
            base_mut(&mut fresh).layer_id.clone_from(&owner_layer);
            let final_id = fresh.base().id.clone();
            compiled_to_final.insert(compiled_id, final_id.clone());
            selection_ids.push(final_id.clone());
            if let Some(key) = key {
                final_keys.insert(final_id, key);
            }
            extras.push(fresh);
            continue;
        };
        let old_id = old.base().id.clone();
        // 没文字的节点对回来的也没文字：不算改动（老版本发出去的标注是它的稳定编号，原样留着也不是加了字）
        let content = node_text(element);
        let blank_kept = node_text(old).trim().is_empty()
            && (content.trim().is_empty() || content.trim() == stable.unwrap_or_default());
        let (merged, resized) = merge_node(old, element, (!blank_kept).then_some(content));
        if resized {
            refit.push(merged.clone());
        }
        compiled_to_final.insert(compiled_id, old_id.clone());
        matched_old.insert(old_id.clone());
        selection_ids.push(old_id.clone());
        // 源码里的节点标识沿用原来的：只换文字不该让整图的标识都变
        final_keys.insert(
            old_id.clone(),
            old.base()
                .mermaid
                .as_ref()
                .and_then(|m| m.key.clone())
                .or(key)
                .unwrap_or_else(|| format!("node:{old_id}")),
        );
        replacements.insert(old_id, merged);
    }
    if !refit.is_empty() {
        fit(page, &mut refit);
        for element in refit {
            if let Some(slot) = replacements.get_mut(&element.base().id) {
                *slot = element;
            }
        }
    }
    // 再认连线：端点先改指最终 id，再按「两端 + 标注」依次认回选中的旧连线
    //（对上的原样留着，手工拐点、线型、避障开关都在）；没对上的当新连线
    let mut kept_connectors: HashSet<String> = HashSet::new();
    for (index, element) in moved.iter().enumerate() {
        let Element::Connector(_) = element else {
            continue;
        };
        let key = new_keys.get(index).cloned().flatten();
        let mut fresh = element.clone();
        if let Element::Connector(connector) = &mut fresh {
            for end in [&mut connector.start, &mut connector.end] {
                if let Endpoint::Port { element_id, .. } = end {
                    if let Some(final_id) = compiled_to_final.get(element_id.as_str()) {
                        *element_id = final_id.clone();
                    }
                }
            }
        }
        let label = connector_label(&fresh);
        let ends = connector_ends(&fresh);
        let matched = page.elements.iter().find(|old| {
            let id = old.base().id.as_str();
            selected.contains(id)
                && !kept_connectors.contains(id)
                && matches!(old, Element::Connector(_))
                && connector_ends(old) == ends
                && connector_label(old) == label
        });
        if let Some(old) = matched {
            let old_id = old.base().id.clone();
            kept_connectors.insert(old_id.clone());
            selection_ids.push(old_id);
            if let Some(key) = key {
                final_keys.insert(old.base().id.clone(), key);
            }
        } else {
            base_mut(&mut fresh).layer_id.clone_from(&owner_layer);
            let final_id = fresh.base().id.clone();
            selection_ids.push(final_id.clone());
            if let Some(key) = key {
                final_keys.insert(final_id, key);
            }
            extras.push(fresh);
        }
    }
    // 被删的：选中但模型没保留的。挂在它们上面的连接线按「删除元素」的规矩跟着删——
    // 只限可见、没锁、没受删除保护的，其余的原位脱开端点（delete_and_clear_cells 一并处理）
    let mut gone: Vec<String> = plan
        .selected
        .iter()
        .filter(|id| !matched_old.contains(*id) && !kept_connectors.contains(*id))
        .cloned()
        .collect();
    gone = ops::with_attached_connectors(page, &gone);
    gone.retain(|id| !matched_old.contains(id) && !kept_connectors.contains(id));
    let gone_ids: Vec<&str> = gone.iter().map(String::as_str).collect();
    let deletion = ops::delete_and_clear_cells(page, &gone_ids, &HashSet::new()).ok()?;
    let deleted: HashSet<String> = deletion
        .elements
        .iter()
        .filter(|change| change.after.is_none())
        .map(|change| change.id.clone())
        .collect();
    let detached: HashMap<String, Element> = deletion
        .elements
        .iter()
        .filter_map(|change| {
            change
                .after
                .clone()
                .map(|element| (change.id.clone(), element))
        })
        .collect();
    // 新元素排在这张图所在层的最后（页面元素按层分段，不能插进别的层的段里）
    let insert_at = page
        .elements
        .iter()
        .rposition(|e| e.base().layer_id == owner_layer);
    let mut after: Vec<Element> = Vec::with_capacity(page.elements.len() + extras.len());
    for (index, element) in page.elements.iter().enumerate() {
        let id = element.base().id.as_str();
        if let Some(replacement) = replacements.remove(id) {
            after.push(replacement);
        } else if deleted.contains(id) {
            // 删掉
        } else if let Some(updated) = detached.get(id) {
            after.push(updated.clone());
        } else {
            after.push(element.clone());
        }
        if Some(index) == insert_at {
            after.append(&mut extras);
        }
    }
    after.extend(extras);
    // 归属这张图的最终元素
    let old_member_ids: HashSet<&str> = old_members.iter().map(|e| e.base().id.as_str()).collect();
    let mut member_ids: HashSet<String> = HashSet::new();
    for element in &after {
        let id = element.base().id.clone();
        if old_member_ids.contains(id.as_str())
            || selection_ids.contains(&id)
            || element
                .base()
                .mermaid
                .as_ref()
                .is_some_and(|m| m.owner == plan.owner)
        {
            member_ids.insert(id);
        }
    }
    if member_ids.is_empty() {
        return None;
    }
    let new_owner =
        if member_ids.contains(&plan.owner) && after.iter().any(|e| e.base().id == plan.owner) {
            plan.owner.clone()
        } else {
            after
                .iter()
                .find(|e| member_ids.contains(&e.base().id))?
                .base()
                .id
                .clone()
        };
    // 重新排一份整图源码：子图按容器框的嵌套写成 subgraph 块，节点沿用原来的标识（新节点用模型给的），
    // 边按端点连起来；标识撞车的加后缀
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut frame_source: HashMap<String, String> = HashMap::new();
    for element in &after {
        let id = element.base().id.clone();
        if member_ids.contains(&id) && is_cluster_frame(element) {
            frame_source.insert(
                id.clone(),
                unique_id(&format!("c{}", frame_source.len() + 1), &mut used_ids),
            );
        }
    }
    let mut node_source: HashMap<String, String> = HashMap::new();
    for element in &after {
        if !member_ids.contains(&element.base().id) || !is_source_node(element) {
            continue;
        }
        let id = element.base().id.clone();
        let hint = final_keys
            .get(&id)
            .and_then(|k| k.strip_prefix("node:"))
            .map(str::to_string)
            .or_else(|| {
                element
                    .base()
                    .mermaid
                    .as_ref()
                    .and_then(|m| m.key.as_deref())
                    .and_then(|k| k.strip_prefix("node:"))
                    .map(str::to_string)
            })
            .map(|raw| sanitize_id(&raw))
            .filter(|raw| !raw.is_empty());
        let base = hint.unwrap_or_else(|| format!("n{}", node_source.len() + 1));
        node_source.insert(id, unique_id(&base, &mut used_ids));
    }
    let header = flowchart_header(&plan.header).unwrap_or_else(|| "flowchart TD".to_string());
    let mut lines: Vec<String> = Vec::new();
    emit_scope(
        &after,
        &member_ids,
        &node_source,
        &frame_source,
        None,
        "  ",
        &mut lines,
    );
    let mut edge_index = 0usize;
    for element in &after {
        if !member_ids.contains(&element.base().id) {
            continue;
        }
        let Element::Connector(connector) = element else {
            continue;
        };
        let end_id = |end: &Endpoint| match end {
            Endpoint::Port { element_id, .. } => node_source
                .get(element_id)
                .or_else(|| frame_source.get(element_id))
                .cloned(),
            _ => None,
        };
        let (Some(a), Some(b)) = (end_id(&connector.start), end_id(&connector.end)) else {
            continue;
        };
        let label = connector
            .text
            .as_ref()
            .map(|t| t.content.trim().replace(['|', '\n', '\r'], " "))
            .filter(|text| !text.is_empty());
        let syntax = edge_syntax(&connector.style);
        if let Some(label) = label {
            lines.push(format!("  {a} {syntax}|{label}| {b}"));
        } else {
            lines.push(format!("  {a} {syntax} {b}"));
        }
        final_keys.insert(element.base().id.clone(), format!("edge:{edge_index}"));
        edge_index += 1;
    }
    // 新式节点语法（`a@{ … }`）只有整理过才进得了编译器：存传统写法，原地重生成 / 套用版本直接 build 就行
    let code = super::tidy(&format!("{header}\n{}\n", lines.join("\n"))).code;
    // 给所有成员重新挂成员信息与稳定键（所有者是原文的落点）
    let count = member_ids.len();
    for element in &mut after {
        let id = element.base().id.clone();
        if !member_ids.contains(&id) {
            continue;
        }
        let key = if let Some(source) = node_source.get(&id) {
            Some(format!("node:{source}"))
        } else if let Some(key) = final_keys.get(&id) {
            Some(key.clone())
        } else {
            element.base().mermaid.as_ref().and_then(|m| m.key.clone())
        };
        let code = (id == new_owner).then(|| code.clone());
        base_mut(element).mermaid = Some(Box::new(MermaidMember {
            owner: new_owner.clone(),
            count,
            code,
            key,
        }));
    }
    let change = ops::diff_elements(&page.id, &page.elements, &after);
    selection_ids.retain(|id| after.iter().any(|e| &e.base().id == id));
    selection_ids.dedup();
    Some(EditOutcome {
        change,
        selection: selection_ids,
        owner: new_owner,
        code,
    })
}

fn unique_id(base: &str, used: &mut HashSet<String>) -> String {
    let mut candidate = base.to_string();
    let mut suffix = 2;
    while !used.insert(candidate.clone()) {
        candidate = format!("{base}_{suffix}");
        suffix += 1;
    }
    candidate
}

fn node_text(element: &Element) -> String {
    match element {
        Element::Shape(shape) => shape
            .text
            .as_ref()
            .map(|t| t.content.clone())
            .unwrap_or_default(),
        Element::Text(text) => text.text.content.clone(),
        _ => String::new(),
    }
}

fn is_cluster_frame(element: &Element) -> bool {
    matches!(element, Element::Shape(shape) if shape.shape == ShapeKind::Container)
}

fn is_source_node(element: &Element) -> bool {
    match element {
        Element::Shape(shape) => shape.shape != ShapeKind::Container,
        Element::Text(text) => text.base.container_id.is_none(),
        Element::Connector(_) => false,
        Element::Image(_) => true,
    }
}

/// 一行节点语句：`标识@{ shape, label, stencil }`；没文字的写空标注（重排出来还是没有文字）。
fn node_line(element: &Element, source: &str, pad: &str) -> String {
    let (shape, stencil, label) = match element {
        Element::Shape(shape) => (
            shape.shape.id().to_string(),
            shape.stencil.clone(),
            node_text(element),
        ),
        Element::Text(text) => ("rectangle".to_string(), None, text.text.content.clone()),
        _ => ("rectangle".to_string(), None, String::new()),
    };
    let mut spec = format!(
        "shape: \"{shape}\", label: \"{}\"",
        quote_label(label.trim())
    );
    if let Some(stencil) = stencil {
        spec.push_str(&format!(", stencil: \"{stencil}\""));
    }
    format!("{pad}{source}@{{ {spec} }}")
}

/// 连线的写法：虚线 `-.-`、实线 `--`，终点箭头 `>` / 圆头 `o`，起点带箭头加 `<`。
fn edge_syntax(style: &LineStyle) -> String {
    let body = if style.dash == DashStyle::Solid {
        "--"
    } else {
        "-.-"
    };
    let end = match style.end_arrow {
        Arrowhead::None => "",
        Arrowhead::Circle => "o",
        _ => ">",
    };
    let begin = if style.begin_arrow == Arrowhead::None {
        ""
    } else {
        "<"
    };
    format!("{begin}{body}{end}")
}

/// 写出一个作用域里的语句（`parent` 为 `None` 是顶层）：子图框写成 `subgraph … end` 并递归写它的成员，
/// 其余节点各写一行。框的嵌套跟元素的 `container_id` 走，子图标题取框里第一个文字块。
fn emit_scope(
    after: &[Element],
    member_ids: &HashSet<String>,
    node_source: &HashMap<String, String>,
    frame_source: &HashMap<String, String>,
    parent: Option<&str>,
    pad: &str,
    lines: &mut Vec<String>,
) {
    for element in after {
        let id = element.base().id.as_str();
        if !member_ids.contains(id) {
            continue;
        }
        let container = element.base().container_id.as_deref();
        let inside = match parent {
            // 顶层：没有上层，或者上层不是这张图里的子图框
            None => container.is_none_or(|c| !frame_source.contains_key(c)),
            Some(parent) => container == Some(parent),
        };
        if !inside {
            continue;
        }
        if let Some(source) = frame_source.get(id) {
            let title = after
                .iter()
                .find(|e| {
                    member_ids.contains(&e.base().id)
                        && matches!(e, Element::Text(_))
                        && e.base().container_id.as_deref() == Some(id)
                })
                .map(node_text)
                .unwrap_or_default();
            lines.push(format!(
                "{pad}subgraph {source}[\"{}\"]",
                quote_label(title.trim())
            ));
            emit_scope(
                after,
                member_ids,
                node_source,
                frame_source,
                Some(id),
                &format!("{pad}  "),
                lines,
            );
            lines.push(format!("{pad}end"));
        } else if is_source_node(element) {
            if let Some(source) = node_source.get(id) {
                lines.push(node_line(element, source, pad));
            }
        }
    }
}

/// 对上的节点：以旧元素为底（位置、手工样式、数据、连接点全都留着），只把文字换成模型给的；
/// 文字变了尺寸才跟新排版走（中心不动）。子图框的尺寸由内容定，不跟文字改。
fn merge_node(old: &Element, new: &Element, content: Option<String>) -> (Element, bool) {
    let mut merged = old.clone();
    let Some(content) = content else {
        return (merged, false);
    };
    if matches!(old, Element::Image(_)) || node_text(old) == content {
        return (merged, false);
    }
    set_node_text(&mut merged, new, &content);
    if is_cluster_frame(old) {
        return (merged, false);
    }
    let center = element_center(old.base());
    let (width, height) = (new.base().width, new.base().height);
    let base = base_mut(&mut merged);
    base.width = width;
    base.height = height;
    base.x = center.x - width / 2.0;
    base.y = center.y - height / 2.0;
    (merged, true)
}

fn set_node_text(element: &mut Element, new: &Element, content: &str) {
    match element {
        Element::Shape(shape) => match &mut shape.text {
            Some(text) => text.content = content.to_string(),
            None => {
                if let Element::Shape(next) = new {
                    if let Some(text) = &next.text {
                        shape.text = Some(text.clone());
                    }
                }
            }
        },
        Element::Text(text) => text.text.content = content.to_string(),
        _ => {}
    }
}

fn has_extra_data(e: &Element) -> bool {
    match e {
        Element::Image(_) => true,
        Element::Shape(s) => {
            s.sheet_formulas.is_some()
                || s.smart.is_some()
                || s.part.is_some()
                || s.task.is_some()
                || s.table_cell.is_some()
                || s.data_rule.is_some()
                || s.photo.is_some()
                || !s.ports.is_empty()
        }
        _ => false,
    }
}

pub fn regenerate(
    doc: &Document,
    page: &Page,
    selection: &[String],
    owner: &str,
    new: &[Element],
) -> Option<(ops::ChangeSet, Vec<String>)> {
    let old: Vec<_> = page
        .elements
        .iter()
        .filter(|e| member(e, owner))
        .cloned()
        .collect();
    let anchor = old.iter().find(|e| e.base().id == owner)?;
    let origin = anchor.base().mermaid.as_ref()?;
    let ids: HashSet<_> = old.iter().map(|e| e.base().id.as_str()).collect();
    if selection.is_empty()
        || !selection.iter().all(|id| ids.contains(id.as_str()))
        || origin.code.is_none()
        || ids.len() != origin.count
        || old.len() != origin.count
    {
        return None;
    }
    let layer = &anchor.base().layer_id;
    let groups: HashSet<_> = old
        .iter()
        .filter_map(|e| e.base().group_id.as_deref())
        .collect();
    let inside = |id: &str| ids.contains(id);
    let targets = |url: &str| {
        url.starts_with("#draw?page=")
            && url
                .split('&')
                .any(|arg| arg.strip_prefix("shape=").is_some_and(inside))
    };
    for p in &doc.pages {
        for e in &p.elements {
            let b = e.base();
            if b.link.as_ref().is_some_and(|l| {
                targets(&l.url) || l.links.iter().flatten().any(|entry| targets(&entry.url))
            }) {
                return None;
            }
            if p.id != page.id {
                continue;
            }
            let ours = inside(&b.id);
            if !ours && crate::engine::symbol_sheet::references(e, &ids) {
                return None;
            }
            if ours
                && (!layers::allows_edit(page, e)
                    || b.locked
                    || !b.protection.is_empty()
                    || b.layer_id != *layer
                    || b.attachments.is_some()
                    || b.note.is_some()
                    || b.note_content.is_some()
                    || b.link.is_some()
                    || b.properties.is_some()
                    || b.timeline.is_some()
                    || has_extra_data(e))
            {
                return None;
            }
            if !ours && b.group_id.as_deref().is_some_and(|g| groups.contains(g)) {
                return None;
            }
            if b.container_id
                .as_deref()
                .is_some_and(|id| inside(id) != ours)
            {
                return None;
            }
            if let Element::Connector(c) = e {
                for end in [&c.start, &c.end] {
                    if matches!(end,Endpoint::Port{element_id,..} if inside(element_id)!=ours) {
                        return None;
                    }
                }
            }
        }
    }
    let target = ops::elements_center(page, &old)?;
    let mut scratch = page.clone();
    scratch.elements = new.to_vec();
    let center = ops::elements_center(&scratch, new)?;
    let mut after = Vec::new();
    let mut inserted = false;
    for e in &page.elements {
        if !member(e, owner) {
            after.push(e.clone());
        } else if !inserted {
            inserted = true;
            for item in new {
                let mut moved =
                    ops::translate_element(item, target.x - center.x, target.y - center.y);
                base_mut(&mut moved).layer_id.clone_from(layer);
                after.push(moved);
            }
        }
    }
    Some((
        ops::diff_elements(&page.id, &page.elements, &after),
        new.iter().map(|e| e.base().id.clone()).collect(),
    ))
}

/// 整张代码图的「尽力替换」（套用历史版本用）：所有者还在就替换它当前页上的全部成员，
/// 不要求成员齐全（用户可能删改过组内节点）；引用到组外的成员或受保护时不动。
pub fn regenerate_any(
    page: &Page,
    owner: &str,
    new: &[Element],
) -> Option<(ops::ChangeSet, Vec<String>)> {
    let old: Vec<_> = page
        .elements
        .iter()
        .filter(|e| member(e, owner))
        .cloned()
        .collect();
    let anchor = old.iter().find(|e| e.base().id == owner)?;
    if anchor.base().mermaid.as_ref()?.code.is_none() || old.is_empty() {
        return None;
    }
    let ids: HashSet<_> = old.iter().map(|e| e.base().id.as_str()).collect();
    if !layers::allows_edit(page, anchor)
        || anchor.base().locked
        || !anchor.base().protection.is_empty()
        || old.iter().any(|e| {
            !layers::allows_edit(page, e) || e.base().locked || !e.base().protection.is_empty()
        })
    {
        return None;
    }
    // 组外元素不能还钉在这些成员上
    for element in &page.elements {
        if ids.contains(element.base().id.as_str()) {
            continue;
        }
        if let Element::Connector(c) = element {
            for end in [&c.start, &c.end] {
                if matches!(end, Endpoint::Port { element_id, .. } if ids.contains(element_id.as_str()))
                {
                    return None;
                }
            }
        }
    }
    let target = ops::elements_center(page, &old)?;
    let mut scratch = page.clone();
    scratch.elements = new.to_vec();
    let center = ops::elements_center(&scratch, new)?;
    let layer = &anchor.base().layer_id;
    let mut after = Vec::new();
    let mut inserted = false;
    for e in &page.elements {
        if !member(e, owner) {
            after.push(e.clone());
        } else if !inserted {
            inserted = true;
            for item in new {
                let mut moved =
                    ops::translate_element(item, target.x - center.x, target.y - center.y);
                base_mut(&mut moved).layer_id.clone_from(layer);
                after.push(moved);
            }
        }
    }
    Some((
        ops::diff_elements(&page.id, &page.elements, &after),
        new.iter().map(|e| e.base().id.clone()).collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{
        mermaid::{build, MermaidStyle},
        model::{ElementLink, PageSize},
        text::FakeMeasurer,
    };

    fn text_of(element: &Element) -> String {
        match element {
            Element::Shape(shape) => shape
                .text
                .as_ref()
                .map(|t| t.content.clone())
                .unwrap_or_default(),
            Element::Text(text) => text.text.content.clone(),
            Element::Connector(connector) => connector
                .text
                .as_ref()
                .map(|t| t.content.clone())
                .unwrap_or_default(),
            Element::Image(_) => String::new(),
        }
    }

    fn elements(code: &str) -> Vec<Element> {
        let mut graph = build(code, &FakeMeasurer, &MermaidStyle::default());
        assert!(graph.issues.is_empty());
        attach_source_with_keys(&mut graph.elements, code.into(), &[]);
        graph.elements
    }
    fn document() -> Document {
        let mut doc = Document::new(
            "source",
            PageSize {
                width: 840.,
                height: 600.,
            },
        );
        doc.pages[0].elements = elements("graph LR\nA-->B");
        doc
    }
    #[test]
    fn regenerating_a_complete_copy_leaves_the_original_alone() {
        let mut doc = document();
        let page = &mut doc.pages[0];
        let original = page.elements.clone();
        let copy = ops::clone_elements(page, &original, 230., 120.);
        let center = ops::elements_center(page, &copy[..2]).unwrap();
        page.elements.extend(copy.clone());
        let (owner, code) = selected_source(page, &[&copy[2]]).unwrap();
        assert_eq!(code, "graph LR\nA-->B");
        assert_eq!(owner, copy[0].base().id);
        assert!(selected_source(page, &[&original[1], &copy[0]]).is_none());
        let before = doc.clone();
        let new = elements("graph LR\nX-->Y-->Z");
        let (change, _) = regenerate(
            &doc,
            &doc.pages[0],
            &[copy[1].base().id.clone()],
            &owner,
            &new,
        )
        .unwrap();
        change.apply(&mut doc).unwrap();
        let page = &doc.pages[0];
        assert_eq!(&page.elements[..3], original.as_slice());
        assert_eq!(page.elements.len(), 8);
        assert_eq!(
            ops::elements_center(page, &page.elements[3..]).unwrap(),
            center
        );
        change.invert().apply(&mut doc).unwrap();
        assert_eq!(doc, before);
    }
    #[test]
    fn replacements_reject_missing_members_and_external_dependencies() {
        let base = document();
        let owner = base.pages[0].elements[0].base().id.clone();
        let new = elements("graph LR\nX-->Z");
        let blocked = |doc: &Document| {
            assert!(regenerate(
                doc,
                &doc.pages[0],
                std::slice::from_ref(&owner),
                &owner,
                &new
            )
            .is_none())
        };
        let mut doc = base.clone();
        doc.pages[0].elements.pop();
        blocked(&doc);
        let mut doc = base.clone();
        base_mut(&mut doc.pages[0].elements[1]).locked = true;
        blocked(&doc);
        let mut doc = base.clone();
        base_mut(&mut doc.pages[0].elements[1]).note = Some("保留".into());
        blocked(&doc);
        let mut doc = base.clone();
        let mut wire = doc.pages[0].elements[2].clone();
        base_mut(&mut wire).id = "outside".into();
        base_mut(&mut wire).mermaid = None;
        doc.pages[0].elements.push(wire);
        blocked(&doc);
        let mut doc = base.clone();
        let mut other = Page::new("links", doc.pages[0].size);
        other.elements = elements("graph TD\nJump");
        base_mut(&mut other.elements[0]).link = Some(ElementLink {
            link_click: None,
            url: format!("#draw?page={}&shape={owner}", doc.pages[0].id),
            links: None,
            actions: None,
        });
        doc.pages.push(other);
        blocked(&doc);
    }

    #[test]
    fn a_selected_subgraph_is_sent_with_stable_ids_and_merged_back_keeping_position_and_style() {
        let mut doc = Document::new(
            "selection",
            PageSize {
                width: 840.,
                height: 600.,
            },
        );
        let code = "flowchart TD\n  a[开始] --> b[审核]\n  b --> c[结束]\n";
        let mut built = build(code, &FakeMeasurer, &MermaidStyle::default());
        assert!(built.issues.is_empty(), "{:?}", built.issues);
        attach_source_with_keys(&mut built.elements, code.into(), &built.keys);
        doc.pages[0].elements = built.elements;
        // 给 a 手工改个样式、挪个位置（局部改图要保留）
        let a = doc.pages[0]
            .elements
            .iter()
            .find(|e| e.base().mermaid.as_ref().and_then(|m| m.key.as_deref()) == Some("node:a"))
            .unwrap()
            .base()
            .id
            .clone();
        let b = doc.pages[0]
            .elements
            .iter()
            .find(|e| e.base().mermaid.as_ref().and_then(|m| m.key.as_deref()) == Some("node:b"))
            .unwrap()
            .base()
            .id
            .clone();
        let c = doc.pages[0]
            .elements
            .iter()
            .find(|e| e.base().mermaid.as_ref().and_then(|m| m.key.as_deref()) == Some("node:c"))
            .unwrap()
            .base()
            .id
            .clone();
        let ab = doc.pages[0]
            .elements
            .iter()
            .find(|e| {
                connector_ends(e) == (Some(a.clone()), Some(b.clone()))
                    || connector_ends(e) == (Some(b.clone()), Some(a.clone()))
            })
            .unwrap()
            .base()
            .id
            .clone();
        let (a_center, b_center, c_center) = {
            let page = &mut doc.pages[0];
            for element in &mut page.elements {
                if element.base().id == a {
                    if let Element::Shape(shape) = element {
                        shape.style.fill.color = Some("#ff0000".into());
                        shape.base.x += 40.;
                        shape.base.y += 25.;
                    }
                }
            }
            let center = |id: &str| {
                let base = page
                    .elements
                    .iter()
                    .find(|e| e.base().id == id)
                    .unwrap()
                    .base();
                Point::new(base.x + base.width / 2., base.y + base.height / 2.)
            };
            (center(&a), center(&b), center(&c))
        };
        let page = doc.pages[0].clone();
        let selection = vec![a.clone(), b.clone(), ab.clone()];
        let (plan, sub) = edit_subgraph(&page, &selection).expect("选中的是同一张代码图");
        assert_eq!(plan.owner, a);
        assert_eq!(plan.stable.get("n1").map(String::as_str), Some(a.as_str()));
        assert_eq!(plan.stable.get("n2").map(String::as_str), Some(b.as_str()));
        assert!(sub.contains("n1@{"), "{sub}");
        assert!(sub.contains("n2@{"), "{sub}");
        assert!(sub.contains("开始") && sub.contains("审核"), "{sub}");
        // 子图本身也是可画的 Mermaid
        let subset = build(
            &crate::engine::mermaid::tidy(&sub).code,
            &FakeMeasurer,
            &MermaidStyle::default(),
        );
        assert!(subset.issues.is_empty(), "{:?}\n{sub}", subset.issues);
        // 模型只改选中的子图：b 改名、加 n3；a/b 的稳定编号保留
        let reply = "flowchart TD\n  n1@{ shape: \"rectangle\", label: \"开始\" }\n  n2@{ shape: \"rectangle\", label: \"复核\" }\n  n3@{ shape: \"rectangle\", label: \"归档\" }\n  n1 --> n2\n  n2 --> n3\n";
        let next = build(
            &crate::engine::mermaid::tidy(reply).code,
            &FakeMeasurer,
            &MermaidStyle::default(),
        );
        assert!(next.issues.is_empty(), "{:?}", next.issues);
        let outcome = apply_selection_edit(&page, &plan, &next.elements, &next.keys, &|_, _| {})
            .expect("亮选中的图可以合回");
        let mut after_doc = doc.clone();
        outcome.change.apply(&mut after_doc).unwrap();
        let after = &after_doc.pages[0];
        let find_id = |id: &str| after.elements.iter().find(|e| e.base().id == id);
        // a 保留 id、中心位置和手工样式，只更新文字（仍为「开始」）
        let a_now = find_id(&a).expect("a 还在");
        let a_base = a_now.base();
        assert!((a_base.x + a_base.width / 2. - a_center.x).abs() < 0.01);
        assert!((a_base.y + a_base.height / 2. - a_center.y).abs() < 0.01);
        if let Element::Shape(shape) = a_now {
            assert_eq!(shape.style.fill.color.as_deref(), Some("#ff0000"));
        }
        // b 保留 id 与位置，文字换成新文字；c（没选中）原样不动
        let b_now = find_id(&b).expect("b 还在");
        assert_eq!(text_of(a_now), "开始");
        assert_eq!(text_of(b_now), "复核");
        let b_base = b_now.base();
        assert!((b_base.x + b_base.width / 2. - b_center.x).abs() < 0.01);
        assert!((b_base.y + b_base.height / 2. - b_center.y).abs() < 0.01);
        let c_now = find_id(&c).expect("c 还在");
        let c_base = c_now.base();
        assert!((c_base.x + c_base.width / 2. - c_center.x).abs() < 0.01);
        assert!((c_base.y + c_base.height / 2. - c_center.y).abs() < 0.01);
        // 新节点「归档」是新 id，位于原图区域附近
        let added = after
            .elements
            .iter()
            .find(|e| text_of(e) == "归档")
            .expect("新节点插入");
        assert!(added.base().id != a && added.base().id != b && added.base().id != c);
        // 整图源码已更新（含新文字与未选中的「结束」）；旧连线 id 保留
        let source = after
            .elements
            .iter()
            .find_map(|e| e.base().mermaid.as_ref().and_then(|m| m.code.clone()))
            .expect("更新后的整图源码");
        assert!(
            source.contains("复核") && source.contains("归档") && source.contains("结束"),
            "{source}"
        );
        assert!(find_id(&ab).is_some(), "两端与标注没变的旧连线保留 id");
        // 撤销把整次局部改图一步还原
        let mut undone = after_doc.clone();
        outcome.change.invert().apply(&mut undone).unwrap();
        assert_eq!(undone, doc);
    }

    /// 带稳定键的编译结果（局部改图靠键认「对上的」节点）。
    fn compiled(code: &str) -> Vec<Element> {
        let mut graph = build(code, &FakeMeasurer, &MermaidStyle::default());
        assert!(graph.issues.is_empty(), "{:?}", graph.issues);
        attach_source_with_keys(&mut graph.elements, code.into(), &graph.keys);
        graph.elements
    }

    fn key_of(element: &Element) -> Option<&str> {
        element
            .base()
            .mermaid
            .as_ref()
            .and_then(|m| m.key.as_deref())
    }

    fn id_of(page: &Page, key: &str) -> String {
        page.elements
            .iter()
            .find(|e| key_of(e) == Some(key))
            .unwrap_or_else(|| panic!("没有 {key}"))
            .base()
            .id
            .clone()
    }

    fn reply(code: &str) -> (Vec<Element>, Vec<Option<String>>) {
        let next = build(
            &crate::engine::mermaid::tidy(code).code,
            &FakeMeasurer,
            &MermaidStyle::default(),
        );
        assert!(next.issues.is_empty(), "{:?}\n{code}", next.issues);
        (next.elements, next.keys)
    }

    fn source_of(page: &Page) -> String {
        page.elements
            .iter()
            .find_map(|e| e.base().mermaid.as_ref().and_then(|m| m.code.clone()))
            .expect("整图源码")
    }

    fn external_connector(to: &str, protected: bool) -> Element {
        let mut base = crate::engine::model::ElementBase::new(0.0, 0.0, 0.0, 0.0);
        base.protection.delete = protected;
        Element::Connector(crate::engine::model::ConnectorElement {
            base,
            connector: crate::engine::model::ConnectorKind::Straight,
            start: Endpoint::Port {
                element_id: to.to_string(),
                port: crate::engine::model::PortRef::Auto,
            },
            end: Endpoint::Free {
                point: Point::new(700.0, 80.0),
            },
            waypoints: Vec::new(),
            style: crate::engine::model::LineStyle::default(),
            text: None,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        })
    }

    #[test]
    fn a_local_edit_keeps_subgraphs_original_ids_and_edge_styles_in_the_source() {
        let mut doc = document();
        let code = "flowchart LR\n  subgraph grp[处理]\n    a[开始] --> b[审核]\n  end\n  b -.-> c[结束]\n";
        doc.pages[0].elements = compiled(code);
        let page = doc.pages[0].clone();
        let (a, b, ab) = (
            id_of(&page, "node:a"),
            id_of(&page, "node:b"),
            id_of(&page, "edge:0"),
        );
        let (plan, sub) =
            edit_subgraph(&page, &[a.clone(), b.clone(), ab.clone()]).expect("流程图可以局部改");
        assert!(sub.contains("n1 --> n2"), "{sub}");
        assert!(!sub.contains("结束"), "没选中的节点不发给模型：{sub}");
        // 模型：b 改名、加一个节点
        let (next, keys) = reply(
            "flowchart LR\n  n1@{ shape: \"rectangle\", label: \"开始\" }\n  n2@{ shape: \"rectangle\", label: \"复核\" }\n  n3@{ shape: \"rectangle\", label: \"归档\" }\n  n1 -.-> n2\n  n2 --> n3\n",
        );
        let outcome = apply_selection_edit(&page, &plan, &next, &keys, &|_, _| {}).unwrap();
        let mut after_doc = doc.clone();
        outcome.change.apply(&mut after_doc).unwrap();
        let after = &after_doc.pages[0];
        let source = source_of(after);
        // 源码：子图还在、里面的节点仍写在块里、节点沿用原标识、虚线还是虚线
        let sub_start = source.find("subgraph c1[\"处理\"]").expect(&source);
        let sub_end = source.find("\n  end").expect(&source);
        let a_at = source.find("\n    a[\"开始\"]").expect(&source);
        assert!(sub_start < a_at && a_at < sub_end, "{source}");
        let b_at = source.find("\n    b[\"复核\"]").expect(&source);
        assert!(sub_start < b_at && b_at < sub_end, "{source}");
        let c_at = source.find("\n  c[\"结束\"]").expect(&source);
        assert!(c_at > sub_end, "{source}");
        assert!(
            source.contains("b -.-> c")
                && source.contains("n3[\"归档\"]")
                && source.contains("b --> n3"),
            "{source}"
        );
        // 重排这份源码没有问题，子图关系与线型都还原
        let rebuilt = build(&source, &FakeMeasurer, &MermaidStyle::default());
        assert!(rebuilt.issues.is_empty(), "{:?}\n{source}", rebuilt.issues);
        let node = |key: &str| by_key(&rebuilt.elements, &rebuilt.keys, key);
        assert!(node("node:a").unwrap().base().container_id.is_some());
        assert!(node("node:b").unwrap().base().container_id.is_some());
        assert!(node("node:c").unwrap().base().container_id.is_none());
        assert!(node("node:n3").unwrap().base().container_id.is_none());
        let dashed = rebuilt.elements.iter().any(|e| {
            matches!(e, Element::Connector(c) if c.style.dash != crate::engine::model::DashStyle::Solid)
        });
        assert!(dashed, "虚线没有丢");
        // 页面上：没选中的 c 原样不动，撤销一步还原
        let c = id_of(&page, "node:c");
        let before_c = page.elements.iter().find(|e| e.base().id == c).unwrap();
        let after_c = after.elements.iter().find(|e| e.base().id == c).unwrap();
        assert_eq!(before_c.base().x, after_c.base().x);
        let mut undone = after_doc.clone();
        outcome.change.invert().apply(&mut undone).unwrap();
        assert_eq!(undone, doc);
    }

    fn by_key<'a>(
        elements: &'a [Element],
        keys: &[Option<String>],
        key: &str,
    ) -> Option<&'a Element> {
        elements
            .iter()
            .zip(keys)
            .find(|(element, element_key)| {
                element_key.as_deref() == Some(key) || key_of(element) == Some(key)
            })
            .map(|(element, _)| element)
    }

    #[test]
    fn matched_nodes_keep_their_own_data_and_blank_nodes_stay_blank() {
        let mut doc = document();
        let code = "flowchart TD\n  subgraph grp[处理]\n    a[开始] --> b[\"\"]\n  end\n";
        let mut elements = compiled(code);
        let a = elements
            .iter()
            .find(|e| key_of(e) == Some("node:a"))
            .unwrap()
            .base()
            .id
            .clone();
        // 手工数据：悬停提示、手工拐点、关掉避障；另有一条挂在 a 上、受删除保护的外部连线
        for element in &mut elements {
            if element.base().id == a {
                base_mut(element).tooltip = Some("提示".into());
            }
            if key_of(element) == Some("edge:0") {
                let Element::Connector(connector) = element else {
                    unreachable!()
                };
                connector.avoid = false;
                connector.waypoints.push(Point::new(300.0, 50.0));
            }
        }
        let outside = external_connector(&a, true);
        let outside_id = outside.base().id.clone();
        elements.push(outside);
        doc.pages[0].elements = elements;
        let page = doc.pages[0].clone();
        let (b, ab) = (id_of(&page, "node:b"), id_of(&page, "edge:0"));
        let (plan, sub) = edit_subgraph(&page, &[a.clone(), b.clone(), ab.clone()]).unwrap();
        assert!(sub.contains("label: \"\""), "没文字的节点发空标注：{sub}");
        let (next, keys) = reply(
            "flowchart TD\n  n1@{ shape: \"rectangle\", label: \"开始\" }\n  n2@{ shape: \"rectangle\", label: \"\" }\n  n1 --> n2\n",
        );
        let outcome = apply_selection_edit(&page, &plan, &next, &keys, &|_, _| {}).unwrap();
        let mut after_doc = doc.clone();
        outcome.change.apply(&mut after_doc).unwrap();
        let after = &after_doc.pages[0];
        let find = |id: &str| after.elements.iter().find(|e| e.base().id == id).unwrap();
        assert_eq!(find(&a).base().tooltip.as_deref(), Some("提示"), "提示没丢");
        let Element::Connector(connector) = find(&ab) else {
            unreachable!()
        };
        assert!(!connector.avoid, "避障开关没丢");
        assert_eq!(connector.waypoints.len(), 1, "手工拐点没丢");
        let Element::Shape(blank) = find(&b) else {
            unreachable!()
        };
        assert!(blank.text.is_none(), "没文字的节点还是没文字");
        let source = source_of(after);
        assert!(
            source.contains("b[\"\""),
            "没文字的节点存成空标注：{source}"
        );
        assert!(find(&outside_id).base().id == outside_id, "外部连线还在");
    }

    #[test]
    fn removing_a_node_keeps_a_protected_attached_connector_and_detaches_its_end() {
        let mut doc = document();
        let code = "flowchart TD\n  a[开始] --> b[结束]\n";
        let mut elements = compiled(code);
        let a = elements
            .iter()
            .find(|e| key_of(e) == Some("node:a"))
            .unwrap()
            .base()
            .id
            .clone();
        let outside = external_connector(&a, true);
        let outside_id = outside.base().id.clone();
        elements.push(outside);
        doc.pages[0].elements = elements;
        let page = doc.pages[0].clone();
        let b = id_of(&page, "node:b");
        let (plan, _) = edit_subgraph(&page, &[a.clone(), b.clone()]).unwrap();
        // 模型把 a 删了
        let (next, keys) = reply("flowchart TD\n  n2@{ shape: \"rectangle\", label: \"结束\" }\n");
        let outcome = apply_selection_edit(&page, &plan, &next, &keys, &|_, _| {}).unwrap();
        let mut after_doc = doc.clone();
        outcome.change.apply(&mut after_doc).unwrap();
        let after = &after_doc.pages[0];
        assert!(after.elements.iter().all(|e| e.base().id != a), "a 删掉了");
        let Some(Element::Connector(kept)) =
            after.elements.iter().find(|e| e.base().id == outside_id)
        else {
            panic!("受删除保护的连线不能跟着删");
        };
        assert!(matches!(kept.start, Endpoint::Free { .. }), "端点原位脱开");
        // 没受保护的外部连线跟着节点一起删
        let mut doc = document();
        let mut elements = compiled(code);
        let a = elements
            .iter()
            .find(|e| key_of(e) == Some("node:a"))
            .unwrap()
            .base()
            .id
            .clone();
        let plain = external_connector(&a, false);
        let plain_id = plain.base().id.clone();
        elements.push(plain);
        doc.pages[0].elements = elements;
        let page = doc.pages[0].clone();
        let b = id_of(&page, "node:b");
        let (plan, _) = edit_subgraph(&page, &[a.clone(), b]).unwrap();
        let (next, keys) = reply("flowchart TD\n  n2@{ shape: \"rectangle\", label: \"结束\" }\n");
        let outcome = apply_selection_edit(&page, &plan, &next, &keys, &|_, _| {}).unwrap();
        let mut after_doc = doc.clone();
        outcome.change.apply(&mut after_doc).unwrap();
        assert!(after_doc.pages[0]
            .elements
            .iter()
            .all(|e| e.base().id != plain_id));
    }

    #[test]
    fn a_subgraph_title_stays_a_text_box() {
        let mut doc = document();
        doc.pages[0].elements =
            compiled("flowchart TD\n  subgraph grp[处理]\n    a[开始]\n  end\n");
        let page = doc.pages[0].clone();
        let title = id_of(&page, "title:1");
        let (plan, sub) = edit_subgraph(&page, std::slice::from_ref(&title)).unwrap();
        assert!(
            sub.contains("n1@{ shape: \"rectangle\", label: \"处理\" }"),
            "{sub}"
        );
        let (next, keys) = reply("flowchart TD\n  n1@{ shape: \"rectangle\", label: \"流程\" }\n");
        let outcome = apply_selection_edit(&page, &plan, &next, &keys, &|_, _| {}).unwrap();
        let mut after_doc = doc.clone();
        outcome.change.apply(&mut after_doc).unwrap();
        let after = &after_doc.pages[0];
        let Some(Element::Text(text)) = after.elements.iter().find(|e| e.base().id == title) else {
            panic!("子图标题还是文本框，不变成矩形");
        };
        assert_eq!(text.text.content, "流程");
        assert!(
            source_of(after).contains("subgraph c1[\"流程\"]"),
            "{}",
            source_of(after)
        );
    }

    #[test]
    fn only_flowcharts_can_be_edited_in_place_and_locked_selections_are_refused() {
        let mut doc = document();
        let code = "sequenceDiagram\n  Alice->>Bob: 你好\n";
        let mut built = build(code, &FakeMeasurer, &MermaidStyle::default());
        attach_source_with_keys(&mut built.elements, code.into(), &built.keys);
        doc.pages[0].elements = built.elements;
        let page = &doc.pages[0];
        let first = page.elements[0].base().id.clone();
        assert_eq!(
            local_edit(page, std::slice::from_ref(&first)),
            LocalEdit::Unsupported,
            "时序图不做局部改图，原因要说清楚"
        );
        assert!(
            edit_subgraph(page, &[first]).is_none(),
            "时序图不做局部改图"
        );
        // 锁定的、带保护清单的选区：发请求之前就拒掉
        let mut doc = document();
        doc.pages[0].elements = compiled("flowchart TD\n  a[开始] --> b[结束]\n");
        let a = id_of(&doc.pages[0], "node:a");
        let page = &mut doc.pages[0];
        let Some(element) = page.elements.iter_mut().find(|e| e.base().id == a) else {
            unreachable!()
        };
        base_mut(element).protection.x = true;
        assert_eq!(
            local_edit(page, std::slice::from_ref(&a)),
            LocalEdit::No,
            "受保护是选区的问题，不是「不支持」"
        );
        assert!(edit_subgraph(page, std::slice::from_ref(&a)).is_none());
        let Some(element) = page.elements.iter_mut().find(|e| e.base().id == a) else {
            unreachable!()
        };
        base_mut(element).protection.x = false;
        assert!(edit_subgraph(page, &[a]).is_some());
        let header = flowchart_header("graph TD\n  a --> b");
        assert_eq!(header.as_deref(), Some("graph TD"));
        assert!(flowchart_header("sequenceDiagram\n  a->>b").is_none());
    }

    #[test]
    fn local_edit_is_three_states_for_the_request_and_the_menu() {
        let mut doc = document();
        doc.pages[0].elements = compiled("flowchart TD\n  a[开始] --> b[结束]\n");
        let page = &doc.pages[0];
        let a = id_of(page, "node:a");
        let b = id_of(page, "node:b");
        let wire = id_of(page, "edge:0");
        assert_eq!(local_edit(page, std::slice::from_ref(&a)), LocalEdit::Yes);
        assert_eq!(local_edit(page, &[a.clone(), b.clone()]), LocalEdit::Yes);
        // 选了节点和它们之间的连线：连线两端都在选中的节点里才带上，照样能改
        assert_eq!(local_edit(page, &[a.clone(), wire.clone()]), LocalEdit::Yes);
        // 空选区、只选连接线、两张图各选一个、手画的元素：都不是能局部改的图
        assert_eq!(local_edit(page, &[]), LocalEdit::No);
        assert_eq!(local_edit(page, std::slice::from_ref(&wire)), LocalEdit::No);
        let copy = ops::clone_elements(page, &page.elements, 230., 120.);
        let other = copy[1].base().id.clone();
        doc.pages[0].elements.extend(copy);
        let page = &doc.pages[0];
        assert_eq!(local_edit(page, &[a, other]), LocalEdit::No);
        let mut loose = elements("graph LR\nA");
        base_mut(&mut loose[0]).mermaid = None;
        let loose_id = loose[0].base().id.clone();
        doc.pages[0].elements.push(loose[0].clone());
        let page = &doc.pages[0];
        assert_eq!(local_edit(page, &[loose_id]), LocalEdit::No);
        // 选区里混进一个手画的元素：不是同一张代码图
        let mut again = loose[0].clone();
        base_mut(&mut again).id = "loose2".into();
        doc.pages[0].elements.push(again);
        let page = &doc.pages[0];
        assert_eq!(
            local_edit(page, &[id_of(page, "node:a"), "loose2".into()]),
            LocalEdit::No
        );
        // 那张图不是流程图：明确说「不支持」
        let mut doc = document();
        doc.pages[0].elements = compiled("sequenceDiagram\n  Alice->>Bob: 你好\n");
        let page = &doc.pages[0];
        let first = page.elements[0].base().id.clone();
        assert_eq!(
            local_edit(page, std::slice::from_ref(&first)),
            LocalEdit::Unsupported
        );
        // 所有者（存原文的那个元素）被藏起来的层收走了：没原文可发，不算不支持
        let mut doc = document();
        doc.pages[0].elements = compiled("flowchart TD\n  a[开始] --> b[结束]\n");
        let page = &mut doc.pages[0];
        let owner = id_of(page, "node:a");
        let hidden = id_of(page, "node:b");
        page.layers.push(crate::engine::model::Layer {
            id: "L".into(),
            name: "L".into(),
            visible: false,
            locked: false,
            printable: None,
        });
        for element in page.elements.iter_mut() {
            if element.base().id == owner {
                base_mut(element).layer_id = Some("L".into());
            }
        }
        assert_eq!(
            local_edit(page, std::slice::from_ref(&hidden)),
            LocalEdit::No
        );
        // 锁定 / 受保护：在代码图里但改不了（不是「不支持」）
        let mut doc = document();
        doc.pages[0].elements = compiled("flowchart TD\n  a[开始] --> b[结束]\n");
        let page = &mut doc.pages[0];
        let a = id_of(page, "node:a");
        base_mut(&mut page.elements[0]).locked = true;
        assert_eq!(local_edit(page, std::slice::from_ref(&a)), LocalEdit::No);
        assert!(edit_subgraph(page, std::slice::from_ref(&a)).is_none());
    }
}
