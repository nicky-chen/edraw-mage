//! 页面级的样式规则：按图形属性的原始值在渲染时叠加样式，不回写元素。
//!
//! 规则记在页面上（`Page.style_rules`），按顺序求值：对每个方面（填充、线条、文字色、加粗）
//! **第一个命中且设置了它的规则生效**，后面命中的规则只补它没管的方面；图形自己的
//! 「条件填色」（`ShapeElement.data_rule`）再盖在页面规则之上。匹配比较的是属性的原始值
//! 而不是显示格式：比较运算两边都得是数；相等时两边都是数就按数比，否则忽略大小写与
//! 首尾空白；缺少这个属性按空值算。保护清单禁了「样式」的图形不被规则改动。不合法的规则
//! 与超出 [`MAX_RULES`] 的规则在渲染时忽略；写进来之前经 [`validate`] 拦下。
use crate::engine::model::{Fill, ShapeElement, Stroke};
use crate::engine::protection::ProtectionAspect;
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// 一页至多这么多条规则。
pub const MAX_RULES: usize = 100;
/// 色带至多这么多档颜色。
pub const MAX_SCALE_COLORS: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/RuleOperator.ts")]
pub enum RuleOperator {
    Equals,
    NotEquals,
    Less,
    LessEqual,
    Greater,
    GreaterEqual,
    Contains,
    Empty,
    NotEmpty,
    /// 色带：把属性的数值从 `min` 到 `max` 映射到一组颜色上（见 [`ColorScale`]）。
    Scale,
}

/// 规则命中后套用的样式：为 `None` 的项不改。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/RuleStyle.ts")]
pub struct RuleStyle {
    /// 填充换成这个颜色（纯色；透明度照元素自己的）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fill: Option<String>,
    /// 线条换成这个颜色。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<String>,
    /// 文字换成这个颜色。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text: Option<String>,
    /// 文字加粗 / 取消加粗。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bold: Option<bool>,
}

impl RuleStyle {
    fn is_empty(&self) -> bool {
        self.fill.is_none() && self.line.is_none() && self.text.is_none() && self.bold.is_none()
    }
}

/// 色带涂到哪个方面。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/RuleTarget.ts")]
pub enum RuleTarget {
    Fill,
    Line,
    Text,
}

/// 色带：数值在 `min`..`max` 之外取两端颜色，`max` 等于 `min` 时取第一档。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ColorScale.ts")]
pub struct ColorScale {
    pub min: f64,
    pub max: f64,
    /// 两档以上（[`MAX_SCALE_COLORS`] 以内），按数值从小到大排。
    pub colors: Vec<String>,
    pub target: RuleTarget,
}

