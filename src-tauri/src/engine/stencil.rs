//! 外部符号包：开发工具链（`scripts/convert-drawio-stencils.mjs`）把 drawio 的内置符号库转成 JSON，
//! 引擎按这里的定义读取、校验，并在给定尺寸下展开成路径。
//!
//! 符号包里的路径写在「单位框」里：轮廓与细节线的坐标以符号的默认宽高为单位（x 除以默认宽、y 除以默认高），
//! 用的时候 x 乘宽、y 乘高。圆弧一律不带倾角（带倾角的在转换时已经展平），宽高分别缩放半径也不会歪。
//! 圆角矩形写成 `R x y w h arcsize`：框是单位框坐标，圆角半径在展开时按缩放后的宽高算（短边 × arcsize%），
//! 宽高分别缩放后圆角还是圆的。`aspect = fixed` 的符号等比缩放后居中，其余随宽高拉伸。
//!
//! 轮廓可以由多个环组成（一个符号的轮廓常是同一次落笔里的多个闭合环，环绕方向原样保留），填充规则是
//! [`FillRule::Nonzero`]：与外环反向的嵌套环是孔、同向的环叠在一起是并集。只按奇偶判断内外的地方
//! （命中判定、周界求交）对多环轮廓要改按环绕数算，否则同向环的交叠处会被当成「在外面」。
//!
//! 连接点：符号可以声明若干连接点（[`StencilPort`]，单位框比例坐标 + 周界投影标记 + 名称），按 `包/符号`
//! 存在库旁边，用 [`ports`] 取声明、用 [`port_points`] 取换算到元素坐标的点。元素的几何来源
//! （`shapes::Geometry::of`）经 [`lookup_with_ports`] 把声明随符号一起带上，端口解析从那里取：
//! 声明了连接点的符号，第 i 个固定端口就是第 i 个声明点，没声明的仍是四边中点。
//!
//! 运行时装载：启动时从符号包目录（桌面端是应用数据目录下的 `stencils/`，联调桥用 `--stencils` 指定）
//! 把包登进全局的 [`StencilLibrary`]；文档里的图形用 `包/符号` 引用它们。开发工具链
//! `edraw-mage --check-stencils <包.json>` 用同一套校验，并把每个符号按默认尺寸展开一次。

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, OnceLock, RwLock};

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::engine::geom::Point;
use crate::engine::shapes::path::{self, PathCmd};
use crate::engine::shapes::{self, SymbolGroup, SymbolSummary};

/// 符号包的格式版本（`schema`）：改了结构就升版，旧包直接拒收。版本 2 起轮廓可多环、圆角矩形用 `R` 图元、
/// 符号带 `fill` 与 `connections`。
pub const SCHEMA_VERSION: u32 = 2;

/// 符号包轮廓的填充规则（写在每个符号的 `fill` 里）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FillRule {
    /// 非零环绕：与外环反向的嵌套环是孔，同向的环叠在一起是并集（SVG 的默认规则，也是转换来源用的规则）。
    #[default]
    Nonzero,
}

/// v2 轮廓的填充规则：格式里只认这一种。
pub const FILL_RULE: FillRule = FillRule::Nonzero;

/// 一个符号包：由一个来源（比如 drawio 的一个符号集）转出来的一批符号。
///
/// 字段是公开约定（别处按字面量构造），所以文件里跟着符号走的附加信息（连接点）不在这里：读入时登记进
/// 转交表，[`register`] 时登进库，序列化时再写回去。
#[derive(Debug, Clone, PartialEq)]
pub struct StencilPack {
    pub schema: u32,
    pub generator: String,
    pub source: PackSource,
    pub stencils: Vec<StencilDef>,
}

/// 文件里一个符号的完整样子：[`StencilDef`] 的字段，加上只跟着文件走的附加信息。
#[derive(Serialize, Deserialize)]
struct StencilJson {
    id: String,
    name: String,
    width: f64,
    height: f64,
    #[serde(default)]
    aspect: PackAspect,
    outline: String,
    #[serde(default)]
    details: String,
    #[serde(default)]
    filled: bool,
    /// 轮廓的填充规则；不写按 nonzero。
    #[serde(default)]
    fill: FillRule,
    /// 声明的连接点（单位框）；没有就不写。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    connections: Vec<StencilPort>,
}

/// 文件里一个符号包的完整样子。
#[derive(Serialize, Deserialize)]
struct PackJson {
    schema: u32,
    #[serde(default)]
    generator: String,
    source: PackSource,
    stencils: Vec<StencilJson>,
}

impl From<PackJson> for StencilPack {
    fn from(json: PackJson) -> Self {
        let mut ports = Vec::with_capacity(json.stencils.len());
        let stencils: Vec<StencilDef> = json
            .stencils
            .iter()
            .map(|stencil| {
                ports.push(Arc::from(stencil.connections.as_slice()));
                StencilDef {
                    id: stencil.id.clone(),
                    name: stencil.name.clone(),
                    width: stencil.width,
                    height: stencil.height,
                    aspect: stencil.aspect,
                    outline: stencil.outline.clone(),
                    details: stencil.details.clone(),
                    filled: stencil.filled,
                }
            })
            .collect();
        declare(&json.source.id, &stencils, &ports);
        Self {
            schema: json.schema,
            generator: json.generator,
            source: json.source,
            stencils,
        }
    }
}

impl<'de> Deserialize<'de> for StencilPack {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(PackJson::deserialize(deserializer)?.into())
    }
}

impl Serialize for StencilPack {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let stencils = self
            .stencils
            .iter()
            .map(|def| StencilJson {
                id: def.id.clone(),
                name: def.name.clone(),
                width: def.width,
                height: def.height,
                aspect: def.aspect,
                outline: def.outline.clone(),
                details: def.details.clone(),
                filled: def.filled,
                fill: FILL_RULE,
                connections: declared_ports(&self.source.id, def).to_vec(),
            })
            .collect();
        PackJson {
            schema: self.schema,
            generator: self.generator.clone(),
            source: self.source.clone(),
            stencils,
        }
        .serialize(serializer)
    }
}

/// 符号声明的连接点（单位框）。坐标是相对符号框的比例坐标：`(0, 0)` 左上、`(1, 1)` 右下，可以越界。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StencilPort {
    pub x: f64,
    pub y: f64,
    /// 投影到周界：从符号中心穿过 `(x, y)` 打到轮廓上。
    pub perimeter: bool,
    /// 名称（可以重复、可以留空）。
    pub name: String,
    /// 绝对偏移（文档单位）：加在 `(x, y)` 算出的点上，不随元素大小缩放；为 0 时不写。
    #[serde(default, skip_serializing_if = "is_zero")]
    pub dx: f64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub dy: f64,
}

fn is_zero(value: &f64) -> bool {
    *value == 0.0
}

/// 换算到元素坐标的一个连接点。
#[derive(Debug, Clone, PartialEq)]
#[allow(dead_code)] // 名称只在测试里读：胶点目前只下发坐标，界面要用名称时去掉
pub struct PortPoint {
    pub name: String,
    /// 元素局部坐标（左上角为原点，没算镜像与旋转）。
    pub point: Point,
}

