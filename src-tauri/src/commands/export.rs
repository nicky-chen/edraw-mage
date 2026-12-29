//! 导出命令：`export_svg`（单页或选区的 SVG 内容）/ `export_pdf`（指定页面的矢量 PDF）/
//! `file_save`（另存为对话框 + 写文件）。
//!
//! 前两个是只读的导出：`handle_*` 只拿引擎状态，桌面 IPC 与联调桥调用同一份实现，返回原始字节
//! （不走 JSON：SVG 是文本流、PDF 是二进制，塞进 JSON 数组体积要翻几倍）。
//! `file_save` 是纯界面能力，不碰引擎状态：另存为对话框只在桌面端的命令薄封装里开（rfd），
//! 联调桥下不开对话框、直接回「未保存」，界面改走浏览器下载。脚本指定路径时直接写盘。
//! 桌面多页图片的自动路径若重名，重新打开另存框。

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use tauri::State;

use crate::engine::dto::{
    ExportDxfRequest, ExportPdfRequest, ExportSvgRequest, FileSaveRequest, FileSaveResult,
};
use crate::engine::export::{self, EmbeddedImage};
use crate::engine::model::{Document, Element};
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

fn open_document(state: &EngineState) -> AppResult<&crate::engine::model::Document> {
    state
        .editor
        .as_ref()
        .map(|editor| &editor.doc)
        .ok_or_else(|| AppError::NotFound("尚未打开文档".to_string()))
}

/// 导出照文档自己的图层显隐：会话级「仅本视图隐藏」不参与导出，先把每页的临时隐藏集合清掉。
/// 没开过「仅本视图」时直接借用，不做额外复制。
fn export_document(state: &EngineState) -> AppResult<std::borrow::Cow<'_, Document>> {
    let doc = open_document(state)?;
    if doc
        .pages
        .iter()
        .all(|page| page.view_hidden_layers.is_empty() && page.view_drill.is_none())
    {
        return Ok(std::borrow::Cow::Borrowed(doc));
    }
    let mut clean = doc.clone();
    for page in &mut clean.pages {
        page.view_hidden_layers.clear();
        page.view_drill = None;
    }
    Ok(std::borrow::Cow::Owned(clean))
}

fn sheets(
    page: &crate::engine::model::Page,
    state: &EngineState,
    crop: Option<bool>,
) -> AppResult<Vec<crate::engine::geom::Bounds>> {
    crate::engine::render::export_sheets(page, &state.fonts, crop == Some(true))
        .ok_or_else(|| AppError::InvalidInput("自动分页超过 256 张，请调整页面尺寸".into()))
}

fn check_grid(req: &ExportSvgRequest) -> AppResult<()> {
    if req
        .grid
        .is_some_and(|step| [step.x, step.y].iter().any(|v| !(0.01..=1e7).contains(v)))
    {
        return Err(AppError::InvalidInput("无效的网格间隔".into()));
    }
    Ok(())
}

/// 一页写成 SVG 文件（UTF-8 字节）：`req.page` 指定哪一页，不给是当前页。只读：不动文档、不进撤销栈。
pub fn handle_export_svg(state: &EngineState, req: ExportSvgRequest) -> AppResult<Vec<u8>> {
    let clean = export_document(state)?;
    let doc = clean.as_ref();
    check_grid(&req)?;
    let index = req.page.map_or(doc.active_page, |page| page as usize);
    let page = doc.pages.get(index).ok_or_else(|| {
        AppError::InvalidInput(format!(
            "第 {} 页不存在（文档共 {} 页）",
            index + 1,
            doc.pages.len()
        ))
    })?;
    if let Some(ids) = req.selection {
        let invalid = || AppError::InvalidInput("导出选区已改变".into());
        if req.thumbnail.is_some()
            || index != doc.active_page
            || state
                .editor
                .as_ref()
                .is_none_or(|editor| editor.selection != ids)
        {
            return Err(invalid());
        }
        let context = super::field_context(state, doc)?;
        let env = crate::engine::placeholders::TextEnv::of(page, &context);
        return crate::engine::render::selection_svg(
            page,
            &state.fonts,
            &ids,
            req.transparent,
            &env,
        )
        .map(String::into_bytes)
        .ok_or_else(invalid);
    }
    if let Some(id) = req.thumbnail {
        let context = super::field_context(state, doc)?;
        let env = crate::engine::placeholders::TextEnv::of(page, &context);
        return crate::engine::render::item_thumbnail(page, &state.fonts, &id, &env)
            .map(String::into_bytes)
            .ok_or(AppError::NotFound(id));
    }
    let mut context = super::field_context(state, doc)?;
    context.index = index;
    let mut svg = export::page_svg_with_options(page, &state.fonts, context, &req);
    if req.paginate == Some(true) {
        use crate::engine::shapes::num;
        use std::fmt::Write;
        let bounds = sheets(page, state, req.crop)?;
        let end = svg.rfind("</svg>").expect("完整的页面 SVG");
        svg.truncate(end);
        for b in bounds {
            write!(
                svg,
                r#"<view data-sheet="1" viewBox="{} {} {} {}"/>"#,
                num(b.min_x),
                num(b.min_y),
                num(b.width()),
                num(b.height())
            )
            .unwrap();
        }
        svg.push_str("</svg>");
    }
    if req.embed_source == Some(true) {
        svg = embed_source(state, &doc.id, svg);
    }
    Ok(svg.into_bytes())
}

