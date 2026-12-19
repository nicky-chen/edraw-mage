//! 生产字体度量：用 ttf-parser 直接读系统字体文件的度量（水平步进），不做字形栅格化。
//!
//! 字体发现：扫描系统字体目录，按 family 名（忽略大小写）索引到「文件 + collection
//! 序号」；请求的 family 找不到时走回退链（模型默认的微软雅黑在非 Windows 机器上不存在）。
//! 索引在首个度量请求时建立、只建一次；「找不到」的 family 也会被记住，不会反复重扫。
//! 完全没有可用字体时退化为估算度量（半角 0.5 em、全角 1 em），排版不会崩。

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;

use super::TextMeasurer;
use crate::engine::model::TextStyle;

/// 请求的 family 不存在时的回退链（顺序即优先级）。
const FAMILY_FALLBACKS: &[&str] = &[
    "PingFang SC",
    "PingFang TC",
    "Hiragino Sans GB",
    "Arial Unicode MS",
    "Helvetica Neue",
    "Arial",
];

/// 扫描的字体目录（macOS）。
fn default_font_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/System/Library/Fonts/Supplemental"),
        PathBuf::from("/System/Library/Fonts"),
        PathBuf::from("/Library/Fonts"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        dirs.push(PathBuf::from(home).join("Library/Fonts"));
    }
    dirs
}

/// 索引到的一个字体：文件路径 + 在 collection 里的序号（普通字体为 0）。
#[derive(Debug, Clone)]
struct IndexedFont {
    family: String,
    path: PathBuf,
    collection_index: u32,
}

/// 已加载的字体文件（含度量所需的兜底值）。`data` 为空表示「这个 family 找不到」。
#[derive(Debug, Clone, Default)]
struct LoadedFont {
    data: Vec<u8>,
    collection_index: u32,
    /// 字符查不到字形时用的步进（空格的字宽，再兜底半个 em）。
    fallback_advance: u16,
}

/// 系统字体度量。构造便宜（不扫盘）；首个度量请求才建索引、读文件。
#[derive(Debug, Default)]
pub struct SystemFonts {
    dirs: Vec<PathBuf>,
    /// family（小写）→ 候选列表；None 表示还没扫过。
    index: RefCell<Option<HashMap<String, Vec<IndexedFont>>>>,
    /// 请求名（小写）→ 已加载的字体；含「找不到」的哨兵。
    loaded: RefCell<HashMap<String, LoadedFont>>,
}

impl SystemFonts {
    pub fn new() -> Self {
        Self {
            dirs: default_font_dirs(),
            index: RefCell::new(None),
            loaded: RefCell::new(HashMap::new()),
        }
    }

    /// 指定扫描目录（测试注入用）。
    pub fn with_dirs(dirs: Vec<PathBuf>) -> Self {
        Self {
            dirs,
            index: RefCell::new(None),
            loaded: RefCell::new(HashMap::new()),
        }
    }

    /// 解析请求名对应的字体文件（精确匹配 → 回退链 → 部分匹配）。
    fn resolve(&self, requested: &str) -> Option<IndexedFont> {
        if self.index.borrow().is_none() {
            let scanned = scan_fonts(&self.dirs);
            *self.index.borrow_mut() = Some(scanned);
        }
        let guard = self.index.borrow();
        let index = guard.as_ref().expect("上面刚建好");
        let want = requested.to_lowercase();

        if let Some(hit) = index.get(&want).and_then(|list| list.first()) {
            return Some(hit.clone());
        }
        for fallback in FAMILY_FALLBACKS {
            if let Some(hit) = index
                .get(&fallback.to_lowercase())
                .and_then(|list| list.first())
            {
                return Some(hit.clone());
            }
        }
        index
            .values()
            .flatten()
            .find(|font| font.family().contains(&want) || want.contains(font.family()))
            .cloned()
    }

