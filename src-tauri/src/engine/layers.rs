//! 图层：每个页面自己的一串图层与「当前层」，元素经 `layer_id`（[`ElementBase`]）归属其中一层，
//! 空值是默认层。
//!
//! 约定（引擎各处都靠它，见 [`super::ops`]、[`super::render`] 与命令层）：
//! - **页面的 `elements` 始终按层分段**：默认层的元素在最前面，其后按 `layers` 的顺序一层一段，
//!   层内保持元素原有的先后。于是绘制顺序、拾取的「最上层」、框选照旧按 `page.elements` 走——
//!   上层的自然盖住下层的；置顶 / 上移这类层级操作只在同层内生效。图层操作与插入都会按层归位
//!   （[`sort_by_layer`]、[`insert_index`]），进入编辑会话的页面在 [`normalize`] 里校正一遍。
//! - **隐藏的层**对交互与几何「不存在」：不渲染、点不到、框不到、不进全选，不当吸附参照、
//!   连接线要绕开的障碍与内容范围。连接线的端点照旧解析——钉在隐藏图形上的可见连接线不会跳走。
//! - **锁定的层**里的元素与「锁定的元素」同等待遇（[`is_locked`]），并且不能单独解锁，
//!   只能解锁图层。
//! - **当前层**是新元素的去处。它总是可见、没锁定的那一层：当前层被隐藏 / 锁定 / 删除时顺延到
//!   最高的可用层，与那次修改同属一个撤销步骤。
//!
//! 没有图层的页面（旧文档、模板搭出来的页面）里这些判定都是「可见、没锁定、第 0 层、默认层」，
//! 行为与引入图层之前完全一致。
//!
//! 这里的修改函数都是纯函数：读当前文档、产出一个整页快照的 [`ChangeSet`]（一步撤销），
//! 由命令层经 `commit_change` 应用。

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::model::{new_id, Document, Element, Layer, Page};
use super::ops::{self, ChangeSet};
use crate::error::{AppError, AppResult};

/// 图层怎么挪（`layer_reorder`）。「上」是盖住别的层的那一头：列表末尾在最上面。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/LayerOrder.ts")]
pub enum LayerOrder {
    /// 上移一层。
    Up,
    /// 下移一层。
    Down,
    /// 移到第 `index` 个的位置（0 是紧挨着默认层的那一层，也就是 `layers` 里的下标）；越界按两端算。
    To { index: u32 },
}

/// 元素所在的图层：`None` 是默认层（`layer_id` 为空，或指向的图层已经不在页面上）。
/// 引擎内部只用到「藏没藏、锁没锁」，这个取整层的入口留给要读图层名字的调用方。
#[cfg_attr(not(test), allow(dead_code))]
pub fn layer_of<'a>(page: &'a Page, element: &Element) -> Option<&'a Layer> {
    layer_by_id(page, element.base().layer_id.as_deref())
}

fn layer_by_id<'a>(page: &'a Page, id: Option<&str>) -> Option<&'a Layer> {
    let id = id?;
    page.layers.iter().find(|layer| layer.id == id)
}

fn layer_by_id_mut<'a>(page: &'a mut Page, id: &str) -> Option<&'a mut Layer> {
    page.layers.iter_mut().find(|layer| layer.id == id)
}

/// 某一层的可见 / 锁定：`(visible, locked)`。`None` 是默认层；指向的图层不在页面上也按默认层算。
fn state_of(page: &Page, id: Option<&str>) -> (bool, bool) {
    match layer_by_id(page, id) {
        Some(layer) => (layer.visible, layer.locked),
        None => (page.default_layer.visible, page.default_layer.locked),
    }
}

/// 仅过滤已经排版的打印渲染项，保留其他图层的连线端点和绕障路线。
pub fn filter_print_items(page: &Page, items: &mut Vec<super::render::RenderItem>) {
    if page.default_layer.printable != Some(false)
        && page
            .layers
            .iter()
            .all(|layer| layer.printable != Some(false))
    {
        return;
    }
    let omitted: std::collections::HashSet<_> = page
        .elements
        .iter()
        .filter(|element| {
            layer_by_id(page, element.base().layer_id.as_deref())
                .map_or(page.default_layer.printable, |layer| layer.printable)
                == Some(false)
        })
        .map(|element| element.base().id.as_str())
        .collect();
    items.retain(|item| !omitted.contains(item.id.as_str()));
}

/// 元素是不是藏着（所在的层隐藏）。藏着的元素不渲染，也不参与任何交互与几何。
pub fn is_hidden(page: &Page, element: &Element) -> bool {
    element.base().branch_hidden || layer_hidden(page, element)
}

pub(super) fn layer_hidden(page: &Page, element: &Element) -> bool {
    !state_of(page, element.base().layer_id.as_deref()).0
}

/// 图层允许写入且元素可见。对象自身的锁与各项保护由操作分别判断。
pub fn allows_edit(page: &Page, element: &Element) -> bool {
    !element.base().branch_hidden && is_usable(page, element.base().layer_id.as_deref())
}

/// 元素是不是锁定的：自己锁了，或所在的图层锁了。
pub fn is_locked(page: &Page, element: &Element) -> bool {
    element.base().locked || layer_locked(page, element.base().layer_id.as_deref())
}

/// 图层是不是锁定的（不看元素自己的锁定）：给元素的图层归属（`None` 是默认层）。
pub fn layer_locked(page: &Page, id: Option<&str>) -> bool {
    state_of(page, id).1
}

/// 元素所在层的序号：默认层 0，`layers` 里第 i 层是 i + 1。
pub fn rank(page: &Page, element: &Element) -> usize {
    rank_of(page, element.base().layer_id.as_deref())
}

/// 某一层的序号（同 [`rank`]）；指向的图层不在页面上按默认层算。
pub fn rank_of(page: &Page, id: Option<&str>) -> usize {
    match id {
        None => 0,
        Some(id) => page
            .layers
            .iter()
            .position(|layer| layer.id == id)
            .map_or(0, |at| at + 1),
    }
}

/// 元素是不是已经按层分段（每层的元素连成一段，层与层按先后）。
pub fn is_layered(page: &Page) -> bool {
    page.elements
        .windows(2)
        .all(|pair| rank(page, &pair[0]) <= rank(page, &pair[1]))
}

/// 页面元素按层分成的段（每层一段，自下而上；空层没有段）。元素已按层归位时各层正好各占一段，
/// 段与段首尾相接、盖住整页。
pub fn segments(page: &Page) -> Vec<std::ops::Range<usize>> {
    let mut out = Vec::new();
    let mut start = 0;
    for index in 1..page.elements.len() {
        if rank(page, &page.elements[index]) != rank(page, &page.elements[index - 1]) {
            out.push(start..index);
            start = index;
        }
    }
    if start < page.elements.len() {
        out.push(start..page.elements.len());
    }
    out
}