impl ColorScale {
    /// `number` 落在色带上的颜色（`#rrggbb`）。颜色都合法才能调（见 [`StyleRule::valid`]）。
    pub fn color_at(&self, number: f64) -> String {
        let span = self.max - self.min;
        let pos = if span == 0.0 {
            0.0
        } else {
            ((number - self.min) / span).clamp(0.0, 1.0) * (self.colors.len() - 1) as f64
        };
        let index = (pos.floor() as usize).min(self.colors.len() - 2);
        let f = pos - index as f64;
        let rgb = |color: &str| crate::engine::theme::parse_color(color).map(|c| [c.0, c.1, c.2]);
        let (from, to) = match (rgb(&self.colors[index]), rgb(&self.colors[index + 1])) {
            (Some(from), Some(to)) => (from, to),
            _ => return self.colors[index].clone(),
        };
        let channel = |at: usize| {
            (f64::from(from[at]) + (f64::from(to[at]) - f64::from(from[at])) * f).round() as u8
        };
        format!("#{:02x}{:02x}{:02x}", channel(0), channel(1), channel(2))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/StyleRule.ts")]
pub struct StyleRule {
    /// 属性名（不分大小写）。
    pub field: String,
    pub op: RuleOperator,
    /// 比较的另一方；`empty` / `notEmpty` / `scale` 不用。
    #[serde(default)]
    pub value: String,
    /// 命中后套用的样式（`scale` 不用它；没有要改的就序列化成 `{}`）。
    #[serde(default)]
    pub style: RuleStyle,
    /// `scale` 的色带。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scale: Option<ColorScale>,
}

/// 规则比较用的数：十进制写法（可带符号、小数、指数），有限值；`inf` / `nan` / 十六进制都不算。
pub fn parse_number(text: &str) -> Option<f64> {
    text.trim().parse::<f64>().ok().filter(|n| n.is_finite())
}

fn valid_color(color: &str) -> bool {
    color.len() == 7 && crate::engine::theme::parse_color(color).is_some()
}

impl StyleRule {
    /// 合法性：属性名非空且不带首尾空白，操作数与算子对得上，要改的样式至少一项、色值都是 `#rrggbb`。
    pub fn valid(&self) -> bool {
        if self.field.trim().is_empty()
            || self.field.trim() != self.field
            || self.field.len() > 256
            || self.field.chars().any(char::is_control)
            || self.value.len() > 4096
        {
            return false;
        }
        if self.op == RuleOperator::Scale {
            let Some(scale) = &self.scale else {
                return false;
            };
            let span = scale.max - scale.min;
            return scale.min.is_finite()
                && scale.max.is_finite()
                && span.is_finite()
                && scale.colors.len() >= 2
                && scale.colors.len() <= MAX_SCALE_COLORS
                && scale.colors.iter().all(|color| valid_color(color));
        }
        if self.scale.is_some() {
            return false;
        }
        // 相等 / 不相等两边是数就按数比，否则按文字比，操作数不限；大小比较两边都得是数
        let operand_ok = match self.op {
            RuleOperator::Empty
            | RuleOperator::NotEmpty
            | RuleOperator::Equals
            | RuleOperator::NotEquals => true,
            RuleOperator::Contains => !self.value.trim().is_empty(),
            _ => parse_number(&self.value).is_some(),
        };
        operand_ok
            && !self.style.is_empty()
            && [&self.style.fill, &self.style.line, &self.style.text]
                .into_iter()
                .flatten()
                .all(|color| valid_color(color))
    }

    /// 对属性的原始值求值；图形没有这个属性传 `None`（按空值算）。
    pub fn matches(&self, value: Option<&str>) -> bool {
        let text = value.unwrap_or_default().trim();
        match self.op {
            RuleOperator::Empty => text.is_empty(),
            RuleOperator::NotEmpty => !text.is_empty(),
            RuleOperator::Contains => {
                let needle = self.value.trim();
                !needle.is_empty() && text.to_lowercase().contains(&needle.to_lowercase())
            }
            RuleOperator::Scale => parse_number(text).is_some(),
            RuleOperator::Equals | RuleOperator::NotEquals => {
                let equal = match (parse_number(text), parse_number(&self.value)) {
                    (Some(a), Some(b)) => a == b,
                    _ => text.to_lowercase() == self.value.trim().to_lowercase(),
                };
                equal == (self.op == RuleOperator::Equals)
            }
            RuleOperator::Less
            | RuleOperator::LessEqual
            | RuleOperator::Greater
            | RuleOperator::GreaterEqual => match (parse_number(text), parse_number(&self.value)) {
                (Some(a), Some(b)) => match self.op {
                    RuleOperator::Less => a < b,
                    RuleOperator::LessEqual => a <= b,
                    RuleOperator::Greater => a > b,
                    _ => a >= b,
                },
                _ => false,
            },
        }
    }
}

/// 界面写进来之前过一遍：条数、每条是否合法；不合法报 `invalid_input`，整份不改。
pub fn validate(rules: &[StyleRule]) -> AppResult<()> {
    let invalid = || AppError::InvalidInput("样式规则的属性、条件或颜色无效".into());
    if rules.len() > MAX_RULES || rules.iter().any(|rule| !rule.valid()) {
        return Err(invalid());
    }
    Ok(())
}

/// 页面规则落到一个图形上的结果：为 `None` 的方面没有规则管，照元素自己的样式画。
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Ruled {
    pub fill: Option<Fill>,
    /// 换过颜色的整份线条（宽度、线型等照元素自己的）。
    pub stroke: Option<Stroke>,
    pub text_color: Option<String>,
    pub bold: Option<bool>,
}

/// 求页面的规则落到 `shape` 上的样式（见模块说明）。没有规则、或样式被保护时全为 `None`。
pub fn apply(rules: &[StyleRule], shape: &ShapeElement) -> Ruled {
    let mut ruled = Ruled::default();
    if rules.is_empty() || shape.base.protects(ProtectionAspect::Style) {
        return ruled;
    }
    for rule in rules.iter().take(MAX_RULES) {
        if !rule.valid() {
            continue;
        }
        let value = shape
            .base
            .properties
            .as_ref()
            .and_then(|fields| {
                fields
                    .iter()
                    .find(|field| field.name.eq_ignore_ascii_case(&rule.field))
            })
            .map(|field| field.value.as_str());
        if !rule.matches(value) {
            continue;
        }
        if let Some(scale) = &rule.scale {
            // `Scale` 命中就保证属性是数
            let color = scale.color_at(value.and_then(parse_number).unwrap_or_default());
            match scale.target {
                RuleTarget::Fill => {
                    ruled.fill.get_or_insert_with(|| solid(&color, shape));
                }
                RuleTarget::Line => {
                    ruled.stroke.get_or_insert_with(|| recolored(&color, shape));
                }
                RuleTarget::Text => {
                    ruled.text_color.get_or_insert(color);
                }
            }
            continue;
        }
        let style = &rule.style;
        if let Some(color) = &style.fill {
            ruled.fill.get_or_insert_with(|| solid(color, shape));
        }
        if let Some(color) = &style.line {
            ruled.stroke.get_or_insert_with(|| recolored(color, shape));
        }
        if let Some(color) = &style.text {
            ruled.text_color.get_or_insert_with(|| color.clone());
        }
        if let Some(bold) = style.bold {
            ruled.bold.get_or_insert(bold);
        }
    }
    ruled
}

/// 规则的纯色填充：透明度照元素自己的（半透明的图形换了颜色还是半透明）。
fn solid(color: &str, shape: &ShapeElement) -> Fill {
    let mut fill = Fill::solid(color);
    fill.opacity = shape.style.fill.opacity;
    fill
}

fn recolored(color: &str, shape: &ShapeElement) -> Stroke {
    Stroke {
        color: color.to_string(),
        ..shape.style.stroke.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::ShapeKind;
    use crate::engine::protection::Protection;
    use crate::engine::shape_data::{NumberFormat, PropertyType, ShapeProperty};

    fn rule(field: &str, op: RuleOperator, value: &str) -> StyleRule {
        StyleRule {
            field: field.into(),
            op,
            value: value.into(),
            style: RuleStyle {
                fill: Some("#ff0000".into()),
                ..RuleStyle::default()
            },
            scale: None,
        }
    }

    fn property(name: &str, value: &str) -> ShapeProperty {
        ShapeProperty {
            name: name.into(),
            kind: PropertyType::Text,
            value: value.into(),
            prompt: String::new(),
            choices: Vec::new(),
            format: NumberFormat::Decimal,
            decimals: 0,
            grouping: false,
            unit: String::new(),
            uppercase: None,
        }
    }

    fn shape_with(fields: Vec<ShapeProperty>) -> ShapeElement {
        let mut shape = ShapeElement::new(0.0, 0.0, 100.0, 50.0, ShapeKind::Rectangle);
        shape.base.properties = Some(fields);
        shape
    }

    #[test]
    fn operators_compare_numbers_when_both_sides_are_numbers() {
        let at_least = rule("load", RuleOperator::Greater, "9");
        assert!(at_least.matches(Some("10")) && at_least.matches(Some(" 10.5 ")));
        assert!(!at_least.matches(Some("9")) && !at_least.matches(Some("abc")));
        // 有一边不是数：大小比较不成立，相等按文字比（忽略大小写与首尾空白）
        assert!(!rule("load", RuleOperator::GreaterEqual, "abc").matches(Some("abc")));
        assert!(rule("state", RuleOperator::Equals, " Done ").matches(Some("done")));
        assert!(rule("n", RuleOperator::Equals, "1.0").matches(Some("1")));
        assert!(rule("n", RuleOperator::Equals, "1.0").matches(Some("1.00")));
        assert!(!rule("state", RuleOperator::NotEquals, "done").matches(Some("DONE")));
        assert!(rule("state", RuleOperator::NotEquals, "done").matches(Some("doing")));
        assert!(rule("n", RuleOperator::Less, "5").matches(Some("4.9")));
        assert!(rule("n", RuleOperator::LessEqual, "5").matches(Some("5")));
        assert!(!rule("n", RuleOperator::Less, "5").matches(Some("5")));
    }

    #[test]
    fn missing_properties_count_as_empty() {
        let empty = rule("note", RuleOperator::Empty, "");
        let not_empty = rule("note", RuleOperator::NotEmpty, "");
        assert!(empty.matches(None) && empty.matches(Some("  ")));
        assert!(!empty.matches(Some("x")));
        assert!(not_empty.matches(Some("x")) && !not_empty.matches(None));
        // 缺少属性按空值算：`!= done` 也命中没有这个属性的图形
        assert!(rule("state", RuleOperator::NotEquals, "done").matches(None));
        let contains = rule("note", RuleOperator::Contains, "URGENT");
        assert!(contains.matches(Some("very urgent today")) && !contains.matches(Some("later")));
        assert!(!contains.matches(None));
    }

    #[test]
    fn numbers_must_be_finite_decimals() {
        assert_eq!(parse_number(" 12.5 "), Some(12.5));
        assert_eq!(parse_number("1e3"), Some(1000.0));
        assert_eq!(parse_number("-.5"), Some(-0.5));
        assert!(parse_number("inf").is_none());
        assert!(parse_number("NaN").is_none());
        assert!(parse_number("1e400").is_none());
        assert!(parse_number("0x10").is_none());
        assert!(parse_number("12px").is_none());
    }

    #[test]
    fn validity_checks_operand_style_and_scale() {
        assert!(rule("load", RuleOperator::Greater, "9").valid());
        assert!(!rule("load", RuleOperator::Greater, "nine").valid());
        assert!(!rule(" load", RuleOperator::Equals, "x").valid());
        assert!(!rule("", RuleOperator::Equals, "x").valid());
        assert!(!rule("load", RuleOperator::Contains, "   ").valid());
        // 没有要改的样式
        let bare = StyleRule {
            field: "load".into(),
            op: RuleOperator::Equals,
            value: "1".into(),
            style: RuleStyle::default(),
            scale: None,
        };
        assert!(!bare.valid());
        let mut bad_color = rule("load", RuleOperator::Equals, "1");
        bad_color.style.fill = Some("#ff00".into());
        assert!(!bad_color.valid());
        bad_color.style.fill = Some("#ffffffff".into());
        assert!(!bad_color.valid());
        // 色带：两档以上、十档以内，颜色合法
        let scale = |colors: &[&str]| StyleRule {
            field: "load".into(),
            op: RuleOperator::Scale,
            value: String::new(),
            style: RuleStyle::default(),
            scale: Some(ColorScale {
                min: 0.0,
                max: 100.0,
                colors: colors.iter().map(|c| c.to_string()).collect(),
                target: RuleTarget::Fill,
            }),
        };
        assert!(scale(&["#000000", "#ffffff"]).valid());
        assert!(!scale(&["#000000"]).valid());
        assert!(!scale(&["#000000", "white"]).valid());
        let mut many = scale(&["#000000"; 11]);
        many.scale
            .as_mut()
            .unwrap()
            .colors
            .truncate(MAX_SCALE_COLORS + 1);
        assert!(!many.valid());
        let mut no_scale = scale(&["#000000", "#ffffff"]);
        no_scale.scale = None;
        assert!(!no_scale.valid());
    }

    #[test]
    fn scale_maps_numbers_onto_the_color_ramp() {
        let ramp = ColorScale {
            min: 0.0,
            max: 100.0,
            colors: vec!["#000000".into(), "#ff0000".into(), "#00ff00".into()],
            target: RuleTarget::Fill,
        };
        // 三档两段：前半段黑到红，后半段红到绿；两端之外取端点
        assert_eq!(ramp.color_at(-5.0), "#000000");
        assert_eq!(ramp.color_at(0.0), "#000000");
        assert_eq!(ramp.color_at(25.0), "#800000");
        assert_eq!(ramp.color_at(50.0), "#ff0000");
        assert_eq!(ramp.color_at(75.0), "#808000");
        assert_eq!(ramp.color_at(100.0), "#00ff00");
        assert_eq!(ramp.color_at(150.0), "#00ff00");
        let flat = ColorScale {
            max: 0.0,
            ..ramp.clone()
        };
        assert_eq!(flat.color_at(42.0), "#000000");
    }

    #[test]
    fn first_matching_rule_wins_per_aspect() {
        let mut shape = shape_with(vec![property("State", "done"), property("load", "80")]);
        let mut first = rule("state", RuleOperator::Equals, "done");
        first.style = RuleStyle {
            fill: Some("#111111".into()),
            line: Some("#222222".into()),
            bold: Some(true),
            ..RuleStyle::default()
        };
        let mut second = rule("load", RuleOperator::Greater, "50");
        second.style = RuleStyle {
            fill: Some("#333333".into()), // 填充已经被第一条定了
            line: Some("#444444".into()),
            text: Some("#555555".into()), // 第一条没管文字色，由它补上
            bold: None,
        };
        let missed = rule("state", RuleOperator::Equals, "doing");
        let ruled = apply(&[first.clone(), second.clone(), missed.clone()], &shape);
        assert_eq!(
            ruled.fill.as_ref().and_then(|f| f.color.clone()),
            Some("#111111".into())
        );
        assert_eq!(
            ruled.stroke.as_ref().map(|s| s.color.clone()),
            Some("#222222".into())
        );
        assert_eq!(ruled.text_color.as_deref(), Some("#555555"));
        assert_eq!(ruled.bold, Some(true));
        // 透明度照元素自己的；线条的宽度照元素自己的
        shape.style.fill.opacity = 0.5;
        shape.style.stroke.width = 3.0;
        let ruled = apply(&[first.clone()], &shape);
        assert_eq!(ruled.fill.as_ref().map(|f| f.opacity), Some(0.5));
        assert_eq!(
            ruled.stroke.as_ref().map(|s| (s.width, s.color.clone())),
            Some((3.0, "#222222".into()))
        );
        // 一条都不命中：全不管
        assert_eq!(apply(&[missed], &shape), Ruled::default());
        // 没有规则：不分配
        assert_eq!(apply(&[], &shape), Ruled::default());
    }

    #[test]
    fn a_scale_rule_paints_its_target_from_the_property_number() {
        let shape = shape_with(vec![property("load", "75")]);
        let ramp = |target: RuleTarget| StyleRule {
            field: "load".into(),
            op: RuleOperator::Scale,
            value: String::new(),
            style: RuleStyle::default(),
            scale: Some(ColorScale {
                min: 0.0,
                max: 100.0,
                colors: vec!["#ffffff".into(), "#000000".into()],
                target,
            }),
        };
        // 75%：白到黑的四分之三处 → 0x40
        let fill = apply(&[ramp(RuleTarget::Fill)], &shape).fill.unwrap();
        assert_eq!(fill.color.as_deref(), Some("#404040"));
        assert_eq!(
            apply(&[ramp(RuleTarget::Line)], &shape)
                .stroke
                .map(|s| s.color.clone()),
            Some("#404040".into())
        );
        assert_eq!(
            apply(&[ramp(RuleTarget::Text)], &shape).text_color,
            Some("#404040".into())
        );
        // 属性不是数：色带不命中
        assert_eq!(
            apply(
                &[ramp(RuleTarget::Fill)],
                &shape_with(vec![property("load", "high")])
            ),
            Ruled::default()
        );
    }

    #[test]
    fn invalid_rules_and_protected_shapes_are_left_alone() {
        let shape = shape_with(vec![property("state", "done")]);
        let mut invalid = rule("state", RuleOperator::Equals, "done");
        invalid.style.fill = Some("red".into());
        assert_eq!(apply(&[invalid], &shape), Ruled::default());
        // 样式被保护（含锁定）：规则不碰它
        let mut protected = shape.clone();
        protected.base.protection = Protection {
            style: true,
            ..Protection::default()
        };
        assert!(protected.base.protects(ProtectionAspect::Style));
        assert_eq!(
            apply(&[rule("state", RuleOperator::Equals, "done")], &protected),
            Ruled::default()
        );
        // 超出上限的规则不参与
        let rules: Vec<StyleRule> = (0..MAX_RULES + 1)
            .map(|i| {
                let mut r = rule("state", RuleOperator::Equals, &format!("v{i}"));
                r.style.fill = Some("#010101".into());
                r
            })
            .collect();
        assert_eq!(apply(&rules, &shape), Ruled::default());
        let mut last = rules.last().unwrap().clone();
        last.value = "done".into();
        let mut within: Vec<StyleRule> = rules.clone();
        within.truncate(MAX_RULES - 1);
        within.push(last.clone());
        assert!(apply(&within, &shape).fill.is_some());
    }

    #[test]
    fn validate_rejects_invalid_lists() {
        assert!(validate(&[]).is_ok());
        assert!(validate(&[rule("a", RuleOperator::Equals, "b")]).is_ok());
        // 「等于空」合法（等价于 empty）；大小比较的操作数必须是数
        assert!(validate(&[rule("a", RuleOperator::Equals, "")]).is_ok());
        assert!(validate(&[rule("a", RuleOperator::Greater, "many")]).is_err());
        let too_many: Vec<StyleRule> = (0..=MAX_RULES)
            .map(|i| {
                let mut r = rule("a", RuleOperator::NotEmpty, "");
                r.field = format!("f{i}");
                r
            })
            .collect();
        assert!(validate(&too_many).is_err());
        assert!(validate(&too_many[..MAX_RULES]).is_ok());
    }
}
