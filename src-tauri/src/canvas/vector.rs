//! 把引擎的路径、笔刷和文字行编码成可重复提交的绘制指令。只有路径数据在缓存未命中时解析一次。
use super::{unavailable, AppResult, HashMap, RenderItem};
use crate::{
    database::AssetRecord,
    engine::{
        export::decode_rgba,
        fill_tiles::PatternPaint,
        model::{LineCap, Shadow, ShadowKind},
        render::{PerspectiveShadow, RenderItemKind, TextLine},
        text::{SystemFonts, TextMeasurer},
    },
};
use resvg::tiny_skia as sk;
use std::{collections::VecDeque, sync::Arc};
use vello::{
    kurbo::{Affine, BezPath, Cap, Join, PathEl, Rect, Shape, Stroke},
    peniko::{
        Blob, Color, Extend, Fill, FontData, Gradient, ImageAlphaType, ImageBrush, ImageData,
        ImageFormat,
    },
    Scene,
};

fn color(s: &str, opacity: f64) -> AppResult<Color> {
    let c = s.parse::<Color>().map_err(unavailable)?;
    Ok(c.multiply_alpha(opacity as f32))
}
fn image(width: u32, height: u32, bytes: Vec<u8>, alpha_type: ImageAlphaType) -> ImageBrush {
    ImageData {
        width,
        height,
        data: Blob::new(Arc::new(bytes)),
        format: ImageFormat::Rgba8,
        alpha_type,
    }
    .into()
}
struct Glyph {
    font: FontData,
    id: u32,
    advance_em: f64,
}
pub(super) struct Resources {
    tiles: VecDeque<(PatternPaint, ImageBrush)>,
    shadows: VecDeque<ShadowMask>,
    shadow_bytes: usize,
    fonts: SystemFonts,
    // 同一字体文件共享 Blob 标识，Vello 才能跨图元、跨帧复用同字号的字形。
    font_files: HashMap<usize, Blob<u8>>,
    glyphs: HashMap<(String, char), Option<Glyph>>,
    images: HashMap<String, (Arc<AssetRecord>, ImageBrush)>,
}
impl Resources {
    pub fn new() -> Self {
        Self {
            tiles: VecDeque::new(),
            shadows: VecDeque::new(),
            shadow_bytes: 0,
            fonts: SystemFonts::new(),
            font_files: HashMap::new(),
            glyphs: HashMap::new(),
            images: HashMap::new(),
        }
    }
    pub fn update(&mut self, assets: HashMap<String, Arc<AssetRecord>>) -> AppResult<()> {
        self.images.retain(|k, _| assets.contains_key(k));
        let mut pixels = 0u64;
        for (k, a) in assets {
            pixels += u64::from(a.width) * u64::from(a.height);
            if pixels > 32_000_000 {
                return Err(unavailable("图片缓存超限"));
            }
            if let std::collections::hash_map::Entry::Vacant(e) = self.images.entry(k) {
                let (w, h, bytes) =
                    decode_rgba(&a.mime, &a.data).ok_or_else(|| unavailable("图片解码失败"))?;
                if w > 8192 || h > 8192 {
                    return Err(unavailable("纹理过大"));
                }
                e.insert((a, image(w, h, bytes, ImageAlphaType::Alpha)));
            }
        }
        Ok(())
    }
    pub fn encode(&mut self, i: &RenderItem) -> AppResult<Scene> {
        let mut scene = Scene::new();
        let pos = Affine::translate((i.x, i.y));
        let rotation = Affine::rotate_about(i.rotation.to_radians(), (i.width / 2., i.height / 2.));
        let base = pos * rotation;
        let mut t = rotation;
        if i.flip_h {
            t = t * Affine::translate((i.width, 0.)) * Affine::scale_non_uniform(-1., 1.);
        }
        if i.flip_v {
            t = t * Affine::translate((0., i.height)) * Affine::scale_non_uniform(1., -1.);
        }
        let local = t;
        let t = pos * local;
        let path = match &i.path {
            Some(d) => BezPath::from_svg(d).map_err(unavailable)?,
            None if matches!(i.kind, RenderItemKind::Text | RenderItemKind::Image) => {
                Rect::new(0., 0., i.width, i.height).to_path(0.1)
            }
            _ => BezPath::new(),
        };
        // 无描边模板允许空色值。零宽的任务条仍需描边色来填充进度和里程碑。
        let ink: vello::peniko::Brush = if i.stroke_width == 0. && i.marker_path.is_none() {
            Color::TRANSPARENT.into()
        } else if let Some(g) = &i.stroke_gradient {
            let stops = [
                color(&g.from, i.stroke_opacity)?,
                color(&g.to, i.stroke_opacity)?,
            ];
            Gradient::new_linear((g.x1, g.y1), (g.x2, g.y2))
                .with_stops(stops.as_slice())
                .into()
        } else {
            color(&i.stroke, i.stroke_opacity)?.into()
        };
        let pen = Stroke::new(i.stroke_width)
            .with_join(Join::Round)
            .with_caps(match i.line_cap.unwrap_or_default() {
                LineCap::Butt => Cap::Butt,
                LineCap::Round => Cap::Round,
                LineCap::Square => Cap::Square,
            })
            .with_dashes(
                0.,
                i.stroke_dasharray
                    .iter()
                    .flat_map(|s| s.split([',', ' ']))
                    .filter_map(|s| s.parse::<f64>().ok())
                    .filter(|x| *x > 0.),
            );
        let inner = i
            .shadow
            .as_ref()
            .is_some_and(|s| s.shadow_kind == ShadowKind::Inner);
        if !inner {
            self.shadow(&mut scene, i, local, &path)?;
        }
        if let (Some(k), None) = (&i.href, i.photo_rect) {
            let (_, img) = self.images.get(k).ok_or_else(|| unavailable("图片缺失"))?;
            scene.draw_image(
                img,
                t * Affine::scale_non_uniform(
                    i.width / img.image.width as f64,
                    i.height / img.image.height as f64,
                ),
            );
        }
        if let Some(g) = &i.gradient {
            let colors = [
                color(&g.from, i.fill_opacity)?,
                color(&g.to, i.fill_opacity)?,
            ];
            let grad =
                Gradient::new_linear((g.x1, g.y1), (g.x2, g.y2)).with_stops(colors.as_slice());
            scene.fill(Fill::NonZero, t, &grad, None, &path);
        } else if let Some(p) = &i.pattern {
            let brush = self.tile(p)?.with_alpha(i.fill_opacity as f32);
            scene.fill(Fill::NonZero, t, &brush, Some(Affine::scale(0.25)), &path);
        } else if let Some(fill) = &i.fill {
            scene.fill(Fill::NonZero, t, color(fill, i.fill_opacity)?, None, &path);
        }
        if let (Some(k), Some([x, y, w, h])) = (&i.href, i.photo_rect) {
            let (_, img) = self.images.get(k).ok_or_else(|| unavailable("照片缺失"))?;
            scene.draw_image(
                img,
                t * Affine::translate((x, y))
                    * Affine::scale_non_uniform(
                        w / img.image.width as f64,
                        h / img.image.height as f64,
                    ),
            );
        }
        if inner {
            self.shadow(&mut scene, i, local, &path)?;
        }
        if i.stroke_width > 0. {
            if let Some(outline) = &i.stroke_outline {
                scene.fill(
                    Fill::EvenOdd,
                    t,
                    &ink,
                    None,
                    &BezPath::from_svg(outline).map_err(unavailable)?,
                );
            } else {
                scene.stroke(&pen, t, &ink, None, &path);
            }
            if let Some(d) = &i.detail_path {
                scene.stroke(
                    &pen,
                    t,
                    &ink,
                    None,
                    &BezPath::from_svg(d).map_err(unavailable)?,
                );
            }
        }
        if let Some(d) = &i.marker_path {
            scene.fill(
                Fill::NonZero,
                t,
                &ink,
                None,
                &BezPath::from_svg(d).map_err(unavailable)?,
            );
        }
        for line in &i.text {
            self.text(&mut scene, base, line)?;
        }
        Ok(scene)
    }
    fn text(&mut self, scene: &mut Scene, base: Affine, l: &TextLine) -> AppResult<()> {
        let s = &l.style;
        let t =
            base * Affine::rotate_about(l.rotation.unwrap_or_default().to_radians(), (l.x, l.y));
        if let (Some(b), Some(c)) = (&l.highlight, &s.highlight) {
            scene.fill(
                Fill::NonZero,
                t,
                color(c, 1.)?,
                None,
                &Rect::new(b.min_x, b.min_y, b.max_x, b.max_y),
            );
        }
        let em = s.font_size;
        let baseline = l.y - l.baseline_shift
            + em * self
                .fonts
                .font_metrics(s)
                .map_or(0.35, |m| (m.ascender + m.descender) * 0.5 / m.units_per_em);
        let ink = color(&s.color, 1.)?;
        let mut x = l.x;
        let mut run = Vec::new();
        let mut current: Option<FontData> = None;
        let flush = |scene: &mut Scene, font: &FontData, run: &[vello::Glyph]| {
            // 只对等比、未旋转的文字启用设备像素微调（Vello 在合成时判断）。
            // 模拟粗体的描边宽度需要跟随视口缩放，填充与描边都保留相同变换。
            let draw = |scene: &mut Scene, style: vello::peniko::StyleRef<'_>| {
                scene
                    .draw_glyphs(font)
                    .font_size(em as f32)
                    .transform(t)
                    .glyph_transform(s.italic.then(|| Affine::skew(0.2, 0.)))
                    .hint(!s.bold)
                    .brush(ink)
                    .draw(style, run.iter().copied());
            };
            draw(scene, Fill::NonZero.into());
            if s.bold {
                draw(
                    scene,
                    (&Stroke::new(em * 0.035).with_join(Join::Round)).into(),
                );
            }
        };
        for ch in l.content.chars() {
            if self.glyphs.len() >= 8192 {
                self.glyphs.clear();
            }
            let g = self
                .glyphs
                .entry((s.font_family.clone(), ch))
                .or_insert_with(|| {
                    let glyph = self.fonts.resolve_glyph(s, ch)?;
                    // Blob 持有 Arc，缓存存续期间地址不会被分配给其他字体。
                    let data = self
                        .font_files
                        .entry(glyph.data.as_ptr() as usize)
                        .or_insert_with(|| Blob::new(Arc::new(glyph.data)));
                    Some(Glyph {
                        font: FontData::new(data.clone(), glyph.collection_index),
                        id: u32::from(glyph.id),
                        advance_em: glyph.advance_em,
                    })
                });
            let Some(g) = g else {
                if !ch.is_whitespace() {
                    return Err(unavailable("字形缺失"));
                }
                x += self.fonts.measure(s, &ch.to_string());
                continue;
            };
            if current.as_ref() != Some(&g.font) {
                if let Some(font) = &current {
                    flush(scene, font, &run);
                    run.clear();
                }
                current = Some(g.font.clone());
            }
            run.push(vello::Glyph {
                id: g.id,
                x: x as f32,
                y: baseline as f32,
            });
            x += g.advance_em * em * if s.bold { 1.06 } else { 1. };
        }
        if let Some(font) = &current {
            flush(scene, font, &run);
        }
        for (on, dy) in [
            (s.underline, 0.2),
            (s.strike, -0.3),
            (s.overline.unwrap_or_default(), -0.88),
        ] {
            if on {
                let y = baseline + em * dy;
                scene.fill(
                    Fill::NonZero,
                    t,
                    ink,
                    None,
                    &Rect::new(l.x, y, l.x + l.width, y + em * 0.06),
                );
            }
        }
        Ok(())
    }
}

