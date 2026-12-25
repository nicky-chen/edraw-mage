//! 原生画布。引擎的矢量项逐个编码为可重用的 Vello 场景，缩放和平移只改变合成变换。
//! GPU 资源按进程延迟建立，不持有编辑器、SQLite 连接或窗口句柄。
use crate::{
    engine::render::RenderItem,
    error::{AppError, AppResult},
};
use std::{
    collections::HashMap,
    sync::{mpsc, Mutex},
};
#[cfg(windows)]
pub(crate) mod composition;
#[cfg(target_os = "macos")]
pub(crate) mod metal;
mod present;
mod vector;
type Screen = std::sync::Arc<wgpu::Surface<'static>>;
fn instance() -> &'static wgpu::Instance {
    static INSTANCE: std::sync::OnceLock<wgpu::Instance> = std::sync::OnceLock::new();
    INSTANCE.get_or_init(wgpu::Instance::default)
}
#[derive(Debug, Clone, serde::Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CanvasSurface.ts")]
pub struct CanvasSurface {
    pub x: f64,
    pub y: f64,
    pub dpr: f64,
    pub grid: Option<[f64; 2]>,
}

use vello::kurbo::Affine;
use wgpu::{Device, Queue, TextureUsages};

#[derive(Debug, Clone, serde::Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CanvasRequest.ts")]
pub struct CanvasRequest {
    pub doc_id: String,
    pub page_id: String,
    pub ids: Vec<String>,
    // 视口物理像素尺寸及文档原点在其中的位置。
    pub width: u32,
    pub height: u32,
    pub left: f64,
    pub top: f64,
    pub scale: f64,
    #[serde(default)]
    #[ts(optional)]
    pub indexed: Option<bool>,
    #[serde(default)]
    #[ts(optional)]
    pub surface: Option<CanvasSurface>,
    #[serde(default)]
    #[ts(optional)]
    pub overlay: Option<f64>,
    #[serde(default)]
    #[ts(optional)]
    pub editing: Option<String>,
}

fn unavailable(err: impl std::fmt::Display) -> AppError {
    AppError::InvalidInput(format!("GPU 画布不可用: {err}"))
}

#[derive(Default)]
pub struct Batch {
    pub page_size: Option<crate::engine::model::PageSize>,
    pub background: Option<String>,
    pub corners: Option<[crate::engine::geom::Point; 4]>,
    pub marquee: Option<crate::engine::geom::Bounds>,
    pub items: Vec<RenderItem>,
    pub assets: HashMap<String, std::sync::Arc<crate::database::AssetRecord>>,
}

pub fn draw(req: CanvasRequest, batch: Batch) -> AppResult<Vec<u8>> {
    render(req, batch, None)
}
pub fn render(req: CanvasRequest, mut batch: Batch, screen: Option<Screen>) -> AppResult<Vec<u8>> {
    if req.surface.is_some() != screen.is_some() {
        return Err(unavailable("需要桌面呈现目标"));
    }
    if batch.items.is_empty() && screen.is_none() && req.overlay.is_none() {
        return Ok(vec![0; (req.width * req.height * 4) as usize]);
    }
    static GPU: Mutex<Option<Canvas>> = Mutex::new(None);
    let mut gpu = GPU.lock().map_err(|_| unavailable("设备状态异常"))?;
    // 离屏渲染可能先选了 Vulkan。首次连接窗口时按交换链要求重新选卡。
    if gpu.as_ref().is_none_or(|cached| {
        screen
            .as_ref()
            .is_some_and(|s| !cached.adapter.is_surface_supported(s))
    }) {
        *gpu = Some(pollster::block_on(Canvas::new(screen.as_deref()))?);
    }
    let canvas = gpu.as_mut().unwrap();
    canvas.resources.update(std::mem::take(&mut batch.assets))?;
    let mut scene = canvas.compose(&req, std::mem::take(&mut batch.items))?;
    vector::decorate(&mut scene, &req, &batch)?;
    let result = canvas.paint(&req, &scene, screen);
    if result.is_err() {
        *gpu = None;
    }
    result
}

struct Canvas {
    adapter: wgpu::Adapter,
    presenter: Option<present::Presenter>,
    device: Device,
    queue: Queue,
    renderer: vello::Renderer,
    resources: vector::Resources,
    visible: HashMap<String, (RenderItem, vello::Scene)>,
    target: Option<Target>,
}

