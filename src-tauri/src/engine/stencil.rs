//! 外部符号包：开发工具链（`scripts/convert-drawio-stencils.mjs`）把 drawio 的内置符号库转成 JSON，
//! 引擎按这里的定义读取、校验，并在给定尺寸下展开成路径。
//!
//! 符号包里的路径写在「单位框」里：轮廓与细节线的坐标以符号的默认宽高为单位（x 除以默认宽、y 除以默认高），
//! 用的时候 x 乘宽、y 乘高。圆弧一律不带倾角（带倾角的在转换时已经展平），宽高分别缩放半径也不会歪。
//! `aspect = fixed` 的符号等比缩放后居中，其余随宽高拉伸。
//!
//! 运行时装载：启动时从符号包目录（桌面端是应用数据目录下的 `stencils/`，联调桥用 `--stencils` 指定）
//! 把包登进全局的 [`StencilLibrary`]；文档里的图形用 `包/符号` 引用它们。开发工具链
//! `edraw-mage --check-stencils <包.json>` 用同一套校验，并把每个符号按默认尺寸展开一次。

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, OnceLock, RwLock};

use serde::{Deserialize, Serialize};

use crate::engine::shapes::path::{self, PathCmd};
use crate::engine::shapes::{SymbolGroup, SymbolSummary};

/// 符号包的格式版本（`schema`）：改了结构就升版，旧包直接拒收。
pub const SCHEMA_VERSION: u32 = 1;

/// 一个符号包：由一个来源（比如 drawio 的一个符号集）转出来的一批符号。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StencilPack {
    pub schema: u32,
    #[serde(default)]
    pub generator: String,
    pub source: PackSource,
    pub stencils: Vec<StencilDef>,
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
        let stencils: Vec<Arc<StencilDef>> = pack.stencils.into_iter().map(Arc::new).collect();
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
    /// 轮廓（单位框路径），非空。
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
    #[error("符号包格式版本不对：读到 {found}，引擎认 {expected}")]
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
            if check_path(stencil, "轮廓", &stencil.outline)?.len() < 2 {
                return Err(StencilError::EmptyOutline(stencil.id.clone()));
            }
            check_path(stencil, "细节线", &stencil.details)?;
        }
        Ok(())
    }
}

impl StencilDef {
    /// 给定元素的宽高，算出轮廓与细节线（元素局部坐标，左上角为原点）。
    /// 宽高不是有限的正数时两条路径都为空。
    pub fn paths(&self, width: f64, height: f64) -> (String, String) {
        if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
            return (String::new(), String::new());
        }
        let (sx, sy, tx, ty) = self.placement(width, height);
        let scale = |d: &str| {
            if d.is_empty() {
                return String::new();
            }
            // 装载时已经校验过是合法路径
            path::emit(&path::scale_translate(&path::parse(d), sx, sy, tx, ty))
        };
        (scale(&self.outline), scale(&self.details))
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

fn is_id(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

/// 校验一条单位框路径，返回解析出的命令：语法要对，坐标都得是有限数，圆弧不带倾角、半径为正。
fn check_path(
    stencil: &StencilDef,
    field: &'static str,
    d: &str,
) -> Result<Vec<PathCmd>, StencilError> {
    let cmds = path::parse_strict(d).map_err(|reason| StencilError::BadPath {
        id: stencil.id.clone(),
        field,
        reason,
    })?;
    let mut numbers = cmds.iter().flat_map(coordinates);
    if numbers.any(|value| !value.is_finite()) {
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
    Ok(cmds)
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

    #[test]
    fn reads_the_format_the_converter_writes() {
        let pack = StencilPack::parse(
            r#"{
  "schema": 1,
  "generator": "edraw-mage convert-drawio-stencils",
  "source": { "id": "flowchart", "name": "flowchart.xml", "license": "Apache-2.0", "notice": "..." },
  "stencils": [
    {"id":"flowchart_card","name":"Card","width":98,"height":60,"aspect":"variable","outline":"M 0.1939 0 L 0.949 0 A 0.051 0.0833 0 0 1 1 0.0833 L 0 0.9167 Z","details":"","filled":true},
    {"id":"flowchart_database","name":"Database","width":60,"height":60,"aspect":"fixed","outline":"M 0 0.8333 L 0 0.1667 A 0.5 0.1667 0 0 1 1 0.1667 L 1 0.8333 Z","details":"M 0 0.1667 A 0.5 0.1667 0 0 0 1 0.1667","filled":true}
  ]
}"#,
        )
        .expect("合法的包");
        assert_eq!(pack.stencils.len(), 2);
        assert_eq!(pack.stencils[1].aspect, PackAspect::Fixed);
        // 缺的可选字段有默认值
        assert_eq!(pack.stencils[0].details, "");
        assert!(pack.stencils[0].filled);
        // 写回 JSON 再读一遍还是同一个包
        let text = serde_json::to_string(&pack).expect("serialize");
        assert_eq!(StencilPack::parse(&text).expect("round trip"), pack);
    }

    #[test]
    fn rejects_broken_packs() {
        let mut broken = pack(vec![stencil("ok", "M 0 0 L 1 1", "")]);
        broken.schema = 2;
        assert_eq!(
            error_of(&broken),
            StencilError::Schema {
                expected: 1,
                found: 2
            }
        );

        broken = pack(vec![stencil("ok", "M 0 0 L 1 1", "")]);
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

        assert!(StencilPack::parse("{").is_err(), "不是 JSON");
        assert!(StencilPack::parse(r#"{"schema":1}"#).is_err(), "缺必填字段");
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
    fn variable_symbols_stretch_with_the_element() {
        let card = StencilPack::parse(
            r#"{"schema":1,"source":{"id":"er","name":"er.xml","license":"Apache-2.0"},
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
    }

    #[test]
    fn useless_element_sizes_yield_no_paths() {
        let card = stencil("card", "M 0 0 L 1 1", "M 0 0 L 0 1");
        for (width, height) in [(0.0, 10.0), (10.0, -1.0), (f64::INFINITY, 10.0)] {
            assert_eq!(card.paths(width, height), (String::new(), String::new()));
        }
    }
}
