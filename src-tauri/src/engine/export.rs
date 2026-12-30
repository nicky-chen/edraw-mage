//! 导出：整页的 SVG 文件与整份文档的矢量 PDF。
//!
//! 两条路都从渲染器的同一份渲染项（[`render_page`]）出图：界面、幻灯片与导出看到的是同一套几何。
//! 纯 Rust、不依赖 tauri——文件对话框与落盘在命令层。
//!
//! PDF 里没有一一对应的原语时这样降级（代码里都标了「降级」）：
//! - 文字转成路径填充：字形轮廓取自系统字体（[`TextMeasurer::glyph_outline`]），缺字走与排版度量
//!   同一条回退链，字距才与界面里排出来的一致。每个用到的字形（字体 + 字符 + 是否粗体）定义成
//!   一个 Form XObject，页面上按位置引用，重复的字只存一份。代价是 PDF 里的文字不可检索、不可复制。
//! - 粗体：没有按字重选字面（度量也没做），用同色描边把字形加粗。
//! - 斜体：中文字体基本没有斜体字面，界面里也是合成的；这里把字形做倾斜变换。
//! - 三种阴影与 GPU 画布共用覆盖率，PDF 用灰度软蒙版调制纯色，轮廓与文字仍走矢量。
//! - 虚线：照搬渲染项的 `stroke-dasharray`（渲染器已经按线宽缩放好）。
//! - 线性渐变使用轴向着色。复合线用引擎产生的多层轮廓裁剪，间隙透出下层内容。
//! - 线帽与转角是圆角，与画布一致（SVG 文件同理，见 `render::page_svg_fragment`）。

mod dxf;
mod flow;
pub use flow::flow_svg;
mod shadows;
pub use dxf::page_dxf;

use std::collections::HashMap;

use miniz_oxide::deflate::compress_to_vec_zlib;
use pdf_writer::types::{
    FunctionShadingType, LineCapStyle, LineJoinStyle, MaskType, PaintType, TilingType,
};
use pdf_writer::{Content, Filter, Finish, Name, Pdf, Rect, Ref, Settings, TextStr};

use super::decoration::Decoration;
use super::fill_tiles::PatternPaint;
use super::geom::{Bounds, Point};
use super::model::{CropRect, Document, LineCap, Page, Shadow, ShadowKind};
use super::page_fields::FieldContext;
use super::render::{page_to_svg_at, render_page, RenderItem, TextLine};
use super::shapes::path::{self, PathCmd};
use super::text::{FontMetrics, GlyphOutline, OutlineCmd, TextMeasurer};

/// 纸面白：页面没有设背景色时导出用的底色（模型里 `None` 就是纸面白，与画布一致）。
pub const PAPER_WHITE: &str = "#ffffff";

const XML_DECLARATION: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";

/// 粗体把字形加粗多少（em）：没有按字重选字面，用同色描边补。
const BOLD_STROKE_EM: f64 = 0.05;
/// 粗体字的步进放大多少（与系统字体度量里的加宽一致，行宽才对得上）。
const BOLD_ADVANCE: f64 = 1.06;
/// 斜体把字形倾斜多少（横坐标随高度的变化率）。
const ITALIC_SHEAR: f64 = 0.2;
/// 没有字体度量时，基线在行中心下方这么多个 em（常见字体上下延伸的中点）。
const ESTIMATED_CENTRAL_EM: f64 = 0.35;
/// 坐标保留三位小数（pt），矩阵元素保留六位：再细只会长体积。
const COORD_PRECISION: f64 = 1000.0;
const MATRIX_PRECISION: f64 = 1_000_000.0;

// ---------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------

/// 整页写成可以独立打开的 SVG 文件（UTF-8）。`transparent` 为真去掉页面底色
/// （「透明背景」的图片就是照它栅格化的）；否则没有背景色的页面铺纸面白。
#[cfg(test)]
pub fn page_svg(page: &Page, measurer: &dyn TextMeasurer, transparent: bool) -> String {
    page_svg_at(page, measurer, transparent, FieldContext::default())
}

/// `<svg>…</svg>`（不带 XML 声明）：渲染器的整页 SVG，底色按 `transparent` 处理。
#[cfg(test)]
fn page_svg_at(
    page: &Page,
    measurer: &dyn TextMeasurer,
    transparent: bool,
    context: FieldContext,
) -> String {
    page_svg_with_options(
        page,
        measurer,
        context,
        &super::dto::ExportSvgRequest {
            transparent,
            ..Default::default()
        },
    )
}

pub fn page_svg_with_options(
    page: &Page,
    measurer: &dyn TextMeasurer,
    context: FieldContext,
    req: &super::dto::ExportSvgRequest,
) -> String {
    let mut paper = page.clone();
    if req.omit_background == Some(true) {
        paper.background_image = None;
        paper.background = None;
    }
    if req.transparent {
        paper.background = None;
    } else if paper.background.is_none() {
        paper.background = Some(PAPER_WHITE.to_string());
    }
    // 渲染器已按底色、背景图、装饰、元素顺序绘制整页。
    let mut out = String::from(XML_DECLARATION);
    out.push_str(&page_to_svg_at(
        &paper,
        measurer,
        context,
        req.grid,
        req.crop == Some(true),
    ));
    out
}

// ---------------------------------------------------------------------------
// 图片：PDF 内嵌
// ---------------------------------------------------------------------------

/// 能写进 PDF 的图片：静态画面解成 RGB 样本与独立软蒙版（再用 Flate 压），JPEG 原样按 DCTDecode 嵌入（PDF 直接认）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmbeddedImage {
    Rgb {
        width: u32,
        height: u32,
        /// 逐像素 RGB（每个像素 3 字节）。
        samples: Vec<u8>,
        alpha: Option<Vec<u8>>,
    },
    Jpeg {
        width: u32,
        height: u32,
        /// 原始 JPEG 字节（含 SOI / EOI）。
        data: Vec<u8>,
        /// 单通道（灰度）还是三通道。
        gray: bool,
    },
}

impl EmbeddedImage {
    fn size(&self) -> (u32, u32) {
        match self {
            Self::Rgb { width, height, .. } | Self::Jpeg { width, height, .. } => (*width, *height),
        }
    }
}

/// PDF 以静态首帧表示动画。透明度单独保留，不能预先合成到白底。
pub fn embed_image(mime: &str, bytes: &[u8]) -> Option<EmbeddedImage> {
    if mime == "image/jpeg" {
        // PDF 仍保留原始 JPEG 数据。只有帧头而没有扫描数据的坏图也能读出尺寸。
        let (width, height, gray) = jpeg_header(bytes)?;
        decode_rgba(mime, bytes)?;
        return Some(EmbeddedImage::Jpeg {
            width,
            height,
            data: bytes.to_vec(),
            gray,
        });
    }
    let (width, height, rgba) = decode_rgba(mime, bytes)?;
    let mut samples = Vec::with_capacity(rgba.len() / 4 * 3);
    let mut mask = Vec::with_capacity(rgba.len() / 4);
    for pixel in rgba.as_chunks::<4>().0 {
        samples.extend_from_slice(&pixel[..3]);
        mask.push(pixel[3]);
    }
    let alpha = mask.iter().any(|&v| v != 255).then_some(mask);
    Some(EmbeddedImage::Rgb {
        width,
        height,
        samples,
        alpha,
    })
}

/// 导出与原生画布共用图片解码边界。外部资源一律禁用。
pub(crate) fn decode_rgba(mime: &str, bytes: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    const MAX_PIXELS: u64 = 24_000_000;
    let (width, height, rgba) = if mime == "image/svg+xml" {
        use resvg::{tiny_skia, usvg};
        let mut options = usvg::Options::default();
        // 绝不让导入的 SVG 读取文件系统上的相邻文件。
        options.image_href_resolver.resolve_string = Box::new(|_, _| None);
        if bytes.windows(5).any(|part| part == b"<text") {
            options.fontdb_mut().load_system_fonts();
        }
        let tree = usvg::Tree::from_data(bytes, &options).ok()?;
        let size = tree.size().to_int_size();
        let (w, h) = (size.width(), size.height());
        if u64::from(w) * u64::from(h) > MAX_PIXELS {
            return None;
        }
        let mut pixmap = tiny_skia::Pixmap::new(w, h)?;
        resvg::render(
            &tree,
            tiny_skia::Transform::identity(),
            &mut pixmap.as_mut(),
        );
        let rgba: Vec<u8> = pixmap
            .pixels()
            .iter()
            .flat_map(|pixel| {
                let c = pixel.demultiply();
                [c.red(), c.green(), c.blue(), c.alpha()]
            })
            .collect();
        (w, h, rgba)
    } else {
        use image::{ImageFormat, ImageReader, Limits};
        let format = match mime {
            "image/jpeg" => ImageFormat::Jpeg,
            "image/png" => ImageFormat::Png,
            "image/gif" => ImageFormat::Gif,
            "image/webp" => ImageFormat::WebP,
            _ => return None,
        };
        let reader = || ImageReader::with_format(std::io::Cursor::new(bytes), format);
        let (w, h) = reader().into_dimensions().ok()?;
        if u64::from(w) * u64::from(h) > MAX_PIXELS {
            return None;
        }
        let mut decoder = reader();
        let mut limits = Limits::default();
        limits.max_alloc = Some(MAX_PIXELS * 8);
        decoder.limits(limits);
        let rgba = decoder.decode().ok()?.into_rgba8();
        (w, h, rgba.into_raw())
    };
    Some((width, height, rgba))
}

/// JPEG 的尺寸与通道数。基线、扩展顺序和渐进编码均由 PDF 阅读器解码。
fn jpeg_header(bytes: &[u8]) -> Option<(u32, u32, bool)> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return None;
    }
    let mut at = 2usize;
    while at + 4 <= bytes.len() {
        if bytes[at] != 0xFF {
            at += 1;
            continue;
        }
        let marker = bytes[at + 1];
        at += 2;
        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if marker == 0xD9 {
            break;
        }
        let length = usize::from(u16::from_be_bytes([bytes[at], bytes[at + 1]]));
        if length < 2 || at + length > bytes.len() {
            return None;
        }
        // SOF0（基线）/ SOF1（扩展顺序）：长度之后依次是精度、高、宽、通道数
        if (0xC0..=0xC2).contains(&marker) {
            if length < 8 {
                return None;
            }
            let precision = *bytes.get(at + 2)?;
            let height = u32::from(u16::from_be_bytes([bytes[at + 3], bytes[at + 4]]));
            let width = u32::from(u16::from_be_bytes([bytes[at + 5], bytes[at + 6]]));
            let components = *bytes.get(at + 7)?;
            if precision != 8 || width == 0 || height == 0 || !(components == 1 || components == 3)
            {
                return None;
            }
            return Some((width, height, components == 1));
        }
        at += length;
    }
    None
}

// ---------------------------------------------------------------------------
// 仿射变换
// ---------------------------------------------------------------------------

/// 仿射变换，与 PDF 的 `cm` 操作数同序：`x' = a x + c y + e`，`y' = b x + d y + f`。
#[derive(Debug, Clone, Copy, PartialEq)]
struct Affine {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
}

impl Affine {
    const IDENTITY: Self = Self {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        e: 0.0,
        f: 0.0,
    };

    fn translate(x: f64, y: f64) -> Self {
        Self {
            e: x,
            f: y,
            ..Self::IDENTITY
        }
    }

    fn scale(x: f64, y: f64) -> Self {
        Self {
            a: x,
            d: y,
            ..Self::IDENTITY
        }
    }

    /// 绕 `(cx, cy)` 旋转多少度。页面坐标 y 向下时正角是顺时针，与 SVG 的 `rotate` 一致。
    fn rotate(degrees: f64, cx: f64, cy: f64) -> Self {
        let (sin, cos) = degrees.to_radians().sin_cos();
        Self::translate(-cx, -cy)
            .then(&Self {
                a: cos,
                b: sin,
                c: -sin,
                d: cos,
                e: 0.0,
                f: 0.0,
            })
            .then(&Self::translate(cx, cy))
    }

    /// 先应用自己、再应用 `next`。
    fn then(&self, next: &Self) -> Self {
        Self {
            a: next.a * self.a + next.c * self.b,
            b: next.b * self.a + next.d * self.b,
            c: next.a * self.c + next.c * self.d,
            d: next.b * self.c + next.d * self.d,
            e: next.a * self.e + next.c * self.f + next.e,
            f: next.b * self.e + next.d * self.f + next.f,
        }
    }

    /// 线稿导出直接把变换应用到顶点和文本锚点。
    fn apply(&self, point: Point) -> Point {
        Point::new(
            self.a * point.x + self.c * point.y + self.e,
            self.b * point.x + self.d * point.y + self.f,
        )
    }

    /// `cm` 的操作数：去掉浮点噪声（`cos 90°` 的 `6e-17`）与负零。
    fn to_pdf(self) -> [f32; 6] {
        [self.a, self.b, self.c, self.d, self.e, self.f].map(|value| snap(value, MATRIX_PRECISION))
    }
}

/// 按精度取整并转成 PDF 用的单精度；不是有限数（NaN / 无穷）一律按 0，
/// 不让一个坏坐标毁掉整份文件。
fn snap(value: f64, precision: f64) -> f32 {
    if value.is_finite() {
        ((value * precision).round() / precision + 0.0) as f32
    } else {
        0.0
    }
}

fn coord(value: f64) -> f32 {
    snap(value, COORD_PRECISION)
}

/// 渲染项元素框内的变换：绕中心旋转 + 镜像，不含位移。与渲染器写给界面的变换列表
/// `rotate(θ cx cy) translate(w 0) scale(-1 1) …` 同序——列表里靠右的先作用，所以这里从镜像开始、
/// 逐个往后接（先镜像，再旋转）。`with_flip` 为假时不镜像（文字行不跟随翻转，保持可读）。
fn local_matrix(item: &RenderItem, with_flip: bool) -> Affine {
    let mut matrix = Affine::IDENTITY;
    if with_flip {
        if item.flip_h {
            matrix = matrix
                .then(&Affine::scale(-1.0, 1.0))
                .then(&Affine::translate(item.width, 0.0));
        }
        if item.flip_v {
            matrix = matrix
                .then(&Affine::scale(1.0, -1.0))
                .then(&Affine::translate(0.0, item.height));
        }
    }
    matrix.then(&Affine::rotate(
        item.rotation,
        item.width / 2.0,
        item.height / 2.0,
    ))
}

// ---------------------------------------------------------------------------
// 颜色
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
struct Rgba {
    r: f32,
    g: f32,
    b: f32,
    a: f32,
}

