//! 页面装饰：边框和标题、文字水印。
//!
//! 它们是页面的属性（[`Page::frame`] / [`Page::watermark`]，随页面落库、可撤销），不是元素：
//! 不可点选，不参与对齐 / 吸附 / 全选 / 框选。几何（标题的换行与摆放、水印平铺的每一个位置）
//! 都在这里算好，随场景下发（[`Decoration`]），前端只照着画；导出 SVG 片段用的也是同一份。
//!
//! 画页面的顺序：背景 → 水印 → 边框与标题 → 元素。全部自绘，不依赖图片。

use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::geom::{deg_to_rad, Point};
use super::model::{DashStyle, Page, PageSize, TextAlign, TextStyle, VAlign};
use super::render::{text_svg, TextLine};
use super::shapes::num;
use super::text::{layout_text, TextMeasurer};

/// 边框线离标题块的距离（pt）。
pub const TITLE_GAP: f64 = 6.0;
/// 没有边框时标题块离页边的距离（pt）。
pub const TITLE_MARGIN: f64 = 24.0;
/// 日期与作者那一行的字号相对标题字号的比例。
const TITLE_DETAIL_SCALE: f64 = 0.8;
/// 日期与作者那一行的最小字号（pt）。
const TITLE_DETAIL_MIN_FONT: f64 = 6.0;
/// 相邻两个水印之间的空隙（pt）。
const WATERMARK_GAP: f64 = 32.0;
/// 平铺的水印每行、每列最多这么多个（再密就拉大间距）。
const WATERMARK_MAX_TILES: usize = 32;
/// 水印放不进页面时把字号往下缩，最小缩到这么多（pt）。
const WATERMARK_MIN_FONT: f64 = 8.0;
/// 字号的范围（pt），与功能区的字号一致。
const FONT_SIZE_MIN: f64 = 4.0;
const FONT_SIZE_MAX: f64 = 400.0;
/// 装饰的默认灰（边框线、水印）与默认文字色（标题）：与界面色板 `documentColors.json` 里的同色一致。
const GRAY: &str = "#8c95a6";
const INK: &str = "#515a6e";

/// 页面的「边框和标题」。两者可以只有其一；都画不出东西时等于没有（见 [`PageFrame::sanitized`]）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PageFrame.ts")]
pub struct PageFrame {
    /// 边框；`None` 是只有标题、不画边框。
    #[serde(default)]
    pub border: Option<FrameBorder>,
    /// 标题；`None` 是只有边框。
    #[serde(default)]
    pub title: Option<FrameTitle>,
}

impl Default for PageFrame {
    /// 四边框 + 右下角的标题（文字先空着）。
    fn default() -> Self {
        Self {
            border: Some(FrameBorder::default()),
            title: Some(FrameTitle::default()),
        }
    }
}

impl PageFrame {
    /// 把界面可能送来的越界值收进合法范围，并去掉画不出东西的部分：没有文字（也不带日期
    /// 与作者）的标题；两者都没有时整份边框和标题就是 `None`。
    pub fn sanitized(self) -> Option<Self> {
        let border = self.border.map(|border| border.sanitized());
        let title = self.title.and_then(|title| title.sanitized());
        if border.is_none() && title.is_none() {
            return None;
        }
        Some(Self { border, title })
    }

    /// 这份边框和标题下发给页面的装饰（先边框、后标题）。
    fn decorations(
        &self,
        page: PageSize,
        measurer: &dyn TextMeasurer,
        today: &str,
    ) -> Vec<Decoration> {
        let mut out = Vec::new();
        if let Some(border) = &self.border {
            out.push(border.decoration(page));
        }
        if let Some(title) = &self.title {
            let lines = title_lines(page, self.border.as_ref(), title, measurer, today);
            if !lines.is_empty() {
                out.push(Decoration::Title { lines });
            }
        }
        out
    }
}

/// 页面边框：贴着页边（内缩一段距离）的一圈线。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/FrameBorder.ts")]
pub struct FrameBorder {
    /// 画哪几条边。
    pub sides: FrameSides,
    /// 线色（十六进制 `#rrggbb`）。
    pub color: String,
    /// 线宽（pt）；0 就是没有线。
    pub width: f64,
    /// 线型。
    pub dash: DashStyle,
    /// 边框线离页边的距离（pt）。
    pub inset: f64,
}

impl Default for FrameBorder {
    fn default() -> Self {
        Self {
            sides: FrameSides::All,
            color: GRAY.to_string(),
            width: 1.0,
            dash: DashStyle::Solid,
            inset: 12.0,
        }
    }
}

impl FrameBorder {
    /// 颜色只认 `#rrggbb`，线宽 0–100pt，内缩 0–200pt；不是有限数的退回默认值。
    pub fn sanitized(&self) -> Self {
        Self {
            sides: self.sides,
            color: color_or(&self.color, GRAY),
            width: finite_or(self.width, 1.0).clamp(0.0, 100.0),
            dash: self.dash,
            inset: finite_or(self.inset, 12.0).clamp(0.0, 200.0),
        }
    }

    /// 边框线离页边多远：页面后来改小了、内缩比半个短边还大时，收到框里还剩 2pt 宽。
    pub fn effective_inset(&self, page: PageSize) -> f64 {
        self.inset
            .clamp(0.0, (page.width.min(page.height) / 2.0 - 1.0).max(0.0))
    }

    /// 边框的装饰：页面坐标下的一条路径（四边是闭合的矩形，其余是几条独立的线）。
    fn decoration(&self, page: PageSize) -> Decoration {
        let inset = self.effective_inset(page);
        let (x0, y0, x1, y1) = (
            num(inset),
            num(inset),
            num(page.width - inset),
            num(page.height - inset),
        );
        let path = match self.sides {
            FrameSides::All => format!("M{x0} {y0} H{x1} V{y1} H{x0} Z"),
            FrameSides::TopBottom => format!("M{x0} {y0} H{x1} M{x0} {y1} H{x1}"),
            FrameSides::Top => format!("M{x0} {y0} H{x1}"),
            FrameSides::Bottom => format!("M{x0} {y1} H{x1}"),
        };
        Decoration::Frame {
            path,
            stroke: self.color.clone(),
            stroke_width: self.width.max(0.0),
            stroke_opacity: 1.0,
            stroke_dasharray: super::render::dasharray(self.dash, self.width),
        }
    }
}