    /// 系统里可用的字体族名（去重，不区分大小写排序）。
    pub fn families(&self) -> Vec<String> {
        if self.index.borrow().is_none() {
            let scanned = scan_fonts(&self.dirs);
            *self.index.borrow_mut() = Some(scanned);
        }
        let guard = self.index.borrow();
        let index = guard.as_ref().expect("上面刚建好");
        let mut names: Vec<String> = index
            .values()
            .filter_map(|list| list.first().map(|font| font.family.clone()))
            // 系统私有的隐藏字体族以「.」开头（回退字形表之类），不该出现在字体列表里
            .filter(|name| is_user_facing_family(name))
            .collect();
        names.sort_by_key(|name| name.to_lowercase());
        names.dedup_by(|a, b| a.to_lowercase() == b.to_lowercase());
        names
    }

    fn metrics_for(&self, requested: &str) -> LoadedFont {
        let key = requested.to_lowercase();
        if let Some(hit) = self.loaded.borrow().get(&key) {
            return hit.clone();
        }
        let loaded = self
            .resolve(requested)
            .and_then(|indexed| load_font(&indexed))
            .unwrap_or_default();
        self.loaded.borrow_mut().insert(key, loaded.clone());
        loaded
    }
}

impl TextMeasurer for SystemFonts {
    fn measure(&self, font: &TextStyle, text: &str) -> f64 {
        let metrics = self.metrics_for(&font.font_family);
        let Some(face) = parse_face(&metrics) else {
            return estimate(font, text);
        };
        let units_per_em = face.units_per_em().max(1) as f64;
        let mut units = 0.0;
        for c in text.chars() {
            units += face
                .glyph_index(c)
                .and_then(|glyph| face.glyph_hor_advance(glyph))
                .unwrap_or(metrics.fallback_advance) as f64;
        }
        let width = units / units_per_em * font.font_size;
        // 没做粗体字重匹配：按经验加宽一点，避免粗体换行过松
        if font.bold {
            width * 1.06
        } else {
            width
        }
    }
}

impl IndexedFont {
    /// 该字体登记的 family（小写）。
    fn family(&self) -> &str {
        &self.family
    }
}

/// 无字体可用时的估算：半角 0.5 em、全角 1 em（与测试假度量同一规则）。
fn estimate(font: &TextStyle, text: &str) -> f64 {
    let units: f64 = text
        .chars()
        .map(|c| if c.is_ascii() { 0.5 } else { 1.0 })
        .sum();
    units * font.font_size
}

fn parse_face(metrics: &LoadedFont) -> Option<ttf_parser::Face<'_>> {
    if metrics.data.is_empty() {
        return None;
    }
    ttf_parser::Face::parse(&metrics.data, metrics.collection_index).ok()
}

/// 读取并解析一个字体文件，取度量所需的兜底步进。
fn load_font(indexed: &IndexedFont) -> Option<LoadedFont> {
    let data = std::fs::read(&indexed.path).ok()?;
    let face = ttf_parser::Face::parse(&data, indexed.collection_index).ok()?;
    let upem = face.units_per_em();
    let fallback_advance = face
        .glyph_index(' ')
        .and_then(|glyph| face.glyph_hor_advance(glyph))
        .unwrap_or(upem / 2);
    Some(LoadedFont {
        data,
        collection_index: indexed.collection_index,
        fallback_advance,
    })
}

/// 扫描目录建索引：family（小写）→ 候选字体列表。读不了的文件直接跳过。
fn scan_fonts(dirs: &[PathBuf]) -> HashMap<String, Vec<IndexedFont>> {
    let mut index: HashMap<String, Vec<IndexedFont>> = HashMap::new();
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let is_font = matches!(
                path.extension().and_then(|ext| ext.to_str()),
                Some("ttf" | "otf" | "ttc" | "otc")
            );
            if !is_font {
                continue;
            }
            let Ok(data) = std::fs::read(&path) else {
                continue;
            };
            let face_count = ttf_parser::fonts_in_collection(&data).unwrap_or(1);
            for collection_index in 0..face_count {
                let Ok(face) = ttf_parser::Face::parse(&data, collection_index) else {
                    continue;
                };
                if let Some(family) = family_name(&face) {
                    index.entry(family.clone()).or_default().push(IndexedFont {
                        family,
                        path: path.clone(),
                        collection_index,
                    });
                }
            }
        }
    }
    index
}

