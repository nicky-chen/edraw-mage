//! 符号目录：内置符号的分类、默认尺寸与缩略图路径；已装载的符号包；导入符号包。

use tauri::State;

use crate::engine::dto::{StencilImportReport, StencilImportRequest};
use crate::engine::shapes::{self, SymbolGroup};
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

/// 符号目录（按分类分组）：内置符号的五类在前，已装载的符号包各一组排在后面。
pub fn handle_symbol_catalog() -> Vec<SymbolGroup> {
    let mut groups = shapes::catalog();
    groups.extend(crate::engine::stencil::catalog());
    groups
}

#[tauri::command]
pub fn symbol_catalog() -> AppResult<Vec<SymbolGroup>> {
    Ok(handle_symbol_catalog())
}

/// 导入一个符号包：按引擎的定义校验 → 存进符号包目录（配了的话）→ 登进全局库。
/// 同一标识的包装过就替换。先落盘再登记：写不进去就什么都不改。
/// 落盘先写临时文件再改名：写一半失败不会留下一个坏包顶掉同标识的好包。
pub fn handle_stencil_import(
    state: &mut EngineState,
    req: StencilImportRequest,
) -> AppResult<StencilImportReport> {
    let pack = crate::engine::stencil::StencilPack::parse(&req.json)
        .map_err(|error| AppError::InvalidInput(error.to_string()))?;
    let mut persisted = false;
    if let Some(dir) = &state.stencils_dir {
        std::fs::create_dir_all(dir)
            .map_err(|error| AppError::Io(format!("符号包目录建不出来：{error}")))?;
        let path = dir.join(format!("{}.json", pack.source.id));
        let staging = dir.join(format!("{}.json.tmp", pack.source.id));
        let json = serde_json::to_string_pretty(&pack)?;
        std::fs::write(&staging, json)
            .map_err(|error| AppError::Io(format!("{}：{error}", staging.display())))?;
        if let Err(error) = std::fs::rename(&staging, &path) {
            std::fs::remove_file(&staging).ok();
            return Err(AppError::Io(format!("{}：{error}", path.display())));
        }
        persisted = true;
    }
    let stencils = crate::engine::stencil::register(pack.clone())
        .map_err(|error| AppError::InvalidInput(error.to_string()))?;
    Ok(StencilImportReport {
        id: pack.source.id,
        name: pack.source.name,
        stencils,
        persisted,
    })
}

