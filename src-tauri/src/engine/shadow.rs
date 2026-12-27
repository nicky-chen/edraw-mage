//! GPU 与 PDF 共用的阴影覆盖率。只在局部空间采样，页面平移、颜色和透明度由绘制端应用。
use kurbo::{Affine, BezPath, PathEl, Shape};
use resvg::tiny_skia as sk;

use super::model::{Shadow, ShadowKind};
use super::render::PerspectiveShadow;

pub(crate) fn sk_path(path: &BezPath) -> Result<sk::Path, &'static str> {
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
    b.finish().ok_or("空轮廓")
}

pub(crate) struct Coverage {
    pub alpha: image::GrayImage,
    /// 从采样像素到元素局部坐标，包含旋转后的包围框，不含元素位移。
    pub placement: Affine,
}

pub(crate) fn coverage(
    s: &Shadow,
    perspective: Option<&PerspectiveShadow>,
    dimensions: (f64, f64),
    local: Affine,
    path: &BezPath,
) -> Result<Coverage, &'static str> {
    let inner = s.shadow_kind == ShadowKind::Inner;
    let transform = if let Some(p) = perspective {
        let a: Vec<f64> = p
            .matrix
            .split_whitespace()
            .filter_map(|v| v.parse().ok())
            .collect();
        Affine::new(a.try_into().map_err(|_| "投影矩阵无效")?) * local
    } else {
        let k = s.scale();
        Affine::translate((
            s.offset_x + (1. - k) * dimensions.0 / 2.,
            s.offset_y + (1. - k) * dimensions.1 / 2.,
        )) * Affine::scale(k)
            * local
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
    let mut mask = sk::Pixmap::new(w, h).ok_or("阴影尺寸无效")?;
    let mut paint = sk::Paint::default();
    if let Some(p) = perspective {
        let grad = map * transform;
        let point = |x, y| {
            let q = grad * kurbo::Point::new(x, y);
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
        .ok_or("投影渐变无效")?;
    }
    mask.fill_path(
        &sk_path(&(map * shape))?,
        &paint,
        sk::FillRule::Winding,
        sk::Transform::identity(),
        None,
    );
    let alpha = image::GrayImage::from_raw(w, h, mask.pixels().iter().map(|p| p.alpha()).collect())
        .ok_or("阴影蒙版无效")?;
    let mut alpha = if s.blur > 0. {
        image::imageops::fast_blur(&alpha, (s.blur * scale * 0.5) as f32)
    } else {
        alpha
    };
    if inner {
        image::imageops::invert(&mut alpha);
    }
    Ok(Coverage {
        alpha,
        placement: map.inverse(),
    })
}
