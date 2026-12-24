//! mxGraph 在样式中通常省略 ;base64，也会用百分号编码内嵌 SVG。
use crate::engine::{file_format, image, model::new_id};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::{BTreeMap, HashMap};

#[derive(Default)]
pub(super) struct Assets(HashMap<Vec<u8>, String>);

impl Assets {
    pub fn resolve(&mut self, uri: &str) -> Option<(String, &'static str, image::PixelSize)> {
        let (header, payload) = uri.strip_prefix("data:image/")?.split_once(',')?;
        let bytes = if header == "svg+xml"
            && (payload.starts_with('<')
                || payload
                    .get(..3)
                    .is_some_and(|s| s.eq_ignore_ascii_case("%3c")))
        {
            percent_encoding::percent_decode_str(payload).collect()
        } else {
            STANDARD
                .decode(
                    payload
                        .bytes()
                        .filter(|b| !b.is_ascii_whitespace())
                        .collect::<Vec<_>>(),
                )
                .ok()?
        };
        let (format, size) = image::image_bytes(&bytes).ok()?;
        if u64::from(size.width) * u64::from(size.height) > 24_000_000 {
            return None;
        }
        if format.mime == "image/svg+xml" && !standalone_svg(&bytes) {
            return None;
        }
        if let Some(id) = self.0.get(&bytes) {
            return Some((id.clone(), format.mime, size));
        }
        if self.0.len() >= file_format::MAX_ASSETS {
            return None;
        }
        let id = new_id();
        self.0.insert(bytes, id.clone());
        Some((id, format.mime, size))
    }

    pub fn finish(self) -> BTreeMap<String, Vec<u8>> {
        self.0.into_iter().map(|(data, id)| (id, data)).collect()
    }
}

// 保留独立图标。脚本、外部引用和嵌套文档都走原来的占位路径。
fn standalone_svg(bytes: &[u8]) -> bool {
    let Some(doc) = std::str::from_utf8(bytes)
        .ok()
        .and_then(|s| super::parse(s).ok())
    else {
        return false;
    };
    if doc.root_element().tag_name().name() != "svg" {
        return false;
    }
    for node in doc.descendants() {
        if node.is_pi()
            || matches!(
                node.tag_name().name(),
                "script"
                    | "foreignObject"
                    | "image"
                    | "style"
                    | "animate"
                    | "set"
                    | "animateTransform"
                    | "animateMotion"
            )
        {
            return false;
        }
        for attr in node.attributes() {
            let value = attr.value().trim().to_ascii_lowercase();
            if attr.name().starts_with("on")
                || (attr.name() == "href" && !value.starts_with('#'))
                || value.contains("@import")
                || value
                    .split("url(")
                    .skip(1)
                    .any(|v| !v.trim_start().starts_with('#'))
            {
                return false;
            }
        }
    }
    true
}