/// 读入时记下的附加信息：`包/符号` → 当时的符号定义与它声明的连接点。
struct Declared {
    def: StencilDef,
    ports: Arc<[StencilPort]>,
}

/// 连接点的转交表：[`StencilPack`] 的字段是公开约定、装不下连接点，所以 `parse` 读到就记在这里，
/// [`register`] 来取、序列化时来查。条目带着当时的 `StencilDef`，取的时候对得上才认——同一个标识后来
/// 又读进了别的包，旧值不会带上别人的连接点。只在符号声明了连接点时才有条目。
fn declared() -> &'static RwLock<HashMap<String, Arc<Declared>>> {
    static DECLARED: OnceLock<RwLock<HashMap<String, Arc<Declared>>>> = OnceLock::new();
    DECLARED.get_or_init(|| RwLock::new(HashMap::new()))
}

fn with_declared<T>(visit: impl FnOnce(&mut HashMap<String, Arc<Declared>>) -> T) -> T {
    let mut lock = declared()
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    visit(&mut lock)
}

/// 把读到的连接点记进转交表。
fn declare(pack: &str, stencils: &[StencilDef], ports: &[Arc<[StencilPort]>]) {
    let entries: Vec<(String, Arc<Declared>)> = stencils
        .iter()
        .zip(ports)
        .filter(|(_, ports)| !ports.is_empty())
        .map(|(def, ports)| {
            (
                key_of(pack, &def.id),
                Arc::new(Declared {
                    def: def.clone(),
                    ports: Arc::clone(ports),
                }),
            )
        })
        .collect();
    if entries.is_empty() {
        return;
    }
    with_declared(|table| table.extend(entries));
}

/// 符号声明的连接点；转交表里没有，或者记着的定义与这个符号对不上，就是空表。
fn declared_ports(pack: &str, def: &StencilDef) -> Arc<[StencilPort]> {
    with_declared(|table| {
        table
            .get(&key_of(pack, &def.id))
            .filter(|declared| declared.def == *def)
            .map_or_else(
                || Arc::from(Vec::new()),
                |declared| Arc::clone(&declared.ports),
            )
    })
}

/// 已装载的一个符号包。
#[derive(Debug)]
struct LoadedPack {
    source: PackSource,
    stencils: Vec<Arc<StencilDef>>,
}

/// 运行时的符号库：进程里装载的全部符号包。符号是应用级的素材（同内置符号表），不是文档状态，
/// 所以整个进程一份；文档里的图形用 `包/符号` 引用它。
#[derive(Debug, Default)]
pub struct StencilLibrary {
    packs: Vec<LoadedPack>,
    /// `包/符号` →（包下标, 符号下标）。
    index: HashMap<String, (usize, usize)>,
    /// `包/符号` → 声明的连接点；没声明的不占条目。
    ports: HashMap<String, Arc<[StencilPort]>>,
}

/// 符号在库里的标识。
pub fn key_of(pack: &str, stencil: &str) -> String {
    format!("{pack}/{stencil}")
}

impl StencilLibrary {
    pub fn new() -> Self {
        Self::default()
    }

    /// 装载一个符号包（先按格式校验）。同一标识的包装过就替换。返回装进去的符号数。
    pub fn register(&mut self, pack: StencilPack) -> Result<usize, StencilError> {
        pack.validate()?;
        self.packs
            .retain(|loaded| loaded.source.id != pack.source.id);
        let mut ports = Vec::with_capacity(pack.stencils.len());
        let stencils: Vec<Arc<StencilDef>> = pack
            .stencils
            .iter()
            .cloned()
            .map(|def| {
                ports.push(declared_ports(&pack.source.id, &def));
                Arc::new(def)
            })
            .collect();
        let prefix = format!("{}/", pack.source.id);
        self.ports.retain(|key, _| !key.starts_with(&prefix));
        self.ports.extend(
            stencils
                .iter()
                .zip(ports)
                .filter(|(_, ports)| !ports.is_empty())
                .map(|(def, ports)| (key_of(&pack.source.id, &def.id), ports)),
        );
        let count = stencils.len();
        self.packs.push(LoadedPack {
            source: pack.source,
            stencils,
        });
        self.reindex();
        Ok(count)
    }

    fn reindex(&mut self) {
        self.index.clear();
        for (pack_at, pack) in self.packs.iter().enumerate() {
            for (stencil_at, stencil) in pack.stencils.iter().enumerate() {
                self.index
                    .insert(key_of(&pack.source.id, &stencil.id), (pack_at, stencil_at));
            }
        }
    }

    /// 按 `包/符号` 取符号。
    pub fn get(&self, key: &str) -> Option<Arc<StencilDef>> {
        self.index
            .get(key)
            .map(|&(pack_at, stencil_at)| Arc::clone(&self.packs[pack_at].stencils[stencil_at]))
    }

    /// 符号声明的连接点（单位框）；没装载返回 `None`，装载了但没声明返回空表。
    #[allow(dead_code)] // 库级入口：按 `包/符号` 直接查声明（界面 / 工具用）；现在元素侧走 Geometry::of，只有测试在调
    pub fn ports(&self, key: &str) -> Option<Arc<[StencilPort]>> {
        self.get(key)?;
        Some(
            self.ports
                .get(key)
                .map_or_else(|| Arc::from(Vec::new()), Arc::clone),
        )
    }

    /// 符号声明的连接点换算到元素局部坐标；没装载返回 `None`。
    #[allow(dead_code)] // 库级入口：按 `包/符号` 直接查声明（界面 / 工具用）；现在元素侧走 Geometry::of，只有测试在调
    pub fn port_points(&self, key: &str, width: f64, height: f64) -> Option<Vec<PortPoint>> {
        let stencil = self.get(key)?;
        Some(stencil.port_points(&self.ports(key)?, width, height))
    }

    /// 给界面的目录：每个符号包一组，组标识是 `pack/<包标识>`、组名是包名。
    pub fn groups(&self) -> Vec<SymbolGroup> {
        self.packs
            .iter()
            .map(|pack| SymbolGroup {
                category: format!("pack/{}", pack.source.id),
                name: pack.source.name.clone(),
                symbols: pack
                    .stencils
                    .iter()
                    .map(|stencil| {
                        let (path, details) = stencil.paths(stencil.width, stencil.height);
                        SymbolSummary {
                            id: key_of(&pack.source.id, &stencil.id),
                            name: stencil.name.clone(),
                            width: stencil.width,
                            height: stencil.height,
                            path,
                            details,
                            filled: stencil.filled,
                        }
                    })
                    .collect(),
            })
            .collect()
    }
}

/// 全局符号库。
pub fn library() -> &'static RwLock<StencilLibrary> {
    static LIBRARY: OnceLock<RwLock<StencilLibrary>> = OnceLock::new();
    LIBRARY.get_or_init(|| RwLock::new(StencilLibrary::new()))
}

