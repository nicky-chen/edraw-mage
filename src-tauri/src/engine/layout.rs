//! 以排列单元排布。布局只给单元平移量，端点、画法、层与组由原编辑操作保留。
use super::{
    geom::{Bounds, Point},
    layers,
    model::{Element, Endpoint, Page},
    ops,
    protection::ProtectionAspect,
};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/LayoutMode.ts")]
pub enum LayoutMode {
    TreeDown,
    TreeRight,
    Layered,
    Circle,
    Grid,
    /// 自动：下面几种都排一遍，按连线交叉、逆向连线、连线总长打分（给了页面现状再加保持原有顺序、
    /// 连线穿图、外框长宽比），取分最低的。
    Auto,
}

/// `Auto` 参与试算的排法（同分时排在前面的算）。
const CANDIDATES: &[LayoutMode] = &[
    LayoutMode::TreeDown,
    LayoutMode::TreeRight,
    LayoutMode::Layered,
    LayoutMode::Circle,
    LayoutMode::Grid,
];
/// `Auto` 试算的上限：再多就退回分层排法（试算要两两比连线）。
const AUTO_MAX_UNITS: usize = 400;
const AUTO_MAX_LINKS: usize = 600;
/// 打分里前后顺序翻过来的一对单元的分数；按主轴比，见 [`order_flips`]。
const ORDER_FLIP_WEIGHT: f64 = 150.0;
/// 打分里一条连线换了轴（横变竖、或反了向）的分数，见 [`axis_flips`]。这两项合起来抵不过一条
/// 交叉线（1000 分）：整理排好的图时偏向保持原样，但结构上明显更好的排法照旧胜出（成环的图还是圆形）。
const AXIS_FLIP_WEIGHT: f64 = 320.0;
/// 打分里连线直着穿过一个别的单元的分数。
const THROUGH_SHAPE_WEIGHT: f64 = 30.0;
/// 打分里外框长宽比离理想值每差一倍的分数；理想值 3∶2（横向的页面）。
const ASPECT_WEIGHT: f64 = 10.0;
const IDEAL_ASPECT: f64 = 1.5;
/// 各单元的（宽, 高）与现在的中心。
type Sizes = Vec<(f64, f64)>;
type Centers = Vec<(f64, f64)>;

/// 按 `mode` 排出各单元的中心，`Auto` 几种都试、取分最低的，并把选中的排法一起返回。
/// `current` 是各单元现在的中心：给了就按页面现状打分——偏向保持原有的先后顺序与走向、
/// 少让连线直着穿过别的图形、外框别拉得太细长，整理一张已经排好的图时不乱跳。
/// 个数对不上就当没给。
pub fn resolve_from(
    mode: LayoutMode,
    sizes: &[(f64, f64)],
    links: &[(usize, usize)],
    gap: f64,
    current: Option<&[(f64, f64)]>,
) -> (LayoutMode, Centers) {
    if mode != LayoutMode::Auto {
        return (mode, positions(mode, sizes, links, gap));
    }
    if sizes.len() > AUTO_MAX_UNITS || links.len() > AUTO_MAX_LINKS {
        let layered = LayoutMode::Layered;
        return (layered, positions(layered, sizes, links, gap));
    }
    let current = current.filter(|current| current.len() == sizes.len());
    CANDIDATES
        .iter()
        .map(|&candidate| {
            let coords = positions(candidate, sizes, links, gap);
            (
                score(&coords, sizes, links, candidate, current),
                candidate,
                coords,
            )
        })
        .min_by(|(a, _, _), (b, _, _)| a.total_cmp(b))
        .map(|(_, candidate, coords)| (candidate, coords))
        .unwrap_or_else(|| {
            (
                LayoutMode::Layered,
                positions(LayoutMode::Layered, sizes, links, gap),
            )
        })
}

/// 一种排法的分数，越低越好：连线交叉一条 1000 分、逆向（逆着主方向走）一条 50 分、
/// 连线总长每 1pt 10 分。圆形与网格没有主方向，不算逆向。
/// 给了 `current`（各单元现在的中心）再加四项，整理已经排好的图时偏向保持原样：
/// 换了轴（横变竖、或反了向）的连线每条 [`AXIS_FLIP_WEIGHT`] 分乘它在现状里有多正
/// （见 [`axis_flips`]）、前后顺序翻过来的一对单元 [`ORDER_FLIP_WEIGHT`] 分、连线直着穿过的
/// 别的单元每个 [`THROUGH_SHAPE_WEIGHT`] 分、外框长宽比离 [`IDEAL_ASPECT`] 每差一倍 [`ASPECT_WEIGHT`] 分。
fn score(
    coords: &[(f64, f64)],
    sizes: &[(f64, f64)],
    links: &[(usize, usize)],
    mode: LayoutMode,
    current: Option<&[(f64, f64)]>,
) -> f64 {
    let vertical = matches!(mode, LayoutMode::TreeDown | LayoutMode::Layered);
    let horizontal = mode == LayoutMode::TreeRight;
    let mut backward = 0.0;
    let mut length = 0.0;
    for &(a, b) in links {
        let (p, q) = (coords[a], coords[b]);
        length += ((p.0 - q.0).powi(2) + (p.1 - q.1).powi(2)).sqrt();
        if vertical && q.1 < p.1 - 1e-6 || horizontal && q.0 < p.0 - 1e-6 {
            backward += 1.0;
        }
    }
    let mut crossings = 0.0;
    for (index, &(a, b)) in links.iter().enumerate() {
        for &(c, d) in &links[index + 1..] {
            if a != c
                && a != d
                && b != c
                && b != d
                && crosses(coords[a], coords[b], coords[c], coords[d])
            {
                crossings += 1.0;
            }
        }
    }
    let mut total = 1000.0 * crossings + 50.0 * backward + 10.0 * length;
    if let Some(current) = current {
        total += axis_flips(coords, current, links)
            + ORDER_FLIP_WEIGHT * order_flips(coords, current, mode)
            + THROUGH_SHAPE_WEIGHT * through_shapes(coords, sizes, links) as f64
            + ASPECT_WEIGHT * aspect_penalty(coords, sizes);
    }
    total
}

/// 一条连线主要朝哪个方向：横（0）还是竖（1）、正向还是反向。两点重合时没有方向。
fn axis_sign(p: (f64, f64), q: (f64, f64)) -> Option<(usize, i8)> {
    let (dx, dy) = (q.0 - p.0, q.1 - p.1);
    if dx.abs() < 1e-6 && dy.abs() < 1e-6 {
        return None;
    }
    Some(if dx.abs() >= dy.abs() {
        (0, if dx >= 0.0 { 1 } else { -1 })
    } else {
        (1, if dy >= 0.0 { 1 } else { -1 })
    })
}

/// 新旧两版里走的轴不一样（横变竖、或反了向）的连线一条 [`AXIS_FLIP_WEIGHT`] 分，再乘以它在现状里
/// 有多正（正好横 / 竖是 1，正斜是 0——手画的图连线方向说不清，就少算）：横向排好的图整理之后
/// 不会无故竖过来，竖着的也不会无故横过去。
fn axis_flips(coords: &[(f64, f64)], current: &[(f64, f64)], links: &[(usize, usize)]) -> f64 {
    let mut extra = 0.0;
    for &(a, b) in links {
        let (p, q) = (current[a], current[b]);
        let (r, s) = (coords[a], coords[b]);
        if axis_sign(p, q).is_some_and(|was| axis_sign(r, s) != Some(was)) {
            let (dx, dy) = ((q.0 - p.0).abs(), (q.1 - p.1).abs());
            extra += AXIS_FLIP_WEIGHT * (dx - dy).abs() / dx.max(dy);
        }
    }
    extra
}