/// 单文件导出时把整份文档（.emage）嵌进 SVG：打开这个文件就能还原。取不到源数据（资源损坏）
/// 或嵌进去超过上限，就照常导出、只是不嵌——导出不该因为这一步失败。
fn embed_source(state: &EngineState, id: &str, svg: String) -> String {
    let Ok(project) = super::project::capture(state, id) else {
        return svg;
    };
    let Ok(bytes) = project.encode() else {
        return svg;
    };
    if bytes.len() > crate::engine::file_format::EMBED_LIMIT {
        return svg;
    }
    crate::engine::file_format::embed_in_svg(&svg, &bytes)
}

/// 一次取指定页底图和运动帧，避免逐帧跨 IPC 或混入另一个版本的路线。
pub fn handle_export_flow_svg(
    state: &EngineState,
    req: Option<ExportSvgRequest>,
) -> AppResult<Vec<u8>> {
    let clean = export_document(state)?;
    let doc = clean.as_ref();
    let req = req.unwrap_or_default();
    check_grid(&req)?;
    if req.selection.is_some() || req.thumbnail.is_some() || req.transparent {
        return Err(AppError::InvalidInput("动图只支持整页".into()));
    }
    let index = req.page.map_or(doc.active_page, |n| n as usize);
    let page = doc
        .pages
        .get(index)
        .ok_or_else(|| AppError::InvalidInput("页面不存在".into()))?;
    let mut context = super::field_context(state, doc)?;
    context.index = index;
    export::flow_svg(page, &state.fonts, context, &req)
        .map(String::into_bytes)
        .ok_or_else(|| AppError::InvalidInput("动图路径过多".into()))
}

/// CAD 选区先渲染完整页面，保留指向选区外的端点与绕障结果。
pub fn handle_export_dxf(state: &EngineState, req: Option<ExportDxfRequest>) -> AppResult<Vec<u8>> {
    let clean = export_document(state)?;
    let doc = clean.as_ref();
    let page = doc
        .pages
        .get(doc.active_page)
        .ok_or_else(|| AppError::NotFound("没有当前页".into()))?;
    let selection = req.and_then(|r| r.selection);
    let targets = if let Some(ids) = &selection {
        let wanted: std::collections::HashSet<_> = ids.iter().map(String::as_str).collect();
        if ids.is_empty()
            || ids.len() != wanted.len()
            || state.editor.as_ref().is_none_or(|e| &e.selection != ids)
            || page
                .elements
                .iter()
                .filter(|e| {
                    wanted.contains(e.base().id.as_str())
                        && !crate::engine::layers::is_hidden(page, e)
                })
                .count()
                != ids.len()
        {
            return Err(AppError::InvalidInput("导出选区已改变".into()));
        }
        Some(wanted)
    } else {
        None
    };
    Ok(export::page_dxf(page, &state.fonts, targets.as_ref()))
}

/// 按原页号导出。默认整份直接借用文档，仅指定范围或去背景时复制需要输出的页。
pub fn handle_export_pdf(state: &EngineState, req: Option<ExportPdfRequest>) -> AppResult<Vec<u8>> {
    let clean = export_document(state)?;
    let doc = clean.as_ref();
    let req = req.unwrap_or_default();
    let context = super::field_context(state, doc)?;
    let mut indices: Vec<usize> = match &req.pages {
        Some(pages) => pages.iter().map(|&n| n as usize).collect(),
        None => (0..doc.pages.len()).collect(),
    };
    indices.sort_unstable();
    indices.dedup();
    if indices.last().is_none_or(|&i| i >= doc.pages.len()) {
        return Err(AppError::InvalidInput("请选择有效页面".into()));
    }
    if let Some(steps) = &req.grids {
        if steps.len() != doc.pages.len()
            || indices.iter().any(|&i| {
                let step = steps[i];
                let size = doc.pages[i].size;
                ![step.x, step.y].iter().all(|v| (0.01..=1e7).contains(v))
                    || size.width / step.x + size.height / step.y > 50000.
            })
        {
            return Err(AppError::InvalidInput("无效的页面网格".into()));
        }
    }
    let subset;
    let output = if indices.len() == doc.pages.len() && req.omit_background != Some(true) {
        doc
    } else {
        subset = Document {
            id: doc.id.clone(),
            title: doc.title.clone(),
            active_page: 0,
            theme: doc.theme.clone(),
            sections: doc.sections.clone(),
            template: doc.template.clone(),
            repair_notes: Vec::new(),
            pages: indices
                .iter()
                .map(|&n| {
                    let mut page = doc.pages[n].clone();
                    if req.omit_background == Some(true) {
                        page.background = None;
                        page.background_image = None;
                    }
                    page
                })
                .collect(),
        };
        &subset
    };
    let plan = if req.paginate == Some(true) {
        output
            .pages
            .iter()
            .map(|page| sheets(page, state, req.crop))
            .collect::<AppResult<Vec<_>>>()?
    } else {
        Vec::new()
    };
    let images = embedded_images(state, output, Some(&indices))?;
    Ok(export::write_pdf_at(
        output,
        &state.fonts,
        true,
        &images,
        context,
        Some((&indices, &plan)),
        &req,
    ))
}