/// 把元素按层归位：稳定排序，层内保持原有先后。
pub fn sort_by_layer(page: &mut Page) {
    if page.layers.is_empty() {
        return;
    }
    let Page {
        layers, elements, ..
    } = page;
    elements.sort_by_key(|element| rank_of_in(layers, element.base().layer_id.as_deref()));
}

fn rank_of_in(layers: &[Layer], id: Option<&str>) -> usize {
    match id {
        None => 0,
        Some(id) => layers
            .iter()
            .position(|layer| layer.id == id)
            .map_or(0, |at| at + 1),
    }
}

/// 一个属于 `id` 这一层的元素放进页面时该落的下标：那一层的最上面（这一层还没有元素，就落在
/// 它下面那几层的末尾）。
pub fn insert_index(page: &Page, id: Option<&str>) -> usize {
    let target = rank_of(page, id);
    let mut at = 0;
    for (index, element) in page.elements.iter().enumerate() {
        if rank(page, element) > target {
            break;
        }
        at = index + 1;
    }
    at
}

/// 把元素直接放进页面：落在它所在那一层的最上面。新建连接线、拖出副本这类不经变更集的写入走这里，
/// 免得把元素追加到页尾、跑到别的层上面去。
pub fn push_element(page: &mut Page, element: Element) {
    let at = insert_index(page, element.base().layer_id.as_deref());
    page.elements.insert(at, element);
}

/// 改元素的图层归属（`None` 是默认层）。
pub fn set_layer(element: &mut Element, id: Option<String>) {
    match element {
        Element::Shape(shape) => shape.base.layer_id = id,
        Element::Connector(connector) => connector.base.layer_id = id,
        Element::Text(text) => text.base.layer_id = id,
        Element::Image(image) => image.base.layer_id = id,
    }
}

/// 新元素该进哪一层：当前层的 id（`None` 是默认层）。当前层指向的图层已经不在页面上时回默认层。
pub fn target_layer(page: &Page) -> Option<String> {
    page.active_layer
        .clone()
        .filter(|id| page.layers.iter().any(|layer| &layer.id == id))
}

/// 给新建的元素标上当前层。
pub fn assign_target(page: &Page, element: &mut Element) {
    set_layer(element, target_layer(page));
}

/// 粘贴进页面时归一下副本的图层：它原来的图层在这个页面上还在就照旧（粘贴保留归属）；不在了
/// （跨页粘贴、或那一层已经删了）就进当前层。本来在默认层的还在默认层。
pub fn settle(page: &Page, element: &mut Element) {
    let id = element.base().layer_id.as_deref();
    if id.is_some() && layer_by_id(page, id).is_none() {
        set_layer(element, target_layer(page));
    }
}

/// 这一层能不能当当前层：在页面上、可见、没锁定（`None` 是默认层）。
pub fn is_usable(page: &Page, id: Option<&str>) -> bool {
    match layer_by_id(page, id) {
        Some(layer) => layer.visible && !layer.locked,
        None => id.is_none() && page.default_layer.visible && !page.default_layer.locked,
    }
}

/// 最高的可用层（可见、没锁定）；哪一层都不可用就是默认层（`None`）。
pub fn fallback_active(page: &Page) -> Option<String> {
    page.layers
        .iter()
        .rev()
        .find(|layer| layer.visible && !layer.locked)
        .map(|layer| layer.id.clone())
}

/// 校正页面：元素按层归位；当前层不可用（藏着、锁着，或已经不在页面上）时顺延到最高的可用层。
pub fn normalize(page: &mut Page) {
    if !is_layered(page) {
        sort_by_layer(page);
    }
    if !is_usable(page, page.active_layer.as_deref()) {
        page.active_layer = fallback_active(page);
    }
}

fn page_of<'a>(doc: &'a Document, page_id: &str) -> AppResult<&'a Page> {
    doc.pages
        .iter()
        .find(|page| page.id == page_id)
        .ok_or_else(|| AppError::NotFound(format!("页面 {page_id} 不存在")))
}

fn layer_not_found(id: Option<&str>) -> AppError {
    AppError::NotFound(format!("图层 {} 不存在", id.unwrap_or_default()))
}

fn name_required() -> AppError {
    AppError::InvalidInput("图层名称不能为空".to_string())
}

/// 图层修改都走整页快照：在副本上改好页面，再产出「同位置替换」的变更——一步撤销，撤销回去时
/// 图层列表、元素归属与它们的先后一起复原。
fn edit_page(doc: &Document, page_id: &str, edit: impl FnOnce(&mut Page)) -> AppResult<ChangeSet> {
    let page = page_of(doc, page_id)?;
    let mut after = page.clone();
    edit(&mut after);
    ops::update_page(doc, after)
}

/// 下一个不重名的默认图层名（「图层-N」）。
fn next_layer_name(page: &Page) -> String {
    let mut n = 1;
    loop {
        let name = format!("图层-{n}");
        if page.layers.iter().all(|layer| layer.name != name) {
            return name;
        }
        n += 1;
    }
}

/// `layer_add`：加一个可见、没锁定的图层，放在最上面，并把它设为当前层——接下来画的东西就落在
/// 它里面。名字不给就用「图层-N」；给了空白名字报错。
pub fn add(doc: &Document, page_id: &str, name: Option<&str>) -> AppResult<ChangeSet> {
    let page = page_of(doc, page_id)?;
    let name = match name.map(str::trim) {
        Some("") => return Err(name_required()),
        Some(name) => name.to_string(),
        None => next_layer_name(page),
    };
    let layer = Layer {
        printable: None,
        id: new_id(),
        name,
        visible: true,
        locked: false,
    };
    edit_page(doc, page_id, |page| {
        page.active_layer = Some(layer.id.clone());
        page.layers.push(layer);
    })
}

/// 删除层与处理内容共用一份快照。旧请求仍转入默认层。
pub fn remove(
    doc: &Document,
    page_id: &str,
    id: Option<&str>,
    destination: Option<&str>,
    delete_count: Option<u32>,
) -> AppResult<ChangeSet> {
    let page = page_of(doc, page_id)?;
    let Some(id) = id else {
        return Err(AppError::InvalidInput("默认图层不能删除".to_string()));
    };
    if layer_by_id(page, Some(id)).is_none() {
        return Err(layer_not_found(Some(id)));
    }
    let ids: Vec<_> = page
        .elements
        .iter()
        .filter(|e| e.base().layer_id.as_deref() == Some(id))
        .map(|e| e.base().id.clone())
        .collect();
    let mut next = page.clone();
    if let Some(count) = delete_count {
        if destination.is_some() || count as usize != ids.len() || !is_usable(page, Some(id)) {
            return Err(AppError::InvalidInput(
                "图层状态已变化，请重新确认".to_string(),
            ));
        }
        remove_contents(page, &mut next, &ids)?;
    } else {
        if destination.is_some() && layer_by_id(page, destination).is_none() {
            return Err(layer_not_found(destination));
        }
        if destination == Some(id) || (!ids.is_empty() && !is_usable(page, destination)) {
            return Err(AppError::InvalidInput("目标图层不可用".to_string()));
        }
        if !ids.is_empty() {
            reflow_moved(&mut next, &ids.into_iter().collect(), destination);
        }
    }
    next.layers.retain(|layer| layer.id != id);
    normalize(&mut next);
    ops::update_page(doc, next)
}

