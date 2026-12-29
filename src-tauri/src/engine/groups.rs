//! 组折叠、组钻取与占位框：组本身只是成员的 `group_id`（见 `ops::group_elements`）。
//!
//! 折叠起来的组记在 `Page.collapsed_groups`（组 id + 折叠时的占位框）：成员仍是页面元素，
//! 但渲染只画一个占位框（`render::render_placeholder`），拾取 / 框选 / 全选 / 吸附 / 内容范围
//! 都把成员当成不可见，只有占位框代表整组。展开只是删掉这条记录。
//!
//! 钻取是会话级视图状态（`Page.view_drill` 由 `Editor.drill` 同步）：只保留该组成员与
//! 两端都在组内的连接线，其余元素按隐藏处理；不改文档、不进撤销、不落库。钻取时落进页面的
//! 编组（表格、粘贴进来的组）登记在 `Page.nested_groups`，连同它们的成员一起算在钻取范围内。

use std::collections::HashSet;

use super::geom::{self, Bounds};
use super::layers;
use super::model::{
    CollapsedGroup, ConnectorElement, Element, ElementBase, Endpoint, NestedGroup, Page,
};
use super::protection::{Protection, ProtectionAspect};

/// 占位框的最小边长（pt）：成员缩成一个点时占位框仍画得出来、点得到。
pub const PLACEHOLDER_MIN: f64 = 24.0;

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

/// 元素被图层、折叠分支或钻取范围藏起来（与 `layers::is_hidden` 同口径，只是不看折叠）。
/// 判定占位代表时只能用它：[`visible`] 反过来要问占位代表是谁，会绕成一圈。
fn hidden_elsewhere(page: &Page, element: &Element) -> bool {
    element.base().branch_hidden
        || layers::layer_hidden(page, element)
        || hidden_by_drill(page, element)
}

/// 折叠组的占位代表：按页面顺序第一个没被层 / 分支 / 钻取范围藏起来的成员（都藏着时退回
/// 第一个成员，反正整组都不渲染）。组不存在时为 `None`。
pub fn representative<'a>(page: &'a Page, group: &str) -> Option<&'a Element> {
    let mut first: Option<&Element> = None;
    for element in &page.elements {
        if element.base().group_id.as_deref() != Some(group) {
            continue;
        }
        if first.is_none() {
            first = Some(element);
        }
        if !hidden_elsewhere(page, element) {
            return Some(element);
        }
    }
    first
}

/// 元素是不是折叠组的占位代表（见 [`representative`]）。只有它渲染成占位框、代表整组被拾取。
pub fn is_placeholder(page: &Page, element: &Element) -> bool {
    let Some(group) = element.base().group_id.as_deref() else {
        return false;
    };
    if !is_collapsed(page, group) {
        return false;
    }
    representative(page, group).is_some_and(|first| first.base().id == element.base().id)
}

/// 折叠后不渲染、不拾取、不算入内容范围的成员（占位代表不算）。
pub fn hidden_by_collapse(page: &Page, element: &Element) -> bool {
    collapsed_member(page, element) && !is_placeholder(page, element)
}

/// 占位框的框：短边不足 [`PLACEHOLDER_MIN`] 的从左上角撑到最小边长。渲染、命中、框选、
/// 选中框与内容范围都按它算，几处才对得上。
pub fn placeholder_frame(bounds: Bounds) -> Bounds {
    Bounds::from_rect(
        bounds.min_x,
        bounds.min_y,
        bounds.width().max(PLACEHOLDER_MIN),
        bounds.height().max(PLACEHOLDER_MIN),
    )
}

/// 占位框：按成员当下的呈现外接框算（见 [`placeholder_frame`]）；组里一个成员都没有时退回
/// 折叠时存的框。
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
    let bounds = if any {
        bounds
    } else {
        page.collapsed_groups
            .iter()
            .find(|entry| entry.group_id == group)
            .map(|entry| entry.bounds)
    };
    bounds.map(placeholder_frame)
}

/// 占位框参与选中框计算时的几何：不旋转、不镜像的矩形（id 是新发的，只做几何用）。
pub fn placeholder_base(bounds: Bounds) -> ElementBase {
    ElementBase::new(bounds.min_x, bounds.min_y, bounds.width(), bounds.height())
}