/// 十六进制颜色：`rgb` / `rrggbb` / `rrggbbaa`，`#` 可省。引擎与界面只产生这一种写法；
/// 解析不了的按黑色画（漏画比颜色不对更糟）。
/// 十六进制颜色乘一个不透明度（`#rrggbb` / `#rrggbbaa` → `#rrggbbaa`）。
fn with_opacity(color: &str, opacity: f64) -> String {
    let base = parse_color(color);
    let alpha = (f64::from(base.a) * opacity).clamp(0.0, 1.0);
    format!(
        "#{:02x}{:02x}{:02x}{:02x}",
        (base.r * 255.0).round() as u8,
        (base.g * 255.0).round() as u8,
        (base.b * 255.0).round() as u8,
        (alpha * 255.0).round() as u8
    )
}

fn parse_color(text: &str) -> Rgba {
    let black = Rgba {
        r: 0.0,
        g: 0.0,
        b: 0.0,
        a: 1.0,
    };
    let digits = text.trim().trim_start_matches('#');
    if !digits.is_ascii() {
        return black;
    }
    // 每个通道一个字节；一位的 `f` 就是两位的 `ff`
    let channel = |from: usize, width: usize| {
        u32::from_str_radix(&digits[from..from + width], 16)
            .ok()
            .map(|value| if width == 1 { value * 17 } else { value })
    };
    let (r, g, b, a) = match digits.len() {
        3 => (channel(0, 1), channel(1, 1), channel(2, 1), None),
        6 => (channel(0, 2), channel(2, 2), channel(4, 2), None),
        8 => (channel(0, 2), channel(2, 2), channel(4, 2), channel(6, 2)),
        _ => return black,
    };
    let unit = |value: Option<u32>| value.map(|value| value as f32 / 255.0);
    match (unit(r), unit(g), unit(b)) {
        (Some(r), Some(g), Some(b)) => Rgba {
            r,
            g,
            b,
            a: unit(a).unwrap_or(1.0),
        },
        _ => black,
    }
}

/// 渲染项里的颜色串 → 颜色；空串、`none` 与 `None` 都是「没有这种颜料」。
fn color_of(text: Option<&str>) -> Option<Rgba> {
    text.filter(|text| !text.is_empty() && *text != "none")
        .map(parse_color)
}

// ---------------------------------------------------------------------------
// 路径
// ---------------------------------------------------------------------------

/// 把渲染项的 SVG 路径写进内容流（`m` / `l` / `c` / `h`）。二次贝塞尔升阶成三次，
/// 圆弧换成三次贝塞尔——PDF 的路径没有这两种指令。
fn write_path(content: &mut Content, d: &str) {
    let mut current = Point::ZERO;
    for cmd in path::parse(d) {
        match cmd {
            PathCmd::Move(point) => {
                current = point;
                content.move_to(coord(point.x), coord(point.y));
            }
            PathCmd::Line(point) => {
                current = point;
                content.line_to(coord(point.x), coord(point.y));
            }
            PathCmd::Quad(control, to) => {
                // 升阶：两个控制点在「原控制点 → 两端」的三分之二处
                let first = current.lerp(control, 2.0 / 3.0);
                let second = to.lerp(control, 2.0 / 3.0);
                content.cubic_to(
                    coord(first.x),
                    coord(first.y),
                    coord(second.x),
                    coord(second.y),
                    coord(to.x),
                    coord(to.y),
                );
                current = to;
            }
            PathCmd::Cubic(first, second, to) => {
                content.cubic_to(
                    coord(first.x),
                    coord(first.y),
                    coord(second.x),
                    coord(second.y),
                    coord(to.x),
                    coord(to.y),
                );
                current = to;
            }
            PathCmd::Arc {
                rx,
                ry,
                rotation,
                large,
                sweep,
                to,
            } => {
                let cubics = arc_to_cubics(current, rx, ry, rotation, large, sweep, to);
                if cubics.is_empty() && to != current {
                    // 半径退化成 0：按直线走到终点，路径不断开
                    content.line_to(coord(to.x), coord(to.y));
                }
                for [first, second, end] in cubics {
                    content.cubic_to(
                        coord(first.x),
                        coord(first.y),
                        coord(second.x),
                        coord(second.y),
                        coord(end.x),
                        coord(end.y),
                    );
                }
                current = to;
            }
            PathCmd::Close => {
                content.close_path();
            }
        }
    }
}

/// 椭圆弧 → 三次贝塞尔（SVG 规范 F.6.5：端点参数化换算成中心参数化，每段不超过 90°）。
/// 返回每段的（控制点一, 控制点二, 终点）。半径为 0 或两端重合时是空段（按规范是 no-op）。
fn arc_to_cubics(
    from: Point,
    rx: f64,
    ry: f64,
    rotation: f64,
    large: bool,
    sweep: bool,
    to: Point,
) -> Vec<[Point; 3]> {
    let mut rx = rx.abs();
    let mut ry = ry.abs();
    if !(rx > f64::EPSILON && ry > f64::EPSILON) || from == to {
        return Vec::new();
    }
    let (sin_phi, cos_phi) = rotation.to_radians().sin_cos();
    // 两端的半差，旋到椭圆的主轴方向
    let half = Point::new((from.x - to.x) / 2.0, (from.y - to.y) / 2.0);
    let x1 = cos_phi * half.x + sin_phi * half.y;
    let y1 = -sin_phi * half.x + cos_phi * half.y;
    // 两点离得比椭圆的直径还远：等比放大椭圆，让它正好穿过两端
    let reach = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry);
    if reach > 1.0 {
        let grow = reach.sqrt();
        rx *= grow;
        ry *= grow;
    }
    // 四个候选圆心里按「大弧 / 顺逆时针」两个标志挑一个
    let sign = if large != sweep { 1.0 } else { -1.0 };
    let numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
    let denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1;
    let factor = sign * (numerator / denominator).max(0.0).sqrt();
    let cx1 = factor * rx * y1 / ry;
    let cy1 = -factor * ry * x1 / rx;
    let center = Point::new(
        cos_phi * cx1 - sin_phi * cy1 + (from.x + to.x) / 2.0,
        sin_phi * cx1 + cos_phi * cy1 + (from.y + to.y) / 2.0,
    );
    let start_unit = Point::new((x1 - cx1) / rx, (y1 - cy1) / ry);
    let end_unit = Point::new((-x1 - cx1) / rx, (-y1 - cy1) / ry);
    let start_angle = signed_angle(Point::new(1.0, 0.0), start_unit);
    let mut sweep_angle = signed_angle(start_unit, end_unit);
    if !sweep && sweep_angle > 0.0 {
        sweep_angle -= std::f64::consts::TAU;
    } else if sweep && sweep_angle < 0.0 {
        sweep_angle += std::f64::consts::TAU;
    }
    let segments = (sweep_angle.abs() / std::f64::consts::FRAC_PI_2)
        .ceil()
        .max(1.0) as usize;
    (1..=segments)
        .map(|segment| {
            let start = start_angle + sweep_angle * (segment - 1) as f64 / segments as f64;
            let end = start_angle + sweep_angle * segment as f64 / segments as f64;
            let point = |theta: f64| {
                Point::new(
                    center.x + rx * theta.cos() * cos_phi - ry * theta.sin() * sin_phi,
                    center.y + rx * theta.cos() * sin_phi + ry * theta.sin() * cos_phi,
                )
            };
            let tangent = |theta: f64| {
                Point::new(
                    -rx * theta.sin() * cos_phi - ry * theta.cos() * sin_phi,
                    -rx * theta.sin() * sin_phi + ry * theta.cos() * cos_phi,
                )
            };
            let alpha = 4.0 / 3.0 * ((end - start) / 4.0).tan();
            [
                point(start).add(tangent(start).scale(alpha)),
                point(end).sub(tangent(end).scale(alpha)),
                point(end),
            ]
        })
        .collect()
}

/// 有向角 `from → to`（弧度，−π..π）。
fn signed_angle(from: Point, to: Point) -> f64 {
    (from.x * to.y - from.y * to.x).atan2(from.x * to.x + from.y * to.y)
}

/// 把一个字形的轮廓写进内容流（字体单位）。换算与 [`write_path`] 相同。
fn write_outline(content: &mut Content, outline: &[OutlineCmd]) {
    let mut current = Point::ZERO;
    for cmd in outline {
        match *cmd {
            OutlineCmd::Move(point) => {
                current = point;
                content.move_to(coord(point.x), coord(point.y));
            }
            OutlineCmd::Line(point) => {
                current = point;
                content.line_to(coord(point.x), coord(point.y));
            }
            OutlineCmd::Quad(control, to) => {
                let first = current.lerp(control, 2.0 / 3.0);
                let second = to.lerp(control, 2.0 / 3.0);
                content.cubic_to(
                    coord(first.x),
                    coord(first.y),
                    coord(second.x),
                    coord(second.y),
                    coord(to.x),
                    coord(to.y),
                );
                current = to;
            }
            OutlineCmd::Cubic(first, second, to) => {
                content.cubic_to(
                    coord(first.x),
                    coord(first.y),
                    coord(second.x),
                    coord(second.y),
                    coord(to.x),
                    coord(to.y),
                );
                current = to;
            }
            OutlineCmd::Close => {
                content.close_path();
            }
        }
    }
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

/// 整份文档写成矢量 PDF：文档每一页对应 PDF 的一页，页面尺寸就是 MediaBox（pt）。
/// 页面按文档顺序排列；文字转成路径（见模块说明）。
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "不带图片的 PDF 只有测试在用（命令层走带图片的那份）"
    )
)]
pub fn document_pdf(doc: &Document, measurer: &dyn TextMeasurer) -> Vec<u8> {
    document_pdf_with_images(doc, measurer, &HashMap::new())
}

/// 同 [`document_pdf`]，另外把图片元素内嵌进 PDF：键是页面上 `ImageElement.asset_id`，
/// 值是已经解好的图片（见 [`embed_image`]）。找不到的图片跳过、其余照常导出。
pub fn document_pdf_with_images(
    doc: &Document,
    measurer: &dyn TextMeasurer,
    images: &HashMap<String, EmbeddedImage>,
) -> Vec<u8> {
    write_pdf(doc, measurer, true, images)
}

/// 一个字形：哪个字体、哪个字、粗不粗。斜体是摆放时的变换，不另存一份。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct GlyphKey {
    family: String,
    ch: char,
    bold: bool,
}

/// 整份文档共用的资源：用到的字形与透明度状态。同一个字形 / 同一个不透明度只定义一次。
#[derive(Default)]
struct Shared {
    shadows: shadows::Masks,
    index: HashMap<GlyphKey, usize>,
    /// （字形, 对象引用, 轮廓），按首次用到的顺序。
    glyphs: Vec<(GlyphKey, Ref, GlyphOutline)>,
    /// （不透明度, 对象引用）。
    alphas: Vec<(f32, Ref)>,
    /// （资源 id, 对象引用），按首次用到的顺序。
    images: Vec<(String, Ref)>,
    image_index: HashMap<String, usize>,
    /// 单元按样式和两种色值共用，尺寸、旋转和整体透明度归元素。
    cells: Vec<(Ref, PatternPaint)>,
    cell_index: HashMap<(super::model::TileStyle, String, String), Ref>,
}

impl Shared {
    fn write_cells(
        &mut self,
        pdf: &mut Pdf,
        alloc: &mut Ref,
        raster: &HashMap<String, EmbeddedImage>,
        compress: bool,
    ) {
        for (id, tile) in std::mem::take(&mut self.cells) {
            let mut painter = PagePainter::new(self, alloc, raster);
            painter.fill_rect(
                Bounds::from_rect(0., 0., tile.width, tile.height),
                Affine::IDENTITY,
                parse_color(&tile.background),
            );
            let ink = parse_color(&tile.foreground);
            for shape in tile.paint_paths() {
                if let Some(width) = shape.stroke {
                    painter.stroke_path(
                        &shape.d,
                        Affine::IDENTITY,
                        ink,
                        width,
                        None,
                        LineCap::Round,
                    );
                } else {
                    painter.fill_path(&shape.d, Affine::IDENTITY, ink);
                }
            }
            let painted = painter.finish();
            let data = stream_data(&painted.content, compress);
            let mut pattern = pdf.tiling_pattern(id, &data);
            if compress {
                pattern.filter(Filter::FlateDecode);
            }
            let (w, h) = (coord(tile.width), coord(tile.height));
            pattern
                .paint_type(PaintType::Colored)
                .tiling_type(TilingType::ConstantSpacing)
                .bbox(Rect::new(0., 0., w, h))
                .x_step(w)
                .y_step(h);
            let mut resources = pattern.resources();
            painted.write_states(&mut resources);
        }
    }

    fn glyph(&mut self, key: GlyphKey, outline: GlyphOutline, alloc: &mut Ref) -> Ref {
        if let Some(&at) = self.index.get(&key) {
            return self.glyphs[at].1;
        }
        let id = alloc.bump();
        self.index.insert(key.clone(), self.glyphs.len());
        self.glyphs.push((key, id, outline));
        id
    }

    fn image(&mut self, asset: &str, alloc: &mut Ref) -> (usize, Ref) {
        if let Some(&index) = self.image_index.get(asset) {
            return (index, self.images[index].1);
        }
        let id = alloc.bump();
        let index = self.images.len();
        self.image_index.insert(asset.to_string(), index);
        self.images.push((asset.to_string(), id));
        (index, id)
    }

    fn alpha(&mut self, alpha: f32, alloc: &mut Ref) -> Ref {
        if let Some((_, id)) = self.alphas.iter().find(|(value, _)| *value == alpha) {
            return *id;
        }
        let id = alloc.bump();
        self.alphas.push((alpha, id));
        id
    }
}

struct BackgroundTile {
    pattern: Ref,
    image: Ref,
    width: f32,
    height: f32,
}

struct TiledFill {
    picture: Option<(Ref, f32, f32)>,
    form: Ref,
    cell: Ref,
    width: f32,
    height: f32,
}

struct AxialPaint {
    id: Ref,
    from: Rgba,
    to: Rgba,
    coords: [f32; 4],
    /// 两端透明度不同时使用，蒙版与颜色共用局部坐标。
    mask: Option<(Ref, Rect)>,
}

/// 页面或平铺单元的内容流与引用的资源。
struct PaintedPage {
    content: Vec<u8>,
    glyphs: Vec<(usize, Ref)>,
    states: Vec<(usize, Ref)>,
    images: Vec<(usize, Ref)>,
    tile: Option<BackgroundTile>,
    fills: Vec<TiledFill>,
    gradients: Vec<AxialPaint>,
}

impl PaintedPage {
    fn write_states(&self, resources: &mut pdf_writer::writers::Resources<'_>) {
        if !self.states.is_empty() {
            let mut states = resources.ext_g_states();
            for (index, id) in &self.states {
                states.pair(Name(format!("GS{index}").as_bytes()), *id);
            }
        }
    }
}

/// 画一页。内容流用的是页面坐标（原点左上、y 向下，与文档一致），开头一个矩阵把它翻成 PDF 的 y 向上。
struct PagePainter<'a> {
    content: Content,
    shared: &'a mut Shared,
    alloc: &'a mut Ref,
    glyphs: Vec<(usize, Ref)>,
    states: Vec<(usize, Ref)>,
    images: Vec<(usize, Ref)>,
    tile: Option<BackgroundTile>,
    fills: Vec<TiledFill>,
    gradients: Vec<AxialPaint>,
    /// 这份文档里可用的图片（资源 id → 解好的图片）。
    raster: &'a HashMap<String, EmbeddedImage>,
}