/// 新排法把多少对单元的先后顺序翻过来了。有主轴的排法按主轴比（纵向是上在下前、横向是左在右前），
/// 主轴上齐平的按另一轴定先后；圆形与网格没有主轴，横竖两轴各比一遍取平均。
fn order_flips(coords: &[(f64, f64)], current: &[(f64, f64)], mode: LayoutMode) -> f64 {
    let n = coords.len();
    if n < 2 {
        return 0.0;
    }
    // `primary` 是 0 按横轴比、1 按纵轴比；另一轴只用来给齐平的定先后
    let count = |primary: usize| {
        let key = |c: (f64, f64)| if primary == 0 { (c.0, c.1) } else { (c.1, c.0) };
        let mut flips = 0.0;
        for i in 0..n {
            for j in i + 1..n {
                if (key(current[i]) < key(current[j])) != (key(coords[i]) < key(coords[j])) {
                    flips += 1.0;
                }
            }
        }
        flips
    };
    match mode {
        LayoutMode::TreeDown | LayoutMode::Layered => count(1),
        LayoutMode::TreeRight => count(0),
        _ => (count(0) + count(1)) / 2.0,
    }
}

/// 连线的直线段穿过几个别的单元的外框（连线两端所在的单元不算）。
fn through_shapes(coords: &[(f64, f64)], sizes: &[(f64, f64)], links: &[(usize, usize)]) -> usize {
    let mut count = 0;
    for &(a, b) in links {
        for (k, &(x, y)) in coords.iter().enumerate() {
            if k == a || k == b {
                continue;
            }
            let (w, h) = sizes[k];
            if segment_enters_box(
                coords[a],
                coords[b],
                Bounds::from_rect(x - w / 2., y - h / 2., w, h),
            ) {
                count += 1;
            }
        }
    }
    count
}

/// 线段 p→q 有没有进到轴对齐矩形 `r` 的内部（只擦到边不算）：按两条轴各自把线段参数夹一遍
/// （Liang–Barsky），夹完还剩一段才算穿过。
fn segment_enters_box(p: (f64, f64), q: (f64, f64), r: Bounds) -> bool {
    let d = (q.0 - p.0, q.1 - p.1);
    let (mut t0, mut t1) = (0.0f64, 1.0f64);
    for (origin, delta, min, max) in [(p.0, d.0, r.min_x, r.max_x), (p.1, d.1, r.min_y, r.max_y)] {
        if delta.abs() < 1e-9 {
            // 与这条轴平行：贴着边走（或在外面）不算进内部
            if origin <= min + 1e-6 || origin >= max - 1e-6 {
                return false;
            }
        } else {
            let (ta, tb) = ((min - origin) / delta, (max - origin) / delta);
            let (ta, tb) = if ta <= tb { (ta, tb) } else { (tb, ta) };
            t0 = t0.max(ta);
            t1 = t1.min(tb);
            if t0 > t1 {
                return false;
            }
        }
    }
    // 与矩形重叠的只有端点或一个点（贴着边走）不算
    t1 - t0 > 1e-6
}

/// 外接框的长宽比离 [`IDEAL_ASPECT`] 有多远（按倍数计，拉成细长一条或多出高来都算）。
fn aspect_penalty(coords: &[(f64, f64)], sizes: &[(f64, f64)]) -> f64 {
    let Some(bounds) = coords
        .iter()
        .zip(sizes)
        .map(|(&(x, y), &(w, h))| Bounds::from_rect(x - w / 2., y - h / 2., w, h))
        .reduce(Bounds::union)
    else {
        return 0.0;
    };
    if bounds.width() <= 0.0 || bounds.height() <= 0.0 {
        return 0.0;
    }
    ((bounds.width() / bounds.height()) / IDEAL_ASPECT)
        .abs()
        .log2()
}

/// 两条线段是否真正相交（端点相接不算）。
fn crosses(p: (f64, f64), q: (f64, f64), r: (f64, f64), s: (f64, f64)) -> bool {
    let orient = |o: (f64, f64), a: (f64, f64), b: (f64, f64)| {
        (a.0 - o.0) * (b.1 - o.1) - (a.1 - o.1) * (b.0 - o.0)
    };
    let d1 = orient(r, s, p);
    let d2 = orient(r, s, q);
    let d3 = orient(p, q, r);
    let d4 = orient(p, q, s);
    ((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6))
        && ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/LayoutPlan.ts")]
pub struct LayoutPlan {
    pub mode: LayoutMode,
    pub gap: f64,
}

pub(super) fn positions(
    mode: LayoutMode,
    sizes: &[(f64, f64)],
    edges: &[(usize, usize)],
    gap: f64,
) -> Vec<(f64, f64)> {
    let n = sizes.len();
    let (w, h) = sizes
        .iter()
        .fold((0f64, 0f64), |(w, h), s| (w.max(s.0), h.max(s.1)));
    match mode {
        LayoutMode::Grid => {
            let cols = (n as f64).sqrt().ceil() as usize;
            (0..n)
                .map(|i| ((i % cols) as f64 * (w + gap), (i / cols) as f64 * (h + gap)))
                .collect()
        }
        LayoutMode::Circle => {
            let r = (w.hypot(h) + gap) / (2. * (std::f64::consts::PI / n as f64).sin());
            (0..n)
                .map(|i| {
                    let angle = i as f64 * std::f64::consts::TAU / n as f64;
                    (r * angle.sin(), -r * angle.cos())
                })
                .collect()
        }
        _ => {
            let sideways = mode == LayoutMode::TreeRight;
            let mut parents = HashSet::new();
            let mut links = edges.to_vec();
            if mode != LayoutMode::Layered {
                if links.is_empty() {
                    links.extend((1..n).map(|i| ((i - 1) / 2, i)));
                }
                links.retain(|&(_, target)| parents.insert(target));
            }
            let canonical = sizes
                .iter()
                .map(|&(w, h)| if sideways { (h, w) } else { (w, h) })
                .collect::<Vec<_>>();
            super::layered::layered_with_gap(&canonical, &links, gap, gap + 16.)
                .boxes
                .into_iter()
                .map(|(x, y, w, h)| {
                    let (x, y) = (x + w / 2., y + h / 2.);
                    if sideways {
                        (y, x)
                    } else {
                        (x, y)
                    }
                })
                .collect()
        }
    }
}

/// 自动布局实际用的排法：`Auto` 时是试算选中的那一个，其余就是它自己。预览照它告诉用户。
pub fn resolved_mode(page: &Page, ids: &[String], plan: &LayoutPlan) -> AppResult<LayoutMode> {
    let (units, _, links, _) = graph(page, ids)?;
    let (sizes, current) = unit_geometry(&units);
    Ok(resolve_from(plan.mode, &sizes, &links, plan.gap, Some(&current)).0)
}

/// 各单元的（宽, 高）与现在的中心。
fn unit_geometry(units: &[ops::ArrangeUnit]) -> (Sizes, Centers) {
    units
        .iter()
        .map(|u| {
            let center = u.bounds.center();
            ((u.bounds.width(), u.bounds.height()), (center.x, center.y))
        })
        .unzip()
}

/// 一页的布局输入：排列单元、不能动的占位框、单元之间的连线（去重、按出现的先后）与按 id 找元素的表。
type Graph<'a> = (
    Vec<ops::ArrangeUnit>,
    Vec<Bounds>,
    Vec<(usize, usize)>,
    HashMap<&'a str, &'a Element>,
);

fn graph<'a>(page: &'a Page, ids: &[String]) -> AppResult<Graph<'a>> {
    let by_id: HashMap<_, _> = page
        .elements
        .iter()
        .map(|e| (e.base().id.as_str(), e))
        .collect();
    let (units, taken) = movable_units(page, ids, &by_id)?;
    let index: HashMap<_, _> = units
        .iter()
        .enumerate()
        .flat_map(|(i, u)| u.ids.iter().map(move |id| (id.as_str(), i)))
        .collect();
    let mut links = Vec::new();
    for e in &page.elements {
        if let Element::Connector(c) = e {
            if c.topic_relation == Some(true) || layers::is_hidden(page, e) {
                continue;
            }
            if let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
                (&c.start, &c.end)
            {
                if let (Some(&i), Some(&j)) = (index.get(a.as_str()), index.get(b.as_str())) {
                    if i != j {
                        links.push((i, j));
                    }
                }
            }
        }
    }
    links.sort_unstable();
    links.dedup();
    Ok((units, taken, links, by_id))
}

