//! 图案 / 纹理填充的样式目录：给界面画样式网格的预览。只读、不碰引擎状态。
//!
//! 单元的画法只有一份（`engine::fill_tiles`）：文档里的填充（渲染项的 `pattern`）与这里的预览
//! 用的是同一组图形，界面上看到的缩略就是画到图形上的样子。

use crate::engine::dto::TileSummary;
use crate::engine::fill_tiles;
use crate::engine::model::FillKind;
use crate::error::AppResult;

/// 全部图案 / 纹理样式：先八个图案、后八个纹理，各按界面上的展示顺序。
pub fn handle_fill_tile_catalog() -> Vec<TileSummary> {
    [FillKind::Pattern, FillKind::Texture]
        .into_iter()
        .flat_map(fill_tiles::styles_of)
        .map(|&style| {
            let tile = fill_tiles::tile_of(style);
            TileSummary {
                kind: style.family(),
                style,
                width: tile.width,
                height: tile.height,
                shapes: tile.shapes,
            }
        })
        .collect()
}

#[tauri::command]
pub fn fill_tile_catalog() -> AppResult<Vec<TileSummary>> {
    Ok(handle_fill_tile_catalog())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{FillKind, TileStyle};

    #[test]
    fn catalog_lists_every_style_with_its_tile_and_family() {
        let catalog = handle_fill_tile_catalog();
        assert_eq!(catalog.len(), fill_tiles::TILE_STYLES.len());
        for (summary, &style) in catalog.iter().zip(fill_tiles::TILE_STYLES) {
            assert_eq!(summary.style, style);
            assert_eq!(summary.kind, style.family(), "{style:?}");
            let tile = fill_tiles::tile_of(style);
            assert_eq!((summary.width, summary.height), (tile.width, tile.height));
            assert_eq!(summary.shapes, tile.shapes, "{style:?}");
            assert!(!summary.shapes.is_empty());
        }
        // 先图案后纹理
        assert_eq!(catalog[0].style, TileStyle::Diagonal);
        assert_eq!(catalog[0].kind, FillKind::Pattern);
        assert_eq!(catalog[7].style, TileStyle::Brick);
        assert_eq!(catalog[8].style, TileStyle::Weave);
        assert_eq!(catalog[8].kind, FillKind::Texture);
        assert_eq!(catalog[15].style, TileStyle::Zigzag);
    }

    #[test]
    fn catalog_survives_json() {
        // 联调桥与桌面 IPC 都把它序列化后再送出去
        let json = serde_json::to_value(handle_fill_tile_catalog()).expect("serialize");
        let back: Vec<TileSummary> = serde_json::from_value(json).expect("deserialize");
        assert_eq!(back, handle_fill_tile_catalog());
    }
}