impl<'a> PagePainter<'a> {
    fn new(
        shared: &'a mut Shared,
        alloc: &'a mut Ref,
        raster: &'a HashMap<String, EmbeddedImage>,
    ) -> Self {
        Self {
            content: Content::with_settings(Settings { pretty: false }),
            shared,
            alloc,
            glyphs: Vec::new(),
            states: Vec::new(),
            images: Vec::new(),
            tile: None,
            fills: Vec::new(),
            gradients: Vec::new(),
            raster,
        }
    }

    fn page(
        &mut self,
        page: &Page,
        measurer: &dyn TextMeasurer,
        context: FieldContext,
        options: &super::dto::ExportPdfRequest,
    ) -> Option<Bounds> {
        let (width, height) = paper_size(page);
        self.content.save_state();
        self.content
            .transform([1.0, 0.0, 0.0, -1.0, 0.0, coord(height)]);
        // 伸出页面的内容不画
        if options.paginate != Some(true) && options.crop != Some(true) {
            self.content.rect(0.0, 0.0, coord(width), coord(height));
            self.content.clip_nonzero();
            self.content.end_path();
        }
        let paper = page.background.as_deref().unwrap_or(PAPER_WHITE);
        self.fill_rect(
            Bounds::from_rect(0.0, 0.0, width, height),
            Affine::IDENTITY,
            parse_color(paper),
        );
        self.page_background(page);
        if let Some(step) = options.grids.as_ref().and_then(|v| v.get(context.index)) {
            self.content.save_state();
            self.apply_alpha(0.6);
            self.content
                .set_stroke_rgb(148. / 255., 163. / 255., 184. / 255.)
                .set_line_width(0.35);
            for n in 0..=(width / step.x).floor() as usize {
                let x = coord(n as f64 * step.x);
                self.content.move_to(x, 0.).line_to(x, coord(height));
            }
            for n in 0..=(height / step.y).floor() as usize {
                let y = coord(n as f64 * step.y);
                self.content.move_to(0., y).line_to(coord(width), y);
            }
            self.content.stroke().restore_state();
        }
        for decoration in context.decorations(page, measurer) {
            self.paint_decoration(&decoration, measurer);
        }
        let env = crate::engine::placeholders::TextEnv::of(page, &context);
        let items = render_page(page, measurer, &env);
        for item in &items {
            self.item(item, measurer);
        }
        self.content.restore_state();
        if options.crop == Some(true) {
            super::render::export_extent(&items)
        } else {
            None
        }
    }

    /// 页面背景图：铺满 / 居中一张 / 按原始显示尺寸平铺。
    fn page_background(&mut self, page: &Page) {
        use super::model::BackgroundFit;
        let Some(image) = &page.background_image else {
            return;
        };
        if !self.raster.contains_key(&image.asset_id) {
            return;
        }
        let (width, height) = paper_size(page);
        match image.fit {
            BackgroundFit::Stretch => {
                self.image(
                    &image.asset_id,
                    (0, 0),
                    width,
                    height,
                    &Affine::IDENTITY,
                    None,
                );
            }
            BackgroundFit::Center => {
                if image.width > 0.0 && image.height > 0.0 {
                    let matrix = Affine::translate(
                        (width - image.width) / 2.0,
                        (height - image.height) / 2.0,
                    );
                    self.image(
                        &image.asset_id,
                        (0, 0),
                        image.width,
                        image.height,
                        &matrix,
                        None,
                    );
                }
            }
            BackgroundFit::Tile => {
                let (w, h) = (coord(image.width), coord(image.height));
                if !(w > 0.0 && h > 0.0 && w.is_finite() && h.is_finite()) {
                    return;
                }
                let (_, id) = self.shared.image(&image.asset_id, self.alloc);
                self.tile = Some(BackgroundTile {
                    pattern: self.alloc.bump(),
                    image: id,
                    width: w,
                    height: h,
                });
                self.content
                    .save_state()
                    .set_fill_color_space(Name(b"Pattern"))
                    .set_fill_pattern([], Name(b"Background"))
                    .rect(0., 0., coord(width), coord(height))
                    .fill_nonzero()
                    .restore_state();
            }
        }
    }

    /// 页面装饰：边框只描边、标题逐行画、水印在每个锚点上绕锚点旋转后逐行画（不透明度乘进字色）。
    fn paint_decoration(&mut self, decoration: &Decoration, measurer: &dyn TextMeasurer) {
        match decoration {
            Decoration::Frame {
                path,
                stroke,
                stroke_width,
                stroke_opacity,
                stroke_dasharray,
            } => {
                let mut color = parse_color(stroke);
                color.a = (f64::from(color.a) * stroke_opacity) as f32;
                self.stroke_path(
                    path,
                    Affine::IDENTITY,
                    color,
                    *stroke_width,
                    stroke_dasharray.as_deref(),
                    LineCap::Round,
                );
            }
            Decoration::Title { lines } => {
                for line in lines {
                    self.text_line(line, Affine::IDENTITY, measurer);
                }
            }
            Decoration::Watermark {
                lines,
                tiles,
                rotation,
                opacity,
            } => {
                for tile in tiles {
                    let matrix = Affine::rotate(*rotation, 0.0, 0.0)
                        .then(&Affine::translate(tile.x, tile.y));
                    for line in lines {
                        let mut faded = line.clone();
                        faded.style.color = with_opacity(&line.style.color, *opacity);
                        self.text_line(&faded, matrix, measurer);
                    }
                }
            }
        }
    }

    /// 画一张图片：单位正方形先翻到元素框的 y 向下坐标系，再套元素的局部变换与页面位置。
    /// 有裁剪区时只露裁剪区：先把画布夹在元素框里，再把图片单位方框映射到裁剪窗口上。
    fn image(
        &mut self,
        asset: &str,
        _size: (u32, u32),
        width: f64,
        height: f64,
        matrix: &Affine,
        crop: Option<CropRect>,
    ) {
        if !(width.is_finite() && height.is_finite()) || width <= 0.0 || height <= 0.0 {
            return;
        }
        let (index, _) = self.shared.image(asset, self.alloc);
        if !self.images.iter().any(|(used, _)| *used == index) {
            let id = self.shared.images[index].1;
            self.images.push((index, id));
        }
        let unit = Affine {
            a: width,
            b: 0.0,
            c: 0.0,
            d: -height,
            e: 0.0,
            f: height,
        };
        self.content.save_state();
        self.content.transform(unit.then(matrix).to_pdf());
        if let Some(crop) = crop.filter(|c| c.width > 0.0 && c.height > 0.0) {
            // 夹在元素框（此时坐标系的单位方框）里，再把图片单位方框挪成裁剪窗口
            self.content.rect(0.0, 0.0, 1.0, 1.0);
            self.content.clip_nonzero().end_path();
            // `unit` 已经把图片单位方框翻成 y 向下：窗口的纵向平移要按同一套坐标算
            //（`crop.y` 是从图片顶部量的），否则裁出来的是上下镜像的那一块
            let window = Affine {
                a: 1.0 / crop.width,
                b: 0.0,
                c: 0.0,
                d: 1.0 / crop.height,
                e: -crop.x / crop.width,
                f: (crop.y + crop.height - 1.0) / crop.height,
            };
            self.content.transform(window.to_pdf());
        }
        self.content.x_object(Name(format!("I{index}").as_bytes()));
        self.content.restore_state();
    }

    fn item(&mut self, item: &RenderItem, measurer: &dyn TextMeasurer) {
        let placement = Affine::translate(item.x, item.y);
        let local = local_matrix(item, true);
        let inner = item
            .shadow
            .as_ref()
            .filter(|s| s.shadow_kind == ShadowKind::Inner);
        if let (Some(path), Some(shadow), None) = (&item.path, &item.shadow, inner) {
            self.shadow(item, path, shadow, local);
        }
        // 先元素框内的变换、再平移到页面位置（与界面 `translate(x y) rotate(…)` 的作用顺序一致）
        let matrix = local.then(&placement);
        // 图片元素：把资源按元素框铺满（图片的 y 轴在 PDF 里朝上，局部矩阵再翻一次）
        let image_asset = item
            .href
            .as_deref()
            .and_then(|href| href.strip_prefix("asset:"));
        if let (Some(asset), None) = (image_asset, item.photo_rect) {
            if let Some(image) = self.raster.get(asset) {
                self.image(
                    asset,
                    image.size(),
                    item.width,
                    item.height,
                    &matrix,
                    item.crop,
                );
            }
        }
        let mut stroke = stroke_style(item);
        if let Some((color, ..)) = &mut stroke {
            color.a *= item.stroke_opacity as f32;
        }
        let text_rect;
        let path = if item.kind == super::render::RenderItemKind::Text
            && (item.fill.is_some() || stroke.is_some())
        {
            text_rect = format!("M0 0 H{} V{} H0 Z", item.width, item.height);
            Some(text_rect.as_str())
        } else {
            item.path.as_deref()
        };
        if let Some(path) = path {
            let mut fill = color_of(item.fill.as_deref());
            if let Some(c) = &mut fill {
                c.a *= item.fill_opacity as f32;
            }
            if let (Some(pic), Some([x, y, w, h])) = (&item.image_fill, item.image_fill_rect) {
                if self.raster.contains_key(&pic.asset_id) {
                    self.content.save_state().transform(matrix.to_pdf());
                    write_path(&mut self.content, path);
                    self.content.clip_nonzero().end_path();
                    self.apply_alpha(item.fill_opacity as f32);
                    if pic.fit == super::model::BackgroundFit::Tile {
                        let (_, id) = self.shared.image(&pic.asset_id, self.alloc);
                        let index = self.fills.len();
                        self.fills.push(TiledFill {
                            form: self.alloc.bump(),
                            cell: self.alloc.bump(),
                            width: coord(item.width),
                            height: coord(item.height),
                            picture: Some((id, coord(w), coord(h))),
                        });
                        self.content
                            .x_object(Name(format!("Fill{index}").as_bytes()));
                    } else {
                        self.image(&pic.asset_id, (0, 0), w, h, &Affine::translate(x, y), None);
                    }
                    self.content.restore_state();
                    fill = None;
                }
            } else if let Some(g) = &item.gradient {
                self.shade(path, matrix, g, item.fill_opacity, false);
                fill = None;
            } else if let Some(cell) = &item.pattern {
                self.tiled_fill(path, matrix, item, cell);
                fill = None;
            }
            if let Some(shadow) = inner {
                if let Some(color) = fill.take() {
                    self.fill_path(path, matrix, color);
                }
                self.shadow(item, path, shadow, local);
            }
            let outline = item
                .stroke_outline
                .as_deref()
                .map(std::borrow::Cow::Borrowed)
                .or_else(|| {
                    (item.stroke_gradient.is_some() && stroke.is_some())
                        .then(|| super::render::stroke_outline(item))
                        .flatten()
                        .map(std::borrow::Cow::Owned)
                });
            self.paint_path(path, matrix, fill, stroke.filter(|_| outline.is_none()));
            if let (Some(outline), Some((ink, ..))) = (outline, stroke) {
                if let Some(g) = &item.stroke_gradient {
                    self.shade(&outline, matrix, g, item.stroke_opacity, true);
                } else {
                    self.content.save_state();
                    self.content.set_fill_rgb(ink.r, ink.g, ink.b);
                    self.apply_alpha(ink.a);
                    self.content.transform(matrix.to_pdf());
                    write_path(&mut self.content, &outline);
                    self.content.fill_even_odd().restore_state();
                }
            }
        }
        if let Some(marker) = &item.marker_path {
            if let Some(g) = &item.stroke_gradient {
                self.shade(marker, matrix, g, item.stroke_opacity, false);
            } else {
                self.fill_path(
                    marker,
                    matrix,
                    parse_color(&with_opacity(&item.stroke, item.stroke_opacity)),
                );
            }
        }
        if let (Some(asset), Some([x, y, w, h])) = (image_asset, item.photo_rect) {
            if let Some(image) = self.raster.get(asset) {
                self.image(
                    asset,
                    image.size(),
                    w,
                    h,
                    &Affine::translate(x, y).then(&matrix),
                    None,
                );
            }
        }
        if let Some(details) = &item.detail_path {
            // PDF 不能直接用轴向渐变描边。用细节线自身的单线轮廓裁剪，渐变仍在整张符号的坐标中。
            let gradient = item
                .stroke_gradient
                .as_ref()
                .filter(|_| stroke.is_some())
                .and_then(|g| Some((g, super::render::detail_outline(item, details)?)));
            if let Some((g, outline)) = gradient {
                self.shade(&outline, matrix, g, item.stroke_opacity, false);
            } else {
                self.paint_path(details, matrix, None, stroke);
            }
        }
        if !item.text.is_empty() {
            let text_matrix = local_matrix(item, false).then(&placement);
            for line in &item.text {
                let matrix = line.rotation.map_or(text_matrix, |angle| {
                    Affine::rotate(angle, line.x, line.y).then(&text_matrix)
                });
                self.text_line(line, matrix, measurer);
            }
        }
    }

    fn tiled_fill(&mut self, path: &str, matrix: Affine, item: &RenderItem, tile: &PatternPaint) {
        let (width, height) = (coord(item.width), coord(item.height));
        if width <= 0. || height <= 0. || item.fill_opacity <= 0. {
            return;
        }
        let key = (tile.style, tile.foreground.clone(), tile.background.clone());
        let cell = *self.shared.cell_index.entry(key).or_insert_with(|| {
            let id = self.alloc.bump();
            self.shared.cells.push((id, tile.clone()));
            id
        });
        let index = self.fills.len();
        self.fills.push(TiledFill {
            picture: None,
            form: self.alloc.bump(),
            cell,
            width,
            height,
        });
        self.content.save_state().transform(matrix.to_pdf());
        write_path(&mut self.content, path);
        self.content.clip_nonzero().end_path();
        self.apply_alpha(item.fill_opacity as f32);
        self.content
            .x_object(Name(format!("Fill{index}").as_bytes()))
            .restore_state();
    }