fn sk_color(s: &str) -> AppResult<sk::Color> {
    let c = color(s, 1.)?.to_rgba8();
    Ok(sk::Color::from_rgba8(c.r, c.g, c.b, c.a))
}
fn sk_path(path: &BezPath) -> AppResult<sk::Path> {
    let mut b = sk::PathBuilder::new();
    for el in path.iter() {
        match el {
            PathEl::MoveTo(p) => b.move_to(p.x as _, p.y as _),
            PathEl::LineTo(p) => b.line_to(p.x as _, p.y as _),
            PathEl::QuadTo(a, p) => b.quad_to(a.x as _, a.y as _, p.x as _, p.y as _),
            PathEl::CurveTo(a, c, p) => {
                b.cubic_to(a.x as _, a.y as _, c.x as _, c.y as _, p.x as _, p.y as _)
            }
            PathEl::ClosePath => b.close(),
        }
    }
    b.finish().ok_or_else(|| unavailable("空轮廓"))
}

// 额外复用最近的笔刷。字节预算只统计复用表，正在显示的场景持有自己的纹理引用。
struct ShadowMask {
    path: BezPath,
    local: Affine,
    style: Shadow,
    perspective: Option<PerspectiveShadow>,
    image: ImageBrush,
    placement: Affine,
    bytes: usize,
}

