//! 离线导入 mxGraph。输入只读，整份解析通过后才交给工程导入事务。
mod constraints;
mod embedded;
mod graph;
mod symbols;
#[cfg(test)]
mod tests;
use super::{
    file_format::{self, Project},
    model::{Document, PageSize},
};
use crate::error::{AppError, AppResult};
use base64::{engine::general_purpose::STANDARD, Engine};
use roxmltree::{Node, ParsingOptions};
use std::collections::BTreeSet;

const MAX_XML: usize = 16 * 1024 * 1024;
const MAX_PAGES: usize = 100;

fn invalid() -> AppError {
    AppError::InvalidInput("draw.io 文件格式无效或包含不支持的页面".into())
}
fn too_large() -> AppError {
    AppError::InvalidInput("draw.io 超过导入上限（100 页、每页 5000 个单元、展开后 16 MB）".into())
}
pub fn is_xml(bytes: &[u8]) -> bool {
    bytes
        .strip_prefix(&[0xef, 0xbb, 0xbf])
        .unwrap_or(bytes)
        .trim_ascii_start()
        .starts_with(b"<")
}
fn parse(xml: &str) -> AppResult<roxmltree::Document<'_>> {
    let options = ParsingOptions {
        nodes_limit: 300_000,
        allow_dtd: false,
        ..Default::default()
    };
    roxmltree::Document::parse_with_options(xml, options).map_err(|_| invalid())
}

fn expand(data: &str, remaining: usize) -> AppResult<String> {
    let data = data.trim();
    if data.starts_with('<') {
        if data.len() > remaining {
            return Err(too_large());
        }
        return Ok(data.into());
    }
    // Graph.compress 先 encodeURIComponent，再做裸 DEFLATE，最后 Base64。
    let encoded: Vec<_> = data.bytes().filter(|c| !c.is_ascii_whitespace()).collect();
    let compressed = STANDARD.decode(encoded).map_err(|_| invalid())?;
    let inflated = miniz_oxide::inflate::decompress_to_vec_with_limit(&compressed, remaining)
        .map_err(|e| {
            if e.output.len() >= remaining {
                too_large()
            } else {
                invalid()
            }
        })?;
    percent_encoding::percent_decode(&inflated)
        .decode_utf8()
        .map(|s| s.into_owned())
        .map_err(|_| invalid())
}

fn model(node: Node<'_, '_>) -> bool {
    node.has_tag_name("mxGraphModel")
}

pub fn decode(bytes: &[u8]) -> AppResult<(Project, Vec<String>)> {
    if bytes.len() > MAX_XML {
        return Err(too_large());
    }
    let source = std::str::from_utf8(bytes)
        .map_err(|_| invalid())?
        .trim_start_matches('\u{feff}')
        .trim();
    let xml = parse(source)?;
    let root = xml.root_element();
    let pages = if root.has_tag_name("mxfile") {
        root.children()
            .filter(|n| n.has_tag_name("diagram"))
            .collect::<Vec<_>>()
    } else if model(root) || root.has_tag_name("diagram") {
        vec![root]
    } else {
        return Err(invalid());
    };
    if pages.is_empty() {
        return Err(invalid());
    }
    if pages.len() > MAX_PAGES {
        return Err(too_large());
    }
    let mut doc = Document::new("draw.io", PageSize::A4_LANDSCAPE);
    doc.pages.clear();
    let mut warnings = BTreeSet::new();
    let mut assets = embedded::Assets::default();
    let mut remaining = MAX_XML;
    for (i, page) in pages.into_iter().enumerate() {
        let name = page
            .attribute("name")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(100).collect())
            .unwrap_or_else(|| format!("Page-{}", i + 1));
        let body;
        let unpacked;
        let graph = if model(page) {
            page
        } else if let Some(node) = page.children().find(|n| model(*n)) {
            node
        } else {
            body = expand(page.text().ok_or_else(invalid)?, remaining)?;
            unpacked = parse(&body)?;
            unpacked.root_element()
        };
        if !model(graph) {
            return Err(invalid());
        }
        remaining = remaining
            .checked_sub(graph.range().len())
            .ok_or_else(too_large)?;
        doc.pages
            .push(graph::read(graph, name, &mut warnings, &mut assets)?);
    }
    doc.title = format!("{} · draw.io", doc.pages[0].name);
    file_format::validate(&doc)?;
    Ok((
        Project {
            doc,
            assets: assets.finish(),
            shows: vec![],
        },
        warnings.into_iter().collect(),
    ))
}
