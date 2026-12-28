//! 单节点移动时的连线依赖。只在图元与层序稳定的大页使用。
//! 每帧都从起手场景合并。一路上碰过的线留在更新集合里，移出时也能清掉旧的跳线。
use super::*;
use crate::engine::{geom::spatial::BoxIndex, scene::SceneGraph};
use std::{cell::RefCell, collections::BTreeSet, sync::Arc};

#[derive(Debug)]
pub(super) struct EdgeMove {
    node: usize,
    index: Arc<RouteIndex>,
    corridors: BoxIndex,
    edges: BoxIndex,
    original: Vec<Bounds>,
    touched: RefCell<BTreeSet<usize>>,
}

impl EdgeMove {
    pub(super) fn new(page: &Page, graph: &SceneGraph, id: &str, base: &SceneBase) -> Option<Self> {
        if page.elements.len() < 200
            || base.bounds.len() != page.elements.len()
            || !graph.matches(page)
            || page
                .elements
                .iter()
                .any(|e| matches!(e,Element::Shape(s) if s.task.is_some() || s.numbering.is_some()))
        {
            return None;
        }
        let node = graph.get(id)?.0;
        if matches!(page.elements[node], Element::Connector(_)) {
            return None;
        }
        let mut corridors = Vec::new();
        let mut edges = Vec::new();
        let mut attached = Vec::new();
        for (i, e) in page.elements.iter().enumerate() {
            let Element::Connector(c) = e else {
                continue;
            };
            // 起手先纳入直接相连的线，自动线的相邻分支由选边计划补齐。
            edges.push((i, base.bounds[i]));
            if [&c.start, &c.end]
                .iter()
                .any(|end| matches!(end,Endpoint::Port{element_id,..} if element_id==id))
            {
                attached.push(i);
            } else if c.avoid && c.connector == ConnectorKind::Orthogonal {
                let [start, end] = graph.get(&c.base.id)?.1.ends.as_slice() else {
                    return None;
                };
                if let (Some(first), Some(last)) = (c.waypoints.first(), c.waypoints.last()) {
                    corridors.push((i, routing::corridor(*start, *first)));
                    corridors.push((i, routing::corridor(*last, *end)));
                } else {
                    corridors.push((i, routing::corridor(*start, *end)));
                }
            }
        }
        if edges.len() < 64 {
            return None;
        }
        let mut index = RouteIndex::build(page)?;
        index.moving = Some(node);
        let corridors = BoxIndex::new(corridors);
        let old = super::super::geom::element_bounds(page.elements[node].base());
        let mut touched: BTreeSet<_> = corridors.query(old).into_iter().map(|e| e.0).collect();
        touched.extend(&attached);
        touched.insert(node);
        Some(Self {
            node,
            index: Arc::new(index),
            corridors,
            edges: BoxIndex::new(edges),
            original: base.bounds.clone(),
            touched: RefCell::new(touched),
        })
    }

    pub(super) fn snap(
        &self,
        page: &Page,
        stationary: &[Bounds],
        changing: &[(usize, usize)],
    ) -> Vec<Bounds> {
        let mut result = stationary.to_vec();
        let touched = self.touched.borrow();
        for &(slot, i) in changing {
            if touched.contains(&i) {
                result[slot] = super::super::geom::element_bounds(&indexed_base(
                    page,
                    &page.elements[i],
                    Some(&self.index),
                ));
            }
        }
        result
    }

    pub(super) fn frame(
        &self,
        page: &Page,
        measurer: &dyn TextMeasurer,
        plan: &GestureRenderPlan,
        preview: Option<(&crate::engine::flow_routing::Preview, &[Element])>,
        env: &super::TextEnv,
    ) -> Option<(Vec<RenderItem>, Option<Bounds>)> {
        let mut dirty = self.touched.borrow_mut();
        // 邻接分支可能换边，即使它的旧路线远离移动图形。取消和落位也要更新同一集合。
        if let Some(flow) = &plan.flow {
            dirty.extend(flow.affected());
        }
        let window = super::super::geom::element_bounds(page.elements[self.node].base());
        dirty.extend(self.corridors.query(window).into_iter().map(|e| e.0));
        // 跳线可能换归属。把旧路线与新路线相交的邻居一起纳入，并求相交关系的闭包。
        // 极密的连通图直接退回全页的批量路径，限制求闭包的开销。
        let mut preview = preview
            .map(|(flow, before)| flow.routes(page, before, Some(&self.index)))
            .unwrap_or_default();
        // 只有一条线的通道被挡住时，其同组的其余折线也可能换道。
        dirty.extend(preview.keys().copied());
        let mut routes = Vec::new();
        if page.line_jump.is_some() {
            if dirty.len() > 128 {
                return None;
            }
            let mut pending: Vec<_> = dirty
                .iter()
                .filter(|&&i| i != self.node)
                .map(|&i| self.original[i])
                .collect();
            for &i in dirty.iter() {
                if let Element::Connector(c) = &page.elements[i] {
                    let route = preview
                        .remove(&i)
                        .unwrap_or_else(|| indexed_route(page, c, Some(&self.index)));
                    pending.push(route_bounds(&route));
                    routes.push((i, route));
                }
            }
            while let Some(b) = pending.pop() {
                for (i, area) in self.edges.query(b.expand(line_jump::SAME_CROSSING)) {
                    if dirty.insert(i) {
                        if dirty.len() > 128 {
                            return None;
                        }
                        if let Element::Connector(c) = &page.elements[i] {
                            routes.push((i, indexed_route(page, c, Some(&self.index))));
                        }
                        pending.push(area);
                    }
                }
            }
        }
        routes.extend(preview);
        routes.sort_unstable_by_key(|(slot, _)| *slot);
        let jumps = line_jump::PageJumps::subset(page, self.index.clone(), routes);
        let items: Vec<_> = dirty
            .iter()
            .map(|&i| render_element(page, &page.elements[i], measurer, &jumps, None, env))
            .collect();
        let fixed = plan
            .indices
            .iter()
            .filter(|i| !dirty.contains(i))
            .fold(plan.fixed, |b, &i| {
                Some(b.map_or(self.original[i], |old| old.union(self.original[i])))
            });
        let bounds = content_extent(&items, fixed);
        Some((items, bounds))
    }
}
