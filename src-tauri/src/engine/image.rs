//! 图片内容的识别与搬运（纯函数，不依赖 tauri 与数据库）：
//! - 从字节里读出图片的像素尺寸——PNG / JPEG / GIF / WebP / SVG，只读文件头，不解码像素；
//! - data URL（`data:<mime>;base64,<字节>`）与「MIME + 字节」互转：图片在前端与引擎之间一律以
//!   data URL 传递（文件选择框读出来的是它，桌面端文件对话框选完给的也是它）。
//!
//! 引擎不认识图片的像素：图片元素只记资源 id 与像素尺寸，怎么画由浏览器（`<image>`）做。

use base64::{engine::general_purpose::STANDARD, Engine as _};

use crate::error::{AppError, AppResult};

/// 一张图片的字节上限：再大的图片整个塞进库、每次取用都要在内存里搬一遍，先挡掉。
pub const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;

/// 一种支持的图片：MIME 类型与文件扩展名（文件对话框的过滤器、校验用户选的文件都用它）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageFormat {
    pub mime: &'static str,
    pub extensions: &'static [&'static str],
}

const PNG: ImageFormat = ImageFormat {
    mime: "image/png",
    extensions: &["png"],
};
const JPEG: ImageFormat = ImageFormat {
    mime: "image/jpeg",
    extensions: &["jpg", "jpeg"],
};
const GIF: ImageFormat = ImageFormat {
    mime: "image/gif",
    extensions: &["gif"],
};
const WEBP: ImageFormat = ImageFormat {
    mime: "image/webp",
    extensions: &["webp"],
};
const SVG: ImageFormat = ImageFormat {
    mime: "image/svg+xml",
    extensions: &["svg"],
};

/// 支持的图片种类（顺序即文件对话框过滤器里的顺序）。
pub const IMAGE_FORMATS: &[ImageFormat] = &[PNG, JPEG, GIF, WEBP, SVG];

/// 图片的像素尺寸。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PixelSize {
    pub width: u32,
    pub height: u32,
}

/// 认出一个字节序列是哪种图片、像素尺寸多大。认不出格式、或文件头读不出尺寸返回 `None`。
/// 认的是字节里的文件头，不看调用方声称的类型。
pub fn probe(bytes: &[u8]) -> Option<(&'static ImageFormat, PixelSize)> {
    if let Some(size) = png_size(bytes) {
        return Some((&PNG, size));
    }
    if let Some(size) = jpeg_size(bytes) {
        return Some((&JPEG, size));
    }
    if let Some(size) = gif_size(bytes) {
        return Some((&GIF, size));
    }
    if let Some(size) = webp_size(bytes) {
        return Some((&WEBP, size));
    }
    if is_svg(bytes) {
        return Some((
            &SVG,
            svg_size(bytes).unwrap_or(PixelSize {
                width: 100,
                height: 100,
            }),
        ));
    }
    None
}

/// 读文件头的前 n 个字节当作大端整数。
fn be(bytes: &[u8], at: usize, len: usize) -> Option<u32> {
    let slice = bytes.get(at..at + len)?;
    Some(
        slice
            .iter()
            .fold(0, |value, byte| (value << 8) | u32::from(*byte)),
    )
}

/// 读文件头的前 n 个字节当作小端整数。
fn le(bytes: &[u8], at: usize, len: usize) -> Option<u32> {
    let slice = bytes.get(at..at + len)?;
    Some(slice.iter().enumerate().fold(0, |value, (index, byte)| {
        value | (u32::from(*byte) << (8 * index))
    }))
}

/// 尺寸得是正数才算数：宽或高为 0 的文件头是坏的。
fn size(width: u32, height: u32) -> Option<PixelSize> {
    (width > 0 && height > 0).then_some(PixelSize { width, height })
}

/// PNG：8 字节签名之后紧跟 IHDR（宽、高各 4 字节大端）。
fn png_size(bytes: &[u8]) -> Option<PixelSize> {
    const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if bytes.get(..8)? != SIGNATURE {
        return None;
    }
    if bytes.get(12..16)? != b"IHDR" {
        return None;
    }
    size(be(bytes, 16, 4)?, be(bytes, 20, 4)?)
}

