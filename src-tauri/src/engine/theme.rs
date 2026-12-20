//! 主题：一组配色（填充序列、线条色、文字色、连接线色、主题颜色）。套用时给整页元素重新上色，
//! 几何与文字内容不动：形状的填充按它在页面里的先后轮换取色，原本没有填充的形状保持
//! 无填充；描边、文字、连接线各用主题的对应颜色。
//!
//! 颜色的公共工具也在这里：色值解析 / 校验（[`parse_color`]）与亮暗变体（[`tint_shade`]）——
//! 文档里的颜色一律是 `#rrggbb`（或带透明通道的 `#aarrggbb`），由界面下发的色值在命令层校验。

use serde::Serialize;
use ts_rs::TS;

use super::dto::{QuickStyle, QuickStyleCatalog};
use super::model::{Arrowhead, DashStyle, Element, Fill, FillKind, Page, Stroke};
use super::ops::ChangeSet;
use crate::error::{AppError, AppResult};

/// 主题颜色里每个基准色带的亮暗变体：向白 60%、向白 30%、原色、向黑 30%、向黑 45%。
pub const THEME_COLOR_VARIANTS: [f64; 5] = [0.6, 0.3, 0.0, -0.3, -0.45];

/// 给界面用的主题摘要：标识与配色（画色板预览）。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ThemeSummary.ts")]
pub struct ThemeSummary {
    pub id: String,
    pub fills: Vec<String>,
    pub line: String,
    pub text: String,
    pub connector: String,
    /// 色板「主题颜色」区的颜色：按基准色分组、每组 5 个（亮 60% / 亮 30% / 原色 / 暗 30% / 暗 45%），
    /// 第一个基准色是主题主色。组数 = `colors.len() / 5`。
    pub colors: Vec<String>,
}

/// 一个内置主题。名称不在数据里：界面按 `id` 走 i18n。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Theme {
    pub id: &'static str,
    /// 形状填充的取色序列（浅 → 深，按形状先后轮换）。
    pub fills: &'static [&'static str],
    pub line: &'static str,
    pub text: &'static str,
    pub connector: &'static str,
    /// 主题颜色的基准色（第一个是主色）；每个带亮暗变体，见 [`theme_colors`]。
    /// 也是快速样式的取色来源。
    pub accents: &'static [&'static str],
}

