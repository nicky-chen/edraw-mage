//! 工程归档与个人模板。选择路径是桌面壳的职责，联调桥只接受内存中的数据。
use crate::{
    commands::{doc, scene_snapshot},
    engine::{
        dto::{DocOpenRequest, SceneDto},
        file_format::{self, Project, LIMIT},
        stencil,
    },
    error::{AppError, AppResult},
    store::{EngineState, SharedState},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

#[derive(Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ProjectRequest.ts")]
pub enum ProjectRequest {
    SaveProtected { id: String, data: String },
    Export { id: String },
    SavePage { id: String, page: String },
    Import { data: String },
    Open,
    Save { id: String, save_as: bool },
    Status { id: String },
    Discard { id: String },
    Store { owner: Option<String>, name: String },
    List { owner: Option<String> },
    Rename { id: String, name: String },
    Delete { id: String },
    Restore { id: String },
    Recover { id: String, name: String },
    RenameDocument { id: String, name: String },
    Location { id: String },
    Reveal { id: String },
    RecoveryList,
    DismissRecovery { entries: Vec<(String, f64)> },
    RecoverMany { copies: Vec<(String, String)> },
    // 桌面端把文件拖进窗口：按路径读一份副本打开（拖放给不出文件选择框）。联调桥里回「已取消」。
    OpenPath { path: String },
}
#[derive(Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ProjectReply.ts")]
pub enum ProjectReply {
    Protected {
        data: String,
    },
    File {
        data: String,
        title: String,
    },
    Opened {
        scene: Box<SceneDto>,
        warnings: Vec<String>,
    },
    Changed {
        changed: bool,
    },
    Records {
        rows: Vec<(String, String, f64)>,
    },
    Done,
    Cancelled,
    LocalPath {
        path: Option<String>,
    },
    RecoveryRows {
        docs: Vec<crate::engine::dto::DocumentMeta>,
    },
}
fn missing() -> AppError {
    AppError::NotFound("找不到文档或资源".into())
}
/// 把一份文档连同它引用的资源与放映方案装成工程（导出 .emage、内嵌进 SVG、存个人模板都从这取）。
pub(super) fn capture(state: &EngineState, id: &str) -> AppResult<Project> {
    capture_selection(state, id, None)
}
fn capture_selection(state: &EngineState, id: &str, page: Option<&str>) -> AppResult<Project> {
    let mut doc = state.db.load_document(id)?.ok_or_else(missing)?;
    let mut shows = state.db.load_slideshows(id)?;
    if let Some(page) = page {
        doc.pages.retain(|p| p.id == page);
        doc.title = doc.pages.first().ok_or_else(missing)?.name.clone();
        doc.active_page = 0;
        // 先筛页面，再读资源。重新编号时同步裁剪放映顺序、区域并重写页内链接。
        file_format::reidentify(&mut doc, &mut shows);
        shows.retain(|s| !s.pages.is_empty());
    }
    let mut assets = BTreeMap::new();
    let mut remaining = LIMIT;
    for key in file_format::references(&doc) {
        let asset = state.db.load_asset(&key)?.ok_or_else(missing)?;
        remaining = remaining
            .checked_sub(asset.data.len())
            .ok_or_else(|| AppError::InvalidInput("工程资源超过 50 MB".into()))?;
        assets.insert(key, asset.data);
    }
    Ok(Project { doc, assets, shows })
}
// 加密副本的密码只交给本机 Web Crypto，解密后按普通副本导入，绝不登记源文件的写回路径。
const PROTECTED_HEADER: &[u8] = b"EMAGE01!";
fn open_copy(state: &mut EngineState, bytes: &[u8], path: Option<&str>) -> AppResult<ProjectReply> {
    if bytes.starts_with(PROTECTED_HEADER) {
        return Ok(ProjectReply::Protected {
            data: STANDARD.encode(bytes),
        });
    }
    // 导出的 SVG / PNG 里嵌着源数据：先认它。SVG 也以 `<` 开头，再往下会被当成 draw.io 的 XML。
    // 还原出来的是新文档，不登记源文件的写回路径。
    if let Some(bytes) = file_format::embedded_in(bytes) {
        let project = Project::decode(&bytes)?;
        return adopt(state, project, None, vec![]);
    }
    if file_format::looks_like_image(bytes) {
        return Err(AppError::InvalidInput("这张图片里没有可还原的文档".into()));
    }
    // XML 只按副本打开，不能登记成原生工程的保存路径。
    if crate::engine::drawio::is_xml(bytes) {
        let (project, warnings) = crate::engine::drawio::decode(bytes)?;
        return adopt(state, project, None, warnings);
    }
    if let Some(id) = path
        .map(|p| state.db.linked_document(p))
        .transpose()?
        .flatten()
    {
        let result = doc::handle_doc_open(state, DocOpenRequest { id, zoom: 1. })?;
        return Ok(ProjectReply::Opened {
            scene: Box::new(result.scene),
            warnings: vec![],
        });
    }
    let project = Project::decode(bytes)?;
    adopt(state, project, path, vec![])
}
pub(super) fn adopt(
    state: &mut EngineState,
    mut project: Project,
    path: Option<&str>,
    warnings: Vec<String>,
) -> AppResult<ProjectReply> {
    state.db.import_project(&mut project, path)?;
    open_document(state, project.doc, warnings)
}

fn open_document(
    state: &mut EngineState,
    document: crate::engine::model::Document,
    mut warnings: Vec<String>,
) -> AppResult<ProjectReply> {
    warnings.extend(
        file_format::symbols(&document)
            .into_iter()
            .filter(|key| stencil::lookup(key).is_none()),
    );
    // 与 doc_new / doc_open 同口径：开着的裁剪会话与没落库的修改先停放好
    doc::park_editor(state)?;
    state.switch_editor(Some(doc::new_editor(state, document)));
    Ok(ProjectReply::Opened {
        scene: Box::new(scene_snapshot(state, 1.)?),
        warnings,
    })
}
fn check_name(name: &str) -> AppResult<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(AppError::InvalidInput("名称需为 1 到 100 个字符".into()));
    }
    Ok(name)
}
fn file_reply(project: Project) -> AppResult<ProjectReply> {
    Ok(ProjectReply::File {
        data: STANDARD.encode(project.encode()?),
        title: project.doc.title,
    })
}