fn read<T>(reader: impl FnOnce(&StencilLibrary) -> T) -> T {
    let lock = library()
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    reader(&lock)
}

/// 按 `包/符号` 取符号；没装载返回 `None`（图形退回内置替身，不影响画布）。
pub fn lookup(key: &str) -> Option<Arc<StencilDef>> {
    read(|library| library.get(key))
}

/// 按 `包/符号` 一次取到符号和它声明的连接点（没声明是空表）；没装载返回 `None`。
/// 元素的几何来源（`shapes::Geometry::of`）用它：取轮廓与取连接点共用同一次读锁。
pub fn lookup_with_ports(key: &str) -> Option<(Arc<StencilDef>, Arc<[StencilPort]>)> {
    read(|library| {
        library.get(key).map(|stencil| {
            let ports = library
                .ports
                .get(key)
                .map_or_else(|| Arc::from(Vec::new()), Arc::clone);
            (stencil, ports)
        })
    })
}

/// 按 `包/符号` 取符号声明的连接点（单位框）；没装载返回 `None`，装载了但没声明返回空表。
#[allow(dead_code)] // 库级入口：按 `包/符号` 直接查声明（界面 / 工具用）；现在元素侧走 Geometry::of，只有测试在调
pub fn ports(key: &str) -> Option<Arc<[StencilPort]>> {
    read(|library| library.ports(key))
}

/// 按 `包/符号` 取换算到元素局部坐标的连接点（见 [`StencilDef::port_points`]）；没装载返回 `None`。
#[allow(dead_code)] // 库级入口：按 `包/符号` 直接查声明（界面 / 工具用）；现在元素侧走 Geometry::of，只有测试在调
pub fn port_points(key: &str, width: f64, height: f64) -> Option<Vec<PortPoint>> {
    read(|library| library.port_points(key, width, height))
}

/// 装载一个符号包到全局库。
pub fn register(pack: StencilPack) -> Result<usize, StencilError> {
    let mut lock = library()
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    lock.register(pack)
}

/// 给界面的目录：已装载的符号包，每个包一组。
pub fn catalog() -> Vec<SymbolGroup> {
    read(|library| library.groups())
}

/// 装载一个目录的结果。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct LoadReport {
    /// 装进去的包数与符号数。
    pub packs: usize,
    pub stencils: usize,
    /// 装不进去的包：`文件名：原因`。
    pub errors: Vec<String>,
}

/// 装载一个目录下的全部符号包（`*.json`，不递归）。坏掉的包跳过并记进报告，不影响其余的；
/// 目录不存在就什么都不装。
pub fn load_dir(dir: &Path) -> LoadReport {
    let mut report = LoadReport::default();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return report;
    };
    let mut paths: Vec<std::path::PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    paths.sort();
    for path in paths {
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let loaded = std::fs::read_to_string(&path)
            .map_err(|err| StencilError::Io(err.to_string()))
            .and_then(|json| StencilPack::parse(&json))
            .and_then(register);
        match loaded {
            Ok(count) => {
                report.packs += 1;
                report.stencils += count;
            }
            Err(err) => report.errors.push(format!("{name}：{err}")),
        }
    }
    report
}

/// 符号包的来源与许可。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PackSource {
    /// 来源标识（小写字母、数字、下划线）。
    pub id: String,
    /// 来源文件名。
    pub name: String,
    pub license: String,
    #[serde(default)]
    pub notice: String,
}

/// 符号随元素宽高拉伸，还是保持默认宽高比。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PackAspect {
    /// 随宽高拉伸。
    #[default]
    Variable,
    /// 等比缩放到放得下为止，再在元素里居中。
    Fixed,
}

/// 包里的一个符号。
///
/// 轮廓与细节线是单位框路径：`M L H V Q C A Z` 这些 SVG 命令，加上圆角矩形 `R x y w h arcsize`（五个数用空白分开）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StencilDef {
    /// 包内唯一的标识（小写字母、数字、下划线）。
    pub id: String,
    /// 显示名称（沿用来源里的名字，不翻译）。
    pub name: String,
    /// 默认宽高，也是单位框的基准。
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub aspect: PackAspect,
    /// 轮廓（单位框路径，可以由多个环组成），非空。
    pub outline: String,
    /// 细节线（单位框路径，可以有多条子路径），只描边不填充。
    #[serde(default)]
    pub details: String,
    /// 轮廓是否填充。
    #[serde(default)]
    pub filled: bool,
}