/// 内置主题。第一项是默认配色（与 `ShapeStyle::default` 一致）。
pub const THEMES: &[Theme] = &[
    Theme {
        id: "default",
        fills: &["#ffffff"],
        line: "#191919",
        text: "#191919",
        connector: "#191919",
        accents: &[
            "#017fff", "#4892ff", "#1abc9c", "#2ecc71", "#f5a623", "#e74c3c", "#9b59b6", "#515a6e",
        ],
    },
    Theme {
        id: "business",
        fills: &["#e8f1fd", "#d9ecff", "#8fc7ff", "#4892ff", "#0b5ed7"],
        line: "#0b5ed7",
        text: "#1f2d3d",
        connector: "#4892ff",
        accents: &[
            "#0b5ed7", "#4892ff", "#1f2d3d", "#27ae60", "#f39c12", "#c0392b",
        ],
    },
    Theme {
        id: "fresh",
        fills: &["#f2fbf4", "#e3f6e8", "#a8e6b8", "#4cc27a", "#2a9d5c"],
        line: "#2a9d5c",
        text: "#1f3b2a",
        connector: "#4cc27a",
        accents: &[
            "#2a9d5c", "#4cc27a", "#1f3b2a", "#0b5ed7", "#f39c12", "#c0392b",
        ],
    },
    Theme {
        id: "warm",
        fills: &["#fff8ef", "#fff0dd", "#ffd1a8", "#ff9f55", "#e67e22"],
        line: "#d35400",
        text: "#4a2b12",
        connector: "#ff9f55",
        accents: &[
            "#e67e22", "#ff9f55", "#d35400", "#4a2b12", "#2a9d5c", "#0b5ed7",
        ],
    },
    Theme {
        id: "violet",
        fills: &["#f8f4fd", "#efe7fb", "#d3bdf3", "#a97ae0", "#7d4fbf"],
        line: "#6c3fb5",
        text: "#2e1f45",
        connector: "#a97ae0",
        accents: &[
            "#7d4fbf", "#a97ae0", "#6c3fb5", "#2e1f45", "#e74c8e", "#2a9d5c",
        ],
    },
    Theme {
        id: "sunset",
        fills: &["#fef3f1", "#fde8e4", "#f9b7ae", "#ef7a6b", "#c0392b"],
        line: "#a93226",
        text: "#3d1a15",
        connector: "#ef7a6b",
        accents: &[
            "#c0392b", "#ef7a6b", "#a93226", "#3d1a15", "#f39c12", "#2a9d5c",
        ],
    },
    Theme {
        id: "grayscale",
        fills: &["#fafafa", "#f4f4f4", "#dcdcdc", "#a6a6a6", "#6e6e6e"],
        line: "#444444",
        text: "#222222",
        connector: "#8c8c8c",
        accents: &[
            "#515a6e", "#6e6e6e", "#a6a6a6", "#222222", "#8c8c8c", "#dcdcdc",
        ],
    },
    Theme {
        id: "night",
        fills: &["#262e38", "#2b3440", "#34495e", "#3f5870", "#4a6785"],
        line: "#c9d4e0",
        text: "#f2f6fa",
        connector: "#9fb3c8",
        accents: &[
            "#4a6785", "#3f5870", "#9fb3c8", "#6f9bb8", "#c9855e", "#262e38",
        ],
    },
];

/// 按 id 找内置主题。
pub fn find(id: &str) -> Option<&'static Theme> {
    THEMES.iter().find(|theme| theme.id == id)
}

/// 主题颜色：每个基准色一组，组内按 [`THEME_COLOR_VARIANTS`] 由亮到暗。
pub fn theme_colors(theme: &Theme) -> Vec<String> {
    theme
        .accents
        .iter()
        .flat_map(|base| {
            THEME_COLOR_VARIANTS
                .iter()
                .map(|amount| tint_shade(base, *amount).expect("主题里的基准色都是合法色值"))
        })
        .collect()
}

/// 全部内置主题的摘要（顺序即界面上的展示顺序）。
pub fn catalog() -> Vec<ThemeSummary> {
    THEMES
        .iter()
        .map(|theme| ThemeSummary {
            id: theme.id.to_string(),
            fills: theme.fills.iter().map(|color| color.to_string()).collect(),
            line: theme.line.to_string(),
            text: theme.text.to_string(),
            connector: theme.connector.to_string(),
            colors: theme_colors(theme),
        })
        .collect()
}

/// 解析十六进制颜色：`#rrggbb` 或 `#aarrggbb`（不分大小写）。其余写法一律不认。
/// 返回 (r, g, b, a)，都是 0–255；没写透明通道时 a = 255。
pub fn parse_color(color: &str) -> Option<(u8, u8, u8, u8)> {
    let hex = color.strip_prefix('#')?;
    let byte = |at: usize| u8::from_str_radix(hex.get(at..at + 2)?, 16).ok();
    match hex.len() {
        6 => Some((byte(0)?, byte(2)?, byte(4)?, 255)),
        8 => Some((byte(2)?, byte(4)?, byte(6)?, byte(0)?)),
        _ => None,
    }
}

/// 校验界面下发的色值：合法就原样放行，不合法报 `invalid_input`。`what` 写进错误消息（「填充颜色」…）。
pub fn validate_color<'a>(color: &'a str, what: &str) -> AppResult<&'a str> {
    if parse_color(color).is_some() {
        Ok(color)
    } else {
        Err(AppError::InvalidInput(format!(
            "{what}不是合法的颜色（需写成 #rrggbb）"
        )))
    }
}

