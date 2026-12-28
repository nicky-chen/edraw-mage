//! 同页工作表按单元格排序。显示编号只在输入输出时使用，持久引用跟随图元身份。
use super::{
    apply_number, apply_style, coordinate_point, formula, invalid, numeric, port_ratio,
    unit_commands, ShapeElement, SymbolSheet,
};
use crate::engine::{
    geom::{element_bounds, Bounds, Point},
    layers,
    model::{Document, Element, Page},
    ops,
};
use crate::error::AppResult;
use std::collections::{HashMap, HashSet};

pub(super) fn word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '!')
}

fn words(raw: &str) -> impl Iterator<Item = &str> {
    raw.split(|c| !word_char(c))
        .filter(|w| w.starts_with(|c: char| c.is_ascii_alphabetic()))
}

// 保留空格、大小写和运算符，严格按完整的引用替换，避免 101 和 1010 互相覆盖。
fn translate(raw: &str, mut convert: impl FnMut(&str) -> Option<String>) -> Option<String> {
    if raw.len() > 1024 || !raw.is_ascii() {
        return None;
    }
    let mut result = String::new();
    for part in raw.split_inclusive(|c| !word_char(c)) {
        if let Some((prefix, tail)) = part.split_once('!') {
            result.push_str(&convert(prefix)?);
            result.push('!');
            result.push_str(tail);
        } else {
            result.push_str(part);
        }
    }
    Some(result)
}

fn retain(s: &mut ShapeElement, mut f: impl FnMut(&str, &mut String) -> bool) {
    if let Some(links) = &mut s.sheet_formulas {
        links.retain(|k, v| f(k, v));
        if links.is_empty() {
            s.sheet_formulas = None;
        }
    }
}

pub(crate) fn remap(s: &mut ShapeElement, ids: &HashMap<&str, String>) {
    retain(s, |_, raw| {
        if !raw.contains('!') {
            return true;
        }
        let Some(next) = translate(raw, |prefix| {
            Some(format!("Id.{}", ids.get(prefix.strip_prefix("Id.")?)?))
        }) else {
            return false;
        };
        *raw = next;
        true
    });
}

pub(crate) fn references(e: &Element, ids: &HashSet<&str>) -> bool {
    matches!(e,Element::Shape(s) if s.sheet_formulas.as_ref().is_some_and(|links|
        links.values().any(|raw| words(raw).any(|word| word.split_once('!').and_then(|(prefix,_)|prefix.strip_prefix("Id.")).is_some_and(|id|ids.contains(id))))))
}

/// 同一条边可能同时引用横纵坐标，也可能是非线性公式。只保留工作表和其
/// 引用的图形，用实际位移试算，避免拆轴后把相互抵消的位移分别截掉。
#[derive(Debug)]
pub(crate) struct LinkedMovement {
    page: Page,
    axes: Vec<(usize, [bool; 2])>,
    edges: Vec<(usize, Bounds, Bounds)>,
}

impl LinkedMovement {
    pub(crate) fn new(page: &Page, moving: &[Element], area: Bounds) -> Option<Self> {
        if !has_links(&page.elements) {
            return None;
        }
        let ids: HashSet<_> = moving.iter().map(|e| e.base().id.as_str()).collect();
        if !page.elements.iter().any(|e| references(e, &ids)) {
            return None;
        }
        let mut needed = HashSet::new();
        for e in &page.elements {
            if let Element::Shape(s) = e {
                if let Some(links) = &s.sheet_formulas {
                    needed.insert(s.base.id.as_str());
                    for raw in links.values() {
                        needed.extend(
                            words(raw).filter_map(|w| w.split_once('!')?.0.strip_prefix("Id.")),
                        );
                    }
                }
            }
        }
        let mut subset = page.clone();
        subset
            .elements
            .retain(|e| needed.contains(e.base().id.as_str()));
        let index = Index::new(&subset.elements);
        let axes = moving
            .iter()
            .zip(ops::movement_axes(moving))
            .filter_map(|(e, allowed)| Some((*index.0.get(&e.base().id)?, allowed)))
            .collect();
        let edges = subset
            .elements
            .iter()
            .enumerate()
            .filter(|(_, e)| matches!(e, Element::Shape(s) if s.sheet_formulas.is_some()))
            .map(|(i, e)| {
                let old = element_bounds(e.base());
                (i, old, area.union(old))
            })
            .collect();
        Some(Self {
            page: subset,
            axes,
            edges,
        })
    }

