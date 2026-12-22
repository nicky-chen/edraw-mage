//! 生产字体度量：用 ttf-parser 直接读系统字体文件的度量（水平步进），不做字形栅格化。
//!
//! 字体发现：扫描系统字体目录，按 family 名（忽略大小写）索引到「文件 + collection
//! 序号」；请求的 family 找不到时走回退链（模型默认的微软雅黑在非 Windows 机器上不存在）。
//! 索引在首个度量请求时建立、只建一次；「找不到」的 family 也会被记住，不会反复重扫。
//! 完全没有可用字体时退化为估算度量（半角 0.5 em、全角 1 em），排版不会崩。
//! 主字体缺字形（选了 Arial 却输入汉字、表情符号）时逐字走回退链找有这个字的字体，
//! 与浏览器的逐字回退一致；回退链也没有的按字符类别估宽。

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use super::{FontMetrics, GlyphOutline, OutlineCmd, TextMeasurer};
use crate::engine::geom::Point;
use crate::engine::model::TextStyle;

/// 请求的 family 不存在时的回退链（顺序即优先级）。
const FAMILY_FALLBACKS: &[&str] = &[
    #[cfg(windows)]
    "Microsoft YaHei",
    #[cfg(windows)]
    "Microsoft JhengHei",
    #[cfg(windows)]
    "SimSun",
    #[cfg(windows)]
    "Segoe UI",
    #[cfg(windows)]
    "Segoe UI Symbol",
    "PingFang SC",
    "PingFang TC",
    "Hiragino Sans GB",
    "Arial Unicode MS",
    "Helvetica Neue",
    "Arial",
];

#[cfg(windows)]
fn default_font_dirs() -> Vec<PathBuf> {
    windows_font_dirs(
        std::env::var_os("WINDIR")
            .or_else(|| std::env::var_os("SystemRoot"))
            .map(PathBuf::from),
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
    )
}

#[cfg(any(windows, test))]
fn windows_font_dirs(system: Option<PathBuf>, local: Option<PathBuf>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(local) = local {
        dirs.push(local.join("Microsoft").join("Windows").join("Fonts"));
    }
    if let Some(system) = system {
        dirs.push(system.join("Fonts"));
    }
    dirs
}

#[cfg(not(windows))]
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

/// 新版 macOS 将系统中文字体放在带版本号和动态目录名的资源包里。
/// 只探测指定文件，整份 TTC 在排版、导出与 GPU 字形缓存间共用。
#[cfg(target_os = "macos")]
fn pingfang_asset() -> Option<&'static (PathBuf, Arc<[u8]>)> {
    type Asset = (PathBuf, Arc<[u8]>);
    static FONT: std::sync::OnceLock<Option<Asset>> = std::sync::OnceLock::new();
    FONT.get_or_init(|| {
        if std::path::Path::new("/System/Library/Fonts/PingFang.ttc").is_file() {
            return None;
        }
        let mut roots = std::fs::read_dir("/System/Library/AssetsV2")
            .ok()?
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("com_apple_MobileAsset_Font")
            })
            .map(|entry| entry.path())
            .collect::<Vec<_>>();
        roots.sort();
        roots
            .into_iter()
            .rev()
            .filter_map(|dir| std::fs::read_dir(dir).ok())
            .flatten()
            .flatten()
            .find_map(|entry| {
                let path = entry.path().join("AssetData/PingFang.ttc");
                let data = std::fs::read(&path).ok()?;
                ttf_parser::Face::parse(&data, 0).ok()?;
                Some((path, data.into()))
            })
    })
    .as_ref()
}

/// 索引到的一个字体：文件路径 + 在 collection 里的序号（普通字体为 0）。
#[derive(Debug, Clone)]
struct IndexedFont {
    family: String,
    path: PathBuf,
    collection_index: u32,
}

/// 已加载的字体文件。`data` 为空表示「这个 family 找不到」。
///
/// 字体文件动辄十几 MB，而每次度量都要从缓存里取一份它：数据放进 `Arc` 共享，
/// 克隆只涨引用计数，不拷贝文件。
#[derive(Debug, Clone)]
struct LoadedFont {
    data: Arc<[u8]>,
    collection_index: u32,
}