/// 读入或校验符号包时发现的问题。
#[derive(Debug, PartialEq, thiserror::Error)]
pub enum StencilError {
    #[error("符号包文件读不进来：{0}")]
    Io(String),
    #[error("符号包不是合法的 JSON 或结构不对：{0}")]
    Json(String),
    #[error(
        "符号包格式版本不对：读到 {found}，引擎认 {expected}（旧版本的包请用转换脚本重新转换，\
         新版本的包要先升级应用）"
    )]
    Schema { expected: u32, found: u32 },
    #[error("来源标识「{0}」不合法：只认小写字母、数字与下划线")]
    BadSourceId(String),
    #[error("符号「{0}」的标识不合法：只认小写字母、数字与下划线")]
    BadId(String),
    #[error("符号标识重复：{0}")]
    DuplicateId(String),
    #[error("符号「{0}」的默认宽高必须是有限的正数")]
    BadSize(String),
    #[error("符号「{0}」没有轮廓")]
    EmptyOutline(String),
    #[error("符号「{id}」的{field}不是合法路径：{reason}")]
    BadPath {
        id: String,
        field: &'static str,
        #[source]
        reason: path::PathError,
    },
    #[error("符号「{id}」的{field}里有非有限数（NaN 或无穷）")]
    NotFinite { id: String, field: &'static str },
    #[error("符号「{id}」的{field}里有带倾角的圆弧：单位框里的圆弧不能带倾角")]
    RotatedArc { id: String, field: &'static str },
    #[error("符号「{id}」的{field}里有半径不为正数的圆弧")]
    BadRadius { id: String, field: &'static str },
    #[error("符号「{id}」的{field}里的圆角矩形不合法：{reason}")]
    BadRoundRect {
        id: String,
        field: &'static str,
        reason: &'static str,
    },
}

impl StencilPack {
    /// 从 JSON 文本读入并校验；有任何问题都拒收。
    pub fn parse(json: &str) -> Result<Self, StencilError> {
        let pack: StencilPack =
            serde_json::from_str(json).map_err(|error| StencilError::Json(error.to_string()))?;
        pack.validate()?;
        Ok(pack)
    }

    /// 校验格式版本、标识唯一、默认尺寸，以及每条路径都是合法的单位框路径。
    pub fn validate(&self) -> Result<(), StencilError> {
        if self.schema != SCHEMA_VERSION {
            return Err(StencilError::Schema {
                expected: SCHEMA_VERSION,
                found: self.schema,
            });
        }
        if !is_id(&self.source.id) {
            return Err(StencilError::BadSourceId(self.source.id.clone()));
        }
        let mut ids = HashSet::new();
        for stencil in &self.stencils {
            if !is_id(&stencil.id) {
                return Err(StencilError::BadId(stencil.id.clone()));
            }
            if !ids.insert(stencil.id.as_str()) {
                return Err(StencilError::DuplicateId(stencil.id.clone()));
            }
            if !stencil.width.is_finite()
                || !stencil.height.is_finite()
                || stencil.width <= 0.0
                || stencil.height <= 0.0
            {
                return Err(StencilError::BadSize(stencil.id.clone()));
            }
            let (commands, round_rects) = check_path(stencil, "轮廓", &stencil.outline)?;
            // 轮廓要么有至少两个路径命令（起点 + 一段），要么是一个圆角矩形
            if commands < 2 && round_rects == 0 {
                return Err(StencilError::EmptyOutline(stencil.id.clone()));
            }
            check_path(stencil, "细节线", &stencil.details)?;
        }
        Ok(())
    }
}

impl StencilDef {
    /// 给定元素的宽高，算出轮廓与细节线（元素局部坐标，左上角为原点）。
    /// 宽高不是有限的正数时两条路径都为空。圆角矩形的圆角按缩放后的宽高算（短边 × arcsize%），
    /// 与内置圆角矩形走同一个圆弧函数。
    pub fn paths(&self, width: f64, height: f64) -> (String, String) {
        if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
            return (String::new(), String::new());
        }
        let (sx, sy, tx, ty) = self.placement(width, height);
        (
            expand(&self.outline, sx, sy, tx, ty),
            expand(&self.details, sx, sy, tx, ty),
        )
    }

    /// 把符号声明的连接点换算到元素局部坐标（左上角为原点，没算镜像与旋转）。
    /// 可拉伸的符号按元素框算，等比的符号按居中后的那一块算（与轮廓同一套摆放）。
    /// 带周界投影标记的点从符号中心穿过声明点打到轮廓上。
    pub fn port_points(&self, ports: &[StencilPort], width: f64, height: f64) -> Vec<PortPoint> {
        if ports.is_empty()
            || !width.is_finite()
            || !height.is_finite()
            || width <= 0.0
            || height <= 0.0
        {
            return Vec::new();
        }
        let (sx, sy, tx, ty) = self.placement(width, height);
        let center = Point::new(tx + sx / 2.0, ty + sy / 2.0);
        let geometry = shapes::Geometry::from(Arc::new(self.clone()));
        ports
            .iter()
            .map(|port| {
                let point = Point::new(tx + port.x * sx + port.dx, ty + port.y * sy + port.dy);
                PortPoint {
                    name: port.name.clone(),
                    point: if port.perimeter {
                        shapes::outline_hit(
                            geometry.clone(),
                            width,
                            height,
                            center,
                            point.sub(center),
                        )
                    } else {
                        point
                    },
                }
            })
            .collect()
    }

    /// 单位框 → 元素的缩放系数与偏移：可拉伸的符号铺满元素；等比的符号取较小的缩放并居中。
    fn placement(&self, width: f64, height: f64) -> (f64, f64, f64, f64) {
        match self.aspect {
            PackAspect::Variable => (width, height, 0.0, 0.0),
            PackAspect::Fixed => {
                let scale = (width / self.width).min(height / self.height);
                (
                    self.width * scale,
                    self.height * scale,
                    (width - self.width * scale) / 2.0,
                    (height - self.height * scale) / 2.0,
                )
            }
        }
    }
}

/// 单位框路径里的一个圆角矩形：`R x y w h arcsize`。
#[derive(Debug, Clone, Copy, PartialEq)]
struct UnitRoundRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    /// 圆角半径占短边的百分比。
    arcsize: f64,
}

/// 单位框路径切出来的一段：普通命令（原样交给路径解析器），或一个圆角矩形。
#[derive(Debug, PartialEq)]
enum Piece<'a> {
    Path(&'a str),
    RoundRect(UnitRoundRect),
}

/// 把单位框路径按圆角矩形切开：`R` 是本产品自己的命令，其余仍是 SVG 路径。
/// 出错原因直接进 [`StencilError::BadRoundRect`]。
fn pieces(d: &str) -> Result<Vec<Piece<'_>>, &'static str> {
    let bytes = d.as_bytes();
    let mut pieces = Vec::new();
    let mut start = 0;
    let mut at = 0;
    while at < bytes.len() {
        // 数字里不会出现 R（指数只用了 e / E），所以 R 一定是命令字母
        if bytes[at] != b'R' {
            at += 1;
            continue;
        }
        pieces.push(Piece::Path(&d[start..at]));
        let (rect, end) = read_round_rect(bytes, at + 1)?;
        pieces.push(Piece::RoundRect(rect));
        start = end;
        at = end;
    }
    pieces.push(Piece::Path(&d[start..]));
    Ok(pieces)
}

/// 从 `at` 起读圆角矩形的五个数（`x y w h arcsize`，空白或逗号分隔），返回它和读到的位置。
fn read_round_rect(bytes: &[u8], mut at: usize) -> Result<(UnitRoundRect, usize), &'static str> {
    const MISSING: &str = "R 后面要跟 5 个数（x y w h arcsize，用空白分开）";
    let mut values = [0.0; 5];
    for value in &mut values {
        while at < bytes.len() && (bytes[at].is_ascii_whitespace() || bytes[at] == b',') {
            at += 1;
        }
        let begin = at;
        while at < bytes.len()
            && matches!(bytes[at], b'0'..=b'9' | b'.' | b'+' | b'-' | b'e' | b'E')
        {
            at += 1;
        }
        let text = std::str::from_utf8(&bytes[begin..at]).map_err(|_| MISSING)?;
        *value = text.parse().map_err(|_| MISSING)?;
    }
    let [x, y, w, h, arcsize] = values;
    Ok((
        UnitRoundRect {
            x,
            y,
            w,
            h,
            arcsize,
        },
        at,
    ))
}

/// 把一条单位框路径展开成元素坐标：普通命令整体缩放平移；圆角矩形按缩放后的宽高重算圆角
/// （半径 = 短边 × arcsize%，最多到短边的一半），圆弧与内置圆角矩形同一个函数。
fn expand(d: &str, sx: f64, sy: f64, tx: f64, ty: f64) -> String {
    // 装载时已经校验过；真切不动就按普通路径缩放
    let Ok(pieces) = pieces(d) else {
        return path::emit(&path::scale_translate(&path::parse(d), sx, sy, tx, ty));
    };
    let mut out = String::new();
    let mut push = |commands: &[PathCmd]| {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&path::emit(commands));
    };
    for piece in &pieces {
        match piece {
            Piece::Path(text) if !text.trim().is_empty() => {
                push(&path::scale_translate(&path::parse(text), sx, sy, tx, ty));
            }
            Piece::RoundRect(rect) => {
                let x = rect.x * sx + tx;
                let y = rect.y * sy + ty;
                let w = rect.w * sx;
                let h = rect.h * sy;
                let radius = w.min(h) * rect.arcsize / 100.0;
                push(&path::scale_translate(
                    &path::parse(&shapes::round_rect_path(w, h, radius)),
                    1.0,
                    1.0,
                    x,
                    y,
                ));
            }
            Piece::Path(_) => {}
        }
    }
    out
}

