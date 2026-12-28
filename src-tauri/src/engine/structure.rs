//! 模板专用操作。预览与落图共享 plan；只返回画布需要的包围框和文案。
use super::{
    branches::{find_slot, port},
    diagram_parts::{DiagramPart, PartRole as Role},
    geom::{element_bounds as bounds, element_center as center, Bounds, Point},
    layers,
    model::{
        new_id, ConnectorElement, ConnectorKind, Element, ElementBase, Endpoint, Page, PortRef,
        ShapeElement, ShapeKind, TextProps,
    },
    ops, ports,
    protection::base_mut,
    tree::{Tree, TreeScope},
};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
mod branch_layout;
pub use branch_layout::{BranchPattern, BranchRestore};
mod placement;
pub use StructureAction as Action;
mod symbols;
pub(crate) use placement::{braces, outline_level};
use placement::{place, radius, reparent, slots};
use symbols::insert;

#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/StructureAction.ts")]
pub enum StructureAction {
    BranchLayout {
        id: String,
        pattern: BranchPattern,
    },
    Fork {
        yes: String,
        no: String,
    },
    Splice {
        title: String,
    },
    Chain {
        title: String,
    },
    Parent {
        at: Point,
        down: bool,
    },
    Place {
        at: Point,
    },
    Radius {
        at: Point,
    },
    Callout {
        at: Point,
    },
    Event {
        title: String,
    },
    Date {
        at: Point,
        end: bool,
    },
    Symbol {
        role: Role,
        at: Point,
    },
    Field {
        title: String,
    },
    Range {
        at: Point,
    },
    RemoveEvent,
    ReverseTimeline,
    TimelineIcon {
        id: String,
        shape: ShapeKind,
    },
    AddCategory {
        above: bool,
        title: String,
        cause: String,
    },
}
/// 只读查询不进入 ArrangeAction。老的操作请求仍直接按原协议读取。
#[derive(Debug, Deserialize, TS)]
#[serde(untagged)]
#[ts(export, export_to = "../../src/lib/types/bindings/StructureProbe.ts")]
pub enum StructureProbe {
    Action(StructureAction),
    Hint(StructureHint),
}
#[derive(Debug, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/StructureHint.ts")]
pub enum StructureHint {
    Library {
        request: super::dto::InsertShapeRequest,
    },
    Candidate {
        request: super::dto::ConnectedInsertRequest,
    },
    InsertCell {
        group: String,
        column: bool,
        index: usize,
    },
    Reflow {
        right: bool,
    },
    AtSource {
        id: String,
        action: StructureAction,
    },
    Inspect {
        id: String,
    },
}
#[derive(Debug, Default, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/StructurePreview.ts")]
pub struct StructurePreview {
    pub boxes: Vec<(Bounds, String)>,
    pub target: Option<Bounds>,
    pub lines: Vec<(String, Option<String>)>,
    pub new_area: Option<Bounds>,
    pub inspection: Option<StructureInfo>,
    pub target_name: Option<String>,
    pub outlines: Vec<(String, String)>,
    /// 从图库拖图形、松开会把它接进这条连接线（落线插入）；不接为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub split: Option<String>,
}
#[derive(Debug, Default, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/StructureInfo.ts")]
pub struct StructureInfo {
    pub paths: Vec<Trace>,
    pub crossing: Vec<String>,
    pub ports: Vec<(Point, bool)>,
    pub slots: Vec<(Bounds, bool)>,
    pub parent: bool,
    pub place: bool,
    pub owner: Option<String>,
    pub radius: Option<Point>,
    pub pin: Option<Point>,
    pub gap: Option<Point>,
    pub chain: Option<Point>,
    pub landing: Option<Bounds>,
    pub slot: Option<Bounds>,
    pub dates: Option<(Point, Point)>,
    pub range: Option<Point>,
    pub reverse_timeline: bool,
    pub endpoints: Vec<Bounds>,
    pub splice: Option<Point>,
    pub table_origin: Option<Point>,
    pub cascade: Vec<(Bounds, String)>,
    pub retry_lines: Vec<String>,
    pub landing_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub branch_pattern: Option<BranchPattern>,
}
pub type Info = StructureInfo;
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Trace.ts")]
pub struct Trace {
    pub label: String,
    pub name: String,
    pub target: Bounds,
    pub lines: Vec<String>,
    pub incoming: bool,
    pub collaboration: bool,
    pub critical: Option<bool>,
}

