//! 主题：一套主题（[`Theme`]）是若干组配色方案（[`Scheme`]），每组是一套配色——填充序列、线条色、
//! 文字色、连接线色、主题颜色。套用时给整页元素按所选方案重新上色，几何与文字内容不动：形状的填充
//! 按它在页面里的先后轮换取色，原本没有填充的形状保持无填充；描边、文字、连接线各用方案的对应颜色。
//! 套用后文档记住主题与方案（[`AppliedTheme`]），撤销时连同页面颜色一起回去。
//!
//! 颜色的公共工具也在这里：色值解析 / 校验（[`parse_color`]）与亮暗变体（[`tint_shade`]）——
//! 文档里的颜色一律是 `#rrggbb`（或带透明通道的 `#aarrggbb`），由界面下发的色值在命令层校验。

use serde::Serialize;
use ts_rs::TS;

use super::dto::{QuickStyle, QuickStyleCatalog};
use super::model::{AppliedTheme, Arrowhead, DashStyle, Element, Fill, FillKind, Page, Stroke};
use super::ops::ChangeSet;
use crate::error::{AppError, AppResult};

/// 主题颜色里每个基准色带的亮暗变体：向白 60%、向白 30%、原色、向黑 30%、向黑 45%。
pub const THEME_COLOR_VARIANTS: [f64; 5] = [0.6, 0.3, 0.0, -0.3, -0.45];

/// 给界面用的一组配色方案：标识与配色（画预览色带、「颜色」菜单按它列出）。
/// 名称不在数据里：界面按 `id` 走 i18n（`theme.scheme.<id>`）。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ThemeScheme.ts")]
pub struct ThemeScheme {
    /// 方案标识（一套主题内唯一）。
    pub id: String,
    /// 形状填充的取色序列（按形状先后轮换）。
    pub fills: Vec<String>,
    pub line: String,
    pub text: String,
    pub connector: String,
    /// 「主题颜色」区的颜色：按基准色分组、每组 5 个（亮 60% / 亮 30% / 原色 / 暗 30% / 暗 45%），
    /// 第一个基准色是主题主色。组数 = `colors.len() / 5`。
    pub colors: Vec<String>,
}

/// 给界面用的主题摘要：标识、全部配色方案，外加默认方案（第一组）的配色。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ThemeSummary.ts")]
pub struct ThemeSummary {
    pub id: String,
    /// 以下是默认方案（`schemes` 的第一组）的配色：画廊小图、只认一套配色的调用处照它画。
    pub fills: Vec<String>,
    pub line: String,
    pub text: String,
    pub connector: String,
    /// 「主题颜色」区的颜色：按基准色分组、每组 5 个（亮 60% / 亮 30% / 原色 / 暗 30% / 暗 45%），
    /// 第一个基准色是主题主色。组数 = `colors.len() / 5`。
    pub colors: Vec<String>,
    /// 全部配色方案，顺序即界面上的顺序；第一组是默认方案。
    pub schemes: Vec<ThemeScheme>,
}

/// 一组配色方案。名称不在数据里：界面按 `id` 走 i18n。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Scheme {
    /// 方案标识（一套主题内唯一；界面翻译键 `theme.scheme.<id>`）。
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

/// 一个内置主题：若干组配色方案。名称不在数据里：界面按 `id` 走 i18n。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Theme {
    pub id: &'static str,
    /// 配色方案，第一组是默认方案（至少两组：一组亮、一组暗，或另一种配色）。
    pub schemes: &'static [Scheme],
}

impl Theme {
    /// 默认方案（第一组）。
    pub fn default_scheme(&self) -> &'static Scheme {
        &self.schemes[0]
    }

    /// 第 `index` 组方案；越界返回 `None`。
    pub fn scheme(&self, index: u32) -> Option<&'static Scheme> {
        self.schemes.get(index as usize)
    }
}