/// 边框画哪几条边。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/FrameSides.ts")]
pub enum FrameSides {
    /// 四边。
    #[default]
    All,
    /// 上边和下边。
    TopBottom,
    /// 只有上边。
    Top,
    /// 只有下边。
    Bottom,
}

/// 页面标题：一行（或几行）标题文字，下面可再带一行日期与作者。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/FrameTitle.ts")]
pub struct FrameTitle {
    /// 标题文字；换行符有效，太长时在标题块里自动折行。
    pub text: String,
    /// 标题块摆在页面的什么位置。
    pub position: TitlePosition,
    /// 标题的字号（pt）；日期与作者那一行按它的八成画。
    pub font_size: f64,
    /// 文字颜色（十六进制 `#rrggbb`）。
    pub color: String,
    /// 日期；`None` 不显示。
    #[serde(default)]
    pub date: Option<FrameDate>,
    /// 作者；空字符串不显示。
    #[serde(default)]
    pub author: String,
}

impl Default for FrameTitle {
    fn default() -> Self {
        Self {
            text: String::new(),
            position: TitlePosition::BottomRight,
            font_size: 12.0,
            color: INK.to_string(),
            date: None,
            author: String::new(),
        }
    }
}

impl FrameTitle {
    /// 字号 4–400pt，颜色只认 `#rrggbb`。标题文字、日期与作者都是空的时画不出任何东西，
    /// 是 `None`。
    pub fn sanitized(&self) -> Option<Self> {
        let date = match &self.date {
            Some(FrameDate::Fixed { text }) if text.trim().is_empty() => None,
            other => other.clone(),
        };
        if self.text.trim().is_empty() && date.is_none() && self.author.trim().is_empty() {
            return None;
        }
        Some(Self {
            text: self.text.clone(),
            position: self.position,
            font_size: finite_or(self.font_size, 12.0).clamp(FONT_SIZE_MIN, FONT_SIZE_MAX),
            color: color_or(&self.color, INK),
            date,
            author: self.author.clone(),
        })
    }

    /// 标题下面的那一行：日期与作者，用空格隔开；两者都没有是空串。
    fn detail_line(&self, today: &str) -> String {
        let date = self
            .date
            .as_ref()
            .map(|date| date.text(today))
            .filter(|text| !text.trim().is_empty());
        let author = (!self.author.trim().is_empty()).then(|| self.author.trim().to_string());
        date.into_iter()
            .chain(author)
            .collect::<Vec<_>>()
            .join("  ")
    }
}

/// 标题块的位置。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TitlePosition.ts")]
pub enum TitlePosition {
    /// 左下角，左对齐。
    BottomLeft,
    /// 底部居中。
    #[default]
    BottomCenter,
    /// 右下角，右对齐。
    BottomRight,
    /// 顶部居中。
    TopCenter,
}

impl TitlePosition {
    /// 标题块里每一行的水平对齐。
    fn align(self) -> TextAlign {
        match self {
            Self::BottomLeft => TextAlign::Left,
            Self::BottomCenter | Self::TopCenter => TextAlign::Center,
            Self::BottomRight => TextAlign::Right,
        }
    }

    /// 摆在页面底部（从下往上摞）还是顶部（从上往下摞）。
    fn at_bottom(self) -> bool {
        matches!(
            self,
            Self::BottomLeft | Self::BottomCenter | Self::BottomRight
        )
    }
}

/// 标题里的日期。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "mode", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/FrameDate.ts")]
pub enum FrameDate {
    /// 固定的文字。
    Fixed { text: String },
    /// 画出来那一天的日期（本地日期，`YYYY-MM-DD`）：每次渲染时取，不存进文档。
    Today,
}

impl FrameDate {
    /// 这一行的日期文字。
    fn text(&self, today: &str) -> String {
        match self {
            Self::Fixed { text } => text.clone(),
            Self::Today => today.to_string(),
        }
    }
}

/// 文字水印：铺在页面背景之上、内容之下的大字。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Watermark.ts")]
pub struct Watermark {
    /// 水印文字；换行符有效，不折行。
    pub text: String,
    /// 文字颜色（十六进制 `#rrggbb`）。
    pub color: String,
    /// 不透明度 0–100：0 完全看不见，100 完全不透明。与填充 / 线条的 `opacity` 同义，只是按百分数存。
    pub opacity: f64,
    /// 字号（pt）。
    pub font_size: f64,
    /// 旋转角（度，顺时针）。
    pub rotation: f64,
    /// 排布：平铺满页面，或页面正中一个。
    pub layout: WatermarkLayout,
}

impl Default for Watermark {
    fn default() -> Self {
        Self {
            text: String::new(),
            color: GRAY.to_string(),
            opacity: 15.0,
            font_size: 48.0,
            rotation: -45.0,
            layout: WatermarkLayout::Tile,
        }
    }
}

impl Watermark {
    /// 文字是空白的水印等于没有，是 `None`。不透明度 0–100，字号 4–400pt，颜色只认
    /// `#rrggbb`；不是有限数的退回默认值。旋转角归一到 (−180, 180]。
    pub fn sanitized(self) -> Option<Self> {
        if self.text.trim().is_empty() {
            return None;
        }
        Some(Self {
            text: self.text,
            color: color_or(&self.color, GRAY),
            opacity: finite_or(self.opacity, 15.0).clamp(0.0, 100.0),
            font_size: finite_or(self.font_size, 48.0).clamp(FONT_SIZE_MIN, FONT_SIZE_MAX),
            rotation: half_turn(finite_or(self.rotation, -45.0)),
            layout: self.layout,
        })
    }