pub fn arrange(page: &Page, ids: &[String], plan: &LayoutPlan) -> AppResult<ops::ChangeSet> {
    if !plan.gap.is_finite() || !(4.0..=400.).contains(&plan.gap) {
        return Err(AppError::InvalidInput("间距必须在 4 到 400 之间".into()));
    }
    let (units, mut taken, links, by_id) = graph(page, ids)?;
    if units.len() < 2 {
        return Ok(ops::ChangeSet::default());
    }
    if units.len() > 3000
        || (matches!(
            plan.mode,
            LayoutMode::Layered | LayoutMode::TreeRight | LayoutMode::TreeDown | LayoutMode::Auto
        ) && (units.len() > 1000 || units.len() * links.len() > 600000))
    {
        return Err(AppError::InvalidInput("请缩小自动布局的选区".into()));
    }
    let (sizes, current) = unit_geometry(&units);
    let coords = resolve_from(plan.mode, &sizes, &links, plan.gap, Some(&current)).1;
    let from = units
        .iter()
        .map(|u| u.bounds)
        .reduce(Bounds::union)
        .unwrap()
        .center();
    let to = coords
        .iter()
        .zip(&sizes)
        .map(|(&(x, y), &(w, h))| Bounds::from_rect(x - w / 2., y - h / 2., w, h))
        .reduce(Bounds::union)
        .unwrap();
    let axis = |old: f64, min: f64, max: f64, total: f64| {
        let leading = (old - (max - min) / 2.).clamp(8., (total - (max - min) - 8.).max(8.));
        leading - min
    };
    let ox = axis(from.x, to.min_x, to.max_x, page.size.width);
    let oy = axis(from.y, to.min_y, to.max_y, page.size.height);
    let mut updates = Vec::new();
    for (unit, (x, y)) in units.iter().zip(coords) {
        let center = unit.bounds.center();
        let dx = x + ox - center.x;
        let mut dy = y + oy - center.y;
        // 锁定元素、选区外的图形和先排好的单元都不能覆盖。
        loop {
            let target = Bounds::from_rect(
                unit.bounds.min_x + dx,
                unit.bounds.min_y + dy,
                unit.bounds.width(),
                unit.bounds.height(),
            );
            let Some(bottom) = taken
                .iter()
                .filter(|b| {
                    let x = (target.min_x - b.max_x).max(b.min_x - target.max_x).max(0.);
                    let y = (target.min_y - b.max_y).max(b.min_y - target.max_y).max(0.);
                    x * x + y * y < plan.gap * plan.gap - 1e-7
                })
                .map(|b| b.max_y)
                .reduce(f64::max)
            else {
                taken.push(target);
                break;
            };
            dy = bottom + plan.gap - unit.bounds.min_y;
        }
        for id in &unit.ids {
            if dx.abs() > 1e-7 || dy.abs() > 1e-7 {
                updates.push(ops::move_element(by_id[id.as_str()], dx, dy));
            }
        }
    }
    ops::update_elements(page, &updates)
}

/// 自动布局与分散重叠共用的排列单元：能动的那几个（`units`），加上不能动（锁定、受保护、藏在
/// 层里）但别的单元要绕开的那些的外接框（`taken`）。`ids` 是选区，为空就是整页：选区外的图形
/// 不动，跟着选中的容器走的成员除外。
fn movable_units(
    page: &Page,
    ids: &[String],
    by_id: &HashMap<&str, &Element>,
) -> AppResult<(Vec<ops::ArrangeUnit>, Vec<Bounds>)> {
    let wanted: HashSet<_> = ids.iter().map(String::as_str).collect();
    let grouped: HashSet<_> = page
        .elements
        .iter()
        .filter(|e| wanted.contains(e.base().id.as_str()))
        .filter_map(|e| e.base().group_id.as_deref())
        .collect();
    let candidates: Vec<_> = page
        .elements
        .iter()
        .filter(|e| !matches!(e, Element::Connector(_)) || e.base().group_id.is_some())
        .map(|e| e.base().id.as_str())
        .collect();
    let mut units = Vec::new();
    let mut taken = Vec::new();
    let (blocks, following) =
        super::containers::layout_units(page, by_id, ops::arrange_units(page, &candidates)?);
    for u in blocks {
        let members = u
            .ids
            .iter()
            .map(|id| by_id[id.as_str()])
            .collect::<Vec<_>>();
        let movable = members
            .iter()
            .any(|e| !following.contains(e.base().id.as_str()))
            && members.iter().all(|e| {
                let b = e.base();
                !layers::is_hidden(page, e)
                    && !layers::is_locked(page, e)
                    && !b.protects(ProtectionAspect::X)
                    && !b.protects(ProtectionAspect::Y)
                    && (wanted.is_empty()
                        || following.contains(b.id.as_str())
                        || wanted.contains(b.id.as_str())
                        || b.group_id.as_deref().is_some_and(|id| grouped.contains(id)))
            });
        if movable {
            units.push(u);
        } else if members.iter().any(|e| !layers::is_hidden(page, e)) {
            taken.push(u.bounds);
        }
    }
    Ok((units, taken))
}

/// 分散重叠时最多推几轮：每轮把当前压着的对各自推开一点，一般的图十几轮就散开。
const SPREAD_PASSES: usize = 120;
/// 一轮里推力的衰减：几个单元同时互相压着时不至于推过头、来回荡。
const SPREAD_EASE: f64 = 0.8;

/// 两个离得比 `gap` 近的框该往哪边分：沿重叠少的那条轴，`a` 要挪的方向（单位向量）与这一轮
/// 要分开的距离（重叠量，已经把间距算进去）。
fn apart(a: Bounds, b: Bounds, gap: f64) -> Option<(Point, f64)> {
    // 两边各让出半个间距再比：挨着不到 `gap` 也算压着
    let overlap_x = a.max_x.min(b.max_x) - a.min_x.max(b.min_x) + gap;
    let overlap_y = a.max_y.min(b.max_y) - a.min_y.max(b.min_y) + gap;
    if overlap_x <= 0.0 || overlap_y <= 0.0 {
        return None;
    }
    let (axis, overlap, leading) = if overlap_x <= overlap_y {
        (
            Point::new(1.0, 0.0),
            overlap_x,
            a.center().x <= b.center().x,
        )
    } else {
        (
            Point::new(0.0, 1.0),
            overlap_y,
            a.center().y <= b.center().y,
        )
    };
    // 左（上）边的往左（上）让
    Some((axis.scale(if leading { -1.0 } else { 1.0 }), overlap))
}