    // 只比较朝外移动的边。返回最大越界量与根据本次实际外沿变化估计的可走比例。
    fn measure(&self, delta: Point) -> (f64, f64) {
        let mut trial = self.page.clone();
        for &(i, [x, y]) in &self.axes {
            let b = crate::engine::protection::base_mut(&mut trial.elements[i]);
            if x {
                b.x += delta.x;
            }
            if y {
                b.y += delta.y;
            }
        }
        sync_frame(&mut trial, &self.page.elements);
        let mut excess = f64::NEG_INFINITY;
        let mut fraction = 1_f64;
        for &(i, old, area) in &self.edges {
            let new = element_bounds(trial.elements[i].base());
            for (start, end, limit) in [
                (-old.min_x, -new.min_x, -area.min_x),
                (old.max_x, new.max_x, area.max_x),
                (-old.min_y, -new.min_y, -area.min_y),
                (old.max_y, new.max_y, area.max_y),
            ] {
                if end > start {
                    excess = excess.max(end - limit);
                    fraction = fraction.min((limit - start) / (end - start));
                }
            }
        }
        (excess, fraction)
    }

    pub(crate) fn constrain(&self, delta: Point) -> Point {
        const EPS: f64 = 1e-8;
        if delta == Point::ZERO {
            return delta;
        }
        let (excess, estimate) = self.measure(delta);
        if excess <= EPS {
            return delta;
        }
        // 一轴触边时保留仍然可行的切向移动；两轴共同触边时沿拖动方向回退。
        let mut start = Point::ZERO;
        if delta.x != 0. && delta.y != 0. {
            let x = Point::new(delta.x, 0.);
            let y = Point::new(0., delta.y);
            match (self.measure(x).0 <= EPS, self.measure(y).0 <= EPS) {
                (true, false) => start = x,
                (false, true) => start = y,
                _ => {}
            }
        }
        if estimate * start.dist(delta) <= EPS {
            return start;
        }
        let mut lo = start;
        let mut hi = delta;
        let mut candidate = start.lerp(delta, estimate);
        // 线性公式通常一次命中；乘除等非线性联动在可行和不可行落点间收窄。
        for _ in 0..32 {
            let gap = self.measure(candidate).0;
            if gap.abs() <= EPS {
                return candidate;
            }
            if gap > 0. {
                hi = candidate;
            } else {
                lo = candidate;
            }
            if lo.dist(hi) < EPS {
                break;
            }
            candidate = lo.lerp(hi, 0.5);
        }
        lo
    }
}

pub(crate) fn read_page(page: &Page, s: &ShapeElement, editable: bool) -> SymbolSheet {
    let mut sheet = super::read(s, editable);
    if s.sheet_formulas.is_none() {
        return sheet;
    }
    let numbers: HashMap<_, _> = page
        .elements
        .iter()
        .filter_map(|e| Some((e.base().id.as_str(), e.base().shape_number?)))
        .collect();
    for c in sheet
        .transform
        .iter_mut()
        .chain(&mut sheet.style)
        .chain(sheet.geometry.iter_mut().chain(&mut sheet.ports).flatten())
    {
        if let Some(raw) = &c.formula {
            c.formula = translate(raw, |prefix| {
                Some(format!(
                    "Sheet.{}",
                    numbers.get(prefix.strip_prefix("Id.")?)?
                ))
            });
        }
    }
    sheet
}

