//! 元素的有序属性。数据随元素复制、撤销和保存，显示格式与原始值分开。
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PropertyType.ts")]
pub enum PropertyType {
    Text,
    Number,
    List,
    Boolean,
    DateTime,
    Duration,
    Color,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/NumberFormat.ts")]
pub enum NumberFormat {
    Decimal,
    Currency,
    Percent,
    Scientific,
}

/// `uppercase` 只改变显示格式，编辑和保存仍用原文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ShapeProperty.ts")]
pub struct ShapeProperty {
    pub name: String,
    pub kind: PropertyType,
    pub value: String,
    pub prompt: String,
    pub choices: Vec<String>,
    pub format: NumberFormat,
    pub decimals: u8,
    pub grouping: bool,
    pub unit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub uppercase: Option<bool>,
}

fn valid_date(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 16 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' {
        return false;
    }
    let num = |start: usize, end: usize| {
        b[start..end]
            .iter()
            .try_fold(0u32, |acc, v| {
                v.is_ascii_digit().then(|| acc * 10 + u32::from(v - b'0'))
            })
            .unwrap_or(99999)
    };
    let year = num(0, 4);
    let days = match num(5, 7) {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => return false,
    };
    (1..=9999).contains(&year)
        && (1..=days).contains(&num(8, 10))
        && num(11, 13) < 24
        && num(14, 16) < 60
}

pub fn validate(fields: &[ShapeProperty]) -> AppResult<()> {
    let invalid = || AppError::InvalidInput("形状属性的名称、类型或值无效".into());
    if fields.len() > 128 {
        return Err(invalid());
    }
    let mut names = HashSet::new();
    for field in fields {
        let name = field.name.trim();
        let value = field.value.as_str();
        if name.is_empty()
            || name != field.name
            || name.len() > 256
            || name.chars().any(char::is_control)
            || !names.insert(name.to_lowercase())
            || value.len() > 4096
            || field.prompt.len() > 1024
            || field.decimals > 6
            || field.unit.len() > 64
            || field.kind != PropertyType::Text && field.uppercase.is_some()
            || field.choices.len() > 128
            || field.kind != PropertyType::List && !field.choices.is_empty()
        {
            return Err(invalid());
        }
        let ok = match field.kind {
            PropertyType::Text => true,
            PropertyType::Number => value
                .parse::<f64>()
                .is_ok_and(|n| n.is_finite() && n.abs() <= 1e100),
            PropertyType::Duration => value
                .parse::<f64>()
                .is_ok_and(|n| n.is_finite() && (0.0..=1e100).contains(&n)),
            PropertyType::List => {
                let mut seen = HashSet::new();
                field.choices.iter().all(|s| {
                    !s.is_empty()
                        && s.trim() == s
                        && s.len() <= 256
                        && !s.contains([';', '；'])
                        && seen.insert(s.as_str())
                }) && seen.contains(value)
            }
            PropertyType::Boolean => matches!(value, "true" | "false"),
            PropertyType::DateTime => valid_date(value),
            PropertyType::Color => {
                value.len() == 7 && crate::engine::theme::validate_color(value, "颜色")? == value
            }
        };
        if !ok {
            return Err(invalid());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn typed_values_and_duplicate_names_are_checked() {
        let mut f = ShapeProperty {
            name: "State".into(),
            kind: PropertyType::List,
            value: "a".into(),
            choices: vec!["a".into(), "b".into()],
            prompt: String::new(),
            format: NumberFormat::Decimal,
            decimals: 0,
            grouping: false,
            unit: String::new(),
            uppercase: None,
        };
        let check = |f: &ShapeProperty| validate(std::slice::from_ref(f)).is_ok();
        assert!(check(&f));
        let mut other = f.clone();
        other.name = "state".into();
        assert!(validate(&[f.clone(), other]).is_err());
        f.uppercase = Some(true);
        assert!(!check(&f));
        f.uppercase = None;
        f.value = "c".into();
        assert!(!check(&f));
        f.choices.clear();
        for (kind, good, bad) in [
            (
                PropertyType::DateTime,
                "2024-02-29T08:42",
                "2025-02-29T08:42",
            ),
            (PropertyType::Number, "-12.54", "NaN"),
            (PropertyType::Duration, "0.3", "-1"),
            (PropertyType::Color, "#aabbcc", "#badbad!"),
            (PropertyType::Boolean, "false", "yes"),
        ] {
            f.kind = kind;
            f.value = good.into();
            assert!(check(&f));
            f.value = bad.into();
            assert!(!check(&f));
        }
    }
}