    fn shade(
        &mut self,
        d: &str,
        matrix: Affine,
        g: &super::render::LinearGradient,
        opacity: f64,
        even_odd: bool,
    ) {
        let index = self.gradients.len();
        let (from, to) = (parse_color(&g.from), parse_color(&g.to));
        self.content.save_state().transform(matrix.to_pdf());
        let mask = if from.a == to.a {
            self.apply_alpha(opacity as f32 * from.a);
            None
        } else {
            // 蒙版随设置它时的当前矩阵定位。局部范围包括伸出元素框的箭头和描边。
            self.apply_alpha(opacity as f32);
            let bounds = Bounds::from_points(
                path::flatten_subpaths(&path::parse(d))
                    .into_iter()
                    .flat_map(|part| part.points),
            );
            bounds.map(|bounds| {
                let b = bounds.expand(1.);
                let id = self.alloc.bump();
                self.apply_state(id);
                (
                    id,
                    Rect::new(
                        coord(b.min_x),
                        coord(b.min_y),
                        coord(b.max_x),
                        coord(b.max_y),
                    ),
                )
            })
        };
        self.gradients.push(AxialPaint {
            id: self.alloc.bump(),
            from,
            to,
            mask,
            coords: [coord(g.x1), coord(g.y1), coord(g.x2), coord(g.y2)],
        });
        write_path(&mut self.content, d);
        if even_odd {
            self.content.clip_even_odd();
        } else {
            self.content.clip_nonzero();
        }
        self.content
            .end_path()
            .shading(Name(format!("Sh{index}").as_bytes()))
            .restore_state();
    }

    /// 画一条渲染项的路径：填充、描边或两者都来。
    fn paint_path(
        &mut self,
        d: &str,
        matrix: Affine,
        fill: Option<Rgba>,
        stroke: Option<(Rgba, f64, Option<&str>, LineCap)>,
    ) {
        let stroke = stroke.filter(|(_, width, _, _)| *width > 0.0);
        match (fill, stroke) {
            // 不透明度相同：路径写一遍，填充与描边一起落（`B`）
            (Some(fill), Some((ink, width, dash, cap))) if fill.a == ink.a => {
                self.content.save_state();
                self.content.set_fill_rgb(fill.r, fill.g, fill.b);
                self.content.set_stroke_rgb(ink.r, ink.g, ink.b);
                self.apply_alpha(fill.a);
                self.stroke_joins(cap);
                self.set_dash(dash);
                self.content.set_line_width(coord(width));
                self.content.transform(matrix.to_pdf());
                write_path(&mut self.content, d);
                self.content.fill_nonzero_and_stroke();
                self.content.restore_state();
            }
            // 只有一种颜料，或者两边不透明度不同（PDF 的 `B` 不能分别设）：各画各的
            (fill, stroke) => {
                if let Some(fill) = fill {
                    self.fill_path(d, matrix, fill);
                }
                if let Some((ink, width, dash, cap)) = stroke {
                    self.stroke_path(d, matrix, ink, width, dash, cap);
                }
            }
        }
    }

    /// 只填充（nonzero，与 SVG 的默认填充规则一致）。
    fn fill_path(&mut self, d: &str, matrix: Affine, color: Rgba) {
        self.content.save_state();
        self.content.set_fill_rgb(color.r, color.g, color.b);
        self.apply_alpha(color.a);
        self.content.transform(matrix.to_pdf());
        write_path(&mut self.content, d);
        self.content.fill_nonzero();
        self.content.restore_state();
    }

    /// 只描边：线帽按元素设置，转角为圆角，虚线照搬渲染项的 `stroke-dasharray`。
    fn stroke_path(
        &mut self,
        d: &str,
        matrix: Affine,
        color: Rgba,
        width: f64,
        dash: Option<&str>,
        cap: LineCap,
    ) {
        self.content.save_state();
        self.content.set_stroke_rgb(color.r, color.g, color.b);
        self.apply_alpha(color.a);
        self.stroke_joins(cap);
        self.set_dash(dash);
        self.content.set_line_width(coord(width));
        self.content.transform(matrix.to_pdf());
        write_path(&mut self.content, d);
        self.content.stroke();
        self.content.restore_state();
    }

    fn fill_rect(&mut self, rect: Bounds, matrix: Affine, color: Rgba) {
        self.content.save_state();
        self.content.set_fill_rgb(color.r, color.g, color.b);
        self.apply_alpha(color.a);
        self.content.transform(matrix.to_pdf());
        self.content.rect(
            coord(rect.min_x),
            coord(rect.min_y),
            coord(rect.width()),
            coord(rect.height()),
        );
        self.content.fill_nonzero();
        self.content.restore_state();
    }

    fn stroke_joins(&mut self, cap: LineCap) {
        self.content.set_line_cap(match cap {
            LineCap::Round => LineCapStyle::RoundCap,
            LineCap::Square => LineCapStyle::ProjectingSquareCap,
            LineCap::Butt => LineCapStyle::ButtCap,
        });
        self.content.set_line_join(LineJoinStyle::RoundJoin);
    }

    /// 渲染项的 `stroke-dasharray`（空格隔开的长度串）→ PDF 的 `d`。一个长度都解析不出就不设虚线。
    fn set_dash(&mut self, dash: Option<&str>) {
        let Some(dash) = dash else {
            return;
        };
        let lengths: Vec<f32> = dash
            .split_whitespace()
            .filter_map(|number| number.parse::<f32>().ok())
            .filter(|length| *length > 0.0)
            .collect();
        if !lengths.is_empty() {
            self.content.set_dash_pattern(lengths, 0.0);
        }
    }

    /// 一行文字：逐字摆到基线上。行的 `x` / `y` 是行盒的左端 / 竖直中心（对齐已经算进 `x`）；
    /// 界面里靠 `dominant-baseline: central` 把字的上下延伸中点对到 `y`，这里换算成基线位置。
    fn text_line(&mut self, line: &TextLine, matrix: Affine, measurer: &dyn TextMeasurer) {
        let style = &line.style;
        let font_size = style.font_size;
        if !font_size.is_finite() || font_size <= 0.0 {
            return;
        }
        if let (Some(rect), Some(color)) = (&line.highlight, &style.highlight) {
            self.fill_rect(*rect, matrix, parse_color(color));
        }
        let metrics = measurer.font_metrics(style);
        let central = match metrics {
            Some(metrics) => {
                (metrics.ascender + metrics.descender) / 2.0 * font_size / metrics.units_per_em
            }
            None => ESTIMATED_CENTRAL_EM * font_size,
        };
        // 上标 / 下标把基线抬升 / 下沉（`baseline_shift` 向上为正）
        let baseline = line.y - line.baseline_shift + central;
        let fill = parse_color(&style.color);
        self.content.save_state();
        // 描边色也设成文字色：下划线、删除线与文字同色（SVG 的 text-decoration 就是这样）
        self.content.set_fill_rgb(fill.r, fill.g, fill.b);
        self.content.set_stroke_rgb(fill.r, fill.g, fill.b);
        self.apply_alpha(fill.a);
        let mut pen = line.x;
        for ch in line.content.chars() {
            let Some(glyph) = measurer.glyph_outline(style, ch) else {
                // 哪个字体都没有这个字：按估宽让开位置（界面里这里是个缺字符号）
                pen += estimated_em(ch) * font_size;
                continue;
            };
            let scale = font_size / glyph.units_per_em.max(1.0);
            // 步进先记下来：字形登记进共享表时就被移走了
            let advance = glyph.advance * scale * if style.bold { BOLD_ADVANCE } else { 1.0 };
            if !glyph.cmds.is_empty() {
                let key = GlyphKey {
                    family: style.font_family.to_lowercase(),
                    ch,
                    bold: style.bold,
                };
                let index = self.glyph_index(key, glyph);
                // 斜体：字顶在基线上方（y 向下时是负的），负的剪切系数让它向右倾
                let shear = if style.italic {
                    -ITALIC_SHEAR * scale
                } else {
                    0.0
                };
                let place = Affine {
                    a: scale,
                    b: 0.0,
                    c: shear,
                    d: scale,
                    e: pen,
                    f: baseline,
                };
                let name = format!("G{index}");
                self.content.save_state();
                self.content.transform(place.then(&matrix).to_pdf());
                self.content.x_object(Name(name.as_bytes()));
                self.content.restore_state();
            }
            pen += advance;
        }
        self.text_decoration(line, metrics, baseline, matrix);
        self.content.restore_state();
    }

    /// 下划线与删除线：铺满整行的一条线，位置与粗细取字体的度量，字体没给就按经验值。
    fn text_decoration(
        &mut self,
        line: &TextLine,
        metrics: Option<FontMetrics>,
        baseline: f64,
        matrix: Affine,
    ) {
        let style = &line.style;
        if !(style.underline || style.strike || style.overline.unwrap_or_default()) {
            return;
        }
        let font_size = style.font_size;
        let per_em = |units: f64| metrics.map(|metrics| units * font_size / metrics.units_per_em);
        let lines = [
            (style.overline.unwrap_or_default(), None, 0.88),
            (
                style.underline,
                metrics.and_then(|metrics| metrics.underline),
                -0.2,
            ),
            (
                style.strike,
                metrics.and_then(|metrics| metrics.strikeout),
                0.3,
            ),
        ];
        self.content.save_state();
        self.content.set_line_cap(LineCapStyle::RoundCap);
        self.content.transform(matrix.to_pdf());
        for (enabled, declared, fallback_offset) in lines {
            if !enabled {
                continue;
            }
            let (position, thickness) = match declared {
                Some((position, thickness)) => (
                    per_em(position).unwrap_or(fallback_offset * font_size),
                    per_em(thickness).unwrap_or(0.06 * font_size),
                ),
                None => (fallback_offset * font_size, 0.06 * font_size),
            };
            // 字体度量 y 向上：位置在基线上方为正，换到页面坐标（y 向下）就是减去
            let y = baseline - position;
            self.content.set_line_width(coord(thickness.max(0.1)));
            self.content
                .move_to(coord(line.x), coord(y))
                .line_to(coord(line.x + line.width), coord(y))
                .stroke();
        }
        self.content.restore_state();
    }

    /// 取一个字形在本页资源表里的序号（没登记过就登记进共享表与本页的资源表）。
    fn glyph_index(&mut self, key: GlyphKey, outline: GlyphOutline) -> usize {
        let id = self.shared.glyph(key, outline, self.alloc);
        if let Some((index, _)) = self.glyphs.iter().find(|(_, used)| *used == id) {
            return *index;
        }
        let index = self.glyphs.len();
        self.glyphs.push((index, id));
        index
    }

    /// 不透明度小于 1 时切到对应的透明度状态（整份文档共用的 ExtGState）。
    fn apply_alpha(&mut self, alpha: f32) {
        if alpha >= 1.0 {
            return;
        }
        let id = self.shared.alpha(alpha, self.alloc);
        self.apply_state(id);
    }

    fn apply_state(&mut self, id: Ref) {
        let index = match self.states.iter().find(|(_, used)| *used == id) {
            Some((index, _)) => *index,
            None => {
                let index = self.states.len();
                self.states.push((index, id));
                index
            }
        };
        let name = format!("GS{index}");
        self.content.set_parameters(Name(name.as_bytes()));
    }

    fn finish(self) -> PaintedPage {
        PaintedPage {
            content: self.content.finish().to_vec(),
            glyphs: self.glyphs,
            states: self.states,
            images: self.images,
            tile: self.tile,
            fills: self.fills,
            gradients: self.gradients,
        }
    }
}

/// 页面的 MediaBox 尺寸：宽高至少 1pt（尺寸非法时 PDF 阅读器打不开）。
fn paper_size(page: &Page) -> (f64, f64) {
    let size = page.size;
    (size.width.max(1.0), size.height.max(1.0))
}

/// 渲染项的描边：（颜色, 线宽, 虚线）。线宽为 0 或没有线条色（文本框）时为 `None`。
fn stroke_style(item: &RenderItem) -> Option<(Rgba, f64, Option<&str>, LineCap)> {
    if item.stroke_width <= 0.0 {
        return None;
    }
    Some((
        color_of(Some(item.stroke.as_str()))?,
        item.stroke_width,
        item.stroke_dasharray.as_deref(),
        item.line_cap.unwrap_or_default(),
    ))
}

/// 哪个字体都没有的字符按这个宽度（em）让位：全角 1、其余半角，与估算度量同一规则。
fn estimated_em(ch: char) -> f64 {
    if ch.is_ascii() {
        0.5
    } else {
        1.0
    }
}

/// 字形的 Form XObject：内容是字体单位下的轮廓（开头翻成 y 向下），自己完成填充，
/// 粗体多一道同色描边。调用方只管摆位置、给颜色。
fn glyph_form(outline: &GlyphOutline, bold: bool) -> (Vec<u8>, Rect) {
    let mut content = Content::with_settings(Settings { pretty: false });
    content.transform([1.0, 0.0, 0.0, -1.0, 0.0, 0.0]);
    write_outline(&mut content, &outline.cmds);
    let weight = BOLD_STROKE_EM * outline.units_per_em;
    if bold {
        content.set_line_width(coord(weight));
        content.set_line_cap(LineCapStyle::RoundCap);
        content.set_line_join(LineJoinStyle::RoundJoin);
        content.fill_nonzero_and_stroke();
    } else {
        content.fill_nonzero();
    }
    // 包围盒盖住轮廓与描边（不裁剪，只是给阅读器的一个提示）
    let points = outline.cmds.iter().flat_map(|cmd| match *cmd {
        OutlineCmd::Move(point) | OutlineCmd::Line(point) => vec![point],
        OutlineCmd::Quad(control, to) => vec![control, to],
        OutlineCmd::Cubic(first, second, to) => vec![first, second, to],
        OutlineCmd::Close => Vec::new(),
    });
    let bounds = Bounds::from_points(points.map(|point| Point::new(point.x, -point.y)))
        .unwrap_or_else(|| Bounds::from_rect(0.0, 0.0, 1.0, 1.0))
        .expand(weight + 1.0);
    (
        content.finish().to_vec(),
        Rect::new(
            coord(bounds.min_x),
            coord(bounds.min_y),
            coord(bounds.max_x),
            coord(bounds.max_y),
        ),
    )
}