/// 内置主题。第一项是默认配色（与 `ShapeStyle::default` 一致）。每套至少两组方案，全部自拟。
pub const THEMES: &[Theme] = &[
    Theme {
        id: "default",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#ffffff"],
                line: "#191919",
                text: "#191919",
                connector: "#191919",
                accents: &[
                    "#017fff", "#4892ff", "#1abc9c", "#2ecc71", "#f5a623", "#e74c3c", "#9b59b6",
                    "#515a6e",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#2f343b", "#373d46", "#414852", "#4c5460", "#596372"],
                line: "#dde2e8",
                text: "#f3f5f8",
                connector: "#a7b0bc",
                accents: &[
                    "#3a8ae2", "#5ea4ea", "#3cc4a6", "#4ecf7e", "#d49a3c", "#e06a5c", "#a884d8",
                    "#c2c9d3",
                ],
            },
        ],
    },
    Theme {
        id: "business",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#e8f1fd", "#d9ecff", "#8fc7ff", "#4892ff", "#0b5ed7"],
                line: "#0b5ed7",
                text: "#1f2d3d",
                connector: "#4892ff",
                accents: &[
                    "#0b5ed7", "#4892ff", "#1f2d3d", "#27ae60", "#f39c12", "#c0392b",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#16243a", "#1c3050", "#264168", "#33578f", "#4270b8"],
                line: "#a9c8f2",
                text: "#eaf2fd",
                connector: "#7fabde",
                accents: &[
                    "#3f7ed8", "#6ea0ea", "#a9c8f2", "#45b585", "#cf9838", "#e0685c",
                ],
            },
        ],
    },
    Theme {
        id: "fresh",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#f2fbf4", "#e3f6e8", "#a8e6b8", "#4cc27a", "#2a9d5c"],
                line: "#2a9d5c",
                text: "#1f3b2a",
                connector: "#4cc27a",
                accents: &[
                    "#2a9d5c", "#4cc27a", "#1f3b2a", "#0b5ed7", "#f39c12", "#c0392b",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#14291d", "#1a3627", "#224834", "#2d5d42", "#3a7653"],
                line: "#a6dcc0",
                text: "#e9f7ee",
                connector: "#6cc493",
                accents: &[
                    "#3fae74", "#5ec891", "#a6dcc0", "#4a9fe0", "#cf9838", "#e0685c",
                ],
            },
        ],
    },
    Theme {
        id: "warm",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#fff8ef", "#fff0dd", "#ffd1a8", "#ff9f55", "#e67e22"],
                line: "#d35400",
                text: "#4a2b12",
                connector: "#ff9f55",
                accents: &[
                    "#e67e22", "#ff9f55", "#d35400", "#4a2b12", "#2a9d5c", "#0b5ed7",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#2a1c12", "#34241a", "#423024", "#54402f", "#6a523d"],
                line: "#f0d2b8",
                text: "#fdf3ea",
                connector: "#e0a878",
                accents: &[
                    "#da8438", "#e8a462", "#f0d2b8", "#4a9fe0", "#cf6a4c", "#5bb58a",
                ],
            },
        ],
    },
    Theme {
        id: "violet",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#f8f4fd", "#efe7fb", "#d3bdf3", "#a97ae0", "#7d4fbf"],
                line: "#6c3fb5",
                text: "#2e1f45",
                connector: "#a97ae0",
                accents: &[
                    "#7d4fbf", "#a97ae0", "#6c3fb5", "#2e1f45", "#e74c8e", "#2a9d5c",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#1d1630", "#251d40", "#302655", "#3e326e", "#50428c"],
                line: "#d3bdf3",
                text: "#f4effc",
                connector: "#b495e8",
                accents: &[
                    "#7d5bc4", "#a084dc", "#d3bdf3", "#4a9fe0", "#c75c8c", "#4fbf8f",
                ],
            },
        ],
    },
    Theme {
        id: "sunset",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#fef3f1", "#fde8e4", "#f9b7ae", "#ef7a6b", "#c0392b"],
                line: "#a93226",
                text: "#3d1a15",
                connector: "#ef7a6b",
                accents: &[
                    "#c0392b", "#ef7a6b", "#a93226", "#3d1a15", "#f39c12", "#2a9d5c",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#2c1614", "#381d1a", "#472722", "#5a342c", "#704438"],
                line: "#f0bcb2",
                text: "#fdefeb",
                connector: "#e5907f",
                accents: &[
                    "#dc6254", "#ea8a7e", "#f0bcb2", "#4a9fe0", "#d4953a", "#c75c8c",
                ],
            },
        ],
    },
    Theme {
        id: "grayscale",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#fafafa", "#f4f4f4", "#dcdcdc", "#a6a6a6", "#6e6e6e"],
                line: "#444444",
                text: "#222222",
                connector: "#8c8c8c",
                accents: &[
                    "#515a6e", "#6e6e6e", "#a6a6a6", "#222222", "#8c8c8c", "#dcdcdc",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#262626", "#2f2f2f", "#3a3a3a", "#474747", "#565656"],
                line: "#dcdcdc",
                text: "#f2f2f2",
                connector: "#a0a0a0",
                accents: &[
                    "#7f8592", "#9ca2ae", "#dcdcdc", "#9aa0aa", "#8c8c8c", "#f2f2f2",
                ],
            },
        ],
    },
    Theme {
        id: "night",
        schemes: &[
            Scheme {
                id: "night",
                fills: &["#262e38", "#2b3440", "#34495e", "#3f5870", "#4a6785"],
                line: "#c9d4e0",
                text: "#f2f6fa",
                connector: "#9fb3c8",
                accents: &[
                    "#4a6785", "#3f5870", "#9fb3c8", "#6f9bb8", "#c9855e", "#262e38",
                ],
            },
            Scheme {
                id: "dawn",
                fills: &["#eef2f7", "#dde6ef", "#b5c6d8", "#7f9cb8", "#557596"],
                line: "#3f5870",
                text: "#1f2d3d",
                connector: "#7f9cb8",
                accents: &[
                    "#557596", "#7f9cb8", "#3f5870", "#6f9bb8", "#c9855e", "#262e38",
                ],
            },
        ],
    },
    Theme {
        id: "ocean",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#eefafa", "#d9f3f3", "#9adfe0", "#45b8bd", "#1f8a93"],
                line: "#1b7f88",
                text: "#14343a",
                connector: "#45b8bd",
                accents: &[
                    "#1f8a93", "#45b8bd", "#14343a", "#0b5ed7", "#f39c12", "#c0392b",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#10262b", "#15343b", "#1c4750", "#255f6a", "#307c88"],
                line: "#a6dde2",
                text: "#e9f7f8",
                connector: "#6cc5cc",
                accents: &[
                    "#3aaab4", "#5cc3cc", "#a6dde2", "#4a9fe0", "#cf9838", "#e0685c",
                ],
            },
        ],
    },
    Theme {
        id: "rose",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#fdf2f6", "#fbe3ec", "#f5aec8", "#ec6f9d", "#d4437a"],
                line: "#b83062",
                text: "#46182b",
                connector: "#ec6f9d",
                accents: &[
                    "#d4437a", "#ec6f9d", "#b83062", "#7d4fbf", "#f39c12", "#2a9d5c",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#2e111c", "#3a1826", "#4a2234", "#5e3048", "#763f5e"],
                line: "#f0b8c6",
                text: "#fdecef",
                connector: "#e5889a",
                accents: &[
                    "#c9536c", "#df7f92", "#f0b8c6", "#4a9fe0", "#cf9838", "#8a66cf",
                ],
            },
        ],
    },
    Theme {
        id: "earth",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#faf5ee", "#f3e9d8", "#dcc29a", "#bd9256", "#8f6234"],
                line: "#7a5228",
                text: "#3a2612",
                connector: "#bd9256",
                accents: &[
                    "#8f6234", "#bd9256", "#7a5228", "#c0392b", "#1f8a93", "#2a9d5c",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#26221a", "#302b20", "#3d372a", "#4c4534", "#5e5642"],
                line: "#e0d5be",
                text: "#faf6ec",
                connector: "#c2b48e",
                accents: &[
                    "#b89a4e", "#cdb47a", "#e0d5be", "#5aa0c8", "#c8744a", "#6fae5c",
                ],
            },
        ],
    },
    Theme {
        id: "golden",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#fffbef", "#fff4d1", "#ffe699", "#f7c948", "#d99a1a"],
                line: "#a9760f",
                text: "#44300a",
                connector: "#e0a81e",
                accents: &[
                    "#d99a1a", "#f7c948", "#a9760f", "#2a9d5c", "#c0392b", "#0b5ed7",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#2a2210", "#352c16", "#433a1e", "#544a26", "#675d30"],
                line: "#f0dfa8",
                text: "#fdf9ea",
                connector: "#dcc26a",
                accents: &[
                    "#c99c30", "#dcb452", "#f0dfa8", "#4a9fe0", "#cf7a4c", "#5bb58a",
                ],
            },
        ],
    },
    Theme {
        id: "denim",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#f1f4fc", "#e2e8f8", "#b3c2ea", "#7389d1", "#4256a8"],
                line: "#34468f",
                text: "#1c2445",
                connector: "#7389d1",
                accents: &[
                    "#4256a8", "#7389d1", "#34468f", "#e74c8e", "#f39c12", "#2a9d5c",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#171a38", "#1e224a", "#282e5e", "#343b76", "#424b92"],
                line: "#c3caee",
                text: "#eef0fc",
                connector: "#9aa5e0",
                accents: &[
                    "#5a6cd4", "#8590e4", "#c3caee", "#4fbf8f", "#d08a3c", "#e0688c",
                ],
            },
        ],
    },
    Theme {
        id: "candy",
        schemes: &[
            Scheme {
                id: "light",
                fills: &["#fff5fb", "#ffe8f0", "#ffc2d9", "#ff8fb8", "#e8448c"],
                line: "#c9367a",
                text: "#4a1a33",
                connector: "#ff8fb8",
                accents: &[
                    "#e8448c", "#ff8fb8", "#c9367a", "#4aa8e0", "#f5a623", "#8bc34a",
                ],
            },
            Scheme {
                id: "dark",
                fills: &["#2a1238", "#351a48", "#43255c", "#543372", "#6a448e"],
                line: "#e3bdf5",
                text: "#faeefc",
                connector: "#cf8fe8",
                accents: &[
                    "#9848c4", "#bb74dc", "#e3bdf5", "#4ec3d9", "#d8923c", "#e85a8c",
                ],
            },
        ],
    },
];

