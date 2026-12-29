//! 原文只保存在一个成员上。复制时来源随图元重新编号，不会借副本改到原图。
use crate::engine::{
    geom::Point,
    layers,
    model::{Document, Element, Endpoint, Page},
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

/// 把选中的一部分代码图摘成一张带稳定编号（`n1`、`n2`…）的 Mermaid 子图，供按选区局部改图发给模型。
/// 只认同一张代码生成图里的元素，且选区里至少有一个节点（非连接线）；连线的两端都在选中的节点里才带上。
pub fn edit_subgraph(page: &Page, selection: &[String]) -> Option<(EditPlan, String)> {
    let wanted: HashSet<&str> = selection.iter().map(String::as_str).collect();
    let selected: Vec<&Element> = page
        .elements
        .iter()
        .filter(|e| wanted.contains(e.base().id.as_str()))
        .collect();
    if selected.is_empty() {
        return None;
    }
    let owner = selected[0].base().mermaid.as_ref()?.owner.clone();
    if selected
        .iter()
        .any(|e| e.base().mermaid.as_ref().is_none_or(|m| m.owner != owner))
    {
        return None;
    }
    // 所有者（原文所在的那个元素）要在页面上、没被藏起来
    let anchor = page.elements.iter().find(|e| {
        e.base().id == owner
            && e.base().mermaid.as_ref().is_some_and(|m| m.owner == owner)
            && !layers::is_hidden(page, e)
    })?;
    let header = anchor
        .base()
        .mermaid
        .as_ref()?
        .code
        .as_deref()
        .and_then(|code| {
            code.lines().map(str::trim).find(|line| {
                let lower = line.to_ascii_lowercase();
                lower.starts_with("flowchart") || lower.starts_with("graph")
            })
        })
        .unwrap_or("flowchart TD")
        .to_string();
    let nodes: Vec<&Element> = selected
        .iter()
        .copied()
        .filter(|e| !matches!(e, Element::Connector(_)))
        .collect();
    if nodes.is_empty() {
        return None;
    }
    let mut stable = HashMap::new();
    let mut ids: HashMap<&str, String> = HashMap::new();
    let mut lines = Vec::new();
    for (index, node) in nodes.iter().enumerate() {
        let sid = format!("n{}", index + 1);
        let (shape, stencil, label) = match node {
            Element::Shape(shape) => (
                shape.shape.id().to_string(),
                shape.stencil.clone(),
                shape
                    .text
                    .as_ref()
                    .map(|t| t.content.clone())
                    .unwrap_or_default(),
            ),
            Element::Text(text) => ("rectangle".to_string(), None, text.text.content.clone()),
            _ => ("rectangle".to_string(), None, String::new()),
        };
        let label = if label.trim().is_empty() {
            sid.clone()
        } else {
            quote_label(label.trim())
        };
        let mut spec = format!("shape: \"{shape}\", label: \"{label}\"");
        if let Some(stencil) = stencil {
            spec.push_str(&format!(", stencil: \"{stencil}\""));
        }
        lines.push(format!("  {sid}@{{ {spec} }}"));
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
        if let Some(label) = label {
            lines.push(format!("  {a} -->|{label}| {b}"));
        } else {
            lines.push(format!("  {a} --> {b}"));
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

/// 把模型返回的子图合回原图（「保留位置」模式）：对上的保留位置与手工样式，新增的排在旁边，
/// 被删的移除；未选中的元素不动；更新图的源码与稳定键，一步撤销。
pub fn apply_selection_edit(
    page: &Page,
    plan: &EditPlan,
    new: &[Element],
    new_keys: &[Option<String>],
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
    if old_selected.iter().any(|e| {
        !layers::allows_edit(page, e) || e.base().locked || !e.base().protection.is_empty()
    }) {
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
    let owner_layer = page
        .elements
        .iter()
        .find(|e| e.base().id == plan.owner)?
        .base()
        .layer_id
        .clone();
    let mut compiled_to_final: HashMap<String, String> = HashMap::new();
    let mut matched_old: HashSet<String> = HashSet::new();
    let mut replacements: HashMap<String, Element> = HashMap::new();
    let mut extras: Vec<Element> = Vec::new();
    let mut final_keys: HashMap<String, String> = HashMap::new();
    let mut selection_ids: Vec<String> = Vec::new();
    // 先认节点：返回的源码里带 `node:<稳定编号>` 的元素对回选中的旧节点，保留位置与样式
    for (index, element) in moved.iter().enumerate() {
        if matches!(element, Element::Connector(_)) {
            continue;
        }
        let compiled_id = element.base().id.clone();
        let key = new_keys.get(index).cloned().flatten();
        let stable = key.as_deref().and_then(|k| k.strip_prefix("node:"));
        if let Some(old_id) = stable
            .and_then(|stable| plan.stable.get(stable))
            .filter(|id| selected.contains(id.as_str()) && !matched_old.contains(id.as_str()))
        {
            let old = page.elements.iter().find(|e| e.base().id == *old_id)?;
            if !matches!(old, Element::Connector(_)) {
                let merged = merge_node(old, element);
                compiled_to_final.insert(compiled_id, old_id.clone());
                matched_old.insert(old_id.clone());
                selection_ids.push(old_id.clone());
                replacements.insert(old_id.clone(), merged);
                final_keys.insert(
                    old_id.clone(),
                    key.clone().unwrap_or_else(|| format!("node:{old_id}")),
                );
                continue;
            }
        }
        let mut fresh = element.clone();
        base_mut(&mut fresh).layer_id = owner_layer.clone();
        let final_id = fresh.base().id.clone();
        compiled_to_final.insert(compiled_id, final_id.clone());
        selection_ids.push(final_id.clone());
        if let Some(key) = key {
            final_keys.insert(final_id, key);
        }
        extras.push(fresh);
    }
    // 再认连线：先改端点指向最终 id，再按「两端 + 标注」认回选中的旧连线
    for (index, element) in moved.iter().enumerate() {
        let Element::Connector(_) = element else {
            continue;
        };
        let compiled_id = element.base().id.clone();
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
        let old_match = page.elements.iter().find(|old| {
            let id = old.base().id.as_str();
            selected.contains(id)
                && !matched_old.contains(id)
                && matches!(old, Element::Connector(_))
                && connector_ends(old) == ends
                && connector_label(old) == label
        });
        if let Some(old) = old_match {
            let old_id = old.base().id.clone();
            let merged = merge_connector(old, &fresh);
            compiled_to_final.insert(compiled_id, old_id.clone());
            matched_old.insert(old_id.clone());
            selection_ids.push(old_id.clone());
            if let Some(key) = key {
                final_keys.insert(old_id.clone(), key);
            }
            replacements.insert(old_id, merged);
        } else {
            base_mut(&mut fresh).layer_id = owner_layer.clone();
            let final_id = fresh.base().id.clone();
            compiled_to_final.insert(compiled_id, final_id.clone());
            selection_ids.push(final_id.clone());
            if let Some(key) = key {
                final_keys.insert(final_id, key);
            }
            extras.push(fresh);
        }
    }
    // 去掉被删的旧选中元素，以及挂在被删元素上的未选中连接线
    let mut removed: HashSet<String> = plan
        .selected
        .iter()
        .filter(|id| !matched_old.contains(*id))
        .cloned()
        .collect();
    for element in &page.elements {
        if let Element::Connector(connector) = element {
            let id = element.base().id.clone();
            if !removed.contains(&id) && !matched_old.contains(&id) {
                for end in [&connector.start, &connector.end] {
                    if let Endpoint::Port { element_id, .. } = end {
                        if removed.contains(element_id) {
                            removed.insert(id.clone());
                            break;
                        }
                    }
                }
            }
        }
    }
    let last_selected = page
        .elements
        .iter()
        .rposition(|e| selected.contains(e.base().id.as_str()));
    let mut after: Vec<Element> = Vec::with_capacity(page.elements.len() + extras.len());
    for (index, element) in page.elements.iter().enumerate() {
        let id = element.base().id.as_str();
        if let Some(replacement) = replacements.remove(id) {
            after.push(replacement);
        } else if removed.contains(id) {
            // 删掉
        } else if selected.contains(id) && !matched_old.contains(id) {
            // 选中但没当前返回也没被模型保留：不留下
        } else {
            after.push(element.clone());
        }
        if Some(index) == last_selected {
            after.append(&mut extras);
        }
    }
    if !extras.is_empty() {
        after.extend(extras);
    }
    // 归属这张图的最终元素
    let old_member_ids: HashSet<String> = old_members.iter().map(|e| e.base().id.clone()).collect();
    let mut member_ids: HashSet<String> = HashSet::new();
    for element in &after {
        let id = element.base().id.clone();
        if old_member_ids.contains(&id)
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
    // 重新排一份整图源码（流程图序列化）：节点用来源稳定键（没有就新编一个），边按端口连起来
    let mut node_source: HashMap<String, String> = HashMap::new();
    let mut used_ids: HashSet<String> = HashSet::new();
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
        let mut candidate = base.clone();
        let mut suffix = 2;
        while !used_ids.insert(candidate.clone()) {
            candidate = format!("{base}_{suffix}");
            suffix += 1;
        }
        node_source.insert(id, candidate);
    }
    let header = plan.header.trim();
    let header = if header.starts_with("flowchart") || header.starts_with("graph") {
        header.to_string()
    } else {
        "flowchart TD".to_string()
    };
    let mut lines = Vec::new();
    for element in &after {
        if !member_ids.contains(&element.base().id) || !is_source_node(element) {
            continue;
        }
        let id = element.base().id.as_str();
        let source = node_source.get(id)?;
        let (shape, stencil, label) = match element {
            Element::Shape(shape) => (
                shape.shape.id().to_string(),
                shape.stencil.clone(),
                shape
                    .text
                    .as_ref()
                    .map(|t| t.content.clone())
                    .unwrap_or_default(),
            ),
            Element::Text(text) => ("rectangle".to_string(), None, text.text.content.clone()),
            _ => ("rectangle".to_string(), None, String::new()),
        };
        let label = if label.trim().is_empty() {
            source.clone()
        } else {
            quote_label(label.trim())
        };
        let mut spec = format!("shape: \"{shape}\", label: \"{label}\"");
        if let Some(stencil) = stencil {
            spec.push_str(&format!(", stencil: \"{stencil}\""));
        }
        lines.push(format!("  {source}@{{ {spec} }}"));
    }
    let mut edge_index = 0usize;
    for element in &after {
        if !member_ids.contains(&element.base().id) {
            continue;
        }
        let Element::Connector(connector) = element else {
            continue;
        };
        let end_id = |end: &Endpoint| match end {
            Endpoint::Port { element_id, .. } => node_source.get(element_id).cloned(),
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
        if let Some(label) = label {
            lines.push(format!("  {a} -->|{label}| {b}"));
        } else {
            lines.push(format!("  {a} --> {b}"));
        }
        final_keys.insert(element.base().id.clone(), format!("edge:{edge_index}"));
        edge_index += 1;
    }
    let code = format!("{header}\n{}\n", lines.join("\n"));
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

fn is_source_node(element: &Element) -> bool {
    match element {
        Element::Shape(shape) => shape.shape != crate::engine::model::ShapeKind::Container,
        Element::Text(text) => text.base.container_id.is_none(),
        Element::Connector(_) => false,
        Element::Image(_) => true,
    }
}

fn merge_node(old: &Element, new: &Element) -> Element {
    let mut merged = new.clone();
    let old_center = element_center(old.base());
    let base = base_mut(&mut merged);
    let new_center = Point::new(base.x + base.width / 2.0, base.y + base.height / 2.0);
    base.id = old.base().id.clone();
    base.x += old_center.x - new_center.x;
    base.y += old_center.y - new_center.y;
    base.rotation = old.base().rotation;
    base.layer_id = old.base().layer_id.clone();
    base.group_id = old.base().group_id.clone();
    base.protection = old.base().protection;
    base.link = old.base().link.clone();
    base.note = old.base().note.clone();
    base.note_content = old.base().note_content.clone();
    base.tooltip = old.base().tooltip.clone();
    base.shape_number = old.base().shape_number;
    match (old, &mut merged) {
        (Element::Shape(old), Element::Shape(new)) => {
            new.style = old.style.clone();
            if let (Some(old_text), Some(new_text)) = (&old.text, &mut new.text) {
                new_text.style = old_text.style.clone();
            }
        }
        (Element::Text(old), Element::Text(new)) => {
            new.style = old.style.clone();
            new.text.style = old.text.style.clone();
        }
        (Element::Image(old), Element::Image(new)) => {
            new.style = old.style.clone();
        }
        (Element::Connector(old), Element::Connector(new)) => {
            new.style = old.style.clone();
            if let (Some(old_text), Some(new_text)) = (&old.text, &mut new.text) {
                new_text.style = old_text.style.clone();
            }
        }
        _ => {}
    }
    merged
}

fn merge_connector(old: &Element, new: &Element) -> Element {
    let mut merged = new.clone();
    let base = base_mut(&mut merged);
    base.id = old.base().id.clone();
    base.layer_id = old.base().layer_id.clone();
    base.group_id = old.base().group_id.clone();
    base.protection = old.base().protection;
    base.link = old.base().link.clone();
    base.note = old.base().note.clone();
    base.tooltip = old.base().tooltip.clone();
    if let (Element::Connector(old), Element::Connector(new)) = (old, &mut merged) {
        new.style = old.style.clone();
        new.connector = old.connector;
        new.waypoints = old.waypoints.clone();
        new.samples = old.samples.clone();
        if let (Some(old_text), Some(new_text)) = (&old.text, &mut new.text) {
            new_text.style = old_text.style.clone();
        }
    }
    merged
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
        || old
            .iter()
            .any(|e| !layers::allows_edit(page, e) || e.base().locked)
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
        let outcome = apply_selection_edit(&page, &plan, &next.elements, &next.keys)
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
}
