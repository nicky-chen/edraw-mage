//! 方向键选邻近：从当前选择集出发朝上 / 右 / 下 / 左挑最近的元素，给键盘在画布上「走」用。
//!
//! 只在可选的元素里挑（锁定的、藏着的层里的、「阻止选中」的不算）。打分看两者中心的连线：
//! 在方向上的投影是主轴距离，垂直方向的偏移算两倍——正前方的优先，斜后方的靠后。把选择集
//! 整个包住的（容器 / 底板）和被选择集包住的不算邻居；钉在选择集上的连接线也不算（它是
//! 选择集的一部分）。选择集为空时取那个方向最靠边的一个。

use super::{
    geom::{element_bounds, Bounds},
    layers,
    model::{Element, Endpoint, Page},
    render,
};

/// 四个方向，与快速添加的边同序：0 = 上，1 = 右，2 = 下，3 = 左。
const AXES: [(f64, f64); 4] = [(0.0, -1.0), (1.0, 0.0), (0.0, 1.0), (-1.0, 0.0)];

/// 垂直于方向的偏移在打分里的权重。
const LATERAL: f64 = 2.0;

fn selectable(page: &Page, element: &Element) -> bool {
    !layers::is_locked(page, element)
        && !layers::is_hidden(page, element)
        && !element.base().protection.select
}

/// 呈现几何的包围盒（连接线取路线的）。
fn bounds_of(page: &Page, element: &Element) -> Bounds {
    element_bounds(&render::presented_base(page, element))
}

/// `outer` 把 `inner` 整个包住（贴边也算）。
fn encloses(outer: &Bounds, inner: &Bounds) -> bool {
    outer.min_x <= inner.min_x
        && outer.max_x >= inner.max_x
        && outer.min_y <= inner.min_y
        && outer.max_y >= inner.max_y
}

/// 朝 `direction`（0 = 上，1 = 右，2 = 下，3 = 左）最近的可选元素；那个方向没有可选的就 `None`。
pub fn neighbor(page: &Page, selection: &[String], direction: u32) -> Option<String> {
    let &(dx, dy) = AXES.get(direction as usize)?;
    // 成组的按整组算：选中了组里任何一个，全组都是「当前」
    let groups: Vec<&str> = page
        .elements
        .iter()
        .filter(|e| selection.contains(&e.base().id))
        .filter_map(|e| e.base().group_id.as_deref())
        .collect();
    let current = |e: &Element| {
        selection.contains(&e.base().id)
            || e.base()
                .group_id
                .as_deref()
                .is_some_and(|g| groups.contains(&g))
    };
    let picked: Vec<&Element> = page.elements.iter().filter(|e| current(e)).collect();
    // 打分：主轴距离 + 副轴偏移 × 权重；落在方向背面的不算
    let score = |at: Bounds, origin: (f64, f64)| -> Option<f64> {
        let (x, y) = (at.center().x, at.center().y);
        let (along, lateral) = (
            (x - origin.0) * dx + (y - origin.1) * dy,
            (x - origin.0) * -dy + (y - origin.1) * dx,
        );
        (along > 0.0).then(|| along + LATERAL * lateral.abs())
    };
    // 一样近时取页面顺序靠后的（它画在上面）
    let nearest = |candidates: Vec<(f64, usize, String)>| {
        candidates
            .into_iter()
            .min_by(|a, b| a.0.total_cmp(&b.0).then(b.1.cmp(&a.1)))
            .map(|(_, _, id)| id)
    };
    if picked.is_empty() {
        // 没有选择集：取那个方向最靠边的
        let ranked = page
            .elements
            .iter()
            .enumerate()
            .filter(|(_, e)| selectable(page, e))
            .map(|(index, e)| {
                let at = bounds_of(page, e).center();
                (-at.x * dx - at.y * dy, index, e.base().id.clone())
            })
            .collect();
        return nearest(ranked);
    }
    let origin = picked
        .iter()
        .fold(None::<Bounds>, |all, e| {
            Some(match all {
                Some(all) => all.union(bounds_of(page, e)),
                None => bounds_of(page, e),
            })
        })
        .expect("选择集非空");
    let ranked = page
        .elements
        .iter()
        .enumerate()
        .filter(|(_, e)| selectable(page, e) && !current(e))
        .filter(|(_, e)| {
            let at = bounds_of(page, e);
            !(encloses(&at, &origin) || encloses(&origin, &at))
        })
        .filter(|(_, e)| match e {
            Element::Connector(connector) => {
                !attached(page, &connector.start, &current)
                    && !attached(page, &connector.end, &current)
            }
            _ => true,
        })
        .filter_map(|(index, e)| {
            Some((
                score(bounds_of(page, e), (origin.center().x, origin.center().y))?,
                index,
                e.base().id.clone(),
            ))
        })
        .collect();
    nearest(ranked)
}

