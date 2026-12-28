//! 符号目录：内置符号的分类、默认尺寸与缩略图路径；已装载的符号包；导入符号包；「我的库」（把画布上的
//! 图形存成符号）。

use tauri::State;

use crate::engine::dto::{
    LibraryEdit, StencilImportReport, StencilImportRequest, SymbolRemoveRequest, SymbolSaveReport,
    SymbolSaveRequest,
};
use crate::engine::shapes::{self, SymbolGroup};
use crate::engine::stencil;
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
pub fn handle_stencil_import(
    state: &mut EngineState,
    req: StencilImportRequest,
) -> AppResult<StencilImportReport> {
    let pack = stencil::StencilPack::parse(&req.json)
        .map_err(|error| AppError::InvalidInput(error.to_string()))?;
    if stencil::reserved(&pack.source.id) {
        return Err(AppError::InvalidInput("此标识用于内置或本地符号库".into()));
    }
    let mut persisted = false;
    if let Some(dir) = &state.stencils_dir {
        let json = serde_json::to_string_pretty(&pack)?;
        stencil::write_pack_file(dir, &pack.source.id, &json).map_err(AppError::Io)?;
        persisted = true;
    }
    let stencils = stencil::register(pack.clone())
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

/// 选区里那个能存成符号的图形：必须恰好选中一个图形，并且不在组合里。连接线、文本框、组合成员、
/// 多选一律拒收并说明原因；选区里有当前页上没有的元素报找不到。
fn symbol_of_selection(
    page: &crate::engine::model::Page,
    ids: &[String],
    name: &str,
) -> AppResult<stencil::StencilDef> {
    use crate::engine::model::Element;

    let [id] = ids else {
        return Err(AppError::InvalidInput(if ids.is_empty() {
            "没有选中图形：请先在画布上选中一个图形".to_string()
        } else {
            "只能把一个图形存成符号：请只选中一个图形".to_string()
        }));
    };
    let element = page
        .elements
        .iter()
        .find(|element| element.base().id == *id)
        .ok_or_else(|| AppError::NotFound(format!("元素 {id} 不存在")))?;
    // 拒收的原因；是能存的图形就直接返回它的符号
    let reason = match element {
        Element::Shape(shape) => {
            let base = &shape.base;
            let positive = |value: f64| value.is_finite() && value > 0.0;
            if base.group_id.is_some() {
                "组合里的图形不能存成符号：请先取消组合"
            } else if !positive(base.width) || !positive(base.height) {
                "图形的宽高都得是正数才能存成符号"
            } else {
                return Ok(stencil::symbol_from_shape(shape, name));
            }
        }
        Element::Connector(_) => "连接线不能存成符号",
        Element::Text(_) => "文本框不能存成符号：请选中一个图形",
        Element::Image(_) => "图片不能存成符号：请选中一个图形",
    };
    Err(AppError::InvalidInput(reason.to_string()))
}

fn persist_library(state: &EngineState, pack: stencil::StencilPack) -> AppResult<String> {
    let id = pack.source.id.clone();
    let name = pack.source.name.trim();
    if !id.starts_with(stencil::LOCAL_PREFIX) || name.is_empty() || name.chars().count() > 100 {
        return Err(AppError::InvalidInput("无效的本地符号库".into()));
    }
    pack.validate()
        .map_err(|e| AppError::InvalidInput(e.to_string()))?;
    state.db.put_library(&pack)?;
    stencil::register(pack).map_err(|e| AppError::InvalidInput(e.to_string()))?;
    Ok(id)
}

pub fn handle_library_edit(state: &mut EngineState, req: LibraryEdit) -> AppResult<String> {
    let pack = match req {
        LibraryEdit::EditSymbol {
            id,
            symbol,
            name,
            width,
            height,
        } => {
            let name = name.trim();
            let mine = id == stencil::MY_LIBRARY_ID;
            let pack = if mine {
                stencil::my_library()
            } else {
                state.db.library_pack(&id)?
            };
            if name.is_empty()
                || name.chars().count() > 100
                || pack
                    .stencils
                    .iter()
                    .any(|s| s.id != symbol && s.name == name)
                || ![width, height].iter().all(|v| (0.01..=100000.).contains(v))
            {
                return Err(AppError::InvalidInput("请检查符号名称和尺寸".into()));
            }
            let at = pack
                .stencils
                .iter()
                .position(|s| s.id == symbol)
                .ok_or_else(|| AppError::NotFound(symbol.clone()))?;
            // 直接修改文件表示，让连接点与更新后的定义一同读回。
            let mut data = serde_json::to_value(&pack)?;
            let item = &mut data["stencils"][at];
            item["name"] = name.into();
            item["width"] = width.into();
            item["height"] = height.into();
            let updated = stencil::StencilPack::parse(&data.to_string())
                .map_err(|e| AppError::InvalidInput(e.to_string()))?;
            if mine {
                save_my_library(state, updated)?;
            } else {
                persist_library(state, updated)?;
            }
            return Ok(stencil::key_of(&id, &symbol));
        }
        LibraryEdit::Export { id, symbol } => {
            let mut pack = if id == stencil::MY_LIBRARY_ID {
                stencil::my_library()
            } else {
                state.db.library_pack(&id)?
            };
            if let Some(symbol) = symbol {
                pack.stencils.retain(|s| s.id == symbol);
            }
            if pack.stencils.is_empty() {
                return Err(AppError::NotFound("没有可导出的符号".into()));
            }
            // 声明连接点按原包标识索引。先按原标识序列化，再让文件拥有独立标识。
            let mut value = serde_json::to_value(pack)?;
            value["source"]["id"] = format!("portable_{}", crate::engine::model::new_id()).into();
            return Ok(serde_json::to_string_pretty(&value)?);
        }
        LibraryEdit::Create { name } => stencil::StencilPack {
            schema: stencil::SCHEMA_VERSION,
            source: stencil::PackSource {
                id: format!(
                    "{}{}",
                    stencil::LOCAL_PREFIX,
                    crate::engine::model::new_id()
                ),
                name: name.trim().into(),
                license: String::new(),
                notice: String::new(),
            },
            generator: String::new(),
            stencils: vec![],
        },
        LibraryEdit::Rename { id, name } => {
            let mut pack = state.db.library_pack(&id)?;
            pack.source.name = name.trim().into();
            pack
        }
        LibraryEdit::RemoveEmpty { id } => {
            if !state.db.library_pack(&id)?.stencils.is_empty() {
                return Err(AppError::InvalidInput("符号库非空".into()));
            }
            state.db.remove_library(&id)?;
            stencil::unregister(&id);
            return Ok(id);
        }
        LibraryEdit::Import { id, json } => {
            let current = state.db.library_pack(&id)?;
            if !current.stencils.is_empty() {
                return Err(AppError::InvalidInput("请选择空库".into()));
            }
            let mut value: serde_json::Value = serde_json::from_str(&json)?;
            let source = value
                .get_mut("source")
                .and_then(|v| v.as_object_mut())
                .ok_or_else(|| AppError::InvalidInput("缺少符号包来源".into()))?;
            source.insert("id".into(), id.into());
            source.insert("name".into(), current.source.name.into());
            stencil::StencilPack::parse(&value.to_string())
                .map_err(|e| AppError::InvalidInput(e.to_string()))?
        }
    };
    persist_library(state, pack)
}
#[tauri::command]
pub fn library_edit(state: State<'_, SharedState>, req: LibraryEdit) -> AppResult<String> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_library_edit(&mut guard, req)
}

/// 把画布上选中的一个图形存成「我的库」里的符号（`my_library/<符号>`）：轮廓与细节线归一到单位框
/// （[`stencil::symbol_from_shape`]）→ 写进符号包目录下固定的包 `my-library.json`（配了目录的话）→
/// 重新登记「我的库」。只认恰好一个图形（见 [`symbol_of_selection`]）；文字、连接点不取。
/// 按当前名称替换，已改名的符号保留原标识。先落盘再登记：写不进去就什么都不改。
pub fn handle_symbol_save(
    state: &mut EngineState,
    req: SymbolSaveRequest,
) -> AppResult<SymbolSaveReport> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::InvalidInput("符号名称不能为空".to_string()));
    }
    let def = {
        let editor = super::editor_of_mut(state)?;
        symbol_of_selection(super::active_page(editor)?, &req.ids, name)?
    };
    let mut pack = match &req.library {
        Some(id) => state.db.library_pack(id)?,
        None => stencil::my_library(),
    };
    let mut def = def;
    // 改名后按现在的名称替换，重新使用旧名称时不能覆盖已改名的符号。
    if let Some(existing) = pack.stencils.iter().find(|s| s.name == name) {
        def.id = existing.id.clone();
    } else if pack.stencils.iter().any(|s| s.id == def.id) {
        def.id = format!("s_{}", crate::engine::model::new_id());
    }
    let symbol = stencil::key_of(&pack.source.id, &def.id);
    let replaced = pack.upsert(def);
    let persisted = if req.library.is_some() {
        persist_library(state, pack)?;
        true
    } else {
        save_my_library(state, pack)?
    };
    Ok(SymbolSaveReport {
        id: symbol,
        name: name.into(),
        replaced,
        persisted,
    })
}

