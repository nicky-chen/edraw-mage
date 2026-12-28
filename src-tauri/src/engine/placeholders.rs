//! 文字占位符 `%name%`：只在渲染（显示）时展开——模型里的原文不动，编辑框、查找替换、
//! 拼写与 AI 看到的都是原文。`%%` 是字面的百分号；不认识的占位符原样保留。
//!
//! 名字解析的顺序：内置量（id、宽高、长度）→ 页面 / 文档量（页码、页名、标题、日期时间，
//! 由 [`TextEnv`] 给，`bare()` 的场合原样保留）→ 元素自己的属性（数值按属性的显示格式）→
//! 沿 `container_id` 上溯祖先的属性（容器 / 大底板的属性也能引用）。

use crate::engine::model::{ElementBase, Page};
use crate::engine::shape_data::{NumberFormat, PropertyType, ShapeProperty};

/// 页面 / 文档级的占位符环境。元素级的量（id、宽高、属性）不需要它。
#[derive(Debug, Clone, Default)]
pub struct TextEnv<'a> {
    /// 页码（从 1 起）。`None` 时 `%page%` 原样保留。
    pub page: Option<u32>,
    /// 总页数。0 时 `%pagecount%` 原样保留。
    pub page_count: u32,
    pub page_name: Option<&'a str>,
    /// 文档标题自持一份：环境不再借用构建处的上下文。
    pub title: Option<String>,
    /// （年, 月, 日, 星期, 时, 分），与页面字段 `format_date` 的顺序一致；
    /// `None` 时 `%today%` / `%time%` 原样保留。
    pub date: Option<[i32; 6]>,
    /// 所在连接线的路线长度（pt）。`None` 时 `%length%` 原样保留。
    pub length: Option<f64>,
}

impl<'a> TextEnv<'a> {
    /// 元素级占位符的空环境：页面 / 文档 / 日期 / 长度都原样保留。
    pub fn bare() -> Self {
        Self::default()
    }

    /// 换一份带连接线长度的环境（其余照抄）。
    pub(crate) fn with_length(&self, length: f64) -> Self {
        Self {
            length: Some(length),
            ..self.clone()
        }
    }

    /// 从页面字段的上下文构建：页码、页数、文档标题与日期时间取自它。
    /// 渲染链与导出的调用方用它；`context.now` 每次构建都取当下时刻——同一帧内构建一次、复用。
    pub fn of<'p>(
        page: &'p Page,
        context: &crate::engine::page_fields::FieldContext,
    ) -> TextEnv<'p> {
        TextEnv {
            page: Some(context.index as u32 + 1),
            page_count: context.count as u32,
            page_name: Some(&page.name),
            title: Some(context.title.clone()),
            date: Some(crate::engine::decoration::local_parts(context.now)),
            length: None,
        }
    }
}

/// 有认识的占位符时返回展开后的文本；没有（或全是未认识的）返回 `None`，调用方用原文。
pub fn expand(content: &str, base: &ElementBase, page: &Page, env: &TextEnv) -> Option<String> {
    if !content.contains('%') {
        return None;
    }
    let mut out = None;
    let mut rest = content;
    while let Some(start) = rest.find('%') {
        let after = &rest[start + 1..];
        let Some(name_end) = after.find('%') else {
            // 没有配对的 %：后面的都当字面文本
            break;
        };
        let name = &after[..name_end];
        if name.is_empty() {
            // %% 转义成字面的 %
            let grown = out.get_or_insert_with(|| String::with_capacity(content.len()));
            grown.push_str(&rest[..start]);
            grown.push('%');
            rest = &after[1..];
            continue;
        }
        // 名字只认字母数字（含中文）、下划线与连字符；带空白的当未认识、原样保留
        let plain = name
            .chars()
            .all(|c| c.is_alphanumeric() || c == '_' || c == '-');
        let value = if plain {
            builtin(name, base, env).or_else(|| property_value(base, page, name))
        } else {
            None
        };
        match value {
            Some(value) => {
                let grown = out.get_or_insert_with(|| String::with_capacity(content.len()));
                grown.push_str(&rest[..start]);
                grown.push_str(&value);
                rest = &after[name_end + 1..];
            }
            // 未认识：保留这个 %，名字下一次循环再扫（末尾那个 % 也许配对成下一个名字）
            None => {
                let grown = out.get_or_insert_with(|| String::with_capacity(content.len()));
                grown.push_str(&rest[..start + 1]);
                rest = &rest[start + 1..];
            }
        }
    }
    out.map(|mut out| {
        out.push_str(rest);
        out
    })
}

