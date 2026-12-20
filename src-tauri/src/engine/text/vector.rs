//! 矢量文本以字形路径保存。输入中的文字、字体名不写入 SVG。
use super::{script_adjusted, OutlineCmd, TextMeasurer};
use crate::engine::{
    geom::{Bounds, Point},
    model::{Script, TextStyle},
};
use serde::Deserialize;
use std::{collections::HashMap, fmt::Write};
use ts_rs::TS;

#[derive(Debug, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/VectorTextRun.ts")]
pub struct VectorTextRun {
    pub text: String,
    pub family: String,
    pub size: f64,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub script: Script,
}

pub struct VectorImage {
    pub svg: String,
    pub width: u32,
    pub height: u32,
}

/// 按显式换行分行，以行内最大字号确定基线。字体文件坐标 y 轴朝上。
pub fn outline_text(runs: &[VectorTextRun], fonts: &dyn TextMeasurer) -> Option<VectorImage> {
    if runs.len() > 1024
        || runs
            .iter()
            .any(|r| r.family.len() > 256 || !(1.0..=400.0).contains(&r.size))
        || runs.iter().map(|r| r.text.chars().count()).sum::<usize>() > 2048
    {
        return None;
    }
    let mut lines = vec![Vec::new()];
    for (i, run) in runs.iter().enumerate() {
        for ch in run.text.chars() {
            match ch {
                '\n' => lines.push(Vec::new()),
                '\r' => {}
                _ => lines.last_mut()?.push((i, ch)),
            }
        }
    }
    let styles: Vec<_> = runs
        .iter()
        .map(|run| {
            script_adjusted(&TextStyle {
                font_family: run.family.clone(),
                font_size: run.size,
                script: run.script,
                ..Default::default()
            })
        })
        .collect();
    let mut body = String::new();
    let mut glyphs = HashMap::new();
    let mut width: f64 = 0.;
    let mut y = 0.;
    let mut previous = 0.;
    let mut ink: Option<Bounds> = None;
    for line in lines {
        let size = line
            .iter()
            .map(|(i, _)| runs[*i].size)
            .reduce(f64::max)
            .unwrap_or(previous);
        previous = size;
        let mut x = 0.;
        for (i, ch) in line {
            let run = &runs[i];
            let (font, rise) = &styles[i];
            let baseline = y + size - rise;
            let em = font.font_size;
            let advance = if ch.is_whitespace() {
                fonts.measure(font, " ") * if ch == '\t' { 4. } else { 1. }
            } else {
                let glyph = glyphs
                    .entry((&run.family, ch))
                    .or_insert_with(|| fonts.glyph_outline(font, ch))
                    .as_ref()?;
                if glyph.cmds.is_empty() {
                    return None;
                }
                let scale = em / glyph.units_per_em;
                let stroke = if run.bold { em * 0.035 } else { 0. };
                write!(body, r#"<path stroke-width="{stroke:.3}" d=""#).ok()?;
                for cmd in &glyph.cmds {
                    let (letter, ps): (_, &[Point]) = match *cmd {
                        OutlineCmd::Move(p) => ('M', &[p]),
                        OutlineCmd::Line(p) => ('L', &[p]),
                        OutlineCmd::Quad(a, b) => ('Q', &[a, b]),
                        OutlineCmd::Cubic(a, b, c) => ('C', &[a, b, c]),
                        OutlineCmd::Close => ('Z', &[]),
                    };
                    body.push(letter);
                    for p in ps {
                        let px = x + scale * (p.x + if run.italic { 0.2 * p.y } else { 0. });
                        let py = baseline - scale * p.y;
                        let b =
                            Bounds::from_rect(px - stroke, py - stroke, 2. * stroke, 2. * stroke);
                        ink = Some(ink.map_or(b, |old| old.union(b)));
                        write!(body, "{px:.3} {py:.3} ").ok()?;
                    }
                }
                body.push_str("\"/>");
                glyph.advance * scale + stroke
            };
            if run.underline {
                let top = baseline + 0.09 * em;
                let h = em * 0.055;
                write!(body,r#"<rect x="{x:.3}" y="{top:.3}" width="{advance:.3}" height="{h:.3}" stroke="none"/>"#).ok()?;
            }
            x += advance;
            if body.len() > 8 * 1024 * 1024 {
                return None;
            }
        }
        width = width.max(x);
        y += size * 1.25;
    }
    let b = ink?.union(Bounds::from_rect(0., 0., width, y));
    let (left, top, w, h) = (
        b.min_x - 0.5,
        b.min_y - 0.5,
        b.width() + 1.,
        b.height() + 1.,
    );
    let (width, height) = ((w * 4. / 3.).ceil() as u32, (h * 4. / 3.).ceil() as u32);
    let svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="{left} {top} {w} {h}"><g fill="black" stroke="black" stroke-linejoin="round">{body}</g></svg>"#
    );
    Some(VectorImage { svg, width, height })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::text::GlyphOutline;
    struct Font;
    impl TextMeasurer for Font {
        fn measure(&self, _: &TextStyle, _: &str) -> f64 {
            6.
        }
        fn glyph_outline(&self, _: &TextStyle, ch: char) -> Option<GlyphOutline> {
            (ch != '?').then(|| GlyphOutline {
                cmds: vec![
                    OutlineCmd::Move(Point::new(0., 0.)),
                    OutlineCmd::Line(Point::new(5., 10.)),
                    OutlineCmd::Close,
                ],
                advance: 8.,
                units_per_em: 10.,
            })
        }
    }
    fn run(text: &str) -> VectorTextRun {
        VectorTextRun {
            text: text.into(),
            family: "Test".into(),
            size: 10.,
            bold: false,
            italic: false,
            underline: false,
            script: Script::None,
        }
    }
    #[test]
    fn outlines_omit_source_and_apply_styles() {
        let plain = outline_text(&[run("<&")], &Font).unwrap();
        assert_eq!(plain.svg.matches("<path ").count(), 2);
        assert!(!plain.svg.contains("<&"));
        let mut b = run("\nB");
        b.bold = true;
        b.italic = true;
        b.underline = true;
        b.script = Script::Superscript;
        let mixed = outline_text(&[run("A"), b], &Font).unwrap();
        assert!(mixed.height > plain.height);
        assert!(mixed.svg.contains("<rect "));
        assert!(mixed.svg.contains("stroke-width=\"0.210\""));
        assert!(mixed.svg.contains("L4.200 13.200"));
    }
    #[test]
    fn invalid_or_unavailable_outlines_are_not_silently_dropped() {
        for s in ["  ", "A?", &"x".repeat(2049)] {
            assert!(outline_text(&[run(s)], &Font).is_none());
        }
    }
}