fn shape(page: &Page, index: usize) -> AppResult<&ShapeElement> {
    match page.elements.get(index) {
        Some(Element::Shape(s)) => Ok(s),
        _ => Err(invalid()),
    }
}

fn shape_mut(page: &mut Page, index: usize) -> AppResult<&mut ShapeElement> {
    match page.elements.get_mut(index) {
        Some(Element::Shape(s)) => Ok(s),
        _ => Err(invalid()),
    }
}

fn has_links(elements: &[Element]) -> bool {
    elements
        .iter()
        .any(|e| matches!(e, Element::Shape(s) if s.sheet_formulas.is_some()))
}

type Cell = (usize, String);
struct Index(HashMap<String, usize>);
impl Index {
    fn new(elements: &[Element]) -> Self {
        Self(
            elements
                .iter()
                .enumerate()
                .filter(|(_, e)| matches!(e, Element::Shape(_)))
                .map(|(i, e)| (e.base().id.clone(), i))
                .collect(),
        )
    }
    fn cell(&self, page: &Page, owner: usize, word: &str) -> AppResult<Cell> {
        let (i, key) = if let Some((prefix, key)) = word.split_once('!') {
            (
                *self
                    .0
                    .get(prefix.strip_prefix("Id.").ok_or_else(invalid)?)
                    .ok_or_else(invalid)?,
                key,
            )
        } else {
            (owner, word)
        };
        let s = shape(page, i)?;
        let name = numeric(s)
            .into_iter()
            .map(|(k, _)| k)
            .chain(["LocPinX", "LocPinY"])
            .find(|k| k.eq_ignore_ascii_case(key))
            .unwrap_or(key);
        Ok((i, name.to_owned()))
    }
    fn eval(&self, page: &Page, owner: usize, raw: &str) -> AppResult<f64> {
        formula(raw, &|word| {
            let (i, key) = self.cell(page, owner, word)?;
            value(shape(page, i)?, &key)
        })
    }
}

fn dimension(key: &str) -> Option<&'static str> {
    if !key.starts_with("Geometry1.") && !key.starts_with("CPoints.") {
        return None;
    }
    match key.rsplit('.').next()? {
        "X" | "A" | "C" => Some("Width"),
        "Y" | "B" | "D" => Some("Height"),
        _ => None,
    }
}

fn ratio(s: &ShapeElement, key: &str) -> AppResult<f64> {
    let (path, field) = key.rsplit_once('.').ok_or_else(invalid)?;
    let row = |r: &str| {
        r.parse::<usize>()
            .ok()
            .filter(|n| n.to_string() == r)
            .ok_or_else(invalid)
    };
    if let Some(r) = path.strip_prefix("CPoints.Pt") {
        let (x, y) =
            port_ratio(s, row(r)?.checked_sub(1).ok_or_else(invalid)?).ok_or_else(invalid)?;
        return match field {
            "X" => Ok(x),
            "Y" => Ok(y),
            _ => Err(invalid()),
        };
    }
    let i = row(path.strip_prefix("Geometry1.").ok_or_else(invalid)?)?;
    let mut path = unit_commands(s);
    let point = coordinate_point(path.get_mut(i).ok_or_else(invalid)?, field)?;
    Ok(if dimension(key) == Some("Width") {
        point.x
    } else {
        point.y
    })
}

fn value(s: &ShapeElement, key: &str) -> AppResult<f64> {
    match key {
        "LocPinX" => Ok(s.base.width / 2.),
        "LocPinY" => Ok(s.base.height / 2.),
        _ if dimension(key).is_some() => Ok(ratio(s, key)?
            * if dimension(key) == Some("Width") {
                s.base.width
            } else {
                s.base.height
            }),
        _ => numeric(s)
            .into_iter()
            .find(|(k, _)| *k == key)
            .map(|(_, v)| v)
            .ok_or_else(invalid),
    }
}

