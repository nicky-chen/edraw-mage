use super::{unavailable, AppResult, Screen};
use wgpu::{util::TextureBlitter, Device, Queue, Texture, TextureFormat};

pub(super) struct Presenter {
    surface: Screen,
    size: wgpu::Extent3d,
    blit: TextureBlitter,
}

impl Presenter {
    pub fn present(
        slot: &mut Option<Self>,
        surface: Screen,
        adapter: &wgpu::Adapter,
        device: &Device,
        queue: &Queue,
        texture: &Texture,
    ) -> AppResult<()> {
        let size = texture.size();
        if slot
            .as_ref()
            .is_none_or(|p| p.size != size || !std::sync::Arc::ptr_eq(&p.surface, &surface))
        {
            let caps = surface.get_capabilities(adapter);
            let mut config = surface
                .get_default_config(adapter, size.width, size.height)
                .ok_or_else(|| unavailable("无法配置呈现目标"))?;
            config.format = [TextureFormat::Bgra8Unorm, TextureFormat::Rgba8Unorm]
                .into_iter()
                .find(|f| caps.formats.contains(f))
                .ok_or_else(|| unavailable("呈现格式不可用"))?;
            surface.configure(device, &config);
            *slot = Some(Self {
                surface,
                size,
                blit: TextureBlitter::new(device, config.format),
            });
        }
        let p = slot.as_ref().unwrap();
        let frame = p.surface.get_current_texture().map_err(unavailable)?;
        let mut encoder = device.create_command_encoder(&Default::default());
        p.blit.copy(
            device,
            &mut encoder,
            &texture.create_view(&Default::default()),
            &frame.texture.create_view(&Default::default()),
        );
        queue.submit([encoder.finish()]);
        frame.present();
        #[cfg(debug_assertions)]
        if std::env::var_os("EDRAW_DESKTOP_SMOKE").is_some() {
            eprintln!("present {}x{} (no readback)", size.width, size.height);
        }
        Ok(())
    }
}