/// 连接线的这一头钉在「当前」的元素上。
fn attached(page: &Page, endpoint: &Endpoint, current: &impl Fn(&Element) -> bool) -> bool {
    match endpoint {
        Endpoint::Free { .. } => false,
        Endpoint::Port { element_id, .. } => {
            super::ports::find_element(page, element_id).is_some_and(current)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{
        ConnectorElement, ConnectorKind, ElementBase, PortRef, ShapeElement, ShapeKind, TextElement,
    };
    use crate::engine::protection::base_mut;

    /// 一条 40×20 的直线，两头钉在 `from`、`to` 上。
    fn line(from: &str, to: &str) -> Element {
        Element::Connector(ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Straight,
            start: Endpoint::Port {
                element_id: from.to_string(),
                port: PortRef::Auto,
            },
            end: Endpoint::Port {
                element_id: to.to_string(),
                port: PortRef::Auto,
            },
            waypoints: Vec::new(),
            style: Default::default(),
            text: None,
            avoid: true,
            samples: Vec::new(),
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
        })
    }

    /// 五个 40×20 的图形：中间一个，左边、右边正前方、斜上方各一个，外加一个把中间那个
    /// 整个包住的容器。右边的正前方那个中心距 200；斜上方那个中心距约 178，但副轴偏了 110。
    struct Fixture {
        page: Page,
        middle: String,
        left: String,
        straight: String,
        diagonal: String,
        frame: String,
    }

    fn fixture() -> Fixture {
        let mut page = Page::new("test", crate::engine::model::PageSize::A4_LANDSCAPE);
        let mut shape = |x: f64, y: f64| {
            let shape = ShapeElement::new(x, y, 40.0, 20.0, ShapeKind::Rectangle);
            let id = shape.base.id.clone();
            page.elements.push(Element::Shape(shape));
            id
        };
        let middle = shape(300.0, 300.0);
        let left = shape(100.0, 300.0);
        let straight = shape(500.0, 300.0);
        let diagonal = shape(420.0, 200.0);
        let frame = ShapeElement::new(250.0, 250.0, 140.0, 120.0, ShapeKind::Container);
        let frame_id = frame.base.id.clone();
        page.elements.push(Element::Shape(frame));
        Fixture {
            page,
            middle,
            left,
            straight,
            diagonal,
            frame: frame_id,
        }
    }

    fn at(page: &Page, id: &str) -> usize {
        page.elements
            .iter()
            .position(|e| e.base().id == id)
            .expect("元素在页面上")
    }

    #[test]
    fn the_nearest_element_straight_ahead_wins_over_a_closer_diagonal_one() {
        let f = fixture();
        let selection = [f.middle.clone()];
        assert_eq!(
            neighbor(&f.page, &selection, 1).as_deref(),
            Some(f.straight.as_str())
        );
        assert_eq!(
            neighbor(&f.page, &selection, 3).as_deref(),
            Some(f.left.as_str())
        );
        // 上面只有斜上方那个可选（容器不算）；下面没有东西
        assert_eq!(
            neighbor(&f.page, &selection, 0).as_deref(),
            Some(f.diagonal.as_str())
        );
        assert_eq!(neighbor(&f.page, &selection, 2), None);
    }

    #[test]
    fn a_direction_past_the_last_one_picks_nothing() {
        let f = fixture();
        assert_eq!(neighbor(&f.page, std::slice::from_ref(&f.middle), 4), None);
        assert_eq!(neighbor(&f.page, &[], u32::MAX), None);
    }

    #[test]
    fn without_a_selection_the_edge_most_element_in_that_direction_is_taken() {
        let f = fixture();
        assert_eq!(
            neighbor(&f.page, &[], 0).as_deref(),
            Some(f.diagonal.as_str())
        );
        assert_eq!(neighbor(&f.page, &[], 3).as_deref(), Some(f.left.as_str()));
        assert_eq!(
            neighbor(&f.page, &[], 1).as_deref(),
            Some(f.straight.as_str())
        );
        // 最靠下的四个并列，取页面顺序靠后的（容器）
        assert_eq!(neighbor(&f.page, &[], 2).as_deref(), Some(f.frame.as_str()));
    }

    #[test]
    fn a_container_is_reachable_only_from_outside() {
        let f = fixture();
        let frame = f.frame.clone();
        assert_eq!(
            neighbor(&f.page, std::slice::from_ref(&frame), 1).as_deref(),
            Some(f.straight.as_str())
        );
        assert_eq!(
            neighbor(&f.page, std::slice::from_ref(&frame), 3).as_deref(),
            Some(f.left.as_str())
        );
    }

    #[test]
    fn locked_hidden_and_select_protected_elements_are_skipped() {
        let mut f = fixture();
        let straight = f.straight.clone();
        let index = at(&f.page, &straight);
        base_mut(&mut f.page.elements[index]).locked = true;
        // 正前方的锁定了就轮到斜上方的那个（它在右上方，朝右也够得着）
        assert_eq!(
            neighbor(&f.page, std::slice::from_ref(&f.middle), 1).as_deref(),
            Some(f.diagonal.as_str()),
            "正前方的锁定了"
        );
        base_mut(&mut f.page.elements[index]).locked = false;
        base_mut(&mut f.page.elements[index]).protection.select = true;
        assert_eq!(
            neighbor(&f.page, std::slice::from_ref(&f.middle), 3).as_deref(),
            Some(f.left.as_str())
        );
        // 没有选择集时也不选它们：最靠右的轮到斜上方那个
        assert_eq!(
            neighbor(&f.page, &[], 1).as_deref(),
            Some(f.diagonal.as_str())
        );
    }

    #[test]
    fn a_connector_pinned_to_the_selection_is_not_its_own_neighbor() {
        let mut page = Page::new("test", crate::engine::model::PageSize::A4_LANDSCAPE);
        let a = ShapeElement::new(100.0, 300.0, 40.0, 20.0, ShapeKind::Rectangle);
        let a_id = a.base.id.clone();
        page.elements.push(Element::Shape(a));
        let b = ShapeElement::new(500.0, 300.0, 40.0, 20.0, ShapeKind::Rectangle);
        let b_id = b.base.id.clone();
        page.elements.push(Element::Shape(b));
        let connector = line(&a_id, &b_id);
        let line_id = connector.base().id.clone();
        page.elements.push(connector);
        // 钉在两头上的连接线不算：从左边那个朝右直接到右边那个
        assert_eq!(
            neighbor(&page, std::slice::from_ref(&a_id), 1).as_deref(),
            Some(b_id.as_str())
        );
        assert_eq!(
            neighbor(&page, std::slice::from_ref(&b_id), 3).as_deref(),
            Some(a_id.as_str())
        );
        // 它钉着的元素不在选择集里时照常可选
        assert_eq!(neighbor(&page, &[], 2).as_deref(), Some(line_id.as_str()));
        assert_eq!(
            neighbor(&page, &[line_id], 1).as_deref(),
            Some(b_id.as_str())
        );
    }

    #[test]
    fn group_members_count_as_the_current_selection() {
        let mut page = Page::new("test", crate::engine::model::PageSize::A4_LANDSCAPE);
        let mut text = |x: f64, group: Option<&str>| {
            let mut base = ElementBase::new(x, 300.0, 40.0, 20.0);
            base.group_id = group.map(str::to_string);
            let id = base.id.clone();
            page.elements.push(Element::Text(TextElement {
                base,
                text: crate::engine::model::TextProps::new(String::new(), Default::default()),
                style: Default::default(),
            }));
            id
        };
        let first = text(100.0, Some("g"));
        let second = text(300.0, Some("g"));
        let far = text(600.0, None);
        // 选了组里的第一个：同组的第二个不算邻居，直接跳到远处那个
        assert_eq!(neighbor(&page, &[first], 1).as_deref(), Some(far.as_str()));
        assert_eq!(neighbor(&page, &[second], 3), None);
    }
}