impl Resources {
    fn tile(&mut self, p: &PatternPaint) -> AppResult<ImageBrush> {
        if let Some((_, brush)) = self.tiles.iter().rev().find(|(prior, _)| prior == p) {
            return Ok(brush.clone());
        }
        let mut tile = sk::Pixmap::new(
            (p.width * 4.).round() as u32,
            (p.height * 4.).round() as u32,
        )
        .ok_or_else(|| unavailable("图块无效"))?;
        tile.fill(sk_color(&p.background)?);
        let mut paint = sk::Paint::default();
        paint.set_color(sk_color(&p.foreground)?);
        for s in p.paint_paths() {
            let shape = sk_path(&BezPath::from_svg(&s.d).map_err(unavailable)?)?;
            let scale = sk::Transform::from_scale(4., 4.);
            if let Some(w) = s.stroke {
                tile.stroke_path(
                    &shape,
                    &paint,
                    &sk::Stroke {
                        width: w as f32,
                        line_cap: sk::LineCap::Round,
                        line_join: sk::LineJoin::Round,
                        ..Default::default()
                    },
                    scale,
                    None,
                );
            } else {
                tile.fill_path(&shape, &paint, sk::FillRule::Winding, scale, None);
            }
        }
        let brush = image(
            tile.width(),
            tile.height(),
            tile.take(),
            ImageAlphaType::AlphaPremultiplied,
        )
        .with_extend(Extend::Repeat);
        if self.tiles.len() >= 64 {
            self.tiles.pop_front();
        }
        self.tiles.push_back((p.clone(), brush.clone()));
        Ok(brush)
    }