fn part(e: &Element) -> Option<&DiagramPart> {
    if let Element::Shape(s) = e {
        s.part.as_deref()
    } else {
        None
    }
}
fn role(e: &Element) -> Option<Role> {
    part(e).map(|p| p.role)
}
fn tag(s: &mut ShapeElement, role: Role, series: &str) {
    s.part = Some(Box::new(DiagramPart {
        series: series.into(),
        role,
    }));
}
fn title(e: &Element) -> String {
    match e {
        Element::Shape(s) => s.text.as_ref(),
        Element::Connector(c) => c.text.as_ref(),
        Element::Text(t) => Some(&t.text),
        _ => None,
    }
    .map(|t| t.content.clone())
    .unwrap_or_default()
}
fn editable(page: &Page, e: &Element) -> bool {
    !layers::is_hidden(page, e) && !layers::is_locked(page, e) && e.base().protection.is_empty()
}
fn ends(c: &ConnectorElement) -> Option<(&str, &str)> {
    let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
        (&c.start, &c.end)
    else {
        return None;
    };
    Some((a, b))
}
fn edges(page: &Page) -> impl Iterator<Item = (&ConnectorElement, &str, &str)> {
    page.elements.iter().filter_map(|e| {
        let Element::Connector(c) = e else {
            return None;
        };
        let (a, b) = ends(c)?;
        (!layers::is_hidden(page, e)).then_some((c, a, b))
    })
}
fn describe(page: &Page, source: &Element, info: &mut Info) {
    use std::collections::{HashMap, HashSet};
    let id = source.base().id.as_str();
    let nodes: HashMap<_, _> = page
        .elements
        .iter()
        .filter(|e| !layers::is_hidden(page, e))
        .map(|e| (e.base().id.as_str(), e))
        .collect();
    let lines: Vec<_> = edges(page)
        .filter(|(_, a, b)| nodes.contains_key(a) && nodes.contains_key(b))
        .collect();
    let zones: Vec<_> = nodes
        .values()
        .filter(|e| role(e) == Some(Role::Zone))
        .collect();
    let zone = |key: &str| {
        zones
            .iter()
            .position(|e| bounds(e.base()).contains_point(center(nodes[key].base())))
    };
    if role(source) == Some(Role::MatrixMember) {
        let cell = nodes.values().find_map(|e| {
            let Element::Shape(s) = e else { return None };
            (s.table_cell.is_some() && bounds(&s.base).contains_point(center(source.base())))
                .then_some(s)
        });
        if let Some(s) = cell {
            if let Some(span) = &s.table_cell {
                for &(c, _, to) in &lines {
                    let Element::Shape(header) = nodes[to] else {
                        continue;
                    };
                    if s.base.group_id != header.base.group_id {
                        continue;
                    }
                    let Some(h) = &header.table_cell else {
                        continue;
                    };
                    let collaboration = h.row == span.row && h.col == 0;
                    if !(collaboration || h.col == span.col && h.row == 0) {
                        continue;
                    }
                    info.paths.push(Trace {
                        label: String::new(),
                        name: title(nodes[to]),
                        target: bounds(&header.base),
                        lines: vec![c.base.id.clone()],
                        incoming: true,
                        collaboration,
                        critical: None,
                    });
                }
            }
        }
    }
    let mut outbound = HashMap::<_, Vec<_>>::new();
    let mut inbound = HashMap::<_, Vec<_>>::new();
    for &(c, a, b) in &lines {
        if !zones.is_empty() && zone(a) != zone(b) {
            info.crossing.push(c.base.id.clone());
        }
        if c.topic_relation != Some(true) {
            outbound.entry(a).or_default().push((b, c));
            inbound.entry(b).or_default().push((a, c));
        }
    }
    info.parent = inbound.get(id).is_some_and(|l| l.len() == 1);
    for &(c, a, b) in lines
        .iter()
        .filter(|(_, a, b)| *a == id || *b == id)
        .take(64)
    {
        let incoming = b == id;
        let next = if incoming { a } else { b };
        // 失败分支只走到重新汇入主线的节点，不沿回路再把成功分支点亮。
        if !incoming && role(nodes[next]) == Some(Role::RetryStep) {
            info.retry_lines.push(c.base.id.clone());
            let mut pending = vec![next];
            let mut visited = HashSet::from([id]);
            while let Some(key) = pending.pop() {
                if !visited.insert(key) {
                    continue;
                }
                for &(to, line) in outbound.get(key).into_iter().flatten() {
                    info.retry_lines.push(line.base.id.clone());
                    if role(nodes[to]) == Some(Role::RetryStep) {
                        pending.push(to);
                    }
                }
            }
        }
        let graph = if incoming { &inbound } else { &outbound };
        let mut trace = Trace {
            label: title(nodes[c.base.id.as_str()]),
            name: title(nodes[next]),
            target: bounds(nodes[next].base()),
            incoming,
            critical: match (role(source), role(nodes[next]), incoming) {
                (Some(Role::AlarmLevel), Some(Role::AlarmCritical), false) => Some(true),
                (Some(Role::AlarmLevel), Some(Role::AlarmGeneral), false) => Some(false),
                _ => None,
            },
            collaboration: c.topic_relation == Some(true)
                || c.style.dash == super::model::DashStyle::Dash,
            lines: vec![c.base.id.clone()],
        };
        let mut seen = HashSet::from([id]);
        let mut stack = vec![next];
        while let Some(k) = stack.pop() {
            if !seen.insert(k) || c.topic_relation == Some(true) {
                continue;
            }
            for &(to, line) in graph.get(k).into_iter().flatten() {
                trace.lines.push(line.base.id.clone());
                stack.push(to);
            }
        }
        info.paths.push(trace);
    }
    if let Element::Shape(s) = source {
        let used: HashSet<_> = page
            .elements
            .iter()
            .filter_map(|el| match el {
                Element::Connector(line) if !layers::is_hidden(page, el) => Some(line),
                _ => None,
            })
            .flat_map(|c| [&c.start, &c.end])
            .filter_map(|end| match end {
                Endpoint::Port {
                    element_id,
                    port: PortRef::Index { index } | PortRef::Flow { index, .. },
                } if element_id == id => Some(*index as usize),
                _ => None,
            })
            .collect();
        info.ports = ports::glue_points(&s.base, ports::PortTable::of(s))
            .into_iter()
            .enumerate()
            .map(|(i, p)| (p, used.contains(&i)))
            .collect();
    }
}