/// 占位框的锁定与保护清单：按全组成员汇总——任一成员锁定（自己锁了，或在锁定的层里）占位框
/// 就算锁定，保护清单取并集。界面照它决定哪些控件置灰。
pub fn placeholder_guard(page: &Page, group: &str) -> (bool, Protection) {
    let mut locked = false;
    let mut protection = Protection::default();
    for element in members(page, group) {
        locked |= layers::is_locked(page, element);
        let own = &element.base().protection;
        for aspect in ProtectionAspect::ALL {
            if own.has(aspect) {
                protection.set(aspect, true);
            }
        }
    }
    (locked, protection)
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

/// 页面上还有成员的组。
fn alive_groups(page: &Page) -> HashSet<String> {
    page.elements
        .iter()
        .filter_map(|element| element.base().group_id.clone())
        .collect()
}

/// 解组 / 组不存在后清掉不再有成员的折叠记录，以及组已无成员、或父组不在的钻取子组登记
/// （整页快照用）。
pub fn prune(page: &mut Page) {
    let alive = alive_groups(page);
    page.collapsed_groups
        .retain(|entry| alive.contains(&entry.group_id));
    page.nested_groups
        .retain(|entry| alive.contains(&entry.group) && alive.contains(&entry.parent));
}

/// 动画分步：每步只留页面上还存在的元素，一步不剩的丢掉（元素删掉之后分步不留悬空的 id）。
pub fn prune_steps(page: &mut Page) {
    let alive: HashSet<String> = page
        .elements
        .iter()
        .map(|element| element.base().id.clone())
        .collect();
    for step in &mut page.steps {
        step.ids.retain(|id| alive.contains(id));
    }
    page.steps.retain(|step| !step.ids.is_empty());
}

/// `group` 在不在 `drill` 的钻取范围里：就是 `drill` 自己，或是登记在它名下的钻取子组——沿
/// `parent` 向上走得着它就算（登记可能有环，最多走登记条数那么远）。
pub fn nested_under(page: &Page, group: &str, drill: &str) -> bool {
    let mut current = group.to_string();
    for _ in 0..page.nested_groups.len() {
        if current == drill {
            return true;
        }
        match page
            .nested_groups
            .iter()
            .find(|entry| entry.group == current)
        {
            Some(entry) => current.clone_from(&entry.parent),
            None => return false,
        }
    }
    current == drill
}

/// 把 `group` 登记成 `drill` 的钻取子组（已登记、或它就是 `drill` 自己时不动）。返回是不是新登记的。
pub fn register_nested(page: &mut Page, group: &str, drill: &str) -> bool {
    if group == drill
        || page
            .nested_groups
            .iter()
            .any(|entry| entry.group == group && entry.parent == drill)
    {
        return false;
    }
    page.nested_groups.push(NestedGroup {
        group: group.to_string(),
        parent: drill.to_string(),
    });
    true
}

/// 连接线两端都钉在 `drill` 范围内的元素上（钻取时算「组内连接线」）。
fn connector_inside(page: &Page, connector: &ConnectorElement, drill: &str) -> bool {
    let inside = |end: &Endpoint| match end {
        Endpoint::Port { element_id, .. } => page
            .elements
            .iter()
            .find(|element| element.base().id == *element_id)
            .and_then(|element| element.base().group_id.as_deref())
            .is_some_and(|group| nested_under(page, group, drill)),
        _ => false,
    };
    inside(&connector.start) && inside(&connector.end)
}

/// 元素在不在当前钻取范围内（没有钻取时永远是）：组的成员（含登记的钻取子组的成员），
/// 或两端都钉在范围内的连接线。
pub fn in_drill(page: &Page, element: &Element) -> bool {
    let Some(drill) = page.view_drill.as_deref() else {
        return true;
    };
    if element
        .base()
        .group_id
        .as_deref()
        .is_some_and(|group| nested_under(page, group, drill))
    {
        return true;
    }
    matches!(element, Element::Connector(connector) if connector_inside(page, connector, drill))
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
/// 整组成员全算——藏在层里的也跟着选上，与点选占位框的结果一致。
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Layer, PageStep, ShapeElement, ShapeKind};

    fn shape(group: Option<&str>, layer: Option<&str>) -> Element {
        let mut shape = ShapeElement::new(0.0, 0.0, 40.0, 30.0, ShapeKind::Rectangle);
        shape.base.group_id = group.map(str::to_string);
        shape.base.layer_id = layer.map(str::to_string);
        Element::Shape(shape)
    }

    fn id(element: &Element) -> &str {
        &element.base().id
    }

    fn render(page: &Page) -> Vec<super::super::render::RenderItem> {
        super::super::render::render_page(
            page,
            &crate::engine::text::FakeMeasurer,
            &crate::engine::placeholders::TextEnv::bare(),
        )
    }

    #[test]
    fn placeholder_representative_skips_members_hidden_by_layer_branch_or_drill() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        page.layers.push(Layer {
            id: "hidden".to_string(),
            name: "藏层".to_string(),
            visible: false,
            locked: false,
            printable: None,
        });
        page.elements = vec![
            shape(Some("g"), Some("hidden")),
            shape(Some("g"), None),
            shape(Some("g"), None),
        ];
        page.collapsed_groups.push(CollapsedGroup {
            group_id: "g".to_string(),
            bounds: Bounds::from_rect(0.0, 0.0, 10.0, 10.0),
        });
        // 第一个成员在隐藏层：占位代表顺延到第一个看得见的成员，占位框照样渲染
        assert!(!is_placeholder(&page, &page.elements[0]));
        assert!(is_placeholder(&page, &page.elements[1]));
        assert!(!is_placeholder(&page, &page.elements[2]));
        let items = render(&page);
        assert_eq!(items.len(), 1, "只有占位框");
        assert_eq!(items[0].id, page.elements[1].base().id);

        // 分支藏起来的同理
        crate::engine::protection::base_mut(&mut page.elements[1]).branch_hidden = true;
        assert!(is_placeholder(&page, &page.elements[2]));
        crate::engine::protection::base_mut(&mut page.elements[1]).branch_hidden = false;

        // 钻取别的组时全都藏着：退回第一个成员，整组照旧不渲染
        page.view_drill = Some("other".to_string());
        assert!(is_placeholder(&page, &page.elements[0]));
        assert!(render(&page).is_empty());
    }

    #[test]
    fn placeholder_frame_keeps_a_minimum_side_and_hits_its_border() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        let mut first = ShapeElement::new(100.0, 80.0, 0.0, 0.0, ShapeKind::Rectangle);
        first.base.group_id = Some("g".to_string());
        let mut second = ShapeElement::new(100.0, 80.0, 0.0, 0.0, ShapeKind::Rectangle);
        second.base.group_id = Some("g".to_string());
        page.elements = vec![Element::Shape(first), Element::Shape(second)];
        page.collapsed_groups.push(CollapsedGroup {
            group_id: "g".to_string(),
            bounds: Bounds::from_rect(0.0, 0.0, 0.0, 0.0),
        });
        // 全组 0 尺寸：占位框撑到最小边长，从左上角伸出
        let frame = placeholder_bounds(&page, "g").expect("占位框");
        assert_eq!(
            frame,
            Bounds::from_rect(100.0, 80.0, PLACEHOLDER_MIN, PLACEHOLDER_MIN)
        );
        assert_eq!(
            frame,
            placeholder_frame(geom::element_bounds(page.elements[0].base()))
        );
        let item = render(&page).remove(0);
        assert_eq!(
            (item.x, item.y, item.width, item.height),
            (100.0, 80.0, PLACEHOLDER_MIN, PLACEHOLDER_MIN)
        );
        // 命中与渲染同一个框：边框上的点命中
        let hit = placeholder_box(&page, &page.elements[0]).expect("占位代表的框");
        assert_eq!(hit, frame);
        assert!(hit.contains_point(geom::Point::new(100.0 + PLACEHOLDER_MIN - 0.5, 80.0 + 0.5)));
        assert!(!hit.contains_point(geom::Point::new(100.0 - PLACEHOLDER_MIN, 80.0)));
        // 正常尺寸的组不受最小边长影响
        let first = crate::engine::protection::base_mut(&mut page.elements[0]);
        first.width = 200.0;
        first.height = 60.0;
        assert_eq!(
            placeholder_bounds(&page, "g"),
            Some(Bounds::from_rect(100.0, 80.0, 200.0, 60.0))
        );
    }

    #[test]
    fn placeholder_guard_aggregates_locks_and_protection_over_every_member() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        page.layers.push(Layer {
            id: "locked".to_string(),
            name: "锁层".to_string(),
            visible: true,
            locked: true,
            printable: None,
        });
        let mut a = shape(Some("g"), None);
        crate::engine::protection::base_mut(&mut a).protection.x = true;
        let mut b = shape(Some("g"), Some("locked"));
        crate::engine::protection::base_mut(&mut b).protection.text = true;
        page.elements = vec![a.clone(), b.clone(), shape(Some("g"), None)];
        let (locked, protection) = placeholder_guard(&page, "g");
        assert!(locked, "任一成员在锁定的层里即锁定");
        assert!(protection.x && protection.text && !protection.width);
        // 渲染项带汇总后的锁定与保护清单
        page.collapsed_groups.push(CollapsedGroup {
            group_id: "g".to_string(),
            bounds: Bounds::from_rect(0.0, 0.0, 10.0, 10.0),
        });
        let item = render(&page).remove(0);
        assert!(item.locked);
        assert_eq!(item.protection, protection);
        assert_eq!(item.id, id(&a), "占位代表仍是第一个成员");
    }

    #[test]
    fn nested_groups_extend_the_drill_scope_and_connectors_follow() {
        use crate::engine::model::{ConnectorElement, ConnectorKind, ElementBase, LineStyle};
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        let a = shape(Some("outer"), None);
        let cell = shape(Some("table"), None);
        let stray = shape(Some("elsewhere"), None);
        let loose = shape(None, None);
        let wire = |from: &Element, to: &Element| {
            Element::Connector(ConnectorElement {
                base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
                connector: ConnectorKind::Straight,
                start: Endpoint::Port {
                    element_id: from.base().id.clone(),
                    port: crate::engine::model::PortRef::Index { index: 0 },
                },
                end: Endpoint::Port {
                    element_id: to.base().id.clone(),
                    port: crate::engine::model::PortRef::Index { index: 0 },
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
            })
        };
        let inside_wire = wire(&a, &cell);
        let outside_wire = wire(&cell, &stray);
        page.elements = vec![a, cell, stray, loose, inside_wire, outside_wire];
        page.view_drill = Some("outer".to_string());
        // 没登记：表格不在钻取范围内，组到它的连接线也不在
        assert!(hidden_by_drill(&page, &page.elements[1]));
        assert!(hidden_by_drill(&page, &page.elements[4]));
        assert!(register_nested(&mut page, "table", "outer"));
        assert!(
            !register_nested(&mut page, "table", "outer"),
            "重复登记不动"
        );
        assert!(
            !register_nested(&mut page, "outer", "outer"),
            "自己不登记成自己的子组"
        );
        assert!(nested_under(&page, "table", "outer"));
        assert!(nested_under(&page, "outer", "outer"));
        assert!(!nested_under(&page, "elsewhere", "outer"));
        assert!(in_drill(&page, &page.elements[1]));
        assert!(in_drill(&page, &page.elements[4]), "组到子组的连接线算组内");
        assert!(hidden_by_drill(&page, &page.elements[2]));
        assert!(hidden_by_drill(&page, &page.elements[3]));
        assert!(
            hidden_by_drill(&page, &page.elements[5]),
            "子组到组外的连接线不算"
        );
        // 子组自己的子组：沿 parent 向上走得着就算
        assert!(register_nested(&mut page, "inner", "table"));
        let inner = shape(Some("inner"), None);
        page.elements.push(inner);
        assert!(in_drill(&page, page.elements.last().unwrap()));
        // 登记有环也不死循环
        page.nested_groups.push(NestedGroup {
            group: "outer".to_string(),
            parent: "inner".to_string(),
        });
        assert!(nested_under(&page, "inner", "outer"));
        assert!(nested_under(&page, "nowhere", "outer") == false);
        // 清理：组没成员、父组不在的登记都去掉
        page.elements
            .retain(|element| element.base().group_id.as_deref() != Some("inner"));
        prune(&mut page);
        assert_eq!(
            page.nested_groups
                .iter()
                .filter(|entry| entry.group == "inner")
                .count(),
            0
        );
        page.elements
            .retain(|element| element.base().group_id.as_deref() != Some("outer"));
        prune(&mut page);
        assert!(page
            .nested_groups
            .iter()
            .all(|entry| entry.parent != "outer"));
    }

    #[test]
    fn prune_steps_drops_missing_ids_and_empty_steps() {
        let mut page = Page::new("页", crate::engine::model::PageSize::A4_LANDSCAPE);
        let a = shape(None, None);
        let b = shape(None, None);
        page.elements = vec![a, b];
        page.steps = vec![
            PageStep {
                ids: vec![id(&page.elements[0]).to_string(), "gone".to_string()],
            },
            PageStep {
                ids: vec!["gone".to_string()],
            },
            PageStep {
                ids: vec![id(&page.elements[1]).to_string()],
            },
        ];
        prune_steps(&mut page);
        assert_eq!(
            page.steps,
            vec![
                PageStep {
                    ids: vec![id(&page.elements[0]).to_string()]
                },
                PageStep {
                    ids: vec![id(&page.elements[1]).to_string()]
                }
            ]
        );
    }
}