fn save_my_library(state: &EngineState, pack: stencil::StencilPack) -> AppResult<bool> {
    let mut persisted = false;
    if let Some(dir) = &state.stencils_dir {
        let json = serde_json::to_string_pretty(&pack)?;
        stencil::write_pack_file(dir, stencil::MY_LIBRARY_FILE, &json).map_err(AppError::Io)?;
        persisted = true;
    }
    stencil::register(pack).map_err(|error| AppError::InvalidInput(error.to_string()))?;
    Ok(persisted)
}

#[tauri::command]
pub fn symbol_save(
    state: State<'_, SharedState>,
    req: SymbolSaveRequest,
) -> AppResult<SymbolSaveReport> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_symbol_save(&mut guard, req)
}

/// 从「我的库」里删掉一个符号：包里去掉这一条 → 落盘（删空了就把 `my-library.json` 删掉）→
/// 重新登记（删空了就从全局库卸掉，符号目录里不留一个空组）。先落盘再登记。
/// 画布上引用它的图形不删，只是按替身（矩形）画——界面删之前要先提示这一点。
pub fn handle_symbol_remove(state: &mut EngineState, req: SymbolRemoveRequest) -> AppResult<()> {
    if let Some((lib, symbol)) = req
        .symbol
        .split_once('/')
        .filter(|(lib, _)| lib.starts_with(stencil::LOCAL_PREFIX))
    {
        let mut pack = state.db.library_pack(lib)?;
        if !pack.remove(symbol) {
            return Err(AppError::NotFound(req.symbol));
        }
        persist_library(state, pack)?;
        return Ok(());
    }
    let prefix = format!("{}/", stencil::MY_LIBRARY_ID);
    let Some(id) = req.symbol.strip_prefix(&prefix) else {
        return Err(AppError::InvalidInput(format!(
            "{} 不是「我的库」里的符号",
            req.symbol
        )));
    };
    let mut pack = stencil::my_library();
    if !pack.remove(id) {
        return Err(AppError::NotFound(format!(
            "「我的库」里没有符号 {}",
            req.symbol
        )));
    }
    let empty = pack.stencils.is_empty();
    if let Some(dir) = &state.stencils_dir {
        if empty {
            stencil::remove_pack_file(dir, stencil::MY_LIBRARY_FILE).map_err(AppError::Io)?;
        } else {
            let json = serde_json::to_string_pretty(&pack)?;
            stencil::write_pack_file(dir, stencil::MY_LIBRARY_FILE, &json).map_err(AppError::Io)?;
        }
    }
    if empty {
        stencil::unregister(stencil::MY_LIBRARY_ID);
    } else {
        stencil::register(pack).map_err(|error| AppError::InvalidInput(error.to_string()))?;
    }
    Ok(())
}