fn write_pdf(
    doc: &Document,
    measurer: &dyn TextMeasurer,
    compress: bool,
    raster: &HashMap<String, EmbeddedImage>,
) -> Vec<u8> {
    write_pdf_at(
        doc,
        measurer,
        compress,
        raster,
        FieldContext::default(),
        None,
        &Default::default(),
    )
}
pub fn write_pdf_at(
    doc: &Document,
    measurer: &dyn TextMeasurer,
    compress: bool,
    raster: &HashMap<String, EmbeddedImage>,
    context: FieldContext,
    source: Option<(&[usize], &[Vec<Bounds>])>,
    options: &super::dto::ExportPdfRequest,
) -> Vec<u8> {
    let mut pdf = Pdf::with_settings(Settings { pretty: false });
    // 对象号从这里顺次发
    let mut alloc = Ref::new(1);
    let catalog_id = alloc.bump();
    let page_tree_id = alloc.bump();
    let info_id = alloc.bump();
    let (original, sheets) = source.map_or((None, &[][..]), |(ids, sheets)| (Some(ids), sheets));
    let page_ids: Vec<Vec<Ref>> = doc
        .pages
        .iter()
        .enumerate()
        .map(|(i, _)| {
            (0..sheets.get(i).map_or(1, Vec::len))
                .map(|_| alloc.bump())
                .collect()
        })
        .collect();
    let content_ids: Vec<Ref> = doc.pages.iter().map(|_| alloc.bump()).collect();
    pdf.catalog(catalog_id).pages(page_tree_id);
    pdf.pages(page_tree_id)
        .kids(page_ids.iter().flatten().copied())
        .count(page_ids.iter().map(|ids| ids.len() as i32).sum());
    // 标题写进文档信息：查看器的标题栏用
    pdf.document_info(info_id)
        .title(TextStr(&doc.title))
        .creator(TextStr("edraw-mage"));

    // 先把每页的内容流画出来（画的过程中字形表与透明度表会长大）
    let mut shared = Shared::default();
    let painted: Vec<_> = doc
        .pages
        .iter()
        .enumerate()
        .map(|(index, page)| {
            let mut painter = PagePainter::new(&mut shared, &mut alloc, raster);
            let crop = painter.page(
                page,
                measurer,
                FieldContext {
                    index: original.map_or(index, |pages| pages[index]),
                    count: if original.is_some() {
                        context.count
                    } else {
                        doc.pages.len()
                    },
                    ..context.clone()
                },
                options,
            );
            (painter.finish(), crop)
        })
        .collect();
    shared.write_cells(&mut pdf, &mut alloc, raster, compress);
    for (i, ((page, (painted, crop)), (ids, content_id))) in doc
        .pages
        .iter()
        .zip(&painted)
        .zip(page_ids.iter().zip(&content_ids))
        .enumerate()
    {
        write_stream(&mut pdf, *content_id, &painted.content, compress);
        let (width, height) = paper_size(page);
        // 图案的坐标系是默认用户空间。将第一块的上边缘对准页面顶端。
        if let Some(tile) = &painted.tile {
            let (w, h) = (tile.width, tile.height);
            let mut content = Content::new();
            content
                .transform([w, 0., 0., h, 0., 0.])
                .x_object(Name(b"Tile"));
            let data = content.finish();
            let mut pattern = pdf.tiling_pattern(tile.pattern, &data);
            pattern
                .paint_type(PaintType::Colored)
                .tiling_type(TilingType::ConstantSpacing)
                .bbox(Rect::new(0., 0., w, h))
                .x_step(w)
                .y_step(h)
                .matrix([1., 0., 0., 1., 0., coord(height) - h]);
            pattern
                .resources()
                .x_objects()
                .pair(Name(b"Tile"), tile.image);
        }
        for fill in &painted.fills {
            write_fill_form(&mut pdf, fill);
        }
        for gradient in &painted.gradients {
            gradient.write(&mut pdf, &mut alloc);
        }
        for (j, page_id) in ids.iter().enumerate() {
            let crop = sheets.get(i).map(|bounds| bounds[j]).or(*crop);
            let mut page_writer = pdf.page(*page_id);
            page_writer
                .parent(page_tree_id)
                .media_box(crop.map_or_else(
                    || Rect::new(0.0, 0.0, coord(width), coord(height)),
                    |b| {
                        Rect::new(
                            coord(b.min_x),
                            coord(height - b.max_y),
                            coord(b.max_x),
                            coord(height - b.min_y),
                        )
                    },
                ))
                .contents(*content_id);
            {
                // `/Resources` 只能写一次：两个子字典都从同一个写手取
                let mut resources = page_writer.resources();
                if !painted.gradients.is_empty() {
                    let mut shades = resources.shadings();
                    for (index, gradient) in painted.gradients.iter().enumerate() {
                        shades.pair(Name(format!("Sh{index}").as_bytes()), gradient.id);
                    }
                }
                if let Some(tile) = &painted.tile {
                    resources.patterns().pair(Name(b"Background"), tile.pattern);
                }
                if !painted.glyphs.is_empty()
                    || !painted.images.is_empty()
                    || !painted.fills.is_empty()
                {
                    let mut xobjects = resources.x_objects();
                    for (index, fill) in painted.fills.iter().enumerate() {
                        xobjects.pair(Name(format!("Fill{index}").as_bytes()), fill.form);
                    }
                    for (index, id) in &painted.glyphs {
                        xobjects.pair(Name(format!("G{index}").as_bytes()), *id);
                    }
                    for (index, id) in &painted.images {
                        xobjects.pair(Name(format!("I{index}").as_bytes()), *id);
                    }
                }
                painted.write_states(&mut resources);
            }
            page_writer.finish();
        }
    }
    // 字形表：每个字形一个 Form XObject，整份文档共用
    for (key, id, outline) in &shared.glyphs {
        let (body, bbox) = glyph_form(outline, key.bold);
        let data = stream_data(&body, compress);
        let mut form = pdf.form_xobject(*id, &data);
        form.bbox(bbox);
        if compress {
            form.filter(Filter::FlateDecode);
        }
        form.finish();
    }
    // 图片：PNG 解好的样本按 Flate 压，JPEG 原样按 DCTDecode 嵌入
    for (asset, id) in &shared.images {
        let Some(image) = raster.get(asset) else {
            continue;
        };
        match image {
            EmbeddedImage::Rgb {
                width,
                height,
                samples,
                alpha,
            } => {
                let mask = alpha.as_ref().map(|pixels| {
                    let mask = alloc.bump();
                    let data = stream_data(pixels, compress);
                    let mut object = pdf.image_xobject(mask, &data);
                    object.width(*width as i32).height(*height as i32);
                    object.color_space().device_gray();
                    object.bits_per_component(8);
                    if compress {
                        object.filter(Filter::FlateDecode);
                    }
                    mask
                });
                let data = stream_data(samples, compress);
                let mut object = pdf.image_xobject(*id, &data);
                object.width(*width as i32).height(*height as i32);
                object.color_space().device_rgb();
                if let Some(mask) = mask {
                    object.s_mask(mask);
                }
                object.bits_per_component(8);
                if compress {
                    object.filter(Filter::FlateDecode);
                }
                object.finish();
            }
            EmbeddedImage::Jpeg {
                width,
                height,
                data,
                gray,
            } => {
                let mut object = pdf.image_xobject(*id, data);
                object.width(*width as i32).height(*height as i32);
                if *gray {
                    object.color_space().device_gray();
                } else {
                    object.color_space().device_rgb();
                }
                object.bits_per_component(8);
                object.filter(Filter::DctDecode);
                object.finish();
            }
        }
    }
    shared.shadows.write(&mut pdf, &mut alloc);
    // 透明度状态：`ca` 管填充、`CA` 管描边，两边给同一个值
    for (alpha, id) in &shared.alphas {
        pdf.ext_graphics(*id)
            .non_stroking_alpha(*alpha)
            .stroking_alpha(*alpha);
    }
    pdf.finish()
}

impl AxialPaint {
    fn write(&self, pdf: &mut Pdf, alloc: &mut Ref) {
        let (a, b) = (self.from, self.to);
        let rgb = alloc.bump();
        pdf.exponential_function(rgb)
            .domain([0., 1.])
            .c0([a.r, a.g, a.b])
            .c1([b.r, b.g, b.b])
            .n(1.);
        let mut shade = pdf.function_shading(self.id);
        shade
            .shading_type(FunctionShadingType::Axial)
            .coords(self.coords)
            .function(rgb)
            .extend([true, true]);
        shade.color_space().device_rgb();
        shade.finish();

        let Some((state, bbox)) = self.mask else {
            return;
        };
        let alpha = alloc.bump();
        pdf.exponential_function(alpha)
            .domain([0., 1.])
            .c0([a.a])
            .c1([b.a])
            .n(1.);
        let gray = alloc.bump();
        let mut shade = pdf.function_shading(gray);
        shade
            .shading_type(FunctionShadingType::Axial)
            .coords(self.coords)
            .function(alpha)
            .extend([true, true]);
        shade.color_space().device_gray();
        shade.finish();

        let group = alloc.bump();
        let mut content = Content::new();
        content.shading(Name(b"Alpha"));
        let data = content.finish();
        let mut form = pdf.form_xobject(group, &data);
        form.bbox(bbox);
        form.group()
            .transparency()
            .isolated(true)
            .color_space()
            .device_gray();
        form.resources().shadings().pair(Name(b"Alpha"), gray);
        form.finish();
        pdf.ext_graphics(state)
            .soft_mask()
            .subtype(MaskType::Luminosity)
            .group(group);
    }
}

/// PDF 的平铺原点取自默认用户空间。用局部 Form 建立这个空间，跟随元素变换，
/// 再通过隔离透明组让整体透明度只作用于合成后的前景与背景。
fn write_fill_form(pdf: &mut Pdf, fill: &TiledFill) {
    if let Some((image, w, h)) = fill.picture {
        let mut cell = Content::new();
        cell.transform([w, 0., 0., -h, 0., h])
            .x_object(Name(b"Picture"));
        let data = cell.finish();
        let mut pattern = pdf.tiling_pattern(fill.cell, &data);
        pattern
            .paint_type(PaintType::Colored)
            .tiling_type(TilingType::ConstantSpacing)
            .bbox(Rect::new(0., 0., w, h))
            .x_step(w)
            .y_step(h);
        pattern
            .resources()
            .x_objects()
            .pair(Name(b"Picture"), image);
    }
    let mut content = Content::new();
    content
        .set_fill_color_space(Name(b"Pattern"))
        .set_fill_pattern([], Name(b"Cell"))
        .rect(0., 0., fill.width, fill.height)
        .fill_nonzero();
    let data = content.finish();
    let mut form = pdf.form_xobject(fill.form, &data);
    form.bbox(Rect::new(0., 0., fill.width, fill.height));
    form.group()
        .transparency()
        .isolated(true)
        .color_space()
        .device_rgb();
    form.resources().patterns().pair(Name(b"Cell"), fill.cell);
}

/// 写一个流对象：按需压成 zlib（PDF 的 FlateDecode 就是 zlib 格式）并登记滤镜。
fn write_stream(pdf: &mut Pdf, id: Ref, data: &[u8], compress: bool) {
    let data = stream_data(data, compress);
    let mut stream = pdf.stream(id, &data);
    if compress {
        stream.filter(Filter::FlateDecode);
    }
    stream.finish();
}

