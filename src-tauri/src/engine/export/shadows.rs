//! 阴影只存覆盖率。不同位置、颜色和透明度的同一剪影可以跨页复用。
use super::{parse_color, Affine, PagePainter, RenderItem, Shadow, ShadowKind};
use crate::engine::shadow;
use miniz_oxide::deflate::compress_to_vec_zlib;
use pdf_writer::{types::MaskType, Content, Filter, Finish, Name, Pdf, Rect, Ref};
use std::collections::HashMap;

#[derive(Hash, Eq, PartialEq)]
struct Key {
    path: String,
    local: [u64; 6],
    kind: u8,
    params: [u64; 6],
}

struct Mask {
    state: Ref,
    placement: kurbo::Affine,
    width: u32,
    height: u32,
    compressed: Vec<u8>,
}

#[derive(Default)]
pub(super) struct Masks {
    index: HashMap<Key, usize>,
    masks: Vec<Mask>,
}

impl Masks {
    fn get(
        &mut self,
        item: &RenderItem,
        path: &str,
        style: &Shadow,
        local: kurbo::Affine,
        alloc: &mut Ref,
    ) -> Option<&Mask> {
        let key = Key {
            path: path.to_owned(),
            local: local.as_coeffs().map(f64::to_bits),
            kind: style.shadow_kind as u8,
            params: [
                item.width,
                item.height,
                style.offset_x,
                style.offset_y,
                style.blur,
                style.scale(),
            ]
            .map(f64::to_bits),
        };
        if let Some(&index) = self.index.get(&key) {
            return self.masks.get(index);
        }
        let shape = kurbo::BezPath::from_svg(path).ok()?;
        let coverage = shadow::coverage(
            style,
            item.perspective.as_ref(),
            (item.width, item.height),
            local,
            &shape,
        )
        .ok()?;
        let (width, height) = coverage.alpha.dimensions();
        let placement =
            coverage.placement * kurbo::Affine::scale_non_uniform(width.into(), height.into());
        self.index.insert(key, self.masks.len());
        self.masks.push(Mask {
            state: alloc.bump(),
            placement,
            width,
            height,
            compressed: compress_to_vec_zlib(coverage.alpha.as_raw(), 6),
        });
        self.masks.last()
    }

    pub(super) fn write(self, pdf: &mut Pdf, alloc: &mut Ref) {
        for mask in self.masks {
            let image = alloc.bump();
            let mut object = pdf.image_xobject(image, &mask.compressed);
            object.width(mask.width as i32).height(mask.height as i32);
            object.color_space().device_gray();
            object.bits_per_component(8).filter(Filter::FlateDecode);
            object.interpolate(true);
            object.finish();

            // 页面内容流向下，PDF 图像坐标向上，只在这里翻转一次。
            let group = alloc.bump();
            let mut content = Content::new();
            content
                .transform([1., 0., 0., -1., 0., 1.])
                .x_object(Name(b"Mask"));
            let data = content.finish();
            let mut form = pdf.form_xobject(group, &data);
            form.bbox(Rect::new(0., 0., 1., 1.));
            form.group()
                .transparency()
                .isolated(true)
                .color_space()
                .device_gray();
            form.resources().x_objects().pair(Name(b"Mask"), image);
            form.finish();
            pdf.ext_graphics(mask.state)
                .soft_mask()
                .subtype(MaskType::Luminosity)
                .group(group);
        }
    }
}

impl PagePainter<'_> {
    pub(super) fn shadow(&mut self, item: &RenderItem, path: &str, style: &Shadow, local: Affine) {
        let color = parse_color(&style.color);
        let opacity = color.a * style.opacity.clamp(0., 1.) as f32;
        if opacity <= 0. {
            return;
        }
        let local = kurbo::Affine::new([local.a, local.b, local.c, local.d, local.e, local.f]);
        let Some(mask) = self
            .shared
            .shadows
            .get(item, path, style, local, self.alloc)
        else {
            return;
        };
        let state = mask.state;
        let mut placement = mask.placement;
        self.content
            .save_state()
            .transform(Affine::translate(item.x, item.y).to_pdf());
        if style.shadow_kind == ShadowKind::Inner {
            // 蒙版已有旋转和镜像，裁剪路径单独变换，避免偏移方向跟着旋转。
            self.content.transform(local.as_coeffs().map(|x| x as f32));
            super::write_path(&mut self.content, path);
            self.content.clip_nonzero().end_path();
            placement = local.inverse() * placement;
        }
        self.content
            .transform(placement.as_coeffs().map(|x| x as f32));
        self.apply_alpha(opacity);
        self.apply_state(state);
        self.content
            .set_fill_rgb(color.r, color.g, color.b)
            .rect(0., 0., 1., 1.)
            .fill_nonzero()
            .restore_state();
    }
}