/// 亮暗变体：`amount` 为正时向白插值（变亮），为负时向黑插值（变暗），绝对值 0–1；
/// 0 就是原色。结果写成小写 `#rrggbb`（不带透明通道）。色值不合法返回 `None`。
pub fn tint_shade(color: &str, amount: f64) -> Option<String> {
    let (r, g, b, _) = parse_color(color)?;
    let mix = |channel: u8| -> u8 {
        let target = if amount >= 0.0 { 255.0 } else { 0.0 };
        let mixed = channel as f64 + (target - channel as f64) * amount.abs().clamp(0.0, 1.0);
        mixed.round().clamp(0.0, 255.0) as u8
    };
    Some(format!("#{:02x}{:02x}{:02x}", mix(r), mix(g), mix(b)))
}

/// 给整页套用主题，返回变更集（没有任何变化时为空变更）。
///
/// 保护清单里锁了「主题」的元素不重新着色（照原样留在变更集里，撤销时不受影响），也不占形状的
/// 取色序号——其余形状的取色顺序与它不在时一样。
pub fn apply(page: &Page, theme: &Theme) -> ChangeSet {
    let mut shape_index = 0usize;
    let updated: Vec<Element> = page
        .elements
        .iter()
        .map(|element| {
            let mut element = element.clone();
            if element.base().protection.theme {
                return element;
            }
            match &mut element {
                super::model::Element::Shape(shape) => {
                    // 单色填充换成主题的填充色（透明度不变）；渐变与无填充的图形不动
                    if shape.style.fill.kind == FillKind::Solid {
                        shape.style.fill.color =
                            Some(theme.fills[shape_index % theme.fills.len()].to_string());
                    }
                    shape_index += 1;
                    shape.style.stroke.color = theme.line.to_string();
                    if let Some(text) = &mut shape.text {
                        text.style.color = theme.text.to_string();
                    }
                }
                super::model::Element::Connector(connector) => {
                    connector.style.color = theme.connector.to_string();
                    if let Some(text) = &mut connector.text {
                        text.style.color = theme.text.to_string();
                    }
                }
                super::model::Element::Text(text) => text.text.style.color = theme.text.to_string(),
                // 图片有边框才跟着主题的线条色走（没边框的不留一笔看不见的改动）
                super::model::Element::Image(image) => {
                    if image.style.stroke.width > 0.0 {
                        image.style.stroke.color = theme.line.to_string();
                    }
                }
            }
            element
        })
        .collect();
    super::ops::update_elements(page, &updated).unwrap_or_default()
}

/// 一套快速样式：填充 + 实线线条 + 文字色；`arrows` 只在连接线类里给（两端的箭头）。
fn quick_style(
    id: &str,
    fill: Fill,
    stroke: Stroke,
    text: &str,
    arrows: Option<(Arrowhead, Arrowhead)>,
) -> QuickStyle {
    let (begin_arrow, end_arrow) =
        arrows.map_or((None, None), |(begin, end)| (Some(begin), Some(end)));
    QuickStyle {
        id: id.to_string(),
        fill,
        stroke,
        text: text.to_string(),
        begin_arrow,
        end_arrow,
    }
}

/// 不透明的线条。
fn ink(color: &str, width: f64, dash: DashStyle) -> Stroke {
    Stroke {
        color: color.to_string(),
        width,
        dash,
        opacity: 1.0,
    }
}

/// 一个色值的亮暗变体（见 [`tint_shade`]）；主题数据里的色值都是合法的，解析不了时退回原色。
fn variant(color: &str, amount: f64) -> String {
    tint_shade(color, amount).unwrap_or_else(|| color.to_string())
}