/// 与排版使用同一字体、字形和步进。画布可据此按输出分辨率微调字形。
pub(crate) struct ResolvedGlyph {
    pub data: Arc<[u8]>,
    pub collection_index: u32,
    pub id: u16,
    pub advance_em: f64,
}

impl Default for LoadedFont {
    /// 「找不到」的哨兵：空数据、序号 0。
    fn default() -> Self {
        Self {
            data: Vec::new().into(),
            collection_index: 0,
        }
    }
}

/// 系统字体度量。构造便宜（不扫盘）；首个度量请求才建索引、读文件。
#[derive(Debug, Default)]
pub struct SystemFonts {
    dirs: Vec<PathBuf>,
    /// family（小写）→ 候选列表；None 表示还没扫过。
    index: RefCell<Option<HashMap<String, Vec<IndexedFont>>>>,
    /// 请求名（小写）→ 已加载的字体；含「找不到」的哨兵。
    loaded: RefCell<HashMap<String, LoadedFont>>,
    // 同一字体的原始步进与字号、粗体无关。按当前字体文件复用，切换语言也保留回退结果。
    advances: RefCell<HashMap<String, Advances>>,
}

#[derive(Debug, Default)]
struct Advances {
    em: f64,
    units: HashMap<char, f64>,
}

impl SystemFonts {
    pub fn new() -> Self {
        Self {
            dirs: default_font_dirs(),
            index: RefCell::new(None),
            loaded: RefCell::new(HashMap::new()),
            advances: RefCell::default(),
        }
    }

    /// 指定扫描目录（测试注入用）。
    pub fn with_dirs(dirs: Vec<PathBuf>) -> Self {
        Self {
            dirs,
            index: RefCell::new(None),
            loaded: RefCell::new(HashMap::new()),
            advances: RefCell::default(),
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
            .iter()
            .find(|(key, _)| key.contains(&want) || want.contains(key.as_str()))
            .and_then(|(_, list)| list.first())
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
        let mut families = self.advances.borrow_mut();
        let family = font.font_family.as_str();
        if !families.contains_key(family) {
            if families.len() >= 128 {
                families.clear();
            }
            families.insert(family.to_owned(), Advances::default());
        }
        let cached = families.get_mut(family).unwrap();
        let (units, em) = if cached.em > 0. {
            let sum = text
                .chars()
                .try_fold(0., |sum, c| cached.units.get(&c).map(|n| sum + n));
            (sum, cached.em)
        } else {
            (None, 0.)
        };
        let width = if let Some(n) = units {
            n / em * font.font_size
        } else {
            let metrics = self.metrics_for(family);
            let Some(face) = parse_face(&metrics) else {
                return estimate(font, text);
            };
            cached.em = face.units_per_em().max(1) as f64;
            self.advance_units(&face, cached, text) / cached.em * font.font_size
        };
        // 没做粗体字重匹配：按经验加宽一点，避免粗体换行过松
        if font.bold {
            width * 1.06
        } else {
            width
        }
    }

    fn font_metrics(&self, font: &TextStyle) -> Option<FontMetrics> {
        let metrics = self.metrics_for(&font.font_family);
        parse_face(&metrics).map(|face| font_metrics_of(&face))
    }

    fn glyph_outline(&self, font: &TextStyle, ch: char) -> Option<GlyphOutline> {
        self.with_glyph(Some(&font.font_family), ch, |_, face, glyph| {
            outline_of(face, glyph)
        })
    }
}

impl SystemFonts {
    pub(crate) fn resolve_glyph(&self, font: &TextStyle, ch: char) -> Option<ResolvedGlyph> {
        self.with_glyph(Some(&font.font_family), ch, |metrics, face, glyph| {
            ResolvedGlyph {
                data: Arc::clone(&metrics.data),
                collection_index: metrics.collection_index,
                id: glyph.0,
                advance_em: f64::from(face.glyph_hor_advance(glyph).unwrap_or_default())
                    / f64::from(face.units_per_em().max(1)),
            }
        })
    }