pub fn info(page: &Page, selected: &[&Element], gesture: bool, category: &str) -> Option<Info> {
    let mut out = Info::default();
    if !gesture {
        if let Some(first) = selected
            .first()
            .filter(|e| matches!(e,Element::Shape(s) if s.table_cell.is_some()))
        {
            let group = first.base().group_id.as_ref()?;
            let cells = page
                .elements
                .iter()
                .filter(|e| e.base().group_id.as_ref() == Some(group));
            if cells.clone().all(|e| editable(page, e)) {
                let area = cells.map(|e| bounds(e.base())).reduce(Bounds::union)?;
                out.table_origin = Some(Point::new(area.min_x, area.min_y));
            }
            return (out != Info::default()).then_some(out);
        }
    }
    let [e] = selected else { return None };
    if gesture {
        if is_device(page, e) {
            let at = center(e.base());
            if let Some((change, target)) = plan(
                page,
                std::slice::from_ref(&e.base().id),
                &Action::Place { at },
            ) {
                out.landing = target;
                out.landing_name = target.and_then(|b| target_name(page, b));
                out.slot = change
                    .elements
                    .first()?
                    .after
                    .as_ref()
                    .map(|o| bounds(o.base()));
            }
        } else if let Element::Shape(s) = e {
            let task = s.task.as_ref()?;
            let change = super::gantt::edit(
                page,
                std::slice::from_ref(&s.base.id),
                super::gantt::TaskAction::Plan {
                    plan: task.plan.clone().unwrap_or_default(),
                    cascade: true,
                },
            )?;
            for ch in change.elements {
                if let Some(Element::Shape(n)) = ch.after {
                    if n.base.id != s.base.id
                        && ch.before.is_some_and(|old| {
                            old.base().x != n.base.x || old.base().width != n.base.width
                        })
                    {
                        if let Some(view) = super::gantt::view(page, &n) {
                            out.cascade.push((
                                bounds(&n.base),
                                format!("{}  {} – {}", view.name, view.start, view.end),
                            ));
                        }
                    }
                }
            }
        }
    } else {
        if let Element::Connector(line) = e {
            if !matches!(category, "common" | "flowchart") {
                return None;
            }
            if let Some((a, b)) = ends(line) {
                out.endpoints = [a, b]
                    .into_iter()
                    .filter_map(|key| ports::find_element(page, key))
                    .filter(|el| !layers::is_hidden(page, el))
                    .map(|el| bounds(el.base()))
                    .collect();
                if category == "flowchart" && editable(page, e) && line.text.is_none() {
                    if let super::routing::Route::Polyline(points) =
                        super::render::route_of(page, line)
                    {
                        out.splice = super::routing::polyline_midpoint(&points).map(|(p, _)| p);
                    }
                }
            }
            return (out != Info::default()).then_some(out);
        }
        if let Some((p, _)) = chain(page, e) {
            out.chain = Some(p);
        }
        if e.base().timeline.is_some() {
            super::timeline::handles(page, e, &mut out);
        }
        if matches!(
            category,
            "flowchart" | "network" | "org" | "mindmap" | "architecture"
        ) || matches!(
            role(e),
            Some(Role::Rack | Role::RackUnit | Role::Field | Role::Lifeline)
        ) {
            describe(page, e, &mut out);
        }
        if let Some(p) = part(e) {
            for other in &page.elements {
                if !part(other).is_some_and(|q| q.series == p.series)
                    || layers::is_hidden(page, other)
                {
                    continue;
                }
                let b = bounds(other.base());
                match role(other) {
                    Some(Role::Host | Role::Rack) if p.role != part(other)?.role => {
                        out.owner = Some(title(other))
                    }
                    Some(Role::Coverage) => out.radius = Some(Point::new(b.max_x, b.center().y)),
                    Some(Role::Rack) => out.slots = slots(page, other),
                    _ => {}
                }
            }
        }
        if let Element::Shape(shape) = e {
            out.branch_pattern = shape.branch_restore.as_ref().map(|saved| saved.pattern);
        }
        out.place = is_device(page, e);
    }
    (out != Info::default()).then_some(out)
}

