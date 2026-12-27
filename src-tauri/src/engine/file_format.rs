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
    let mut pages = HashMap::new();
    let mut shapes = HashMap::new();
    for page in &mut doc.pages {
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
        let copied = ops::clone_page_elements(page);
        shapes.insert(old_id, ops::cloned_ids(&page.elements, &copied));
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
}
