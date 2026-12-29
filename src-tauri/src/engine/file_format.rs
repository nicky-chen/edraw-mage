//! .emage 只在内存读写固定目录的 ZIP 条目，绝不将归档中的文件名直接用于文件系统。
use super::{
    image, layers,
    model::{new_id, Document, Element},
    ops,
    slideshow::Slideshow,
};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    io::{Cursor, Read, Write},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

pub const LIMIT: usize = 50 * 1024 * 1024;
pub(super) const MAX_ASSETS: usize = 2048;
#[derive(Serialize, Deserialize)]
struct Manifest {
    version: u32,
    #[serde(default)]
    assets: Vec<String>,
    #[serde(default)]
    symbols: Vec<String>,
}
pub struct Project {
    pub doc: Document,
    pub shows: Vec<Slideshow>,
    pub assets: BTreeMap<String, Vec<u8>>,
}
fn bad() -> AppError {
    AppError::InvalidInput("工程文件无效、版本不支持或超过 50 MB".into())
}

// ---------------------------------------------------------------------------
// 导出物里内嵌的源数据
// ---------------------------------------------------------------------------

/// SVG 的 `<metadata>` 与 PNG 的 `tEXt` 块共用的标识，两边都写它、打开时按它找。
pub const EMBED_ID: &str = "edraw-mage";
/// 内嵌的工程超过这个大小就不嵌：导出文件不该因此多出几十 MB。
pub const EMBED_LIMIT: usize = 20 * 1024 * 1024;

/// 把工程字节（.emage）以 base64 写进 SVG 根元素的开头。根元素找不到或是自闭合的原样返回。
pub fn embed_in_svg(svg: &str, project: &[u8]) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let Some(open) = svg.find("<svg") else {
        return svg.to_string();
    };
    let Some(end) = svg[open..].find('>').map(|at| open + at + 1) else {
        return svg.to_string();
    };
    if svg[..end].ends_with("/>") {
        return svg.to_string();
    }
    format!(
        "{}<metadata id=\"{EMBED_ID}\" encoding=\"base64\">{}</metadata>{}",
        &svg[..end],
        STANDARD.encode(project),
        &svg[end..]
    )
}

/// 取出导出物里内嵌的工程字节：SVG 的 `<metadata id="edraw-mage">`，或 PNG 的 `tEXt` 块（关键字同名）。
/// 不是图片、或里面没嵌就回 `None`；嵌了但解不出 base64 也回 `None`，由调用方按普通文件处理。
pub fn embedded_in(bytes: &[u8]) -> Option<Vec<u8>> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let (format, _) = image::probe(bytes)?;
    let text = if format.mime == "image/png" {
        png_text(bytes, EMBED_ID)?
    } else if format.mime == "image/svg+xml" {
        svg_metadata(bytes)?
    } else {
        return None;
    };
    STANDARD.decode(text.trim()).ok()
}

/// 是一张图片（PNG / JPEG / GIF / WebP / SVG）。「打开」碰到这种文件会说明里面没有可还原的文档，
/// 而不是报「工程文件无效」。
pub fn looks_like_image(bytes: &[u8]) -> bool {
    image::probe(bytes).is_some()
}

/// PNG 里关键字为 `keyword` 的第一个 `tEXt` 块的文字。只认不压缩的 `tEXt`（我们只写这一种）。
fn png_text(bytes: &[u8], keyword: &str) -> Option<String> {
    let mut at = 8;
    while let Some(header) = bytes.get(at..at + 8) {
        let len = u32::from_be_bytes(header[..4].try_into().ok()?) as usize;
        let kind = &header[4..];
        let data = bytes.get(at + 8..at + 8 + len)?;
        if kind == b"tEXt" {
            // 没有分隔符的畸形块跳过它，后面合法的块照样读（与前端 pngReadText 一致）
            if let Some(sep) = data.iter().position(|&byte| byte == 0) {
                if &data[..sep] == keyword.as_bytes() {
                    return Some(String::from_utf8_lossy(&data[sep + 1..]).into_owned());
                }
            }
        }
        if kind == b"IEND" {
            return None;
        }
        at += 8 + len + 4;
    }
    None
}