fn dependency((i, key): Cell) -> Cell {
    match key.as_str() {
        "LocPinX" => (i, "Width".into()),
        "LocPinY" => (i, "Height".into()),
        _ => (i, key),
    }
}

pub(crate) fn edit(original: &Page, id: &str, key: &str, raw: &str) -> AppResult<Page> {
    let mut page = original.clone();
    let index = Index::new(&page.elements);
    let i = *index.0.get(id).ok_or_else(invalid)?;
    if protected(&page, i) {
        return Err(invalid());
    }
    let raw = raw.trim();
    if !raw.is_ascii() || raw.len() > 128 {
        return Err(invalid());
    }
    if matches!(
        key,
        "FlipX" | "FlipY" | "Geometry1.NoLine" | "Geometry1.NoFill" | "LineColor" | "FillColor"
    ) {
        let s = shape_mut(&mut page, i)?;
        apply_style(s, key, raw)?;
        if key == "Geometry1.NoLine" {
            retain(s, |k, _| k != "LineWeight");
        }
    } else {
        value(shape(&page, i)?, key)?;
        let stored = translate(raw, |prefix| {
            let number = prefix.strip_prefix("Sheet.")?.parse::<u32>().ok()?;
            let source = page.elements.iter().find(|e| {
                e.base().shape_number == Some(number)
                    && !layers::is_hidden(&page, e)
                    && matches!(e, Element::Shape(_))
            })?;
            Some(format!("Id.{}", source.base().id))
        })
        .ok_or_else(invalid)?;
        let v = index.eval(&page, i, &stored)?;
        let mut relative = false;
        for word in words(&stored) {
            if !word.contains('!') && dependency(index.cell(&page, i, word)?) == (i, key.to_owned())
            {
                relative = true;
            }
        }
        let s = shape_mut(&mut page, i)?;
        apply_number(s, key, v)?;
        if raw.starts_with('=') && words(raw).next().is_some() && !relative {
            s.sheet_formulas
                .get_or_insert_with(Default::default)
                .insert(key.to_owned(), stored);
        } else {
            retain(s, |k, _| k != key);
        }
    }
    calculate(&mut page, &index, None)?;
    Ok(page)
}

// 几何格以比例落盘。尺寸变化时不能把坐标随尺寸的变化误认为手工覆盖。
fn changed(old: &ShapeElement, new: &ShapeElement, key: &str) -> bool {
    let read = if dimension(key).is_some() {
        ratio
    } else {
        value
    };
    match (read(old, key), read(new, key)) {
        (Ok(a), Ok(b)) => (a - b).abs() > 1e-8,
        _ => true,
    }
}

fn protected(page: &Page, i: usize) -> bool {
    let e = &page.elements[i];
    layers::is_locked(page, e)
        || layers::is_hidden(page, e)
        || !e.base().protection.is_empty()
        || e.base().group_id.is_some()
}