/// JPEG：以 `FF D8` 开头，逐段找 SOF（帧头：高在前、宽在后）；先遇到 SOS（扫描数据）就是没有帧头。
fn jpeg_size(bytes: &[u8]) -> Option<PixelSize> {
    if bytes.get(..2)? != [0xFF, 0xD8] {
        return None;
    }
    let mut at = 2;
    while at + 4 <= bytes.len() {
        // 段以 FF 开头；连续的填充 FF 跳过
        if bytes[at] != 0xFF {
            return None;
        }
        let marker = bytes[at + 1];
        at += 2;
        // 无长度的标记：填充（FF）、TEM（01）、RSTn（D0–D7）
        if marker == 0xFF || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        // 扫描数据开始了还没见到帧头
        if marker == 0xDA {
            return None;
        }
        let length = be(bytes, at, 2)? as usize;
        // C0–CF 是 SOF 系列，除开 C4（哈夫曼表）、C8（扩展）、CC（算术编码表）
        if (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
            // 段内容：长度（2）之后是精度（1）、高（2）、宽（2）
            return size(be(bytes, at + 5, 2)?, be(bytes, at + 3, 2)?);
        }
        at += length;
    }
    None
}

/// GIF：`GIF87a` / `GIF89a` 之后是逻辑屏幕的宽、高（各 2 字节小端）。
fn gif_size(bytes: &[u8]) -> Option<PixelSize> {
    let head = bytes.get(..6)?;
    if head != b"GIF87a" && head != b"GIF89a" {
        return None;
    }
    size(le(bytes, 6, 2)?, le(bytes, 8, 2)?)
}

/// WebP：RIFF 容器，`WEBP` 之后第一个块是 `VP8 `（有损）/ `VP8L`（无损）/ `VP8X`（扩展）。
fn webp_size(bytes: &[u8]) -> Option<PixelSize> {
    if bytes.get(..4)? != b"RIFF" || bytes.get(8..12)? != b"WEBP" {
        return None;
    }
    let chunk = bytes.get(12..16)?;
    let at = 20;
    match chunk {
        b"VP8X" => {
            // 扩展头：1 字节标志 + 3 字节保留，再是宽 − 1、高 − 1（各 3 字节小端）
            size(le(bytes, at + 4, 3)? + 1, le(bytes, at + 7, 3)? + 1)
        }
        b"VP8L" => {
            // 无损头：1 字节签名 0x2F，再是 14 位的宽 − 1、14 位的高 − 1 拼成 4 字节小端
            if bytes.get(at)? != &0x2F {
                return None;
            }
            let bits = le(bytes, at + 1, 4)?;
            size((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1)
        }
        b"VP8 " => {
            // 有损头：3 字节帧标记之后是 3 字节起始码 9D 01 2A，再是宽、高（各 2 字节小端，低 14 位）
            if bytes.get(at + 3..at + 6)? != [0x9D, 0x01, 0x2A] {
                return None;
            }
            size(
                le(bytes, at + 6, 2)? & 0x3FFF,
                le(bytes, at + 8, 2)? & 0x3FFF,
            )
        }
        _ => None,
    }
}

/// SVG 是一段 XML 文本：看开头（跳过注释、声明、DOCTYPE 之后）是不是 `<svg`。只看前 4 KB。
fn is_svg(bytes: &[u8]) -> bool {
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]);
    let mut rest = head.as_ref();
    loop {
        let trimmed = rest.trim_start_matches(['\u{feff}', ' ', '\t', '\r', '\n']);
        // 跳过 XML 声明、注释、文档类型
        if let Some(after) = trimmed.strip_prefix("<?") {
            rest = after.split_once("?>").map(|(_, tail)| tail).unwrap_or("");
        } else if let Some(after) = trimmed.strip_prefix("<!--") {
            rest = after.split_once("-->").map(|(_, tail)| tail).unwrap_or("");
        } else if let Some(after) = trimmed.strip_prefix("<!") {
            rest = after.split_once('>').map(|(_, tail)| tail).unwrap_or("");
        } else {
            let mut name = trimmed.strip_prefix('<').unwrap_or("").chars();
            return matches!(name.next(), Some('s') | Some('S'))
                && matches!(name.next(), Some('v') | Some('V'))
                && matches!(name.next(), Some('g') | Some('G'))
                && !name
                    .next()
                    .is_some_and(|next| next.is_alphanumeric() || next == '_' || next == '-');
        }
    }
}