/// SVG 里 `<metadata id="edraw-mage">…</metadata>` 的内容。属性顺序、单双引号都认。
fn svg_metadata(bytes: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(bytes).ok()?;
    let mut rest = text;
    loop {
        let start = rest.find("<metadata")?;
        let tag = &rest[start..];
        let open_end = tag.find('>')? + 1;
        let marked = [format!("id=\"{EMBED_ID}\""), format!("id='{EMBED_ID}'")]
            .iter()
            .any(|needle| tag[..open_end].contains(needle));
        if marked {
            let body = &tag[open_end..];
            let end = body.find("</metadata>")?;
            return Some(body[..end].to_string());
        }
        rest = &tag[open_end..];
    }
}

pub fn references(doc: &Document) -> BTreeSet<String> {
    let mut ids = image_ids(doc);
    ids.extend(attachments(doc).map(|f| f.asset_id.clone()));
    ids
}
fn attachments(doc: &Document) -> impl Iterator<Item = &super::attachment::Attachment> {
    doc.pages
        .iter()
        .flat_map(|p| &p.elements)
        .flat_map(|e| e.base().attachments.iter().flatten())
}
fn image_ids(doc: &Document) -> BTreeSet<String> {
    let mut ids = BTreeSet::new();
    for page in &doc.pages {
        if let Some(bg) = &page.background_image {
            ids.insert(bg.asset_id.clone());
        }
        for e in &page.elements {
            if let Some(pic) = e.fill_image() {
                ids.insert(pic.asset_id.clone());
            }
            if let Some(note) = &e.base().note_content {
                ids.extend(note.pictures.iter().map(|picture| picture.asset_id.clone()));
            }
            if let Element::Shape(card) = e {
                if let Some(photo) = &card.photo {
                    ids.insert(photo.asset_id.clone());
                }
            }
            if let Element::Image(i) = e {
                ids.insert(i.asset_id.clone());
            }
        }
    }
    ids
}
pub fn symbols(doc: &Document) -> BTreeSet<String> {
    doc.pages
        .iter()
        .flat_map(|p| p.elements.iter())
        .filter_map(|e| {
            if let Element::Shape(s) = e {
                s.stencil.clone()
            } else {
                None
            }
        })
        .collect()
}
pub(super) fn validate(doc: &Document) -> AppResult<()> {
    let mut pages = HashSet::new();
    let mut total = 0;
    if doc.pages.len() > 500 || doc.active_page >= doc.pages.len() {
        return Err(bad());
    }
    for p in &doc.pages {
        total += p.elements.len();
        let dim = |n: f64| n > 0.0 && n <= 1_000_000.;
        if total > 100000
            || p.id.is_empty()
            || !pages.insert(&p.id)
            || !dim(p.size.width)
            || !dim(p.size.height)
        {
            return Err(bad());
        }
        if p.background_image
            .as_ref()
            .is_some_and(|bg| !dim(bg.width) || !dim(bg.height))
        {
            return Err(bad());
        }
        let mut ids = HashSet::new();
        for e in &p.elements {
            let b = e.base();
            if let Some(fields) = &b.properties {
                super::shape_data::validate(fields)?;
            }
            if let Some(files) = &b.attachments {
                super::attachment::validate(files)?;
            }
            if e.fill_image().is_some_and(|pic| !pic.valid_dimensions()) {
                return Err(bad());
            }
            if b.id.is_empty()
                || !ids.insert(&b.id)
                || [b.x, b.y, b.width, b.height, b.rotation]
                    .iter()
                    .any(|v| v.abs() > 1_000_000.)
            {
                return Err(bad());
            }
        }
        let mut layers = HashSet::new();
        if p.layers
            .iter()
            .any(|l| l.id.is_empty() || !layers.insert(&l.id))
        {
            return Err(bad());
        }
    }
    Ok(())
}
impl Project {
    pub fn attachment_ids(&self) -> AppResult<BTreeSet<String>> {
        let images = image_ids(&self.doc);
        let mut files = BTreeSet::new();
        for file in attachments(&self.doc) {
            if images.contains(&file.asset_id)
                || self.assets.get(&file.asset_id).map(Vec::len) != Some(file.size as usize)
            {
                return Err(bad());
            }
            files.insert(file.asset_id.clone());
        }
        Ok(files)
    }
    pub fn encode(&self) -> AppResult<Vec<u8>> {
        validate(&self.doc)?;
        self.attachment_ids()?;
        let ids = references(&self.doc);
        if self.assets.len() > MAX_ASSETS || self.assets.keys().ne(ids.iter()) {
            return Err(bad());
        }
        let manifest = Manifest {
            version: 1,
            assets: ids.into_iter().collect(),
            symbols: symbols(&self.doc).into_iter().collect(),
        };
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let mut remaining = LIMIT;
        let mut add = |name: &str, data: &[u8]| -> AppResult<()> {
            remaining = remaining.checked_sub(data.len()).ok_or_else(bad)?;
            zip.start_file(name, SimpleFileOptions::default())
                .map_err(|_| bad())?;
            zip.write_all(data).map_err(|_| bad())
        };
        add("manifest.json", &serde_json::to_vec(&manifest)?)?;
        add("document.json", &serde_json::to_vec(&self.doc)?)?;
        add("slideshows.json", &serde_json::to_vec(&self.shows)?)?;
        for (i, data) in self.assets.values().enumerate() {
            add(&format!("assets/{i}"), data)?;
        }
        let bytes = zip.finish().map_err(|_| bad())?.into_inner();
        if bytes.len() > LIMIT {
            return Err(bad());
        }
        Ok(bytes)
    }
    pub fn decode(bytes: &[u8]) -> AppResult<Self> {
        if bytes.len() > LIMIT {
            return Err(bad());
        }
        let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| bad())?;
        if archive.len() > MAX_ASSETS + 3 {
            return Err(bad());
        }
        let mut remaining = LIMIT;
        let mut files = HashMap::new();
        for i in 0..archive.len() {
            let entry = archive.by_index(i).map_err(|_| bad())?;
            let name = entry.name().to_owned();
            let asset = name
                .strip_prefix("assets/")
                .is_some_and(|id| id.parse::<usize>().is_ok());
            if !matches!(
                name.as_str(),
                "manifest.json" | "document.json" | "slideshows.json"
            ) && !asset
            {
                return Err(bad());
            }
            let max = if asset {
                remaining.min(image::MAX_IMAGE_BYTES)
            } else {
                remaining
            };
            if entry.size() > max as u64 {
                return Err(bad());
            }
            let mut data = Vec::new();
            entry
                .take(max as u64 + 1)
                .read_to_end(&mut data)
                .map_err(|_| bad())?;
            if data.len() > max {
                return Err(bad());
            }
            remaining -= data.len();
            if files.insert(name, data).is_some() {
                return Err(bad());
            }
        }
        let manifest: Manifest =
            serde_json::from_slice(&files.remove("manifest.json").ok_or_else(bad)?)?;
        if manifest.version != 1 || manifest.assets.len() > MAX_ASSETS {
            return Err(bad());
        }
        let doc: Document =
            serde_json::from_slice(&files.remove("document.json").ok_or_else(bad)?)?;
        validate(&doc)?;
        let shows = files
            .remove("slideshows.json")
            .map(|d| serde_json::from_slice::<Vec<Slideshow>>(&d))
            .transpose()?
            .unwrap_or_default();
        let mut assets = BTreeMap::new();
        for (i, id) in manifest.assets.into_iter().enumerate() {
            let data = files.remove(&format!("assets/{i}")).ok_or_else(bad)?;

            if assets.insert(id, data).is_some() {
                return Err(bad());
            }
        }
        if !files.is_empty() || assets.keys().ne(references(&doc).iter()) {
            return Err(bad());
        }
        let project = Self { doc, shows, assets };
        let files = project.attachment_ids()?;
        for (id, bytes) in &project.assets {
            if !files.contains(id) {
                image::image_bytes(bytes)?;
            }
        }
        Ok(project)
    }
    /// 导入永远新建副本。层、组、端点、图片和自定义放映引用随之迁移。
    pub fn remap(&mut self, resources: &HashMap<String, String>) -> AppResult<()> {
        for page in &mut self.doc.pages {
            for element in &mut page.elements {
                for file in super::protection::base_mut(element)
                    .attachments
                    .iter_mut()
                    .flatten()
                {
                    file.asset_id = resources.get(&file.asset_id).ok_or_else(bad)?.clone();
                }
                if let Some(note) = &mut super::protection::base_mut(element).note_content {
                    for picture in &mut note.pictures {
                        picture.asset_id =
                            resources.get(&picture.asset_id).ok_or_else(bad)?.clone();
                    }
                }
                let fill = match element {
                    Element::Shape(s) => Some(&mut s.style.fill),
                    Element::Text(t) => Some(&mut t.style.fill),
                    _ => None,
                };
                if let Some(pic) = fill.and_then(|f| f.image.as_mut()) {
                    let (_, size) =
                        image::image_bytes(self.assets.get(&pic.asset_id).ok_or_else(bad)?)?;
                    pic.width = f64::from(size.width) * 0.75;
                    pic.height = f64::from(size.height) * 0.75;
                    pic.asset_id = resources.get(&pic.asset_id).ok_or_else(bad)?.clone();
                }
                if let Element::Shape(card) = element {
                    if let Some(photo) = &mut card.photo {
                        let (_, size) =
                            image::image_bytes(self.assets.get(&photo.asset_id).ok_or_else(bad)?)?;
                        photo.width = size.width;
                        photo.height = size.height;
                        photo.asset_id = resources.get(&photo.asset_id).ok_or_else(bad)?.clone();
                    }
                }
                if let Element::Image(i) = element {
                    let (format, size) =
                        image::image_bytes(self.assets.get(&i.asset_id).ok_or_else(bad)?)?;
                    i.mime = format.mime.to_string();
                    i.pixel_width = size.width;
                    i.pixel_height = size.height;
                    i.asset_id = resources.get(&i.asset_id).ok_or_else(bad)?.clone();
                }
            }
            if let Some(bg) = &mut page.background_image {
                bg.asset_id = resources.get(&bg.asset_id).ok_or_else(bad)?.clone();
            }
        }
        reidentify(&mut self.doc, &mut self.shows);
        Ok(())
    }
}