#[tauri::command]
pub fn symbol_remove(state: State<'_, SharedState>, req: SymbolRemoveRequest) -> AppResult<()> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_symbol_remove(&mut guard, req)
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
                text_frame: None,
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
                exact: None,
                square: None,
                onto: None,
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
                exact: None,
                square: None,
                onto: None,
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
            r#"{{"schema":2,"source":{{"id":"{id}","name":"导入的包","license":"","notice":""}},"stencils":[{}]}}"#,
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
            pack_json("bad_schema", &[BOX_STENCIL]).replace(r#""schema":2"#, r#""schema":99"#),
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

    // ---- 我的库 ----

    use crate::commands::arrange::handle_arrange;
    use crate::commands::doc::{handle_doc_new, handle_scene_get};
    use crate::commands::edit::{
        handle_element_insert, handle_selection_set, handle_text_insert, handle_undo,
    };
    use crate::engine::dto::{
        ArrangeAction, ArrangeRequest, ConnectorInsertRequest, InsertShapeRequest, NewDocRequest,
        SceneRequest, SelectionSetRequest, TextInsertRequest,
    };
    use crate::engine::geom::Point;
    use crate::engine::model::{Element, ShapeKind, TextAlign, TextStyle, VAlign};
    use crate::engine::stencil;

    /// 持锁期间独占进程内的「我的库」。必须在解锁之前卸载，避免并行用例看到残留符号。
    struct MyLibraryGuard {
        _lock: std::sync::MutexGuard<'static, ()>,
    }

    impl Drop for MyLibraryGuard {
        fn drop(&mut self) {
            stencil::unregister(stencil::MY_LIBRARY_ID);
        }
    }

    fn my_library_guard() -> MyLibraryGuard {
        let guard = MyLibraryGuard {
            _lock: stencil::library_test_lock()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
        };
        assert!(stencil::my_library().stencils.is_empty());
        guard
    }

    /// 「我的库」里的符号标识（名称 → 标识）。
    fn my_id(name: &str) -> String {
        stencil::key_of(stencil::MY_LIBRARY_ID, &stencil::symbol_id(name))
    }

    /// 新建文档后的状态；`dir` 是符号包目录（`None` = 没配）。
    fn doc_state(dir: Option<std::path::PathBuf>) -> EngineState {
        let mut state = match dir {
            Some(dir) => EngineState::in_memory().with_stencils_dir(dir),
            None => EngineState::in_memory(),
        };
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        state
    }

    /// 插一个图形（插完它是唯一选中的），返回 id。
    fn put_shape(state: &mut EngineState, kind: ShapeKind, width: f64, height: f64) -> String {
        handle_element_insert(state, insert_req(kind, 10.0, 10.0, width, height, None))
            .expect("图形")
            .selection
            .expect("插入后选中")
            .ids[0]
            .clone()
    }

    /// 插入请求（走一遍 JSON：结构里再加带默认值的可选字段时，这里不用跟着改）。
    fn insert_req(
        shape: ShapeKind,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        stencil: Option<&str>,
    ) -> InsertShapeRequest {
        let mut json = serde_json::json!({
            "shape": shape,
            "x": x,
            "y": y,
            "width": width,
            "height": height,
            "zoom": 1.0,
        });
        if let Some(stencil) = stencil {
            json["stencil"] = serde_json::json!(stencil);
        }
        serde_json::from_value(json).expect("插入请求")
    }

    /// 改当前页上某个元素（直接动文档，测试布景用）。
    fn edit_element(state: &mut EngineState, id: &str, edit: impl FnOnce(&mut Element)) {
        let page = &mut state.editor.as_mut().expect("编辑器").doc.pages[0];
        let element = page
            .elements
            .iter_mut()
            .find(|element| element.base().id == id)
            .expect("元素");
        edit(element);
    }

    fn save(state: &mut EngineState, ids: &[&str], name: &str) -> AppResult<SymbolSaveReport> {
        handle_symbol_save(
            state,
            SymbolSaveRequest {
                ids: ids.iter().map(|id| id.to_string()).collect(),
                library: None,
                name: name.to_string(),
            },
        )
    }

    fn read_pack(path: &std::path::Path) -> crate::engine::stencil::StencilPack {
        crate::engine::stencil::StencilPack::parse(&std::fs::read_to_string(path).expect("落盘"))
            .expect("写进去的还能按同一套规则读回来")
    }

    /// 当前页上第 `index` 个元素的文字样式（它得是文本框）。
    fn text_style_of(state: &EngineState, index: usize) -> TextStyle {
        let Element::Text(text) =
            &state.editor.as_ref().expect("编辑器").doc.pages[0].elements[index]
        else {
            panic!("第 {index} 个元素应是文本框");
        };
        text.text.style.clone()
    }

    #[test]
    fn renamed_symbol_keeps_its_key_when_the_original_name_is_reused() {
        let _lock = my_library_guard();
        let mut state = doc_state(None);
        let library = handle_library_edit(
            &mut state,
            LibraryEdit::Create {
                name: "名称核对".into(),
            },
        )
        .unwrap();
        let item = put_shape(&mut state, ShapeKind::Hexagon, 100., 80.);
        let save = |name: &str| SymbolSaveRequest {
            ids: vec![item.clone()],
            name: name.into(),
            library: Some(library.clone()),
        };
        let key = handle_symbol_save(&mut state, save("A")).unwrap().id;
        let edit = |name: &str, width| LibraryEdit::EditSymbol {
            id: library.clone(),
            symbol: key.split_once('/').unwrap().1.into(),
            name: name.into(),
            width,
            height: 45.,
        };
        assert!(handle_library_edit(&mut state, edit("B", 0.)).is_err());
        assert_eq!(
            handle_library_edit(&mut state, edit("B", 123.)).unwrap(),
            key
        );
        let fresh = handle_symbol_save(&mut state, save("A")).unwrap();
        assert!(!fresh.replaced);
        assert_ne!(fresh.id, key);
        assert!(handle_library_edit(&mut state, edit("A", 23.)).is_err());
        assert_eq!(
            state.db.library_pack(&library).unwrap().stencils[0].width,
            123.
        );
        assert_eq!(handle_symbol_save(&mut state, save("B")).unwrap().id, key);
        assert_eq!(state.db.library_pack(&library).unwrap().stencils.len(), 2);
        stencil::unregister(&library);
    }

    #[test]
    fn named_library_round_trip_preserves_ids_and_isolates_duplicates() {
        let _lock = my_library_guard();
        let mut state = doc_state(None);
        let create = || LibraryEdit::Create {
            name: "样例".into(),
        };
        let lib = handle_library_edit(&mut state, create()).unwrap();
        assert!(handle_library_edit(&mut state, create()).is_err());
        let item = put_shape(&mut state, ShapeKind::Hexagon, 100., 80.);
        let saved = handle_symbol_save(
            &mut state,
            SymbolSaveRequest {
                ids: vec![item],
                name: "图一".into(),
                library: Some(lib.clone()),
            },
        )
        .unwrap();
        let export = |symbol| LibraryEdit::Export {
            id: lib.clone(),
            symbol,
        };
        assert!(handle_library_edit(&mut state, export(Some("missing".into()))).is_err());
        let json = handle_library_edit(&mut state, export(None)).unwrap();
        let copy = stencil::StencilPack::parse(&json).unwrap();
        assert!(!stencil::reserved(&copy.source.id));
        assert_ne!(copy.source.id, lib);
        assert_eq!(copy.stencils.len(), 1);
        assert_eq!(copy.stencils[0].name, "图一");
        assert_eq!(state.db.library_pack(&lib).unwrap().source.name, "样例");
        handle_library_edit(
            &mut state,
            LibraryEdit::Rename {
                id: lib.clone(),
                name: "样例二".into(),
            },
        )
        .unwrap();
        let remove = LibraryEdit::RemoveEmpty { id: lib.clone() };
        assert!(handle_library_edit(&mut state, remove.clone()).is_err());
        stencil::unregister(&lib);
        let mut reopened = EngineState::new(state.db);
        assert!(stencil::lookup(&saved.id).is_some());
        assert_eq!(stencil::pack(&lib).unwrap().source.name, "样例二");
        handle_symbol_remove(&mut reopened, SymbolRemoveRequest { symbol: saved.id }).unwrap();
        assert!(stencil::pack(&lib).unwrap().stencils.is_empty());
        handle_library_edit(&mut reopened, remove).unwrap();
        assert!(reopened.db.library_packs().unwrap().is_empty());
        assert!(stencil::pack(&lib).is_none());
    }

    #[test]
    fn saving_a_shape_writes_my_library_json_and_registers_the_symbol() {
        let _guard = my_library_guard();
        let dir = TempDir::new("mylib");
        let file = dir.path().join("my-library.json");
        let mut state = doc_state(Some(dir.path()));
        let hex = put_shape(&mut state, ShapeKind::Hexagon, 140.0, 100.0);
        edit_element(&mut state, &hex, |element| {
            if let Element::Shape(shape) = element {
                shape.base.flip_h = true;
            }
        });

        let report = save(&mut state, &[&hex], " 我的六边形 ").expect("存为符号");
        assert_eq!(
            report,
            SymbolSaveReport {
                id: my_id("我的六边形"),
                name: "我的六边形".to_string(),
                replaced: false,
                persisted: true,
            }
        );

        // 落盘：符号包目录下固定标识的包，格式版本与装载器认的一致
        let text = std::fs::read_to_string(&file).expect("落盘");
        let pack = read_pack(&file);
        assert_eq!(pack.schema, stencil::SCHEMA_VERSION);
        assert_eq!(pack.source.id, stencil::MY_LIBRARY_ID);
        assert_eq!(pack.stencils.len(), 1);
        assert_eq!(pack.stencils[0].name, "我的六边形");
        assert_eq!(
            (pack.stencils[0].width, pack.stencils[0].height),
            (140.0, 100.0)
        );
        // 存的是画出来的样子（左右镜像过），归一到单位框
        assert_eq!(
            pack.stencils[0].outline,
            "M0.75 0 L0.25 0 L0 0.5 L0.25 1 L0.75 1 L1 0.5 Z"
        );
        assert!(text.contains(r#""fill": "nonzero""#), "{text}");
        assert!(
            !text.contains("connections"),
            "我的库符号不声明连接点：{text}"
        );

        // 符号目录多出「我的库」一组；符号能按 `my_library/<符号>` 插回页面
        let group = handle_symbol_catalog()
            .into_iter()
            .find(|group| group.category == "pack/my_library")
            .expect("分组");
        assert_eq!(group.symbols.len(), 1);
        assert_eq!(group.symbols[0].id, report.id);
        assert_eq!(group.symbols[0].name, "我的六边形");
        let scene = handle_element_insert(
            &mut state,
            insert_req(
                ShapeKind::Rectangle,
                400.0,
                10.0,
                280.0,
                200.0,
                Some(&report.id),
            ),
        )
        .expect("插回");
        let inserted = &scene.selection.expect("插入后选中").ids[0];
        let item = scene
            .items
            .iter()
            .find(|item| &item.id == inserted)
            .expect("渲染项");
        assert_eq!(
            item.path.as_deref(),
            Some("M210 0 L70 0 L0 100 L70 200 L210 200 L280 100 Z")
        );

        // 同名再存：替换那一条，文件里还是只有一个符号
        let ellipse = put_shape(&mut state, ShapeKind::Ellipse, 120.0, 80.0);
        let again = save(&mut state, &[&ellipse], "我的六边形").expect("再存");
        assert!(again.replaced);
        assert_eq!(again.id, report.id);
        let pack = read_pack(&file);
        assert_eq!(pack.stencils.len(), 1);
        assert_eq!(
            pack.stencils[0].outline,
            "M0.5 0 A0.5 0.5 0 1 1 0.5 1 A0.5 0.5 0 1 1 0.5 0 Z"
        );

        // 重启：库是空的，从符号包目录装载——「我的库」是目录里的一个包，一样装得回来
        stencil::unregister(stencil::MY_LIBRARY_ID);
        assert!(stencil::lookup(&again.id).is_none());
        let loaded = stencil::load_dir(&dir.path());
        assert_eq!((loaded.packs, loaded.stencils), (1, 1));
        assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
        let back = stencil::lookup(&again.id).expect("装载后又能用");
        assert_eq!(back.name, "我的六边形");
        assert_eq!(
            back.outline,
            "M0.5 0 A0.5 0.5 0 1 1 0.5 1 A0.5 0.5 0 1 1 0.5 0 Z"
        );
        assert_eq!(
            handle_symbol_catalog()
                .iter()
                .filter(|group| group.category == "pack/my_library")
                .count(),
            1,
            "重启装载后「我的库」只有一组"
        );
    }

    #[test]
    fn saving_rejects_everything_that_is_not_one_plain_shape_and_leaves_nothing_behind() {
        let _guard = my_library_guard();
        let dir = TempDir::new("mylib-reject");
        let path = dir.path();
        let mut state = doc_state(Some(path.clone()));
        let a = put_shape(&mut state, ShapeKind::Rectangle, 100.0, 80.0);
        let b = put_shape(&mut state, ShapeKind::Rectangle, 100.0, 80.0);
        // a、b 成一组
        handle_selection_set(
            &mut state,
            SelectionSetRequest {
                nested: None,
                ids: vec![a.clone(), b.clone()],
                zoom: 1.0,
            },
        )
        .expect("选中");
        handle_arrange(
            &mut state,
            ArrangeRequest {
                transform_target: None,
                action: ArrangeAction::Group,
                zoom: 1.0,
            },
        )
        .expect("组合");
        let text = handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 0.0,
                y: 300.0,
                width: 100.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框")
        .selection
        .expect("选中")
        .ids[0]
            .clone();
        let connector = crate::commands::arrange::handle_connector_insert(
            &mut state,
            ConnectorInsertRequest {
                start: Point::new(0.0, 400.0),
                end: Point::new(50.0, 450.0),
                connector: crate::engine::model::ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .expect("连接线")
        .selection
        .expect("选中")
        .ids[0]
            .clone();
        let flat = put_shape(&mut state, ShapeKind::Rectangle, 100.0, 80.0);
        edit_element(&mut state, &flat, |element| {
            if let Element::Shape(shape) = element {
                shape.base.height = 0.0;
            }
        });

        let rejected: &[(&[&str], &str, &str)] = &[
            (&[], "方框", "没有选中图形"),
            (&[&a, &b], "方框", "只能把一个图形存成符号"),
            (&[&a], "方框", "组合里的图形不能存成符号"),
            (&[&text], "方框", "文本框不能存成符号"),
            (&[&connector], "方框", "连接线不能存成符号"),
            (&[&flat], "方框", "宽高都得是正数"),
            (&[&b], "", "符号名称不能为空"),
            (&[&b], "   ", "符号名称不能为空"),
        ];
        for (ids, name, reason) in rejected {
            let error = save(&mut state, ids, name).expect_err("应拒收");
            assert_eq!(error.code(), "invalid_input", "名称 {name:?}");
            assert!(error.to_string().contains(reason), "{reason} → {error}");
        }
        // 选区里有当前页上没有的元素：找不到
        let error = save(&mut state, &["nope"], "方框").expect_err("不存在");
        assert_eq!(error.code(), "not_found");
        // 拒收不留痕迹：目录没建、库里是空的、符号目录里没有「我的库」这一组
        assert!(!path.exists(), "拒收的符号不该落盘，目录也不建");
        assert!(stencil::my_library().stencils.is_empty());
        assert!(stencil::pack(stencil::MY_LIBRARY_ID).is_none());
        assert!(handle_symbol_catalog()
            .iter()
            .all(|group| group.category != "pack/my_library"));
    }

    #[test]
    fn removing_a_symbol_rewrites_the_pack_and_the_last_one_takes_the_file_away() {
        let _guard = my_library_guard();
        let dir = TempDir::new("mylib-remove");
        let file = dir.path().join("my-library.json");
        let mut state = doc_state(Some(dir.path()));
        let a = put_shape(&mut state, ShapeKind::Rectangle, 100.0, 80.0);
        let b = put_shape(&mut state, ShapeKind::Ellipse, 120.0, 80.0);
        let first = save(&mut state, &[&a], "甲").expect("存").id;
        let second = save(&mut state, &[&b], "乙").expect("存").id;
        assert_eq!(stencil::my_library().stencils.len(), 2);
        // 页面上放一个引用「甲」的图形
        handle_element_insert(
            &mut state,
            insert_req(
                ShapeKind::Rectangle,
                400.0,
                10.0,
                200.0,
                160.0,
                Some(&first),
            ),
        )
        .expect("插入");

        // 删「甲」：文件里只剩「乙」，库里也是
        handle_symbol_remove(
            &mut state,
            SymbolRemoveRequest {
                symbol: first.clone(),
            },
        )
        .expect("删除");
        let on_disk = read_pack(&file);
        let names: Vec<_> = on_disk
            .stencils
            .iter()
            .map(|def| def.name.as_str())
            .collect();
        assert_eq!(names, ["乙"]);
        assert!(stencil::lookup(&first).is_none());
        assert!(stencil::lookup(&second).is_some());
        // 画布上引用它的图形不删，只是按替身（矩形）画
        let scene = handle_scene_get(&state, SceneRequest { zoom: 1.0 }).expect("场景");
        assert_eq!(scene.items.len(), 3);
        let stand_in = scene
            .items
            .iter()
            .find(|item| item.x == 400.0)
            .expect("那个图形");
        assert_eq!(stand_in.path.as_deref(), Some("M0 0 H200 V160 H0 Z"));
        assert_eq!(stand_in.stencil.as_deref(), Some(first.as_str()));

        // 删最后一个：文件删掉、包从库里卸掉，符号目录里不留空组
        handle_symbol_remove(
            &mut state,
            SymbolRemoveRequest {
                symbol: second.clone(),
            },
        )
        .expect("删除");
        assert!(!file.exists());
        assert!(stencil::pack(stencil::MY_LIBRARY_ID).is_none());
        assert!(handle_symbol_catalog()
            .iter()
            .all(|group| group.category != "pack/my_library"));
        assert_eq!(std::fs::read_dir(dir.path()).expect("目录").count(), 0);

        // 再删已经没有了的：找不到；别的包的符号不认
        let error = handle_symbol_remove(
            &mut state,
            SymbolRemoveRequest {
                symbol: second.clone(),
            },
        )
        .expect_err("已经删了");
        assert_eq!(error.code(), "not_found");
        let error = handle_symbol_remove(
            &mut state,
            SymbolRemoveRequest {
                symbol: "demo/box".to_string(),
            },
        )
        .expect_err("不是我的库");
        assert_eq!(error.code(), "invalid_input");
        // 删空了还能再存：又是一个新的包
        let again = save(&mut state, &[&a], "丙").expect("再存");
        assert!(!again.replaced);
        assert!(file.exists());
    }

    #[test]
    fn saving_without_a_stencils_dir_only_lasts_for_this_run() {
        let _guard = my_library_guard();
        let mut state = doc_state(None);
        let a = put_shape(&mut state, ShapeKind::Diamond, 140.0, 90.0);
        let report = save(&mut state, &[&a], "菱形").expect("存");
        assert!(!report.persisted, "没配目录就不落盘");
        assert!(stencil::lookup(&report.id).is_some());
        // 删它同样只动库
        handle_symbol_remove(
            &mut state,
            SymbolRemoveRequest {
                symbol: report.id.clone(),
            },
        )
        .expect("删除");
        assert!(stencil::pack(stencil::MY_LIBRARY_ID).is_none());
    }

    #[test]
    fn a_save_that_cannot_be_written_changes_nothing() {
        let _guard = my_library_guard();
        // 符号包目录建不出来：它的上级是个文件
        let dir = TempDir::new("mylib-unwritable");
        std::fs::create_dir_all(dir.path()).expect("临时目录");
        let blocker = dir.path().join("blocker");
        std::fs::write(&blocker, b"not a directory").expect("造一个挡路的文件");
        let mut state = doc_state(Some(blocker.join("stencils")));
        let a = put_shape(&mut state, ShapeKind::Rectangle, 100.0, 80.0);
        let error = save(&mut state, &[&a], "存不下").expect_err("存不进去应报错");
        assert_eq!(error.code(), "io", "{error}");
        assert!(
            stencil::lookup(&my_id("存不下")).is_none(),
            "存不进去就不登记"
        );
        assert!(stencil::pack(stencil::MY_LIBRARY_ID).is_none());
    }

    /// 带 `style` 的文字插入：样式随插入落下、只占一步撤销（不是「插入 + 改样式」两步）。
    /// 放在这个测试模块里而不是 `edit.rs` 的，只是因为本轮并行改动时那边的测试不归这条线动；并回去时可以挪走。
    #[test]
    fn text_inserted_with_a_style_is_one_undo_step() {
        let mut state = doc_state(None);
        let patch = crate::engine::dto::TextStylePatch {
            font_size: Some(28.0),
            color: Some("#017fff".to_string()),
            bold: Some(true),
            align: Some(TextAlign::Left),
            line_height: Some(1.2),
            ..Default::default()
        };
        let scene = handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 100.0,
                y: 100.0,
                width: 300.0,
                height: 60.0,
                zoom: 1.0,
                style: Some(patch.clone()),
            },
        )
        .expect("文本框");
        assert!(scene.doc.can_undo && !scene.doc.can_redo);
        let style = text_style_of(&state, 0);
        assert_eq!(
            (
                style.font_size,
                style.bold,
                style.color.as_str(),
                style.line_height
            ),
            (28.0, true, "#017fff", 1.2)
        );
        assert_eq!(
            (style.align, style.v_align),
            (TextAlign::Left, VAlign::Middle)
        );
        assert_eq!(
            style.font_family, state.settings.text.font_family,
            "没给的字段是默认值"
        );

        // 取值范围与改选中元素的文字样式是同一套：字号有下限、行距有上下限
        handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 100.0,
                y: 200.0,
                width: 300.0,
                height: 60.0,
                zoom: 1.0,
                style: Some(crate::engine::dto::TextStylePatch {
                    font_size: Some(0.1),
                    line_height: Some(9.0),
                    ..patch
                }),
            },
        )
        .expect("文本框");
        let style = text_style_of(&state, 1);
        assert_eq!((style.font_size, style.line_height), (1.0, 4.0));

        // 撤销一步只少一个文本框：样式是跟着插入一起落的，不是另一步
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert_eq!(scene.items.len(), 1);
        let scene = handle_undo(&mut state, SceneRequest { zoom: 1.0 }).expect("撤销");
        assert!(scene.items.is_empty(), "两次插入 = 两步撤销");
        assert!(scene.doc.can_redo);

        // 不带 style：默认样式；旧前端不带这个字段的请求照样读得进来
        let scene = handle_text_insert(
            &mut state,
            TextInsertRequest {
                content: None,
                wrap: None,
                auto_fit: None,
                x: 0.0,
                y: 0.0,
                width: 100.0,
                height: 40.0,
                zoom: 1.0,
                style: None,
            },
        )
        .expect("文本框");
        assert_eq!(scene.items.len(), 1);
        assert_eq!(text_style_of(&state, 0), state.settings.text.text_style());
        let legacy: TextInsertRequest =
            serde_json::from_str(r#"{"x":1.0,"y":2.0,"width":3.0,"height":4.0,"zoom":1.0}"#)
                .expect("旧请求");
        assert_eq!(legacy.style, None);
    }
}