    /// 水印的装饰：一个（居中）或一组（平铺）锚点，每个锚点上画同一段旋转过的文字。
    fn decoration(&self, page: PageSize, measurer: &dyn TextMeasurer) -> Option<Decoration> {
        let text = self.text.trim();
        if text.is_empty() {
            return None;
        }
        let mut font_size = self.font_size;
        let (mut lines, block_w, block_h) = watermark_lines(text, &self.color, font_size, measurer);
        let (mut box_w, mut box_h) = rotated_box(block_w, block_h, self.rotation);
        // 一个水印比页面还大（字大、文字长、页面小）：把字号缩到刚好放得下为止（最小 8pt，
        // 四边再留一点），再放不下就只能随页面边缘裁掉
        if box_w > page.width || box_h > page.height {
            font_size = (font_size * (page.width / box_w).min(page.height / box_h) * 0.98)
                .max(WATERMARK_MIN_FONT);
            let (scaled, block_w, block_h) =
                watermark_lines(text, &self.color, font_size, measurer);
            lines = scaled;
            (box_w, box_h) = rotated_box(block_w, block_h, self.rotation);
        }
        let tiles = match self.layout {
            WatermarkLayout::Center => vec![Point::new(page.width / 2.0, page.height / 2.0)],
            WatermarkLayout::Tile => tile_centers(page, box_w, box_h),
        };
        Some(Decoration::Watermark {
            lines,
            tiles,
            rotation: self.rotation,
            opacity: self.opacity / 100.0,
        })
    }
}

/// 水印的排布。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/WatermarkLayout.ts")]
pub enum WatermarkLayout {
    /// 平铺满整页：交错的网格，整体居中，每个水印都完整落在页面里。
    #[default]
    Tile,
    /// 页面正中一个。
    Center,
}

/// 页面装饰的渲染项（页面坐标，pt）。不是元素：前端只照着画，不做命中。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/Decoration.ts")]
pub enum Decoration {
    /// 边框：页面坐标下的一条只描边的路径。
    Frame {
        path: String,
        stroke: String,
        stroke_width: f64,
        stroke_opacity: f64,
        /// SVG `stroke-dasharray` 值；实线为 `None`。
        stroke_dasharray: Option<String>,
    },
    /// 标题块的几行文字（页面坐标）。
    Title { lines: Vec<TextLine> },
    /// 水印：`lines` 以水印块的中心为原点（未旋转），在 `tiles` 的每个锚点（页面坐标）上
    /// 绕锚点转 `rotation` 度各画一遍，整体不透明度 `opacity`（0–1）。
    Watermark {
        lines: Vec<TextLine>,
        tiles: Vec<Point>,
        rotation: f64,
        opacity: f64,
    },
}

/// 页面的全部装饰，按绘制顺序：水印 → 边框 → 标题（背景由调用方先画）。
/// 没有装饰的页面是空数组。
pub fn page_decorations(page: &Page, measurer: &dyn TextMeasurer) -> Vec<Decoration> {
    page_decorations_on(page, measurer, &today())
}

/// [`page_decorations`]，只是「当天」由调用方给（测试里要确定的结果）。
pub fn page_decorations_on(
    page: &Page,
    measurer: &dyn TextMeasurer,
    today: &str,
) -> Vec<Decoration> {
    let mut out = Vec::new();
    if let Some(watermark) = &page.watermark {
        out.extend(watermark.decoration(page.size, measurer));
    }
    if let Some(frame) = &page.frame {
        out.extend(frame.decorations(page.size, measurer, today));
    }
    out
}

/// 把装饰写成 SVG 片段（页面坐标；与界面同一份几何）。
pub fn decorations_svg(decorations: &[Decoration]) -> String {
    if decorations.is_empty() {
        return String::new();
    }
    let mut out = String::from("<g data-canvas=\"decorations\">\n");
    for decoration in decorations {
        let kind = match decoration {
            Decoration::Frame { .. } => "frame",
            Decoration::Title { .. } => "title",
            Decoration::Watermark { .. } => "watermark",
        };
        out.push_str(&format!("<g data-decoration=\"{kind}\">\n"));
        match decoration {
            Decoration::Frame {
                path,
                stroke,
                stroke_width,
                stroke_opacity,
                stroke_dasharray,
            } => {
                out.push_str(&format!(
                    "<path d=\"{}\" fill=\"none\" stroke=\"{}\" stroke-width=\"{}\"{}{}/>\n",
                    escape_xml(path),
                    escape_xml(stroke),
                    num(*stroke_width),
                    opacity_attr("stroke-opacity", *stroke_opacity),
                    dash_attr(stroke_dasharray.as_deref()),
                ));
            }
            Decoration::Title { lines } => {
                for line in lines {
                    out.push_str(&text_svg(line));
                }
            }
            Decoration::Watermark {
                lines,
                tiles,
                rotation,
                opacity,
            } => {
                out.push_str("<g");
                if *opacity != 1.0 {
                    out.push_str(&format!(" opacity=\"{}\"", num(*opacity)));
                }
                out.push_str(">\n");
                for tile in tiles {
                    out.push_str(&format!(
                        "<g transform=\"translate({} {}) rotate({})\">",
                        num(tile.x),
                        num(tile.y),
                        num(*rotation)
                    ));
                    for line in lines {
                        out.push_str(&text_svg(line));
                    }
                    out.push_str("</g>\n");
                }
                out.push_str("</g>\n");
            }
        }
        out.push_str("</g>\n");
    }
    out.push_str("</g>\n");
    out
}

/// 是不是 `#rrggbb` 形式的颜色（统一成小写）；不是就退回 `fallback`。
fn color_or(value: &str, fallback: &str) -> String {
    let hex = value.strip_prefix('#').unwrap_or("");
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        value.to_ascii_lowercase()
    } else {
        fallback.to_string()
    }
}

/// 不是有限数就用 `fallback`。
fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

/// 角度归一到 (−180, 180]：转一整圈还是同一个角度，−45 存进去读出来还是 −45。
fn half_turn(degrees: f64) -> f64 {
    let mut angle = degrees % 360.0;
    if angle <= -180.0 {
        angle += 360.0;
    } else if angle > 180.0 {
        angle -= 360.0;
    }
    angle
}

/// 标题块能占的区域（页面坐标）：有边框时在边框线内侧留一段距离，没有边框时离页边一段距离。
/// 页面太窄 / 太矮时左右（上下）各让到一半，标题块至少还有 1pt 宽（高）。
fn title_box(page: PageSize, border: Option<&FrameBorder>) -> (f64, f64, f64, f64) {
    let inset = border.map_or(TITLE_MARGIN, |border| {
        border.effective_inset(page) + TITLE_GAP
    });
    let left = inset.min((page.width / 2.0 - 0.5).max(0.0));
    let top = inset.min((page.height / 2.0 - 0.5).max(0.0));
    (left, top, page.width - left, page.height - top)
}