#[tauri::command]
pub fn stencil_import(
    state: State<'_, SharedState>,
    req: StencilImportRequest,
) -> AppResult<StencilImportReport> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_stencil_import(&mut guard, req)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_lists_every_symbol_with_a_drawable_thumbnail() {
        // 只数内置符号：符号包的分组在下面的用例里单独验
        let groups: Vec<SymbolGroup> = handle_symbol_catalog()
            .into_iter()
            .filter(|group| !group.category.starts_with("pack/"))
            .collect();
        let total: usize = groups.iter().map(|group| group.symbols.len()).sum();
        assert_eq!(total, shapes::ALL.len());
        for group in &groups {
            for symbol in &group.symbols {
                assert!(!symbol.path.is_empty());
                let def = shapes::ALL
                    .iter()
                    .find(|def| def.kind.id() == symbol.id)
                    .expect("内置符号");
                assert_eq!(
                    (symbol.width, symbol.height),
                    (def.width, def.height),
                    "目录里的默认尺寸要与符号表一致"
                );
                assert_eq!(symbol.filled, def.filled);
            }
        }
    }

    #[test]
    fn loaded_stencil_packs_join_the_catalog_and_can_be_inserted() {
        let groups_before = handle_symbol_catalog();
        let builtin_count = groups_before
            .iter()
            .filter(|group| !group.category.starts_with("pack/"))
            .count();
        let pack = crate::engine::stencil::StencilPack {
            schema: crate::engine::stencil::SCHEMA_VERSION,
            generator: String::new(),
            source: crate::engine::stencil::PackSource {
                id: "demo".to_string(),
                name: "演示符号".to_string(),
                license: "Apache-2.0".to_string(),
                notice: String::new(),
            },
            stencils: vec![crate::engine::stencil::StencilDef {
                id: "hex".to_string(),
                name: "六边形".to_string(),
                width: 100.0,
                height: 80.0,
                aspect: crate::engine::stencil::PackAspect::Variable,
                // 路径写在单位框里（0–1）
                outline: "M0 0.5 L0.25 0 L0.75 0 L1 0.5 L0.75 1 L0.25 1 Z".to_string(),
                details: "M0.25 0.5 L0.75 0.5".to_string(),
                filled: true,
            }],
        };
        assert_eq!(crate::engine::stencil::register(pack).expect("装载"), 1);

        // 目录多出这一组（排在内置分类后面）：组标识带 pack/ 前缀、组名是包名、符号名来自包里
        let groups = handle_symbol_catalog();
        let builtin_after = groups
            .iter()
            .filter(|group| !group.category.starts_with("pack/"))
            .count();
        assert_eq!(builtin_after, builtin_count);
        let at = groups
            .iter()
            .position(|group| group.category == "pack/demo")
            .expect("符号包分组");
        assert!(at >= builtin_count, "符号包排在内置分类之后");
        let pack = groups[at].clone();
        assert_eq!(pack.category, "pack/demo");
        assert_eq!(pack.name, "演示符号");
        assert_eq!(pack.symbols[0].id, "demo/hex");
        assert_eq!(pack.symbols[0].name, "六边形");
        assert!(pack.symbols[0].path.starts_with("M0 40"));

        // 插进页面：轮廓与细节线取自符号包，默认有填充
        let mut state = crate::store::EngineState::in_memory();
        super::super::doc::handle_doc_new(&mut state, crate::engine::dto::NewDocRequest::default())
            .expect("新建");
        let scene = crate::commands::edit::handle_element_insert(
            &mut state,
            crate::engine::dto::InsertShapeRequest {
                shape: crate::engine::model::ShapeKind::Rectangle,
                x: 100.0,
                y: 100.0,
                width: 200.0,
                height: 160.0,
                zoom: 1.0,
                within: None,
                stencil: Some("demo/hex".to_string()),
            },
        )
        .expect("插入符号");
        assert_eq!(scene.items.len(), 1);
        let item = &scene.items[0];
        assert_eq!(
            item.path.as_deref(),
            Some("M0 80 L50 0 L150 0 L200 80 L150 160 L50 160 Z")
        );
        assert_eq!(item.detail_path.as_deref(), Some("M50 80 L150 80"));
        assert_eq!(item.fill.as_deref(), Some("#ffffff"));
        assert_eq!(item.shape, None, "符号包符号不在内置形状菜单里标当前值");
        assert_eq!(
            item.stencil.as_deref(),
            Some("demo/hex"),
            "当前值靠包里的标识标"
        );
        // 拾取：点在六边形里命中，点在四角的空白处不命中
        let id = &item.id;
        let page = &state.editor.as_ref().expect("编辑器").doc.pages[0];
        let element = page
            .elements
            .iter()
            .find(|e| e.base().id == *id)
            .expect("元素");
        let hit = |x: f64, y: f64| {
            crate::commands::edit::hit_element(
                page,
                element,
                crate::engine::geom::Point::new(x, y),
                1.0,
            )
        };
        assert!(hit(200.0, 180.0));
        assert!(!hit(102.0, 102.0), "左上角在六边形外");
        // 没装载的符号：拒绝插入
        let err = crate::commands::edit::handle_element_insert(
            &mut state,
            crate::engine::dto::InsertShapeRequest {
                shape: crate::engine::model::ShapeKind::Rectangle,
                x: 0.0,
                y: 0.0,
                width: 10.0,
                height: 10.0,
                zoom: 1.0,
                within: None,
                stencil: Some("nope/ghost".to_string()),
            },
        )
        .expect_err("没装载");
        assert!(matches!(err, crate::error::AppError::NotFound(_)));
        // 落库再读回：符号引用还在
        crate::commands::commit_autosave(&mut state).expect("落库");
        let doc_id = state.editor.as_ref().expect("编辑器").doc.id.clone();
        let stored = state
            .db
            .load_document(&doc_id)
            .expect("读库")
            .expect("在库");
        let crate::engine::model::Element::Shape(shape) = &stored.pages[0].elements[0] else {
            panic!("读回的应是图形");
        };
        assert_eq!(shape.base.id.as_str(), id.as_str());
        assert_eq!(
            shape.stencil.as_deref(),
            Some("demo/hex"),
            "符号引用跟着落库"
        );
    }

    /** 每个用例自己的符号包目录（临时目录下随机名），用完删掉。 */
    struct TempDir(std::path::PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            Self(std::env::temp_dir().join(format!("edraw-import-{tag}-{}", uuid::Uuid::new_v4())))
        }

        fn path(&self) -> std::path::PathBuf {
            self.0.clone()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }

    const BOX_STENCIL: &str = r#"{"id":"box","name":"方框","width":80.0,"height":60.0,"aspect":"variable","outline":"M0 0 H1 V1 H0 Z","details":"","filled":true}"#;
    const DOT_STENCIL: &str = r#"{"id":"dot","name":"点","width":10.0,"height":10.0,"aspect":"fixed","outline":"M0 0 H1 V1 H0 Z","details":"","filled":true}"#;

    /** 一个合法的符号包 JSON：来源标识是 `id`，里面放 `stencils` 这几个符号。 */
    fn pack_json(id: &str, stencils: &[&str]) -> String {
        format!(
            r#"{{"schema":1,"source":{{"id":"{id}","name":"导入的包","license":"","notice":""}},"stencils":[{}]}}"#,
            stencils.join(",")
        )
    }

    fn one_pack(id: &str) -> String {
        pack_json(id, &[BOX_STENCIL])
    }

    #[test]
    fn importing_a_pack_writes_it_into_the_stencils_dir_and_registers_it() {
        // 目录还不存在（连同上级）：导入时建出来
        let dir = TempDir::new("stored");
        let path = dir.path().join("nested").join("stencils");
        let mut state = crate::store::EngineState::in_memory().with_stencils_dir(&path);
        let report = handle_stencil_import(
            &mut state,
            StencilImportRequest {
                json: one_pack("stored_pack"),
            },
        )
        .expect("导入");

        assert_eq!(
            report,
            StencilImportReport {
                id: "stored_pack".to_string(),
                name: "导入的包".to_string(),
                stencils: 1,
                persisted: true,
            }
        );
        // 文件名是包标识；写进去的还能按同一套规则读回来
        let written = std::fs::read_to_string(path.join("stored_pack.json")).expect("落盘");
        let pack = crate::engine::stencil::StencilPack::parse(&written).expect("读回");
        assert_eq!(pack.source.id, "stored_pack");
        // 目录里多出这一组，能按 `包/符号` 取到
        let groups = handle_symbol_catalog();
        let group = groups
            .iter()
            .find(|group| group.category == "pack/stored_pack")
            .expect("分组");
        assert_eq!(group.symbols[0].id, "stored_pack/box");
        assert!(crate::engine::stencil::lookup("stored_pack/box").is_some());
    }

    #[test]
    fn importing_without_a_stencils_dir_registers_for_this_run_only() {
        let mut state = crate::store::EngineState::in_memory();
        let report = handle_stencil_import(
            &mut state,
            StencilImportRequest {
                json: one_pack("run_only"),
            },
        )
        .expect("导入");
        assert!(!report.persisted, "没配目录就不落盘");
        assert!(crate::engine::stencil::lookup("run_only/box").is_some());
    }

    #[test]
    fn importing_the_same_pack_id_replaces_the_earlier_one() {
        let dir = TempDir::new("replace");
        let mut state = crate::store::EngineState::in_memory().with_stencils_dir(dir.path());
        handle_stencil_import(
            &mut state,
            StencilImportRequest {
                json: one_pack("twice"),
            },
        )
        .expect("第一次导入");
        // 同一标识再导一次（这次两个符号）：替换前一份
        let twice = pack_json("twice", &[BOX_STENCIL, DOT_STENCIL]);
        let report = handle_stencil_import(&mut state, StencilImportRequest { json: twice })
            .expect("第二次导入");
        assert_eq!(report.stencils, 2);
        // 目录里只有这一组，不是两组同名包
        let groups = handle_symbol_catalog();
        let matching: Vec<&SymbolGroup> = groups
            .iter()
            .filter(|group| group.category == "pack/twice")
            .collect();
        assert_eq!(matching.len(), 1);
        assert_eq!(matching[0].symbols.len(), 2);
        assert_eq!(
            std::fs::read_dir(dir.path()).expect("目录").count(),
            1,
            "同一个包只占一个文件"
        );
    }

    #[test]
    fn a_broken_pack_is_rejected_and_leaves_nothing_behind() {
        let dir = TempDir::new("broken");
        let path = dir.path();
        let mut state = crate::store::EngineState::in_memory().with_stencils_dir(&path);
        let broken = [
            "不是 JSON".to_string(),
            // 格式版本不对
            pack_json("bad_schema", &[BOX_STENCIL]).replace(r#""schema":1"#, r#""schema":99"#),
            // 来源标识不合法
            one_pack("Bad-Id"),
            // 没有轮廓
            pack_json(
                "no_outline",
                &[
                    r#"{"id":"box","name":"方框","width":80.0,"height":60.0,"aspect":"variable","outline":"","details":"","filled":true}"#,
                ],
            ),
        ];
        for json in broken {
            let error = handle_stencil_import(&mut state, StencilImportRequest { json })
                .expect_err("坏的包应拒收");
            assert_eq!(error.code(), "invalid_input", "{error}");
        }
        assert!(!path.exists(), "拒收的包不该落盘，目录也不建");
        for id in ["bad_schema", "no_outline"] {
            assert!(
                crate::engine::stencil::lookup(&format!("{id}/box")).is_none(),
                "拒收的包不该登记：{id}"
            );
        }
    }

    #[test]
    fn a_pack_that_cannot_be_saved_is_not_registered_either() {
        // 符号包目录建不出来：它的上级是个文件
        let dir = TempDir::new("unwritable");
        std::fs::create_dir_all(dir.path()).expect("临时目录");
        let blocker = dir.path().join("blocker");
        std::fs::write(&blocker, b"not a directory").expect("造一个挡路的文件");
        let mut state =
            crate::store::EngineState::in_memory().with_stencils_dir(blocker.join("stencils"));
        let error = handle_stencil_import(
            &mut state,
            StencilImportRequest {
                json: one_pack("unsaved"),
            },
        )
        .expect_err("存不进去应报错");
        assert_eq!(error.code(), "io", "{error}");
        assert!(
            crate::engine::stencil::lookup("unsaved/box").is_none(),
            "存不进去就不登记"
        );
    }
}
