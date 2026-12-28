//! 以实际连接关系为准。没有上级的根节点按新分支处理，不靠标题或数组下标猜层级。
use super::dto::TemplateWorkspace;
use super::geom::{element_bounds, element_center, Point};
use super::model::{
    Arrowhead, ConnectorElement, ConnectorKind, Element, ElementBase, Endpoint, LineStyle, Page,
    PortRef, ShapeElement, ShapeKind,
};
use super::{layers, ops, ports, protection::ProtectionAspect};
use crate::error::{AppError, AppResult};
use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/BranchAction.ts")]
pub enum BranchAction {
    Child,
    Sibling,
    Before,
    Parent,
    Assistant,
}

pub fn link_style(ws: &TemplateWorkspace) -> (ConnectorKind, LineStyle) {
    let mut style = LineStyle::default();
    let kind = match ws.category.as_str() {
        "mindmap" if ws.subcategory != "brace" => ConnectorKind::Curved,
        "network" | "common" => ConnectorKind::Straight,
        _ => ConnectorKind::Orthogonal,
    };
    if matches!(
        ws.category.as_str(),
        "org" | "mindmap" | "network" | "common"
    ) {
        style.end_arrow = Arrowhead::None;
    }
    (kind, style)
}

/// 沿同层的排列方向找空位，保留父子层之间的距离；背景容器不参与。
pub fn find_slot(page: &Page, shape: &mut ShapeElement, side: u32, sign: f64) {
    let bounds = element_bounds(&shape.base);
    let obstacles: Vec<_> = page
        .elements
        .iter()
        .filter(|e| !matches!(e, Element::Connector(_)) && !layers::is_hidden(page, e))
        .map(|e| element_bounds(e.base()))
        .filter(|b| {
            !(b.width() > bounds.width() * 2.
                && b.height() > bounds.height() * 2.
                && b.contains(bounds))
        })
        .collect();
    let step = if side.is_multiple_of(2) {
        Point::new(bounds.width() + 20., 0.)
    } else {
        Point::new(0., bounds.height() + 12.)
    };
    for i in 0..=obstacles.len().min(256) + 1 {
        let offset = step.scale(sign * i as f64);
        let candidate = bounds.translate(offset).expand(3.);
        if !obstacles.iter().any(|b| b.intersects(candidate)) {
            shape.base.x += offset.x;
            shape.base.y += offset.y;
            return;
        }
    }
}

pub(super) fn port(shape: &ShapeElement, side: u32) -> Endpoint {
    let normal = match side {
        0 => Point::new(0., -1.),
        1 => Point::new(1., 0.),
        2 => Point::new(0., 1.),
        _ => Point::new(-1., 0.),
    };
    let index = ports::port_facing(&shape.base, ports::PortTable::of(shape), normal);
    Endpoint::Port {
        element_id: shape.base.id.clone(),
        port: index
            .map(|index| PortRef::Index { index })
            .unwrap_or(PortRef::Auto),
    }
}