pub fn handle_project(state: &mut EngineState, req: ProjectRequest) -> AppResult<ProjectReply> {
    use ProjectRequest::*;
    Ok(match req {
        Export { id } => file_reply(capture(state, &id)?)?,
        SavePage { id, page } => file_reply(capture_selection(state, &id, Some(&page))?)?,
        Import { data } => {
            if data.len() > LIMIT.div_ceil(3) * 4 {
                return Err(AppError::InvalidInput("工程文件超过 50 MB".into()));
            }
            let bytes = STANDARD
                .decode(data)
                .map_err(|_| AppError::InvalidInput("工程文件编码无效".into()))?;
            open_copy(state, &bytes, None)?
        }
        Store { owner, name } => {
            let id = &state.editor.as_ref().ok_or_else(missing)?.doc.id;
            if owner.as_ref().is_some_and(|o| o != id) {
                return Err(missing());
            }
            state.db.project_store(
                owner.as_deref(),
                check_name(&name)?,
                &capture(state, id)?.encode()?,
            )?;
            ProjectReply::Done
        }
        List { owner } => ProjectReply::Records {
            rows: state
                .db
                .project_list(owner.as_deref())?
                .into_iter()
                .map(|(id, name, time)| (id, name, time as f64))
                .collect(),
        },
        Rename { id, name } => {
            state.db.change_record(&id, Some(check_name(&name)?))?;
            ProjectReply::Done
        }
        Delete { id } => {
            state.db.change_record(&id, None)?;
            ProjectReply::Done
        }
        RenameDocument { id, name } => {
            let name = check_name(&name)?;
            state.db.rename_document(&id, name)?;
            if let Some(editor) = state.editor.as_mut().filter(|e| e.doc.id == id) {
                editor.doc.title = name.to_string();
            }
            ProjectReply::Done
        }
        RecoveryList => ProjectReply::RecoveryRows {
            docs: state.db.recovery_list()?,
        },
        DismissRecovery { entries } => {
            state.db.dismiss_recovery(&entries)?;
            ProjectReply::Done
        }
        RecoverMany { copies } => {
            for (_, name) in &copies {
                check_name(name)?;
            }
            let copy = state.db.recover_many(&copies)?;
            open_document(state, copy, vec![])?
        }
        Recover { id, name } => {
            let copy = state.db.recover_document(&id, check_name(&name)?)?;
            open_document(state, copy, vec![])?
        }
        Restore { id } => {
            let bytes = state.db.project_record(&id)?;
            open_copy(state, &bytes, None)?
        }
        Status { id } => {
            let changed = if let Some(bytes) = state.db.project_snapshot(&id)? {
                let old = Project::decode(&bytes)?;
                let current = capture(state, &id)?;
                old.doc != current.doc || old.shows != current.shows
            } else {
                false
            };
            ProjectReply::Changed { changed }
        }
        Discard { id } => {
            // 先停放再还原：停放会把没落库的修改写进库里，放在还原之后就把刚还原的快照盖掉了
            doc::park_editor(state)?;
            state.db.restore_linked(&id)?;
            if state.editor.as_ref().is_some_and(|e| e.doc.id == id) {
                let doc = state.db.load_document(&id)?.ok_or_else(missing)?;
                state.switch_editor(Some(doc::new_editor(state, doc)));
            }
            ProjectReply::Done
        }
        SaveProtected { .. }
        | Open
        | OpenPath { .. }
        | Save { .. }
        | Location { .. }
        | Reveal { .. } => ProjectReply::Cancelled,
    })
}

