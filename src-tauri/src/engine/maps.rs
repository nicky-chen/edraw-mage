//! 离线制图符号。来源与重建步骤见 scripts/build-maps.py。按需装入，不加入常用图形面板。
use super::stencil::{PackAspect, StencilDef};
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock},
};

#[derive(Deserialize)]
struct Region {
    id: String,
    names: [String; 3],
    width: f64,
    height: f64,
}
#[derive(Deserialize)]
struct Paths {
    parent: Option<String>,
    #[serde(default)]
    outline: String,
    #[serde(default)]
    details: String,
}

fn catalog() -> &'static [Region] {
    static CACHE: OnceLock<Vec<Region>> = OnceLock::new();
    CACHE.get_or_init(|| {
        serde_json::from_str(include_str!("../../../src/lib/mapCatalog.json")).expect("map catalog")
    })
}

pub(super) fn region_name(key: &str, language: u8) -> Option<&'static str> {
    let region = catalog().iter().find(|r| r.id == key)?;
    Some(region.names.get(usize::from(language))?.as_str())
}

fn maps() -> &'static HashMap<String, Arc<StencilDef>> {
    static CACHE: OnceLock<HashMap<String, Arc<StencilDef>>> = OnceLock::new();
    CACHE.get_or_init(|| {
        let paths: HashMap<String, Paths> =
            serde_json::from_str(include_str!("maps.json")).expect("map paths");
        catalog()
            .iter()
            .map(|entry| {
                let p = &paths[&entry.id];
                let outline = &paths[p.parent.as_ref().unwrap_or(&entry.id)].outline;
                let def = StencilDef {
                    text_frame: None,
                    id: entry.id.clone(),
                    name: entry.names[0].clone(),
                    width: entry.width,
                    height: entry.height,
                    aspect: PackAspect::Fixed,
                    outline: outline.clone(),
                    details: p.details.clone(),
                    filled: true,
                };
                (entry.id.clone(), Arc::new(def))
            })
            .collect()
    })
}
pub fn lookup(key: &str) -> Option<Arc<StencilDef>> {
    maps().get(key).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::stencil;
    #[test]
    fn all_map_symbols_are_resolvable_and_valid() {
        let mut pack = stencil::my_library();
        assert_eq!(maps().len(), 708);
        for (id, item) in maps() {
            let key = format!("natural_earth/{id}");
            let (resolved, ports) = stencil::lookup_with_ports(&key).unwrap();
            assert!(Arc::ptr_eq(item, &resolved));
            assert!(ports.is_empty());
            assert_eq!(id.starts_with("city_"), !item.details.is_empty());
            pack.stencils.push((**item).clone());
        }
        pack.validate().unwrap();
    }
}