/// 按文档顺序报告第一处问题。隐藏层和折叠分支不参与渲染，共用资源只解码一次。
fn embedded_images(
    state: &EngineState,
    doc: &Document,
    original: Option<&[usize]>,
) -> AppResult<HashMap<String, EmbeddedImage>> {
    let mut images = HashMap::new();
    for (index, page) in doc.pages.iter().enumerate() {
        let index = original.map_or(index, |pages| pages[index]);
        let mut add = |asset_id: &str, kind: &str| -> AppResult<()> {
            if images.contains_key(asset_id) {
                return Ok(());
            }
            let location = || format!("第 {} 页「{}」的{kind}（{asset_id}）", index + 1, page.name);
            let record = state
                .db
                .load_asset(asset_id)
                .map_err(|err| AppError::Database(format!("{}读取失败，{err}", location())))?
                .ok_or_else(|| AppError::NotFound(format!("{}缺失", location())))?;
            let embedded = export::embed_image(&record.mime, &record.data).ok_or_else(|| {
                AppError::InvalidInput(format!("{}无法解码或超出尺寸限制", location()))
            })?;
            images.insert(asset_id.to_string(), embedded);
            Ok(())
        };
        if let Some(image) = &page.background_image {
            add(&image.asset_id, "背景图")?;
        }
        for element in &page.elements {
            if crate::engine::layers::is_hidden(page, element) {
                continue;
            }
            if let Some(pic) = element.fill_image() {
                add(&pic.asset_id, "填充图片")?;
            }
            match element {
                Element::Image(image) => add(&image.asset_id, "图片")?,
                Element::Shape(card) => {
                    if let Some(photo) = crate::engine::org::visible_photo(card) {
                        add(&photo.asset_id, "卡片照片")?;
                    }
                }
                _ => {}
            }
        }
    }
    Ok(images)
}

/// 联调桥下的 `file_save`：没有对话框。给了 `path` 就直接写盘，否则回「未保存」。
pub fn handle_file_save_without_dialog(req: FileSaveRequest) -> AppResult<FileSaveResult> {
    let FileSaveRequest {
        extension,
        data,
        path,
        ..
    } = req;
    save_to(path.map(PathBuf::from), &extension, &data)
}

/// 桌面端的「另存为」：弹系统对话框选位置，再把字节写进去。`parent` 让对话框贴在主窗口上
/// （模态 sheet）；测试与脚本不给它，对话框独立出现。用户取消返回 `saved: false`。
///
/// 对话框在 rfd 的后台线程上跑，这里 `.await` 不占着调用线程。
pub async fn save_with_dialog<R: tauri::Runtime>(
    parent: Option<&tauri::WebviewWindow<R>>,
    req: FileSaveRequest,
) -> AppResult<FileSaveResult> {
    let FileSaveRequest {
        file_name,
        extension,
        filter_name,
        data,
        path,
    } = req;
    let mut dialog = rfd::AsyncFileDialog::new()
        .set_title(&filter_name)
        .set_file_name(&file_name)
        .add_filter(&filter_name, &[extension.as_str()]);
    if let Some(window) = parent {
        dialog = dialog.set_parent(window);
    }
    let target = choose_target(dialog, path.map(PathBuf::from), &extension).await?;
    match target {
        Some(target) => target.write(&data),
        None => save_to(None, &extension, &data),
    }
}

/// 只有用户在系统另存框确认过的完整路径，或工程已关联的路径允许替换。
pub(super) struct SaveTarget {
    pub path: PathBuf,
    replace: bool,
}

impl SaveTarget {
    pub fn linked(path: PathBuf) -> Self {
        Self {
            path,
            replace: true,
        }
    }

    fn resolve(path: &Path, extension: &str, from_dialog: bool) -> AppResult<Self> {
        if path.file_name().is_none() {
            return Err(AppError::InvalidInput("保存路径为空".into()));
        }
        let full = with_extension(path, extension);
        Ok(Self {
            replace: from_dialog && full == path,
            path: full,
        })
    }

    fn needs_confirmation(&self) -> AppResult<bool> {
        if self.replace {
            return Ok(false);
        }
        match self.path.symlink_metadata() {
            Ok(_) => Ok(true),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(err) => Err(AppError::Io(format!("{}: {err}", self.path.display()))),
        }
    }

    pub fn write(&self, data: &[u8]) -> AppResult<FileSaveResult> {
        publish_after_write(&self.path, self.replace, |file| file.write_all(data))
            .map_err(|err| AppError::Io(format!("{}: {err}", self.path.display())))?;
        Ok(FileSaveResult {
            saved: true,
            path: Some(self.path.display().to_string()),
        })
    }
}

pub(super) async fn choose_target(
    dialog: rfd::AsyncFileDialog,
    suggested: Option<PathBuf>,
    extension: &str,
) -> AppResult<Option<SaveTarget>> {
    let mut picker = dialog.clone();
    let mut next = suggested;
    loop {
        let target = if let Some(path) = next.take() {
            SaveTarget::resolve(&path, extension, false)?
        } else if let Some(file) = picker.save_file().await {
            SaveTarget::resolve(file.path(), extension, true)?
        } else {
            return Ok(None);
        };
        if !target.needs_confirmation()? {
            return Ok(Some(target));
        }
        picker = dialog
            .clone()
            .set_directory(target.path.parent().unwrap_or(Path::new(".")))
            .set_file_name(
                target
                    .path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy(),
            );
    }
}

/// 联调脚本或取消保存。`path` 是落点（对话框选定的，或入参里给的）；`None` 表示没有落点
/// （对话框被取消、联调桥不开对话框）：什么都不写，回「未保存」。
fn save_to(path: Option<PathBuf>, extension: &str, data: &[u8]) -> AppResult<FileSaveResult> {
    match path {
        Some(path) => write_file(&path, extension, data),
        None => Ok(FileSaveResult {
            saved: false,
            path: None,
        }),
    }
}

/// 把字节写进 `path`，必要时补上扩展名。先写同目录的临时文件再改名：写一半失败不会留下坏文件，
/// 也不会把原来那个同名文件毁掉。
fn write_file(path: &Path, extension: &str, data: &[u8]) -> AppResult<FileSaveResult> {
    if path.as_os_str().is_empty() {
        return Err(AppError::InvalidInput("保存路径为空".to_string()));
    }
    SaveTarget::linked(with_extension(path, extension)).write(data)
}

