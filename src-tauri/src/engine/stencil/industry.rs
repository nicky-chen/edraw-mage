//! 随应用分发的工程符号包，和用户导入包共用几何与连接点解析。
//! 来源和许可见 public/industry-notice.txt。目录转换见 scripts/build-industry.mjs。
use super::{StencilLibrary, StencilPack, SymbolGroup};
use std::sync::OnceLock;

pub(super) fn library() -> &'static StencilLibrary {
    static EMBEDDED: OnceLock<StencilLibrary> = OnceLock::new();
    EMBEDDED.get_or_init(|| {
        let mut library = StencilLibrary::new();
        let packs: Vec<StencilPack> =
            serde_json::from_str(include_str!("../industry.json")).expect("内置工程符号");
        for pack in packs {
            library.register(pack).expect("工程符号包校验");
        }
        library
    })
}

pub(super) fn groups() -> &'static [SymbolGroup] {
    static GROUPS: OnceLock<Vec<SymbolGroup>> = OnceLock::new();
    GROUPS.get_or_init(|| library().groups())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::stencil;
    #[test]
    fn every_offline_symbol_has_renderable_paths_and_resolvable_ports() {
        let groups = groups();
        assert_eq!(groups.len(), 50);
        assert!(!stencil::reserved("industry_local"));
        assert!(stencil::reserved("industry_pid_valves"));
        let (mut count, mut declared, mut fallback) = (0, 0, 0);
        for group in groups {
            assert!(group.category.starts_with("pack/industry_"));
            for symbol in &group.symbols {
                let (def, ports) = stencil::lookup_with_ports(&symbol.id).unwrap();
                count += 1;
                declared += ports.len();
                fallback += usize::from(ports.is_empty());
                assert!(!symbol.path.is_empty());
                assert_eq!(
                    symbol.ports.as_ref().unwrap().len(),
                    if ports.is_empty() { 4 } else { ports.len() },
                    "{}",
                    symbol.id
                );
                for (w, h) in [(def.width, def.height), (67., 133.), (240., 28.)] {
                    let (path, details) = def.paths(w, h);
                    assert!(
                        !path.is_empty()
                            && [path, details]
                                .iter()
                                .all(|s| !s.contains("NaN") && !s.contains("inf"))
                    );
                    let points = def.port_points(&ports, w, h);
                    assert_eq!(points.len(), ports.len());
                    assert!(points
                        .iter()
                        .all(|p| p.point.x.is_finite() && p.point.y.is_finite()));
                }
            }
        }
        assert_eq!((count, declared, fallback), (1299, 3756, 298));
    }
}