/// SVG 的像素尺寸：`<svg>` 开始标签上的 `width` / `height`（纯数字或 px、pt）；缺一个就用 `viewBox`；
/// 都没有按 100×100。只看前 64 KB（开始标签在文件最前面，后面是图形数据）。
fn svg_size(bytes: &[u8]) -> Option<PixelSize> {
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(64 * 1024)]);
    let start = head.find("<svg")?;
    let tag = &head[start..];
    let end = tag.find('>')?;
    let tag = &tag[..end];
    let width = svg_attribute(tag, "width").and_then(svg_length);
    let height = svg_attribute(tag, "height").and_then(svg_length);
    let round = |value: f64| (value.round() as u32).max(1);
    if let (Some(width), Some(height)) = (width, height) {
        return Some(PixelSize {
            width: round(width),
            height: round(height),
        });
    }
    let (view_width, view_height) = svg_view_box(tag)?;
    Some(PixelSize {
        width: round(width.unwrap_or(view_width)),
        height: round(height.unwrap_or(view_height)),
    })
}

/// 开始标签上某个属性的值（单引号或双引号包着）；属性名得是完整的一个词（`width` 不匹配 `stroke-width`）。
fn svg_attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let mut rest = tag;
    while let Some(at) = rest.find(name) {
        let before = rest[..at].chars().next_back();
        let after = &rest[at + name.len()..];
        if before.is_none_or(|c| c.is_whitespace()) && after.trim_start().starts_with('=') {
            let value = after.trim_start()[1..].trim_start();
            let quote = value.chars().next()?;
            if quote != '"' && quote != '\'' {
                return None;
            }
            let value = &value[1..];
            let end = value.find(quote)?;
            return Some(&value[..end]);
        }
        rest = &rest[at + 1..];
    }
    None
}

/// SVG 长度属性：纯数字或 px 按像素算，pt 按 96 DPI 换算（1pt = 4/3 px）；百分比、em 这类相对单位不算。
fn svg_length(value: &str) -> Option<f64> {
    let value = value.trim();
    let (number, unit) = value.split_at(
        value
            .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-' || c == '+'))
            .unwrap_or(value.len()),
    );
    let number: f64 = number.parse().ok()?;
    let pixels = match unit.trim() {
        "" | "px" => number,
        "pt" => number * 4.0 / 3.0,
        _ => return None,
    };
    (pixels.is_finite() && pixels > 0.0).then_some(pixels)
}

/// `viewBox="x y 宽 高"` 里的宽、高。
fn svg_view_box(tag: &str) -> Option<(f64, f64)> {
    let value = svg_attribute(tag, "viewBox")?;
    let mut numbers = value
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|part| !part.is_empty())
        .map(|part| part.parse::<f64>().ok());
    let _ = numbers.next()?;
    let _ = numbers.next()?;
    let width = numbers.next()??;
    let height = numbers.next()??;
    (width > 0.0 && height > 0.0).then_some((width, height))
}

/// 字节 → data URL（base64）。
pub fn to_data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", STANDARD.encode(bytes))
}

/// data URL → （MIME, 字节）。只收 base64 形式、且内容认得出是支持的图片；
/// 错误消息可以直接给界面看。
pub fn parse_data_url(data_url: &str) -> AppResult<(&'static ImageFormat, PixelSize, Vec<u8>)> {
    let (header, payload) = data_url
        .split_once(',')
        .ok_or_else(|| AppError::InvalidInput("图片数据不是 data URL".to_string()))?;
    let header = header.trim();
    if !header.starts_with("data:") || !header.split(';').any(|part| part.trim() == "base64") {
        return Err(AppError::InvalidInput(
            "图片数据得是 base64 的 data URL".to_string(),
        ));
    }
    let encoded: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| AppError::InvalidInput("图片数据不是合法的 base64".to_string()))?;
    let (format, size) = image_bytes(&bytes)?;
    Ok((format, size, bytes))
}