/// 按 id 找内置主题。
pub fn find(id: &str) -> Option<&'static Theme> {
    THEMES.iter().find(|theme| theme.id == id)
}

/// 套用主题时用哪一组方案，连同它的下标。请求里给了方案就用它（越界报 `invalid_input`）；没给时，
/// 文档当前记的正好是这套主题就沿用它的方案（下标越界退回默认方案），否则用默认方案。
pub fn resolve_scheme(
    theme: &'static Theme,
    current: Option<&AppliedTheme>,
    requested: Option<u32>,
) -> AppResult<(&'static Scheme, u32)> {
    let index = requested.unwrap_or_else(|| match current {
        Some(applied) if applied.id == theme.id => {
            theme.scheme(applied.scheme).map_or(0, |_| applied.scheme)
        }
        _ => 0,
    });
    let scheme = theme.scheme(index).ok_or_else(|| {
        AppError::InvalidInput(format!("主题 {} 没有下标为 {index} 的配色方案", theme.id))
    })?;
    Ok((scheme, index))
}

/// 主题颜色：每个基准色一组，组内按 [`THEME_COLOR_VARIANTS`] 由亮到暗。
pub fn theme_colors(scheme: &Scheme) -> Vec<String> {
    scheme
        .accents
        .iter()
        .flat_map(|base| {
            THEME_COLOR_VARIANTS
                .iter()
                .map(|amount| tint_shade(base, *amount).expect("主题里的基准色都是合法色值"))
        })
        .collect()
}