/// 内容流与字形表重复度高，压得动：默认压。
fn stream_data(data: &[u8], compress: bool) -> Vec<u8> {
    if compress {
        compress_to_vec_zlib(data, 6)
    } else {
        data.to_vec()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{
        AutoFit, ConnectorElement, ConnectorKind, DashStyle, Element, ElementBase, Endpoint,
        LineStyle, PageSize, PortRef, Script, ShapeElement, ShapeKind, TextElement, TextProps,
        TextStyle,
    };
    use crate::engine::text::{FakeMeasurer, SystemFonts};
    use miniz_oxide::inflate::decompress_to_vec_zlib;

    /// 测试用度量：每个字都是同一个三角形，顶点的 y 随字符码变（认得出是哪个字）；
    /// 步进与宽度同规则（半角 0.5 em、全角 1 em），上下延伸 800 / −200，所以基线在行中心下方 0.3 em。
    struct BoxMeasurer;

    /// 哪个字体都没有的字：拿私用区的一个码位来充当。
    const MISSING: char = '\u{F8FF}';

    /// `BoxMeasurer` 里一个字的三角形顶点（字体单位，y 向上）。
    fn tip_of(ch: char) -> f64 {
        800.0 + f64::from(ch as u32 % 13) * 10.0
    }

    impl TextMeasurer for BoxMeasurer {
        fn measure(&self, font: &TextStyle, text: &str) -> f64 {
            FakeMeasurer.measure(font, text)
        }

        fn font_metrics(&self, _font: &TextStyle) -> Option<FontMetrics> {
            Some(FontMetrics {
                units_per_em: 1000.0,
                ascender: 800.0,
                descender: -200.0,
                underline: Some((-150.0, 50.0)),
                strikeout: Some((300.0, 40.0)),
            })
        }

        fn glyph_outline(&self, _font: &TextStyle, ch: char) -> Option<GlyphOutline> {
            if ch == MISSING {
                return None;
            }
            Some(GlyphOutline {
                cmds: vec![
                    OutlineCmd::Move(Point::new(0.0, 0.0)),
                    OutlineCmd::Line(Point::new(800.0, 0.0)),
                    OutlineCmd::Line(Point::new(400.0, tip_of(ch))),
                    OutlineCmd::Close,
                ],
                // 步进与 `measure` 同一规则：半角 0.5 em、全角 1 em
                advance: if ch.is_ascii() { 500.0 } else { 1000.0 },
                units_per_em: 1000.0,
            })
        }
    }

    /// 与实现同一个换算：一个字节的颜色通道 → PDF 操作数。
    fn unit(byte: u8) -> String {
        format!("{}", f32::from(byte) / 255.0)
    }

    /// 默认线条色 `#191919` 的三个操作数，后面带上操作符。
    fn ink(operator: &str) -> String {
        format!("{} {operator}", [unit(25), unit(25), unit(25)].join(" "))
    }

    /// 字形表里一个字的三角形：`l 400 <顶点> l`（字体单位，y 向上；翻转是流开头那个 `cm`）。
    fn tip(ch: char) -> String {
        format!("400 {}", coord(tip_of(ch)))
    }

    fn shape(id: &str, x: f64, y: f64, w: f64, h: f64) -> Element {
        shape_of(id, x, y, w, h, ShapeKind::Rectangle)
    }

    /// 新建时带上形状种类：默认样式（填不填充）跟着种类走。
    fn shape_of(id: &str, x: f64, y: f64, w: f64, h: f64, kind: ShapeKind) -> Element {
        let mut element = Element::Shape(ShapeElement::new(x, y, w, h, kind));
        if let Element::Shape(shape) = &mut element {
            shape.base.id = id.to_string();
        }
        element
    }

    fn text_element(id: &str, x: f64, y: f64, w: f64, h: f64, content: &str) -> Element {
        let mut element = Element::Text(TextElement {
            base: ElementBase::new(x, y, w, h),
            text: TextProps {
                content: content.to_string(),
                style: TextStyle::default(),
                auto_fit: AutoFit::None,
                wrap: true,
            },
            style: Default::default(),
        });
        if let Element::Text(inner) = &mut element {
            inner.base.id = id.to_string();
        }
        element
    }

    /// 放在原点的 100×50 矩形，里面一行文字；`patch` 改这段文字的样式。
    fn labeled(id: &str, content: &str, patch: impl FnOnce(&mut TextStyle)) -> Element {
        let mut element = shape(id, 0.0, 0.0, 100.0, 50.0);
        if let Element::Shape(inner) = &mut element {
            inner.text = Some(TextProps {
                content: content.to_string(),
                style: TextStyle::default(),
                auto_fit: AutoFit::None,
                wrap: true,
            });
            patch(&mut inner.text.as_mut().expect("刚放进去的文字").style);
        }
        element
    }

    fn connector(id: &str, start: Endpoint, end: Endpoint) -> Element {
        let mut connector = ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Straight,
            start,
            end,
            waypoints: Vec::new(),
            style: LineStyle::default(),
            text: None,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        };
        connector.base.id = id.to_string();
        Element::Connector(connector)
    }

    fn port(id: &str, index: u32) -> Endpoint {
        Endpoint::Port {
            element_id: id.to_string(),
            port: PortRef::Index { index },
        }
    }

    fn page_of(elements: Vec<Element>) -> Page {
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.elements = elements;
        page
    }

    /// 两个矩形 + 一条连接线；第一个矩形里居中一行「流程」。
    fn sample_page() -> Page {
        page_of(vec![
            labeled("a", "流程", |_| {}),
            shape("b", 200.0, 0.0, 100.0, 50.0),
            connector("c", port("a", 1), port("b", 3)),
        ])
    }

    fn document(pages: Vec<Page>) -> Document {
        let mut doc = Document::new("导出测试", PageSize::A4_LANDSCAPE);
        doc.pages = pages;
        doc
    }

    /// PDF 里全部流的内容（压缩过的解压），按文件里的顺序：先是各页的内容流，再是字形表。
    fn streams_of(pdf: &[u8]) -> Vec<String> {
        // 带上前面的换行：`endstream` 的尾巴也是 `stream\n`
        const START: &[u8] = b"\nstream\n";
        const END: &[u8] = b"\nendstream";
        let mut out = Vec::new();
        let mut rest = pdf;
        while let Some(start) = rest.windows(START.len()).position(|window| window == START) {
            let body = &rest[start + START.len()..];
            let Some(end) = body.windows(END.len()).position(|window| window == END) else {
                break;
            };
            let data = &body[..end];
            out.push(match decompress_to_vec_zlib(data) {
                Ok(plain) => String::from_utf8_lossy(&plain).into_owned(),
                // 没压缩的流解不出来：原样当文本
                Err(_) => String::from_utf8_lossy(data).into_owned(),
            });
            rest = &body[end..];
        }
        out
    }

    /// 内容流 → 记号序列（操作数与操作符各一个）。空白折叠；`/名字` 与方括号前面被省掉的空格补回来。
    fn tokens(stream: &str) -> Vec<String> {
        stream
            .replace('/', " /")
            .replace('[', " [ ")
            .replace(']', " ] ")
            .split_whitespace()
            .map(str::to_string)
            .collect()
    }

    /// 一串期望的记号（照着内容流的样子，空格隔开）。
    fn run(parts: &[&str]) -> Vec<String> {
        parts
            .iter()
            .flat_map(|part| part.split_whitespace())
            .map(String::from)
            .collect()
    }

    /// 断言记号序列里依次出现过这一串（连续的记号）。
    fn assert_run(tokens: &[String], run: &[String]) {
        let found = tokens.windows(run.len()).any(|window| {
            window
                .iter()
                .map(String::as_str)
                .eq(run.iter().map(String::as_str))
        });
        assert!(found, "没找到 {run:?}；内容流：{}", tokens.join(" "));
    }

    fn count_token(tokens: &[String], token: &str) -> usize {
        tokens
            .iter()
            .filter(|found| found.as_str() == token)
            .count()
    }

    fn whole(pdf: &[u8]) -> String {
        String::from_utf8_lossy(pdf).into_owned()
    }

    fn count(haystack: &str, needle: &str) -> usize {
        haystack.matches(needle).count()
    }

    /// 只有一页的文档不压缩地写成 PDF：那一页内容流的记号序列，以及字形表各个流的记号序列。
    fn single_page(page: Page) -> (Vec<String>, Vec<Vec<String>>) {
        let mut streams = streams_of(&write_pdf(
            &document(vec![page]),
            &BoxMeasurer,
            false,
            &HashMap::new(),
        ))
        .into_iter();
        let content = tokens(&streams.next().expect("页面的内容流"));
        let forms = streams.map(|form| tokens(&form)).collect();
        (content, forms)
    }

    fn macos() -> bool {
        std::path::Path::new("/System/Library/Fonts").exists()
    }

    // ---- SVG ----

    #[test]
    fn svg_file_is_standalone_and_carries_shapes_text_and_connectors() {
        let svg = page_svg(&sample_page(), &BoxMeasurer, false);
        assert!(
            svg.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"842\" height=\"595\" viewBox=\"0 0 842 595\">"),
            "{svg}"
        );
        assert!(svg.ends_with("</svg>"));
        // 图形：带填充与描边的路径，位置写在 transform 上
        assert!(
            svg.contains("<path d=\"M0 0 H100 V50 H0 Z\" fill=\"#ffffff\" stroke=\"#191919\" stroke-width=\"1\""),
            "{svg}"
        );
        assert!(svg.contains("transform=\"translate(200 0)\""), "{svg}");
        // 中文文字
        assert!(svg.contains(">流程</text>"), "{svg}");
        assert!(svg.contains("text-anchor=\"start\"") && !svg.contains("text-anchor=\"middle\""));
        // 连接线与它的箭头：路线从 (100, 25) 到 (200, 25)，局部坐标里是横着的一条
        assert!(svg.contains("transform=\"translate(100 25)\""), "{svg}");
        assert!(svg.contains("d=\"M0 0 L100 0\""), "{svg}");
        assert!(svg.contains("d=\"M100 0 L"), "实心箭头也是路径：{svg}");
        // 能独立打开：不引用任何外部资源
        assert!(!svg.contains("href="), "{svg}");
    }

    #[test]
    fn page_decorations_are_exported_to_svg_and_pdf() {
        use crate::engine::decoration::{PageFrame, Watermark};
        let mut decorated = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        decorated.frame = Some(PageFrame::default());
        decorated.watermark = Some(Watermark {
            text: "草稿".to_string(),
            layout: crate::engine::decoration::WatermarkLayout::Center,
            ..Watermark::default()
        });
        let svg = page_svg(&decorated, &BoxMeasurer, false);
        assert!(
            svg.contains("data-canvas=\"decorations\"")
                && svg.contains("data-decoration=\"frame\""),
            "{svg}"
        );
        assert!(svg.contains("data-decoration=\"watermark\""), "{svg}");
        for transparent in [true, false] {
            let svg = page_svg(&decorated, &BoxMeasurer, transparent);
            assert_eq!(svg.matches(">草稿</text>").count(), 1);
            assert_eq!(svg.matches("data-decoration=\"frame\"").count(), 1);
        }

        // PDF：带装饰的页比空白页多出内容（边框路径 + 水印字形），且不报错
        let plain = Page::new("页面-2", PageSize::A4_LANDSCAPE);
        let decorated_pdf = write_pdf(
            &document(vec![decorated]),
            &BoxMeasurer,
            false,
            &HashMap::new(),
        );
        let plain_pdf = write_pdf(&document(vec![plain]), &BoxMeasurer, false, &HashMap::new());
        assert!(decorated_pdf.len() > plain_pdf.len());
        let source = String::from_utf8_lossy(&decorated_pdf);
        assert!(source.contains("/GS0 ") && source.contains("/G0 "));
        assert!(!source.contains("/#2F"));
    }

    #[test]
    fn png_images_decode_to_rgb_and_are_embedded_in_pdf() {
        use crate::engine::model::ImageElement;
        use base64::Engine;
        // 1×1 的 PNG（与联调桥冒烟里的测试图同一份）
        let bytes = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")
            .expect("base64");
        let image = embed_image("image/png", &bytes).expect("PNG 能解");
        match &image {
            EmbeddedImage::Rgb {
                width,
                height,
                samples,
                alpha,
            } => {
                assert_eq!((*width, *height), (1, 1));
                assert_eq!(samples.len(), 3);
                assert_eq!(alpha.as_deref(), Some(&[127][..]));
            }
            other => panic!("应是 RGB 样本：{other:?}"),
        }

        let mut element = shape("a", 0.0, 0.0, 100.0, 50.0);
        element = Element::Image(ImageElement::new(
            match element {
                Element::Shape(shape) => shape.base,
                _ => unreachable!(),
            },
            "asset-1",
            "image/png",
            1,
            1,
            "dot.png",
        ));
        let mut page = sample_page();
        page.elements.push(element);
        let empty =
            document_pdf_with_images(&document(vec![page.clone()]), &BoxMeasurer, &HashMap::new());
        let mut images = HashMap::new();
        images.insert("asset-1".to_string(), image);
        let painted = document_pdf_with_images(&document(vec![page]), &BoxMeasurer, &images);
        assert!(painted.len() > empty.len(), "图片让 PDF 变大");
        let text = String::from_utf8_lossy(&painted);
        assert!(text.contains("/Image") && text.contains("/SMask"), "{text}");
        assert!(text.contains("/Width 1"), "{text}");
        assert_eq!(text.matches("/XObject<<").count(), 1);
        assert!(text.contains("/G0 ") && text.contains("/I0 ") && !text.contains("/#2F"));
    }

    #[test]
    fn a_cropped_image_is_clipped_to_the_element_box_and_windowed_in_pdf() {
        use crate::engine::model::{CropRect, ImageElement};
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")
            .expect("base64");
        let image = embed_image("image/png", &bytes).expect("PNG 能解");
        let mut images = HashMap::new();
        images.insert("asset-1".to_string(), image);
        let pdf_with = |crop: Option<CropRect>| -> Vec<u8> {
            let base = match shape("a", 100.0, 100.0, 200.0, 100.0) {
                Element::Shape(shape) => shape.base,
                _ => unreachable!(),
            };
            let mut image = ImageElement::new(base, "asset-1", "image/png", 1, 1, "dot.png");
            image.crop = crop;
            let mut page = sample_page();
            page.elements.push(Element::Image(image));
            document_pdf_with_images(&document(vec![page]), &BoxMeasurer, &images)
        };
        // 内容流是 Flate 压缩的：把每个 `stream\n…endstream` 解开，看看操作符
        let content = |bytes: &[u8]| -> String {
            let mut out = String::new();
            let mut at = 0;
            while let Some(start) = bytes[at..].windows(7).position(|w| w == b"stream\n") {
                let from = at + start + 7;
                let Some(end) = bytes[from..].windows(9).position(|w| w == b"endstream") else {
                    break;
                };
                let raw = &bytes[from..from + end];
                // 流数据后面紧跟着换行再 endstream；zlib 末字节也可能正好是换行，先原样解、不行再剥一层
                let trimmed = raw.strip_suffix(b"\n").unwrap_or(raw);
                if let Ok(decoded) = miniz_oxide::inflate::decompress_to_vec_zlib(raw)
                    .or_else(|_| miniz_oxide::inflate::decompress_to_vec_zlib(trimmed))
                {
                    out.push_str(&String::from_utf8_lossy(&decoded));
                    out.push('\n');
                }
                at = from + end + 9;
            }
            out
        };
        let plain = content(&pdf_with(None));
        let cropped = content(&pdf_with(Some(CropRect {
            x: 0.25,
            y: 0.25,
            width: 0.5,
            height: 0.5,
        })));
        // 裁剪两步：先把画布夹在元素框（0 0 1 1 re W n），再把图片放大 2 倍、各挪 −0.5
        assert!(cropped.contains("0 0 1 1 re"), "先夹到元素框：{cropped}");
        // 不对称的裁剪（图片的下半部分）：纵向平移按 unit 翻转后的坐标算，裁出来的才是下半
        let bottom = content(&pdf_with(Some(CropRect {
            x: 0.0,
            y: 0.5,
            width: 1.0,
            height: 0.5,
        })));
        assert!(bottom.contains("1 0 0 2 0 0 cm"), "{bottom}");
        assert!(
            cropped.contains("2 0 0 2 -0.5 -0.5 cm"),
            "裁剪窗口的变换：{cropped}"
        );
        assert!(!plain.contains("-0.5 -0.5 cm"), "{plain}");
        assert!(!plain.contains("0 0 1 1 re"), "不裁剪时没有夹取：{plain}");
    }

    #[test]
    fn jpeg_header_reads_size_and_channels() {
        // SOI + SOF0（精度 8、高 16、宽 32、三通道）
        let bytes = [
            0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03, 0x01, 0x11,
            0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xD9,
        ];
        assert_eq!(jpeg_header(&bytes), Some((32, 16, false)));
        assert!(embed_image("image/jpeg", &bytes).is_none());
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut bytes)
            .encode(&[90; 32 * 16 * 3], 32, 16, image::ExtendedColorType::Rgb8)
            .unwrap();
        match embed_image("image/jpeg", &bytes) {
            Some(EmbeddedImage::Jpeg {
                width,
                height,
                gray,
                data,
            }) => {
                assert_eq!((width, height, gray), (32, 16, false));
                assert_eq!(data, bytes);
            }
            other => panic!("应是 JPEG：{other:?}"),
        }
        // 不像 JPEG 的数据不认
        assert!(embed_image("image/jpeg", b"not a jpeg").is_none());
        assert!(embed_image("image/webp", b"RIFF....").is_none());
    }

    #[test]
    fn svg_escapes_markup_in_text() {
        let page = page_of(vec![text_element(
            "t",
            0.0,
            0.0,
            300.0,
            40.0,
            "a<b & \"c\"",
        )]);
        let svg = page_svg(&page, &FakeMeasurer, false);
        assert!(svg.contains(">a&lt;b &amp; &quot;c&quot;</text>"), "{svg}");
    }

    #[test]
    fn svg_background_follows_the_transparent_option() {
        let plain = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        // 没有背景色的页面：不透明时铺纸面白，透明时不铺
        assert!(page_svg(&plain, &FakeMeasurer, false)
            .contains("<rect width=\"842\" height=\"595\" fill=\"#ffffff\"/>"));
        assert!(
            !page_svg(&plain, &FakeMeasurer, true).contains("<rect width=\"842\""),
            "透明时不铺底色"
        );
        // 设了背景色：不透明时用它，透明时同样不铺
        let mut colored = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        colored.background = Some("#fff8ef".to_string());
        assert!(page_svg(&colored, &FakeMeasurer, false).contains("fill=\"#fff8ef\"/>"));
        assert!(
            !page_svg(&colored, &FakeMeasurer, true).contains("fill=\"#fff8ef\"/>"),
            "透明时不铺底色"
        );
    }

    // ---- PDF 结构 ----

    #[test]
    fn pdf_has_a_catalog_a_page_tree_and_an_xref_table() {
        let pdf = document_pdf(
            &document(vec![
                sample_page(),
                Page::new("页面-2", PageSize::A4_PORTRAIT),
            ]),
            &BoxMeasurer,
        );
        let text = whole(&pdf);
        assert!(text.starts_with("%PDF-"), "{text}");
        assert!(text.contains("\nxref\n"), "交叉引用表：{text}");
        assert!(text.contains("trailer"), "{text}");
        assert!(text.contains("startxref"), "{text}");
        assert!(text.trim_end().ends_with("%%EOF"), "{text}");
        assert!(text.contains("/Type/Catalog"), "{text}");
        assert!(text.contains("/Type/Pages"), "{text}");
        assert!(text.contains("/Count 2"), "两页：{text}");
        // 页面对象两个（页树对象的 `/Type/Pages` 不算）
        assert_eq!(count(&text, "/Type/Page/"), 2, "{text}");
        // 「流」「程」两个字形各一个 Form XObject
        assert_eq!(count(&text, "/Subtype/Form"), 2, "{text}");
        // 标题进了文档信息
        assert!(text.contains("/Title"), "{text}");
    }

    #[test]
    fn pdf_media_box_follows_each_page_size() {
        let mut second = Page::new("页面-2", PageSize::A4_PORTRAIT);
        second.size = PageSize {
            width: 300.5,
            height: 150.25,
        };
        let text = whole(&document_pdf(
            &document(vec![sample_page(), second]),
            &BoxMeasurer,
        ));
        assert!(text.contains("/MediaBox[0 0 842 595]"), "{text}");
        assert!(text.contains("/MediaBox[0 0 300.5 150.25]"), "{text}");
        // 页面按文档顺序挂在页树上：孩子列表里的对象号依次就是两个页面对象
        let kids_at = text.find("/Kids[").expect("页树的孩子列表");
        let kids_end = text[kids_at..].find(']').expect("孩子列表的结尾") + kids_at;
        let kids: Vec<String> = text[kids_at + "/Kids[".len()..kids_end]
            .split_whitespace()
            .step_by(3)
            .map(String::from)
            .collect();
        let page_numbers: Vec<String> = text
            .match_indices("/Type/Page/")
            .map(|(at, _)| object_number(&text, at))
            .collect();
        assert_eq!(page_numbers.len(), 2, "{text}");
        assert_eq!(kids, page_numbers, "{text}");
    }

    /// `at` 所在的间接对象的编号（对象头是 `<编号> <代次> obj`）。
    fn object_number(text: &str, at: usize) -> String {
        let head = &text[..at];
        let obj = head.rfind(" obj").expect("对象头");
        let generation = head[..obj]
            .rfind(|c: char| !c.is_ascii_digit())
            .expect("代次")
            + 1;
        let number_end = generation - 1;
        let number_start = head[..number_end]
            .rfind(|c: char| !c.is_ascii_digit())
            .expect("编号")
            + 1;
        head[number_start..number_end].to_string()
    }

    #[test]
    fn an_empty_page_is_just_the_paper() {
        let pdf = document_pdf(
            &document(vec![Page::new("页面-1", PageSize::A4_LANDSCAPE)]),
            &BoxMeasurer,
        );
        let streams = streams_of(&pdf);
        assert_eq!(streams.len(), 1, "没有字形表：{streams:?}");
        // 翻成 y 向下 → 裁到页面 → 铺纸面白
        assert_eq!(
            tokens(&streams[0]),
            run(&[
                "q 1 0 0 -1 0 595 cm 0 0 842 595 re W n",
                "q 1 1 1 rg 1 0 0 1 0 0 cm 0 0 842 595 re f Q",
                "Q",
            ])
        );
    }

    #[test]
    fn page_background_replaces_the_paper() {
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.background = Some("#ff0000".to_string());
        let pdf = document_pdf(&document(vec![page]), &BoxMeasurer);
        let tokens = tokens(&streams_of(&pdf)[0]);
        assert_run(&tokens, &run(&["1 0 0 rg 1 0 0 1 0 0 cm 0 0 842 595 re f"]));
    }

    // ---- PDF 内容 ----

    #[test]
    fn line_caps_in_svg_and_pdf() {
        use crate::engine::model::LineCap;
        for (cap, svg_name, code) in [
            (LineCap::Square, "square", "2 J 1 j"),
            (LineCap::Butt, "butt", "0 J 1 j"),
        ] {
            let mut page = sample_page();
            let Element::Connector(line) = &mut page.elements[2] else {
                panic!()
            };
            line.style.line_cap = Some(cap);
            let svg = crate::engine::render::page_to_svg(&page, &BoxMeasurer);
            assert!(svg.contains(&format!("stroke-linecap=\"{svg_name}\"")));
            let (tokens, _) = single_page(page);
            assert_run(&tokens, &run(&[code]));
        }
    }

    #[test]
    fn pdf_draws_shapes_connectors_and_arrows_as_paths() {
        let (page, _) = single_page(sample_page());
        // 图形：位移写在矩阵上，路径是局部坐标；有填充也有描边（`B`），线宽 1
        assert_run(
            &page,
            &run(&[
                "1 1 1 rg",
                &ink("RG"),
                "1 J 1 j 1 w 1 0 0 1 0 0 cm 0 0 m 100 0 l 100 50 l 0 50 l h B",
            ]),
        );
        assert_run(
            &page,
            &run(&["1 0 0 1 200 0 cm 0 0 m 100 0 l 100 50 l 0 50 l h B"]),
        );
        // 连接线：只描边（`S`）
        assert_run(
            &page,
            &run(&[&ink("RG"), "1 J 1 j 1 w 1 0 0 1 100 25 cm 0 0 m 100 0 l S"]),
        );
        // 箭头（默认的实心三角：长 6、半宽 2.4）：跟线条同色，只填充（`f`）
        assert_run(
            &page,
            &run(&[
                &ink("rg"),
                "1 0 0 1 100 25 cm 100 0 m 94 2.4 l 94 -2.4 l h f",
            ]),
        );
    }

    #[test]
    fn tiled_fills_share_vector_cells_across_pages_and_clip_in_local_coordinates() {
        use crate::engine::model::{Fill, TileStyle};
        let mut first = shape_of("a", 30., 20., 100., 80., ShapeKind::Diamond);
        let Element::Shape(a) = &mut first else {
            unreachable!()
        };
        a.style.fill = Fill::pattern(TileStyle::Dots, "#ff0000", "#ffffff");
        a.style.fill.opacity = 0.4;
        a.base.rotation = 90.;
        a.base.flip_h = true;
        let mut second = text_element("b", 10., 10., 120., 40., "A");
        let Element::Text(b) = &mut second else {
            unreachable!()
        };
        b.style.fill = Fill::pattern(TileStyle::Dots, "#ff0000", "#ffffff");
        let mut third = shape("c", 20., 80., 100., 60.);
        let Element::Shape(c) = &mut third else {
            unreachable!()
        };
        c.style.fill = Fill::texture(TileStyle::Weave, "#191919", "#cccccc");
        let pdf = write_pdf(
            &document(vec![page_of(vec![first]), page_of(vec![second, third])]),
            &BoxMeasurer,
            false,
            &HashMap::new(),
        );
        let result = String::from_utf8_lossy(&pdf);
        assert_eq!(result.matches("/PatternType 1").count(), 2);
        assert!(result.contains("/XStep 8") && result.contains("/YStep 16"));
        assert!(result.contains("/ca 0.4") && result.contains("/S/Transparency"));
        assert!(!result.contains("/Subtype/Image"));
        assert_eq!(result.matches("/Fill0 Do").count(), 2);
        assert!(result.contains("/Fill1 Do"));
    }

    #[test]
    fn gradient_opacity_combines_stop_alpha_with_the_channel_once() {
        use crate::engine::model::{Fill, LinearGradientFill};
        let mut first = shape("gradient", 20., 30., 80., 60.);
        let Element::Shape(a) = &mut first else {
            unreachable!()
        };
        a.style.fill = Fill::gradient("#ff000066", "#0000ff66", 90.);
        a.style.fill.opacity = 0.5;
        a.style.stroke.line_gradient = Some(LinearGradientFill {
            to: "#0000ff00".into(),
            angle: 0.,
        });
        a.style.stroke.opacity = 0.75;
        let pdf = write_pdf(
            &document(vec![page_of(vec![first])]),
            &BoxMeasurer,
            false,
            &HashMap::new(),
        );
        let result = String::from_utf8_lossy(&pdf);
        assert_eq!(result.matches("/ShadingType 2").count(), 3);
        assert_eq!(result.matches("/SMask").count(), 1);
        assert!(result.contains("/S/Luminosity") && result.contains("/Alpha sh"));
        assert!(result.contains("/ca 0.2") && result.contains("/ca 0.75"));
    }

    #[test]
    fn pdf_uses_axial_shading_for_compound_borders_and_text_backgrounds() {
        use crate::engine::model::{CompoundLine, Fill, LinearGradientFill};
        let mut e = text_element("border", 10., 10., 200., 60., "A");
        let Element::Text(text) = &mut e else {
            unreachable!()
        };
        text.style.fill = Fill::gradient("#eeeeee", "#888888", 90.);
        text.style.stroke.width = 9.;
        text.style.stroke.opacity = 0.5;
        text.style.stroke.compound = Some(CompoundLine::Double);
        text.style.stroke.line_gradient = Some(LinearGradientFill {
            to: "#0000ff".into(),
            angle: 0.,
        });
        let pdf = write_pdf(
            &document(vec![page_of(vec![e])]),
            &BoxMeasurer,
            false,
            &HashMap::new(),
        );
        let result = String::from_utf8_lossy(&pdf);
        assert_eq!(result.matches("/ShadingType 2").count(), 2);
        assert!(result.contains("/Sh0 sh") && result.contains("/Sh1 sh") && result.contains("W*"));
        assert!(result.contains("/ca 0.5"));
    }

    #[test]
    fn detail_lines_share_the_gradient_and_opacity_of_the_rotated_symbol() {
        use crate::engine::model::{CompoundLine, LinearGradientFill};
        let mut element = shape_of("process", 80., 50., 120., 80., ShapeKind::PredefinedProcess);
        let Element::Shape(shape) = &mut element else {
            unreachable!()
        };
        shape.base.rotation = 35.;
        shape.style.stroke.width = 6.;
        shape.style.stroke.opacity = 0.375;
        shape.style.stroke.compound = Some(CompoundLine::Double);
        shape.style.stroke.line_gradient = Some(LinearGradientFill {
            to: "#0000ff".into(),
            angle: 0.,
        });
        let pdf = write_pdf(
            &document(vec![page_of(vec![element])]),
            &BoxMeasurer,
            false,
            &HashMap::new(),
        );
        let pdf = String::from_utf8_lossy(&pdf);
        assert!(pdf.contains("/Sh0 sh") && pdf.contains("/Sh1 sh"));
        assert_eq!(pdf.matches("/Coords[0 40 120 40]").count(), 2);
        assert!(pdf.contains("/ca 0.375"));
    }

    #[test]
    fn unfilled_shapes_and_text_boxes_are_not_filled() {
        let brace = shape_of("brace", 0.0, 0.0, 40.0, 80.0, ShapeKind::BraceRight);
        let (page, _) = single_page(page_of(vec![
            brace,
            text_element("t", 0.0, 100.0, 200.0, 40.0, "流程"),
        ]));
        // 线形符号（右大括号）默认不填充：唯一的描边是它的；文本框没有轮廓，一个描边都没有
        assert_eq!(count_token(&page, "S"), 1, "{}", page.join(" "));
        // 唯一的填充是页面底色
        assert_eq!(count_token(&page, "f"), 1, "{}", page.join(" "));
    }

    #[test]
    fn pdf_turns_chinese_text_into_glyph_outlines() {
        let pdf = write_pdf(
            &document(vec![sample_page()]),
            &BoxMeasurer,
            false,
            &HashMap::new(),
        );
        let streams = streams_of(&pdf);
        assert_eq!(streams.len(), 3, "一页内容流 + 两个字形：{streams:?}");
        let page = tokens(&streams[0]);
        // 页面上按位置引用字形（`Do`），不出现任何文字操作符
        assert_run(&page, &run(&["/G0 Do"]));
        assert_run(&page, &run(&["/G1 Do"]));
        assert_eq!(
            count_token(&page, "BT"),
            0,
            "文字已转成路径：{}",
            page.join(" ")
        );
        // 字形表：「流」「程」两个三角形，顶点不一样高
        assert_eq!(
            tokens(&streams[1]),
            run(&["1 0 0 -1 0 0 cm 0 0 m 800 0 l", &tip('流'), "l h f"])
        );
        assert_eq!(
            tokens(&streams[2]),
            run(&["1 0 0 -1 0 0 cm 0 0 m 800 0 l", &tip('程'), "l h f"])
        );
        assert_ne!(tip('流'), tip('程'), "两个字的测试字形得不一样");
    }

    #[test]
    fn glyphs_are_shared_between_pages_and_repeated_characters() {
        let mut second = Page::new("页面-2", PageSize::A4_PORTRAIT);
        second
            .elements
            .push(text_element("t", 10.0, 10.0, 300.0, 40.0, "流程流程流程"));
        let pdf = write_pdf(
            &document(vec![sample_page(), second]),
            &BoxMeasurer,
            false,
            &HashMap::new(),
        );
        assert_eq!(count(&whole(&pdf), "/Subtype/Form"), 2, "同样的字只存一份");
        let streams = streams_of(&pdf);
        assert_eq!(streams.len(), 4, "两页内容流 + 两个字形：{streams:?}");
        assert_eq!(count_token(&tokens(&streams[1]), "Do"), 6, "{}", streams[1]);
    }

    #[test]
    fn pdf_places_glyphs_on_the_baseline_of_each_line() {
        // 100×50 的矩形里居中一行「流程」：行宽 20 → x = 4 + 36；行中心 y = 25；
        // 基线在行中心下方 0.3 em（3pt）；字形缩放 = 10 / 1000
        let (page, _) = single_page(sample_page());
        assert_run(&page, &run(&["0.01 0 0 0.01 40 28 cm /G0 Do"]));
        // 第二个字前进一个步进（1000 字体单位 × 0.01 = 10pt）
        assert_run(&page, &run(&["0.01 0 0 0.01 50 28 cm /G1 Do"]));
    }

    #[test]
    fn a_missing_glyph_leaves_room_and_draws_nothing() {
        // 文本框里居中一行：行宽 = 5 + 10（缺字按 1 em）+ 5 = 20 → x = 4 + 136；行中心 y = 20
        let (page, forms) = single_page(page_of(vec![text_element(
            "t",
            0.0,
            0.0,
            300.0,
            40.0,
            &format!("a{MISSING}b"),
        )]));
        assert_run(&page, &run(&["0.01 0 0 0.01 140 23 cm"]));
        assert_run(&page, &run(&["0.01 0 0 0.01 155 23 cm"]));
        assert_eq!(forms.len(), 2, "缺的字没有字形可画：{forms:?}");
        assert_eq!(count_token(&page, "Do"), 2, "{}", page.join(" "));
    }

    #[test]
    fn superscript_lifts_the_baseline_and_shrinks_the_glyphs() {
        // 上标：字号缩到 6，基线抬升 3.3；行宽 12 → x = 4 + 40；行中心 y = 25，基线 = 25 − 3.3 + 1.8
        let (page, _) = single_page(page_of(vec![labeled("a", "流程", |style| {
            style.script = Script::Superscript
        })]));
        assert_run(&page, &run(&["0.006 0 0 0.006 44 23.5 cm"]));
    }

    #[test]
    fn bold_widens_the_spacing_and_thickens_the_glyphs() {
        // 粗体：步进放大 1.06 → 第二个字落在 40 + 10.6
        let (page, forms) = single_page(page_of(vec![labeled("a", "流图", |style| {
            style.bold = true
        })]));
        assert_run(&page, &run(&["0.01 0 0 0.01 40 28 cm"]));
        assert_run(&page, &run(&["0.01 0 0 0.01 50.6 28 cm"]));
        // 粗体字形多一道同色描边（0.05 em = 50 字体单位）：填充加描边（`B`）
        assert_eq!(forms.len(), 2);
        for form in &forms {
            assert_run(form, &run(&["l h 50 w 1 J 1 j B"]));
        }
    }

    #[test]
    fn italic_slants_the_glyphs_when_they_are_placed() {
        // 斜体：剪切系数 −0.2 × 0.01 = −0.002（横坐标随高度变化，字顶向右倾）
        let (page, forms) = single_page(page_of(vec![labeled("a", "流程", |style| {
            style.italic = true
        })]));
        assert_run(&page, &run(&["0.01 0 -0.002 0.01 40 28 cm"]));
        // 斜体是摆放时的变换：字形表里存的还是原字形（只填充）
        for form in &forms {
            assert_eq!(form.last().map(String::as_str), Some("f"), "{form:?}");
        }
    }

    #[test]
    fn overline_is_stroked_above_the_text() {
        let (page, _) = single_page(page_of(vec![labeled("a", "流程", |style| {
            style.overline = Some(true)
        })]));
        assert_run(&page, &run(&["0.6 w 40 19.2 m 60 19.2 l S"]));
    }

    #[test]
    fn underline_strike_and_highlight_are_lines_and_a_rect() {
        let (page, _) = single_page(page_of(vec![labeled("a", "流程", |style| {
            style.underline = true;
            style.strike = true;
            style.highlight = Some("#ffff00".to_string());
        })]));
        // 高光：垫在文字下面的色块（行高 12，左右各宽出 1）
        assert_run(&page, &run(&["1 1 0 rg 1 0 0 1 0 0 cm 39 19 22 12 re f"]));
        // 文字行：填充色与描边色都是文字色（下划线、删除线的颜色取自它）
        assert_run(
            &page,
            &run(&[
                "q",
                &ink("rg"),
                &ink("RG"),
                "q 0.01 0 0 0.01 40 28 cm /G0 Do Q q 0.01 0 0 0.01 50 28 cm /G1 Do Q",
            ]),
        );
        // 下划线：字体说在基线下 150（字体单位）→ 下方 1.5pt，粗 0.5；删除线：基线上 3pt，粗 0.4。
        // 都铺满整行（x 从 40 到 60）
        assert_run(
            &page,
            &run(&["q 1 J 1 0 0 1 0 0 cm 0.5 w 40 29.5 m 60 29.5 l S 0.4 w 40 25 m 60 25 l S Q"]),
        );
    }

    #[test]
    fn dashes_transparency_and_shadows_reach_the_pdf() {
        let mut dashed = shape("dashed", 400.0, 300.0, 80.0, 40.0);
        if let Element::Shape(inner) = &mut dashed {
            inner.style.stroke.dash = DashStyle::Dash;
        }
        let mut shadowed = shape("shadowed", 10.0, 400.0, 120.0, 60.0);
        if let Element::Shape(inner) = &mut shadowed {
            inner.style.shadow = Some(Shadow::default());
            inner.style.fill.color = Some("#ff000080".to_string());
        }
        let mut page = sample_page();
        page.elements.push(dashed);
        page.elements.push(shadowed);
        let pdf = write_pdf(&document(vec![page]), &BoxMeasurer, false, &HashMap::new());
        let page = tokens(&streams_of(&pdf)[0]);
        // 虚线照搬渲染项的 dasharray（段长与间隔都是线宽的倍数）
        assert_run(&page, &run(&["1 J 1 j [ 4 3 ] 0 d 1 w 1 0 0 1 400 300 cm"]));
        // 阴影蒙版单独定位，原图形的位置仍在 (10, 400)。
        assert_run(&page, &run(&["/GS0 gs /GS1 gs 0 0 0 rg 0 0 1 1 re f"]));
        // 半透明的填充（alpha = 0x80）与不透明的描边分两笔画
        assert_run(
            &page,
            &run(&[
                format!("{} rg /GS2 gs", [unit(255), unit(0), unit(0)].join(" ")).as_str(),
                "1 0 0 1 10 400 cm 0 0 m 120 0 l 120 60 l 0 60 l h f Q q",
                &ink("RG"),
            ]),
        );
        let objects = whole(&pdf);
        let alpha = |value: f32| format!("/ca {value}/CA {value}");
        assert!(objects.contains(&alpha(0.3)), "{objects}");
        assert!(objects.contains("/S/Luminosity") && objects.contains("/DeviceGray"));
        assert!(
            objects.contains(&alpha(f32::from(128u8) / 255.0)),
            "{objects}"
        );
    }

    #[test]
    fn shadow_masks_reuse_geometry_across_colors_and_pages_but_separate_kinds() {
        let make = |id: &str, x, shadow_kind, color: &str, opacity| {
            let mut element = shape(id, x, 50., 100., 40.);
            let Element::Shape(inner) = &mut element else {
                unreachable!()
            };
            inner.style.shadow = Some(Shadow {
                shadow_kind,
                color: color.into(),
                opacity,
                ..Shadow::default()
            });
            element
        };
        let doc = document(vec![
            page_of(vec![make("a", 30., ShadowKind::Outer, "#001122", 0.3)]),
            page_of(vec![
                make("b", 130., ShadowKind::Outer, "#ff0000", 0.6),
                make("c", 260., ShadowKind::Inner, "#001122", 0.3),
                make("d", 390., ShadowKind::Perspective, "#001122", 0.3),
                make("e", 520., ShadowKind::Outer, "#001122", 0.),
            ]),
        ]);
        let pdf = write_pdf(&doc, &BoxMeasurer, false, &HashMap::new());
        let objects = whole(&pdf);
        assert_eq!(objects.matches("/S/Luminosity").count(), 3);
        assert_eq!(objects.matches("/Subtype/Image").count(), 3);
        assert_eq!(objects.matches("0 0 1 1 re").count(), 4);
    }

    #[test]
    fn rotation_and_flip_transform_the_path_like_the_svg_does() {
        // 纯旋转：位移 (100, 50) · 绕中心 (60, 30) 转 90°。中心 (60, 30) 落在 (160, 80)；
        // cos 90° 的浮点噪声被清成 0
        let mut rotated = shape("a", 100.0, 50.0, 120.0, 60.0);
        if let Element::Shape(inner) = &mut rotated {
            inner.base.rotation = 90.0;
        }
        let (page, _) = single_page(page_of(vec![rotated]));
        assert_run(&page, &run(&["0 1 -1 0 190 20 cm 0 0 m"]));

        // 纯镜像：`translate(120 0) scale(−1 1)`——左上角 (0, 0) 落到元素框的右上角 (220, 50)
        let mut flipped = shape("a", 100.0, 50.0, 120.0, 60.0);
        if let Element::Shape(inner) = &mut flipped {
            inner.base.flip_h = true;
        }
        let (page, _) = single_page(page_of(vec![flipped]));
        assert_run(&page, &run(&["-1 0 0 1 220 50 cm 0 0 m"]));

        // 旋转 + 镜像：变换列表 `rotate(…) translate(w 0) scale(−1 1)` 里靠右的先作用。
        // 左上角 (0, 0) → 镜像到 (120, 0) → 绕 (60, 30) 顺时针转 90° 到 (90, 90) → 平移到 (190, 140)
        let mut both = shape("a", 100.0, 50.0, 120.0, 60.0);
        if let Element::Shape(inner) = &mut both {
            inner.base.rotation = 90.0;
            inner.base.flip_h = true;
        }
        let (page, _) = single_page(page_of(vec![both]));
        assert_run(&page, &run(&["0 -1 -1 0 190 140 cm 0 0 m"]));
    }

    #[test]
    fn text_does_not_follow_the_flip() {
        let mut first = labeled("a", "流程", |_| {});
        if let Element::Shape(inner) = &mut first {
            inner.base.x = 100.0;
            inner.base.y = 50.0;
            inner.base.flip_h = true;
        }
        let (page, _) = single_page(page_of(vec![first]));
        // 轮廓镜像了，文字照旧排在原来的位置（保持可读）：x = 100 + 40，基线 y = 50 + 28
        assert_run(&page, &run(&["-1 0 0 1 200 50 cm"]));
        assert_run(&page, &run(&["0.01 0 0 0.01 140 78 cm /G0 Do"]));
    }

    #[test]
    fn arcs_and_quadratic_curves_become_cubics() {
        let ellipse = shape_of("e", 0.0, 0.0, 100.0, 60.0, ShapeKind::Ellipse);
        let (page, _) = single_page(page_of(vec![ellipse]));
        // 椭圆的轮廓是两段 180° 的圆弧：每段拆成两个三次贝塞尔
        assert_eq!(count_token(&page, "c"), 4, "{}", page.join(" "));

        // 半圆：两段，每段终点都在圆上，控制点在圆外（三次贝塞尔从外侧逼近圆）
        let cubics = arc_to_cubics(
            Point::new(100.0, 0.0),
            50.0,
            50.0,
            0.0,
            false,
            false,
            Point::new(0.0, 0.0),
        );
        assert_eq!(cubics.len(), 2, "{cubics:?}");
        for [first, second, end] in &cubics {
            let radius = |point: Point| point.dist(Point::new(50.0, 0.0));
            assert!((radius(*end) - 50.0).abs() < 1e-9, "{end:?}");
            assert!(radius(*first) > 50.0 && radius(*second) > 50.0);
        }
        // 两端重合、半径为 0：空段（调用方按直线补上）
        assert!(arc_to_cubics(
            Point::new(50.0, 0.0),
            50.0,
            50.0,
            0.0,
            true,
            true,
            Point::new(50.0, 0.0)
        )
        .is_empty());
        assert!(arc_to_cubics(
            Point::ZERO,
            0.0,
            0.0,
            0.0,
            false,
            false,
            Point::new(10.0, 0.0)
        )
        .is_empty());
    }

    #[test]
    fn a_degenerate_arc_falls_back_to_a_straight_segment() {
        let mut content = Content::with_settings(Settings { pretty: false });
        write_path(&mut content, "M0 0 A0 0 0 0 1 10 0");
        let stream = content.finish();
        assert_eq!(
            tokens(std::str::from_utf8(&stream).expect("文本")),
            run(&["0 0 m 10 0 l"])
        );
    }

    #[test]
    fn compressed_pdfs_are_smaller_and_carry_the_same_content() {
        let mut page = sample_page();
        page.elements.push(text_element(
            "t",
            10.0,
            100.0,
            400.0,
            200.0,
            &"流程图导出测试".repeat(60),
        ));
        let doc = document(vec![page]);
        let plain = write_pdf(&doc, &BoxMeasurer, false, &HashMap::new());
        let packed = document_pdf(&doc, &BoxMeasurer);
        assert!(
            whole(&packed).contains("/Filter/FlateDecode"),
            "流都压成 FlateDecode"
        );
        assert!(
            packed.len() * 2 < plain.len(),
            "压缩后 {} 字节，不压缩 {} 字节",
            packed.len(),
            plain.len()
        );
        // 解压出来的内容流与不压缩时一字不差
        assert_eq!(streams_of(&packed), streams_of(&plain));
    }

    #[test]
    fn colors_parse_every_hex_form_the_ui_can_produce() {
        let rgba = |r: u8, g: u8, b: u8, a: f32| Rgba {
            r: f32::from(r) / 255.0,
            g: f32::from(g) / 255.0,
            b: f32::from(b) / 255.0,
            a,
        };
        assert_eq!(parse_color("#191919"), rgba(25, 25, 25, 1.0));
        assert_eq!(parse_color("FFF"), rgba(255, 255, 255, 1.0));
        assert_eq!(
            parse_color("#ff000080"),
            rgba(255, 0, 0, f32::from(128u8) / 255.0)
        );
        assert_eq!(parse_color("fff8ef"), rgba(255, 248, 239, 1.0));
        // 解析不了的按黑色
        assert_eq!(parse_color("red"), rgba(0, 0, 0, 1.0));
        assert_eq!(parse_color(""), rgba(0, 0, 0, 1.0));
        assert_eq!(parse_color("#12345"), rgba(0, 0, 0, 1.0));
        // 空串、`none` 与 `None` 都是「没有这种颜料」
        assert_eq!(color_of(Some("none")), None);
        assert_eq!(color_of(Some("")), None);
        assert_eq!(color_of(None), None);
        assert_eq!(color_of(Some("#ffffff")), Some(rgba(255, 255, 255, 1.0)));
    }

    #[test]
    fn matrices_compose_like_the_svg_transform_list() {
        // 先绕 (5, 5) 转 90°，再平移 (10, 20)：中心不动再平移
        let matrix = Affine::rotate(90.0, 5.0, 5.0).then(&Affine::translate(10.0, 20.0));
        let center = matrix.apply(Point::new(5.0, 5.0));
        assert!(
            (center.x - 15.0).abs() < 1e-9 && (center.y - 25.0).abs() < 1e-9,
            "{center:?}"
        );
        // y 向下的坐标里正角是顺时针：中心正上方 (5, 0) 转到中心正右方 (10, 5)，再平移
        let top = matrix.apply(Point::new(5.0, 0.0));
        assert!(
            (top.x - 20.0).abs() < 1e-9 && (top.y - 25.0).abs() < 1e-9,
            "{top:?}"
        );
        // `cm` 的操作数去掉浮点噪声与负零（`-0` 在 PDF 里合法但难看）
        let pdf = Affine::rotate(90.0, 5.0, 5.0).to_pdf();
        assert_eq!(
            pdf.map(|value| format!("{value}")),
            ["0", "1", "-1", "0", "10", "0"]
        );
        assert_eq!(
            Affine::translate(-0.0, 2.0)
                .to_pdf()
                .map(|value| format!("{value}")),
            ["1", "0", "0", "1", "0", "2"]
        );
    }

    #[test]
    fn real_system_fonts_reach_the_pdf_on_macos() {
        if !macos() {
            return;
        }
        let measurer = SystemFonts::new();
        let pdf = document_pdf(&document(vec![sample_page()]), &measurer);
        assert!(pdf.starts_with(b"%PDF-"));
        let streams = streams_of(&pdf);
        // 一页内容流加两个字形；真实字体的汉字轮廓由曲线组成
        assert_eq!(streams.len(), 3, "{streams:?}");
        assert!(streams[0].contains(" Do"), "{}", streams[0]);
        for form in &streams[1..] {
            assert!(
                // PDF 用空白分隔运算符，同一行的曲线后面还可能有直线或闭合命令。
                form.split_ascii_whitespace().any(|token| token == "c"),
                "字形里要有曲线：{form}"
            );
        }
    }
}