fn target_name(page: &Page, area: Bounds) -> Option<String> {
    page.elements
        .iter()
        .rev()
        .find(|e| matches!(e, Element::Shape(_)) && editable(page, e) && bounds(e.base()) == area)
        .map(title)
}

pub fn preview(page: &Page, ids: &[String], action: &Action) -> Option<StructurePreview> {
    let (change, target) = plan(page, ids, action)?;
    let mut result = preview_change(page, &change)?;
    result.target = target;
    result.target_name = target.and_then(|b| target_name(page, b));
    if let Action::Fork { yes, no } = action {
        for ((_, text), label) in result.boxes.iter_mut().zip([yes, no]) {
            text.clone_from(label);
        }
    }
    Some(result)
}

pub fn preview_change(page: &Page, change: &ops::ChangeSet) -> Option<StructurePreview> {
    if change.is_empty() {
        return None;
    }
    let mut result = StructurePreview::default();
    let mut updated = None;
    for c in &change.elements {
        let Some(e) = c.after.as_ref() else { continue };
        if c.before.as_ref() == Some(e) {
            continue;
        }
        if let Element::Connector(line) = e {
            let scene = updated.get_or_insert_with(|| {
                let mut copy = page.clone();
                ops::apply_elements(&mut copy.elements, &change.elements);
                copy
            });
            let route = super::render::route_of(scene, line);
            result.lines.push(super::render::route_paths(
                &route,
                Point::new(0., 0.),
                &line.style,
            ));
        } else {
            let area = bounds(e.base());
            if let Element::Shape(s) = e {
                if c.before.is_none() || s.base.timeline.is_some() {
                    result.outlines.push(super::render::preview_outline(s));
                }
            }
            if c.before.is_none() {
                result.new_area = Some(result.new_area.map_or(area, |old| old.union(area)));
            }
            result.boxes.push((area, title(e)));
        }
    }
    Some(result)
}