    fn with_glyph<T>(
        &self,
        primary: Option<&str>,
        ch: char,
        visit: impl FnOnce(&LoadedFont, &ttf_parser::Face<'_>, ttf_parser::GlyphId) -> T,
    ) -> Option<T> {
        // 逐字回退，命中主字体时不读入整条回退链。
        for family in primary.into_iter().chain(FAMILY_FALLBACKS.iter().copied()) {
            let metrics = self.metrics_for(family);
            let Some(face) = parse_face(&metrics) else {
                continue;
            };
            if let Some(glyph) = face.glyph_index(ch) {
                return Some(visit(&metrics, &face, glyph));
            }
        }
        None
    }

    /// 一段文字的步进总和（字体单位）。主字体缺的字形去回退链里找，都没有的按类别估。
    fn advance_units(&self, face: &ttf_parser::Face<'_>, cached: &mut Advances, text: &str) -> f64 {
        let mut units = 0.0;
        for c in text.chars() {
            if let Some(n) = cached.units.get(&c) {
                units += n;
                continue;
            }
            let advance = match glyph_advance(face, c) {
                Some(advance) => advance,
                // 缓存的步进单位属于主字体。按回退字体自己的每 em 单位数换算。
                None => self
                    .with_glyph(None, c, |_, fallback, glyph| {
                        f64::from(fallback.glyph_hor_advance(glyph).unwrap_or_default()) * cached.em
                            / f64::from(fallback.units_per_em().max(1))
                    })
                    .unwrap_or_else(|| guess_em(c) * cached.em),
            };
            if cached.units.len() >= 8192 {
                cached.units.clear();
            }
            cached.units.insert(c, advance);
            units += advance;
        }
        units
    }
}

/// 字体里某个字符的水平步进（字体单位）；没有这个字形返回 `None`。
fn glyph_advance(face: &ttf_parser::Face<'_>, c: char) -> Option<f64> {
    face.glyph_index(c)
        .and_then(|glyph| face.glyph_hor_advance(glyph))
        .map(f64::from)
}

/// 主字体和回退链都没有这个字形时的宽度（em）。浏览器渲染时会逐字回退：全角字仍按
/// 1 em，表情符号由系统表情字体出（比字号略宽），零宽字符不占位，其余按半角估。
fn guess_em(c: char) -> f64 {
    match c as u32 {
        // 组合符号、变体选择符、零宽字符
        0x0300..=0x036F
        | 0x1AB0..=0x1AFF
        | 0x1DC0..=0x1DFF
        | 0x200B..=0x200F
        | 0x20D0..=0x20F0
        | 0xFE00..=0xFE0F
        | 0xFE20..=0xFE2F => 0.0,
        // 表情符号
        0x1F000..=0x1FAFF => 1.25,
        // 谚文字母、CJK 部首与标点、假名、汉字（含扩展区与兼容区）、彝文、全角形
        0x1100..=0x115F
        | 0x2E80..=0xA4CF
        | 0xAC00..=0xD7A3
        | 0xF900..=0xFAFF
        | 0xFE10..=0xFE19
        | 0xFE30..=0xFE6F
        | 0xFF00..=0xFF60
        | 0xFFE0..=0xFFE6
        | 0x20000..=0x3FFFD
        // 符号区（箭头、杂项符号、装饰符号）：字体里有的话多是 1 em 宽
        | 0x2000..=0x2BFF => 1.0,
        _ => 0.5,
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

/// 字体的竖直度量（字体单位）：基线取 hhea / OS / 2 的上下延伸，下划线与删除线取字体声明的。
fn font_metrics_of(face: &ttf_parser::Face<'_>) -> FontMetrics {
    let line = |metrics: Option<ttf_parser::LineMetrics>| {
        metrics.map(|line| (f64::from(line.position), f64::from(line.thickness)))
    };
    FontMetrics {
        units_per_em: face.units_per_em().max(1) as f64,
        ascender: f64::from(face.ascender()),
        descender: f64::from(face.descender()),
        underline: line(face.underline_metrics()),
        strikeout: line(face.strikeout_metrics()),
    }
}

/// 字形的轮廓与步进（字体单位）。空白这类没有轮廓的字给空路径，步进照给。
fn outline_of(face: &ttf_parser::Face<'_>, glyph: ttf_parser::GlyphId) -> GlyphOutline {
    let mut sink = OutlineSink { cmds: Vec::new() };
    face.outline_glyph(glyph, &mut sink);
    GlyphOutline {
        cmds: sink.cmds,
        advance: face.glyph_hor_advance(glyph).map(f64::from).unwrap_or(0.0),
        units_per_em: face.units_per_em().max(1) as f64,
    }
}

/// 把 ttf-parser 的轮廓回调记成指令列表。
struct OutlineSink {
    cmds: Vec<OutlineCmd>,
}

impl ttf_parser::OutlineBuilder for OutlineSink {
    fn move_to(&mut self, x: f32, y: f32) {
        self.cmds
            .push(OutlineCmd::Move(Point::new(f64::from(x), f64::from(y))));
    }

    fn line_to(&mut self, x: f32, y: f32) {
        self.cmds
            .push(OutlineCmd::Line(Point::new(f64::from(x), f64::from(y))));
    }

    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.cmds.push(OutlineCmd::Quad(
            Point::new(f64::from(x1), f64::from(y1)),
            Point::new(f64::from(x), f64::from(y)),
        ));
    }

    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.cmds.push(OutlineCmd::Cubic(
            Point::new(f64::from(x1), f64::from(y1)),
            Point::new(f64::from(x2), f64::from(y2)),
            Point::new(f64::from(x), f64::from(y)),
        ));
    }

    fn close(&mut self) {
        self.cmds.push(OutlineCmd::Close);
    }
}

/// 读取一个字体文件；解析不了（损坏、不是字体）的跳过。
fn load_font(indexed: &IndexedFont) -> Option<LoadedFont> {
    #[cfg(target_os = "macos")]
    if let Some((_, data)) = pingfang_asset().filter(|(path, _)| *path == indexed.path) {
        return Some(LoadedFont {
            data: Arc::clone(data),
            collection_index: indexed.collection_index,
        });
    }
    let data = std::fs::read(&indexed.path).ok()?;
    ttf_parser::Face::parse(&data, indexed.collection_index).ok()?;
    Some(LoadedFont {
        data: data.into(),
        collection_index: indexed.collection_index,
    })
}

fn is_font_file(path: &std::path::Path) -> bool {
    path.extension().is_some_and(|ext| {
        ["ttf", "otf", "ttc", "otc"]
            .iter()
            .any(|suffix| ext.eq_ignore_ascii_case(suffix))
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
            if !is_font_file(&path) {
                continue;
            }
            let Ok(data) = std::fs::read(&path) else {
                continue;
            };
            index_file(&mut index, &path, &data);
        }
    }
    #[cfg(target_os = "macos")]
    if dirs
        .iter()
        .any(|dir| dir == std::path::Path::new("/System/Library/Fonts"))
        && !index.contains_key("pingfang sc")
    {
        if let Some((path, data)) = pingfang_asset() {
            index_file(&mut index, path, data);
        }
    }
    index
}

fn index_file(index: &mut HashMap<String, Vec<IndexedFont>>, path: &std::path::Path, data: &[u8]) {
    let face_count = ttf_parser::fonts_in_collection(data).unwrap_or(1);
    for collection_index in 0..face_count {
        let Ok(face) = ttf_parser::Face::parse(data, collection_index) else {
            continue;
        };
        if let Some(family) = family_name(&face) {
            index
                .entry(family.to_lowercase())
                .or_default()
                .push(IndexedFont {
                    family,
                    path: path.to_owned(),
                    collection_index,
                });
        }
    }
}

/// 取字体的 family 名（保留原始大小写）。取第一条能解析的记录——macOS 字体的首条
/// 通常是英文的 Unicode 记录；本地化名称兜不住时靠回退链与部分匹配。
fn family_name(face: &ttf_parser::Face) -> Option<String> {
    for name in face.names() {
        if name.name_id != 1 {
            continue;
        }
        if let Some(text) = name.to_string() {
            if !text.trim().is_empty() {
                return Some(text.trim().to_owned());
            }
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

    #[cfg(target_os = "macos")]
    #[test]
    fn chinese_asset_is_shared_and_matches_layout() {
        let Some((_, data)) = pingfang_asset() else {
            return;
        };
        let fonts = SystemFonts::new();
        let style = font("PingFang SC", 13.);
        let glyph = fonts.resolve_glyph(&style, '订').unwrap();
        assert!(Arc::ptr_eq(data, &glyph.data));
        let face = ttf_parser::Face::parse(data, glyph.collection_index).unwrap();
        assert_eq!(family_name(&face).as_deref(), Some("PingFang SC"));
        assert_eq!(face.weight().to_number(), 400);
        assert_eq!(
            glyph.advance_em * style.font_size,
            fonts.measure(&style, "订")
        );
        assert!(SystemFonts::with_dirs(vec![])
            .resolve_glyph(&style, '订')
            .is_none());
    }

    #[test]
    fn windows_font_locations_and_extensions() {
        let dirs = windows_font_dirs(Some("OS".into()), Some("用户".into()));
        assert_eq!(
            dirs,
            vec![
                PathBuf::from("用户/Microsoft/Windows/Fonts"),
                PathBuf::from("OS/Fonts")
            ]
        );
        assert!(windows_font_dirs(None, None).is_empty());
        assert!(is_font_file("MSYH.TTC".as_ref()));
        assert!(is_font_file("中文.OtF".as_ref()));
        assert!(!is_font_file("font.otf.tmp".as_ref()));
    }

    #[test]
    fn cached_advances_preserve_sizes_weight_and_fallback() {
        let cache = SystemFonts::new();
        let mut style = font("Arial", 12.);
        let line = "A字 1721";
        let width = cache.measure(&style, line);
        style.font_size = 24.;
        style.bold = true;
        assert_eq!(cache.measure(&style, line), width * 2. * 1.06);
        let empty = SystemFonts::with_dirs(Vec::new());
        assert_eq!(empty.measure(&style, line), estimate(&style, line));
    }

    /// 本机不是 macOS 时跳过（没有系统字体目录可扫）。
    fn macos() -> bool {
        std::path::Path::new("/System/Library/Fonts").exists()
    }

    #[test]
    fn family_names_keep_their_case_while_lookup_ignores_case() {
        let fonts = SystemFonts::new();
        let indexed = IndexedFont {
            family: "Sample SC".into(),
            path: PathBuf::new(),
            collection_index: 0,
        };
        *fonts.index.borrow_mut() = Some(HashMap::from([("sample sc".to_owned(), vec![indexed])]));
        assert_eq!(fonts.families(), ["Sample SC"]);
        for key in ["sample sc", "SAMPLE SC", "sample"] {
            assert_eq!(fonts.resolve(key).unwrap().family, "Sample SC");
        }
        if macos() {
            assert!(SystemFonts::new()
                .families()
                .iter()
                .any(|s| s.chars().any(char::is_uppercase)));
        }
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
    fn missing_glyphs_fall_back_to_a_font_that_has_them() {
        if !macos() {
            return;
        }
        let measurer = SystemFonts::new();
        // Arial 没有汉字：浏览器逐字回退到中文字体、按 1 em 排；不能按空格宽度算
        let cjk = measurer.measure(&font("Arial", 10.0), "流程");
        assert!((cjk - 20.0).abs() < 2.0, "两个全角字 ≈ 20pt，实际 {cjk}");
        let style = font("Arial", 13.5);
        let mixed = "A订12单";
        let glyph_width: f64 = mixed
            .chars()
            .map(|ch| measurer.resolve_glyph(&style, ch).unwrap().advance_em * style.font_size)
            .sum();
        assert!((glyph_width - measurer.measure(&style, mixed)).abs() < 1e-8);
        // Arial 自己有的字母照旧按它自己的步进
        let latin = measurer.measure(&font("Arial", 10.0), "ii");
        assert!(latin > 0.0 && latin < cjk, "窄字母应比全角字窄：{latin}");
        // 回退链里也没有的表情符号：按表情字体的宽度估（比字号略宽），不是空格宽
        let emoji = measurer.measure(&font("Arial", 10.0), "😀");
        assert!(
            (10.0..=13.0).contains(&emoji),
            "表情 ≈ 1.25 em，实际 {emoji}"
        );
        // 零宽连接符不占位
        assert_eq!(measurer.measure(&font("Arial", 10.0), "\u{200D}"), 0.0);
        assert_eq!(guess_em('\u{200D}'), 0.0);
        assert_eq!(guess_em('流'), 1.0);
        assert_eq!(guess_em('a'), 0.5);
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

    #[test]
    fn glyph_outlines_follow_the_same_fallback_chain_as_the_widths() {
        if !macos() {
            return;
        }
        let measurer = SystemFonts::new();
        // 苹方自己的汉字：有轮廓（TrueType 字形由二次 / 三次曲线组成），步进 = 1 em
        let outline = measurer
            .glyph_outline(&font("PingFang SC", 10.0), '流')
            .expect("苹方有「流」");
        assert!(
            outline
                .cmds
                .iter()
                .any(|cmd| matches!(cmd, OutlineCmd::Quad(..) | OutlineCmd::Cubic(..))),
            "字形里应有曲线：{:?}",
            outline.cmds
        );
        assert!(matches!(outline.cmds.first(), Some(OutlineCmd::Move(_))));
        assert!((outline.advance - outline.units_per_em).abs() < 1.0);
        // 步进与度量同源：「流程」的总宽 = 各自的步进 × 字号 / units-per-em
        let width = measurer.measure(&font("PingFang SC", 20.0), "流程");
        let mut steps = 0.0;
        for ch in "流程".chars() {
            let glyph = measurer
                .glyph_outline(&font("PingFang SC", 20.0), ch)
                .expect("有字形");
            steps += glyph.advance * 20.0 / glyph.units_per_em;
        }
        assert!((width - steps).abs() < 1e-9, "{width} ≠ {steps}");
        // 空格没有轮廓，但照样占一个步进
        let space = measurer
            .glyph_outline(&font("PingFang SC", 10.0), ' ')
            .expect("空格有字形");
        assert!(space.cmds.is_empty());
        assert!(space.advance > 0.0);
        // Arial 没有汉字：轮廓取自回退链里的中文字体，不是 `None`
        assert!(measurer
            .glyph_outline(&font("Arial", 10.0), '流')
            .is_some_and(|outline| !outline.cmds.is_empty()));
        // 回退链里也没有的字符（未分配的码位）才是 `None`
        assert!(measurer
            .glyph_outline(&font("Arial", 10.0), '\u{0378}')
            .is_none());
    }

    #[test]
    fn font_metrics_carry_the_baseline_and_text_decoration_lines() {
        if !macos() {
            return;
        }
        let measurer = SystemFonts::new();
        let metrics = measurer
            .font_metrics(&font("PingFang SC", 10.0))
            .expect("系统字体的度量");
        assert!(metrics.units_per_em > 0.0);
        assert!(metrics.ascender > 0.0 && metrics.descender < 0.0);
        // 上下延伸加起来不小于一个 em：基线位置的换算靠它
        assert!(metrics.ascender - metrics.descender >= metrics.units_per_em);
        // 字体给了这两条线的度量时，位置的方向要对（y 向上：下划线在基线下、删除线在基线上）
        if let Some((position, _)) = metrics.underline {
            assert!(position < 0.0, "{metrics:?}");
        }
        if let Some((position, _)) = metrics.strikeout {
            assert!(position > 0.0, "{metrics:?}");
        }
        // 估算度量（一个字体都找不到）没有竖直度量，也出不了字形：导出方按估宽跳过
        let none = SystemFonts::with_dirs(vec![PathBuf::from("/nonexistent-font-dir")]);
        assert_eq!(none.font_metrics(&font("Anything", 10.0)), None);
        assert_eq!(none.glyph_outline(&font("Anything", 10.0), '流'), None);
    }
}