/// 桌面端按路径读一份工程文件：超过上限或读不出来都明说。
fn read_project(path: &std::path::Path) -> AppResult<Vec<u8>> {
    let error = |e: std::io::Error| AppError::Io(e.to_string());
    let meta = path.metadata().map_err(error)?;
    if !meta.is_file() {
        return Err(AppError::InvalidInput("工程文件不是普通文件".into()));
    }
    if meta.len() > LIMIT as u64 {
        return Err(AppError::InvalidInput("工程文件超过 50 MB".into()));
    }
    std::fs::read(path).map_err(error)
}

async fn project_target(name: &str) -> AppResult<Option<super::export::SaveTarget>> {
    let picker = rfd::AsyncFileDialog::new()
        .add_filter("emage", &["emage"])
        .set_file_name(name);
    super::export::choose_target(picker, None, "emage").await
}

async fn save_detached(state: &SharedState, name: &str, bytes: &[u8]) -> AppResult<ProjectReply> {
    let Some(target) = project_target(name).await? else {
        return Ok(ProjectReply::Cancelled);
    };
    let path = &target.path;
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    if guard.db.linked_document(&path.to_string_lossy())?.is_some() {
        return Err(AppError::InvalidInput(
            "请另选未关联原文档的副本路径".into(),
        ));
    }
    target.write(bytes)?;
    Ok(ProjectReply::Done)
}

