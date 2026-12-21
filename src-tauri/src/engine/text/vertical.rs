//! 独立竖排编辑器的分段排版。坐标单位为 CSS 像素，字号为 pt。
use super::vector::VectorImage;
use crate::engine::{render::escape_xml, theme::validate_color};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::fmt::Write;
use ts_rs::TS;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/VerticalRun.ts")]
pub struct VerticalRun {
    pub text: String,
    pub family: String,
    pub size: f64,
    pub color: String,
    pub background: Option<String>,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub tracking: f64,
    pub leading: f64,
}

#[derive(Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/VerticalDraft.ts")]
pub struct VerticalDraft {
    pub runs: Vec<VerticalRun>,
    pub rtl: bool,
    pub width: u32,
    pub height: u32,
}

impl VerticalRun {
    fn valid(&self) -> bool {
        !self.family.trim().is_empty()
            && self.family.len() <= 256
            && !self.family.chars().any(char::is_control)
            && !self
                .text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
            && (1.0..=200.0).contains(&self.size)
            && (0.0..=10.0).contains(&self.leading)
            && (-5.0..=60.0).contains(&self.tracking)
            && validate_color(&self.color, "").is_ok()
            && self
                .background
                .as_ref()
                .is_none_or(|c| validate_color(c, "").is_ok())
    }
}

#[derive(Default)]
struct Column<'a> {
    glyphs: Vec<(&'a str, &'a VerticalRun, f64)>,
    width: f64,
    height: f64,
}

pub fn render_vertical(doc: &VerticalDraft) -> Option<VectorImage> {
    if !(20..=8192).contains(&doc.width)
        || !(20..=8192).contains(&doc.height)
        || doc.runs.len() > 1024
        || !doc.runs.iter().all(VerticalRun::valid)
        || doc.runs.iter().all(|r| r.text.trim().is_empty())
        || doc.runs.iter().map(|r| r.text.len()).sum::<usize>() > 32768
    {
        return None;
    }
    let mut cols = Vec::new();
    let mut col = Column::default();
    let mut glyph_count = 0;
    for run in &doc.runs {
        let em = run.size * 4. / 3.;
        let advance = (em + run.tracking).max(1.);
        for glyph in run.text.graphemes(true) {
            glyph_count += 1;
            if glyph_count > 4096 {
                return None;
            }
            if glyph == "\n" {
                if col.glyphs.is_empty() {
                    col.width = em * run.leading;
                }
                cols.push(std::mem::take(&mut col));
                col.width = em * run.leading;
                continue;
            }
            if !col.glyphs.is_empty() && col.height + em > doc.height as f64 {
                cols.push(std::mem::take(&mut col));
            }
            col.width = col.width.max(em * run.leading);
            col.glyphs.push((glyph, run, col.height + em / 2.));
            col.height += advance;
        }
    }
    cols.push(col);
    // 行距可以小于一倍，边缘列仍需留足字形空间。
    let mut x = 0.;
    let (mut left, mut right, mut bottom) = (0_f64, 0_f64, 0_f64);
    let mut body = String::new();
    if doc.rtl {
        cols.reverse();
    }
    for col in cols {
        let cx = x + col.width / 2.;
        for (glyph, run, cy) in col.glyphs {
            let em = run.size * 4. / 3.;
            let gx = cx - em / 2.;
            let gy = cy - em / 2.;
            left = left.min(gx);
            right = right.max(gx + em);
            bottom = bottom.max(gy + em);
            if let Some(bg) = &run.background {
                write!(body,r#"<rect x="{gx:.3}" y="{gy:.3}" width="{em:.3}" height="{em:.3}" fill="{bg}"/>"#).ok()?;
            }
            let weight = if run.bold { "bold" } else { "normal" };
            let slant = if run.italic { "italic" } else { "normal" };
            let ink = &run.color;
            write!(body,r#"<text x="{cx:.3}" y="{cy:.3}" font-family="{}" font-size="{em:.3}" font-weight="{weight}" font-style="{slant}" fill="{ink}">{}</text>"#,escape_xml(&run.family),escape_xml(glyph)).ok()?;
            for at in [run.underline.then_some(gx), run.strike.then_some(cx)]
                .into_iter()
                .flatten()
            {
                write!(
                    body,
                    r#"<path d="M{at:.3} {gy:.3}v{em:.3}" stroke="{ink}" stroke-width="{:.3}"/>"#,
                    (em / 18.).max(1.)
                )
                .ok()?;
            }
        }
        x += col.width;
    }
    let width = (right.max(x) - left).ceil() as u32 + 12;
    let height = bottom.ceil() as u32 + 12;
    if width > 16384 || height > 16384 {
        return None;
    }
    let data = STANDARD.encode(serde_json::to_vec(doc).ok()?);
    let svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}"><metadata id="local-vertical-v1">{data}</metadata><g transform="translate({:.3} 6)" text-anchor="middle" dominant-baseline="central" xml:space="preserve">{body}</g></svg>"#,
        6. - left
    );
    Some(VectorImage { svg, width, height })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> VerticalDraft {
        VerticalDraft {
            width: 600,
            height: 32,
            rtl: true,
            runs: vec![VerticalRun {
                text: "甲e\u{301}乙\n<&".into(),
                family: "A&\"B".into(),
                size: 12.,
                color: "#123456".into(),
                background: Some("#abcdef".into()),
                bold: true,
                italic: false,
                underline: true,
                strike: true,
                tracking: 0.,
                leading: 1.,
            }],
        }
    }
    #[test]
    fn wraps_reverses_columns_and_escapes_user_input() {
        let mut doc = sample();
        let img = render_vertical(&doc).unwrap();
        assert_eq!((img.width, img.height), (60, 44));
        assert_eq!(img.svg.matches("<text ").count(), 5);
        assert_eq!(img.svg.matches("<path ").count(), 10);
        assert!(
            img.svg.contains("A&amp;&quot;B")
                && img.svg.contains("&lt;")
                && img.svg.contains("&amp;")
        );
        assert!(img.svg.find("乙").unwrap() < img.svg.find("甲").unwrap());
        doc.rtl = false;
        let ltr = render_vertical(&doc).unwrap();
        assert!(ltr.svg.find("乙").unwrap() > ltr.svg.find("甲").unwrap());
        let token = ltr
            .svg
            .split("<metadata id=\"local-vertical-v1\">")
            .nth(1)
            .unwrap()
            .split('<')
            .next()
            .unwrap();
        let copy: VerticalDraft = serde_json::from_slice(&STANDARD.decode(token).unwrap()).unwrap();
        assert_eq!(render_vertical(&copy).unwrap().svg, ltr.svg);
    }
    #[test]
    fn rejects_invalid_format_or_size() {
        let mut doc = sample();
        doc.runs[0].tracking = 61.;
        assert!(render_vertical(&doc).is_none());
        doc.runs[0].tracking = -5.;
        doc.runs[0].color = "url(foo)".into();
        assert!(render_vertical(&doc).is_none());
        doc.runs[0].color = "#000000".into();
        doc.runs[0].text = "x".repeat(4097);
        assert!(render_vertical(&doc).is_none());
    }
}