fn is_id(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

/// 校验一条单位框路径，返回（普通命令数, 圆角矩形数）：语法要对，坐标都得是有限数，圆弧不带倾角、半径为正，
/// 圆角矩形的宽高是有限正数、位置与 arcsize 是有限数。
fn check_path(
    stencil: &StencilDef,
    field: &'static str,
    d: &str,
) -> Result<(usize, usize), StencilError> {
    let pieces = pieces(d).map_err(|reason| StencilError::BadRoundRect {
        id: stencil.id.clone(),
        field,
        reason,
    })?;
    let mut commands = 0;
    let mut round_rects = 0;
    for piece in &pieces {
        let bad_round_rect = |reason: &'static str| StencilError::BadRoundRect {
            id: stencil.id.clone(),
            field,
            reason,
        };
        match piece {
            Piece::Path(text) if !text.trim().is_empty() => {
                let cmds = path::parse_strict(text).map_err(|reason| StencilError::BadPath {
                    id: stencil.id.clone(),
                    field,
                    reason,
                })?;
                if cmds
                    .iter()
                    .flat_map(coordinates)
                    .any(|value| !value.is_finite())
                {
                    return Err(StencilError::NotFinite {
                        id: stencil.id.clone(),
                        field,
                    });
                }
                for cmd in &cmds {
                    if let PathCmd::Arc {
                        rx, ry, rotation, ..
                    } = *cmd
                    {
                        if rotation != 0.0 {
                            return Err(StencilError::RotatedArc {
                                id: stencil.id.clone(),
                                field,
                            });
                        }
                        if rx <= 0.0 || ry <= 0.0 {
                            return Err(StencilError::BadRadius {
                                id: stencil.id.clone(),
                                field,
                            });
                        }
                    }
                }
                commands += cmds.len();
            }
            Piece::RoundRect(rect) => {
                if !rect.x.is_finite() || !rect.y.is_finite() {
                    return Err(bad_round_rect("位置 x、y 必须是有限数"));
                }
                if !rect.w.is_finite() || !rect.h.is_finite() || rect.w <= 0.0 || rect.h <= 0.0 {
                    return Err(bad_round_rect("宽高必须是有限的正数"));
                }
                if !rect.arcsize.is_finite() || rect.arcsize < 0.0 {
                    return Err(bad_round_rect("arcsize 必须是有限的非负数"));
                }
                round_rects += 1;
            }
            Piece::Path(_) => {}
        }
    }
    Ok((commands, round_rects))
}