/// 内置量：宽高可带 `_mm` / `_cm` / `_in` 后缀（默认 pt，一位小数）。
fn builtin(name: &str, base: &ElementBase, env: &TextEnv) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    let width = |scale: f64| Some(format!("{:.1}", base.width * scale));
    let height = |scale: f64| Some(format!("{:.1}", base.height * scale));
    match lower.as_str() {
        "id" => Some(base.id.clone()),
        "width" => width(1.0),
        "width_mm" => width(25.4 / 72.0),
        "width_cm" => width(2.54 / 72.0),
        "width_in" => width(1.0 / 72.0),
        "height" => height(1.0),
        "height_mm" => height(25.4 / 72.0),
        "height_cm" => height(2.54 / 72.0),
        "height_in" => height(1.0 / 72.0),
        "length" => env.length.map(|v| format!("{v:.1}")),
        "page" => env.page.map(|v| v.to_string()),
        "pagecount" => (env.page_count > 0).then(|| env.page_count.to_string()),
        "pagename" => env.page_name.map(str::to_string),
        "title" => env.title.clone(),
        "today" => env
            .date
            .map(|d| format!("{:04}-{:02}-{:02}", d[0], d[1], d[2])),
        "time" => env.date.map(|d| format!("{:02}:{:02}", d[4], d[5])),
        _ => None,
    }
}

/// 按名字查属性的显示值：先自己，再沿 `container_id` 上溯祖先（容器 / 大底板的属性也能引用）。
fn property_value(base: &ElementBase, page: &Page, name: &str) -> Option<String> {
    let mut visited: Vec<&str> = Vec::new();
    let mut current = base;
    loop {
        let field = current.properties.as_ref().and_then(|fields| {
            fields
                .iter()
                .find(|field| field.name.eq_ignore_ascii_case(name))
        });
        if let Some(field) = field {
            return Some(display_value(field));
        }
        // 防环：链上出现过的祖先不再走第二遍
        let parent = current.container_id.as_deref()?;
        if visited.contains(&parent) || visited.len() > 64 {
            return None;
        }
        visited.push(parent);
        current = page
            .elements
            .iter()
            .map(|element| element.base())
            .find(|element| element.id == parent)?;
    }
}

/// 属性的显示值：语义与前端 `lib/shapeData.ts` 的 `propertyValue` 一致——
/// 数值按格式（货币 / 百分比 / 科学计数）与千分位、小数位；日期换成空格分隔；大小写照 `uppercase`。
fn display_value(field: &ShapeProperty) -> String {
    match field.kind {
        PropertyType::Text => match field.uppercase {
            Some(true) => field.value.to_uppercase(),
            Some(false) => field.value.to_lowercase(),
            None => field.value.clone(),
        },
        // 布尔的本地化文案（「是 / 否」）只在界面层；占位符展开用的是原值
        PropertyType::Boolean | PropertyType::List | PropertyType::Color => field.value.clone(),
        PropertyType::DateTime => field.value.replace('T', " "),
        PropertyType::Number | PropertyType::Duration => {
            let Ok(value) = field.value.parse::<f64>() else {
                return field.value.clone();
            };
            // 与前端一致：解析不出有限数的数值显示为空
            if !value.is_finite() {
                return String::new();
            }
            match field.format {
                NumberFormat::Currency => {
                    let unit = if field.unit.is_empty() {
                        "¥"
                    } else {
                        field.unit.as_str()
                    };
                    format!(
                        "{unit}{}",
                        grouped(value, field.decimals.min(6) as usize, field.grouping)
                    )
                }
                NumberFormat::Percent => {
                    format!(
                        "{}%",
                        grouped(
                            value * 100.0,
                            field.decimals.min(6) as usize,
                            field.grouping
                        )
                    )
                }
                NumberFormat::Scientific => format!("{value:e}"),
                NumberFormat::Decimal => {
                    let decimals = field.decimals.min(6) as usize;
                    let number = grouped(value, decimals, field.grouping);
                    if field.unit.is_empty() {
                        number
                    } else {
                        format!("{number} {}", field.unit)
                    }
                }
            }
        }
    }
}