/// 只删除当前层内的图元。沿用普通删除的保护、表格完整性与引用清理规则，
/// 其他层的连接线只解开指向被删图形的那一端，坐标按删除前的页面解析。
fn remove_contents(page: &Page, next: &mut Page, ids: &[String]) -> AppResult<()> {
    use super::model::Endpoint;
    let protected = || AppError::InvalidInput("图层包含受保护的图形或连接，请转移图形".to_string());
    if super::table::removal_targets(page, ids).0.len() != ids.len() {
        return Err(protected());
    }
    let refs: Vec<_> = ids.iter().map(String::as_str).collect();
    let change = ops::delete_elements(page, &refs)?;
    if change
        .elements
        .iter()
        .any(|c| c.after.is_some() && c.before.as_ref().is_some_and(|e| is_locked(page, e)))
    {
        return Err(protected());
    }
    ops::apply_elements(&mut next.elements, &change.elements);
    let removed: HashSet<_> = refs.into_iter().collect();
    let detach = |end: &Endpoint| matches!(end,Endpoint::Port{element_id,..} if removed.contains(element_id.as_str()));
    for e in &mut next.elements {
        let Element::Connector(line) = e else {
            continue;
        };
        let (start, end) = (detach(&line.start), detach(&line.end));
        if !start && !end {
            continue;
        }
        if line.base.locked
            || layer_locked(page, line.base.layer_id.as_deref())
            || (start && line.base.protection.start)
            || (end && line.base.protection.end)
        {
            return Err(protected());
        }
        let (a, b, _, _) = super::render::connector_ends(&page.elements, line);
        if start {
            line.start = Endpoint::Free { point: a };
        }
        if end {
            line.end = Endpoint::Free { point: b };
        }
    }
    Ok(())
}

/// `layer_rename`：给图层改名（首尾空白去掉）。空名字报错；名字没变是空修改。默认层没有名字可改。
pub fn rename(doc: &Document, page_id: &str, id: Option<&str>, name: &str) -> AppResult<ChangeSet> {
    let page = page_of(doc, page_id)?;
    let Some(id) = id else {
        return Err(AppError::InvalidInput("默认图层不能重命名".to_string()));
    };
    let name = name.trim();
    if name.is_empty() {
        return Err(name_required());
    }
    let layer = layer_by_id(page, Some(id)).ok_or_else(|| layer_not_found(Some(id)))?;
    if layer.name == name {
        return Ok(ChangeSet::default());
    }
    edit_page(doc, page_id, |page| {
        if let Some(layer) = layer_by_id_mut(page, id) {
            layer.name = name.to_string();
        }
    })
}

/// `layer_reorder`：挪动一个图层在列表里的位置。页面元素随即按层归位——层与层之间的盖住关系跟着变，
/// 层内的先后不变。已经在那一头、或只有它一层时是空修改。默认层挪不动。
pub fn reorder(
    doc: &Document,
    page_id: &str,
    id: Option<&str>,
    order: LayerOrder,
) -> AppResult<ChangeSet> {
    let page = page_of(doc, page_id)?;
    let Some(id) = id else {
        return Err(AppError::InvalidInput("默认图层不能移动".to_string()));
    };
    let from = page
        .layers
        .iter()
        .position(|layer| layer.id == id)
        .ok_or_else(|| layer_not_found(Some(id)))?;
    let last = page.layers.len() - 1;
    let to = match order {
        LayerOrder::Up => (from + 1).min(last),
        LayerOrder::Down => from.saturating_sub(1),
        LayerOrder::To { index } => (index as usize).min(last),
    };
    if from == to {
        return Ok(ChangeSet::default());
    }
    edit_page(doc, page_id, |page| {
        let layer = page.layers.remove(from);
        page.layers.insert(to, layer);
        sort_by_layer(page);
    })
}

/// `layer_set`：改某一层的可见 / 锁定，或把它设为当前层。没给的项不改；`active` 给假等于不改
/// （没有「取消当前层」这回事——换一层当当前层就是了）。藏着的、锁着的图层不能设为当前层。
/// 改的正是当前层、而它变得不可用了：当前层顺延到最高的可用层。什么都没变是空修改。
pub fn set(
    doc: &Document,
    page_id: &str,
    id: Option<&str>,
    visible: Option<bool>,
    locked: Option<bool>,
    active: Option<bool>,
    printable: Option<bool>,
) -> AppResult<ChangeSet> {
    let page = page_of(doc, page_id)?;
    if id.is_some() && layer_by_id(page, id).is_none() {
        return Err(layer_not_found(id));
    }
    if visible.is_none() && locked.is_none() && active.is_none() && printable.is_none() {
        return Err(AppError::InvalidInput(
            "没有指定要修改的图层属性".to_string(),
        ));
    }
    let before = state_of(page, id);
    let after = (visible.unwrap_or(before.0), locked.unwrap_or(before.1));
    let make_active = active == Some(true);
    if make_active && !(after.0 && !after.1) {
        return Err(AppError::InvalidInput(
            "隐藏或锁定的图层不能设为当前层，请先让它可见并解锁".to_string(),
        ));
    }
    let already_active = page.active_layer.as_deref() == id;
    let original =
        layer_by_id(page, id).map_or(page.default_layer.printable, |layer| layer.printable);
    // 恢复打印后按旧文档的默认值存，默认层未编辑时仍可省略整列。
    let next = printable.or(original).filter(|enabled| !enabled);
    if next == original && after == before && (!make_active || already_active) {
        return Ok(ChangeSet::default());
    }
    edit_page(doc, page_id, |page| {
        match id {
            Some(id) => {
                if let Some(layer) = layer_by_id_mut(page, id) {
                    layer.visible = after.0;
                    layer.locked = after.1;
                    layer.printable = next;
                }
            }
            None => {
                page.default_layer.visible = after.0;
                page.default_layer.locked = after.1;
                page.default_layer.printable = next;
            }
        }
        if make_active {
            page.active_layer = id.map(str::to_string);
        } else if !is_usable(page, page.active_layer.as_deref()) {
            page.active_layer = fallback_active(page);
        }
    })
}

/// 元素所在的组（没成组为 `None`）。
fn group_of(element: &Element) -> Option<&str> {
    element.base().group_id.as_deref()
}