/// 只清理由本次独占创建的文件。即使写入失败，也先释放文件句柄再尝试移除。
fn publish_after_write(
    path: &Path,
    replace: bool,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> std::io::Result<()> {
    use std::{fs, io};
    let previous = match fs::metadata(path) {
        Ok(_) if !replace => return Err(io::ErrorKind::AlreadyExists.into()),
        Ok(meta) if meta.permissions().readonly() => {
            return Err(io::ErrorKind::PermissionDenied.into())
        }
        Ok(meta) => Some(meta),
        Err(err) if err.kind() == io::ErrorKind::NotFound => None,
        Err(err) => return Err(err),
    };
    let temp = path.with_file_name(format!(".{}.part", uuid::Uuid::new_v4().simple()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    if previous.is_some() {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temp)?;
    let result = (|| {
        write(&mut file)?;
        if let Some(metadata) = previous {
            let permissions = metadata.permissions();
            #[cfg(unix)]
            let permissions = {
                use std::os::unix::fs::PermissionsExt;
                fs::Permissions::from_mode(permissions.mode() & 0o777)
            };
            file.set_permissions(permissions)?;
        }
        file.sync_all()
    })();
    drop(file);
    // 自动编号的目标在写临时文件期间也可能出现，最后一步仍须禁止覆盖。
    let result = result.and_then(|()| {
        if replace {
            fs::rename(&temp, path)
        } else {
            publish_new(&temp, path)
        }
    });
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn publish_new(temp: &Path, path: &Path) -> std::io::Result<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    Ok(renameat_with(CWD, temp, CWD, path, RenameFlags::NOREPLACE)?)
}

#[cfg(windows)]
fn publish_new(temp: &Path, path: &Path) -> std::io::Result<()> {
    use windows::{core::HSTRING, Win32::Storage::FileSystem::MoveFileW};
    let source = HSTRING::from(temp.as_os_str());
    let destination = HSTRING::from(path.as_os_str());
    // SAFETY: 两个路径由持有至调用结束的宽字符串提供。MoveFileW 不替换现有文件。
    unsafe { MoveFileW(&source, &destination) }.map_err(std::io::Error::other)
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn publish_new(temp: &Path, path: &Path) -> std::io::Result<()> {
    std::fs::hard_link(temp, path)?;
    std::fs::remove_file(temp)
}

/// 对话框里的文件名可能被用户删掉了扩展名：末尾不是这个扩展名就补上（已有的不重复加）。
fn with_extension(path: &Path, extension: &str) -> PathBuf {
    if extension.is_empty() {
        return path.to_path_buf();
    }
    let wanted = format!(".{extension}");
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    if name.to_lowercase().ends_with(&wanted.to_lowercase()) {
        path.to_path_buf()
    } else {
        PathBuf::from(format!("{}{wanted}", path.display()))
    }
}

#[tauri::command]
pub fn export_svg(
    state: State<'_, SharedState>,
    req: ExportSvgRequest,
) -> AppResult<tauri::ipc::Response> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    Ok(tauri::ipc::Response::new(handle_export_svg(&guard, req)?))
}

#[tauri::command]
pub fn export_flow_svg(
    state: State<'_, SharedState>,
    req: Option<ExportSvgRequest>,
) -> AppResult<tauri::ipc::Response> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    Ok(tauri::ipc::Response::new(handle_export_flow_svg(
        &guard, req,
    )?))
}

#[tauri::command]
pub fn export_dxf(
    state: State<'_, SharedState>,
    req: Option<ExportDxfRequest>,
) -> AppResult<tauri::ipc::Response> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    Ok(tauri::ipc::Response::new(handle_export_dxf(&guard, req)?))
}

#[tauri::command]
pub fn export_pdf(
    state: State<'_, SharedState>,
    req: Option<ExportPdfRequest>,
) -> AppResult<tauri::ipc::Response> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    Ok(tauri::ipc::Response::new(handle_export_pdf(&guard, req)?))
}