/// 分散重叠：把互相压着的排列单元沿重叠少的那条轴推开，直到两两之间留出 `gap`。只动压着的、
/// 各自挪最短的路，图的大致形状不变；锁定、受保护与选区外的单元不动，别的单元绕开它们。
/// 连接线不动，跟着两端重新布线。固定页上推出去的部分按纸边截住。
pub fn spread(page: &Page, ids: &[String], gap: f64) -> AppResult<ops::ChangeSet> {
    if !gap.is_finite() || !(0.0..=200.0).contains(&gap) {
        return Err(AppError::InvalidInput("间距必须在 0 到 200 之间".into()));
    }
    let by_id: HashMap<_, _> = page
        .elements
        .iter()
        .map(|e| (e.base().id.as_str(), e))
        .collect();
    let (units, fixed) = movable_units(page, ids, &by_id)?;
    if units.is_empty() || units.len() > 2000 {
        return Ok(ops::ChangeSet::default());
    }
    let origin: Vec<Bounds> = units.iter().map(|u| u.bounds).collect();
    let mut boxes = origin.clone();
    for _ in 0..SPREAD_PASSES {
        let mut push = vec![Point::ZERO; boxes.len()];
        let mut pressed = false;
        // 按 x 排序只比左缘还在前一个右缘之内的：压着的对两条轴上都重叠
        let mut order: Vec<usize> = (0..boxes.len()).collect();
        order.sort_by(|&i, &j| boxes[i].min_x.total_cmp(&boxes[j].min_x));
        for (position, &i) in order.iter().enumerate() {
            for &j in &order[position + 1..] {
                if boxes[j].min_x >= boxes[i].max_x + gap {
                    break;
                }
                if let Some((direction, distance)) = apart(boxes[i], boxes[j], gap) {
                    // 谁在左边（上边）不确定：`apart` 给的是 i 的方向
                    push[i] = push[i].add(direction.scale(distance / 2.0));
                    push[j] = push[j].sub(direction.scale(distance / 2.0));
                    pressed = true;
                }
            }
            for other in &fixed {
                if let Some((direction, distance)) = apart(boxes[i], *other, gap) {
                    push[i] = push[i].add(direction.scale(distance));
                    pressed = true;
                }
            }
        }
        if !pressed {
            break;
        }
        for slot in 0..boxes.len() {
            let moved = boxes[slot].translate(push[slot].scale(SPREAD_EASE));
            // 固定页：推出去的部分按纸边截住，后面的轮次接着把它往纸里推
            boxes[slot] = if page.auto_expand {
                moved
            } else {
                Bounds::from_rect(
                    moved
                        .min_x
                        .clamp(0.0, (page.size.width - moved.width()).max(0.0)),
                    moved
                        .min_y
                        .clamp(0.0, (page.size.height - moved.height()).max(0.0)),
                    moved.width(),
                    moved.height(),
                )
            };
        }
    }
    let mut updates = Vec::new();
    for (unit, (from, to)) in units.iter().zip(origin.iter().zip(&boxes)) {
        let dx = to.min_x - from.min_x;
        let dy = to.min_y - from.min_y;
        // 两位小数以内不算动
        if dx.abs() < 0.005 && dy.abs() < 0.005 {
            continue;
        }
        for id in &unit.ids {
            updates.push(ops::move_element(by_id[id.as_str()], dx, dy));
        }
    }
    ops::update_elements(page, &updates)
}

/// 在水平、垂直两条轴上合并被占用的平移区间，避免枚举所有位置与所有障碍的组合。
fn container_offset(page: &Page, area: Bounds, outside: &[Bounds]) -> Option<Point> {
    if !outside.iter().any(|r| area.intersects(*r)) {
        return Some(Point::ZERO);
    }
    let mut choices = Vec::new();
    for horizontal in [true, false] {
        let project = |r: Bounds| {
            if horizontal {
                (r.min_x, r.max_x)
            } else {
                (r.min_y, r.max_y)
            }
        };
        let (lo, hi) = project(area);
        let mut ranges: Vec<_> = outside
            .iter()
            .filter(|r| {
                if horizontal {
                    r.min_y <= area.max_y && r.max_y >= area.min_y
                } else {
                    r.min_x <= area.max_x && r.max_x >= area.min_x
                }
            })
            .map(|r| {
                let (start, end) = project(*r);
                (start - hi - 16., end - lo + 16.)
            })
            .collect();
        ranges.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut left = 0f64;
        let mut right = 0f64;
        for (a, b) in &ranges {
            if *a <= right {
                right = right.max(*b);
            }
        }
        for (a, b) in ranges.iter().rev() {
            if *b >= left {
                left = left.min(*a);
            }
        }
        for d in [left, right] {
            let delta = if horizontal {
                Point::new(d, 0.)
            } else {
                Point::new(0., d)
            };
            let r = area.translate(delta);
            if r.min_x >= 0.
                && r.min_y >= 0.
                && (page.auto_expand || (r.max_x <= page.size.width && r.max_y <= page.size.height))
            {
                choices.push(delta);
            }
        }
    }
    choices
        .into_iter()
        .min_by(|a, b| a.dot(*a).total_cmp(&b.dot(*b)))
}

