//! 组折叠、组钻取与占位框：组本身只是成员的 `group_id`（见 `ops::group_elements`）。
//!
//! 折叠起来的组记在 `Page.collapsed_groups`（组 id + 折叠时的占位框）：成员仍是页面元素，
//! 但渲染只画一个占位框（`render::render_placeholder`），拾取 / 框选 / 全选 / 吸附 / 内容范围
//! 都把成员当成不可见，只有占位框代表整组。展开只是删掉这条记录。
//!
//! 钻取是会话级视图状态（`Page.view_drill` 由 `Editor.drill` 同步）：只保留该组成员与
//! 两端都在组内的连接线，其余元素按隐藏处理；不改文档、不进撤销、不落库。

use std::collections::HashSet;

use super::geom::{self, Bounds};
use super::layers;
use super::model::{CollapsedGroup, ConnectorElement, Element, Endpoint, Page};

/// 一个组名下的全部成员元素（按页面顺序）。
pub fn members<'a>(page: &'a Page, group: &str) -> Vec<&'a Element> {
    page.elements
        .iter()
        .filter(|element| element.base().group_id.as_deref() == Some(group))
        .collect()
}

/// 页面上有没有这个组（至少有一个成员）。
pub fn exists(page: &Page, group: &str) -> bool {
    page.elements
        .iter()
        .any(|element| element.base().group_id.as_deref() == Some(group))
}

/// 这个组是不是折叠着。
pub fn is_collapsed(page: &Page, group: &str) -> bool {
    page.collapsed_groups
        .iter()
        .any(|entry| entry.group_id == group)
}

/// 元素属于折叠着的组（它自己或同组）。
pub fn collapsed_member(page: &Page, element: &Element) -> bool {
    element
        .base()
        .group_id
        .as_deref()
        .is_some_and(|group| is_collapsed(page, group))
}

/// 元素是不是折叠组的占位代表（按页面顺序第一个成员）。只有它渲染成占位框、代表整组被拾取。
pub fn is_placeholder(page: &Page, element: &Element) -> bool {
    let Some(group) = element.base().group_id.as_deref() else {
        return false;
    };
    if !is_collapsed(page, group) {
        return false;
    }
    page.elements
        .iter()
        .find(|candidate| candidate.base().group_id.as_deref() == Some(group))
        .is_some_and(|first| first.base().id == element.base().id)
}

/// 折叠后不渲染、不拾取、不算入内容范围的成员（占位代表不算）。
pub fn hidden_by_collapse(page: &Page, element: &Element) -> bool {
    collapsed_member(page, element) && !is_placeholder(page, element)
}

/// 占位框：优先按成员当下的呈现外接框算；组里一个成员都没有时退回折叠时存的框。
pub fn placeholder_bounds(page: &Page, group: &str) -> Option<Bounds> {
    let mut bounds: Option<Bounds> = None;
    let mut any = false;
    for element in members(page, group) {
        any = true;
        let base = super::render::presented_base(page, element);
        let next = geom::element_bounds(&base);
        bounds = Some(match bounds {
            Some(current) => current.union(next),
            None => next,
        });
    }
    if any {
        bounds
    } else {
        page.collapsed_groups
            .iter()
            .find(|entry| entry.group_id == group)
            .map(|entry| entry.bounds)
    }
}

/// 元素当前的占位框（不是折叠组的占位代表时为 `None`）。
pub fn placeholder_box(page: &Page, element: &Element) -> Option<Bounds> {
    if !is_placeholder(page, element) {
        return None;
    }
    element
        .base()
        .group_id
        .as_deref()
        .and_then(|group| placeholder_bounds(page, group))
}

/// 折叠一个组：把组记进 `collapsed_groups`（占位框初始化成成员当下的外接框）。已折叠时原样返回。
pub fn collapse(page: &Page, group: &str) -> Option<Page> {
    if !exists(page, group) || is_collapsed(page, group) {
        return None;
    }
    let bounds = placeholder_bounds(page, group)?;
    let mut after = page.clone();
    after.collapsed_groups.push(CollapsedGroup {
        group_id: group.to_string(),
        bounds,
    });
    Some(after)
}

/// 展开一个组：删掉它的折叠记录。没折叠时原样返回 `None`。
pub fn expand(page: &Page, group: &str) -> Option<Page> {
    if !is_collapsed(page, group) {
        return None;
    }
    let mut after = page.clone();
    after
        .collapsed_groups
        .retain(|entry| entry.group_id != group);
    Some(after)
}

/// 解组 / 组不存在后清掉不再有成员的折叠记录（整页快照用）。
pub fn prune(page: &mut Page) {
    let alive: HashSet<String> = page
        .elements
        .iter()
        .filter_map(|element| element.base().group_id.clone())
        .collect();
    page.collapsed_groups
        .retain(|entry| alive.contains(&entry.group_id));
}

/// 连接线两端都钉在组内成员上（钻取时算「组内连接线」）。
fn connector_inside(page: &Page, connector: &ConnectorElement, group: &str) -> bool {
    let inside = |end: &Endpoint| match end {
        Endpoint::Port { element_id, .. } => page
            .elements
            .iter()
            .find(|element| element.base().id == *element_id)
            .is_some_and(|element| element.base().group_id.as_deref() == Some(group)),
        _ => false,
    };
    inside(&connector.start) && inside(&connector.end)
}

/// 元素在不在当前钻取范围内（没有钻取时永远是）。
pub fn in_drill(page: &Page, element: &Element) -> bool {
    let Some(group) = page.view_drill.as_deref() else {
        return true;
    };
    if element.base().group_id.as_deref() == Some(group) {
        return true;
    }
    matches!(element, Element::Connector(connector) if connector_inside(page, connector, group))
}

/// 钻取把元素排除掉了（当作隐藏：不渲染、不拾取、不吸附、不计内容范围）。
pub fn hidden_by_drill(page: &Page, element: &Element) -> bool {
    page.view_drill.is_some() && !in_drill(page, element)
}

/// 渲染 / 拾取 / 框选等「页面上看得见的东西」：图层可见、没被折叠藏起来、在钻取范围内。
pub fn visible(page: &Page, element: &Element) -> bool {
    !layers::is_hidden(page, element)
        && !hidden_by_collapse(page, element)
        && !hidden_by_drill(page, element)
}

/// 把命中折叠组占位代表的 id 展开成整组成员（按页面顺序，其余 id 保持原次序并去重）。
pub fn expand_collapsed(page: &Page, ids: &[String]) -> Vec<String> {
    let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let selected_groups: HashSet<&str> = page
        .elements
        .iter()
        .filter(|element| {
            wanted.contains(element.base().id.as_str()) && is_placeholder(page, element)
        })
        .filter_map(|element| element.base().group_id.as_deref())
        .collect();
    page.elements
        .iter()
        .filter(|element| {
            wanted.contains(element.base().id.as_str())
                || element
                    .base()
                    .group_id
                    .as_deref()
                    .is_some_and(|group| selected_groups.contains(group))
        })
        .map(|element| element.base().id.clone())
        .collect()
}