impl Canvas {
    async fn new(compatible_surface: Option<&wgpu::Surface<'_>>) -> AppResult<Self> {
        let adapter = instance()
            .request_adapter(&wgpu::RequestAdapterOptions {
                compatible_surface,
                ..Default::default()
            })
            .await
            .map_err(unavailable)?;
        let info = adapter.get_info();
        if info.device_type == wgpu::DeviceType::Cpu {
            return Err(unavailable("无硬件适配器"));
        }
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor::default())
            .await
            .map_err(unavailable)?;
        let renderer = vello::Renderer::new(
            &device,
            vello::RendererOptions {
                antialiasing_support: vello::AaSupport::area_only(),
                ..Default::default()
            },
        )
        .map_err(unavailable)?;
        log::info!("GPU canvas {:?} {}", info.backend, info.name);
        #[cfg(test)]
        eprintln!("GPU canvas {:?} {}", info.backend, info.name);
        Ok(Self {
            adapter,
            presenter: None,
            device,
            queue,
            renderer,
            resources: vector::Resources::new(),
            visible: HashMap::new(),
            target: None,
        })
    }

    fn compose(&mut self, req: &CanvasRequest, items: Vec<RenderItem>) -> AppResult<vello::Scene> {
        let transform = Affine::translate((req.left, req.top)) * Affine::scale(req.scale);
        let mut frame = vello::Scene::new();
        let mut next = HashMap::with_capacity(items.len());
        // 巨幅总览可能一次引入数千段新文字。限制一次编码占用设备锁的时间，
        // 超预算时继续显示完整的 SVG，避免新视口排在过期的冷启动帧之后。
        // 普通编辑窗口允许完成一个批次，避免系统繁忙时反复冷启动。
        const MIN_BATCH: usize = 256;
        let started = std::time::Instant::now();
        for item in items {
            if next.len() >= MIN_BATCH && started.elapsed() > std::time::Duration::from_secs(3) {
                self.visible = next;
                return Err(unavailable("视口矢量编码超时"));
            }
            let part = match self.visible.remove(&item.id) {
                Some((prior, part)) if prior == item => part,
                _ => self.resources.encode(&item)?,
            };
            frame.append(&part, Some(transform));
            next.insert(item.id.clone(), (item, part));
        }
        self.visible = next;
        Ok(frame)
    }

    fn paint(
        &mut self,
        req: &CanvasRequest,
        scene: &vello::Scene,
        screen: Option<Screen>,
    ) -> AppResult<Vec<u8>> {
        let size = wgpu::Extent3d {
            width: req.width,
            height: req.height,
            depth_or_array_layers: 1,
        };
        if self
            .target
            .as_ref()
            .is_none_or(|t| t.texture.size() != size)
        {
            self.target = Some(Target::new(&self.device, size));
        }
        let target = self.target.as_mut().unwrap();
        self.renderer
            .render_to_texture(
                &self.device,
                &self.queue,
                scene,
                &target.texture.create_view(&Default::default()),
                &vello::RenderParams {
                    width: req.width,
                    height: req.height,
                    base_color: vello::peniko::Color::TRANSPARENT,
                    antialiasing_method: vello::AaConfig::Area,
                },
            )
            .map_err(unavailable)?;
        if let Some(surface) = screen {
            present::Presenter::present(
                &mut self.presenter,
                surface,
                &self.adapter,
                &self.device,
                &self.queue,
                &target.texture,
            )?;
            return Ok(Vec::new());
        }
        target.read(&self.device, &self.queue)
    }
}

/// 同尺寸帧复用输出纹理与暂存缓冲区。Vello 的输出已经是非预乘 RGBA。
struct Target {
    texture: wgpu::Texture,
    staging: Option<wgpu::Buffer>,
    stride: u32,
}
impl Target {
    fn new(device: &Device, size: wgpu::Extent3d) -> Self {
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("canvas"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: TextureUsages::STORAGE_BINDING
                | TextureUsages::COPY_SRC
                | TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let stride = (size.width * 4).next_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT);
        Self {
            texture,
            staging: None,
            stride,
        }
    }
    fn read(&mut self, device: &Device, queue: &Queue) -> AppResult<Vec<u8>> {
        let staging = self.staging.get_or_insert_with(|| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("canvas readback"),
                size: u64::from(self.stride) * u64::from(self.texture.height()),
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            })
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_texture_to_buffer(
            self.texture.as_image_copy(),
            wgpu::TexelCopyBufferInfo {
                buffer: staging,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(self.stride),
                    rows_per_image: None,
                },
            },
            self.texture.size(),
        );
        let index = queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::sync_channel(1);
        let slice = staging.slice(..);
        slice.map_async(wgpu::MapMode::Read, move |r| {
            let _ = tx.send(r);
        });
        device
            .poll(wgpu::PollType::WaitForSubmissionIndex(index))
            .map_err(unavailable)?;
        rx.recv().map_err(unavailable)?.map_err(unavailable)?;
        let data = slice.get_mapped_range();
        let width = self.texture.width() as usize * 4;
        let mut pixels = Vec::with_capacity(width * self.texture.height() as usize);
        for row in data.chunks_exact(self.stride as usize) {
            pixels.extend_from_slice(&row[..width]);
        }
        drop(data);
        staging.unmap();
        Ok(pixels)
    }
}