#[tauri::command]
pub async fn project(
    state: tauri::State<'_, SharedState>,
    req: ProjectRequest,
) -> AppResult<ProjectReply> {
    use ProjectRequest::*;
    let lock = || state.lock().map_err(|_| AppError::StateLock);
    match req {
        Location { id } => Ok(ProjectReply::LocalPath {
            path: lock()?.db.project_path(&id)?,
        }),
        Reveal { id } => {
            let path = lock()?.db.project_path(&id)?.ok_or_else(missing)?;
            let folder = std::path::Path::new(&path)
                .parent()
                .filter(|p| p.is_absolute() && p.is_dir())
                .ok_or_else(missing)?;
            let opener = if cfg!(target_os = "macos") {
                "/usr/bin/open"
            } else if cfg!(windows) {
                "explorer.exe"
            } else {
                "xdg-open"
            };
            let folder = folder.to_path_buf();
            tauri::async_runtime::spawn_blocking(move || {
                std::process::Command::new(opener).arg(folder).status()
            })
            .await
            .map_err(|e| AppError::Io(e.to_string()))?
            .map_err(|e| AppError::Io(e.to_string()))?
            .success()
            .then_some(ProjectReply::Done)
            .ok_or_else(|| AppError::Io("无法打开文件夹".into()))
        }
        Open => {
            // 导出的 SVG / PNG 里嵌着源数据，也列进「打开」里
            let Some(file) = rfd::AsyncFileDialog::new()
                .add_filter(
                    "emage / draw.io / image",
                    &["emage", "drawio", "xml", "svg", "png"],
                )
                .pick_file()
                .await
            else {
                return Ok(ProjectReply::Cancelled);
            };
            let path = file.path();
            let bytes = read_project(path)?;
            open_copy(&mut *lock()?, &bytes, Some(&path.to_string_lossy()))
        }
        OpenPath { path } => {
            let bytes = read_project(std::path::Path::new(&path))?;
            open_copy(&mut *lock()?, &bytes, Some(&path))
        }
        SaveProtected { id, data } => {
            if data.len() > LIMIT.div_ceil(3) * 4 {
                return Err(AppError::InvalidInput("工程文件超过 50 MB".into()));
            }
            let bytes = STANDARD
                .decode(data)
                .map_err(|_| AppError::InvalidInput("工程文件编码无效".into()))?;
            if !bytes.starts_with(PROTECTED_HEADER) || bytes.len() <= 52 || bytes.len() > LIMIT {
                return Err(AppError::InvalidInput("加密副本格式无效".into()));
            }
            let title = lock()?.db.load_document(&id)?.ok_or_else(missing)?.title;
            let name = format!("{}-protected.emage", title.replace(['/', '\\', ':'], "_"));
            save_detached(&state, &name, &bytes).await
        }
        SavePage { id, page } => {
            let project = capture_selection(&*lock()?, &id, Some(&page))?;
            let name = format!("{}.emage", project.doc.title.replace(['/', '\\', ':'], "_"));
            save_detached(&state, &name, &project.encode()?).await
        }
        Save { id, save_as } => {
            let (document, path) = {
                let guard = lock()?;
                (capture(&guard, &id)?, guard.db.project_path(&id)?)
            };
            let target = if let Some(path) = path.filter(|_| !save_as) {
                super::export::SaveTarget::linked(path.into())
            } else {
                let name = format!(
                    "{}.emage",
                    document.doc.title.replace(['/', '\\', ':'], "_")
                );
                let Some(target) = project_target(&name).await? else {
                    return Ok(ProjectReply::Cancelled);
                };
                target
            };
            let bytes = document.encode()?;
            let mut guard = lock()?;
            let path = &target.path;
            if guard
                .db
                .linked_document(&path.to_string_lossy())?
                .is_some_and(|other| other != id)
            {
                return Err(AppError::InvalidInput("此路径已关联另一份文档".into()));
            }
            if guard.db.load_document(&id)?.is_none() {
                return Err(missing());
            }
            target.write(&bytes)?;
            guard
                .db
                .link_project(&id, &path.to_string_lossy(), &bytes)?;
            Ok(ProjectReply::Done)
        }
        other => handle_project(&mut *lock()?, other),
    }
}

#[test]
fn tab_names_do_not_switch_the_editor_or_erase_an_empty_named_document() {
    use ProjectRequest::*;
    let mut state = EngineState::in_memory();
    let a = doc::handle_doc_new(&mut state, Default::default())
        .unwrap()
        .doc
        .id;
    let b = doc::handle_doc_new(&mut state, Default::default())
        .unwrap()
        .doc
        .id;
    let rename = |id: &String, name: &str| RenameDocument {
        id: id.clone(),
        name: name.into(),
    };
    assert!(handle_project(&mut state, rename(&a, "   ")).is_err());
    handle_project(&mut state, rename(&a, " alpha ")).unwrap();
    assert_eq!(state.editor.as_ref().unwrap().doc.id, b);
    assert_eq!(state.db.load_document(&a).unwrap().unwrap().title, "alpha");
    assert!(!state.db.blank_document_is_untouched(&a).unwrap());
    handle_project(&mut state, rename(&b, "beta")).unwrap();
    assert_eq!(state.editor.as_ref().unwrap().doc.title, "beta");
    assert_eq!(state.db.load_document(&b).unwrap().unwrap().title, "beta");
    for action in [Location { id: a }, Reveal { id: b }] {
        assert!(matches!(
            handle_project(&mut state, action),
            Ok(ProjectReply::Cancelled)
        ));
    }
}

