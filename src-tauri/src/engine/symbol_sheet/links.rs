//! 单个符号的数值依赖。只解析工作表已有字段，最多六个结点。
use super::{apply_value, invalid, numeric, ShapeElement};
use crate::engine::model::Element;
use crate::error::AppResult;

fn dependencies(raw: &str) -> impl Iterator<Item = &str> {
    raw.split(|c: char| !c.is_ascii_alphanumeric() && c != '.')
        .filter(|s| s.starts_with(|c: char| c.is_ascii_alphabetic()))
        .map(|s| {
            if s.eq_ignore_ascii_case("LocPinX") {
                "Width"
            } else if s.eq_ignore_ascii_case("LocPinY") {
                "Height"
            } else {
                s
            }
        })
}

pub(super) fn edit(shape: &mut ShapeElement, key: &str, raw: &str) -> AppResult<()> {
    let mut next = shape.clone();
    let raw = raw.trim();
    apply_value(&mut next, key, raw)?;
    if key == "Geometry1.NoLine" {
        if let Some(links) = &mut next.sheet_formulas {
            links.remove("LineWeight");
        }
    }
    if numeric(shape).iter().any(|(k, _)| *k == key) {
        let mut links = next.sheet_formulas.take().unwrap_or_default();
        // 引用本格旧值是相对调整，保持已有一次求值的语义。
        if raw.starts_with('=')
            && dependencies(raw).next().is_some()
            && !dependencies(raw).any(|name| name.eq_ignore_ascii_case(key))
        {
            links.insert(key.to_owned(), raw.to_owned());
        } else {
            links.remove(key);
        }
        next.sheet_formulas = (!links.is_empty()).then_some(links);
    }
    recalculate(&mut next, None)?;
    *shape = next;
    Ok(())
}

// 工作表内提交必须原子成功。画布直接改写目标字段时，保留新数值并解除冲突的依赖。
fn recalculate(shape: &mut ShapeElement, original: Option<&ShapeElement>) -> AppResult<()> {
    let Some(mut links) = shape.sheet_formulas.take() else {
        return Ok(());
    };
    let fields = numeric(shape);
    if links.len() > fields.len()
        || links.iter().any(|(k, v)| {
            v.len() > 128 || !v.starts_with('=') || !fields.iter().any(|(name, _)| name == k)
        })
    {
        return Err(invalid());
    }
    let mut pending = links.clone();
    while !pending.is_empty() {
        let Some(key) = pending.iter().find_map(|(key, raw)| {
            (!dependencies(raw).any(|dep| pending.keys().any(|k| dep.eq_ignore_ascii_case(k))))
                .then(|| key.clone())
        }) else {
            return Err(invalid());
        };
        let raw = pending.remove(&key).ok_or_else(invalid)?;
        if let Some(before) = original {
            let index = fields
                .iter()
                .position(|(k, _)| *k == key)
                .ok_or_else(invalid)?;
            let actual = fields[index].1;
            let mut candidate = shape.clone();
            if apply_value(&mut candidate, &key, &raw).is_err() {
                links.remove(&key);
                continue;
            }
            if (numeric(&candidate)[index].1 - actual).abs() < 1e-8 {
                continue;
            }
            if (numeric(before)[index].1 - actual).abs() > 1e-8
                || !shape.base.protection.is_empty()
                || shape.base.locked
                || shape.base.group_id.is_some()
            {
                links.remove(&key);
                continue;
            }
            *shape = candidate;
        } else {
            apply_value(shape, &key, &raw)?;
        }
    }
    shape.sheet_formulas = (!links.is_empty()).then_some(links);
    Ok(())
}

pub(crate) fn sync(before: &Element, after: &mut Element) {
    let (Element::Shape(old), Element::Shape(new)) = (before, after) else {
        return;
    };
    if new.sheet_formulas.is_none()
        || old.sheet_formulas != new.sheet_formulas
        || numeric(old) == numeric(new)
    {
        return;
    }
    let mut next = new.clone();
    if recalculate(&mut next, Some(old)).is_ok() {
        *new = next;
    } else {
        // 导入的无效依赖不能阻止用户继续编辑图形。
        new.sheet_formulas = None;
    }
}