    fn shadow(
        &mut self,
        scene: &mut Scene,
        i: &RenderItem,
        local: Affine,
        path: &BezPath,
    ) -> AppResult<()> {
        let Some(s) = &i.shadow else {
            return Ok(());
        };
        let mask = if let Some(hit) = self.shadows.iter().rev().find(|k| {
            k.local == local && &k.style == s && k.perspective == i.perspective && &k.path == path
        }) {
            hit
        } else {
            let mask = shadow_mask(s, i, local, path)?;
            const LIMIT: usize = 32 * 1024 * 1024;
            while self.shadows.len() >= 128 || self.shadow_bytes + mask.bytes > LIMIT {
                let Some(old) = self.shadows.pop_front() else {
                    break;
                };
                self.shadow_bytes -= old.bytes;
            }
            self.shadow_bytes += mask.bytes;
            self.shadows.push_back(mask);
            self.shadows.back().unwrap()
        };
        let origin = Affine::translate((i.x, i.y));
        let inner = s.shadow_kind == ShadowKind::Inner;
        if inner {
            scene.push_clip_layer(origin * local, path);
        }
        scene.draw_image(&mask.image, origin * mask.placement);
        if inner {
            scene.pop_layer();
        }
        Ok(())
    }
}

fn shadow_mask(s: &Shadow, i: &RenderItem, local: Affine, path: &BezPath) -> AppResult<ShadowMask> {
    let inner = s.shadow_kind == ShadowKind::Inner;
    let transform = if let Some(p) = &i.perspective {
        let a: Vec<f64> = p
            .matrix
            .split_whitespace()
            .filter_map(|v| v.parse().ok())
            .collect();
        Affine::new(a.try_into().map_err(|_| unavailable("投影矩阵无效"))?) * local
    } else {
        Affine::translate((s.offset_x, s.offset_y)) * local
    };
    let shape = transform * path;
    let b = shape
        .bounding_box()
        .inflate(s.blur * 2. + 1., s.blur * 2. + 1.);
    let b = if inner {
        b.union((local * path).bounding_box())
    } else {
        b
    };
    let scale = 2f64.min(1536. / b.width().max(b.height()));
    let (w, h) = (
        (scale * b.width()).ceil() as u32,
        (scale * b.height()).ceil() as u32,
    );
    let map = Affine::scale(scale) * Affine::translate((-b.x0, -b.y0));
    let mut mask = sk::Pixmap::new(w, h).ok_or_else(|| unavailable("阴影尺寸无效"))?;
    let mut paint = sk::Paint::default();
    if let Some(p) = &i.perspective {
        let grad = map * transform;
        let point = |x, y| {
            let q = grad * vello::kurbo::Point::new(x, y);
            sk::Point::from_xy(q.x as _, q.y as _)
        };
        paint.shader = sk::LinearGradient::new(
            point(p.x1, p.y1),
            point(p.x2, p.y2),
            vec![
                sk::GradientStop::new(0., sk::Color::BLACK),
                sk::GradientStop::new(1., sk::Color::TRANSPARENT),
            ],
            sk::SpreadMode::Pad,
            sk::Transform::identity(),
        )
        .ok_or_else(|| unavailable("投影渐变无效"))?;
    }
    mask.fill_path(
        &sk_path(&(map * shape))?,
        &paint,
        sk::FillRule::Winding,
        sk::Transform::identity(),
        None,
    );
    let alpha = image::GrayImage::from_raw(w, h, mask.pixels().iter().map(|p| p.alpha()).collect())
        .ok_or_else(|| unavailable("阴影蒙版无效"))?;
    let alpha = if s.blur > 0. {
        image::imageops::fast_blur(&alpha, (s.blur * scale * 0.5) as f32)
    } else {
        alpha
    };
    let c = color(&s.color, s.opacity)?.to_rgba8();
    let mut bytes = Vec::with_capacity(w as usize * h as usize * 4);
    for a in alpha.into_raw() {
        let a = if inner { 255 - a } else { a };
        bytes.extend_from_slice(&[c.r, c.g, c.b, (a as u16 * c.a as u16 / 255) as u8]);
    }
    Ok(ShadowMask {
        path: path.clone(),
        local,
        style: s.clone(),
        perspective: i.perspective.clone(),
        bytes: bytes.len(),
        image: image(w, h, bytes, ImageAlphaType::Alpha),
        placement: map.inverse(),
    })
}