pub fn plan(
    page: &Page,
    ids: &[String],
    action: &Action,
) -> Option<(ops::ChangeSet, Option<Bounds>)> {
    if let Action::Symbol { role, at } = action {
        return Some((insert(page, *role, *at)?, None));
    }
    if let Action::Field { title } = action {
        let header = page.elements.iter().find(|e| {
            ids.contains(&e.base().id) && matches!(role(e), Some(Role::Class | Role::Entity))
        })?;
        return Some((symbols::add_field(page, header, title)?, None));
    }
    let [id] = ids else { return None };
    let source = ports::find_element(page, id)?;
    if let Action::TimelineIcon {
        id: expected,
        shape,
    } = action
    {
        // 图标菜单可能在另一窗口换图后才提交，必须仍然选中最初那一个图标。
        let Element::Shape(icon) = source else {
            return None;
        };
        if id != expected
            || icon.base.group_id.is_some()
            || icon.base.protection.style
            || layers::is_hidden(page, source)
            || layers::is_locked(page, source)
            || !icon
                .base
                .timeline
                .as_ref()
                .is_some_and(|field| field.role == super::timeline::TimelineRole::Icon)
        {
            return None;
        }
        let mut updated = icon.clone();
        updated.shape = *shape;
        updated.stencil = None;
        updated.outline = None;
        let change = ops::update_elements(page, &[Element::Shape(updated)]).ok()?;
        return (!change.is_empty()).then_some((change, None));
    }
    if !editable(page, source) || source.base().group_id.is_some() {
        return None;
    }
    let mut target = None;
    let change = match action {
        Action::BranchLayout {
            id: expected,
            pattern,
        } => {
            let Element::Shape(root) = source else {
                return None;
            };
            if expected != id {
                return None;
            }
            branch_layout::plan(page, root, *pattern)?
        }
        Action::Fork { yes, no } => fork(page, source, yes, no)?,
        Action::Chain { title } => insert_arrow(page, source, title)?,
        Action::Splice { title } => splice(page, source, title)?,
        Action::Parent { at, down } => reparent(page, source, *at, *down, &mut target)?,
        Action::Place { at } => place(page, source, *at, &mut target)?,
        Action::Radius { at } => radius(page, source, *at)?,
        Action::Callout { at } => super::timeline::callout(page, source, *at)?,
        Action::Event { title } => super::timeline::insert_after(page, source, title)?,
        Action::Range { at } => super::timeline::shift_range(page, source, *at)?,
        Action::RemoveEvent => super::timeline::remove_event(page, source)?,
        Action::ReverseTimeline => super::timeline::reverse_arrow(page, source)?,
        Action::AddCategory {
            above,
            title,
            cause,
        } => super::diagram_parts::add_category(page, source, *above, title, cause)?,
        Action::Date { at, end } => super::timeline::drag_date(page, source, *at, *end)?,
        Action::Field { .. } | Action::TimelineIcon { .. } => return None,
        Action::Symbol { .. } => return None,
    };
    (!change.is_empty()).then_some((change, target))
}