fn calculate(page: &mut Page, index: &Index, before: Option<&[Element]>) -> AppResult<()> {
    let old = before.map(Index::new);
    let mut formulas = HashMap::new();
    for (i, e) in page.elements.iter().enumerate() {
        if let Element::Shape(s) = e {
            if let Some(links) = &s.sheet_formulas {
                for (key, raw) in links.iter() {
                    formulas.insert((i, key.clone()), raw.clone());
                }
            }
        }
    }
    let mut waits = HashMap::new();
    let mut users: HashMap<Cell, Vec<Cell>> = HashMap::new();
    let mut ready = Vec::new();
    let mut remove = Vec::new();
    for (cell, raw) in &formulas {
        let (i, key) = cell;
        let deps = (|| -> AppResult<HashSet<Cell>> {
            if !raw.starts_with('=') || raw.len() > 1024 {
                return Err(invalid());
            }
            let mut deps = HashSet::new();
            if let Some(axis) = dimension(key) {
                deps.insert((*i, axis.to_string()));
            }
            for word in words(raw) {
                let dep = dependency(index.cell(page, *i, word)?);
                if let Some(axis) = dimension(&dep.1) {
                    deps.insert((dep.0, axis.to_string()));
                }
                deps.insert(dep);
            }
            Ok(deps)
        })();
        let deps = match deps {
            Ok(d) => d,
            Err(_) if before.is_some() => {
                ready.push(cell.clone());
                continue;
            }
            Err(err) => return Err(err),
        };
        let mut n = 0;
        for dep in deps {
            if formulas.contains_key(&dep) {
                users.entry(dep).or_default().push(cell.clone());
                n += 1;
            }
        }
        if n == 0 {
            ready.push(cell.clone());
        }
        waits.insert(cell.clone(), n);
    }
    while let Some(cell) = ready.pop() {
        waits.remove(&cell);
        let (i, key) = &cell;
        let result = (|| -> AppResult<()> {
            let s = shape(page, *i)?;
            let mut next = s.clone();
            let v = index.eval(page, *i, &formulas[&cell])?;
            apply_number(&mut next, key, v)?;
            if !changed(s, &next, key) {
                return Ok(());
            }
            if protected(page, *i) {
                return Err(invalid());
            }
            if let Some(Element::Shape(prev)) = old
                .as_ref()
                .and_then(|idx| idx.0.get(&s.base.id))
                .and_then(|j| before?.get(*j))
            {
                if changed(prev, s, key) {
                    return Err(invalid());
                }
            }
            *shape_mut(page, *i)? = next;
            Ok(())
        })();
        if let Err(err) = result {
            if before.is_none() {
                return Err(err);
            }
            remove.push(cell.clone());
        }
        for user in users.remove(&cell).unwrap_or_default() {
            let count = waits.get_mut(&user).ok_or_else(invalid)?;
            *count -= 1;
            if *count == 0 {
                ready.push(user);
            }
        }
    }
    if !waits.is_empty() && before.is_none() {
        return Err(invalid());
    }
    for (i, key) in remove.into_iter().chain(waits.into_keys()) {
        retain(shape_mut(page, i)?, |k, _| k != key);
    }
    Ok(())
}

// 画布优先保留用户直接改写的数值。失去来源的引用冻结最后值。
pub(crate) fn sync_frame(page: &mut Page, before: &[Element]) {
    let index = Index::new(&page.elements);
    if calculate(page, &index, Some(before)).is_err() {
        debug_assert!(false, "工作表逐格恢复失败");
    }
}

pub(crate) fn sync_changes(doc: &Document, change: &mut ops::ChangeSet) {
    for patch in &mut change.pages {
        if let (Some(before), Some(after)) = (&patch.before, &mut patch.after) {
            if has_links(&after.elements) {
                sync_frame(after, &before.elements);
            }
        }
    }
    if change.elements.is_empty() {
        return;
    }
    let Some(page) = doc
        .pages
        .iter()
        .find(|p| Some(&p.id) == change.page_id.as_ref())
    else {
        return;
    };
    if !has_links(&page.elements)
        && !change
            .elements
            .iter()
            .any(|c| matches!(&c.after,Some(Element::Shape(s)) if s.sheet_formulas.is_some()))
    {
        return;
    }
    let mut after = page.clone();
    ops::apply_elements(&mut after.elements, &change.elements);
    sync_frame(&mut after, &page.elements);
    change.elements = ops::diff_elements(&page.id, &page.elements, &after.elements).elements;
}