pub fn insert(
    page: &Page,
    ws: &TemplateWorkspace,
    source: &ShapeElement,
    action: BranchAction,
) -> AppResult<(ops::ChangeSet, String)> {
    if !matches!(ws.category.as_str(), "mindmap" | "org") {
        return Err(AppError::InvalidInput("当前文档不支持分支".into()));
    }
    let assistant = action == BranchAction::Assistant;
    if assistant && ws.category != "org" {
        return Err(AppError::InvalidInput("当前文档不支持助理".into()));
    }
    let id = &source.base.id;
    let incoming = page.elements.iter().find_map(|e| {
        let Element::Connector(c) = e else {
            return None;
        };
        let (
            Endpoint::Port {
                element_id: from, ..
            },
            Endpoint::Port { element_id: to, .. },
        ) = (&c.start, &c.end)
        else {
            return None;
        };
        if c.topic_relation == Some(true) || to != id || from == id || layers::is_hidden(page, e) {
            return None;
        }
        let parent = ports::find_element(page, from)?;
        if layers::is_hidden(page, parent) || !matches!(parent, Element::Shape(_)) {
            return None;
        }
        Some((c, parent))
    });
    let down = ws.category == "org" || ws.subcategory == "tree";
    let side = if down {
        2
    } else if let Some((_, parent)) = incoming {
        if element_center(parent.base()).x > element_center(&source.base).x {
            3
        } else {
            1
        }
    } else {
        1
    };
    let reverse = (side + 2) % 4;
    let parent = action == BranchAction::Parent;
    let sibling =
        matches!(action, BranchAction::Before | BranchAction::Sibling) && incoming.is_some();
    // 括号是分支的连接部件，新增子项沿用已有条目的列宽和外观。
    let child = if action == BranchAction::Child
        && ws.subcategory == "brace"
        && source.shape == ShapeKind::BraceLeft
    {
        let tree = super::tree::Tree::of(page, false);
        tree.children
            .get(id.as_str())
            .into_iter()
            .flatten()
            .filter_map(|key| match ports::find_element(page, key)? {
                Element::Shape(s) if s.shape != ShapeKind::BraceLeft => Some(s),
                _ => None,
            })
            .max_by(|a, b| a.base.y.total_cmp(&b.base.y))
    } else {
        None
    };
    let sample = child.unwrap_or(source);
    let mut node = ShapeElement::new(
        sample.base.x,
        sample.base.y,
        sample.base.width,
        sample.base.height,
        sample.shape,
    );
    if ws.category == "org" {
        use super::diagram_parts::{DiagramPart, PartRole};
        node.part = Some(Box::new(DiagramPart {
            series: super::model::new_id(),
            role: if assistant {
                PartRole::Assistant
            } else if parent {
                PartRole::Manager
            } else {
                PartRole::Member
            },
        }));
    }
    node.style = sample.style.clone();
    node.stencil = sample.stencil.clone();
    if child.is_some() {
        node.base.y += sample.base.height + 12.;
    } else if assistant {
        node.base.x += source.base.width + 36.;
        node.base.y += source.base.height * 0.5;
    } else if !sibling {
        let sign = if parent { -1. } else { 1. };
        if down {
            node.base.y += sign * (node.base.height + 46.);
        } else {
            node.base.x += sign * (if side == 3 { -1. } else { 1. }) * (node.base.width + 52.);
        }
    }
    find_slot(
        page,
        &mut node,
        side,
        if action == BranchAction::Before {
            -1.
        } else {
            1.
        },
    );
    let new_id = node.base.id.clone();
    let mut changes = Vec::new();
    let (start, end) = match (action, incoming) {
        (BranchAction::Assistant, _) => (port(source, 1), port(&node, 3)),
        (BranchAction::Parent, existing) => {
            if let Some((old, _)) = existing {
                if layers::layer_locked(page, old.base.layer_id.as_deref())
                    || old.base.protects(ProtectionAspect::End)
                    || old.base.protects(ProtectionAspect::Connect)
                {
                    return Err(AppError::InvalidInput("上级连接线受保护".into()));
                }
                let mut updated = old.clone();
                updated.end = port(&node, reverse);
                changes = ops::update_elements(page, &[Element::Connector(updated)])?.elements;
            }
            (port(&node, side), port(source, reverse))
        }
        (BranchAction::Sibling | BranchAction::Before, Some((old, upper))) => {
            if layers::is_locked(page, upper) || upper.base().protection.connect {
                return Err(AppError::InvalidInput("上级节点受保护".into()));
            }
            (old.start.clone(), port(&node, reverse))
        }
        _ => (port(source, side), port(&node, reverse)),
    };
    let (connector, mut style) = link_style(ws);
    if let Some((old, _)) = incoming {
        style.color.clone_from(&old.style.color);
        style.width = old.style.width;
        style.dash = old.style.dash;
    }
    if assistant {
        style.dash = super::model::DashStyle::Dash;
    }
    let line = ConnectorElement {
        base: ElementBase::new(0., 0., 0., 0.),
        connector,
        start,
        end,
        waypoints: vec![],
        style,
        text: None,
        avoid: true,
        samples: vec![],
        added: None,
        lane_divider: None,
        topic_relation: None,
        detached_dirs: None,
        parallel: None,
        flow_animation: None,
    };
    let mut elements = [Element::Shape(node), Element::Connector(line)];
    for e in &mut elements {
        layers::assign_target(page, e);
    }
    let mut change = ops::insert_elements(page, &elements);
    if !changes.is_empty() {
        let mut after = page.elements.clone();
        ops::apply_elements(&mut after, &changes);
        ops::apply_elements(&mut after, &change.elements);
        change = ops::diff_elements(&page.id, &page.elements, &after);
    }
    if ws.subcategory == "brace" {
        let mut updated = page.clone();
        ops::apply_elements(&mut updated.elements, &change.elements);
        let changed_parent = if sibling || parent {
            incoming.map(|(_, p)| p.base().id.as_str())
        } else {
            Some(id.as_str())
        };
        if let Some(key) = changed_parent {
            super::structure::braces(&mut updated, &[key]);
        }
        change = ops::diff_elements(&page.id, &page.elements, &updated.elements);
    }
    Ok((change, new_id))
}