fn label(s: &str) -> Option<TextProps> {
    (!s.trim().is_empty() && s.chars().count() <= 80 && !s.chars().any(char::is_control))
        .then(|| TextProps::new(s, Default::default()))
}
fn link(start: Endpoint, end: Endpoint) -> ConnectorElement {
    ConnectorElement {
        base: ElementBase::new(0., 0., 0., 0.),
        connector: ConnectorKind::Orthogonal,
        start,
        end,
        waypoints: vec![],
        style: Default::default(),
        text: None,
        avoid: true,
        samples: vec![],
        added: None,
        lane_divider: None,
        topic_relation: None,
        detached_dirs: None,
        parallel: None,
        flow_animation: None,
    }
}
fn fork(page: &Page, e: &Element, yes: &str, no: &str) -> Option<ops::ChangeSet> {
    let Element::Shape(s) = e else { return None };
    if !matches!(
        s.shape,
        ShapeKind::Decision | ShapeKind::BpmnExclusive | ShapeKind::BpmnParallel
    ) {
        return None;
    }
    let b = bounds(&s.base);
    let mut items = vec![];
    for (side, name) in [(2, yes), (1, no)] {
        let mut n = ShapeElement::new(
            b.center().x - 60.,
            b.max_y + 60.,
            120.,
            48.,
            ShapeKind::Process,
        );
        if side == 1 {
            n.base.x = b.max_x + 76.;
            n.base.y = b.center().y - 24.;
        }
        find_slot(page, &mut n, side, 1.);
        let mut c = link(port(s, side), port(&n, (side + 2) % 4));
        c.text = Some(label(name)?);
        n.base.layer_id = s.base.layer_id.clone();
        c.base.layer_id = s.base.layer_id.clone();
        items.extend([Element::Shape(n), Element::Connector(c)]);
    }
    Some(ops::insert_elements(page, &items))
}
fn splice(page: &Page, e: &Element, name: &str) -> Option<ops::ChangeSet> {
    let Element::Connector(line) = e else {
        return None;
    };
    let (a, b) = ends(line)?;
    let from = ports::find_element(page, a)?;
    let to = ports::find_element(page, b)?;
    if !editable(page, from) || !editable(page, to) || line.topic_relation == Some(true) {
        return None;
    }
    let downstream = Tree::of(page, false).related(b, TreeScope::Branch);
    if downstream.contains(a) || downstream.is_empty() {
        return None;
    }
    let start = center(from.base());
    let end = center(to.base());
    let vertical = (end.y - start.y).abs() > (end.x - start.x).abs();
    let sign = if vertical {
        end.y - start.y
    } else {
        end.x - start.x
    }
    .signum();
    let (dx, dy, side) = if vertical {
        (0., sign * 100., if sign > 0. { 2 } else { 0 })
    } else {
        (sign * 176., 0., if sign > 0. { 1 } else { 3 })
    };
    let mut added = ShapeElement::new(end.x - 60., end.y - 24., 120., 48., ShapeKind::Process);
    added.text = Some(label(name)?);
    added.base.layer_id = line.base.layer_id.clone();
    let mut next = link(port(&added, side), line.end.clone());
    next.style = line.style.clone();
    next.base.layer_id = line.base.layer_id.clone();
    let mut after = page.elements.clone();
    for (old, new) in page.elements.iter().zip(&mut after) {
        if downstream.contains(old.base().id.as_str()) {
            if !editable(page, old) || old.base().group_id.is_some() {
                return None;
            }
            *new = ops::translate_element(old, dx, dy);
        } else if let Element::Connector(c) = new {
            if c.base.id == line.base.id {
                c.end = port(&added, (side + 2) % 4);
            } else if ends(c).is_some_and(|(u, v)| downstream.contains(u) && downstream.contains(v))
                && !c.waypoints.is_empty()
            {
                if !editable(page, old) {
                    return None;
                }
                *new = ops::translate_element(old, dx, dy);
            }
        }
    }
    let insert = ops::insert_elements(page, &[Element::Shape(added), Element::Connector(next)]);
    ops::apply_elements(&mut after, &insert.elements);
    Some(ops::diff_elements(&page.id, &page.elements, &after))
}