/// 一组方案的摘要（配色照方案原样给界面）。
fn scheme_summary(scheme: &Scheme) -> ThemeScheme {
    ThemeScheme {
        id: scheme.id.to_string(),
        fills: scheme.fills.iter().map(|color| color.to_string()).collect(),
        line: scheme.line.to_string(),
        text: scheme.text.to_string(),
        connector: scheme.connector.to_string(),
        colors: theme_colors(scheme),
    }
}

/// 全部内置主题的摘要（顺序即界面上的展示顺序）。主题摘要顶上的配色是默认方案的，`schemes` 列出全部方案。
pub fn catalog() -> Vec<ThemeSummary> {
    THEMES
        .iter()
        .map(|theme| {
            let first = scheme_summary(theme.default_scheme());
            ThemeSummary {
                schemes: theme.schemes.iter().map(scheme_summary).collect(),
                id: theme.id.to_string(),
                fills: first.fills,
                line: first.line,
                text: first.text,
                connector: first.connector,
                colors: first.colors,
            }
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

/// sRGB 的相对亮度。这里只对已知、不透明的背景判断，渐变、图案和图片不猜底色。
fn luminance(color: &str) -> Option<f64> {
    let (r, g, b, 255) = parse_color(color)? else {
        return None;
    };
    let linear = |byte: u8| {
        let c = f64::from(byte) / 255.0;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    Some(0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b))
}

fn contrast(a: f64, b: f64) -> f64 {
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

/// 普通文字对比度达到 4.5 时沿用主题色，否则选对比度较高的黑或白。
pub(super) fn readable_ink<'a>(preferred: &'a str, background: &str) -> &'a str {
    let (Some(ink), Some(paper)) = (luminance(preferred), luminance(background)) else {
        return preferred;
    };
    if contrast(ink, paper) >= 4.5 {
        preferred
    } else if contrast(0.0, paper) > contrast(1.0, paper) {
        "#000000"
    } else {
        "#ffffff"
    }
}

fn fill_ink<'a>(preferred: &'a str, fill: &Fill, paper: Option<&str>) -> &'a str {
    let background = match fill.kind {
        FillKind::Solid if fill.opacity == 1.0 => fill.color.as_deref(),
        FillKind::None => paper,
        _ => None,
    };
    background.map_or(preferred, |bg| readable_ink(preferred, bg))
}

/// 给整页套用主题，返回变更集（没有任何变化时为空变更）。
///
/// 保护清单里锁了「主题」的元素不重新着色（照原样留在变更集里，撤销时不受影响），也不占形状的
/// 取色序号——其余形状的取色顺序与它不在时一样。
pub fn apply(page: &Page, theme: &Scheme) -> ChangeSet {
    apply_custom(page, theme, &Default::default())
}