/// 关系线随两端移动，层级树忽略它。普通连线的外观即使一样也不能推断成关系线。
pub fn relate(page: &Page, ids: &[String], target: &str) -> Option<ops::ChangeSet> {
    let [source] = ids else { return None };
    if source == target {
        return None;
    }
    let endpoint = |id: &str| {
        let e = ports::find_element(page, id)?;
        if !matches!(e, Element::Shape(_))
            || layers::is_hidden(page, e)
            || layers::is_locked(page, e)
            || e.base().protection.connect
            || e.base().protection.select
        {
            return None;
        }
        Some(Endpoint::Port {
            element_id: id.to_owned(),
            port: PortRef::Auto,
        })
    };
    let start = endpoint(source)?;
    let end = endpoint(target)?;
    let duplicate = page.elements.iter().any(|e| {
        matches!(e,Element::Connector(c) if c.topic_relation==Some(true) && c.start==start && c.end==end)
    });
    if duplicate {
        return None;
    }
    let mut line = Element::Connector(ConnectorElement {
        base: ElementBase::new(0., 0., 0., 0.),
        connector: ConnectorKind::Curved,
        start,
        end,
        style: LineStyle {
            dash: super::model::DashStyle::Dash,
            end_arrow: Arrowhead::Open,
            ..Default::default()
        },
        text: None,
        avoid: false,
        waypoints: vec![],
        samples: vec![],
        added: None,
        lane_divider: None,
        topic_relation: Some(true),
        detached_dirs: None,
        parallel: None,
        flow_animation: None,
    });
    layers::assign_target(page, &mut line);
    Some(ops::insert_elements(page, &[line]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::templates;
    #[test]
    fn cross_branch_lines_do_not_change_numbering_folds_or_parents() {
        use crate::engine::{render, text::FakeMeasurer, topic_numbers as topics, tree};
        let mut doc = templates::document_of("mind_plan").unwrap();
        let original = doc.clone();
        let find = |title: &str| {
            doc.pages[0]
                .elements
                .iter()
                .find_map(|e| match e {
                    Element::Shape(s) if s.text.as_ref()?.content == title => {
                        Some(s.base.id.clone())
                    }
                    _ => None,
                })
                .unwrap()
        };
        let root = find("年度经营计划");
        let branch = find("市场拓展");
        let a = find("渠道合作");
        let b = find("新版上线");
        let ids = std::slice::from_ref(&a);
        let rule = topics::TopicNumbering {
            format: topics::TopicFormat::Decimal,
            levels: 0,
        };
        let numbers = topics::set(&doc.pages[0], &[root], Some(rule)).unwrap();
        numbers.apply(&mut doc).unwrap();
        let flag = topics::mark(&doc.pages[0], ids, Some(topics::TopicMark::Star)).unwrap();
        flag.apply(&mut doc).unwrap();
        let prefix = topics::labels(&doc.pages[0])[a.as_str()].clone();
        let line = relate(&doc.pages[0], ids, &b).unwrap();
        line.apply(&mut doc).unwrap();
        let page = &doc.pages[0];
        assert!(relate(page, ids, &b).is_none() && relate(page, ids, &a).is_none());
        assert_eq!(
            tree::Tree::of(page, false)
                .related(&a, tree::TreeScope::Branch)
                .len(),
            1
        );
        assert_eq!(topics::labels(page)[a.as_str()], prefix);
        let scene = render::render_page(
            page,
            &FakeMeasurer,
            &crate::engine::placeholders::TextEnv::bare(),
        );
        let marked = scene.iter().find(|e| e.id == a).unwrap();
        assert_eq!(marked.raw_text.as_deref(), Some("渠道合作"));
        let first = &marked.text[0];
        let at = Point::new(marked.x + first.x + first.width / 2., marked.y + first.y);
        assert!(marked.hits_text(at));
        assert!(!marked.hits_text(Point::new(marked.x - 30., at.y)));
        assert!(marked.text[0].content.starts_with(&format!("★ {prefix}")));
        let fold =
            tree::set_fold(page, std::slice::from_ref(&branch), &branch, false, true).unwrap();
        let mut collapsed = doc.clone();
        fold.apply(&mut collapsed).unwrap();
        tree::refresh_folds(&mut collapsed.pages[0]);
        let items = render::render_page(
            &collapsed.pages[0],
            &FakeMeasurer,
            &crate::engine::placeholders::TextEnv::bare(),
        );
        assert!(items.iter().any(|e| e.id == b));
        assert!(!items
            .iter()
            .any(|e| e.id == a || e.topic_relation == Some(true)));
        for change in [line, flag, numbers] {
            change.invert().apply(&mut doc).unwrap();
        }
        assert_eq!(doc, original);
    }

    #[test]
    fn branches_share_parents_and_undo_in_one_change() {
        for template in ["org_company", "mind_plan", "mind_tree", "mind_brainstorm"] {
            let mut doc = templates::document_of(template).unwrap();
            let ws = templates::workspace(template).unwrap();
            let before = doc.clone();
            let page = &doc.pages[0];
            let old = page
                .elements
                .iter()
                .find_map(|e| match e {
                    Element::Connector(c) => Some(c),
                    _ => None,
                })
                .unwrap();
            let Endpoint::Port { element_id, .. } = &old.end else {
                panic!()
            };
            let Element::Shape(source) = ports::find_element(page, element_id).unwrap() else {
                panic!()
            };
            let old = old.clone();
            let source = source.clone();
            for action in [
                BranchAction::Child,
                BranchAction::Sibling,
                BranchAction::Before,
                BranchAction::Parent,
            ] {
                let (change, id) = insert(&doc.pages[0], &ws, &source, action).unwrap();
                change.apply(&mut doc).unwrap();
                let page = &doc.pages[0];
                assert_eq!(page.elements.len(), before.pages[0].elements.len() + 2);
                let Element::Connector(new) = page.elements.last().unwrap() else {
                    panic!()
                };
                assert_eq!(new.style.end_arrow, Arrowhead::None);
                if action == BranchAction::Parent {
                    let Element::Connector(up) = ports::find_element(page, &old.base.id).unwrap()
                    else {
                        panic!()
                    };
                    assert!(matches!(&up.end,Endpoint::Port{element_id,..}if element_id==&id));
                    assert!(
                        matches!(&new.end,Endpoint::Port{element_id,..}if element_id==&source.base.id)
                    );
                } else if action != BranchAction::Child {
                    assert_eq!(new.start, old.start);
                }
                let node = ports::find_element(page, &id).unwrap();
                assert!(!element_bounds(node.base()).intersects(element_bounds(&source.base)));
                change.invert().apply(&mut doc).unwrap();
                assert_eq!(doc, before);
            }
        }
    }
}