/// 单独整理一个外框，不把它当作内容的障碍，也不移动页面其它对象。
pub fn pack_container(
    page: &Page,
    ids: &[String],
    mode: Option<LayoutMode>,
) -> AppResult<ops::ChangeSet> {
    use super::geom::element_bounds;
    use super::model::ShapeKind;
    let empty = || Ok(ops::ChangeSet::default());
    let [id] = ids else { return empty() };
    let Some(outer @ Element::Shape(frame)) = page.elements.iter().find(|e| &e.base().id == id)
    else {
        return empty();
    };
    let Some(members) = super::diagram_parts::enclosed(page, &[outer]) else {
        return empty();
    };
    let b = &frame.base;
    if b.protection.width
        || b.protection.height
        || b.protection.aspect
        || frame.vertical_lane.is_some()
        || frame.stencil.is_some()
        || frame.outline.is_some()
    {
        return empty();
    }
    let bounds = element_bounds(b);
    let wanted: HashSet<_> = members.iter().map(String::as_str).collect();
    let mut contents = vec![];
    let mut titles = Vec::new();
    let mut outside = Vec::new();
    let ratio = if frame.shape == ShapeKind::Container {
        super::shapes::HEADER_RATIO
    } else {
        0.
    };
    let mut min_width = 0f64;
    let mut min_height = 0f64;
    for e in &page.elements {
        let base = e.base();
        if base.id == *id
            || base.layer_id != b.layer_id
            || matches!(e, Element::Connector(_))
            || layers::is_hidden(page, e)
        {
            continue;
        }
        let other = element_bounds(base);
        if !bounds.contains(other) {
            if !bounds.intersects(other) {
                outside.push(other);
            }
            continue;
        }
        if super::diagram_parts::header_text(frame, e) {
            if layers::is_locked(page, e)
                || base.group_id.is_some()
                || base.timeline.is_some()
                || base.protection.x
                || base.protection.y
                || base.protection.select
            {
                return empty();
            }
            let area = element_bounds(base);
            min_width = min_width.max(area.max_x - b.x + 8.);
            let offset = if b.flip_v {
                b.y + b.height - area.min_y
            } else {
                area.max_y - b.y
            };
            min_height = min_height.max((offset + 4.) / ratio);
            titles.push(e);
            continue;
        }
        // 不把锁定、分组及有独立语义的对象挤出外框。
        if !wanted.contains(base.id.as_str())
            || base.timeline.is_some()
            || base.branch_hidden
            || matches!(e,Element::Shape(s) if s.task.is_some()||s.part.is_some()||s.smart.is_some()||s.table_cell.is_some()||s.shape==ShapeKind::Container)
            || mode.is_some() && (base.protection.x || base.protection.y)
        {
            return empty();
        }
        contents.push(e);
    }
    let mut updates = Vec::new();
    let mut horizontal_margin = 16.;
    if let Some(mode) = mode.filter(|_| contents.len() > 1) {
        let index: HashMap<_, _> = contents
            .iter()
            .enumerate()
            .map(|(i, e)| (e.base().id.as_str(), i))
            .collect();
        let mut links = Vec::new();
        for e in &page.elements {
            let Element::Connector(c) = e else { continue };
            if c.topic_relation == Some(true) || layers::is_hidden(page, e) {
                continue;
            }
            if let (Endpoint::Port { element_id: a, .. }, Endpoint::Port { element_id: b, .. }) =
                (&c.start, &c.end)
            {
                if let (Some(&i), Some(&j)) = (index.get(a.as_str()), index.get(b.as_str())) {
                    if i != j {
                        links.push((i, j))
                    }
                }
            }
        }
        if contents.len() > 1000 || contents.len() * links.len() > 600000 {
            return Err(AppError::InvalidInput("请缩小容器的整理范围".into()));
        }
        let sizes: Vec<_> = contents
            .iter()
            .map(|e| {
                let r = element_bounds(e.base());
                (r.width(), r.height())
            })
            .collect();
        if !links.is_empty() {
            horizontal_margin = 28.;
        }
        let coords = positions(
            mode,
            &sizes,
            &links,
            if links.is_empty() { 20. } else { 32. },
        );
        let min_x = coords
            .iter()
            .zip(&sizes)
            .map(|(p, s)| p.0 - s.0 / 2.)
            .reduce(f64::min)
            .unwrap();
        let min_y = coords
            .iter()
            .zip(&sizes)
            .map(|(p, s)| p.1 - s.1 / 2.)
            .reduce(f64::min)
            .unwrap();
        let height = coords
            .iter()
            .zip(&sizes)
            .map(|(p, s)| p.1 + s.1 / 2.)
            .reduce(f64::max)
            .unwrap()
            - min_y;
        let head = if b.flip_v {
            0.
        } else {
            ((height + 32.) / (1. - ratio)).max(min_height) * ratio
        };
        for (e, (x, y)) in contents.iter().zip(coords) {
            let from = element_bounds(e.base()).center();
            updates.push(ops::move_element(
                e,
                b.x + horizontal_margin + x - min_x - from.x,
                b.y + 16. + head + y - min_y - from.y,
            ));
        }
    }
    let area = if updates.is_empty() {
        contents
            .iter()
            .map(|e| element_bounds(e.base()))
            .reduce(Bounds::union)
    } else {
        updates
            .iter()
            .map(|e| element_bounds(e.base()))
            .reduce(Bounds::union)
    };
    let Some(area) = area else { return empty() };
    let mut next = frame.clone();
    let base = &mut next.base;
    base.width = (area.width() + 2. * horizontal_margin).max(min_width);
    base.height = ((area.height() + 32.) / (1. - ratio)).max(min_height);
    base.x = area.min_x - horizontal_margin;
    base.y = area.min_y - 16. - if b.flip_v { 0. } else { base.height * ratio };
    // 适应内容时只收回外框留白，成员的位置保持不动。重新排版时外框与
    // 成员整体移回纸内，再从这个落点避让外部对象。放不下就保留原布局。
    if !page.auto_expand {
        let (w, h) = (page.size.width, page.size.height);
        if updates.is_empty() {
            base.width = base.width.min(w);
            base.height = base.height.min(h);
            if ratio > 0. {
                let space = if b.flip_v { h - area.max_y } else { area.min_y };
                base.height = base.height.min(space / ratio);
            }
            if base.width < min_width || base.height < min_height {
                return empty();
            }
        } else if base.width > w || base.height > h {
            return empty();
        }
        let delta = Point::new(
            base.x.clamp(0., w - base.width) - base.x,
            base.y.clamp(0., h - base.height) - base.y,
        );
        base.translate(delta.x, delta.y);
        if updates.is_empty() {
            let body = if ratio > 0. {
                super::containers::body(base)
            } else {
                element_bounds(base)
            };
            if !body.contains(area) {
                return empty();
            }
        } else if delta != Point::ZERO {
            for item in &mut updates {
                *item = ops::move_element(item, delta.x, delta.y);
            }
        }
    }
    if !updates.is_empty() {
        let Some(delta) = container_offset(page, element_bounds(base), &outside) else {
            return empty();
        };
        if delta != Point::ZERO {
            base.translate(delta.x, delta.y);
            for item in &mut updates {
                *item = ops::move_element(item, delta.x, delta.y);
            }
        }
    }
    for title in titles {
        let dy = base.y - b.y + if b.flip_v { base.height - b.height } else { 0. };
        updates.push(ops::move_element(title, base.x - b.x, dy));
    }
    updates.push(Element::Shape(next));
    ops::update_elements(page, &updates)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{PageSize, ShapeElement, ShapeKind};

    fn page_with(shapes: &[(f64, f64, f64, f64)]) -> (Page, Vec<String>) {
        let mut page = Page::new("test", PageSize::A4_LANDSCAPE);
        let ids = shapes
            .iter()
            .map(|(x, y, w, h)| {
                let shape = ShapeElement::new(*x, *y, *w, *h, ShapeKind::Rectangle);
                let id = shape.base.id.clone();
                page.elements.push(Element::Shape(shape));
                id
            })
            .collect();
        (page, ids)
    }

    fn apply(page: &mut Page, change: &ops::ChangeSet) -> Vec<(f64, f64, f64, f64)> {
        ops::apply_elements(&mut page.elements, &change.elements);
        page.elements
            .iter()
            .map(|element| {
                let base = element.base();
                (base.x, base.y, base.width, base.height)
            })
            .collect()
    }

    fn overlaps(shapes: &[(f64, f64, f64, f64)]) -> usize {
        shapes
            .iter()
            .enumerate()
            .filter(|(i, a)| {
                shapes.iter().skip(i + 1).any(|b| {
                    a.0 < b.0 + b.2 && a.0 + a.2 > b.0 && a.1 < b.1 + b.3 && a.1 + a.3 > b.1
                })
            })
            .count()
    }

    #[test]
    fn spread_pushes_overlapping_shapes_apart_along_the_thinner_overlap() {
        // 两个矩形横向压着 20、纵向完全重合：沿横向分开，各让一半，顺序不变
        let (mut page, _) = page_with(&[(10., 10., 40., 40.), (30., 10., 40., 40.)]);
        let change = spread(&page, &[], 0.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0, "{shapes:?}");
        assert!(
            shapes[0].0 + shapes[0].2 <= shapes[1].0 + 1e-6,
            "{shapes:?}"
        );
        assert!(
            (shapes[0].0 - (10. - 10.)).abs() < 0.6 && (shapes[1].0 - (30. + 10.)).abs() < 0.6,
            "{shapes:?}"
        );
        assert!((shapes[0].1 - 10.).abs() < 1e-6, "纵向没压着就不动");
        // 竖向压着：沿竖向分开
        let (mut page, _) = page_with(&[(10., 10., 40., 40.), (10., 30., 40., 40.)]);
        let change = spread(&page, &[], 0.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0);
        assert!(
            (shapes[0].0 - 10.).abs() < 1e-6 && shapes[0].1 + shapes[0].3 <= shapes[1].1 + 1e-6,
            "{shapes:?}"
        );
        // 留出间距
        let (mut page, _) = page_with(&[(10., 10., 40., 40.), (30., 10., 40., 40.)]);
        let change = spread(&page, &[], 8.).unwrap();
        let shapes = apply(&mut page, &change);
        assert!(
            shapes[1].0 - (shapes[0].0 + shapes[0].2) >= 8. - 1.5,
            "{shapes:?}"
        );
    }

    #[test]
    fn spread_moves_only_the_selection_and_leaves_locked_and_apart_shapes_alone() {
        // 没压着的图形：空变更
        let (page, _) = page_with(&[(10., 10., 40., 40.), (200., 10., 40., 40.)]);
        assert!(spread(&page, &[], 0.).unwrap().is_empty());
        // 选区只有第二个：第一个不动，选中的那个整个让开
        let (mut page, ids) = page_with(&[(10., 10., 40., 40.), (30., 10., 40., 40.)]);
        let change = spread(&page, std::slice::from_ref(&ids[1]), 0.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0, "{shapes:?}");
        assert_eq!(shapes[0].0, 10., "选区外的不动");
        assert!(shapes[1].0 >= 50. - 1e-6, "{shapes:?}");
        // 锁定的不动
        let (mut page, _) = page_with(&[(10., 10., 40., 40.), (30., 10., 40., 40.)]);
        let Element::Shape(locked) = &mut page.elements[0] else {
            unreachable!()
        };
        locked.base.locked = true;
        let change = spread(&page, &[], 0.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0, "{shapes:?}");
        assert_eq!(shapes[0].0, 10., "锁定的不动");
        assert!(shapes[1].0 >= 50. - 1e-6, "{shapes:?}");
    }

    #[test]
    fn spread_resolves_a_pile_and_keeps_a_fixed_page_inside_its_paper() {
        // 四个叠在一起
        let (mut page, _) = page_with(&[(50., 50., 40., 40.); 4]);
        let change = spread(&page, &[], 4.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0, "{shapes:?}");
        // 固定页靠边的两个：推出去的部分按纸边截住，但照样散开
        let mut page = Page::new(
            "fixed",
            PageSize {
                width: 200.,
                height: 100.,
            },
        );
        page.auto_expand = false;
        for x in [140., 150.] {
            page.elements.push(Element::Shape(ShapeElement::new(
                x,
                30.,
                40.,
                40.,
                ShapeKind::Rectangle,
            )));
        }
        let change = spread(&page, &[], 0.).unwrap();
        let shapes = apply(&mut page, &change);
        assert_eq!(overlaps(&shapes), 0, "{shapes:?}");
        assert!(
            shapes.iter().all(|s| s.0 >= 0. && s.0 + s.2 <= 200. + 1e-6),
            "{shapes:?}"
        );
    }

    #[test]
    fn spread_rejects_an_odd_gap() {
        let (page, _) = page_with(&[(10., 10., 40., 40.)]);
        assert!(spread(&page, &[], f64::NAN).is_err());
        assert!(spread(&page, &[], 300.).is_err());
    }
    #[test]
    fn fixed_page_keeps_fitted_frames_and_repacked_children_inside_each_corner() {
        use super::super::geom::element_bounds;
        let paper = Bounds::from_rect(0., 0., 480., 320.);
        for x in [2., 286.] {
            for y in [2., 158.] {
                let mut page = Page::new(
                    "test",
                    PageSize {
                        width: 480.,
                        height: 320.,
                    },
                );
                page.auto_expand = false;
                let frame = ShapeElement::new(x, y, 192., 160., ShapeKind::Container);
                let ids = vec![frame.base.id.clone()];
                page.elements.push(Element::Shape(frame));
                for (dx, dy) in [(6., 27.), (99., 124.)] {
                    page.elements.push(Element::Shape(ShapeElement::new(
                        x + dx,
                        y + dy,
                        88.,
                        34.,
                        ShapeKind::Rectangle,
                    )));
                }
                let before = page.clone();
                for mode in [
                    None,
                    Some(LayoutMode::Grid),
                    Some(LayoutMode::TreeDown),
                    Some(LayoutMode::TreeRight),
                    Some(LayoutMode::Circle),
                    Some(LayoutMode::Layered),
                ] {
                    let change = pack_container(&page, &ids, mode).unwrap();
                    assert!(!change.is_empty(), "{x} {y} {mode:?}");
                    ops::apply_elements(&mut page.elements, &change.elements);
                    let frame = page.elements[0].base();
                    assert!(paper.contains(element_bounds(frame)));
                    let body = super::super::containers::body(frame);
                    for member in &page.elements[1..] {
                        assert!(body.contains(element_bounds(member.base())));
                    }
                    if mode.is_none() {
                        assert_eq!(page.elements[1..], before.elements[1..]);
                    }
                    ops::apply_elements(&mut page.elements, &change.invert().elements);
                    assert_eq!(page, before);
                }
                page.size.width = 195.;
                assert!(pack_container(&page, &ids, Some(LayoutMode::Grid))
                    .unwrap()
                    .is_empty());
            }
        }
    }

    #[test]
    fn growing_frame_avoids_external_notes_without_moving_them() {
        use crate::engine::geom::element_bounds;
        use crate::engine::model::{ElementBase, TextElement, TextProps};
        let mut page = Page::new(
            "test",
            PageSize {
                width: 780.,
                height: 470.,
            },
        );
        let frame = ShapeElement::new(44., 107., 692., 274., ShapeKind::Container);
        let ids = vec![frame.base.id.clone()];
        page.elements.push(Element::Shape(frame));
        for (x, y, w, h) in [(64., 117., 500., 21.), (50., 406., 700., 20.)] {
            page.elements.push(Element::Text(TextElement {
                base: ElementBase::new(x, y, w, h),
                text: TextProps::new("说明", Default::default()),
                style: Default::default(),
            }));
        }
        for i in 0..5 {
            page.elements.push(Element::Shape(ShapeElement::new(
                60. + 130. * i as f64,
                200.,
                120.,
                84.,
                ShapeKind::Rectangle,
            )));
        }
        let before = page.clone();
        let change = pack_container(&page, &ids, Some(LayoutMode::Circle)).unwrap();
        assert!(!change.is_empty());
        ops::apply_elements(&mut page.elements, &change.elements);
        let b = element_bounds(page.elements[0].base());
        assert!(b.contains(element_bounds(page.elements[1].base())));
        assert!(!b.intersects(element_bounds(page.elements[2].base())));
        assert_eq!(page.elements[2], before.elements[2]);
        assert_eq!(
            super::super::diagram_parts::enclosed(&page, &[&page.elements[0]])
                .unwrap()
                .len(),
            5
        );
        ops::apply_elements(&mut page.elements, &change.invert().elements);
        assert_eq!(page, before);
        page.auto_expand = false;
        assert!(pack_container(&page, &ids, Some(LayoutMode::Circle))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn separate_title_does_not_become_a_grid_cell() {
        use crate::engine::model::{ElementBase, TextElement, TextProps};
        let mut page = Page::new(
            "test",
            PageSize {
                width: 780.,
                height: 470.,
            },
        );
        let frame = ShapeElement::new(44., 107., 692., 274., ShapeKind::Container);
        let ids = vec![frame.base.id.clone()];
        page.elements.push(Element::Shape(frame));
        page.elements.push(Element::Text(TextElement {
            base: ElementBase::new(64., 117., 500., 21.),
            text: TextProps::new("生产环境", Default::default()),
            style: Default::default(),
        }));
        for x in [70., 230., 398., 588.] {
            page.elements.push(Element::Shape(ShapeElement::new(
                x,
                218.,
                120.,
                84.,
                ShapeKind::Rectangle,
            )));
        }
        assert_eq!(
            super::super::diagram_parts::enclosed(&page, &[&page.elements[0]])
                .unwrap()
                .len(),
            4
        );
        let change = pack_container(&page, &ids, Some(LayoutMode::Grid)).unwrap();
        ops::apply_elements(&mut page.elements, &change.elements);
        let frame = page.elements[0].base();
        let title = page.elements[1].base();
        assert!(frame.width < 600. && frame.x + frame.width >= title.x + title.width);
        assert!(title.y + title.height <= frame.y + frame.height * 0.15);
        assert!((page.elements[2].base().y - page.elements[3].base().y).abs() < 0.001);
    }
    #[test]
    fn container_layout_keeps_header_outside_elements_and_history() {
        use crate::engine::geom::element_bounds;
        use crate::engine::model::Document;
        let mut doc = Document::new(
            "test",
            PageSize {
                width: 800.,
                height: 600.,
            },
        );
        let frame = ShapeElement::new(10., 20., 400., 300., ShapeKind::Container);
        let ids = vec![frame.base.id.clone()];
        doc.pages[0].elements.push(Element::Shape(frame));
        for x in [30., 100., 180., 460.] {
            doc.pages[0].elements.push(Element::Shape(ShapeElement::new(
                x,
                100.,
                80.,
                40.,
                ShapeKind::Rectangle,
            )));
        }
        let old = doc.pages[0].clone();
        for mode in [
            None,
            Some(LayoutMode::Grid),
            Some(LayoutMode::Layered),
            Some(LayoutMode::TreeDown),
            Some(LayoutMode::TreeRight),
            Some(LayoutMode::Circle),
        ] {
            let change = pack_container(&doc.pages[0], &ids, mode).unwrap();
            change.apply(&mut doc).unwrap();
            let elements = &doc.pages[0].elements;
            let f = elements[0].base();
            for (i, item) in elements[1..4].iter().enumerate() {
                let area = element_bounds(item.base());
                assert!(area.min_y >= f.y + f.height * 0.15 + 15.99);
                assert!(element_bounds(f).contains(area));
                if mode.is_some() {
                    assert!(!elements[1..1 + i]
                        .iter()
                        .any(|prev| element_bounds(prev.base()).intersects(area)));
                } else {
                    assert_eq!(item, &old.elements[1 + i]);
                }
            }
            assert_eq!(elements[4], old.elements[4]);
            change.invert().apply(&mut doc).unwrap();
            assert_eq!(doc.pages[0], old);
        }
        super::super::protection::base_mut(&mut doc.pages[0].elements[1]).locked = true;
        assert!(pack_container(&doc.pages[0], &ids, Some(LayoutMode::Grid))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn layouts_preserve_anchors_and_do_not_overlap() {
        let mut page = Page::new(
            "test",
            PageSize {
                width: 842.,
                height: 595.,
            },
        );
        for i in 0..25 {
            let mut shape = ShapeElement::new(30., 30., 80. + i as f64, 50., ShapeKind::Rectangle);
            shape.base.locked = i == 0;
            page.elements.push(Element::Shape(shape));
        }
        for mode in [
            LayoutMode::TreeDown,
            LayoutMode::TreeRight,
            LayoutMode::Layered,
            LayoutMode::Grid,
            LayoutMode::Circle,
        ] {
            let change = arrange(&page, &[], &LayoutPlan { mode, gap: 20. }).unwrap();
            let mut next = page.clone();
            ops::apply_elements(&mut next.elements, &change.elements);
            assert_eq!(next.elements[0], page.elements[0]);
            let ids = next
                .elements
                .iter()
                .map(|e| e.base().id.as_str())
                .collect::<Vec<_>>();
            let units = ops::arrange_units(&next, &ids).unwrap();
            for (i, u) in units.iter().enumerate() {
                assert!(units[..i].iter().all(|o| !o.bounds.intersects(u.bounds)));
            }
        }
    }
    #[test]
    fn five_hundred_nodes() {
        let mut page = Page::new(
            "test",
            PageSize {
                width: 842.,
                height: 595.,
            },
        );
        use crate::engine::{
            geom::element_bounds,
            model::{ConnectorElement, ConnectorKind, ElementBase, PortRef},
            render,
            routing::Route,
        };
        for i in 0..500 {
            let mut node = ShapeElement::new(
                0.,
                0.,
                80. + (i % 5) as f64 * 8.,
                40. + (i % 3) as f64 * 5.,
                ShapeKind::Rectangle,
            );
            if i < 2 {
                node.base.group_id = Some("anchor".into());
                node.base.locked = i == 0;
                node.base.x = 90. * i as f64;
            }
            page.elements.push(Element::Shape(node));
        }
        for i in 1..500 {
            let port = |id: usize| Endpoint::Port {
                element_id: page.elements[id].base().id.clone(),
                port: PortRef::Auto,
            };
            page.elements.push(Element::Connector(ConnectorElement {
                base: ElementBase::new(0., 0., 1., 1.),
                connector: ConnectorKind::Orthogonal,
                start: port((i - 1) / 2),
                end: port(i),
                waypoints: if i == 3 {
                    vec![Point::new(8., -64.)]
                } else {
                    vec![]
                },
                style: Default::default(),
                text: None,
                avoid: true,
                added: None,
                lane_divider: None,
                topic_relation: None,
                detached_dirs: None,
                parallel: None,
                flow_animation: None,
                samples: vec![],
            }));
        }
        for mode in [
            LayoutMode::TreeDown,
            LayoutMode::TreeRight,
            LayoutMode::Layered,
            LayoutMode::Grid,
            LayoutMode::Circle,
        ] {
            let start = std::time::Instant::now();
            let change = arrange(&page, &[], &LayoutPlan { mode, gap: 32. }).unwrap();
            let elapsed = start.elapsed();
            println!("{mode:?} 500 nodes, 499 edges: {elapsed:?}");
            if std::env::var_os("EM_LAYOUT_GATE").is_some() {
                assert!(
                    elapsed <= std::time::Duration::from_millis(200),
                    "{mode:?} {elapsed:?}"
                );
            }
            let mut next = page.clone();
            ops::apply_elements(&mut next.elements, &change.elements);
            assert_eq!(next.elements[..2], page.elements[..2]);
            assert_eq!(next.elements[500..], page.elements[500..]);
            let boxes = next.elements[..500]
                .iter()
                .map(|e| element_bounds(e.base()))
                .collect::<Vec<_>>();
            for i in 2..500 {
                let a = boxes[i];
                for b in &boxes[..i] {
                    let x = (a.min_x - b.max_x).max(b.min_x - a.max_x).max(0.);
                    let y = (a.min_y - b.max_y).max(b.min_y - a.max_y).max(0.);
                    assert!(x.hypot(y) >= 31.99999, "{mode:?} {a:?} {b:?}");
                }
            }
            let Element::Connector(c) = &next.elements[502] else {
                panic!()
            };
            let Route::Polyline(path) = render::route_of(&next, c) else {
                panic!()
            };
            assert!(
                crate::engine::geom::hit::distance_to_polyline(c.waypoints[0], &path) < 1e-6,
                "{mode:?} {path:?}"
            );
            for segment in path.windows(2) {
                let edge = Bounds::from_points(segment.iter().copied()).unwrap();
                assert!(
                    !boxes.iter().any(|b| b.expand(-0.01).intersects(edge)),
                    "{mode:?} {edge:?}"
                );
            }
        }
    }

    type Links = Vec<(usize, usize)>;

    fn ring(count: usize) -> (Sizes, Links) {
        (
            vec![(80.0, 50.0); count],
            (0..count).map(|i| (i, (i + 1) % count)).collect(),
        )
    }

    #[test]
    fn auto_scores_every_candidate_and_picks_the_cheapest() {
        // 一条链：纵向树形零交叉零逆向、比横向短，排在前面的它胜出
        let sizes = vec![(80.0, 50.0); 4];
        let chain = vec![(0, 1), (1, 2), (2, 3)];
        let (mode, coords) = resolve_from(LayoutMode::Auto, &sizes, &chain, 32.0, None);
        assert_eq!(mode, LayoutMode::TreeDown);
        assert_eq!(
            coords,
            positions(LayoutMode::TreeDown, &sizes, &chain, 32.0)
        );
        for candidate in CANDIDATES {
            let other = positions(*candidate, &sizes, &chain, 32.0);
            assert!(
                score(&coords, &sizes, &chain, mode, None)
                    <= score(&other, &sizes, &chain, *candidate, None) + 1e-9,
                "{candidate:?} 不该比选中的更便宜"
            );
        }
        // 成环：最后一条连回首节点，树形排法里它是逆向的；圆形排法没有逆向、也没有交叉
        let (sizes, links) = ring(5);
        let (mode, coords) = resolve_from(LayoutMode::Auto, &sizes, &links, 32.0, None);
        assert_eq!(
            mode,
            LayoutMode::Circle,
            "{:?}",
            CANDIDATES
                .iter()
                .map(|c| score(&coords, &sizes, &links, *c, None))
                .collect::<Vec<_>>()
        );
        assert_eq!(
            score(&coords, &sizes, &links, LayoutMode::Circle, None),
            10.0 * links
                .iter()
                .map(|&(a, b)| ((coords[a].0 - coords[b].0).powi(2)
                    + (coords[a].1 - coords[b].1).powi(2))
                .sqrt())
                .sum::<f64>()
        );
        // 没有连线时谁都一样：排在前面的算
        let (mode, _) = resolve_from(LayoutMode::Auto, &sizes, &[], 32.0, None);
        assert_eq!(mode, LayoutMode::TreeDown);
        // 指定排法就照指定的来
        let (mode, coords) = resolve_from(LayoutMode::Grid, &sizes, &links, 32.0, None);
        assert_eq!(mode, LayoutMode::Grid);
        assert_eq!(coords, positions(LayoutMode::Grid, &sizes, &links, 32.0));
    }

    #[test]
    fn auto_keeps_the_reading_order_of_a_page_that_is_already_laid_out() {
        // 同一条链，页面上现在是横着排的（左到右）：不看现状选纵向（短），看了现状保持横向
        let sizes = vec![(80.0, 50.0); 4];
        let chain = vec![(0, 1), (1, 2), (2, 3)];
        let sideways: Vec<_> = (0..4).map(|i| (i as f64 * 112.0, 0.0)).collect();
        assert_eq!(
            resolve_from(LayoutMode::Auto, &sizes, &chain, 32.0, None).0,
            LayoutMode::TreeDown
        );
        let (mode, coords) = resolve_from(LayoutMode::Auto, &sizes, &chain, 32.0, Some(&sideways));
        assert_eq!(mode, LayoutMode::TreeRight);
        assert_eq!(
            coords,
            positions(LayoutMode::TreeRight, &sizes, &chain, 32.0)
        );
        for candidate in CANDIDATES {
            let other = positions(*candidate, &sizes, &chain, 32.0);
            assert!(
                score(&coords, &sizes, &chain, mode, Some(&sideways))
                    <= score(&other, &sizes, &chain, *candidate, Some(&sideways)) + 1e-9,
                "{candidate:?} 不该比选中的更便宜"
            );
        }
        // 横向排法一对没翻、一条线没换轴；纵向排法三条线都横变竖（现状里都是正的，全额算）
        let down = positions(LayoutMode::TreeDown, &sizes, &chain, 32.0);
        assert_eq!(order_flips(&coords, &sideways, LayoutMode::TreeRight), 0.0);
        assert_eq!(axis_flips(&coords, &sideways, &chain), 0.0);
        assert_eq!(axis_flips(&down, &sideways, &chain), 3.0 * AXIS_FLIP_WEIGHT);
        // 斜着的连线换轴只按它有多正算：横 112 竖 64 的线算 (112 − 64) ÷ 112
        let slanted = [(0.0, 0.0), (112.0, 64.0), (224.0, 128.0), (336.0, 192.0)];
        let extra = axis_flips(&down, &slanted, &chain);
        assert!((extra - 3.0 * AXIS_FLIP_WEIGHT * 48.0 / 112.0).abs() < 1e-6);
        // 现状是反着排的（0 在最右）：横向排法把六对全翻过来了
        let backwards: Vec<_> = (0..4).map(|i| ((3 - i) as f64 * 112.0, 0.0)).collect();
        assert_eq!(order_flips(&coords, &backwards, LayoutMode::TreeRight), 6.0);
        // 现状的个数对不上：当没给，回到纵向
        let short = &sideways[..3];
        assert_eq!(
            resolve_from(LayoutMode::Auto, &sizes, &chain, 32.0, Some(short)).0,
            LayoutMode::TreeDown
        );
        // 圆形没有主轴：横竖各比一半
        let circle = positions(LayoutMode::Circle, &sizes, &chain, 32.0);
        let both = order_flips(&circle, &sideways, LayoutMode::Circle);
        let (x, y) = (
            order_flips_axes(&circle, &sideways, 0),
            order_flips_axes(&circle, &sideways, 1),
        );
        assert_eq!(both, (x + y) / 2.0);
        // 两点重合的连线没有方向：不算换轴
        assert_eq!(axis_sign((3.0, 4.0), (3.0, 4.0)), None);
        assert_eq!(axis_sign((0.0, 0.0), (1.0, -2.0)), Some((1, -1)));
        assert_eq!(axis_sign((0.0, 0.0), (-3.0, 1.0)), Some((0, -1)));
    }

    /// 只按一条轴比（测试里给圆形 / 网格的两轴各算一遍）。
    fn order_flips_axes(coords: &[(f64, f64)], current: &[(f64, f64)], primary: usize) -> f64 {
        let n = coords.len();
        let key = |c: (f64, f64)| if primary == 0 { (c.0, c.1) } else { (c.1, c.0) };
        let mut flips = 0.0;
        for i in 0..n {
            for j in i + 1..n {
                if (key(current[i]) < key(current[j])) != (key(coords[i]) < key(coords[j])) {
                    flips += 1.0;
                }
            }
        }
        flips
    }

    #[test]
    fn links_through_other_units_and_thin_boxes_cost_extra() {
        // 三个单元横着排一条线，0→2 的连线穿过中间的 1；0→1 相邻不算
        let sizes = vec![(80.0, 50.0); 3];
        let row = vec![(0.0, 0.0), (112.0, 0.0), (224.0, 0.0)];
        assert_eq!(through_shapes(&row, &sizes, &[(0, 2), (0, 1)]), 1);
        // 中间的单元挪开就不穿了
        let apart = vec![(0.0, 0.0), (112.0, 200.0), (224.0, 0.0)];
        assert_eq!(through_shapes(&apart, &sizes, &[(0, 2)]), 0);
        // 只擦到边不算穿过；斜着切进内部算
        let box_ = Bounds::from_rect(-40.0, -25.0, 80.0, 50.0);
        assert!(!segment_enters_box((-100.0, -25.0), (100.0, -25.0), box_));
        assert!(!segment_enters_box((-100.0, -60.0), (100.0, -60.0), box_));
        assert!(segment_enters_box((-100.0, -60.0), (100.0, 60.0), box_));
        // 外框长宽比：3∶2 不扣分；6∶1 离 3∶2 差 4 倍，扣 2 个「一倍」
        assert_eq!(aspect_penalty(&[(0.0, 0.0)], &[(300.0, 200.0)]), 0.0);
        assert!((aspect_penalty(&[(0.0, 0.0)], &[(600.0, 100.0)]) - 2.0).abs() < 1e-9);
        // 这几项只在给了现状时才计入
        let base = score(&row, &sizes, &[(0, 2)], LayoutMode::Grid, None);
        let aware = score(&row, &sizes, &[(0, 2)], LayoutMode::Grid, Some(&row));
        assert!(aware > base + THROUGH_SHAPE_WEIGHT);
    }

    #[test]
    fn auto_falls_back_to_layered_beyond_its_budget() {
        let sizes = vec![(80.0, 50.0); AUTO_MAX_UNITS + 1];
        let links: Vec<_> = (0..sizes.len() - 1).map(|i| (i, i + 1)).collect();
        let (mode, coords) = resolve_from(LayoutMode::Auto, &sizes, &links, 32.0, None);
        assert_eq!(mode, LayoutMode::Layered);
        assert_eq!(coords, positions(LayoutMode::Layered, &sizes, &links, 32.0));
    }

    #[test]
    fn auto_arranges_the_page_and_reports_the_mode_it_picked() {
        // 甲乙丙丁顺次相连、丁再连回甲：成一环
        let (mut page, ids) = page_with(&[
            (10.0, 10.0, 80.0, 50.0),
            (300.0, 40.0, 80.0, 50.0),
            (120.0, 300.0, 80.0, 50.0),
            (30.0, 160.0, 80.0, 50.0),
        ]);
        for (from, to) in [(0, 1), (1, 2), (2, 3), (3, 0)] {
            let connector = crate::engine::model::ConnectorElement {
                base: crate::engine::model::ElementBase::new(0.0, 0.0, 0.0, 0.0),
                connector: crate::engine::model::ConnectorKind::Straight,
                start: Endpoint::Port {
                    element_id: ids[from].clone(),
                    port: crate::engine::model::PortRef::Auto,
                },
                end: Endpoint::Port {
                    element_id: ids[to].clone(),
                    port: crate::engine::model::PortRef::Auto,
                },
                waypoints: Vec::new(),
                style: crate::engine::model::LineStyle::default(),
                text: None,
                avoid: true,
                samples: Vec::new(),
                added: None,
                lane_divider: None,
                topic_relation: None,
                detached_dirs: None,
                parallel: None,
                flow_animation: None,
            };
            page.elements.push(Element::Connector(connector));
        }
        let plan = LayoutPlan {
            mode: LayoutMode::Auto,
            gap: 32.0,
        };
        assert_eq!(
            resolved_mode(&page, &ids, &plan).unwrap(),
            LayoutMode::Circle
        );
        let change = arrange(&page, &ids, &plan).unwrap();
        assert_eq!(change.elements.len(), 4, "四个图形都动了");
        assert_eq!(
            apply(&mut page, &change),
            apply(
                &mut page.clone(),
                &arrange(
                    &page,
                    &ids,
                    &LayoutPlan {
                        mode: LayoutMode::Circle,
                        gap: 32.0
                    }
                )
                .unwrap()
            )
        );
    }
}
