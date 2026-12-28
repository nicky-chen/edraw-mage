//! 页码和日期存格式，绘制时按文档页序与本地日期求值。只生成装饰，不影响元素数和选区。
use super::decoration::{local_parts, page_decorations, Decoration};
use super::model::{Page, TextAlign, TextStyle};
use super::render::TextLine;
use super::text::TextMeasurer;
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};
use ts_rs::TS;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PageNumberStyle.ts")]
pub enum PageNumberStyle {
    Decimal,
    Total,
    Label,
    Tilde,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PageDateSource.ts")]
pub enum PageDateSource {
    Created,
    Current,
    Edited,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/PageDatePosition.ts")]
pub enum PageDatePosition {
    TopLeft,
    TopCenter,
    TopRight,
    BottomLeft,
    BottomCenter,
    BottomRight,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PageFields.ts")]
pub struct PageFields {
    pub number: Option<PageNumberStyle>,
    pub align: TextAlign,
    pub date: Option<PageDateSource>,
    pub format: u8,
    pub position: PageDatePosition,
}

#[derive(Clone, Debug)]
pub struct FieldContext {
    pub index: usize,
    pub count: usize,
    pub created: u64,
    pub edited: u64,
    pub now: u64,
    /// 文档标题（文字占位符 `%title%` 用）。`Default` 是空串。
    pub title: String,
}

impl Default for FieldContext {
    fn default() -> Self {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        Self {
            index: 0,
            count: 1,
            created: now,
            edited: now,
            now,
            title: String::new(),
        }
    }
}

fn format_date([y, m, d, w, h, min]: [i32; 6], format: u8) -> String {
    let yy = y % 100;
    let month = [
        "", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二",
    ][m as usize];
    let day = ["日", "一", "二", "三", "四", "五", "六"][w as usize];
    match format {
        1 | 7 => format!("{d:02}/{m:02}/{y:04}"),
        2 => format!("{d:02}/{m:02}/{y:04} {h:02}:{min:02}"),
        3 | 10 => format!("{d:02}.{m:02}.{y:04}"),
        4 => format!("{y:04}/{m:02}/{d:02}"),
        5 => format!("{m:02}/{d:02}/{y:04}"),
        6 => format!("{m:02}/{d:02}/{yy:02}"),
        8 => format!("{d:02}/{m:02}/{yy:02}"),
        9 => format!("{m:02}.{d:02}.{y:04}"),
        11 => format!("{yy:02}-{m:02}-{d:02}"),
        12 => format!("{m:02}-{d:02}-{yy:02}"),
        13 => format!("{month}月 {d},{y}"),
        14 => format!("星期{day},{month}月 {d},{y}"),
        15 => format!("{d} {month}月 {y}"),
        16 => format!("{d}-{m}月-{yy:02}"),
        17 => format!("{m}月.{d},{yy:02}"),
        _ => format!("{y:04}-{m:02}-{d:02}"),
    }
}

impl FieldContext {
    pub fn date_labels(&self, source: Option<PageDateSource>) -> Vec<String> {
        let parts = local_parts(self.timestamp(source));
        (0..18).map(|i| format_date(parts, i)).collect()
    }
    fn timestamp(&self, source: Option<PageDateSource>) -> u64 {
        match source {
            Some(PageDateSource::Created) => self.created,
            Some(PageDateSource::Edited) => self.edited,
            _ => self.now,
        }
    }
    pub fn decorations(&self, page: &Page, measurer: &dyn TextMeasurer) -> Vec<Decoration> {
        let mut out = page_decorations(page, measurer);
        let Some(fields) = &page.fields else {
            return out;
        };
        let size = page.size;
        let margin = 18_f64.min(size.width / 10.);
        let mut lines = Vec::new();
        let mut add = |content: String, align: TextAlign, row: usize| {
            let mut style = TextStyle {
                font_size: 10.,
                align,
                ..Default::default()
            };
            let available = (size.width - 2. * margin).max(1.);
            let scale = (available / measurer.measure(&style, &content).max(1.))
                .min(size.height / 60.)
                .min(1.);
            style.font_size *= scale;
            let width = measurer.measure(&style, &content);
            let x = match align {
                TextAlign::Left | TextAlign::Justify => margin,
                TextAlign::Center => (size.width - width) / 2.,
                TextAlign::Right => size.width - margin - width,
            };
            let gap = 16_f64.min(size.height / 4.);
            let y = if row == 0 {
                gap
            } else {
                size.height - row as f64 * gap
            };
            lines.push(TextLine {
                content,
                x,
                y,
                width,
                style,
                rotation: None,
                baseline_shift: 0.,
                highlight: None,
            });
        };
        if let Some(number) = fields.number {
            let n = self.index + 1;
            add(
                match number {
                    PageNumberStyle::Decimal => n.to_string(),
                    PageNumberStyle::Total => format!("{n}/{}", self.count),
                    PageNumberStyle::Label => format!("页 {n}"),
                    PageNumberStyle::Tilde => format!("~{n}~"),
                },
                fields.align,
                1,
            );
        }
        if let Some(source) = fields.date {
            use PageDatePosition::*;
            let align = match fields.position {
                TopLeft | BottomLeft => TextAlign::Left,
                TopCenter | BottomCenter => TextAlign::Center,
                TopRight | BottomRight => TextAlign::Right,
            };
            let row = if matches!(fields.position, TopLeft | TopCenter | TopRight) {
                0
            } else if fields.number.is_some() && (align == fields.align || size.width < 400.) {
                2
            } else {
                1
            };
            add(
                format_date(local_parts(self.timestamp(Some(source))), fields.format),
                align,
                row,
            );
        }
        if !lines.is_empty() {
            out.push(Decoration::Title { lines });
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn format_order_keeps_duplicate_previews_and_local_time() {
        let day = [2026, 12, 19, 6, 9, 4];
        let labels: Vec<_> = (0..18).map(|i| format_date(day, i)).collect();
        assert_eq!(
            labels,
            [
                "2026-12-19",
                "19/12/2026",
                "19/12/2026 09:04",
                "19.12.2026",
                "2026/12/19",
                "12/19/2026",
                "12/19/26",
                "19/12/2026",
                "19/12/26",
                "12.19.2026",
                "19.12.2026",
                "26-12-19",
                "12-19-26",
                "十二月 19,2026",
                "星期六,十二月 19,2026",
                "19 十二月 2026",
                "19-12月-26",
                "12月.19,26"
            ]
        );
    }
}