/// 层面板、右键菜单和实际转移使用同一批对象。组内有一个成员不能移动就跳过整组。
fn movable_for_layer<'a>(page: &'a Page, selected: &[&'a Element]) -> Vec<&'a Element> {
    let movable = |e: &Element| !is_hidden(page, e) && !is_locked(page, e);
    let mut groups: HashSet<_> = selected.iter().filter_map(|e| group_of(e)).collect();
    let mut moving: Vec<_> = selected
        .iter()
        .copied()
        .filter(|e| group_of(e).is_none() && movable(e))
        .collect();
    if !groups.is_empty() {
        for e in &page.elements {
            if let Some(group) = group_of(e) {
                if groups.contains(group) && !movable(e) {
                    groups.remove(group);
                }
            }
        }
        moving.extend(
            page.elements
                .iter()
                .filter(|e| group_of(e).is_some_and(|g| groups.contains(g))),
        );
    }
    moving
}

/// 只列出实际会改变归属的可用目标。默认层用 None 表示。
pub fn move_targets(page: &Page, selected: &[&Element]) -> Vec<Option<String>> {
    if page.layers.is_empty() {
        return Vec::new();
    }
    let moving = movable_for_layer(page, selected);
    let Some(first) = moving.first() else {
        return Vec::new();
    };
    let source = rank(page, first);
    let same = moving.iter().all(|e| rank(page, e) == source);
    std::iter::once(None)
        .chain(page.layers.iter().map(|layer| Some(layer.id.as_str())))
        .enumerate()
        .filter(|(index, id)| (!same || *index != source) && is_usable(page, *id))
        .map(|(_, id)| id.map(str::to_owned))
        .collect()
}

/// `layer_move_elements`：把 `ids` 里的元素移到 `to` 这一层，落在新层的最上面、保持彼此的先后。
/// 成组的整组一起走——组里有一个成员动不了，整组不动。藏着的、锁定的元素（自己锁了，或在锁定
/// 的层里）不动。目标图层不在页面上报 `not_found`；没有可动的元素、或都已经在那一层了，是空修改。
pub fn move_elements(
    doc: &Document,
    page_id: &str,
    ids: &[String],
    to: Option<&str>,
    require_visible: bool,
) -> AppResult<ChangeSet> {
    let page = page_of(doc, page_id)?;
    if to.is_some() && layer_by_id(page, to).is_none() {
        return Err(layer_not_found(to));
    }
    // 弹出菜单与执行命令之间目标层可能已变化，按实际提交时的状态复核。
    let (visible, locked) = state_of(page, to);
    if locked || (require_visible && !visible) {
        return Ok(ChangeSet::default());
    }
    let wanted: HashSet<_> = ids.iter().collect();
    let selected: Vec<_> = page
        .elements
        .iter()
        .filter(|e| wanted.contains(&e.base().id))
        .collect();
    let target_rank = rank_of(page, to);
    // 先按完整组合判断权限，再排除已经在目标层的对象。留在原层的成员不应被意外置顶。
    let moving: HashSet<_> = movable_for_layer(page, &selected)
        .into_iter()
        .filter(|e| rank(page, e) != target_rank)
        .map(|e| e.base().id.clone())
        .collect();
    if moving.is_empty() {
        return Ok(ChangeSet::default());
    }
    edit_page(doc, page_id, |page| reflow_moved(page, &moving, to))
}

/// 容器与成员被分到两层时，同步解除跨层关系。只处理此次转移涉及的边，
/// 同层随迁的父子和嵌套子树保留原关系，不重排原地留下的成员。
fn release_split_members(page: &mut Page, moving: &HashSet<String>) {
    if !page
        .elements
        .iter()
        .any(|e| e.base().container_id.is_some())
    {
        return;
    }
    let layers: std::collections::HashMap<_, _> = page
        .elements
        .iter()
        .map(|e| (&e.base().id, &e.base().layer_id))
        .collect();
    let split: Vec<_> = page
        .elements
        .iter()
        .enumerate()
        .filter_map(|(i, e)| {
            let b = e.base();
            let parent = b.container_id.as_ref()?;
            ((moving.contains(&b.id) || moving.contains(parent))
                && layers.get(parent).copied() != Some(&b.layer_id))
            .then_some(i)
        })
        .collect();
    for i in split {
        super::protection::base_mut(&mut page.elements[i]).container_id = None;
    }
}

/// 按绘制顺序记录实际换层的对象，供历史计数和撤销重选共用。解除容器归属的留守成员不参与。
pub(crate) fn moved_ids(change: &ChangeSet) -> Vec<String> {
    change
        .pages
        .iter()
        .filter_map(|c| Some((c.before.as_ref()?, c.after.as_ref()?)))
        .flat_map(|(before, after)| {
            let old: std::collections::HashMap<_, _> = before
                .elements
                .iter()
                .map(|e| (&e.base().id, &e.base().layer_id))
                .collect();
            after
                .elements
                .iter()
                .filter(move |e| {
                    old.get(&e.base().id)
                        .is_some_and(|layer| **layer != e.base().layer_id)
                })
                .map(|e| e.base().id.clone())
        })
        .collect()
}

/// 把 `moving` 里的元素归到 `to` 这一层，页面重新按层分段：每一层先留原来的元素，再放挪进来的
/// （都保持彼此的先后）——所以挪进来的落在新层的最上面。
fn reflow_moved(page: &mut Page, moving: &HashSet<String>, to: Option<&str>) {
    let Page {
        layers, elements, ..
    } = page;
    let mut stayed = vec![Vec::new(); layers.len() + 1];
    let mut moved = vec![Vec::new(); layers.len() + 1];
    for mut element in elements.drain(..) {
        if moving.contains(&element.base().id) {
            set_layer(&mut element, to.map(str::to_string));
            moved[rank_of_in(layers, to)].push(element);
        } else {
            let rank = rank_of_in(layers, element.base().layer_id.as_deref());
            stayed[rank].push(element);
        }
    }
    for (stayed, moved) in stayed.iter_mut().zip(moved) {
        elements.append(stayed);
        elements.extend(moved);
    }
    release_split_members(page, moving);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{DefaultLayer, ElementBase, PageSize, ShapeElement, ShapeKind};
    use crate::engine::render;
    use crate::engine::text::FakeMeasurer;

    /// 造一页：`layers` 是 (id, 可见, 锁定)，`elements` 是 (id, 图层)，按下标顺序放进页面。
    fn page_with(layers: &[(&str, bool, bool)], elements: &[(&str, Option<&str>)]) -> Page {
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.id = "p1".to_string();
        for (id, visible, locked) in layers {
            page.layers.push(Layer {
                printable: None,
                id: id.to_string(),
                name: format!("层-{id}"),
                visible: *visible,
                locked: *locked,
            });
        }
        for (id, layer) in elements {
            page.elements.push(element(id, *layer));
        }
        page
    }

    /// 一页的文档（页面 id 是 `p1`）。
    fn doc_with(layers: &[(&str, bool, bool)], elements: &[(&str, Option<&str>)]) -> Document {
        let mut doc = Document::new("测试", PageSize::A4_LANDSCAPE);
        doc.pages[0] = page_with(layers, elements);
        doc
    }

    fn element(id: &str, layer: Option<&str>) -> Element {
        let mut element = Element::Shape(ShapeElement::new(
            0.0,
            0.0,
            10.0,
            10.0,
            ShapeKind::Rectangle,
        ));
        if let Element::Shape(shape) = &mut element {
            shape.base.id = id.to_string();
            shape.base.layer_id = layer.map(str::to_string);
        }
        element
    }

    /// 页面上的元素（按 id 找）。
    fn at<'a>(page: &'a Page, id: &str) -> &'a Element {
        page.elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素")
    }

    /// 页面上某个元素的几何（可改）。
    fn base_mut<'a>(page: &'a mut Page, id: &str) -> &'a mut ElementBase {
        match page
            .elements
            .iter_mut()
            .find(|element| element.base().id == id)
            .expect("元素")
        {
            Element::Shape(shape) => &mut shape.base,
            Element::Connector(connector) => &mut connector.base,
            Element::Text(text) => &mut text.base,
            Element::Image(image) => &mut image.base,
        }
    }

    /// 元素 id 的页面顺序。
    fn order(page: &Page) -> Vec<&str> {
        page.elements
            .iter()
            .map(|element| element.base().id.as_str())
            .collect()
    }

    /// 图层 id 的列表顺序。
    fn layer_ids(page: &Page) -> Vec<&str> {
        page.layers.iter().map(|layer| layer.id.as_str()).collect()
    }

    /// 应用修改后撤销：文档回到原样。
    fn undo_roundtrip(doc: &Document, change: &ChangeSet) {
        let mut after = doc.clone();
        change.apply(&mut after).expect("应用");
        change.invert().apply(&mut after).expect("撤销");
        assert_eq!(&after, doc, "撤销一步回到修改之前");
    }

    /// 在文档上做一次修改（按当前文档算出变更并应用）。
    fn run(doc: &mut Document, make: impl FnOnce(&Document) -> AppResult<ChangeSet>) {
        let change = make(doc).expect("修改");
        change.apply(doc).expect("应用");
    }

    #[test]
    fn a_page_without_layers_behaves_as_before() {
        let page = page_with(&[], &[("a", None)]);
        let a = at(&page, "a");
        assert!(layer_of(&page, a).is_none());
        assert!(!is_hidden(&page, a) && !is_locked(&page, a));
        assert_eq!(rank(&page, a), 0);
        assert!(is_layered(&page));
        assert_eq!(insert_index(&page, None), 1, "没有图层：新元素追加到页尾");
        assert_eq!(target_layer(&page), None);
        assert!(is_usable(&page, None));
        let mut sorted = page.clone();
        sort_by_layer(&mut sorted);
        assert_eq!(sorted, page, "没有图层时排序什么都不动");
    }

    #[test]
    fn hidden_and_locked_come_from_the_layer_and_a_missing_layer_means_default() {
        // b 藏着、c 锁着；元素 z 指向一个不存在的图层，按默认层算
        let mut page = page_with(
            &[("b", false, false), ("c", true, true)],
            &[
                ("d", None),
                ("x", Some("b")),
                ("y", Some("c")),
                ("z", Some("nope")),
            ],
        );
        assert!(!is_hidden(&page, at(&page, "d")) && !is_locked(&page, at(&page, "d")));
        assert!(is_hidden(&page, at(&page, "x")) && !is_locked(&page, at(&page, "x")));
        assert!(!is_hidden(&page, at(&page, "y")) && is_locked(&page, at(&page, "y")));
        assert_eq!(
            layer_of(&page, at(&page, "x")).map(|layer| layer.id.as_str()),
            Some("b")
        );
        assert_eq!(layer_of(&page, at(&page, "z")), None);
        assert!(!is_hidden(&page, at(&page, "z")) && !is_locked(&page, at(&page, "z")));
        assert_eq!(rank(&page, at(&page, "z")), 0);
        assert_eq!(rank(&page, at(&page, "y")), 2);
        // 默认层也能藏、能锁
        page.default_layer = DefaultLayer {
            printable: None,
            visible: false,
            locked: true,
        };
        assert!(is_hidden(&page, at(&page, "d")) && is_locked(&page, at(&page, "d")));
        // 自己锁了的元素，图层没锁也算锁定
        page.default_layer.locked = false;
        base_mut(&mut page, "d").locked = true;
        assert!(is_locked(&page, at(&page, "d")));
        assert!(!is_locked(&page, at(&page, "z")), "别的元素不受影响");
    }

    #[test]
    fn sorting_by_layer_is_stable_and_keeps_the_order_inside_a_layer() {
        let mut page = page_with(
            &[("a", true, false), ("b", true, false)],
            &[
                ("b1", Some("b")),
                ("d1", None),
                ("a1", Some("a")),
                ("d2", None),
                ("b2", Some("b")),
                ("a2", Some("a")),
            ],
        );
        assert!(!is_layered(&page));
        sort_by_layer(&mut page);
        assert_eq!(order(&page), ["d1", "d2", "a1", "a2", "b1", "b2"]);
        assert!(is_layered(&page));
        // 排好的再排不变
        sort_by_layer(&mut page);
        assert_eq!(order(&page), ["d1", "d2", "a1", "a2", "b1", "b2"]);
    }

    #[test]
    fn new_elements_land_on_top_of_their_layer() {
        let page = page_with(
            &[("a", true, false), ("b", true, false)],
            &[("d", None), ("a1", Some("a")), ("b1", Some("b"))],
        );
        assert_eq!(insert_index(&page, None), 1, "默认层的最上面：a1 之前");
        assert_eq!(insert_index(&page, Some("a")), 2, "a 层的最上面：b1 之前");
        assert_eq!(insert_index(&page, Some("b")), 3, "b 层在最上面：页尾");
        // 这一层还没有元素：落在它下面那几层的末尾
        let page = page_with(
            &[("a", true, false), ("b", true, false), ("c", true, false)],
            &[("d", None), ("b1", Some("b"))],
        );
        assert_eq!(insert_index(&page, Some("a")), 1);
        assert_eq!(insert_index(&page, Some("c")), 2);
        assert_eq!(insert_index(&page, Some("nope")), 1, "不认识的图层按默认层");
        // 直接放进页面：落在自己那一层的最上面
        let mut page = page_with(&[("a", true, false)], &[("d", None), ("a1", Some("a"))]);
        push_element(&mut page, element("x", Some("nope")));
        push_element(&mut page, element("a2", Some("a")));
        assert_eq!(order(&page), ["d", "x", "a1", "a2"]);
        assert!(is_layered(&page));
    }

    #[test]
    fn normalize_puts_elements_in_layers_and_moves_an_unusable_active_layer() {
        // 元素乱序、当前层 c 藏着：归位后当前层顺延到最高的可用层 a
        let mut page = page_with(
            &[("a", true, false), ("c", false, true)],
            &[("c1", Some("c")), ("d", None)],
        );
        page.active_layer = Some("c".to_string());
        normalize(&mut page);
        assert_eq!(order(&page), ["d", "c1"]);
        assert_eq!(page.active_layer.as_deref(), Some("a"));
        // 当前层指向不存在的图层：同样顺延
        page.active_layer = Some("gone".to_string());
        normalize(&mut page);
        assert_eq!(page.active_layer.as_deref(), Some("a"));
        // 哪一层都不可用：留在默认层
        page.layers[0].visible = false;
        page.active_layer = None;
        page.default_layer = DefaultLayer {
            printable: None,
            visible: false,
            locked: false,
        };
        normalize(&mut page);
        assert_eq!(page.active_layer, None);
        assert!(!is_usable(&page, None));
        assert!(!is_usable(&page, Some("a")));
    }

    #[test]
    fn add_appends_a_visible_unlocked_layer_and_makes_it_active() {
        let doc = doc_with(&[], &[("d", None)]);
        let change = add(&doc, "p1", None).expect("新建");
        undo_roundtrip(&doc, &change);
        let mut doc = doc;
        change.apply(&mut doc).expect("应用");
        let page = &doc.pages[0];
        assert_eq!(page.layers.len(), 1);
        assert_eq!(page.layers[0].name, "图层-1");
        assert!(page.layers[0].visible && !page.layers[0].locked);
        assert_eq!(
            page.active_layer.as_deref(),
            Some(page.layers[0].id.as_str()),
            "新图层成为当前层"
        );
        assert_eq!(order(page), ["d"], "已有元素不动");

        // 第二个不重名；给了名字就用它（首尾空白去掉）；空白名字报错、不留半成品
        add(&doc, "p1", Some("  注释 "))
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        assert_eq!(doc.pages[0].layers[1].name, "注释");
        add(&doc, "p1", None).unwrap().apply(&mut doc).unwrap();
        let names: Vec<&str> = doc.pages[0]
            .layers
            .iter()
            .map(|layer| layer.name.as_str())
            .collect();
        assert_eq!(names, ["图层-1", "注释", "图层-2"]);
        assert_eq!(
            target_layer(&doc.pages[0]).as_deref(),
            Some(doc.pages[0].layers[2].id.as_str()),
            "当前层是最后建的那一层"
        );
        let err = add(&doc, "p1", Some("   ")).expect_err("空白名字");
        assert_eq!(err.code(), "invalid_input");
        assert_eq!(doc.pages[0].layers.len(), 3);
        assert_eq!(
            add(&doc, "nope", None).expect_err("页面不存在").code(),
            "not_found"
        );
    }

    #[test]
    fn remove_sends_the_elements_to_the_default_layer_and_errors_on_the_default_layer() {
        // 删中间的 a：它的元素进默认层（落在默认层最上面），当前层顺延到 b
        let mut doc = doc_with(
            &[("a", true, false), ("b", true, false)],
            &[
                ("d1", None),
                ("a1", Some("a")),
                ("a2", Some("a")),
                ("b1", Some("b")),
            ],
        );
        doc.pages[0].active_layer = Some("a".to_string());
        let change = remove(&doc, "p1", Some("a"), None, None).expect("删除");
        undo_roundtrip(&doc, &change);
        change.apply(&mut doc).expect("应用");
        let page = &doc.pages[0];
        assert_eq!(layer_ids(page), ["b"]);
        assert_eq!(order(page), ["d1", "a1", "a2", "b1"]);
        assert!(page.elements[..3]
            .iter()
            .all(|e| e.base().layer_id.is_none()));
        assert_eq!(page.active_layer.as_deref(), Some("b"));

        // 删最上面的 b：它的元素落到默认层的最上面、a 层元素之前
        let change = remove(&doc, "p1", Some("b"), None, None).expect("删除");
        change.apply(&mut doc).expect("应用");
        let page = &doc.pages[0];
        assert!(page.layers.is_empty());
        assert_eq!(order(page), ["d1", "a1", "a2", "b1"]);
        assert_eq!(page.active_layer, None, "没有图层了：当前层是默认层");

        // 默认层删不掉；不存在的图层报 not_found
        let err = remove(&doc, "p1", None, None, None).expect_err("默认层");
        assert_eq!(err.code(), "invalid_input");
        assert_eq!(
            remove(&doc, "p1", Some("nope"), None, None)
                .expect_err("不存在")
                .code(),
            "not_found"
        );
    }

    #[test]
    fn rename_trims_rejects_blank_names_and_leaves_the_default_layer_alone() {
        let doc = doc_with(&[("a", true, false)], &[("a1", Some("a"))]);
        let change = rename(&doc, "p1", Some("a"), "  底图 ").expect("改名");
        undo_roundtrip(&doc, &change);
        let mut doc = doc;
        change.apply(&mut doc).expect("应用");
        assert_eq!(doc.pages[0].layers[0].name, "底图");
        // 名字没变：空修改（不入撤销栈）
        assert!(rename(&doc, "p1", Some("a"), "底图").unwrap().is_noop());
        let err = rename(&doc, "p1", Some("a"), "  ").expect_err("空白");
        assert_eq!(err.code(), "invalid_input");
        let err = rename(&doc, "p1", None, "x").expect_err("默认层");
        assert_eq!(err.code(), "invalid_input");
        assert_eq!(
            rename(&doc, "p1", Some("nope"), "x").unwrap_err().code(),
            "not_found"
        );
    }

    #[test]
    fn reorder_moves_a_layer_and_reflows_the_elements() {
        let doc = doc_with(
            &[("a", true, false), ("b", true, false), ("c", true, false)],
            &[
                ("d", None),
                ("a1", Some("a")),
                ("a2", Some("a")),
                ("b1", Some("b")),
                ("c1", Some("c")),
            ],
        );
        let change = reorder(&doc, "p1", Some("a"), LayerOrder::Up).expect("上移");
        undo_roundtrip(&doc, &change);
        let mut doc = doc;
        change.apply(&mut doc).expect("应用");
        assert_eq!(layer_ids(&doc.pages[0]), ["b", "a", "c"]);
        assert_eq!(
            order(&doc.pages[0]),
            ["d", "b1", "a1", "a2", "c1"],
            "a 层里仍是 a1、a2"
        );

        run(&mut doc, |doc| {
            reorder(doc, "p1", Some("c"), LayerOrder::Down)
        });
        assert_eq!(layer_ids(&doc.pages[0]), ["b", "c", "a"]);
        assert_eq!(order(&doc.pages[0]), ["d", "b1", "c1", "a1", "a2"]);

        run(&mut doc, |doc| {
            reorder(doc, "p1", Some("a"), LayerOrder::To { index: 0 })
        });
        assert_eq!(layer_ids(&doc.pages[0]), ["a", "b", "c"]);
        assert_eq!(order(&doc.pages[0]), ["d", "a1", "a2", "b1", "c1"]);

        // 越界按两端算；已经在那一头是空修改；默认层挪不动
        run(&mut doc, |doc| {
            reorder(doc, "p1", Some("a"), LayerOrder::To { index: 99 })
        });
        assert_eq!(layer_ids(&doc.pages[0]), ["b", "c", "a"]);
        assert!(reorder(&doc, "p1", Some("a"), LayerOrder::Up)
            .unwrap()
            .is_noop());
        assert!(reorder(&doc, "p1", Some("b"), LayerOrder::To { index: 0 })
            .unwrap()
            .is_noop());
        assert_eq!(
            reorder(&doc, "p1", None, LayerOrder::Up)
                .unwrap_err()
                .code(),
            "invalid_input"
        );
        assert_eq!(
            reorder(&doc, "p1", Some("nope"), LayerOrder::Up)
                .unwrap_err()
                .code(),
            "not_found"
        );
    }

    #[test]
    fn set_toggles_visibility_and_lock_and_the_active_layer() {
        let doc = doc_with(
            &[("a", true, false), ("b", true, false)],
            &[("d", None), ("a1", Some("a")), ("b1", Some("b"))],
        );
        // 设为当前层
        let change = set(&doc, "p1", Some("a"), None, None, Some(true), None).expect("当前层");
        undo_roundtrip(&doc, &change);
        let mut doc = doc;
        change.apply(&mut doc).expect("应用");
        assert_eq!(doc.pages[0].active_layer.as_deref(), Some("a"));

        // 藏起当前层：当前层顺延到最高的可用层 b
        set(&doc, "p1", Some("a"), Some(false), None, None, None)
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        assert!(!doc.pages[0].layers[0].visible);
        assert!(is_hidden(&doc.pages[0], at(&doc.pages[0], "a1")));
        assert_eq!(doc.pages[0].active_layer.as_deref(), Some("b"));

        // 藏着的、锁着的不能设为当前层；同一次里先解锁再设为当前层可以
        let err = set(&doc, "p1", Some("a"), None, None, Some(true), None).expect_err("藏着");
        assert_eq!(err.code(), "invalid_input");
        set(&doc, "p1", Some("b"), None, Some(true), None, None)
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        assert!(doc.pages[0].layers[1].locked);
        assert!(is_locked(&doc.pages[0], at(&doc.pages[0], "b1")));
        assert_eq!(
            doc.pages[0].active_layer, None,
            "b 是当前层、被锁了：顺延到默认层"
        );
        let err = set(&doc, "p1", Some("b"), None, None, Some(true), None).expect_err("锁着");
        assert_eq!(err.code(), "invalid_input");
        set(&doc, "p1", Some("b"), None, Some(false), Some(true), None)
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        assert!(!doc.pages[0].layers[1].locked);
        assert_eq!(doc.pages[0].active_layer.as_deref(), Some("b"));

        // 默认层也能藏、能锁、能当当前层
        set(&doc, "p1", None, Some(false), None, None, None)
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        assert!(!doc.pages[0].default_layer.visible);
        assert!(is_hidden(&doc.pages[0], at(&doc.pages[0], "d")));
        let err = set(&doc, "p1", None, None, None, Some(true), None).expect_err("默认层藏着");
        assert_eq!(err.code(), "invalid_input");
        set(&doc, "p1", None, Some(true), None, Some(true), None)
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        assert_eq!(doc.pages[0].active_layer, None);

        // `active` 给假等于不改；什么都没给报错；值没变是空修改
        set(&doc, "p1", Some("a"), None, None, Some(false), None)
            .unwrap()
            .apply(&mut doc)
            .unwrap();
        assert_eq!(doc.pages[0].active_layer, None);
        assert_eq!(
            set(&doc, "p1", Some("a"), None, None, None, None)
                .unwrap_err()
                .code(),
            "invalid_input"
        );
        assert!(set(&doc, "p1", Some("a"), Some(false), None, None, None)
            .unwrap()
            .is_noop());
        assert_eq!(
            set(&doc, "p1", Some("nope"), Some(true), None, None, None)
                .unwrap_err()
                .code(),
            "not_found"
        );
    }

    #[test]
    fn move_elements_puts_them_on_top_of_the_target_layer() {
        let doc = doc_with(
            &[("a", true, false), ("b", true, false)],
            &[
                ("d1", None),
                ("d2", None),
                ("a1", Some("a")),
                ("b1", Some("b")),
            ],
        );
        let ids = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<Vec<_>>();
        // d1 进 a：落在 a 层的最上面（a1 之后、b1 之前）
        let change = move_elements(&doc, "p1", &ids(&["d1"]), Some("a"), true).expect("移动");
        undo_roundtrip(&doc, &change);
        let mut doc = doc;
        change.apply(&mut doc).expect("应用");
        assert_eq!(order(&doc.pages[0]), ["d2", "a1", "d1", "b1"]);
        assert_eq!(doc.pages[0].active_layer, None, "移动元素不改当前层");

        // 两个一起进 b：保持彼此在页面上的先后（d2 在前），落在 b 层最上面
        let both = ids(&["d1", "d2"]);
        run(&mut doc, |doc| {
            move_elements(doc, "p1", &both, Some("b"), true)
        });
        assert_eq!(order(&doc.pages[0]), ["a1", "b1", "d2", "d1"]);

        // 移回默认层：落在默认层的最上面（b1 在页面上排在 d2 前面，先后不变）
        let back = ids(&["d2", "b1"]);
        run(&mut doc, |doc| move_elements(doc, "p1", &back, None, true));
        assert_eq!(order(&doc.pages[0]), ["b1", "d2", "a1", "d1"]);
        assert!(doc.pages[0].elements[..2]
            .iter()
            .all(|element| element.base().layer_id.is_none()));

        // 都已经在那一层了、或什么都没选：空修改
        assert!(move_elements(&doc, "p1", &ids(&["d2"]), None, true)
            .unwrap()
            .is_noop());
        assert!(move_elements(&doc, "p1", &[], None, true)
            .unwrap()
            .is_noop());
        assert_eq!(
            move_elements(&doc, "p1", &ids(&["d2"]), Some("nope"), true)
                .unwrap_err()
                .code(),
            "not_found"
        );
    }

    #[test]
    fn moving_a_container_or_member_only_releases_the_split_relationships() {
        let mut doc = doc_with(
            &[("target", true, false)],
            &[("outer", None), ("inner", None), ("leaf", None)],
        );
        let page = &mut doc.pages[0];
        for e in &mut page.elements[..2] {
            if let Element::Shape(s) = e {
                s.shape = ShapeKind::Container;
            }
        }
        base_mut(page, "inner").container_id = Some("outer".into());
        base_mut(page, "leaf").container_id = Some("inner".into());
        for (ids, inner, leaf) in [
            (vec!["leaf"], Some("outer"), None),
            (vec!["outer"], None, Some("inner")),
            (vec!["inner"], None, None),
            (vec!["inner", "leaf"], None, Some("inner")),
            (vec!["outer", "inner", "leaf"], Some("outer"), Some("inner")),
        ] {
            let ids: Vec<_> = ids.into_iter().map(String::from).collect();
            let change = move_elements(&doc, "p1", &ids, Some("target"), true).unwrap();
            assert_eq!(moved_ids(&change), ids);
            undo_roundtrip(&doc, &change);
            let mut moved = doc.clone();
            change.apply(&mut moved).unwrap();
            let page = &moved.pages[0];
            assert_eq!(at(page, "inner").base().container_id.as_deref(), inner);
            assert_eq!(at(page, "leaf").base().container_id.as_deref(), leaf);
        }
    }

    #[test]
    fn move_elements_takes_a_whole_group_but_leaves_what_cannot_move() {
        // h 藏着、l 锁着；g1、g2、g3 成组，其中 g3 自己锁了
        let mut doc = doc_with(
            &[("a", true, false), ("h", false, false), ("l", true, true)],
            &[
                ("e", None),
                ("g1", None),
                ("g2", None),
                ("g3", None),
                ("h1", Some("h")),
                ("l1", Some("l")),
                ("k1", Some("a")),
                ("k2", Some("a")),
            ],
        );
        for (id, group) in [
            ("g1", "g"),
            ("g2", "g"),
            ("g3", "g"),
            ("k1", "k"),
            ("k2", "k"),
        ] {
            ops::set_group(
                doc.pages[0]
                    .elements
                    .iter_mut()
                    .find(|e| e.base().id == id)
                    .unwrap(),
                Some(group.to_string()),
            );
        }
        base_mut(&mut doc.pages[0], "g3").locked = true;
        let ids = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<Vec<_>>();

        // 藏着的、锁着的（自己锁了，或在锁定的层里）不动
        assert!(
            move_elements(&doc, "p1", &ids(&["h1", "l1", "g3"]), None, true)
                .unwrap()
                .is_noop()
        );
        let page = &doc.pages[0];
        let targets = |ids: &[&str]| {
            move_targets(page, &ids.iter().map(|id| at(page, id)).collect::<Vec<_>>())
        };
        assert!(targets(&["g1", "h1", "l1"]).is_empty());
        assert_eq!(targets(&["k1", "g1"]), [None]);
        assert_eq!(targets(&["e"]), [Some("a".into())]);
        assert_eq!(targets(&["e", "k1"]), [None, Some("a".into())]);
        // 旧请求不要求目标可见，也不能绕过目标层的锁。
        assert!(move_elements(&doc, "p1", &ids(&["e"]), Some("l"), false)
            .unwrap()
            .is_noop());
        // 组里有一个成员动不了（g3 锁了）：整组不动
        assert!(move_elements(&doc, "p1", &ids(&["g1"]), Some("a"), true)
            .unwrap()
            .is_noop());
        // k 组每个成员都动得了：只点 k1 也整组走，落在目标层（默认层）的最上面
        let change = move_elements(&doc, "p1", &ids(&["k1"]), None, true).expect("移动");
        undo_roundtrip(&doc, &change);
        change.apply(&mut doc).expect("应用");
        let page = &doc.pages[0];
        assert_eq!(order(page), ["e", "g1", "g2", "g3", "k1", "k2", "h1", "l1"]);
        assert!(
            page.elements[4].base().layer_id.is_none()
                && page.elements[5].base().layer_id.is_none()
        );
        assert!(is_layered(page));
    }

    #[test]
    fn render_order_follows_the_layers_and_hidden_layers_are_not_drawn() {
        // 元素故意乱放：渲染按层分段后的顺序，藏着的层不画
        let mut page = page_with(
            &[("a", true, false), ("b", false, false), ("c", true, false)],
            &[
                ("c1", Some("c")),
                ("d1", None),
                ("b1", Some("b")),
                ("a1", Some("a")),
                ("d2", None),
            ],
        );
        sort_by_layer(&mut page);
        let items = render::render_page(&page, &FakeMeasurer);
        let ids: Vec<&str> = items.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(
            ids,
            ["d1", "d2", "a1", "c1"],
            "自下而上：默认层、a、c；藏着的 b 不画"
        );
    }

    #[test]
    fn hidden_layers_are_left_out_of_the_content_bounds() {
        let mut page = page_with(
            &[("far", true, false)],
            &[("near", None), ("far1", Some("far"))],
        );
        base_mut(&mut page, "near").x = 10.0;
        base_mut(&mut page, "far1").x = 5000.0;
        let all = ops::content_bounds(&page).expect("内容范围");
        assert!(all.max_x >= 5000.0, "看得见的时候算进来：{all:?}");
        page.layers[0].visible = false;
        let visible = ops::content_bounds(&page).expect("内容范围");
        assert!(visible.max_x < 100.0, "藏起来的层不计入：{visible:?}");
    }

    #[test]
    fn hidden_layers_are_not_routing_obstacles() {
        use crate::engine::model::{ConnectorElement, ConnectorKind, Endpoint, PortRef};
        use crate::engine::render::route_of;
        use crate::engine::routing::Route;

        // a → b 的直角线中间隔着一块 mid（在层 h 里）
        let mut page = page_with(
            &[("h", true, false)],
            &[("a", None), ("b", None), ("c", None), ("mid", Some("h"))],
        );
        for (id, x, w) in [("a", 0.0, 100.0), ("b", 260.0, 100.0), ("mid", 140.0, 80.0)] {
            let base = base_mut(&mut page, id);
            base.x = x;
            base.width = w;
            base.height = 60.0;
        }
        base_mut(&mut page, "mid").y = -10.0;
        base_mut(&mut page, "mid").height = 80.0;
        let port = |id: &str, index: u32| Endpoint::Port {
            element_id: id.to_string(),
            port: PortRef::Index { index },
        };
        page.elements[2] = Element::Connector(ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Orthogonal,
            start: port("a", 1),
            end: port("b", 3),
            waypoints: Vec::new(),
            style: Default::default(),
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
        let route = |page: &Page| {
            let Element::Connector(connector) = &page.elements[2] else {
                panic!("应是连接线");
            };
            match route_of(page, connector) {
                Route::Polyline(points) => points,
                Route::Cubic(_) => panic!("直角线应是折线"),
            }
        };

        // 看得见的时候绕开 mid（不可能是直着过去的一条线）
        let detour = route(&page);
        assert!(
            detour.iter().any(|point| point.y != 30.0),
            "应当绕开途中的图形：{detour:?}"
        );
        // 层藏起来后它不再是障碍：a 右中 → b 左中，一条直线过去
        page.layers[0].visible = false;
        assert_eq!(
            route(&page)
                .iter()
                .map(|point| (point.x, point.y))
                .collect::<Vec<_>>(),
            vec![(100.0, 30.0), (260.0, 30.0)]
        );
    }
}