/// 取字体的 family 名（小写）。取第一条能解析的记录——macOS 字体的首条
/// 通常是英文的 Unicode 记录；本地化名称兜不住时靠回退链与部分匹配。
fn family_name(face: &ttf_parser::Face) -> Option<String> {
    for name in face.names() {
        if name.name_id != 1 {
            continue;
        }
        if let Some(text) = name.to_string() {
            return Some(text.trim().to_lowercase());
        }
    }
    None
}

/// 字体族是否该出现在字体列表里：系统私有的隐藏字体族以「.」开头（回退字形表之类），不列。
fn is_user_facing_family(name: &str) -> bool {
    !name.starts_with('.')
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::text::{layout_text, SystemFonts as ReexportedSystemFonts};

    fn font(family: &str, size: f64) -> TextStyle {
        TextStyle {
            font_family: family.to_string(),
            font_size: size,
            ..TextStyle::default()
        }
    }

    /// 本机不是 macOS 时跳过（没有系统字体目录可扫）。
    fn macos() -> bool {
        std::path::Path::new("/System/Library/Fonts").exists()
    }

    #[test]
    fn measures_real_system_fonts() {
        if !macos() {
            return;
        }
        let measurer = SystemFonts::new();
        // 苹方的全角字步进 = 1 em：两个字在 10pt 下约 20pt
        let cjk = measurer.measure(&font("PingFang SC", 10.0), "流程");
        assert!((cjk - 20.0).abs() < 2.0, "全角宽度 {cjk}");
        let latin = measurer.measure(&font("PingFang SC", 10.0), "ii");
        assert!(latin > 0.0 && latin < cjk, "窄字母应比全角字窄：{latin}");
        assert_eq!(measurer.measure(&font("PingFang SC", 10.0), ""), 0.0);
        // 同一文本重复度量结果一致（缓存路径）
        assert_eq!(measurer.measure(&font("PingFang SC", 10.0), "流程"), cjk);
    }

    #[test]
    fn missing_family_falls_back_to_a_cjk_capable_font() {
        if !macos() {
            return;
        }
        let measurer = SystemFonts::new();
        // 模型默认字体（微软雅黑）在本机不存在 → 回退到带 CJK 的字体
        let width = measurer.measure(&font("Microsoft YaHei", 12.0), "流程图");
        assert!(width > 30.0, "三个全角 ≈ 36pt，实际 {width}");
    }

    #[test]
    fn no_fonts_at_all_degrades_to_the_estimate() {
        // 空目录：扫不到字体 → 估算度量（与假度量同规则），排版照常
        let measurer = SystemFonts::with_dirs(vec![PathBuf::from("/nonexistent-font-dir")]);
        let width = measurer.measure(&font("Anything", 10.0), "流程A");
        assert!(
            (width - 25.0).abs() < 1e-9,
            "2×1em + 0.5em = 25，实际 {width}"
        );
        // 「找不到」被记住：再测不重扫
        let again = measurer.measure(&font("Anything", 10.0), "流程A");
        assert_eq!(again, width);
    }

    #[test]
    fn layout_works_end_to_end_with_real_fonts() {
        if !macos() {
            return;
        }
        let measurer = SystemFonts::new();
        let style = font("PingFang SC", 12.0);
        let laid = layout_text(&measurer, &style, "连接线标注文字", 60.0);
        assert!(
            laid.lines.len() >= 2,
            "60pt 装不下 7 个全角字，应折行：{:?}",
            laid.lines
        );
        for (line, width) in laid.lines.iter().zip(&laid.widths) {
            assert!(
                line.chars().count() as f64 * 12.0 + 1.0 >= *width,
                "行宽不能超过字数上限"
            );
        }
    }

    #[test]
    fn reexport_is_the_same_type() {
        // 确认再导出路径与本地类型一致（防止两套类型并存）
        let _: &ReexportedSystemFonts = &SystemFonts::new();
    }

    #[test]
    fn hidden_system_families_are_left_out_of_the_list() {
        assert!(is_user_facing_family("Helvetica"));
        assert!(is_user_facing_family("PingFang SC"));
        // 系统私有的回退字形表不列给用户
        assert!(!is_user_facing_family(".cjk symbols fallback sc thin"));
    }
}