/// 标题块的文字行（页面坐标）。块里从上到下先是标题文字（太长就折行），再是日期与作者那一行
/// （字号小一些）；底部的位置让最后一行贴着区域的下边，顶部的位置让第一行贴着上边。
fn title_lines(
    page: PageSize,
    border: Option<&FrameBorder>,
    title: &FrameTitle,
    measurer: &dyn TextMeasurer,
    today: &str,
) -> Vec<TextLine> {
    let (left, top, right, bottom) = title_box(page, border);
    let width = (right - left).max(1.0);
    let align = title.position.align();
    let base = TextStyle {
        font_size: title.font_size,
        color: title.color.clone(),
        align,
        v_align: VAlign::Top,
        ..TextStyle::default()
    };
    // 从上到下排好的行，各带自己的样式
    let mut rows: Vec<(String, TextStyle)> = Vec::new();
    if !title.text.trim().is_empty() {
        let laid = layout_text(measurer, &base, &title.text, width);
        rows.extend(laid.lines.into_iter().map(|line| (line, base.clone())));
    }
    let detail = title.detail_line(today);
    if !detail.is_empty() {
        let mut style = base.clone();
        style.font_size = (title.font_size * TITLE_DETAIL_SCALE).max(TITLE_DETAIL_MIN_FONT);
        let laid = layout_text(measurer, &style, &detail, width);
        rows.extend(laid.lines.into_iter().map(|line| (line, style.clone())));
    }
    let heights: Vec<f64> = rows
        .iter()
        .map(|(_, style)| measurer.line_height(style))
        .collect();
    let total: f64 = heights.iter().sum();
    let mut y = if title.position.at_bottom() {
        bottom - total
    } else {
        top
    };
    let anchor = match align {
        TextAlign::Left | TextAlign::Justify => left,
        TextAlign::Right => right,
        TextAlign::Center => (left + right) / 2.0,
    };
    rows.into_iter()
        .zip(heights)
        .map(|((content, style), height)| {
            let width = measurer.measure(&style, &content);
            let line = TextLine {
                content,
                x: match align {
                    TextAlign::Center => anchor - width / 2.,
                    TextAlign::Right => anchor - width,
                    TextAlign::Left | TextAlign::Justify => anchor,
                },
                y: y + height / 2.0,
                width,
                rotation: None,
                baseline_shift: 0.0,
                highlight: None,
                style,
            };
            y += height;
            line
        })
        .collect()
}

/// 水印的一段文字（不折行），以块的中心为原点；连带块在未旋转时占的宽高。
fn watermark_lines(
    text: &str,
    color: &str,
    font_size: f64,
    measurer: &dyn TextMeasurer,
) -> (Vec<TextLine>, f64, f64) {
    let style = TextStyle {
        font_size,
        color: color.to_string(),
        align: TextAlign::Center,
        v_align: VAlign::Middle,
        ..TextStyle::default()
    };
    let laid = layout_text(measurer, &style, text, f64::INFINITY);
    let line_height = laid.line_height;
    let block_h = line_height * laid.lines.len() as f64;
    let lines = laid
        .lines
        .into_iter()
        .zip(laid.widths)
        .enumerate()
        .map(|(index, (content, width))| TextLine {
            content,
            x: -width / 2.,
            y: (index as f64 + 0.5) * line_height - block_h / 2.0,
            width,
            rotation: None,
            baseline_shift: 0.0,
            highlight: None,
            style: style.clone(),
        })
        .collect();
    (lines, laid.width, block_h)
}

/// 宽 `w` 高 `h` 的块绕中心转 `degrees` 之后的轴对齐外接框。
fn rotated_box(w: f64, h: f64, degrees: f64) -> (f64, f64) {
    let (sin, cos) = deg_to_rad(degrees).sin_cos();
    (
        ((w * cos).abs() + (h * sin).abs()).max(1e-3),
        ((w * sin).abs() + (h * cos).abs()).max(1e-3),
    )
}

/// 平铺的锚点（页面坐标）：交错网格，奇数行右移半格并少一个，整体在页面上居中。
/// 格距 = 旋转后的外接框 + 空隙，所以相邻水印的外接框不重叠；网格比页面窄 / 矮的那部分
/// 两边均分，每个水印都完整落在页面里。
fn tile_centers(page: PageSize, box_w: f64, box_h: f64) -> Vec<Point> {
    // 某个方向上排几个、格距多大：放得下就按「外接框 + 空隙」排，太密就拉大格距、最多排满上限
    //（末尾多留一格，浮点误差也不会把最后一个排出页面）
    let fit = |free: f64, step: f64| -> (usize, f64) {
        let raw = (free / step).floor() as usize + 1;
        if raw > WATERMARK_MAX_TILES {
            (WATERMARK_MAX_TILES, free / WATERMARK_MAX_TILES as f64)
        } else {
            (raw, step)
        }
    };
    let (cols, step_x) = fit((page.width - box_w).max(0.0), box_w + WATERMARK_GAP);
    let (rows, step_y) = fit((page.height - box_h).max(0.0), box_h + WATERMARK_GAP);
    let left = (page.width - ((cols - 1) as f64 * step_x + box_w)) / 2.0;
    let top = (page.height - ((rows - 1) as f64 * step_y + box_h)) / 2.0;
    let mut tiles = Vec::with_capacity(cols * rows);
    for row in 0..rows {
        // 奇数行：右移半格、少画一个——正好嵌在上下两行的水印之间，也不会伸出页面
        let (count, x0) = if row % 2 == 1 && cols > 1 {
            (cols - 1, left + step_x / 2.0)
        } else {
            (cols, left)
        };
        for column in 0..count {
            tiles.push(Point::new(
                x0 + column as f64 * step_x + box_w / 2.0,
                top + row as f64 * step_y + box_h / 2.0,
            ));
        }
    }
    tiles
}

/// 不透明度不是 1 时才写属性。
fn opacity_attr(name: &str, opacity: f64) -> String {
    if opacity != 1.0 {
        format!(" {name}=\"{}\"", num(opacity))
    } else {
        String::new()
    }
}

fn dash_attr(dasharray: Option<&str>) -> String {
    dasharray
        .map(|dash| format!(" stroke-dasharray=\"{}\"", escape_xml(dash)))
        .unwrap_or_default()
}