/// `window` 是发出调用的那个窗口：另存为对话框以它为父窗口。
#[tauri::command]
pub async fn file_save<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    req: FileSaveRequest,
) -> AppResult<FileSaveResult> {
    save_with_dialog(Some(&window), req).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::engine::dto::{InsertShapeRequest, NewDocRequest, TextCommitRequest};
    use crate::engine::model::ShapeKind;

    /// 新建文档并插入一个带中文文字的矩形。
    fn state_with_content() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let scene = crate::commands::edit::handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: ShapeKind::Rectangle,
                x: 10.0,
                y: 10.0,
                width: 120.0,
                height: 60.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: None,
                square: None,
                onto: None,
            },
        )
        .expect("插入");
        let id = scene.selection.expect("插入后选中").ids[0].clone();
        crate::commands::style::handle_text_commit(
            &mut state,
            TextCommitRequest {
                id,
                content: "导出测试".to_string(),
                zoom: 1.0,
            },
        )
        .expect("写文字");
        state
    }

    #[test]
    fn cad_export_is_read_only_and_separates_text_from_the_outline() {
        let state = state_with_content();
        let doc = open_document(&state).unwrap().clone();
        let bytes = handle_export_dxf(&state, None).unwrap();
        let data = String::from_utf8(bytes).unwrap();
        assert!(data.contains("$INSUNITS\r\n70\r\n4\r\n"));
        assert!(data.contains("LWPOLYLINE\r\n"));
        assert!(data.contains("TEXT\r\n"));
        assert!(data.contains("1\r\n导出测试\r\n"));
        assert!(data.ends_with("0\r\nEOF\r\n"));
        assert_eq!(open_document(&state).unwrap(), &doc);
        assert_eq!(
            handle_export_dxf(&EngineState::in_memory(), None)
                .unwrap_err()
                .code(),
            "not_found"
        );
    }

    #[test]
    fn export_options_are_read_only_and_validate_scope() {
        let state = state_with_content();
        let doc = open_document(&state).unwrap().clone();
        let ids = state.editor.as_ref().unwrap().selection.clone();
        let selected = |selection| {
            handle_export_dxf(
                &state,
                Some(ExportDxfRequest {
                    selection: Some(selection),
                }),
            )
        };
        assert_eq!(
            selected(ids.clone()).unwrap(),
            handle_export_dxf(&state, None).unwrap()
        );
        assert!(selected(vec![]).is_err());
        assert!(selected(vec!["stale".into()]).is_err());
        let req = ExportSvgRequest {
            crop: Some(true),
            grid: Some(crate::engine::geom::Point::new(8., 12.)),
            ..Default::default()
        };
        let svg = String::from_utf8(handle_export_svg(&state, req.clone()).unwrap()).unwrap();
        assert!(svg.contains("paper-grid") && !svg.contains("viewBox=\"0 0 842 595\""));
        let flow = String::from_utf8(handle_export_flow_svg(&state, Some(req)).unwrap()).unwrap();
        assert!(flow.contains("paper-grid"));
        assert!(handle_export_svg(
            &state,
            ExportSvgRequest {
                grid: Some(crate::engine::geom::Point::ZERO),
                ..Default::default()
            }
        )
        .is_err());
        assert_eq!(open_document(&state).unwrap(), &doc);
    }

    #[test]
    fn sheets_keep_the_origin_and_cut_only_the_outer_margins() {
        let state = state_with_content();
        let mut page = open_document(&state).unwrap().pages[0].clone();
        let Element::Shape(shape) = &mut page.elements[0] else {
            panic!()
        };
        shape.base.x = -60.;
        shape.base.y = -30.;
        let whole = sheets(&page, &state, None).unwrap();
        assert_eq!(whole.len(), 4);
        assert_eq!(
            (whole[0].min_x, whole[0].min_y),
            (-page.size.width, -page.size.height)
        );
        assert_eq!((whole[1].min_x, whole[2].min_y), (0., 0.));
        let trimmed = sheets(&page, &state, Some(true)).unwrap();
        assert_eq!(trimmed.len(), 4);
        assert!(trimmed[0].min_x > whole[0].min_x);
        assert_eq!((trimmed[0].max_x, trimmed[0].max_y), (0., 0.));
        assert_eq!((trimmed[3].min_x, trimmed[3].min_y), (0., 0.));
        page.default_layer.visible = false;
        assert_eq!(sheets(&page, &state, Some(true)).unwrap(), vec![whole[3]]);
        page.default_layer.visible = true;
        let Element::Shape(shape) = &mut page.elements[0] else {
            panic!()
        };
        shape.base.width = 300. * page.size.width;
        assert!(sheets(&page, &state, None).is_err());
    }

    #[test]
    fn exporting_needs_an_open_document() {
        let state = EngineState::in_memory();
        let svg = handle_export_svg(&state, ExportSvgRequest::default());
        assert_eq!(svg.expect_err("没有文档").code(), "not_found");
        assert_eq!(
            handle_export_pdf(&state, None)
                .expect_err("没有文档")
                .code(),
            "not_found"
        );
    }

    #[test]
    fn export_selection_crops_to_ink_and_rejects_stale_or_empty_targets() {
        let state = state_with_content();
        let ids = state.editor.as_ref().unwrap().selection.clone();
        assert_eq!(ids.len(), 1);
        let export = |ids, transparent| {
            handle_export_svg(
                &state,
                ExportSvgRequest {
                    selection: Some(ids),
                    transparent,
                    ..Default::default()
                },
            )
            .map(|v| String::from_utf8(v).unwrap())
        };
        let svg = export(ids.clone(), true).unwrap();
        assert!(svg.contains("导出测试") && svg.contains("<path"));
        assert!(!svg.contains(r#"width="842""#));
        let white = export(ids.clone(), false).unwrap();
        assert!(white.contains("<rect x=") && white.len() > svg.len());
        assert!(export(vec![], false).is_err());
        assert!(export(vec!["old".to_owned()], true).is_err());
        assert_eq!(state.editor.as_ref().unwrap().selection, ids);
    }

    #[test]
    fn export_svg_returns_the_current_page_as_a_standalone_file() {
        let state = state_with_content();
        let svg = handle_export_svg(&state, ExportSvgRequest::default()).expect("svg");
        let svg = String::from_utf8(svg).expect("UTF-8");
        assert!(
            svg.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg xmlns="),
            "{svg}"
        );
        assert!(svg.ends_with("</svg>"));
        assert!(
            svg.contains("<rect width=\"842\" height=\"595\" fill=\"#ffffff\"/>"),
            "不透明时铺纸面白：{svg}"
        );
        // 透明背景：没有底色
        let transparent = handle_export_svg(
            &state,
            ExportSvgRequest {
                transparent: true,
                ..ExportSvgRequest::default()
            },
        )
        .expect("svg");
        let transparent = String::from_utf8(transparent).expect("UTF-8");
        assert!(
            !transparent.contains("<rect width=\"842\""),
            "{transparent}"
        );
    }

    #[test]
    fn export_svg_can_embed_the_project_for_round_trip() {
        use crate::engine::file_format::{embedded_in, Project};
        let state = state_with_content();
        let plain = handle_export_svg(&state, ExportSvgRequest::default()).expect("svg");
        assert!(
            !String::from_utf8_lossy(&plain).contains("<metadata"),
            "缺省不嵌"
        );
        let embedded = handle_export_svg(
            &state,
            ExportSvgRequest {
                embed_source: Some(true),
                ..ExportSvgRequest::default()
            },
        )
        .expect("svg");
        let embedded = String::from_utf8(embedded).expect("UTF-8");
        assert!(
            embedded.contains(r#"<metadata id="edraw-mage" encoding="base64">"#),
            "内嵌在根元素开头：{embedded}"
        );
        assert!(embedded.ends_with("</svg>"));
        let project =
            Project::decode(&embedded_in(embedded.as_bytes()).expect("内嵌的工程")).expect("工程");
        let current = state.editor.as_ref().expect("编辑器").doc.clone();
        assert_eq!(project.doc.id, current.id);
        assert_eq!(project.doc.pages, current.pages);
        assert_eq!(project.doc, current);
    }

    #[test]
    fn pdf_rejects_missing_and_broken_visible_assets_with_page_context() {
        use crate::engine::model::{BackgroundImage, ImageElement};
        use crate::engine::org::CardPhoto;
        let mut state = state_with_content();
        let mut doc = open_document(&state).unwrap().clone();
        doc.pages.push(doc.pages[0].clone());
        doc.pages[1].name = "附图".into();
        let base = doc.pages[1].elements[0].base().clone();
        let check = |state: &EngineState, doc: &Document, kind: &str| {
            let err = embedded_images(state, doc, None)
                .expect_err("缺少图片时不能输出")
                .to_string();
            for part in ["第 2 页", "附图", "missing", kind] {
                assert!(err.contains(part), "{err}");
            }
        };
        doc.pages[1].elements = vec![Element::Image(ImageElement::new(
            base,
            "missing",
            "image/png",
            1,
            1,
            "a.png",
        ))];
        check(&state, &doc, "图片");
        doc.pages[1].default_layer.visible = false;
        assert!(embedded_images(&state, &doc, None).unwrap().is_empty());
        doc.pages[1].default_layer.visible = true;
        doc.pages[1].elements = doc.pages[0].elements.clone();
        let Element::Shape(card) = &mut doc.pages[1].elements[0] else {
            unreachable!()
        };
        card.photo = Some(Box::new(CardPhoto {
            asset_id: "missing".into(),
            width: 1,
            height: 1,
        }));
        assert!(embedded_images(&state, &doc, None).unwrap().is_empty());
        let Element::Shape(card) = &mut doc.pages[1].elements[0] else {
            unreachable!()
        };
        card.shape = ShapeKind::OrgCard;
        check(&state, &doc, "卡片照片");
        doc.pages[1].elements.clear();
        doc.pages[1].background_image = Some(BackgroundImage {
            asset_id: "missing".into(),
            fit: Default::default(),
            width: 1.,
            height: 1.,
        });
        check(&state, &doc, "背景图");
        state
            .db
            .insert_asset(&crate::database::AssetRecord {
                id: "missing".into(),
                mime: "image/png".into(),
                width: 1,
                height: 1,
                data: vec![0],
            })
            .unwrap();
        check(&state, &doc, "无法解码");
        state.editor.as_mut().unwrap().doc = doc;
        assert!(handle_export_pdf(&state, None).is_err());
        assert!(handle_export_pdf(
            &state,
            Some(ExportPdfRequest {
                pages: Some(vec![0]),
                ..Default::default()
            })
        )
        .is_ok());
        assert!(handle_export_pdf(
            &state,
            Some(ExportPdfRequest {
                omit_background: Some(true),
                ..Default::default()
            })
        )
        .is_ok());
    }

    #[test]
    fn export_pdf_covers_every_page() {
        let mut state = state_with_content();
        crate::commands::arrange::handle_page(
            &mut state,
            crate::engine::dto::PageRequest {
                action: crate::engine::dto::PageAction::Add,
                zoom: 1.0,
            },
        )
        .expect("加页");
        let pdf = handle_export_pdf(&state, None).expect("pdf");
        assert!(pdf.starts_with(b"%PDF-"), "PDF 文件头");
        // 两页各一个页面对象
        let text = String::from_utf8_lossy(&pdf).into_owned();
        let pages = text.matches("/Type/Page/").count();
        assert_eq!(pages, 2, "{text}");
        let subset = |pages| {
            handle_export_pdf(
                &state,
                Some(ExportPdfRequest {
                    pages: Some(pages),
                    ..Default::default()
                }),
            )
        };
        assert!(subset(vec![]).is_err());
        assert!(subset(vec![0, 2]).is_err());
        assert_eq!(
            String::from_utf8_lossy(&subset(vec![1, 1]).unwrap())
                .matches("/Type/Page/")
                .count(),
            1
        );
        assert_eq!(
            String::from_utf8_lossy(&subset(vec![1, 0]).unwrap())
                .matches("/Type/Page/")
                .count(),
            2
        );
        // 只读：当前页、文档都不动
        let editor = state.editor.as_ref().expect("editor");
        assert_eq!(editor.doc.active_page, 1);
        assert_eq!(editor.doc.pages.len(), 2);
    }

    #[test]
    fn export_svg_can_take_any_page_without_switching_to_it() {
        let mut state = state_with_content();
        crate::commands::arrange::handle_page(
            &mut state,
            crate::engine::dto::PageRequest {
                action: crate::engine::dto::PageAction::Add,
                zoom: 1.0,
            },
        )
        .expect("加页");
        // 不指定页：当前页（刚加的空白页）
        let current = handle_export_svg(&state, ExportSvgRequest::default()).expect("svg");
        assert!(!String::from_utf8_lossy(&current).contains("导出测试"));
        // 指定第一页：带文字的那页，当前页不变
        let first = handle_export_svg(
            &state,
            ExportSvgRequest {
                transparent: false,
                page: Some(0),
                ..Default::default()
            },
        )
        .expect("svg");
        assert!(String::from_utf8_lossy(&first).contains("导出测试"));
        assert_eq!(state.editor.as_ref().expect("editor").doc.active_page, 1);
        // 没有那一页：invalid_input，带上页数
        let err = handle_export_svg(
            &state,
            ExportSvgRequest {
                transparent: false,
                page: Some(5),
                ..Default::default()
            },
        )
        .expect_err("越界");
        assert_eq!(err.code(), "invalid_input");
    }

    /// 临时目录里的一个空目录，用例之间互不干扰；返回它的路径。
    fn scratch_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("edraw-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("建临时目录");
        dir
    }

    #[test]
    fn inferred_save_destinations_require_confirmation_before_replacement() {
        let dir = scratch_dir();
        for (name, extension) in [("图-2.png", "png"), ("副本.emage", "emage")] {
            let file = dir.join(name);
            let numbered = SaveTarget::resolve(&file, extension, false).unwrap();
            assert!(!numbered.needs_confirmation().unwrap());
            numbered.write(b"original").unwrap();
            assert!(numbered.needs_confirmation().unwrap());
            let appended = SaveTarget::resolve(&file.with_extension(""), extension, true).unwrap();
            assert!(appended.needs_confirmation().unwrap());
            assert!(appended.write(b"unconfirmed").is_err());
            let renamed = SaveTarget::resolve(&dir.join("renamed"), extension, true).unwrap();
            assert!(!renamed.needs_confirmation().unwrap());
            renamed.write(b"copy").unwrap();
            assert_eq!(std::fs::read(&file).unwrap(), b"original");
            let confirmed = SaveTarget::resolve(&file, extension, true).unwrap();
            assert!(!confirmed.needs_confirmation().unwrap());
            confirmed.write(b"confirmed").unwrap();
            assert_eq!(std::fs::read(&file).unwrap(), b"confirmed");
        }
        assert_eq!(dir.read_dir().unwrap().count(), 4);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn numbered_export_does_not_replace_a_file_created_mid_write() {
        let dir = scratch_dir();
        let path = dir.join("report-3.png");
        publish_after_write(&path, false, |f| {
            f.write_all(b"new")?;
            std::fs::write(&path, b"other")
        })
        .unwrap_err();
        assert_eq!(std::fs::read(&path).unwrap(), b"other");
        assert_eq!(dir.read_dir().unwrap().count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn interrupted_project_write_preserves_reopenable_original_and_removes_partial_data() {
        use crate::engine::file_format::Project;
        let dir = scratch_dir();
        let path = dir.join("原始.emage");
        let project = Project {
            doc: state_with_content().editor.unwrap().doc,
            shows: Vec::new(),
            assets: Default::default(),
        };
        let bytes = project.encode().unwrap();
        write_file(&path, "emage", &bytes).unwrap();
        let error = publish_after_write(&path, true, |file| {
            file.write_all(&bytes[..bytes.len() / 2])?;
            Err(std::io::ErrorKind::Interrupted.into())
        })
        .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::Interrupted);
        let saved = std::fs::read(&path).unwrap();
        assert_eq!(saved, bytes);
        assert_eq!(Project::decode(&saved).unwrap().doc, project.doc);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn process_exit_mid_save_leaves_a_reopenable_project_and_allows_retry() {
        use crate::engine::file_format::Project;
        use std::{fs, process};

        // 子进程在写到一半时直接退出，跳过析构和错误清理。只操作父测试新建的目录。
        const CHILD: &str = "EDRAW_TEST_EXIT_DURING_SAVE";
        if std::env::var_os(CHILD).is_some() {
            let path = Path::new("原件.emage");
            let bytes = fs::read(path).unwrap();
            publish_after_write(path, true, |file| {
                file.write_all(&bytes[..bytes.len() / 2])?;
                file.sync_all()?;
                process::exit(86)
            })
            .unwrap();
            panic!("子进程不应完成替换");
        }

        let dir = scratch_dir();
        let path = dir.join("原件.emage");
        let mut project = Project {
            doc: state_with_content().editor.unwrap().doc,
            shows: Vec::new(),
            assets: Default::default(),
        };
        let bytes = project.encode().unwrap();
        write_file(&path, "emage", &bytes).unwrap();
        let status = process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "commands::export::tests::process_exit_mid_save_leaves_a_reopenable_project_and_allows_retry"])
            .env(CHILD, "1")
            .current_dir(&dir)
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(86));
        let saved = fs::read(&path).unwrap();
        assert_eq!(saved, bytes);
        assert_eq!(Project::decode(&saved).unwrap().doc, project.doc);
        let partial = fs::read_dir(&dir)
            .unwrap()
            .map(|item| item.unwrap().path())
            .find(|file| file.extension().is_some_and(|ext| ext == "part"))
            .unwrap();
        assert_eq!(fs::read(&partial).unwrap(), bytes[..bytes.len() / 2]);

        // 重试不能拿旧片段当成原件，也不能擅自清理其他写入者的临时文件。
        project.doc.title.push_str("（重试）");
        write_file(&path, "emage", &project.encode().unwrap()).unwrap();
        assert_eq!(
            Project::decode(&fs::read(&path).unwrap()).unwrap().doc,
            project.doc
        );
        assert_eq!(fs::read(&partial).unwrap(), bytes[..bytes.len() / 2]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_folder_and_read_only_folder_do_not_replace_the_original_project() {
        use crate::engine::file_format::Project;
        let dir = scratch_dir();
        let path = dir.join("original.emage");
        let project = Project {
            doc: state_with_content().editor.unwrap().doc,
            shows: Vec::new(),
            assets: Default::default(),
        };
        let bytes = project.encode().unwrap();
        write_file(&path, "emage", &bytes).unwrap();
        let moved = dir.with_file_name(uuid::Uuid::new_v4().to_string());
        std::fs::rename(&dir, &moved).unwrap();
        assert!(write_file(&path, "emage", b"new").is_err());
        assert!(!dir.exists());
        std::fs::rename(&moved, &dir).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let initial = std::fs::metadata(&dir).unwrap().permissions();
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
            // 特权进程可能仍能写入，以本目录实际能否创建临时文件为准。
            let probe = dir.join("probe");
            let denied = std::fs::File::create(&probe).is_err();
            let retry = denied.then(|| write_file(&path, "emage", b"new"));
            std::fs::set_permissions(&dir, initial).unwrap();
            if let Some(result) = retry {
                assert!(result.is_err());
            } else {
                std::fs::remove_file(probe).unwrap();
            }
        }
        let saved = std::fs::read(&path).unwrap();
        assert_eq!(saved, bytes);
        assert_eq!(Project::decode(&saved).unwrap().doc, project.doc);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_rename_and_read_only_destination_leave_no_part_files() {
        let dir = scratch_dir();
        let path = dir.join("old.pdf");
        std::fs::write(&path, b"old").unwrap();
        let original = std::fs::metadata(&path).unwrap().permissions();
        let mut permissions = original.clone();
        permissions.set_readonly(true);
        std::fs::set_permissions(&path, permissions).unwrap();
        assert!(write_file(&path, "pdf", b"new").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"old");
        std::fs::set_permissions(&path, original).unwrap();
        let occupied = dir.join("occupied.pdf");
        std::fs::create_dir(&occupied).unwrap();
        assert!(write_file(&occupied, "pdf", b"new").is_err());
        assert!(occupied.is_dir());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn replacement_keeps_existing_file_mode() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch_dir();
        let path = dir.join("private.png");
        std::fs::write(&path, b"old").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o4640)).unwrap();
        write_file(&path, "png", b"new").unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o7777,
            0o640
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn file_save_without_a_dialog_writes_to_the_given_path_and_adds_the_extension() {
        let dir = scratch_dir();
        let target = dir.join("导出测试");
        let result = handle_file_save_without_dialog(FileSaveRequest {
            file_name: "导出测试".to_string(),
            extension: "pdf".to_string(),
            filter_name: "PDF 文件".to_string(),
            data: b"%PDF-1.7".to_vec(),
            path: Some(target.display().to_string()),
        })
        .expect("写盘");
        assert!(result.saved);
        let written = dir.join("导出测试.pdf");
        assert_eq!(
            result.path.as_deref(),
            Some(written.display().to_string().as_str())
        );
        assert_eq!(std::fs::read(&written).expect("读回"), b"%PDF-1.7");
        // 已经带着扩展名的不重复加
        let again = handle_file_save_without_dialog(FileSaveRequest {
            path: Some(written.display().to_string()),
            data: b"second".to_vec(),
            ..FileSaveRequest {
                file_name: String::new(),
                extension: "pdf".to_string(),
                filter_name: String::new(),
                data: Vec::new(),
                path: None,
            }
        })
        .expect("写盘");
        assert_eq!(
            again.path.as_deref(),
            Some(written.display().to_string().as_str())
        );
        assert_eq!(std::fs::read(&written).expect("读回"), b"second");
        // 不留临时文件
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .expect("列目录")
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(leftovers, vec!["导出测试.pdf".to_string()]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn file_save_without_a_path_reports_that_nothing_was_saved() {
        let result = handle_file_save_without_dialog(FileSaveRequest {
            file_name: "x".to_string(),
            extension: "png".to_string(),
            filter_name: "PNG".to_string(),
            data: Vec::new(),
            path: None,
        })
        .expect("不报错");
        assert_eq!(
            result,
            FileSaveResult {
                saved: false,
                path: None
            }
        );
    }

    #[test]
    fn a_cancelled_dialog_saves_nothing() {
        // 对话框被取消时落点是 None：什么都不写（更不能在当前目录悄悄留下文件）
        let result = save_to(None, "png", &[1, 3, 3, 7]).expect("取消不是错误");
        assert_eq!(
            result,
            FileSaveResult {
                saved: false,
                path: None
            }
        );
        assert!(!Path::new(".png").exists());
    }

    #[test]
    fn an_empty_path_is_rejected_instead_of_writing_into_the_working_directory() {
        let err = save_to(Some(PathBuf::new()), "png", &[]).expect_err("空路径");
        assert_eq!(err.code(), "invalid_input");
        assert!(!Path::new(".png").exists());
    }

    #[test]
    fn file_save_reports_io_errors_instead_of_panicking() {
        let dir = scratch_dir();
        // 父目录是个文件：写不进去
        let blocker = dir.join("blocker");
        std::fs::write(&blocker, b"not a directory").expect("造一个挡路的文件");
        let err = handle_file_save_without_dialog(FileSaveRequest {
            file_name: "x".to_string(),
            extension: "png".to_string(),
            filter_name: "PNG".to_string(),
            data: Vec::new(),
            path: Some(blocker.join("out.png").display().to_string()),
        })
        .expect_err("写不进去");
        assert_eq!(err.code(), "io");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn extensions_are_added_case_insensitively() {
        assert_eq!(
            with_extension(Path::new("/tmp/a.PNG"), "png")
                .display()
                .to_string(),
            "/tmp/a.PNG"
        );
        assert_eq!(
            with_extension(Path::new("/tmp/a"), "png")
                .display()
                .to_string(),
            "/tmp/a.png"
        );
        assert_eq!(
            with_extension(Path::new("/tmp/a.pdf"), "png")
                .display()
                .to_string(),
            "/tmp/a.pdf.png"
        );
    }
}