#[cfg(test)]
fn single(s: ShapeElement) -> Page {
    let mut page = Page::new("test", crate::engine::model::PageSize::A4_LANDSCAPE);
    page.elements.push(Element::Shape(s));
    page
}
#[cfg(test)]
pub(super) fn edit_single(s: &mut ShapeElement, key: &str, raw: &str) -> AppResult<()> {
    let next = edit(&single(s.clone()), &s.base.id, key, raw)?;
    *s = shape(&next, 0)?.clone();
    Ok(())
}
#[cfg(test)]
pub(super) fn sync(before: &Element, after: &mut Element) {
    if let Element::Shape(s) = after {
        let mut page = single(s.clone());
        sync_frame(&mut page, std::slice::from_ref(before));
        *after = page.elements.remove(0);
    }
}
// 删除端口时按原序更新所有工作表行号。被删行的读写均解除，不能挪到相邻端口。
pub(crate) fn remove_ports(
    page: &Page,
    changes: &mut Vec<Element>,
    source: &str,
    first: usize,
    reset: bool,
) {
    let rewrite = |key: &str| -> Option<String> {
        if let Some((number, axis)) = key
            .strip_prefix("CPoints.Pt")
            .and_then(|rest| rest.split_once('.'))
        {
            let row = number.parse::<usize>().ok()?;
            if row == first || (reset && row > first) {
                return None;
            }
            if row > first {
                return Some(format!("CPoints.Pt{}.{axis}", row - 1));
            }
        }
        Some(key.to_owned())
    };
    for e in &page.elements {
        let Element::Shape(s) = e else {
            continue;
        };
        let Some(links) = &s.sheet_formulas else {
            continue;
        };
        let local = s.base.id == source;
        let next: std::collections::BTreeMap<_, _> = links
            .iter()
            .filter_map(|(key, raw)| {
                let key = if local { rewrite(key)? } else { key.clone() };
                let mut formula = String::new();
                for part in raw.split_inclusive(|c| !word_char(c)) {
                    let word = part.trim_end_matches(|c| !word_char(c));
                    let field = match word.split_once('!') {
                        Some((prefix, k)) if prefix.strip_prefix("Id.") == Some(source) => Some(k),
                        None if local => Some(word),
                        _ => None,
                    };
                    if let Some(k) = field {
                        formula.push_str(&word[..word.len() - k.len()]);
                        formula.push_str(&rewrite(k)?);
                        formula.push_str(&part[word.len()..]);
                    } else {
                        formula.push_str(part);
                    }
                }
                Some((key, formula))
            })
            .collect();
        if next == **links {
            continue;
        }
        let updated = if local {
            &mut changes[0]
        } else {
            changes.push(e.clone());
            changes.last_mut().unwrap()
        };
        if let Element::Shape(s) = updated {
            s.sheet_formulas = (!next.is_empty()).then(|| std::boxed::Box::new(next));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{CustomPort, PageSize, ShapeKind};
    fn fixture() -> Page {
        let mut page = Page::new("linked", PageSize::A4_LANDSCAPE);
        for n in 0..3 {
            let mut s = ShapeElement::new(
                100. + n as f64 * 230.,
                100.,
                100.,
                40.,
                ShapeKind::Rectangle,
            );
            s.base.shape_number = Some(n + 101);
            s.ports = vec![
                CustomPort {
                    x: 0.1,
                    y: 0.5,
                    name: None,
                },
                CustomPort {
                    x: 0.6,
                    y: 0.5,
                    name: None,
                },
            ];
            page.elements.push(Element::Shape(s));
        }
        page
    }
    fn change(page: &Page, i: usize, k: &str, v: &str) -> AppResult<Page> {
        edit(page, &page.elements[i].base().id, k, v)
    }
    fn get(page: &Page, i: usize, key: &str) -> f64 {
        value(shape(page, i).unwrap(), key).unwrap()
    }
    #[test]
    fn movement_limits_include_followers_and_preserve_the_other_axis() {
        use crate::engine::geom::Bounds;
        let p = change(&fixture(), 1, "GPinX", "=Sheet.101!GPinX+230").unwrap();
        let p = change(&p, 2, "GPinX", "=Sheet.102!GPinX+230").unwrap();
        let source = &p.elements[..1];
        let area = Bounds::from_rect(20., 20., 660., 360.);
        let limit = |area, x, y| {
            let limits = ops::page_movement_limits(&p, source, area);
            ops::MovementLimits::constrain(Point::new(x, y), limits.as_ref())
        };
        assert_eq!(limit(area, 200., 400.), Point::new(20., 240.));
        assert_eq!(limit(area, -200., -200.), Point::new(-80., -80.));
        let outside = Bounds::from_rect(20., 20., 600., 360.);
        assert_eq!(limit(outside, 10., 0.), Point::ZERO);
        assert_eq!(limit(outside, -50., 0.), Point::new(-50., 0.));
        assert_eq!(get(&p, 2, "GPinX"), 610.);
    }

    #[test]
    fn nonlinear_position_link_reaches_the_edge_without_overshooting() {
        let p = change(
            &fixture(),
            1,
            "GPinX",
            "=Sheet.101!GPinX+230+(Sheet.101!GPinX-150)*(Sheet.101!GPinX-150)/20",
        )
        .unwrap();
        let limits =
            ops::page_movement_limits(&p, &p.elements[..1], Bounds::from_rect(0., 0., 460., 500.))
                .unwrap();
        let step = ops::MovementLimits::constrain(Point::new(90., 60.), Some(&limits));
        assert_eq!(step.y, 60.);
        assert!((step.x + step.x * step.x / 20. - 30.).abs() < 1e-6);
        assert_eq!(get(&p, 1, "GPinX"), 380.);
    }

    #[test]
    fn geometry_and_port_chains_track_actual_lengths_and_distinct_cells() {
        let p = change(&fixture(), 1, "Geometry1.1.Y", "=Sheet.101!Height/2").unwrap();
        let p = change(&p, 1, "CPoints.Pt5.X", "=Geometry1.1.Y + 5").unwrap();
        let p = change(&p, 2, "Width", "=Sheet.102!CPoints.Pt5.X * 2").unwrap();
        let p = change(&p, 0, "Angle", "=Sheet.103!LocPinX").unwrap();
        let p = change(&p, 0, "Height", "50").unwrap();
        let p = change(&p, 1, "Height", "80").unwrap();
        let p = change(&p, 1, "Width", "120").unwrap();
        assert_eq!(get(&p, 1, "Geometry1.1.Y"), 25.);
        assert_eq!(get(&p, 1, "CPoints.Pt5.X"), 30.);
        assert_eq!(get(&p, 2, "Width"), 60.);
        assert_eq!(get(&p, 0, "Angle"), 30.);
        let table = read_page(&p, shape(&p, 1).unwrap(), true);
        assert_eq!(
            table.geometry[1][2].formula.as_deref(),
            Some("=Sheet.101!Height/2")
        );
        assert_eq!(
            table.ports[4][0].formula.as_deref(),
            Some("=Geometry1.1.Y + 5")
        );
        for (i, k, v) in [
            (0, "Height", "=Sheet.103!Width"),
            (1, "Width", "=CPoints.Pt5.X"),
            (0, "Height", "500"),
            (0, "Height", "=Sheet.101!Height"),
            (1, "Angle", "=Sheet.999!Width"),
            (0, "LineWeight", "=Sheet.102!Width/0"),
            (1, "CPoints.Pt1.Y", "=Width"),
            (0, "Angle", "=Sheet.103!Geometry1.500.X"),
            (0, "Angle", "=Sheet.101!CPoints.Pt0.Y"),
        ] {
            assert!(change(&p, i, k, v).is_err(), "{k}: {v}");
        }
        for mode in 0..3 {
            let mut guarded = p.clone();
            let s = shape_mut(&mut guarded, 2).unwrap();
            match mode {
                0 => s.base.locked = true,
                1 => s.base.protection.width = true,
                _ => s.base.group_id = Some("group".into()),
            }
            assert!(change(&guarded, 0, "Height", "60").is_err());
            assert_eq!(get(&guarded, 1, "Geometry1.1.Y"), 25.);
        }
    }

    #[test]
    fn clone_remaps_only_included_sources_and_delete_restores_by_id() {
        let p = change(&fixture(), 1, "Width", "=Sheet.101!Height*3").unwrap();
        let p = change(&p, 2, "Angle", "=Sheet.102!Width/2").unwrap();
        let mut copied = p.clone();
        copied.elements = ops::clone_elements(&p, &p.elements, 0., 0.);
        shape_mut(&mut copied, 0).unwrap().base.shape_number = Some(1010);
        let copied = change(&copied, 0, "Height", "60").unwrap();
        assert_eq!(get(&copied, 2, "Angle"), 90.);
        assert_eq!(get(&p, 2, "Angle"), 60.);
        assert_eq!(
            read_page(&copied, shape(&copied, 1).unwrap(), true).transform[0]
                .formula
                .as_deref(),
            Some("=Sheet.1010!Height*3")
        );
        let partial = ops::clone_elements(&p, &p.elements[1..], 0., 0.);
        assert!(matches!(&partial[0],Element::Shape(s) if s.sheet_formulas.is_none()));
        assert!(matches!(&partial[1],Element::Shape(s) if s.sheet_formulas.is_some()));
        let mut doc = Document::new("delete", PageSize::A4_LANDSCAPE);
        doc.pages[0] = p.clone();
        let mut patch = ops::diff_elements(&p.id, &p.elements, &p.elements[1..]);
        sync_changes(&doc, &mut patch);
        patch.apply(&mut doc).unwrap();
        assert_eq!(get(&doc.pages[0], 0, "Width"), 120.);
        assert!(shape(&doc.pages[0], 0).unwrap().sheet_formulas.is_none());
        assert!(shape(&doc.pages[0], 1).unwrap().sheet_formulas.is_some());
        patch.invert().apply(&mut doc).unwrap();
        assert_eq!(doc.pages[0], p);
    }

    #[test]
    fn removing_port_rewrites_local_and_external_rows_without_retargeting_deleted_refs() {
        let p = change(&fixture(), 0, "CPoints.Pt6.X", "=Height").unwrap();
        let p = change(&p, 1, "Width", "=Sheet.101!CPoints.Pt5.X + 1").unwrap();
        let p = change(&p, 2, "Width", "=Sheet.101!CPoints.Pt6.X + 1").unwrap();
        let mut next = p.clone();
        let mut s = shape(&p, 0).unwrap().clone();
        s.ports.remove(0);
        let mut updates = vec![Element::Shape(s)];
        remove_ports(&p, &mut updates, &p.elements[0].base().id, 5, false);
        let patch = ops::update_elements(&p, &updates).unwrap();
        ops::apply_elements(&mut next.elements, &patch.elements);
        sync_frame(&mut next, &p.elements);
        let next = change(&next, 0, "Height", "65").unwrap();
        assert_eq!(get(&next, 0, "CPoints.Pt5.X"), 65.);
        assert_eq!(get(&next, 1, "Width"), 11.);
        assert_eq!(get(&next, 2, "Width"), 66.);
    }

    #[test]
    fn cubic_controls_and_implicit_size_dependencies() {
        let mut p = fixture();
        shape_mut(&mut p, 0).unwrap().outline = Some("M0 0 C0 0 1 1 1 0 Z".into());
        for field in ["A", "B", "C", "D", "X", "Y"] {
            p = change(
                &p,
                0,
                &format!("Geometry1.1.{field}"),
                "=Sheet.102!Height/4",
            )
            .unwrap();
        }
        let p = change(&p, 1, "Height", "80").unwrap();
        for field in ["A", "B", "C", "D", "X", "Y"] {
            assert_eq!(get(&p, 0, &format!("Geometry1.1.{field}")), 20.);
        }
        assert!(change(&p, 1, "Height", "=Sheet.101!Geometry1.1.C").is_err());
    }
}