pub fn apply_custom(page: &Page, theme: &Scheme, extras: &super::dto::ThemeExtras) -> ChangeSet {
    let paper = page
        .background_image
        .is_none()
        .then(|| page.background.as_deref().unwrap_or("#ffffff"));
    let mut shape_index = 0usize;
    let updated: Vec<Element> = page
        .elements
        .iter()
        .map(|element| {
            let mut element = element.clone();
            if !super::layers::allows_edit(page, &element) || element.base().protection.theme {
                return element;
            }
            match &mut element {
                super::model::Element::Shape(shape) => {
                    // 单色填充换成主题的填充色（透明度不变）；渐变与无填充的图形不动。
                    // 图案 / 纹理：前景换成主题的线条色、背景换成主题最浅的填充色（样式不动，
                    // 深浅搭配才看得清）；阴影（连种类）不动
                    if shape.style.fill.kind == FillKind::Solid || shape.style.fill.is_tiled() {
                        shape.style.fill.tone = None;
                        shape.style.fill.end_tone = None;
                    }
                    match shape.style.fill.kind {
                        FillKind::Solid => {
                            shape.style.fill.color =
                                Some(theme.fills[shape_index % theme.fills.len()].to_string());
                        }
                        FillKind::Pattern | FillKind::Texture => {
                            shape.style.fill.color = Some(theme.line.to_string());
                            if let Some(tile) = &mut shape.style.fill.tile {
                                tile.background = theme.fills[0].to_string();
                            }
                        }
                        _ => {}
                    }
                    shape_index += 1;
                    shape.style.stroke.color = theme.line.to_string();
                    if let Some(text) = &mut shape.text {
                        text.style.color =
                            fill_ink(theme.text, &shape.style.fill, paper).to_string();
                    }
                }
                super::model::Element::Connector(connector) => {
                    connector.style.color = extras
                        .connector
                        .as_deref()
                        .unwrap_or(theme.connector)
                        .to_string();
                    if extras.connector.is_some() {
                        connector.style.line_gradient = None;
                    }
                    if let Some(width) = extras.width {
                        connector.style.width = width;
                    }
                    if let Some(dash) = extras.dash {
                        connector.style.dash = dash;
                    }
                    if let Some(text) = &mut connector.text {
                        text.style.color = paper
                            .map_or(theme.text, |bg| readable_ink(theme.text, bg))
                            .to_string();
                    }
                }
                super::model::Element::Text(text) => {
                    text.text.style.color =
                        fill_ink(theme.text, &text.style.fill, paper).to_string()
                }
                // 图片有边框才跟着主题的线条色走（没边框的不留一笔看不见的改动）
                super::model::Element::Image(image) => {
                    if image.style.stroke.width > 0.0 {
                        image.style.stroke.color = theme.line.to_string();
                    }
                }
            }
            if let Some(font) = &extras.font {
                let text = match &mut element {
                    Element::Shape(shape) => shape.text.as_mut(),
                    Element::Text(text) => Some(&mut text.text),
                    Element::Connector(connector) => connector.text.as_mut(),
                    Element::Image(_) => None,
                };
                if let Some(text) = text {
                    text.style.font_family.clone_from(font);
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
        name: None,
    }
}

/// 样式来自选中元素，不包含元素 ID、文本内容和几何属性。空 ID 在读库时换成库内 ID。
pub fn capture_style(element: &Element, default_text: &str) -> Option<(&'static str, QuickStyle)> {
    let label = |text: &Option<super::model::TextProps>| {
        text.as_ref()
            .map(|t| t.style.color.clone())
            .unwrap_or_else(|| default_text.to_owned())
    };
    Some(match element {
        Element::Shape(s) => (
            "shape",
            quick_style(
                "",
                s.style.fill.clone(),
                s.style.stroke.clone(),
                &label(&s.text),
                None,
            ),
        ),
        Element::Text(t) => (
            "text",
            quick_style(
                "",
                t.style.fill.clone(),
                t.style.stroke.clone(),
                &t.text.style.color,
                None,
            ),
        ),
        Element::Connector(c) => {
            let l = &c.style;
            let stroke = Stroke {
                corner_radius: l.corner_radius,
                line_cap: l.line_cap,
                arrow_scale: l.arrow_scale,
                begin_arrow_scale: l.begin_arrow_scale,
                end_arrow_scale: l.end_arrow_scale,
                sketch: l.sketch,
                compound: l.compound,
                line_gradient: l.line_gradient.clone(),
                color: l.color.clone(),
                width: l.width,
                dash: l.dash,
                opacity: l.opacity,
            };
            (
                "connector",
                quick_style(
                    "",
                    Fill::none(),
                    stroke,
                    &label(&c.text),
                    Some((l.begin_arrow, l.end_arrow)),
                ),
            )
        }
        Element::Image(_) => return None,
    })
}

/// 不透明的线条。
fn ink(color: &str, width: f64, dash: DashStyle) -> Stroke {
    Stroke {
        corner_radius: None,
        line_cap: None,
        arrow_scale: None,
        begin_arrow_scale: None,
        end_arrow_scale: None,
        sketch: None,
        compound: None,
        line_gradient: None,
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

/// 一组配色方案的快速样式：按「图形 / 连接线 / 文本框」三类各给一套预设，全部从方案的配色派生，
/// 所以换了主题或方案之后画廊跟着换。样式族：轮廓、浅底、主色实底、灰阶、渐变、强调色。
pub fn quick_styles(scheme: &Scheme) -> QuickStyleCatalog {
    // 灰阶两档与白：各主题共用
    let (gray_light, gray_mid, gray_dark, white) = ("#f4f4f4", "#a6a6a6", "#515a6e", "#ffffff");
    let accent = |index: usize| scheme.accents[index % scheme.accents.len()];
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
    let (ink_on_light, ink_on_dark) = if text_luma(scheme.text) < 384 {
        (scheme.text, white)
    } else {
        ("#1f2d3d", scheme.text)
    };
    let text = scheme.text;
    let mut shape = Vec::new();
    let default_scheme = scheme == THEMES[0].default_scheme();
    // 默认方案的首屏采用三种浅底和四种白底细框，其他配色从当前主题派生。
    let light = if default_scheme {
        ["#a4baff", "#a09dfb", "#f7b387"]
    } else {
        [accent(0), accent(2), accent(4)]
    };
    let borders = if default_scheme {
        ["#4f7773", "#515a6e", "#191919", "#956e6e"]
    } else {
        [accent(2), accent(0), scheme.line, accent(4)]
    };
    for (index, base) in light.into_iter().enumerate() {
        let fill = Fill {
            tone: Some(super::model::FillTone {
                base: base.to_string(),
                percent: 80,
            }),
            ..Fill::solid(variant(base, 0.8))
        };
        shape.push(quick_style(
            &format!("pastel_{index}"),
            fill,
            ink(base, 0.0, DashStyle::Solid),
            ink_on_light,
            None,
        ));
    }
    for (index, base) in borders.into_iter().enumerate() {
        shape.push(quick_style(
            &format!("border_{index}"),
            Fill::solid(white),
            ink(base, if index == 2 { 1.0 } else { 0.75 }, DashStyle::Solid),
            ink_on_light,
            None,
        ));
    }
    for (index, base) in scheme.accents.iter().enumerate() {
        let fill = Fill {
            tone: Some(super::model::FillTone {
                base: base.to_string(),
                percent: 80,
            }),
            ..Fill::solid(variant(base, 0.8))
        };
        shape.push(quick_style(
            &format!("accent_tint_{index}"),
            fill,
            ink(base, 0.75, DashStyle::Solid),
            ink_on_light,
            None,
        ));
    }
    shape.extend([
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
    ]);

    let end_triangle = Some((Arrowhead::None, Arrowhead::Triangle));
    let line = scheme.connector;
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
            ink(scheme.line, 1.0, DashStyle::Solid),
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
    let mut text_styles = vec![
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

    // 仅修正内置预设；用户手动保存的样式由 capture_style 原样保留。
    for style in shape.iter_mut().chain(&mut text_styles) {
        style.text = fill_ink(&style.text, &style.fill, None).to_owned();
    }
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
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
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
    fn solid_theme_and_quick_style_text_is_readable() {
        let check = |text: &str, fill: &str| {
            let ratio = contrast(luminance(text).unwrap(), luminance(fill).unwrap());
            assert!(ratio >= 4.5, "{text} on {fill}: {ratio}");
        };
        for scheme in THEMES.iter().flat_map(|theme| theme.schemes) {
            for color in scheme.fills {
                check(readable_ink(scheme.text, color), color);
            }
            let styles = quick_styles(scheme);
            for style in styles.shape.iter().chain(&styles.text) {
                if style.fill.kind == FillKind::Solid && style.fill.opacity == 1.0 {
                    check(&style.text, style.fill.color.as_deref().unwrap());
                }
            }
        }
        assert_eq!(readable_ink("#1f2d3d", "#e8f1fd"), "#1f2d3d");
        assert_eq!(readable_ink("#1f2d3d", "#0b5ed7"), "#ffffff");
        assert_eq!(readable_ink("#1f2d3d", "#800b5ed7"), "#1f2d3d");
        assert_eq!(readable_ink("#ffffff", "#ffffff"), "#000000");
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
    fn every_theme_has_at_least_two_schemes_with_valid_unique_colors() {
        // 任务约定：内置主题补到 12–16 套，每套至少两组方案（一组亮、一组暗或另一种配色）
        assert!((12..=16).contains(&THEMES.len()), "{} 套主题", THEMES.len());
        let catalog = catalog();
        let mut theme_ids = std::collections::HashSet::new();
        for theme in THEMES {
            assert!(theme_ids.insert(theme.id), "主题标识重复: {}", theme.id);
            assert!(
                theme.schemes.len() >= 2,
                "{} 只有 {} 组方案",
                theme.id,
                theme.schemes.len()
            );
            let mut scheme_ids = std::collections::HashSet::new();
            let default = theme.default_scheme();
            for scheme in theme.schemes {
                assert!(
                    scheme_ids.insert(scheme.id),
                    "{} 的方案标识重复: {}",
                    theme.id,
                    scheme.id
                );
                assert!(!scheme.fills.is_empty(), "{} 的填充序列是空的", theme.id);
                assert!(!default.fills.is_empty(), "{} 的默认方案没有填充", theme.id);
                for color in scheme
                    .fills
                    .iter()
                    .copied()
                    .chain([scheme.line, scheme.text, scheme.connector])
                    .chain(scheme.accents.iter().copied())
                {
                    // 小写、不带透明通道的 #rrggbb：文档里的颜色一律是这个写法
                    assert!(
                        parse_color(color).is_some() && color == color.to_lowercase(),
                        "{} 的 {} 里有不合法的色值 {color}",
                        theme.id,
                        scheme.id
                    );
                }
                // 主题颜色至少一个基准色（第一个是主色，快速样式也从这里取）
                assert!(
                    !scheme.accents.is_empty(),
                    "{} 的 {} 没有主题颜色",
                    theme.id,
                    scheme.id
                );
            }
            // 目录把方案按顺序带出来，顶上的配色就是默认方案的
            let summary = catalog
                .iter()
                .find(|summary| summary.id == theme.id)
                .expect("目录里有每套主题");
            let first = scheme_summary(theme.default_scheme());
            assert_eq!(summary.schemes.len(), theme.schemes.len());
            assert_eq!(summary.schemes[0], first);
            assert_eq!(summary.fills, first.fills);
            assert_eq!(summary.line, first.line);
            assert_eq!(summary.text, first.text);
            assert_eq!(summary.connector, first.connector);
            assert_eq!(summary.colors, first.colors);
        }
    }

    #[test]
    fn every_theme_and_scheme_has_a_name_in_the_base_locale() {
        // 主题与方案的名字走词条 `theme.<id>` / `theme.scheme.<id>`：加一套主题、一组方案都要补词条。
        // 这里对着基准语言包查一遍，免得界面上露出原始键。
        let zh: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/i18n/locales/zh.json"))
                .expect("zh.json 是合法 JSON");
        let names = &zh["theme"];
        let mut scheme_ids = std::collections::HashSet::new();
        for theme in THEMES {
            assert!(
                names[theme.id].is_string(),
                "zh.json 缺词条 theme.{}",
                theme.id
            );
            for scheme in theme.schemes {
                scheme_ids.insert(scheme.id);
            }
        }
        for id in scheme_ids {
            assert!(
                names["scheme"][id].is_string(),
                "zh.json 缺词条 theme.scheme.{id}"
            );
        }
    }

    #[test]
    fn the_second_scheme_of_a_theme_is_a_different_palette() {
        for theme in THEMES {
            let (first, second) = (theme.default_scheme(), theme.scheme(1).expect("第二组方案"));
            assert_ne!(first.fills, second.fills, "{} 的两组方案填充相同", theme.id);
            assert_ne!(first.line, second.line, "{} 的两组方案线条色相同", theme.id);
            assert_ne!(first.text, second.text, "{} 的两组方案文字色相同", theme.id);
        }
        assert!(
            find("business").unwrap().scheme(99).is_none(),
            "越界没有方案"
        );
    }

    #[test]
    fn resolve_scheme_follows_the_request_then_the_document_then_the_default() {
        let business = find("business").unwrap();
        let applied = |id: &str, scheme: u32| {
            Some(AppliedTheme {
                id: id.to_string(),
                scheme,
            })
        };
        // 没给方案、文档没记主题：默认方案
        assert_eq!(resolve_scheme(business, None, None).unwrap().1, 0);
        // 没给方案、文档记的是同一套主题：沿用文档记的方案
        assert_eq!(
            resolve_scheme(business, applied("business", 1).as_ref(), None)
                .unwrap()
                .1,
            1
        );
        // 没给方案、文档记的是别的主题：换过去用默认方案
        assert_eq!(
            resolve_scheme(business, applied("warm", 1).as_ref(), None)
                .unwrap()
                .1,
            0
        );
        // 文档记的方案下标已经越界（主题后来少了方案）：退回默认方案
        assert_eq!(
            resolve_scheme(business, applied("business", 9).as_ref(), None)
                .unwrap()
                .1,
            0
        );
        // 请求里给了方案：以请求为准
        let (scheme, index) = resolve_scheme(business, None, Some(1)).unwrap();
        assert_eq!((scheme.id, index), ("dark", 1));
        // 请求的方案越界：输入错误
        let err = resolve_scheme(business, None, Some(7)).expect_err("越界");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn two_schemes_of_one_theme_apply_different_colors() {
        let apply_with = |scheme: &Scheme| {
            let page = page_with_shapes();
            let mut doc = crate::engine::model::Document::new(
                "测试",
                crate::engine::model::PageSize::A4_LANDSCAPE,
            );
            doc.pages = vec![page.clone()];
            apply(&page, scheme).apply(&mut doc).expect("套用主题");
            let Element::Connector(connector) = &doc.pages[0].elements[3] else {
                panic!("不是连接线");
            };
            (
                shape_at(&doc.pages[0], 0).style.fill.color.clone(),
                shape_at(&doc.pages[0], 0).style.stroke.color.clone(),
                connector.style.color.clone(),
            )
        };
        let business = find("business").unwrap();
        let light = apply_with(business.default_scheme());
        let dark = apply_with(business.scheme(1).unwrap());
        // 同一套主题的两个方案：填充、描边、连接线各不相同
        assert_eq!(light.0.as_deref(), Some("#e8f1fd"));
        assert_eq!(dark.0.as_deref(), Some("#16243a"));
        assert_ne!(light.1, dark.1);
        assert_ne!(light.2, dark.2);
        assert_eq!(dark.1, "#a9c8f2");
        assert_eq!(dark.2, "#7fabde");
    }

    #[test]
    fn theme_colors_are_grouped_by_base_color_from_light_to_dark() {
        let catalog = catalog();
        for (theme, summary) in THEMES.iter().zip(&catalog) {
            assert_eq!(
                summary.colors.len(),
                theme.default_scheme().accents.len() * THEME_COLOR_VARIANTS.len()
            );
            for scheme in theme.schemes {
                let colors = theme_colors(scheme);
                // 每个基准色一组、每组 5 档：亮 60% / 亮 30% / 原色 / 暗 30% / 暗 45%
                assert_eq!(
                    colors.len(),
                    scheme.accents.len() * THEME_COLOR_VARIANTS.len(),
                    "{} {}",
                    theme.id,
                    scheme.id
                );
                for (group, base) in scheme.accents.iter().enumerate() {
                    let shades = &colors[group * 5..group * 5 + 5];
                    assert_eq!(
                        shades[2], *base,
                        "{} {} 的第 {group} 组原色",
                        theme.id, scheme.id
                    );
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
                        "{} {} 的第 {group} 组不是由亮到暗: {shades:?}",
                        theme.id,
                        scheme.id
                    );
                    for shade in shades {
                        assert!(shade.starts_with('#') && shade.len() == 7, "{shade}");
                    }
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
        let change = apply(&page, find("business").unwrap().default_scheme());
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
        for scheme in THEMES.iter().flat_map(|theme| theme.schemes) {
            let name = scheme.id;
            let catalog = quick_styles(scheme);
            for (kind, presets) in [
                ("图形", &catalog.shape),
                ("连接线", &catalog.connector),
                ("文本框", &catalog.text),
            ] {
                assert!(presets.len() >= 8, "{} 的{kind}类不足 8 套", name);
                let mut ids = std::collections::HashSet::new();
                for preset in presets {
                    assert!(ids.insert(&preset.id), "{} 的{kind}类标识重复", name);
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
                    // 纯色按相对亮度比验证。直接累加 RGB 会把黑字配绿色误判成难读。
                    if preset.fill.kind == FillKind::Solid && preset.fill.opacity == 1.0 {
                        assert!(
                            contrast(luminance(fill).unwrap(), luminance(&preset.text).unwrap())
                                >= 4.5,
                            "{name} {kind} {}: {} on {fill}",
                            preset.id,
                            preset.text
                        );
                        continue;
                    }
                    // 渐变取两端亮度的平均（文字压在渐变的中间）
                    let fill_luma = match &preset.fill.gradient {
                        Some(gradient) => (luma(fill) + luma(&gradient.to)) / 2,
                        None => luma(fill),
                    };
                    assert!(
                        (fill_luma - luma(&preset.text)).abs() >= 300,
                        "{} 的{}类 {}：文字 {:?} 与底色 {fill:?} 太接近",
                        name,
                        kind,
                        preset.id,
                        preset.text
                    );
                }
            }
            // 连接线类只管线条：没有填充面，箭头成对给出
            for preset in &catalog.connector {
                assert_eq!(preset.fill.kind, FillKind::None, "{}", name);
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
                assert!(shape_ids.contains(&family), "{} 缺 {family}", name);
            }
        }
        // 套主题后跟着换：两个主题的同一套预设颜色不同
        let business = quick_styles(find("business").unwrap().default_scheme());
        let warm = quick_styles(find("warm").unwrap().default_scheme());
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
        // 同一套主题的两组方案各有自己的快速样式
        let dark = quick_styles(find("business").unwrap().scheme(1).unwrap());
        assert_eq!(solid_of(&dark).as_deref(), Some("#3f7ed8"));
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
        let change = apply(&page, theme.default_scheme());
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
        let change = apply(&page, theme.default_scheme());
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

    // ---- 图案 / 纹理填充与三种阴影在套主题时的去向 ----

    #[test]
    fn applying_a_theme_recolors_pattern_and_texture_fills_and_keeps_their_style_and_shadows() {
        use crate::engine::model::{Fill, Shadow, ShadowKind, TileStyle};
        let mut page = Page::new("页面-1", crate::engine::model::PageSize::A4_LANDSCAPE);
        let pattern = Shadow {
            shadow_kind: ShadowKind::Inner,
            ..Shadow::default()
        };
        let texture = Shadow {
            shadow_kind: ShadowKind::Perspective,
            blur: 12.0,
            ..Shadow::default()
        };
        for (index, (fill, shadow)) in [
            (
                Fill::pattern(TileStyle::Brick, "#ff0000", "#00ff00"),
                Some(pattern.clone()),
            ),
            (
                Fill::texture(TileStyle::Weave, "#ff0000", "#00ff00"),
                Some(texture.clone()),
            ),
            (
                Fill::pattern(TileStyle::Dots, "#ff0000", "#00ff00"),
                Some(Shadow::default()),
            ),
        ]
        .into_iter()
        .enumerate()
        {
            let mut shape =
                ShapeElement::new(10.0 * index as f64, 0.0, 40.0, 30.0, ShapeKind::Rectangle);
            shape.style.fill = fill;
            shape.style.shadow = shadow;
            page.elements.push(Element::Shape(shape));
        }
        let theme = find("business").unwrap().default_scheme();
        let change = apply(&page, theme);
        let mut doc = crate::engine::model::Document::new(
            "测试",
            crate::engine::model::PageSize::A4_LANDSCAPE,
        );
        doc.pages = vec![page.clone()];
        change.apply(&mut doc).expect("套用主题");
        let page = &doc.pages[0];
        for index in 0..3 {
            let fill = &shape_at(page, index).style.fill;
            // 前景换成主题的线条色，背景换成主题最浅的填充色；样式与种类不动
            assert_eq!(
                fill.color.as_deref(),
                Some("#0b5ed7"),
                "第 {index} 个的前景"
            );
            assert_eq!(
                fill.tile.as_ref().map(|tile| tile.background.as_str()),
                Some("#e8f1fd"),
                "第 {index} 个的背景"
            );
            assert!(fill.tile.is_some());
        }
        assert_eq!(
            (
                shape_at(page, 0).style.fill.kind,
                shape_at(page, 0).style.fill.tile_style(),
            ),
            (FillKind::Pattern, Some(TileStyle::Brick))
        );
        assert_eq!(
            (
                shape_at(page, 1).style.fill.kind,
                shape_at(page, 1).style.fill.tile_style(),
            ),
            (FillKind::Texture, Some(TileStyle::Weave))
        );
        // 阴影连种类带参数都不动
        assert_eq!(shape_at(page, 0).style.shadow, Some(pattern));
        assert_eq!(shape_at(page, 1).style.shadow, Some(texture));
        assert_eq!(
            shape_at(page, 2)
                .style
                .shadow
                .as_ref()
                .map(|shadow| shadow.shadow_kind),
            Some(ShadowKind::Outer)
        );
    }
}