/// 一条命令里的全部数字（半径、倾角按坐标位对齐凑数，方便逐个检查）。
fn coordinates(cmd: &PathCmd) -> Vec<f64> {
    match *cmd {
        PathCmd::Move(point) | PathCmd::Line(point) => vec![point.x, point.y],
        PathCmd::Quad(control, point) => vec![control.x, control.y, point.x, point.y],
        PathCmd::Cubic(control_1, control_2, point) => vec![
            control_1.x,
            control_1.y,
            control_2.x,
            control_2.y,
            point.x,
            point.y,
        ],
        PathCmd::Arc {
            rx,
            ry,
            rotation,
            to,
            ..
        } => vec![rx, ry, rotation, to.x, to.y],
        PathCmd::Close => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stencil(id: &str, outline: &str, details: &str) -> StencilDef {
        StencilDef {
            id: id.to_string(),
            name: id.to_string(),
            width: 100.0,
            height: 50.0,
            aspect: PackAspect::Variable,
            outline: outline.to_string(),
            details: details.to_string(),
            filled: true,
        }
    }

    fn pack(stencils: Vec<StencilDef>) -> StencilPack {
        StencilPack {
            schema: SCHEMA_VERSION,
            generator: String::new(),
            source: PackSource {
                id: "flowchart".to_string(),
                name: "flowchart.xml".to_string(),
                license: "Apache-2.0".to_string(),
                notice: String::new(),
            },
            stencils,
        }
    }

    fn error_of(pack: &StencilPack) -> StencilError {
        pack.validate().expect_err("应被拒收")
    }

    /// 与转换脚本的产物同构的一个 v2 包：多环轮廓、圆角矩形、连接点。
    const V2_PACK: &str = r#"{
  "schema": 2,
  "generator": "edraw-mage convert-drawio-stencils",
  "source": { "id": "flowchart", "name": "flowchart.xml", "license": "Apache-2.0", "notice": "..." },
  "stencils": [
    {"id":"flowchart_card","name":"Card","width":98,"height":60,"aspect":"variable","outline":"M 0.1939 0 L 0.949 0 A 0.051 0.0833 0 0 1 1 0.0833 L 0 0.9167 Z","details":"","filled":true,"fill":"nonzero",
     "connections":[{"x":0.5,"y":0,"perimeter":false,"name":"N"},{"x":1,"y":0.5,"perimeter":false,"name":"E"}]},
    {"id":"flowchart_database","name":"Database","width":60,"height":60,"aspect":"fixed","outline":"M 0 0.8333 L 0 0.1667 A 0.5 0.1667 0 0 1 1 0.1667 L 1 0.8333 Z","details":"M 0 0.1667 A 0.5 0.1667 0 0 0 1 0.1667","filled":true},
    {"id":"flowchart_process","name":"Process","width":100,"height":100,"aspect":"variable","outline":"R 0 0 1 1 6","details":"","filled":true},
    {"id":"flowchart_rings","name":"Rings","width":100,"height":100,"aspect":"variable","outline":"M 0 0 L 1 0 L 1 1 Z M 0.25 0.25 L 0.25 0.75 L 0.75 0.75 L 0.75 0.25 Z","details":"M 0.1 0.9 L 0.9 0.9","filled":true}
  ]
}"#;

    #[test]
    fn reads_the_format_the_converter_writes() {
        let pack = StencilPack::parse(V2_PACK).expect("合法的包");
        assert_eq!(pack.schema, 2);
        assert_eq!(pack.stencils.len(), 4);
        assert_eq!(pack.stencils[1].aspect, PackAspect::Fixed);
        // 缺的可选字段有默认值
        assert_eq!(pack.stencils[0].details, "");
        assert!(pack.stencils[0].filled);
        // 多环轮廓原样读进来：环与环各走各的 M … Z，细节线按段保留
        assert_eq!(
            pack.stencils[3].outline,
            "M 0 0 L 1 0 L 1 1 Z M 0.25 0.25 L 0.25 0.75 L 0.75 0.75 L 0.75 0.25 Z"
        );
        // 写回 JSON 再读一遍还是同一个包，连接点也跟着回去
        let text = serde_json::to_string(&pack).expect("serialize");
        assert!(text.contains(r#""connections":[{"x":0.5,"y":0.0,"perimeter":false,"name":"N"}"#));
        assert!(text.contains(r#""fill":"nonzero""#));
        assert_eq!(StencilPack::parse(&text).expect("round trip"), pack);
        let again = StencilPack::parse(&text).expect("round trip");
        assert_eq!(declared_ports("flowchart", &again.stencils[0]).len(), 2);
        assert!(declared_ports("flowchart", &again.stencils[1]).is_empty());
    }

    #[test]
    fn rejects_broken_packs() {
        // 只认版本 2：版本 1 的旧包、比引擎新的包都拒收，原因里带上读到的与引擎认的版本
        for found in [1, 3, 99] {
            let mut broken = pack(vec![stencil("ok", "M 0 0 L 1 1", "")]);
            broken.schema = found;
            assert_eq!(
                error_of(&broken),
                StencilError::Schema { expected: 2, found }
            );
            let error = error_of(&broken).to_string();
            assert!(error.contains(&format!("读到 {found}")), "{error}");
            assert!(error.contains("引擎认 2"), "{error}");
        }
        assert!(
            StencilPack::parse(V2_PACK.replace("\"schema\": 2", "\"schema\": 1").as_str()).is_err(),
            "版本 1 的旧包要重新转换"
        );

        let mut broken = pack(vec![stencil("ok", "M 0 0 L 1 1", "")]);
        broken.source.id = "Flow Chart".to_string();
        assert_eq!(
            error_of(&broken),
            StencilError::BadSourceId("Flow Chart".into())
        );

        for id in ["", "Data-Base", "dataBase"] {
            assert_eq!(
                error_of(&pack(vec![stencil(id, "M 0 0 L 1 1", "")])),
                StencilError::BadId(id.to_string())
            );
        }

        assert_eq!(
            error_of(&pack(vec![
                stencil("twice", "M 0 0 L 1 1", ""),
                stencil("twice", "M 0 0 L 1 1", "")
            ])),
            StencilError::DuplicateId("twice".into())
        );

        for (width, height) in [(0.0, 50.0), (100.0, -1.0), (f64::NAN, 50.0)] {
            let mut bad = stencil("size", "M 0 0 L 1 1", "");
            bad.width = width;
            bad.height = height;
            assert_eq!(
                error_of(&pack(vec![bad])),
                StencilError::BadSize("size".into())
            );
        }

        assert_eq!(
            error_of(&pack(vec![stencil("none", "", "")])),
            StencilError::EmptyOutline("none".into())
        );
        assert_eq!(
            error_of(&pack(vec![stencil("dot", "M 0 0", "")])),
            StencilError::EmptyOutline("dot".into())
        );
        // 只有一个圆角矩形的轮廓是完整的
        assert!(pack(vec![stencil("rr", "R 0 0 1 1 6", "")])
            .validate()
            .is_ok());

        assert!(StencilPack::parse("{").is_err(), "不是 JSON");
        assert!(StencilPack::parse(r#"{"schema":2}"#).is_err(), "缺必填字段");
        // 填充规则只认 nonzero
        assert!(
            StencilPack::parse(
                r#"{"schema":2,"source":{"id":"er","name":"er.xml","license":"Apache-2.0"},
                    "stencils":[{"id":"er_card","name":"Card","width":50,"height":20,"outline":"M 0 0 L 1 1","fill":"evenodd"}]}"#
            )
            .is_err(),
            "别的填充规则读不进来"
        );
        // 连接点的坐标读不进来（不是数）也一样拒收
        assert!(
            StencilPack::parse(
                r#"{"schema":2,"source":{"id":"er","name":"er.xml","license":"Apache-2.0"},
                    "stencils":[{"id":"er_card","name":"Card","width":50,"height":20,"outline":"M 0 0 L 1 1",
                    "connections":[{"x":"wide","y":0,"perimeter":false,"name":"N"}]}]}"#
            )
            .is_err()
        );
    }

    #[test]
    fn rejects_paths_that_would_render_wrong() {
        for outline in ["M 0 0 X 1 1", "M 0 0 L 1", "0 0 L 1 1"] {
            assert!(matches!(
                error_of(&pack(vec![stencil("syntax", outline, "")])),
                StencilError::BadPath {
                    field: "轮廓", ..
                }
            ));
        }
        // 细节线出错也指名道姓
        assert!(matches!(
            error_of(&pack(vec![stencil(
                "syntax",
                "M 0 0 L 1 1",
                "M 0 0 L 1 1 Q 1"
            )])),
            StencilError::BadPath {
                field: "细节线",
                ..
            }
        ));
        assert_eq!(
            error_of(&pack(vec![stencil(
                "rotated",
                "M 0 0.5 A 0.5 0.5 30 0 1 1 0.5",
                ""
            )])),
            StencilError::RotatedArc {
                id: "rotated".into(),
                field: "轮廓"
            }
        );
        assert_eq!(
            error_of(&pack(vec![stencil(
                "zero",
                "M 0 0 L 1 1",
                "M 0 0.5 A 0 0.5 0 0 1 1 0.5"
            )])),
            StencilError::BadRadius {
                id: "zero".into(),
                field: "细节线"
            }
        );
        assert_eq!(
            error_of(&pack(vec![stencil("inf", "M 0 0 L 1e999 1", "")])),
            StencilError::NotFinite {
                id: "inf".into(),
                field: "轮廓"
            }
        );
    }

    #[test]
    fn rejects_broken_round_rects() {
        let cases = [
            ("M 0 0 L 1 1 Z R 0 0 1", "R 后面要跟 5 个数"),
            ("M 0 0 L 1 1 Z R 0 0 1 1 wide", "R 后面要跟 5 个数"),
            ("R 0 0 0 1 6", "宽高必须是有限的正数"),
            ("R 0 0 1 -1 6", "宽高必须是有限的正数"),
            ("R wide 0 1 1 6", "R 后面要跟 5 个数"),
            ("R 1e999 0 1 1 6", "位置 x、y 必须是有限数"),
            ("R 0 0 1 1 1e999", "arcsize 必须是有限的非负数"),
            ("R 0 0 1 1 -6", "arcsize 必须是有限的非负数"),
            // R 后面多出来的数没有命令带着：按普通路径的规矩报错
            ("R 0 0 1 1 6 20", "路径以数字开头"),
        ];
        for (outline, reason) in cases {
            let error = error_of(&pack(vec![stencil("rr", outline, "")]));
            assert!(error.to_string().contains(reason), "{outline} → {error}");
            if !reason.starts_with("路径") {
                assert!(
                    matches!(
                        &error,
                        StencilError::BadRoundRect {
                            field: "轮廓", ..
                        }
                    ),
                    "{outline} → {error}"
                );
            }
        }
        // 细节线里的圆角矩形同样查
        assert!(matches!(
            error_of(&pack(vec![stencil("rr", "M 0 0 L 1 1", "R 0 0 1 1 6 20")])),
            StencilError::BadPath {
                field: "细节线",
                ..
            }
        ));
        // 小写的 r 不是本产品的命令
        assert!(matches!(
            error_of(&pack(vec![stencil("rr", "r 0 0 1 1 6", "")])),
            StencilError::BadPath {
                field: "轮廓", ..
            }
        ));
    }

    #[test]
    fn variable_symbols_stretch_with_the_element() {
        let card = StencilPack::parse(
            r#"{"schema":2,"source":{"id":"er","name":"er.xml","license":"Apache-2.0"},
            "stencils":[{"id":"er_card","name":"Card","width":50,"height":20,
            "outline":"M 0.5 0 A 0.1 0.25 0 0 1 1 0.5 L 0 0.5 Z","details":"M 0.25 0 L 0.25 0.5"}]}"#,
        )
        .expect("合法的包")
        .stencils
        .remove(0);
        // 默认尺寸：单位框坐标各乘默认宽高；圆弧的两个半径分别缩放
        let (outline, details) = card.paths(50.0, 20.0);
        assert_eq!(outline, "M25 0 A5 5 0 0 1 50 10 L0 10 Z");
        assert_eq!(details, "M12.5 0 L12.5 10");
        // 放大一倍
        let (outline, _) = card.paths(100.0, 40.0);
        assert_eq!(outline, "M50 0 A10 10 0 0 1 100 20 L0 20 Z");
        // 拉伸成方的：圆弧变成椭圆弧
        let (outline, details) = card.paths(80.0, 80.0);
        assert_eq!(outline, "M40 0 A8 20 0 0 1 80 40 L0 40 Z");
        assert_eq!(details, "M20 0 L20 40");
    }

    #[test]
    fn round_rect_corners_follow_the_rendered_size() {
        let rr = stencil("process", "R 0 0 1 1 10", "");
        // 半径 = 短边 × arcsize%，圆弧是圆的：拉宽、拉高都不变形成椭圆角
        assert_eq!(
            rr.paths(200.0, 50.0).0,
            "M5 0 L195 0 A5 5 0 0 1 200 5 L200 45 A5 5 0 0 1 195 50 L5 50 A5 5 0 0 1 0 45 L0 5 A5 5 0 0 1 5 0 Z"
        );
        assert_eq!(
            rr.paths(50.0, 200.0).0,
            "M5 0 L45 0 A5 5 0 0 1 50 5 L50 195 A5 5 0 0 1 45 200 L5 200 A5 5 0 0 1 0 195 L0 5 A5 5 0 0 1 5 0 Z"
        );
        assert!(rr
            .paths(100.0, 100.0)
            .0
            .starts_with("M10 0 L90 0 A10 10 0 0 1 100 10"));
        // 半径最多到短边的一半
        let pill = stencil("pill", "R 0 0 1 1 50", "");
        assert_eq!(
            pill.paths(50.0, 50.0).0,
            "M25 0 L25 0 A25 25 0 0 1 50 25 L50 25 A25 25 0 0 1 25 50 L25 50 A25 25 0 0 1 0 25 L0 25 A25 25 0 0 1 25 0 Z"
        );
        assert_eq!(
            stencil("cap", "R 0 0 1 1 100", "").paths(50.0, 50.0).0,
            pill.paths(50.0, 50.0).0
        );

        // 带偏移的圆角矩形：框按宽高缩放平移，圆角按缩放后的短边算
        let offset = stencil("panel", "R 0.25 0.5 0.5 0.25 20", "");
        assert_eq!(
            offset.paths(100.0, 80.0).0,
            "M29 40 L71 40 A4 4 0 0 1 75 44 L75 56 A4 4 0 0 1 71 60 L29 60 A4 4 0 0 1 25 56 L25 44 A4 4 0 0 1 29 40 Z"
        );
        // 与普通命令混在一条路径里、命令后面不空格也认
        let mixed = stencil(
            "mixed",
            "R0 0 1 1 10M 0.5 0 L 0.5 1",
            "M 0 0 L 1 0 R 0 0 1 0.5 10",
        );
        assert_eq!(
            mixed.paths(10.0, 10.0),
            (
                "M1 0 L9 0 A1 1 0 0 1 10 1 L10 9 A1 1 0 0 1 9 10 L1 10 A1 1 0 0 1 0 9 L0 1 A1 1 0 0 1 1 0 Z M5 0 L5 10"
                    .to_string(),
                "M0 0 L10 0 M0.5 0 L9.5 0 A0.5 0.5 0 0 1 10 0.5 L10 4.5 A0.5 0.5 0 0 1 9.5 5 L0.5 5 A0.5 0.5 0 0 1 0 4.5 L0 0.5 A0.5 0.5 0 0 1 0.5 0 Z"
                    .to_string()
            )
        );
    }

    #[test]
    fn fixed_symbols_keep_their_ratio_and_center() {
        let mut badge = stencil("badge", "M 0 0 L 1 0 L 1 1 L 0 1 Z", "");
        badge.aspect = PackAspect::Fixed;
        // 默认是 100×50：塞进 200×100 的元素就是放大两倍、不用居中
        assert_eq!(badge.placement(200.0, 100.0), (200.0, 100.0, 0.0, 0.0));
        // 元素是细长的 300×50：按高度算只能放大一倍，宽度方向留出的 200 一半放左边
        assert_eq!(badge.placement(300.0, 50.0), (100.0, 50.0, 100.0, 0.0));
        // 元素是矮胖的 100×200：按宽度算，上下各留 75
        assert_eq!(badge.placement(100.0, 200.0), (100.0, 50.0, 0.0, 75.0));
        let (outline, _) = badge.paths(300.0, 50.0);
        assert_eq!(outline, "M100 0 L200 0 L200 50 L100 50 Z");
        // 圆角矩形跟着居中后的那一块走：200×50 的元素里符号占中间 100×50，圆角半径 5
        let mut rounded = stencil("rounded", "R 0 0 1 1 10", "");
        rounded.aspect = PackAspect::Fixed;
        assert_eq!(
            rounded.paths(200.0, 50.0).0,
            "M55 0 L145 0 A5 5 0 0 1 150 5 L150 45 A5 5 0 0 1 145 50 L55 50 A5 5 0 0 1 50 45 L50 5 A5 5 0 0 1 55 0 Z"
        );
    }

    #[test]
    fn multi_ring_outlines_expand_ring_by_ring() {
        let rings = stencil(
            "rings",
            "M 0 0 L 1 0 L 1 1 L 0 1 Z M 0.25 0.25 L 0.25 0.75 L 0.75 0.75 L 0.75 0.25 Z",
            "M 0.1 0.9 L 0.9 0.9 M 0.1 0.1 L 0.9 0.1",
        );
        let (outline, details) = rings.paths(100.0, 50.0);
        // 每个环自己的 M … Z，顺序与环绕方向原样保留
        assert_eq!(
            outline,
            "M0 0 L100 0 L100 50 L0 50 Z M25 12.5 L25 37.5 L75 37.5 L75 12.5 Z"
        );
        assert_eq!(details, "M10 45 L90 45 M10 5 L90 5");
    }

    #[test]
    fn useless_element_sizes_yield_no_paths() {
        let card = stencil("card", "M 0 0 L 1 1", "M 0 0 L 0 1");
        for (width, height) in [(0.0, 10.0), (10.0, -1.0), (f64::INFINITY, 10.0)] {
            assert_eq!(card.paths(width, height), (String::new(), String::new()));
        }
    }

    /// 带连接点的一个包：可拉伸的卡片（含绝对偏移）、等比的圆（含周界投影）、没声明连接点的线条。
    /// 库与转交表是进程级的，用例之间靠包标识区分。
    fn port_pack(id: &str) -> String {
        PORT_PACK.replace("ports_demo", id)
    }

    const PORT_PACK: &str = r#"{"schema":2,"source":{"id":"ports_demo","name":"ports.xml","license":"Apache-2.0"},
        "stencils":[
          {"id":"card","name":"Card","width":98,"height":60,"aspect":"variable","outline":"M 0 0 L 1 0 L 1 1 L 0 1 Z","details":"","filled":true,
           "connections":[{"x":0.5,"y":0,"perimeter":false,"name":"N"},{"x":1,"y":0.5,"perimeter":false,"name":"E"},
                          {"x":1,"y":1,"perimeter":false,"name":"SE","dx":-8,"dy":4}]},
          {"id":"dot","name":"Dot","width":40,"height":40,"aspect":"fixed","outline":"M 0 0.5 A 0.5 0.5 0 1 1 1 0.5 A 0.5 0.5 0 1 1 0 0.5 Z","details":"","filled":true,
           "connections":[{"x":1,"y":1,"perimeter":true,"name":"diag"}]},
          {"id":"bare","name":"Bare","width":10,"height":10,"aspect":"variable","outline":"M 0 0 L 1 1","details":"","filled":false}
        ]}"#;

    fn named(points: &[PortPoint]) -> Vec<(&str, (f64, f64))> {
        points
            .iter()
            .map(|port| (port.name.as_str(), (port.point.x, port.point.y)))
            .collect()
    }

    #[test]
    fn declared_ports_reach_the_library_and_map_to_element_coordinates() {
        let pack = StencilPack::parse(&port_pack("ports_demo")).expect("合法的包");
        assert_eq!(register(pack.clone()).expect("装载"), 3);
        assert_eq!(FILL_RULE, FillRule::Nonzero);

        // 声明原样取到（单位框）；没声明连接点的符号是空表，没装载的符号是 None
        let card_ports = ports("ports_demo/card").expect("已装载");
        assert_eq!(card_ports.len(), 3);
        assert_eq!(card_ports[2].dx, -8.0);
        assert!(!card_ports[2].perimeter);
        assert!(ports("ports_demo/bare").expect("已装载").is_empty());
        assert!(ports("ports_demo/none").is_none());

        // 可拉伸的符号：比例坐标乘元素宽高，绝对偏移原样加上
        let points = port_points("ports_demo/card", 196.0, 120.0).expect("已装载");
        assert_eq!(
            named(&points),
            [
                ("N", (98.0, 0.0)),
                ("E", (196.0, 60.0)),
                ("SE", (188.0, 124.0)),
            ]
        );
        // 放大一倍：比例坐标跟着放大，绝对偏移不变
        let points = port_points("ports_demo/card", 392.0, 240.0).expect("已装载");
        assert_eq!(named(&points)[2], ("SE", (384.0, 244.0)));

        // 等比的符号按居中后的那一块算：80×40 的元素里圆占中间 40×40；
        // 带周界投影的点从圆心穿过声明点 (1, 1) 打到圆上
        let points = port_points("ports_demo/dot", 80.0, 40.0).expect("已装载");
        let (name, (x, y)) = named(&points)[0];
        assert_eq!(name, "diag");
        // 投影落在展平后的折线上（每 12° 一段），和真圆差不到一个弦高
        let expected = 20.0 / 2f64.sqrt();
        assert!((x - (40.0 + expected)).abs() < 0.2, "{x}");
        assert!((y - (20.0 + expected)).abs() < 0.2, "{y}");
        assert!(x > 50.0 && y > 30.0, "投影要落在声明点所在的象限：{x} {y}");

        // 没声明连接点、元素尺寸非法：都是空
        assert_eq!(port_points("ports_demo/bare", 10.0, 10.0), Some(Vec::new()));
        assert!(port_points("ports_demo/none", 10.0, 10.0).is_none());
        let dot = lookup("ports_demo/dot").expect("已装载");
        assert!(dot
            .port_points(&ports("ports_demo/dot").expect("已装载"), 0.0, 10.0)
            .is_empty());
        // 库上的入口与全局入口一致
        assert_eq!(
            read(|library| library.port_points("ports_demo/card", 98.0, 60.0)),
            port_points("ports_demo/card", 98.0, 60.0)
        );

        // 导入流程是「读入 → 写回文件 → 登记」：写回的 JSON 里连接点还在，读回来一样
        let written = serde_json::to_string_pretty(&pack).expect("写回");
        let reread = StencilPack::parse(&written).expect("读回");
        assert_eq!(
            ports_of(&reread, "card").expect("声明"),
            card_ports.to_vec()
        );
        assert!(written.contains("\"name\": \"diag\""), "{written}");
    }

    /// 读一个包但先不登记，取它声明的连接点（转交表里的）。
    fn ports_of(pack: &StencilPack, id: &str) -> Option<Vec<StencilPort>> {
        pack.stencils
            .iter()
            .find(|def| def.id == id)
            .map(|def| declared_ports(&pack.source.id, def).to_vec())
    }

    #[test]
    fn a_later_read_of_the_same_ids_does_not_leak_ports_into_older_values() {
        let first = StencilPack::parse(&port_pack("ports_stale")).expect("合法的包");
        // 同一个包标识、同一个符号标识，轮廓与连接点都换了
        let second = StencilPack::parse(
            &port_pack("ports_stale")
                .replace("M 0 0 L 1 0 L 1 1 L 0 1 Z", "M 0 0 L 1 1 L 0 1 Z")
                .replace(r#""name":"N""#, r#""name":"NN""#),
        )
        .expect("合法的包");
        assert_eq!(ports_of(&second, "card").expect("声明")[0].name, "NN");
        // 先读进来的旧值：定义对不上，不带后来那份的连接点
        assert!(ports_of(&first, "card").expect("声明").is_empty());
        let written = serde_json::to_string(&first).expect("写回");
        assert!(!written.contains(r#""name":"SE""#), "{written}");
        assert!(!written.contains(r#""name":"NN""#), "{written}");
        // 按字面量构造的包同样没有连接点，登记后取到的是空表
        let literal = pack(vec![stencil("box", "M 0 0 L 1 1", "")]);
        assert_eq!(register(literal).expect("装载"), 1);
        assert!(ports("flowchart/box").expect("已装载").is_empty());
        // 新值登记后，连接点跟着新值走
        assert_eq!(register(second).expect("装载"), 3);
        assert_eq!(ports("ports_stale/card").expect("已装载")[0].name, "NN");
    }
}