/// 校验一段字节是支持的图片，给出格式与像素尺寸。
pub fn image_bytes(bytes: &[u8]) -> AppResult<(&'static ImageFormat, PixelSize)> {
    if bytes.is_empty() {
        return Err(AppError::InvalidInput("图片文件是空的".to_string()));
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(AppError::InvalidInput(format!(
            "图片太大了：最大 {} MB",
            MAX_IMAGE_BYTES / (1024 * 1024)
        )));
    }
    let (format, size) = probe(bytes).ok_or_else(|| {
        AppError::InvalidInput("认不出这个图片：请选择 PNG、JPG、GIF、WebP 或 SVG".to_string())
    })?;
    Ok((format, size))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 一个合法的 1×1 PNG（透明点）：文件头是真实的 PNG 结构。
    const PNG_1X1: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    fn png_header(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = PNG_1X1[..33].to_vec();
        bytes[16..20].copy_from_slice(&width.to_be_bytes());
        bytes[20..24].copy_from_slice(&height.to_be_bytes());
        bytes
    }

    #[test]
    fn png_size_comes_from_ihdr() {
        let (format, size) = probe(&png_header(640, 480)).expect("PNG");
        assert_eq!(format.mime, "image/png");
        assert_eq!((size.width, size.height), (640, 480));
        // 真实的 1×1 文件也能认
        assert_eq!(
            probe(PNG_1X1).map(|(_, size)| size),
            Some(PixelSize {
                width: 1,
                height: 1
            })
        );
        // 签名对但 IHDR 不在：认不出
        let mut broken = png_header(10, 10);
        broken[12] = b'X';
        assert_eq!(probe(&broken), None);
        // 宽为 0 的文件头是坏的
        assert_eq!(probe(&png_header(0, 10)), None);
    }

    #[test]
    fn jpeg_size_skips_tables_to_the_frame_header() {
        // SOI → APP0（16 字节）→ DHT（4 字节的空壳）→ SOF0（高 120、宽 300）→ EOI
        let mut jpeg = vec![0xFF, 0xD8];
        jpeg.extend_from_slice(&[0xFF, 0xE0, 0x00, 0x10]);
        jpeg.extend_from_slice(&[0u8; 14]);
        jpeg.extend_from_slice(&[0xFF, 0xFF, 0xFF, 0xC4, 0x00, 0x04, 0x00, 0x00]);
        jpeg.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x78, 0x01, 0x2C, 0x03]);
        jpeg.extend_from_slice(&[0u8; 12]);
        jpeg.extend_from_slice(&[0xFF, 0xD9]);
        let (format, size) = probe(&jpeg).expect("JPEG");
        assert_eq!(format.mime, "image/jpeg");
        assert_eq!((size.width, size.height), (300, 120));
        // 只有表、没到帧头就进了扫描数据：认不出尺寸
        let mut headless = vec![0xFF, 0xD8, 0xFF, 0xC4, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xDA];
        headless.extend_from_slice(&[0u8; 8]);
        assert_eq!(probe(&headless), None);
    }

    #[test]
    fn gif_and_webp_sizes_come_from_their_headers() {
        let gif = b"GIF89a\x20\x03\x58\x02rest";
        let (format, size) = probe(gif).expect("GIF");
        assert_eq!(format.mime, "image/gif");
        assert_eq!((size.width, size.height), (800, 600));

        // 有损 WebP：RIFF 头 + 「VP8 」块（大小 100）+ 帧标记 + 起始码 + 宽 640、高 360
        let mut lossy = b"RIFF".to_vec();
        lossy.extend_from_slice(&1_000u32.to_le_bytes());
        lossy.extend_from_slice(b"WEBPVP8 ");
        lossy.extend_from_slice(&100u32.to_le_bytes());
        lossy.extend_from_slice(&[0x00, 0x00, 0x00, 0x9D, 0x01, 0x2A]);
        lossy.extend_from_slice(&640u16.to_le_bytes());
        lossy.extend_from_slice(&360u16.to_le_bytes());
        let (format, size) = probe(&lossy).expect("WebP");
        assert_eq!(format.mime, "image/webp");
        assert_eq!((size.width, size.height), (640, 360));

        // 扩展头（VP8X）：画布宽 − 1、高 − 1 各 3 字节
        let mut extended = b"RIFF".to_vec();
        extended.extend_from_slice(&1_000u32.to_le_bytes());
        extended.extend_from_slice(b"WEBPVP8X");
        extended.extend_from_slice(&10u32.to_le_bytes());
        extended.extend_from_slice(&[0x00, 0x00, 0x00, 0x00]);
        extended.extend_from_slice(&1023u32.to_le_bytes()[..3]);
        extended.extend_from_slice(&767u32.to_le_bytes()[..3]);
        extended.extend_from_slice(&[0u8; 8]);
        let (_, size) = probe(&extended).expect("VP8X");
        assert_eq!((size.width, size.height), (1024, 768));

        // 无损头（VP8L）：签名 + 14 位的宽 − 1、高 − 1
        let mut lossless = b"RIFF".to_vec();
        lossless.extend_from_slice(&1_000u32.to_le_bytes());
        lossless.extend_from_slice(b"WEBPVP8L");
        lossless.extend_from_slice(&50u32.to_le_bytes());
        lossless.push(0x2F);
        // 低 14 位是宽 − 1（30 − 1），接着 14 位是高 − 1（200 − 1）
        let bits = 29u32 | (199u32 << 14);
        lossless.extend_from_slice(&bits.to_le_bytes());
        let (_, size) = probe(&lossless).expect("VP8L");
        assert_eq!((size.width, size.height), (30, 200));
    }

    #[test]
    fn svg_is_recognised_after_prolog_and_sized_from_attributes_or_view_box() {
        let sized =
            br#"<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd">
            <!-- comment --><svg xmlns="http://www.w3.org/2000/svg" width="120" height='80px'/>"#;
        let (format, size) = probe(sized).expect("SVG");
        assert_eq!(format.mime, "image/svg+xml");
        assert_eq!((size.width, size.height), (120, 80));

        let by_box = br#"<svg viewBox="0 0 30.5 20"></svg>"#;
        assert_eq!(
            probe(by_box).map(|(_, size)| size),
            Some(PixelSize {
                width: 31,
                height: 20
            })
        );

        // 百分比的宽高不算数，退回 viewBox；一个有、一个没有时缺的那个用 viewBox 的
        let half = br#"<svg width="100%" viewBox="0 0 10 40" />"#;
        assert_eq!(
            probe(half).map(|(_, size)| size),
            Some(PixelSize {
                width: 10,
                height: 40
            })
        );

        // 什么尺寸都没有：100×100
        let bare = b"<svg></svg>";
        assert_eq!(
            probe(bare).map(|(_, size)| size),
            Some(PixelSize {
                width: 100,
                height: 100
            })
        );
        // pt 换算成像素（1pt = 4/3 px）
        let points = br#"<svg width="72pt" height="36pt"/>"#;
        assert_eq!(
            probe(points).map(|(_, size)| size),
            Some(PixelSize {
                width: 96,
                height: 48
            })
        );
        // 名字像 svg 的别的元素不算（大小写不敏感的 `<SVG` 算）
        assert!(!is_svg(b"<svgfoo/>"));
        assert!(is_svg(b"  <SVG xmlns='x'>"));
        // 属性名要整词匹配：`stroke-width` 不是 `width`
        let stroked = br#"<svg stroke-width="999" viewBox="0 0 4 5"></svg>"#;
        assert_eq!(
            probe(stroked).map(|(_, size)| size),
            Some(PixelSize {
                width: 4,
                height: 5
            })
        );
    }

    #[test]
    fn unknown_bytes_are_rejected() {
        assert_eq!(probe(b""), None);
        assert_eq!(probe(b"hello world, this is not an image"), None);
        assert!(image_bytes(b"").is_err());
        let err = image_bytes(b"not an image").expect_err("认不出");
        assert_eq!(err.code(), "invalid_input");
        assert!(err.to_string().contains("PNG"));
    }

    #[test]
    fn data_urls_round_trip_and_are_validated() {
        let url = to_data_url("image/png", PNG_1X1);
        assert!(url.starts_with("data:image/png;base64,"), "{url}");
        let (format, size, bytes) = parse_data_url(&url).expect("解析");
        assert_eq!(format.mime, "image/png");
        assert_eq!(size.width, 1);
        assert_eq!(bytes, PNG_1X1);

        // 声明的 MIME 与内容不符：以字节里的文件头为准
        let mislabeled = to_data_url("image/jpeg", PNG_1X1);
        let (format, ..) = parse_data_url(&mislabeled).expect("解析");
        assert_eq!(format.mime, "image/png");

        // 非 base64、不是 data URL、不是图片、坏 base64：都报输入错误
        for bad in [
            "data:image/png,<svg/>".to_string(),
            "https://example.com/a.png".to_string(),
            to_data_url("image/png", b"plain text"),
            "data:image/png;base64,!!!!".to_string(),
        ] {
            let err = parse_data_url(&bad).expect_err("应拒收：{bad}");
            assert_eq!(err.code(), "invalid_input", "{bad}");
        }
    }
}