#[test]
fn single_page_archive_is_detached_and_filters_slides_and_assets() {
    use crate::engine::{
        model::{BackgroundFit, BackgroundImage, Document, Page},
        slideshow::Slideshow,
    };
    let mut state = EngineState::in_memory();
    let mut doc = Document::new("源工程", crate::engine::model::PageSize::A4_LANDSCAPE);
    doc.pages.push(Page::new("第二页", doc.pages[0].size));
    doc.pages[0].background_image = Some(BackgroundImage {
        asset_id: "unused".into(),
        width: 12.,
        height: 12.,
        fit: BackgroundFit::Center,
    });
    state.db.insert_document(&doc, "blank").unwrap();
    let id = &doc.id;
    let a = doc.pages[0].id.clone();
    let b = doc.pages[1].id.clone();
    let plan = |name: &str, pages: Vec<String>| Slideshow {
        id: name.into(),
        name: name.into(),
        regions: Some(vec![None; pages.len()]),
        pages,
    };
    state
        .db
        .save_slideshows(
            id,
            &[
                plan("A", vec![a.clone()]),
                plan("B", vec![b.clone(), a, b.clone()]),
            ],
        )
        .unwrap();
    assert!(capture_selection(&state, id, Some("missing")).is_err());
    let item = capture_selection(&state, id, Some(&b)).unwrap();
    let result = Project::decode(&item.encode().unwrap()).unwrap();
    assert!(result.assets.is_empty());
    assert_ne!(result.doc.id, doc.id);
    assert_eq!(result.doc.title, "第二页");
    assert_eq!(result.doc.active_page, 0);
    assert_eq!(result.doc.pages.len(), 1);
    let page = &result.doc.pages[0].id;
    assert_ne!(page, &b);
    assert_eq!(result.shows.len(), 1);
    assert_eq!(result.shows[0].pages, [page.clone(), page.clone()]);
    assert_eq!(result.shows[0].regions, Some(vec![None, None]));
    assert_eq!(state.db.load_document(id).unwrap().unwrap(), doc);
    assert_eq!(state.db.load_slideshows(id).unwrap().len(), 2);
}

#[test]
fn exported_images_with_embedded_source_open_as_new_documents() {
    use crate::engine::dto::ExportSvgRequest;
    use ProjectRequest::*;
    let mut state = EngineState::in_memory();
    let id = doc::handle_doc_new(&mut state, Default::default())
        .unwrap()
        .doc
        .id;
    handle_project(
        &mut state,
        RenameDocument {
            id: id.clone(),
            name: "内嵌源".into(),
        },
    )
    .unwrap();
    fn export(state: &EngineState, embed: bool) -> Vec<u8> {
        super::export::handle_export_svg(
            state,
            ExportSvgRequest {
                embed_source: embed.then_some(true),
                ..ExportSvgRequest::default()
            },
        )
        .unwrap()
    }
    // 嵌了源数据的 SVG：还原成一份新文档，内容是导出时的样子
    let embedded = export(&state, true);
    let reply = open_copy(&mut state, &embedded, None).unwrap();
    assert!(matches!(reply, ProjectReply::Opened { warnings, .. } if warnings.is_empty()));
    let opened = state.editor.as_ref().unwrap();
    assert_ne!(opened.doc.id, id);
    assert_eq!(opened.doc.title, "内嵌源");
    assert_eq!(opened.doc.pages.len(), 1);
    assert_eq!(
        state.db.load_document(&id).unwrap().unwrap().title,
        "内嵌源"
    );
    // 没嵌源数据的 SVG / PNG：说清楚里面没有可还原的文档，不报「工程文件无效」
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png.extend_from_slice(&13u32.to_be_bytes());
    png.extend_from_slice(b"IHDR");
    png.extend_from_slice(&[0, 0, 0, 1, 0, 0, 0, 1]);
    let plain = export(&state, false);
    for plain in [plain, png] {
        match open_copy(&mut state, &plain, None) {
            Err(AppError::InvalidInput(message)) => {
                assert_eq!(message, "这张图片里没有可还原的文档")
            }
            other => panic!("没嵌源数据的图片应当报错，却成功了：{}", other.is_ok()),
        }
    }
    assert!(matches!(
        handle_project(&mut state, ProjectRequest::OpenPath { path: "x".into() }),
        Ok(ProjectReply::Cancelled)
    ));
}