/// 千分位的定点数：整数部分每三位一个逗号，小数部分固定 `decimals` 位。
fn grouped(value: f64, decimals: usize, grouping: bool) -> String {
    let text = format!("{value:.decimals$}");
    if !grouping {
        return text;
    }
    let (sign, digits) = match text.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", text.as_str()),
    };
    let (whole, fraction) = match digits.split_once('.') {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (digits, None),
    };
    let mut spaced = String::with_capacity(text.len() + whole.len() / 3);
    for (index, digit) in whole.chars().enumerate() {
        if index > 0 && (whole.len() - index) % 3 == 0 {
            spaced.push(',');
        }
        spaced.push(digit);
    }
    match fraction {
        Some(fraction) => format!("{sign}{spaced}.{fraction}"),
        None => format!("{sign}{spaced}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Element, PageSize, ShapeElement, ShapeKind};

    fn base(id: &str) -> ElementBase {
        let mut base = ElementBase::new(0.0, 0.0, 72.0, 144.0);
        base.id = id.to_string();
        base
    }

    fn page() -> Page {
        Page::new("页面-1", PageSize::A4_LANDSCAPE)
    }

    #[test]
    fn text_without_percent_signs_is_left_alone() {
        assert_eq!(
            expand("普通文字", &base("a"), &page(), &TextEnv::bare()),
            None
        );
    }

    #[test]
    fn unknown_placeholders_and_escapes_are_kept() {
        let base = base("a");
        let page = page();
        // 不认识的保留；%% 转义；未配对的 % 是字面文本
        assert_eq!(
            expand("%foo% 与 100%% 与 50%", &base, &page, &TextEnv::bare()).as_deref(),
            Some("%foo% 与 100% 与 50%")
        );
    }

    #[test]
    fn element_values_expand_with_units() {
        let base = base("k-1");
        let page = page();
        let env = TextEnv::bare();
        assert_eq!(expand("%id%", &base, &page, &env).as_deref(), Some("k-1"));
        assert_eq!(
            expand("%width%", &base, &page, &env).as_deref(),
            Some("72.0")
        );
        assert_eq!(
            expand("%width_mm%", &base, &page, &env).as_deref(),
            Some("25.4")
        );
        assert_eq!(
            expand("%height_in%", &base, &page, &env).as_deref(),
            Some("2.0")
        );
    }

    #[test]
    fn page_values_need_the_environment() {
        let base = base("a");
        let page = page();
        // bare：页面量原样保留
        assert_eq!(
            expand(
                "%page% / %pagecount% / %title%",
                &base,
                &page,
                &TextEnv::bare()
            )
            .as_deref(),
            Some("%page% / %pagecount% / %title%")
        );
        let env = TextEnv {
            page: Some(3),
            page_count: 7,
            page_name: Some("流程"),
            title: Some("订单".to_string()),
            date: Some([2026, 12, 28, 1, 14, 30]),
            length: None,
        };
        assert_eq!(
            expand(
                "第 %page% 页，共 %pagecount% 页，%pagename% / %title% / %today% %time%",
                &base,
                &page,
                &env
            )
            .as_deref(),
            Some("第 3 页，共 7 页，流程 / 订单 / 2026-12-28 14:30")
        );
    }

    #[test]
    fn properties_expand_by_display_format_and_climb_the_container_chain() {
        let mut inner = base("inner");
        inner.container_id = Some("outer".to_string());
        let mut outer = base("outer");
        outer.properties = Some(vec![
            ShapeProperty {
                name: "项目".to_string(),
                kind: PropertyType::Number,
                value: "1234567.89".to_string(),
                prompt: String::new(),
                choices: Vec::new(),
                format: NumberFormat::Decimal,
                decimals: 2,
                grouping: true,
                unit: String::new(),
                uppercase: None,
            },
            ShapeProperty {
                name: "Cost".to_string(),
                kind: PropertyType::Number,
                value: "88.5".to_string(),
                prompt: String::new(),
                choices: Vec::new(),
                format: NumberFormat::Currency,
                decimals: 1,
                grouping: false,
                unit: String::new(),
                uppercase: None,
            },
        ]);
        let mut page = page();
        page.elements.push(Element::Shape(ShapeElement {
            base: outer,
            ..ShapeElement::new(0.0, 0.0, 100.0, 100.0, ShapeKind::Rectangle)
        }));
        // 名字大小写不敏感；千分位与两位小数照属性的格式；自己的属性优先于祖先
        assert_eq!(
            expand("%项目%", &inner, &page, &TextEnv::bare()).as_deref(),
            Some("1,234,567.89")
        );
        assert_eq!(
            expand("%cost%", &inner, &page, &TextEnv::bare()).as_deref(),
            Some("¥88.5")
        );
        // 自己没有的属性沿 container_id 上溯到外框
        assert_eq!(
            expand("%Cost%", &inner, &page, &TextEnv::bare()).as_deref(),
            Some("¥88.5")
        );
    }

    #[test]
    fn length_placeholder_needs_the_environment() {
        let base = base("a");
        let page = page();
        assert_eq!(
            expand("%length%", &base, &page, &TextEnv::bare()).as_deref(),
            Some("%length%")
        );
        let env = TextEnv::bare().with_length(135.0);
        assert_eq!(
            expand("%length%", &base, &page, &env).as_deref(),
            Some("135.0")
        );
    }
}