fn is_device(page: &Page, e: &Element) -> bool {
    matches!(role(e), Some(Role::Instance | Role::RackUnit))
        || matches!(e,Element::Shape(s) if s.part.is_none()&&matches!(s.shape,ShapeKind::NetworkRouter|ShapeKind::NetworkSwitch|ShapeKind::ServerRack|ShapeKind::Workstation|ShapeKind::Firewall))
            && page.elements.iter().any(|o| role(o) == Some(Role::Rack))
}
pub fn settle_device(page: &mut Page, originals: &[Element]) -> bool {
    let [old] = originals else { return false };
    let Some(e) = ports::find_element(page, &old.base().id) else {
        return false;
    };
    if !is_device(page, e) || old == e || !editable(page, e) || e.base().group_id.is_some() {
        return false;
    }
    let at = center(e.base());
    let mut target = None;
    // 移动中的设备不占自己的候选槽。
    if let Some(change) = place(page, e, at, &mut target) {
        ops::apply_elements(&mut page.elements, &change.elements);
        return true;
    }
    if matches!(role(e), Some(Role::Instance | Role::RackUnit)) {
        if let Some(dest) = page
            .elements
            .iter_mut()
            .find(|n| n.base().id == old.base().id)
        {
            *dest = old.clone();
            return true;
        }
    }
    false
}

fn chain<'a>(page: &'a Page, e: &Element) -> Option<(Point, Vec<&'a Element>)> {
    let Element::Shape(s) = e else { return None };
    if !matches!(
        s.shape,
        ShapeKind::ChevronRight | ShapeKind::NotchedArrow | ShapeKind::ArrowRight
    ) || s.base.timeline.is_some()
        || s.base.rotation != 0.
        || s.base.group_id.is_some()
    {
        return None;
    }
    let c = center(&s.base);
    let mut row:Vec<_>=page.elements.iter().filter(|o|matches!(o,Element::Shape(n) if n.shape==s.shape&&n.base.layer_id==s.base.layer_id&&n.base.rotation==0.&&n.base.x>s.base.x&&n.base.timeline.is_none()&&(center(&n.base).y-c.y).abs()<s.base.height*0.25)).collect();
    row.sort_by(|a, b| a.base().x.total_cmp(&b.base().x));
    let mut edge = s.base.x + s.base.width;
    let mut count = 0;
    for o in &row {
        if o.base().x - edge > s.base.width * 0.6 {
            break;
        }
        if !editable(page, o) || o.base().group_id.is_some() {
            return None;
        }
        count += 1;
        edge = o.base().x + o.base().width;
    }
    if count == 0 {
        return None;
    }
    row.truncate(count);
    Some((
        Point::new((s.base.x + s.base.width + row[0].base().x) / 2., c.y),
        row,
    ))
}
fn insert_arrow(page: &Page, e: &Element, name: &str) -> Option<ops::ChangeSet> {
    let (_, row) = chain(page, e)?;
    let dx = row[0].base().x - e.base().x;
    let mut after = page.elements.clone();
    for n in &mut after {
        if row.iter().any(|o| o.base().id == n.base().id) {
            *n = ops::translate_element(n, dx, 0.)
        }
    }
    let mut copy = ops::clone_elements(page, std::slice::from_ref(e), dx, 0.);
    let Element::Shape(n) = copy.first_mut()? else {
        return None;
    };
    n.text = Some(label(name)?);
    ops::apply_elements(&mut after, &ops::insert_elements(page, &copy).elements);
    Some(ops::diff_elements(&page.id, &page.elements, &after))
}

#[cfg(test)]
mod tests;