pub(super) fn decorate(
    scene: &mut Scene,
    req: &super::CanvasRequest,
    batch: &super::Batch,
) -> AppResult<()> {
    let t = Affine::translate((req.left, req.top)) * Affine::scale(req.scale);
    if let Some(placement) = &req.surface {
        let mut paper = Scene::new();
        let bounds = Rect::new(0., 0., req.width as _, req.height as _);
        paper.fill(
            Fill::NonZero,
            Affine::IDENTITY,
            color(batch.background.as_deref().unwrap_or("#ffffff"), 1.)?,
            None,
            &bounds,
        );
        if let Some([x, y]) = placement.grid {
            let mut lines = BezPath::new();
            let mut axis = |offset: f64, step: f64, length: f64, vertical: bool| {
                let step = (step * req.scale).max(1.);
                let mut v = offset.rem_euclid(step);
                while v < length {
                    if vertical {
                        lines.move_to((v, 0.));
                        lines.line_to((v, bounds.height()));
                    } else {
                        lines.move_to((0., v));
                        lines.line_to((bounds.width(), v));
                    }
                    v += step;
                }
            };
            axis(req.left, x, bounds.width(), true);
            axis(req.top, y, bounds.height(), false);
            paper.stroke(
                &Stroke::new(placement.dpr),
                Affine::IDENTITY,
                color("#dcdcdc", 1.)?,
                None,
                &lines,
            );
        }
        paper.append(scene, None);
        *scene = paper;
    }
    if let Some(dpr) = req.overlay {
        let k = dpr / req.scale;
        if let Some(corners) = batch.corners {
            let mut outline = BezPath::new();
            outline.move_to((corners[0].x, corners[0].y));
            for p in &corners[1..] {
                outline.line_to((p.x, p.y));
            }
            outline.close_path();
            scene.stroke(
                &Stroke::new(k).with_dashes(0., [5. * k, 3. * k]),
                t,
                color("#0081ff", 1.)?,
                None,
                &outline,
            );
        }
        if let Some(b) = batch.marquee {
            let r = Rect::new(b.min_x, b.min_y, b.max_x, b.max_y);
            scene.fill(Fill::NonZero, t, color("#017fff", 0.1)?, None, &r);
            scene.stroke(
                &Stroke::new(k).with_dashes(0., [4. * k, 3. * k]),
                t,
                color("#017fff", 1.)?,
                None,
                &r,
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{render, templates, text::FakeMeasurer};

    #[test]
    fn unstroked_gantt_marker_does_not_require_an_unused_color() {
        let doc = templates::document_of("chart_gantt").unwrap();
        let mut line = render::render_page(&doc.pages[0], &FakeMeasurer)
            .into_iter()
            .find(|item| item.rotation == 90. && item.stroke_width == 0.)
            .unwrap();
        line.stroke.clear();
        let mut resources = Resources::new();
        resources.encode(&line).unwrap();
        line.marker_path = Some("M0 0 H1 V1 Z".into());
        assert!(resources.encode(&line).is_err());
        line.stroke = "#abcdef".into();
        resources.encode(&line).unwrap();
    }
}