fn escape_xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// 本地日期，`YYYY-MM-DD`（标题里的「当天」）。问的是操作系统的本地时区；问不到（理论上
/// 不会）时按 UTC 算。
pub fn today() -> String {
    let Ok(passed) = SystemTime::now().duration_since(UNIX_EPOCH) else {
        return String::new();
    };
    let [year, month, day, ..] = local_parts(passed.as_secs());
    format!("{year:04}-{month:02}-{day:02}")
}

pub(super) fn local_parts(secs: u64) -> [i32; 6] {
    #[cfg(any(unix, windows))]
    let local = local_date_from(secs);
    #[cfg(not(any(unix, windows)))]
    let local: Option<[i32; 6]> = None;
    local.unwrap_or_else(|| {
        let days = (secs / 86_400) as i64;
        let (year, month, day) = civil_from_days(days);
        [
            year,
            month as i32,
            day as i32,
            ((days + 4) % 7) as i32,
            ((secs / 3600) % 24) as i32,
            ((secs / 60) % 60) as i32,
        ]
    })
}

/// Unix 秒数对应的本地年月日（问操作系统的 C 库；失败返回 `None`）。
#[cfg(any(unix, windows))]
fn local_date_from(secs: u64) -> Option<[i32; 6]> {
    #[cfg(unix)]
    // SAFETY: `tm` 是一块按 `libc::tm` 大小清零的合法内存；`localtime_r` 只写这一块、不保存
    // 指针，也不动全局状态（带 `_r` 的可重入版本），什么时候调都行。
    unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        let time: libc::time_t = secs.try_into().ok()?;
        if libc::localtime_r(&time, &mut tm).is_null() {
            return None;
        }
        Some(civil_of(&tm))
    }
    #[cfg(windows)]
    // SAFETY: 同上，`localtime_s` 是 `_s` 后缀的可重入版本，只写传入的那块内存。
    unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        let time: libc::time_t = i64::try_from(secs).ok()?.try_into().ok()?;
        if libc::localtime_s(&mut tm, &time) != 0 {
            return None;
        }
        Some(civil_of(&tm))
    }
}

/// `struct tm` 里的年月日（它的年份从 1900 数起、月份从 0 数起）。
#[cfg(any(unix, windows))]
fn civil_of(tm: &libc::tm) -> [i32; 6] {
    [
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday,
        tm.tm_wday,
        tm.tm_hour,
        tm.tm_min,
    ]
}