/// 复制文档时重编对象、图层、页面和放映标识。库内副本可直接沿用资源引用。
pub fn reidentify(doc: &mut Document, shows: &mut [Slideshow]) {
    doc.id = new_id();
    // 分节列表换新标识；页面上的 section_id 跟着改，引用了已经不存在的分节就清掉
    let mut section_ids = HashMap::new();
    for section in &mut doc.sections {
        let id = new_id();
        section_ids.insert(std::mem::replace(&mut section.id, id.clone()), id);
    }
    let mut pages = HashMap::new();
    let mut shapes = HashMap::new();
    for page in &mut doc.pages {
        page.section_id = page
            .section_id
            .as_ref()
            .and_then(|old| section_ids.get(old).cloned());
        let id = new_id();
        let old_id = std::mem::replace(&mut page.id, id.clone());
        pages.insert(old_id.clone(), id);
        let mut mapping = HashMap::new();
        for layer in &mut page.layers {
            let id = new_id();
            mapping.insert(std::mem::replace(&mut layer.id, id.clone()), id);
        }
        page.active_layer = page
            .active_layer
            .as_ref()
            .and_then(|key| mapping.get(key))
            .cloned();
        let (copied, groups) = ops::clone_page_elements_mapped(page);
        let shape_map = ops::cloned_ids(&page.elements, &copied);
        shapes.insert(old_id.clone(), shape_map.clone());
        page.elements = copied;
        for element in &mut page.elements {
            let layer = element
                .base()
                .layer_id
                .as_ref()
                .and_then(|key| mapping.get(key))
                .cloned();
            layers::set_layer(element, layer);
        }
        ops::remap_page_ids(page, Some(&shape_map), Some(&groups), Some(&mapping));
        layers::normalize(page);
    }
    for page in &mut doc.pages {
        ops::remap_links(page, &pages, &shapes);
    }
    for show in shows {
        show.id = new_id();
        if let Some(regions) = &mut show.regions {
            *regions = show
                .pages
                .iter()
                .enumerate()
                .filter(|(_, id)| pages.contains_key(*id))
                .map(|(i, _)| regions.get(i).copied().flatten())
                .collect();
        }
        show.pages = show
            .pages
            .iter()
            .filter_map(|p| pages.get(p).cloned())
            .collect();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::PageSize;
    #[test]
    fn project_round_trip() {
        let doc = Document::new(
            "test",
            PageSize {
                width: 842.,
                height: 595.,
            },
        );
        let page = doc.pages[0].id.clone();
        let project = Project {
            doc,
            assets: BTreeMap::new(),
            shows: vec![Slideshow {
                regions: None,
                id: new_id(),
                name: "A".into(),
                pages: vec![page.clone(), page],
            }],
        };
        let bytes = project.encode().unwrap();
        let mut opened = Project::decode(&bytes).unwrap();
        assert_eq!(opened.doc, project.doc);
        opened.remap(&HashMap::new()).unwrap();
        assert_ne!(opened.doc.id, project.doc.id);
        assert_eq!(
            opened.shows[0].pages,
            vec![opened.doc.pages[0].id.clone(); 2]
        );
        assert!(Project::decode(&bytes[..bytes.len() / 2]).is_err());
        assert!(Project::decode(b"bad").is_err());
    }

    fn sample() -> Project {
        Project {
            doc: Document::new("内嵌", PageSize::A4_LANDSCAPE),
            assets: BTreeMap::new(),
            shows: vec![],
        }
    }

    #[test]
    fn embedded_source_round_trips_through_svg() {
        use base64::Engine as _;
        let project = sample();
        let bytes = project.encode().unwrap();
        for svg in [
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect/></svg>"#,
            r#"<?xml version="1.0"?><svg viewBox="0 0 1 1"></svg>"#,
        ] {
            let embedded = embed_in_svg(svg, &bytes);
            assert!(embedded.starts_with(&svg[..svg.find('>').unwrap() + 1]));
            assert!(embedded.contains(r#"<metadata id="edraw-mage" encoding="base64">"#));
            assert!(embedded.ends_with("</svg>"));
            assert_eq!(embedded_in(embedded.as_bytes()).unwrap(), bytes);
            assert_eq!(
                Project::decode(&embedded_in(embedded.as_bytes()).unwrap())
                    .unwrap()
                    .doc,
                project.doc
            );
        }
        // 前端重新序列化后属性顺序变了、引号换了，照样认；别的 metadata 不碰
        let reordered = format!(
            r#"<svg><metadata class="x" id='edraw-mage'>{}</metadata><metadata id="other">x</metadata></svg>"#,
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        );
        assert_eq!(embedded_in(reordered.as_bytes()).unwrap(), bytes);
        // 自闭合的根、没有根、坏 base64：嵌不进去或取不出来，都不崩
        let self_closed = "<svg xmlns=\"x\"/>";
        assert_eq!(embed_in_svg(self_closed, &bytes), self_closed);
        assert_eq!(embed_in_svg("not svg", &bytes), "not svg");
        assert!(
            embedded_in(b"<svg><metadata id=\"edraw-mage\">not base64!</metadata></svg>").is_none()
        );
        assert!(embedded_in(b"<svg><rect/></svg>").is_none());
        assert!(
            embedded_in(b"PK\x03\x04zip").is_none(),
            "工程文件不是图片，不走内嵌检测"
        );
    }

    #[test]
    fn embedded_source_is_read_from_png_text_chunks() {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        fn crc32(data: &[u8]) -> u32 {
            let mut crc = 0xffff_ffffu32;
            for &byte in data {
                crc ^= u32::from(byte);
                for _ in 0..8 {
                    crc = (crc >> 1) ^ (0xedb8_8320 & (crc & 1).wrapping_neg());
                }
            }
            !crc
        }
        fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
            let mut bytes = Vec::new();
            bytes.extend_from_slice(&(data.len() as u32).to_be_bytes());
            bytes.extend_from_slice(kind);
            bytes.extend_from_slice(data);
            let mut crc = Vec::new();
            crc.extend_from_slice(kind);
            crc.extend_from_slice(data);
            bytes.extend_from_slice(&crc32(&crc).to_be_bytes());
            bytes
        }
        let png = |texts: &[(&[u8], &[u8])]| -> Vec<u8> {
            let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
            // 1×1 的 IHDR：认文件头时要读得出正的宽高
            bytes.extend(chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));
            for (keyword, text) in texts {
                let mut data = keyword.to_vec();
                data.push(0);
                data.extend_from_slice(text);
                bytes.extend(chunk(b"tEXt", &data));
            }
            bytes.extend(chunk(b"IEND", &[]));
            bytes
        };
        let project = sample();
        let bytes = project.encode().unwrap();
        let encoded = STANDARD.encode(&bytes);
        let file = png(&[
            (b"Software", b"edraw-mage"),
            (b"edraw-mage", encoded.as_bytes()),
        ]);
        assert_eq!(embedded_in(&file).unwrap(), bytes);
        assert!(embedded_in(&png(&[(b"other", encoded.as_bytes())])).is_none());
        assert!(embedded_in(&png(&[])).is_none());
        assert!(
            embedded_in(&file[..file.len() - 20]).is_none(),
            "半截文件读不出"
        );
        assert!(looks_like_image(&file));
        assert!(looks_like_image(b"<svg xmlns=\"x\"/>"));
        assert!(!looks_like_image(&bytes));
    }
}