/// 一个主题的快速样式：按「图形 / 连接线 / 文本框」三类各给一套预设，全部从主题的配色派生，
/// 所以套了主题之后画廊跟着换。样式族：轮廓、浅底、主色实底、灰阶、渐变、强调色。
pub fn quick_styles(theme: &Theme) -> QuickStyleCatalog {
    // 灰阶两档与白：各主题共用
    let (gray_light, gray_mid, gray_dark, white) = ("#f4f4f4", "#a6a6a6", "#515a6e", "#ffffff");
    let accent = |index: usize| theme.accents[index % theme.accents.len()];
    let main = accent(0);
    let main_lighter = variant(main, 0.82);
    let main_light = variant(main, 0.6);
    let main_mid = variant(main, 0.3);
    let main_dark = variant(main, -0.3);
    let warm = accent(4);
    let cool = accent(3);
    // 文字压在底色上要看得清：浅底配深字、深底配浅字。主题的文字色偏深（浅色主题）时浅底就用它、
    // 深底用白；偏浅（深色主题）时反过来
    let text_luma = |hex: &str| -> i32 {
        let (r, g, b, _) = parse_color(hex).expect("主题文字色是合法色值");
        i32::from(r) + i32::from(g) + i32::from(b)
    };
    let (ink_on_light, ink_on_dark) = if text_luma(theme.text) < 384 {
        (theme.text, white)
    } else {
        ("#1f2d3d", theme.text)
    };
    let text = theme.text;
    let shape = vec![
        quick_style(
            "outline",
            Fill::none(),
            ink(main, 1.5, DashStyle::Solid),
            main,
            None,
        ),
        quick_style(
            "tint_light",
            Fill::solid(&main_lighter),
            ink(main, 1.0, DashStyle::Solid),
            ink_on_light,
            None,
        ),
        quick_style(
            "tint",
            Fill::solid(&main_light),
            ink(&main_dark, 1.0, DashStyle::Solid),
            ink_on_light,
            None,
        ),
        quick_style(
            "mid",
            Fill::solid(&main_mid),
            ink(&main_dark, 1.5, DashStyle::Solid),
            ink_on_light,
            None,
        ),
        quick_style(
            "solid",
            Fill::solid(main),
            ink(&main_dark, 1.0, DashStyle::Solid),
            ink_on_dark,
            None,
        ),
        quick_style(
            "deep",
            Fill::solid(&main_dark),
            ink(&main_dark, 1.0, DashStyle::Solid),
            ink_on_dark,
            None,
        ),
        quick_style(
            "gray_light",
            Fill::solid(gray_light),
            ink(gray_mid, 1.0, DashStyle::Solid),
            ink_on_light,
            None,
        ),
        quick_style(
            "gray_dark",
            Fill::solid(gray_dark),
            ink(&variant(gray_dark, -0.35), 1.0, DashStyle::Solid),
            ink_on_dark,
            None,
        ),
        quick_style(
            "gradient",
            Fill::gradient(&main_mid, &main_dark, 90.0),
            ink(&main_dark, 1.0, DashStyle::Solid),
            ink_on_dark,
            None,
        ),
        quick_style(
            "accent",
            Fill::solid(warm),
            ink(&variant(warm, -0.3), 1.0, DashStyle::Solid),
            ink_on_dark,
            None,
        ),
        quick_style(
            "accent_light",
            Fill::solid(variant(warm, 0.7)),
            ink(warm, 1.0, DashStyle::Solid),
            ink_on_light,
            None,
        ),
        quick_style(
            "dashed",
            Fill::solid(white),
            ink(main, 1.5, DashStyle::Dash),
            main,
            None,
        ),
    ];

    let end_triangle = Some((Arrowhead::None, Arrowhead::Triangle));
    let line = theme.connector;
    let connector = vec![
        quick_style(
            "thin",
            Fill::none(),
            ink(line, 1.0, DashStyle::Solid),
            text,
            end_triangle,
        ),
        quick_style(
            "standard",
            Fill::none(),
            ink(line, 2.0, DashStyle::Solid),
            text,
            end_triangle,
        ),
        quick_style(
            "thick",
            Fill::none(),
            ink(line, 3.0, DashStyle::Solid),
            text,
            end_triangle,
        ),
        quick_style(
            "dashed",
            Fill::none(),
            ink(line, 1.5, DashStyle::Dash),
            text,
            end_triangle,
        ),
        quick_style(
            "dotted",
            Fill::none(),
            ink(line, 1.5, DashStyle::Dot),
            text,
            Some((Arrowhead::None, Arrowhead::Open)),
        ),
        quick_style(
            "dash_dot",
            Fill::none(),
            ink(line, 1.5, DashStyle::DashDot),
            text,
            end_triangle,
        ),
        quick_style(
            "long_dash",
            Fill::none(),
            ink(line, 1.5, DashStyle::LongDash),
            text,
            Some((Arrowhead::None, Arrowhead::Open)),
        ),
        quick_style(
            "double",
            Fill::none(),
            ink(main, 2.0, DashStyle::Solid),
            text,
            Some((Arrowhead::Triangle, Arrowhead::Triangle)),
        ),
        quick_style(
            "dark",
            Fill::none(),
            ink(theme.line, 1.0, DashStyle::Solid),
            text,
            Some((Arrowhead::None, Arrowhead::Stealth)),
        ),
        quick_style(
            "accent",
            Fill::none(),
            ink(warm, 2.0, DashStyle::Solid),
            text,
            end_triangle,
        ),
        quick_style(
            "accent_cool",
            Fill::none(),
            ink(cool, 1.5, DashStyle::DashDotDot),
            text,
            Some((Arrowhead::Circle, Arrowhead::Triangle)),
        ),
    ];

    // 文本框的边框：线宽 0 = 没有边框
    let no_border = || ink(main, 0.0, DashStyle::Solid);
    let text_styles = vec![
        quick_style("plain", Fill::none(), no_border(), text, None),
        quick_style(
            "tint",
            Fill::solid(&main_lighter),
            no_border(),
            ink_on_light,
            None,
        ),
        quick_style(
            "outline",
            Fill::solid(white),
            ink(main, 1.5, DashStyle::Solid),
            main,
            None,
        ),
        quick_style(
            "solid",
            Fill::solid(main),
            ink(&main_dark, 1.0, DashStyle::Solid),
            ink_on_dark,
            None,
        ),
        quick_style(
            "deep",
            Fill::solid(&main_dark),
            ink(&main_dark, 1.0, DashStyle::Solid),
            ink_on_dark,
            None,
        ),
        quick_style(
            "gray",
            Fill::solid(gray_light),
            ink(gray_mid, 1.0, DashStyle::Solid),
            ink_on_light,
            None,
        ),
        quick_style(
            "accent",
            Fill::solid(warm),
            ink(&variant(warm, -0.3), 1.0, DashStyle::Solid),
            ink_on_dark,
            None,
        ),
        quick_style(
            "gradient",
            Fill::gradient(&main_mid, &main_dark, 90.0),
            ink(&main_dark, 1.0, DashStyle::Solid),
            ink_on_dark,
            None,
        ),
        quick_style(
            "ink",
            // 墨水底：深色主题的文字色是浅的，底用深墨色才压得住白字
            Fill::solid(ink_on_light),
            ink(ink_on_light, 1.0, DashStyle::Solid),
            white,
            None,
        ),
        quick_style(
            "note",
            Fill::solid(white),
            ink(main, 1.5, DashStyle::Dash),
            ink_on_light,
            None,
        ),
    ];

    QuickStyleCatalog {
        shape,
        connector,
        text: text_styles,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{ConnectorElement, ElementBase, Fill, ShapeElement, ShapeKind};

    fn page_with_shapes() -> Page {
        let mut page = Page::new("页面-1", crate::engine::model::PageSize::A4_LANDSCAPE);
        for index in 0..3 {
            let mut shape =
                ShapeElement::new(10.0 * index as f64, 0.0, 40.0, 30.0, ShapeKind::Rectangle);
            if index == 1 {
                // 第二个图形没有填充：套主题后依然没有填充
                shape.style.fill = Fill::none();
            }
            page.elements.push(Element::Shape(shape));
        }
        page.elements.push(Element::Connector(ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: crate::engine::model::ConnectorKind::Straight,
            start: crate::engine::model::Endpoint::Free {
                point: crate::engine::geom::Point::new(0.0, 0.0),
            },
            end: crate::engine::model::Endpoint::Free {
                point: crate::engine::geom::Point::new(50.0, 50.0),
            },
            waypoints: Vec::new(),
            style: crate::engine::model::LineStyle::default(),
            text: None,
            avoid: true,
            samples: Vec::new(),
        }));
        page
    }

    fn shape_at(page: &Page, index: usize) -> &ShapeElement {
        match &page.elements[index] {
            Element::Shape(shape) => shape,
            _ => panic!("不是形状"),
        }
    }

    #[test]
    fn catalog_lists_every_theme_with_its_colors() {
        let catalog = catalog();
        assert_eq!(catalog.len(), THEMES.len());
        assert!(find("business").is_some());
        assert!(find("nope").is_none());
        assert_eq!(catalog[0].id, "default");
        assert_eq!(catalog[0].fills, ["#ffffff"]);
    }

    #[test]
    fn theme_colors_are_grouped_by_base_color_from_light_to_dark() {
        let catalog = catalog();
        for (summary, theme) in catalog.iter().zip(THEMES) {
            // 每个基准色一组、每组 5 档：亮 60% / 亮 30% / 原色 / 暗 30% / 暗 45%
            assert_eq!(
                summary.colors.len(),
                theme.accents.len() * THEME_COLOR_VARIANTS.len(),
                "{}",
                theme.id
            );
            for (group, base) in theme.accents.iter().enumerate() {
                let shades = &summary.colors[group * 5..group * 5 + 5];
                assert_eq!(shades[2], *base, "{} 的第 {group} 组原色", theme.id);
                // 同一组里由亮到暗：红色通道… 不一定单调（彩色），按亮度（max 通道 + min 通道）看
                let luma = |hex: &str| {
                    let (r, g, b, _) = parse_color(hex).expect("合法色值");
                    r as u16 + g as u16 + b as u16
                };
                assert!(
                    luma(&shades[0]) >= luma(&shades[1])
                        && luma(&shades[1]) >= luma(&shades[2])
                        && luma(&shades[2]) >= luma(&shades[3])
                        && luma(&shades[3]) >= luma(&shades[4]),
                    "{} 的第 {group} 组不是由亮到暗: {shades:?}",
                    theme.id
                );
                for shade in shades {
                    assert!(shade.starts_with('#') && shade.len() == 7, "{shade}");
                }
            }
        }
        // 第一个基准色是主题主色
        assert_eq!(catalog[1].colors[2], "#0b5ed7");
    }

    #[test]
    fn parse_color_accepts_only_hash_rgb_and_argb() {
        assert_eq!(parse_color("#0b5ed7"), Some((11, 94, 215, 255)));
        assert_eq!(parse_color("#0B5ED7"), Some((11, 94, 215, 255)));
        // 带透明通道：前两位是 alpha
        assert_eq!(parse_color("#800b5ed7"), Some((11, 94, 215, 128)));
        assert_eq!(parse_color("#ffffff"), Some((255, 255, 255, 255)));
        for bad in [
            "0b5ed7",
            "#0b5e",
            "#0b5ed71",
            "#gggggg",
            "",
            "#",
            "rgb(1,2,3)",
            "#fff",
            " #ffffff",
            "#ffffff ",
        ] {
            assert_eq!(parse_color(bad), None, "{bad:?} 不该被当成合法色值");
        }
        assert!(validate_color("#ffffff", "填充颜色").is_ok());
        let err = validate_color("red", "填充颜色").expect_err("颜色名不合法");
        assert_eq!(err.code(), "invalid_input");
        assert!(err.to_string().contains("填充颜色"), "{err}");
    }

    #[test]
    fn tint_shade_mixes_toward_white_or_black() {
        // 向白 50%：0x19 → 0x8c（25 + (255 - 25) / 2 = 140 = 0x8c）
        assert_eq!(tint_shade("#191919", 0.5).as_deref(), Some("#8c8c8c"));
        // 向黑 50%：0xff → 0x7f
        // （四舍五入：255 × 0.5 = 127.5 → 128）
        assert_eq!(tint_shade("#ffffff", -0.5).as_deref(), Some("#808080"));
        // 0 是原色（不带透明通道、小写）；两端的极值是白与黑；超出范围按极值算
        assert_eq!(tint_shade("#ABCDEF", 0.0).as_deref(), Some("#abcdef"));
        assert_eq!(tint_shade("#abcdef", 1.0).as_deref(), Some("#ffffff"));
        assert_eq!(tint_shade("#abcdef", -1.0).as_deref(), Some("#000000"));
        assert_eq!(tint_shade("#abcdef", 3.0).as_deref(), Some("#ffffff"));
        assert_eq!(tint_shade("#80abcdef", 0.5).as_deref(), Some("#d5e6f7"));
        assert_eq!(tint_shade("red", 0.5), None);
    }

    #[test]
    fn applying_a_theme_keeps_fill_opacity() {
        let mut page = page_with_shapes();
        let Element::Shape(first) = &mut page.elements[0] else {
            panic!("应是形状");
        };
        first.style.fill.opacity = 0.4;
        let change = apply(&page, find("business").unwrap());
        let mut doc = crate::engine::model::Document::new(
            "测试",
            crate::engine::model::PageSize::A4_LANDSCAPE,
        );
        doc.pages = vec![page];
        change.apply(&mut doc).expect("套用主题");
        let page = &doc.pages[0];
        assert_eq!(shape_at(page, 0).style.fill.opacity, 0.4);
        assert_eq!(
            shape_at(page, 0).style.fill.color.as_deref(),
            Some("#e8f1fd")
        );
    }

    #[test]
    fn quick_styles_follow_the_theme_and_cover_three_kinds() {
        for theme in THEMES {
            let catalog = quick_styles(theme);
            for (kind, presets) in [
                ("图形", &catalog.shape),
                ("连接线", &catalog.connector),
                ("文本框", &catalog.text),
            ] {
                assert!(presets.len() >= 8, "{} 的{kind}类不足 8 套", theme.id);
                let mut ids = std::collections::HashSet::new();
                for preset in presets {
                    assert!(ids.insert(&preset.id), "{} 的{kind}类标识重复", theme.id);
                    if let Some(color) = preset.fill.flat_color() {
                        assert!(parse_color(color).is_some(), "{}", preset.id);
                    }
                    assert!(parse_color(&preset.stroke.color).is_some());
                    assert!(parse_color(&preset.text).is_some());
                    assert!((0.0..=1.0).contains(&preset.fill.opacity));
                }
                // 文字色压在填充上要看得清：浅底配深字、深底配浅字
                let luma = |hex: &str| {
                    let (r, g, b, _) = parse_color(hex).expect("合法色值");
                    i32::from(r) + i32::from(g) + i32::from(b)
                };
                for preset in presets {
                    let Some(fill) = preset.fill.flat_color() else {
                        continue;
                    };
                    // 渐变取两端亮度的平均（文字压在渐变的中间）
                    let fill_luma = match &preset.fill.gradient {
                        Some(gradient) => (luma(fill) + luma(&gradient.to)) / 2,
                        None => luma(fill),
                    };
                    assert!(
                        (fill_luma - luma(&preset.text)).abs() >= 300,
                        "{} 的{}类 {}：文字 {:?} 与底色 {fill:?} 太接近",
                        theme.id,
                        kind,
                        preset.id,
                        preset.text
                    );
                }
            }
            // 连接线类只管线条：没有填充面，箭头成对给出
            for preset in &catalog.connector {
                assert_eq!(preset.fill.kind, FillKind::None, "{}", theme.id);
                assert!(preset.begin_arrow.is_some() && preset.end_arrow.is_some());
                assert!(preset.stroke.width > 0.0);
            }
            // 文本框类的边框线宽为 0 表示没有边框
            assert!(catalog.text.iter().all(|preset| preset.stroke.width >= 0.0));
            // 样式族都在：轮廓、主色实底、灰阶、渐变
            let shape_ids: Vec<&str> = catalog
                .shape
                .iter()
                .map(|preset| preset.id.as_str())
                .collect();
            for family in ["outline", "solid", "gray_light", "gradient"] {
                assert!(shape_ids.contains(&family), "{} 缺 {family}", theme.id);
            }
        }
        // 套主题后跟着换：两个主题的同一套预设颜色不同
        let business = quick_styles(find("business").unwrap());
        let warm = quick_styles(find("warm").unwrap());
        let solid_of = |catalog: &QuickStyleCatalog| {
            catalog
                .shape
                .iter()
                .find(|preset| preset.id == "solid")
                .expect("主色实底")
                .fill
                .color
                .clone()
        };
        assert_eq!(solid_of(&business).as_deref(), Some("#0b5ed7"));
        assert_eq!(solid_of(&warm).as_deref(), Some("#e67e22"));
        // 渐变预设的起始色就是平铺色
        let gradient = business
            .shape
            .iter()
            .find(|preset| preset.id == "gradient")
            .expect("渐变");
        assert_eq!(gradient.fill.kind, FillKind::Gradient);
        assert_eq!(gradient.fill.gradient.as_ref().map(|g| g.angle), Some(90.0));
        assert_eq!(gradient.fill.flat_color(), gradient.fill.color.as_deref());
    }

    #[test]
    fn applying_a_theme_recolors_in_draw_order_and_keeps_no_fill() {
        let page = page_with_shapes();
        let theme = find("business").unwrap();
        let change = apply(&page, theme);
        let mut doc = crate::engine::model::Document::new(
            "测试",
            crate::engine::model::PageSize::A4_LANDSCAPE,
        );
        doc.pages = vec![page];
        change.apply(&mut doc).expect("套用主题");
        let page = &doc.pages[0];
        assert_eq!(
            shape_at(page, 0).style.fill.color.as_deref(),
            Some("#e8f1fd")
        );
        assert_eq!(shape_at(page, 1).style.fill.kind, FillKind::None);
        // 没有填充的形状也占一个取色位：第三个取序列里的第三个
        assert_eq!(
            shape_at(page, 2).style.fill.color.as_deref(),
            Some("#8fc7ff")
        );
        assert_eq!(shape_at(page, 0).style.stroke.color, "#0b5ed7");
        match &page.elements[3] {
            Element::Connector(connector) => assert_eq!(connector.style.color, "#4892ff"),
            _ => panic!("不是连接线"),
        }
    }

    #[test]
    fn fill_sequence_wraps_around() {
        let mut page = page_with_shapes();
        for index in 3..8 {
            page.elements.push(Element::Shape(ShapeElement::new(
                0.0,
                index as f64,
                10.0,
                10.0,
                ShapeKind::Ellipse,
            )));
        }
        let theme = find("warm").unwrap();
        let change = apply(&page, theme);
        let mut doc = crate::engine::model::Document::new(
            "测试",
            crate::engine::model::PageSize::A4_LANDSCAPE,
        );
        doc.pages = vec![page];
        change.apply(&mut doc).expect("套用主题");
        let page = &doc.pages[0];
        // 元素下标 6 是第 5 个取色位：落回序列开头；下标 8 是第 7 个：取序列第 3 个
        assert_eq!(
            shape_at(page, 6).style.fill.color.as_deref(),
            Some("#fff8ef")
        );
        assert_eq!(
            shape_at(page, 8).style.fill.color.as_deref(),
            Some("#ffd1a8")
        );
    }
}