/// Unix 纪元起第 `days` 天（UTC）是哪一年哪一月哪一日。闰年按公历规则算。
fn civil_from_days(days: i64) -> (i32, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = if m <= 2 { y + 1 } else { y };
    (
        i32::try_from(year).unwrap_or(i32::MAX),
        u32::try_from(m).unwrap_or(1),
        u32::try_from(d).unwrap_or(1),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::text::FakeMeasurer;

    const A4: PageSize = PageSize::A4_LANDSCAPE;
    const TODAY: &str = "2026-12-20";
    type Box4 = (f64, f64, f64, f64);

    fn page_with(frame: Option<PageFrame>, watermark: Option<Watermark>) -> Page {
        Page {
            frame,
            watermark,
            ..Page::new("页面-1", A4)
        }
    }

    fn frame_title() -> FrameTitle {
        FrameTitle {
            text: "流程说明".to_string(),
            font_size: 12.0,
            date: Some(FrameDate::Today),
            author: "张三".to_string(),
            ..FrameTitle::default()
        }
    }

    fn decorations_of(frame: Option<PageFrame>, watermark: Option<Watermark>) -> Vec<Decoration> {
        page_decorations_on(&page_with(frame, watermark), &FakeMeasurer, TODAY)
    }

    /// 装饰里的标题行。
    fn title_lines_of(decorations: &[Decoration]) -> &[TextLine] {
        let Some(Decoration::Title { lines }) = decorations
            .iter()
            .find(|decoration| matches!(decoration, Decoration::Title { .. }))
        else {
            panic!("没有标题装饰: {decorations:?}");
        };
        lines
    }

    /// 水印装饰的（旋转角、不透明度、每个锚点上那块文字的轴对齐外接框）。
    fn watermark_of(decorations: &[Decoration]) -> (f64, f64, Vec<Box4>) {
        let Some(Decoration::Watermark {
            lines,
            tiles,
            rotation,
            opacity,
        }) = decorations
            .iter()
            .find(|decoration| matches!(decoration, Decoration::Watermark { .. }))
        else {
            panic!("没有水印装饰: {decorations:?}");
        };
        // 文字以块中心为原点、各行居中：块宽是最宽一行，块高是行高 × 行数
        let block_w = lines.iter().map(|line| line.width).fold(0.0, f64::max);
        let block_h = FakeMeasurer.line_height(&lines[0].style) * lines.len() as f64;
        let (box_w, box_h) = rotated_box(block_w, block_h, *rotation);
        let boxes = tiles
            .iter()
            .map(|tile| {
                (
                    tile.x - box_w / 2.0,
                    tile.y - box_h / 2.0,
                    tile.x + box_w / 2.0,
                    tile.y + box_h / 2.0,
                )
            })
            .collect();
        (*rotation, *opacity, boxes)
    }

    /// 文字行在页面坐标下占的框（按行首、行宽与行高算）。
    fn line_box(line: &TextLine) -> Box4 {
        let height = FakeMeasurer.line_height(&line.style);
        let (left, right) = (line.x, line.x + line.width);
        (left, line.y - height / 2.0, right, line.y + height / 2.0)
    }

    fn assert_inside(inner: Box4, outer: Box4, what: &str) {
        let (x0, y0, x1, y1) = inner;
        let (ox0, oy0, ox1, oy1) = outer;
        assert!(
            x0 >= ox0 - 1e-6 && y0 >= oy0 - 1e-6 && x1 <= ox1 + 1e-6 && y1 <= oy1 + 1e-6,
            "{what} {inner:?} 越出了 {outer:?}"
        );
    }

    const PAGE_BOX: Box4 = (0.0, 0.0, A4.width, A4.height);

    #[test]
    fn frame_and_watermark_roundtrip_through_json_and_old_pages_read_without_them() {
        let page = page_with(
            Some(PageFrame {
                border: Some(FrameBorder {
                    sides: FrameSides::TopBottom,
                    color: "#123456".to_string(),
                    width: 1.5,
                    dash: DashStyle::Dash,
                    inset: 9.0,
                }),
                title: Some(frame_title()),
            }),
            Some(Watermark {
                text: "草稿".to_string(),
                ..Watermark::default()
            }),
        );
        let json = serde_json::to_string(&page).expect("serialize");
        assert!(json.contains(r#""sides":"top_bottom""#), "{json}");
        assert!(json.contains(r#""date":{"mode":"today"}"#), "{json}");
        assert!(json.contains(r#""rotation":-45.0"#), "{json}");
        let back: Page = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, page);

        // 这两个字段出现之前存下的文档：没有它们，读进来就是没有边框和标题、没有水印
        let mut old = serde_json::to_value(&page).expect("serialize");
        let object = old.as_object_mut().expect("object");
        object.remove("frame");
        object.remove("watermark");
        let back: Page = serde_json::from_value(old).expect("deserialize old page");
        assert_eq!(back.frame, None);
        assert_eq!(back.watermark, None);

        // 边框和标题里的两项、标题里的日期与作者都可以缺
        let only_border: PageFrame = serde_json::from_value(serde_json::json!({
            "border": { "sides": "all", "color": "#191919", "width": 1.0, "dash": "solid", "inset": 8.0 }
        }))
        .expect("deserialize");
        assert_eq!(only_border.title, None);
        let title: FrameTitle = serde_json::from_value(serde_json::json!({
            "text": "标题", "position": "top_center", "font_size": 14.0, "color": "#191919"
        }))
        .expect("deserialize");
        assert_eq!(title.date, None);
        assert_eq!(title.author, "");
        let date: FrameDate =
            serde_json::from_value(serde_json::json!({ "mode": "fixed", "text": "2026-01-01" }))
                .expect("deserialize");
        assert_eq!(
            date,
            FrameDate::Fixed {
                text: "2026-01-01".to_string()
            }
        );
    }

    #[test]
    fn sanitizing_clamps_out_of_range_values_and_drops_invisible_parts() {
        let border = FrameBorder {
            color: "red".to_string(),
            width: f64::NAN,
            inset: 1_000.0,
            ..FrameBorder::default()
        }
        .sanitized();
        assert_eq!(border.color, GRAY, "不是 #rrggbb 的颜色退回默认");
        assert_eq!(border.width, 1.0, "非有限数退回默认");
        assert_eq!(border.inset, 200.0, "内缩最多 200pt");

        // 没有文字、日期与作者的标题画不出来；只剩它一份时整份就是没有
        let blank = PageFrame {
            border: None,
            title: Some(FrameTitle::default()),
        };
        assert_eq!(blank.sanitized(), None);
        // 固定日期是空白：等于没有日期；这時还有作者就还画得出来
        let blank_date = PageFrame {
            border: None,
            title: Some(FrameTitle {
                date: Some(FrameDate::Fixed {
                    text: "  ".to_string(),
                }),
                ..FrameTitle::default()
            }),
        };
        assert_eq!(blank_date.sanitized(), None);
        let dated = PageFrame {
            border: None,
            title: Some(FrameTitle {
                date: Some(FrameDate::Fixed {
                    text: "  ".to_string(),
                }),
                author: "张三".to_string(),
                ..FrameTitle::default()
            }),
        }
        .sanitized()
        .expect("有作者");
        assert_eq!(dated.title.expect("标题").date, None);

        let watermark = Watermark {
            opacity: 150.0,
            font_size: 0.0,
            rotation: 190.0,
            color: "#ABCDEF".to_string(),
            text: "草稿".to_string(),
            ..Watermark::default()
        }
        .sanitized()
        .expect("有文字");
        assert_eq!(watermark.opacity, 100.0);
        assert_eq!(watermark.font_size, FONT_SIZE_MIN);
        assert_eq!(watermark.rotation, -170.0, "旋转角归一到 (−180, 180]");
        assert_eq!(watermark.color, "#abcdef", "颜色统一成小写");
        assert_eq!(
            Watermark {
                text: "   ".to_string(),
                ..Watermark::default()
            }
            .sanitized(),
            None,
            "空白文字的水印等于没有"
        );
    }

    #[test]
    fn angles_normalize_to_half_a_turn_without_moving_the_default() {
        assert_eq!(half_turn(-45.0), -45.0);
        assert_eq!(half_turn(315.0), -45.0);
        assert_eq!(half_turn(180.0), 180.0);
        assert_eq!(half_turn(-180.0), 180.0);
        assert_eq!(half_turn(725.0), 5.0);
    }

    #[test]
    fn title_sits_inside_the_border_for_every_position() {
        let inset = 12.0;
        for position in [
            TitlePosition::BottomLeft,
            TitlePosition::BottomCenter,
            TitlePosition::BottomRight,
            TitlePosition::TopCenter,
        ] {
            let title = FrameTitle {
                position,
                ..frame_title()
            };
            let with_border = decorations_of(
                Some(PageFrame {
                    border: Some(FrameBorder::default()),
                    title: Some(title.clone()),
                }),
                None,
            );
            // 边框在前、标题在后
            assert!(matches!(with_border[0], Decoration::Frame { .. }));
            let lines = title_lines_of(&with_border);
            // 标题一行 + 日期与作者一行：日期取渲染当天，作者跟在后面
            assert_eq!(lines.len(), 2, "{position:?}");
            assert_eq!(lines[0].content, "流程说明");
            assert_eq!(lines[1].content, format!("{TODAY}  张三"));
            assert!(
                (FakeMeasurer.line_height(&lines[1].style) - 12.0 * TITLE_DETAIL_SCALE * 1.2).abs()
                    < 1e-9,
                "日期与作者那一行字号小一些"
            );
            // 整个标题块落在边框线内侧（再往里留一段距离），不出页面
            let inner = (
                inset + TITLE_GAP / 2.0,
                inset + TITLE_GAP / 2.0,
                A4.width - inset - TITLE_GAP / 2.0,
                A4.height - inset - TITLE_GAP / 2.0,
            );
            for line in lines {
                assert_inside(line_box(line), inner, &format!("{position:?} 的标题行"));
                assert_inside(line_box(line), PAGE_BOX, "标题行不出页面");
            }
            // 靠着它该靠的那条边：底部的位置最后一行贴着下边框的内侧，顶部第一行贴着上边框的内侧
            let first = line_box(&lines[0]);
            let last = line_box(lines.last().expect("有行"));
            if position.at_bottom() {
                assert!(
                    (last.3 - (A4.height - inset - TITLE_GAP)).abs() < 1e-6,
                    "{position:?}"
                );
            } else {
                assert!((first.1 - (inset + TITLE_GAP)).abs() < 1e-6, "{position:?}");
            }
            // 水平方向：左对齐贴左边框内侧，右对齐贴右边框内侧，居中的落在页面中线上
            match position.align() {
                TextAlign::Left | TextAlign::Justify => {
                    assert!((first.0 - (inset + TITLE_GAP)).abs() < 1e-6)
                }
                TextAlign::Right => {
                    assert!((first.2 - (A4.width - inset - TITLE_GAP)).abs() < 1e-6)
                }
                TextAlign::Center => {
                    assert!((lines[0].x + lines[0].width / 2.0 - A4.width / 2.0).abs() < 1e-6)
                }
            }

            // 没有边框：标题块离页边一段距离
            let plain = decorations_of(
                Some(PageFrame {
                    border: None,
                    title: Some(title),
                }),
                None,
            );
            let lines = title_lines_of(&plain);
            let margin_box = (
                TITLE_MARGIN,
                TITLE_MARGIN,
                A4.width - TITLE_MARGIN,
                A4.height - TITLE_MARGIN,
            );
            for line in lines {
                assert_inside(line_box(line), margin_box, "没有边框时标题离页边的距离");
            }
        }
    }

    #[test]
    fn long_title_wraps_inside_the_title_box() {
        let title = FrameTitle {
            text: "这是一段很长很长很长很长很长很长很长很长的标题".to_string(),
            position: TitlePosition::BottomCenter,
            ..FrameTitle::default()
        };
        let decorations = decorations_of(
            Some(PageFrame {
                border: Some(FrameBorder {
                    inset: 300.0,
                    ..FrameBorder::default()
                }),
                title: Some(title),
            }),
            None,
        );
        let lines = title_lines_of(&decorations);
        assert!(lines.len() > 1, "放不下就折行");
        // 内缩 300：标题块只有 842 − 2 × 306 = 230pt 宽
        for line in lines {
            let (x0, _, x1, _) = line_box(line);
            assert!(x0 >= 300.0 + TITLE_GAP - 1e-6 && x1 <= A4.width - 300.0 - TITLE_GAP + 1e-6);
        }
    }

    #[test]
    fn fixed_date_text_is_used_as_is_and_blank_parts_are_left_out() {
        let title = FrameTitle {
            text: "标题".to_string(),
            date: Some(FrameDate::Fixed {
                text: "二〇二六年一月".to_string(),
            }),
            author: String::new(),
            ..FrameTitle::default()
        };
        let decorations = decorations_of(
            Some(PageFrame {
                border: None,
                title: Some(title),
            }),
            None,
        );
        let lines = title_lines_of(&decorations);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[1].content, "二〇二六年一月");

        // 只有作者、没有标题文字也没有日期：就一行作者
        let decorations = decorations_of(
            Some(PageFrame {
                border: None,
                title: Some(FrameTitle {
                    author: "李四".to_string(),
                    ..FrameTitle::default()
                }),
            }),
            None,
        );
        let lines = title_lines_of(&decorations);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].content, "李四");
    }

    #[test]
    fn a_page_without_decorations_has_none() {
        assert!(decorations_of(None, None).is_empty());
        // 边框和标题只有标题、标题又是空白（没有文字、日期与作者）：什么都没有
        assert!(decorations_of(
            Some(PageFrame {
                border: None,
                title: Some(FrameTitle::default()),
            }),
            None
        )
        .is_empty());
    }

    #[test]
    fn tiled_watermark_covers_the_page_without_leaving_it() {
        let decorations = decorations_of(
            None,
            Some(Watermark {
                text: "草稿".to_string(),
                ..Watermark::default()
            }),
        );
        let (rotation, opacity, boxes) = watermark_of(&decorations);
        assert_eq!(rotation, -45.0);
        assert!((opacity - 0.15).abs() < 1e-9, "不透明度按 0–1 下发");
        // 48pt 的两个字：块 96×57.6，转 45° 后外接框约 108.6；A4 横向排得下 6 列 4 行，奇数行少一个
        assert_eq!(boxes.len(), 6 + 5 + 6 + 5, "交错网格");

        // 不出页：每个水印（连旋转后的外接框）都完整落在页面里
        for (index, tile) in boxes.iter().enumerate() {
            assert_inside(*tile, PAGE_BOX, &format!("第 {index} 个水印"));
        }
        // 铺满：最外一圈的水印离四条页边都不超过半格（40pt）
        let min_x = boxes.iter().map(|b| b.0).fold(f64::MAX, f64::min);
        let max_x = boxes.iter().map(|b| b.2).fold(0.0, f64::max);
        let min_y = boxes.iter().map(|b| b.1).fold(f64::MAX, f64::min);
        let max_y = boxes.iter().map(|b| b.3).fold(0.0, f64::max);
        assert!(min_x <= 40.0, "左边 {min_x}");
        assert!(max_x >= A4.width - 40.0, "右边 {max_x}");
        assert!(min_y <= 40.0, "上边 {min_y}");
        assert!(max_y >= A4.height - 40.0, "下边 {max_y}");
        // 整体居中：左右、上下的留白相等
        assert!((min_x - (A4.width - max_x)).abs() < 1e-6);
        assert!((min_y - (A4.height - max_y)).abs() < 1e-6);
        // 互不重叠：任意两个外接框都分开（交错行上下错开半格，行距够大）
        for (i, a) in boxes.iter().enumerate() {
            for b in &boxes[i + 1..] {
                let apart = a.2 <= b.0 + 1e-6
                    || b.2 <= a.0 + 1e-6
                    || a.3 <= b.1 + 1e-6
                    || b.3 <= a.1 + 1e-6;
                assert!(apart, "第 {i} 个水印与另一个重叠: {a:?} {b:?}");
            }
        }
    }

    #[test]
    fn tiled_watermark_stays_inside_a_narrow_page_and_caps_the_count_on_a_huge_one() {
        let narrow = PageSize {
            width: 300.0,
            height: 500.0,
        };
        let page = Page {
            watermark: Some(Watermark {
                text: "副本".to_string(),
                ..Watermark::default()
            }),
            ..Page::new("窄页", narrow)
        };
        let decorations = page_decorations_on(&page, &FakeMeasurer, TODAY);
        let (_, _, boxes) = watermark_of(&decorations);
        assert!(boxes.len() >= 2, "窄页也铺得下几个");
        for (index, tile) in boxes.iter().enumerate() {
            assert_inside(
                *tile,
                (0.0, 0.0, narrow.width, narrow.height),
                &format!("窄页第 {index} 个水印"),
            );
        }

        // 很大的页面 + 很小的水印：每个方向最多 32 个，不会排出成千上万个
        let huge = PageSize {
            width: 20_000.0,
            height: 20_000.0,
        };
        let page = Page {
            watermark: Some(Watermark {
                text: "1".to_string(),
                font_size: 4.0,
                rotation: 0.0,
                ..Watermark::default()
            }),
            ..Page::new("大页", huge)
        };
        let decorations = page_decorations_on(&page, &FakeMeasurer, TODAY);
        let (_, _, boxes) = watermark_of(&decorations);
        assert_eq!(boxes.len(), 32 * 32 - 16, "32 行，奇数行各少一个");
        for (index, tile) in boxes.iter().enumerate() {
            assert_inside(
                *tile,
                (0.0, 0.0, huge.width, huge.height),
                &format!("大页第 {index} 个水印"),
            );
        }
    }

    #[test]
    fn centred_watermark_is_one_tile_in_the_middle_of_the_page() {
        let decorations = decorations_of(
            None,
            Some(Watermark {
                text: "内部资料".to_string(),
                layout: WatermarkLayout::Center,
                rotation: -30.0,
                ..Watermark::default()
            }),
        );
        let (rotation, _, boxes) = watermark_of(&decorations);
        assert_eq!(rotation, -30.0);
        assert_eq!(boxes.len(), 1, "居中只有一个");
        let (x0, y0, x1, y1) = boxes[0];
        assert!(((x0 + x1) / 2.0 - A4.width / 2.0).abs() < 1e-6, "水平居中");
        assert!(((y0 + y1) / 2.0 - A4.height / 2.0).abs() < 1e-6, "垂直居中");
    }

    #[test]
    fn watermark_bigger_than_the_page_is_scaled_down_to_fit() {
        let decorations = decorations_of(
            None,
            Some(Watermark {
                text: "很长的水印文字很长很长很长很长很长".to_string(),
                font_size: 300.0,
                ..Watermark::default()
            }),
        );
        let Some(Decoration::Watermark { lines, .. }) = decorations.first() else {
            panic!("应有水印装饰: {decorations:?}");
        };
        assert!(lines[0].style.font_size < 300.0, "字号缩小了");
        assert!(lines[0].style.font_size >= WATERMARK_MIN_FONT);
        let (_, _, boxes) = watermark_of(&decorations);
        for (index, tile) in boxes.iter().enumerate() {
            assert_inside(*tile, PAGE_BOX, &format!("缩小后第 {index} 个水印"));
        }
    }

    #[test]
    fn a_page_shrunk_after_the_border_was_set_keeps_the_border_inside() {
        let page = Page {
            frame: Some(PageFrame {
                border: Some(FrameBorder {
                    inset: 200.0,
                    ..FrameBorder::default()
                }),
                title: None,
            }),
            ..Page::new(
                "小页",
                PageSize {
                    width: 100.0,
                    height: 80.0,
                },
            )
        };
        let decorations = page_decorations_on(&page, &FakeMeasurer, TODAY);
        let Some(Decoration::Frame { path, .. }) = decorations.first() else {
            panic!("应有边框: {decorations:?}");
        };
        // 半个短边是 40：内缩收到 39，框里还剩 2pt 宽
        assert_eq!(path, "M39 39 H61 V41 H39 Z");
    }

    #[test]
    fn decorations_svg_writes_watermark_then_frame_then_title() {
        let svg = decorations_svg(&decorations_of(
            Some(PageFrame {
                border: Some(FrameBorder {
                    sides: FrameSides::Bottom,
                    dash: DashStyle::Dash,
                    ..FrameBorder::default()
                }),
                title: Some(frame_title()),
            }),
            Some(Watermark {
                text: "草稿".to_string(),
                ..Watermark::default()
            }),
        ));
        // 顺序：水印 → 边框 → 标题（背景由调用方先画）
        let watermark = svg.find("<g opacity=\"0.15\">").expect("水印");
        let frame = svg
            .find("<path d=\"M12 583 H830\" fill=\"none\" stroke=\"#8c95a6\" stroke-width=\"1\" stroke-dasharray=\"4 3\"/>")
            .expect("边框");
        let title = svg.find(">流程说明</text>").expect("标题");
        assert!(watermark < frame && frame < title, "{svg}");
        assert!(svg.contains("rotate(-45)"), "{svg}");
        assert!(svg.contains(">2026-12-20  张三</text>"), "{svg}");
        // 文字里的特殊字符会被转义
        let escaped = decorations_svg(&page_decorations_on(
            &page_with(
                None,
                Some(Watermark {
                    text: "A&B <C>".to_string(),
                    layout: WatermarkLayout::Center,
                    ..Watermark::default()
                }),
            ),
            &FakeMeasurer,
            TODAY,
        ));
        assert!(escaped.contains(">A&amp;B &lt;C&gt;</text>"), "{escaped}");
    }

    #[test]
    fn civil_dates_count_from_the_epoch_and_today_is_an_iso_date() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20_454), (2026, 1, 1));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
        assert_eq!(civil_from_days(-1), (1969, 12, 31));
        // 2100 年不是闰年：2100-02-28 的下一天是 03-01（2081 年里每 4 年一闰、1700 / 1800 / 1900 不是）
        let today = today();
        let bytes = today.as_bytes();
        assert_eq!(bytes.len(), 10, "{today}");
        assert_eq!((bytes[4], bytes[7]), (b'-', b'-'), "{today}");
        assert!(
            bytes.iter().all(|b| b.is_ascii_digit() || *b == b'-'),
            "{today}"
        );
    }
}
