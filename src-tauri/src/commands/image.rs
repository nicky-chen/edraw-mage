//! 图片命令：`image_insert`（插入图片）/ `image_replace`（替换图片）/ `asset_get`（取图片资源），
//! 以及桌面端的 `image_pick_file`（系统文件对话框）与 `image_read_file`（按路径读拖进窗口的文件）。
//!
//! 图片字节存库（`assets` 表），文档里的图片元素只引用资源 id；字节在前端与引擎之间一律以
//! data URL 传递（浏览器里的文件选择框读出来的是它，桌面端对话框选完给的也是它）。
//! 画布上显示时前端按渲染项的 `href`（`asset:<id>`）经 `asset_get` 取一次，之后按 id 复用。

use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::State;
use ts_rs::TS;

use crate::commands::{active_page, commit_autosave, commit_change, scene_snapshot};
use crate::database::AssetRecord;
use crate::engine::dto::SceneDto;
use crate::engine::geom::{element_bounds, Bounds};
use crate::engine::image::{self, PixelSize, MAX_IMAGE_BYTES};
use crate::engine::model::{new_id, Element, ElementBase, ImageElement, Page};
use crate::engine::ops;
use crate::engine::text::vector::{outline_text, VectorTextRun};
use crate::engine::text::vertical::{render_vertical, VerticalDraft};
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

/// 图片按 96 DPI 换算成页面单位（1 px = 0.75 pt）：一张 800×600 的截图画出来是 600×450 pt。
const PIXELS_PER_POINT: f64 = 96.0 / 72.0;
/// 没给可视区时图片显示尺寸的上限（pt）：再大的图等比缩到这个尺寸以内。
pub(super) const MAX_IMAGE_SIDE: f64 = 480.0;
/// 图片塞进可视区时四周至少留出的边距（pt）。
const FIT_MARGIN: f64 = 16.0;
/// `image_insert` 入参：把一张图片插到当前页。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/InsertImageRequest.ts"
)]
pub struct InsertImageRequest {
    /// 图片内容：`data:<mime>;base64,<字节>`。认的是字节里的文件头，data URL 声明的类型不作数。
    pub data_url: String,
    /// 图片中心的落点（页面坐标）。
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
    /// 当前可视区（页面坐标）。给了它，图片比可视区大就等比缩到装得下、找空位也不出它的范围；
    /// 不给就不缩（只有 [`MAX_IMAGE_SIDE`] 的上限），页面会按「自动扩展」长大。
    #[serde(default)]
    #[ts(optional)]
    pub within: Option<Bounds>,
    /// 原始文件名（只给界面显示）；不给就是空。
    #[serde(default)]
    #[ts(optional)]
    pub name: Option<String>,
    // 异步读取开始时的文档、页面。旧调用方可省略。
    #[serde(default)]
    #[ts(optional)]
    pub target: Option<(String, String)>,
}

/// `asset_upload` 入参：只把图片存进资源表（不落元素）。页面背景图这类「引用一张图」的功能用它。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/AssetUploadRequest.ts"
)]
pub struct AssetUploadRequest {
    /// 图片内容（data URL），认字节里的文件头。
    pub data_url: String,
    /// 原始文件名（只给界面显示）；不给就是空。
    #[serde(default)]
    #[ts(optional)]
    pub name: Option<String>,
}

/// `asset_upload` 返回：资源 id 与它的信息；`width_pt` / `height_pt` 是按 96 DPI 换算的显示尺寸。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/UploadedAsset.ts")]
pub struct UploadedAsset {
    pub id: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub width_pt: f64,
    pub height_pt: f64,
}

/// `image_replace` 入参：换掉某个图片元素的内容，位置、尺寸、旋转、边框与阴影都不动。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ImageReplaceRequest.ts"
)]
pub struct ImageReplaceRequest {
    /// 要替换的图片元素。
    pub id: String,
    pub data_url: String,
    pub zoom: f64,
    /// 新图片的原始文件名；不给就是空。
    #[serde(default)]
    #[ts(optional)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ImageReplacement.ts")]
pub struct ImageReplacement {
    pub id: String,
    pub expected_asset: String,
    pub data_url: String,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ImageBatchRequest.ts"
)]
pub struct ImageBatchRequest {
    pub target: (String, String),
    pub changes: Vec<ImageReplacement>,
    pub zoom: f64,
}

/// `asset_get` 入参：按 id 取一个图片资源。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/AssetRequest.ts")]
pub struct AssetRequest {
    /// 资源 id：渲染项的 `href` 去掉 `asset:` 前缀。
    pub id: String,
}

/// 一个图片资源（`asset_get` 返回）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ImageAsset.ts")]
pub struct ImageAsset {
    pub id: String,
    /// MIME 类型（`image/png` …）。
    pub mime: String,
    /// 像素尺寸。
    pub width: u32,
    pub height: u32,
    /// 字节（base64 的 data URL）：前端直接当 `<image>` 的地址。
    pub data_url: String,
}

/// 选中的一个图片文件（桌面端 `image_pick_file` 返回）。还没入库：接着经 `image_insert` 交进去。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PickedImage.ts")]
pub struct PickedImage {
    /// 原始文件名（显示用）。
    pub name: String,
    pub mime: String,
    /// 像素尺寸。
    pub width: u32,
    pub height: u32,
    /// 字节（base64 的 data URL）。
    pub data_url: String,
}

/// `image_read_file` 入参：按路径读一个本地图片文件（桌面端把文件拖进窗口时，系统只给得出路径）。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(
    export,
    export_to = "../../src/lib/types/bindings/ImageReadFileRequest.ts"
)]
pub struct ImageReadFileRequest {
    pub path: String,
}

fn no_document() -> AppError {
    AppError::NotFound("尚未打开文档".to_string())
}

/// 只读查看模式：写资源表的入口（插入 / 替换 / 上传）在存字节之前先看它——只读下文档不动，
/// 存进去的资源谁也不引用，白占库空间。
fn is_read_only(state: &EngineState) -> bool {
    state.editor.as_ref().is_some_and(|editor| editor.read_only)
}

/// 图片显示尺寸的上限（宽, 高）：给了可视区就是它去掉边距，没给就是每边 [`MAX_IMAGE_SIDE`]。
fn size_limit(within: Option<&Bounds>) -> (f64, f64) {
    match within {
        Some(within) => (
            (within.width() - 2.0 * FIT_MARGIN).max(1.0),
            (within.height() - 2.0 * FIT_MARGIN).max(1.0),
        ),
        None => (MAX_IMAGE_SIDE, MAX_IMAGE_SIDE),
    }
}

/// 图片画多大：像素尺寸按 96 DPI 换算成页面单位；任何一边超过上限就等比缩小到刚好装下
/// （只缩不放——小图标不会被放大）。最小 1pt。富文本粘贴也按它限制每张图。
pub(super) fn display_size(pixels: PixelSize, limit: (f64, f64)) -> (f64, f64) {
    let width = pixels.width as f64 / PIXELS_PER_POINT;
    let height = pixels.height as f64 / PIXELS_PER_POINT;
    let scale = (limit.0 / width).min(limit.1 / height).min(1.0);
    ((width * scale).max(1.0), (height * scale).max(1.0))
}

/// 落点与页面上已有元素挨着就挪到附近的空位（与插入图形同一个级联偏移）。
fn avoid_existing(page: &Page, base: ElementBase, within: Option<&Bounds>) -> ElementBase {
    let (rect, _, container_id) =
        crate::engine::placement::place(page, element_bounds(&base), within.copied());
    ElementBase {
        container_id,
        x: rect.min_x,
        y: rect.min_y,
        width: rect.width(),
        height: rect.height(),
        ..base
    }
}

/// 只把图片存进资源表：返回新资源的信息（背景图这类引用走它，不落元素、不进撤销栈）。
/// 只读查看下拒收（`invalid_input`）：返回类型不是场景，没法静默返回，而且存进去也没人用。
pub fn handle_asset_upload(
    state: &mut EngineState,
    req: AssetUploadRequest,
) -> AppResult<UploadedAsset> {
    if is_read_only(state) {
        return Err(AppError::InvalidInput("只读查看中不能上传图片".to_string()));
    }
    let (format, pixels, bytes) = image::parse_data_url(&req.data_url)?;
    let id = new_id();
    state.db.insert_asset(&AssetRecord {
        id: id.clone(),
        mime: format.mime.to_string(),
        width: pixels.width,
        height: pixels.height,
        data: bytes,
    })?;
    Ok(UploadedAsset {
        id,
        mime: format.mime.to_string(),
        width: pixels.width,
        height: pixels.height,
        width_pt: f64::from(pixels.width) * 0.75,
        height_pt: f64::from(pixels.height) * 0.75,
    })
}

/// 插入图片：图片中心落在 (x, y)，插入后选中它，撤销一步撤得掉。图片字节先存进资源表、
/// 再把元素放进页面——资源写不进去时文档不动；文档那一步失败留下的资源没人引用，
/// 下次清理（[`prune_orphan_assets`]）会收走。只读查看下静默返回场景：资源不存、文档不动。
pub fn handle_image_insert(
    state: &mut EngineState,
    req: InsertImageRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    if is_read_only(state) {
        return scene_snapshot(state, zoom);
    }
    super::check_target(state, req.target.as_ref())?;
    let (format, pixels, bytes) = image::parse_data_url(&req.data_url)?;
    if !req.x.is_finite() || !req.y.is_finite() {
        return Err(AppError::InvalidInput("图片的落点得是有限坐标".to_string()));
    }
    let asset_id = new_id();
    {
        let EngineState { editor, db, .. } = state;
        let editor = editor.as_mut().ok_or_else(no_document)?;
        let page = active_page(editor)?.clone();
        super::ensure_insert_layer(&page)?;
        let (width, height) = display_size(pixels, size_limit(req.within.as_ref()));
        let base = ElementBase::new(req.x - width / 2.0, req.y - height / 2.0, width, height);
        let mut element = Element::Image(ImageElement::new(
            avoid_existing(&page, base, req.within.as_ref()),
            asset_id.clone(),
            format.mime,
            pixels.width,
            pixels.height,
            req.name.unwrap_or_default(),
        ));
        crate::engine::layers::assign_target(&page, &mut element);
        let id = element.base().id.clone();
        db.insert_asset(&AssetRecord {
            id: asset_id,
            mime: format.mime.to_string(),
            width: pixels.width,
            height: pixels.height,
            data: bytes,
        })?;
        let change = ops::insert_elements(active_page(editor)?, &[element]);
        commit_change(editor, change, None)?;
        editor.selection = vec![id];
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 替换图片：元素的内容换成另一张图，位置、尺寸、旋转、镜像、边框、阴影都不动。旧资源不在这里删——
/// 撤销一步它就回来；等它既不在页面上、也没有撤销栈再要它的时候由清理收走。
/// 锁定的图片也能换（锁的是「拖得动」的几何，与样式、文字同理）。选区不变。
/// 只读查看下静默返回场景：新图不存进资源表、文档不动。
pub fn handle_image_replace(
    state: &mut EngineState,
    req: ImageReplaceRequest,
) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    if is_read_only(state) {
        return scene_snapshot(state, zoom);
    }
    let (format, pixels, bytes) = image::parse_data_url(&req.data_url)?;
    let asset_id = new_id();
    {
        let EngineState { editor, db, .. } = state;
        let editor = editor.as_mut().ok_or_else(no_document)?;
        let page = active_page(editor)?.clone();
        let element = page
            .elements
            .iter()
            .find(|element| element.base().id == req.id)
            .ok_or_else(|| AppError::NotFound(format!("元素 {} 不存在", req.id)))?;
        if !matches!(element, Element::Image(_)) {
            return Err(AppError::InvalidInput(format!(
                "元素 {} 不是图片，换不了图片",
                req.id
            )));
        }
        if !crate::engine::layers::allows_edit(&page, element) {
            return scene_snapshot(state, zoom);
        }
        let mut updated = element.clone();
        if let Element::Image(image) = &mut updated {
            image.rebind(
                asset_id.clone(),
                format.mime,
                pixels.width,
                pixels.height,
                req.name.unwrap_or_default(),
            );
        }
        db.insert_asset(&AssetRecord {
            id: asset_id,
            mime: format.mime.to_string(),
            width: pixels.width,
            height: pixels.height,
            data: bytes,
        })?;
        let change = ops::update_elements(&page, &[updated])?;
        commit_change(editor, change, None)?;
    }
    commit_autosave(state)?;
    scene_snapshot(state, zoom)
}

/// 先核对全部目标并解码全部新图。资源在同一事务内写入，图形共享一条历史。
/// 只读查看下静默返回场景：资源不存、文档不动。
pub fn handle_image_replace_batch(
    state: &mut EngineState,
    req: ImageBatchRequest,
) -> AppResult<SceneDto> {
    if is_read_only(state) {
        return scene_snapshot(state, req.zoom);
    }
    super::check_target(state, Some(&req.target))?;
    let EngineState { editor, db, .. } = state;
    let editor = editor.as_mut().ok_or_else(no_document)?;
    let page = active_page(editor)?;
    if req.changes.is_empty() || req.changes.len() > page.elements.len() {
        return Err(AppError::InvalidInput("待替换的图片数量无效".into()));
    }
    let mut targets: std::collections::HashMap<_, _> = page
        .elements
        .iter()
        .filter(|e| {
            matches!(e, Element::Image(_))
                && crate::engine::layers::allows_edit(page, e)
                && !e.base().locked
                && !e.base().protection.style
                && !e.base().protection.select
        })
        .map(|e| (e.base().id.as_str(), e))
        .collect();
    let mut updates = Vec::new();
    let mut assets = Vec::new();
    let mut bytes_left = 48 * 1024 * 1024usize;
    for change in req.changes {
        let Some(Element::Image(original)) = targets.remove(change.id.as_str()) else {
            return Err(AppError::InvalidInput("图片不可修改或被重复指定".into()));
        };
        if original.asset_id != change.expected_asset {
            return Err(AppError::InvalidInput("图片已经变更".into()));
        }
        let (format, pixels, data) = image::parse_data_url(&change.data_url)?;
        bytes_left = bytes_left
            .checked_sub(data.len())
            .ok_or_else(|| AppError::InvalidInput("图片总大小超过 48 MiB".into()))?;
        let mut updated = original.clone();
        let id = new_id();
        updated.rebind(
            id.clone(),
            format.mime,
            pixels.width,
            pixels.height,
            change.name,
        );
        updates.push(Element::Image(updated));
        assets.push(AssetRecord {
            id,
            mime: format.mime.into(),
            width: pixels.width,
            height: pixels.height,
            data,
        });
    }
    let change = ops::update_elements(page, &updates)?;
    db.insert_attachments(&assets)?;
    commit_change(editor, change, None)?;
    commit_autosave(state)?;
    scene_snapshot(state, req.zoom)
}

/// 按 id 取一个图片资源（含字节的 data URL）：画布第一次显示某个资源、导出嵌图时用。
pub fn handle_asset_get(state: &EngineState, req: AssetRequest) -> AppResult<ImageAsset> {
    let asset = state
        .db
        .load_asset(&req.id)?
        .ok_or_else(|| AppError::NotFound(format!("图片资源 {} 不存在", req.id)))?;
    Ok(ImageAsset {
        data_url: image::to_data_url(&asset.mime, &asset.data),
        id: asset.id,
        mime: asset.mime,
        width: asset.width,
        height: asset.height,
    })
}

/// 换了一份打开的文档之后收掉没人引用的图片资源（库里的任何页面都不再引用的）。
///
/// 只在「新编辑器刚建立、撤销栈为空」的时刻调——新建文档、从模板新建、草稿恢复：撤销栈里的
/// 旧快照可能还引用着页面上已经删掉的图片（撤销一步它就回来），那时清理会把它的字节弄丢。
/// 别的文档还引用着的一律留着。清理失败只告警，不挡住新建文档。
pub(crate) fn prune_orphan_assets(state: &mut EngineState) {
    let Some(editor) = &state.editor else { return };
    if let Err(err) = state.db.prune_except_clipboard(&editor.clipboard) {
        log::warn!("清理没人引用的图片资源失败: {err}");
    }
}

// ---------------------------------------------------------------------------
// 桌面端：系统文件对话框
// ---------------------------------------------------------------------------

/// 文件对话框里各种图片的扩展名。
fn image_extensions() -> Vec<&'static str> {
    image::IMAGE_FORMATS
        .iter()
        .flat_map(|format| format.extensions.iter().copied())
        .collect()
}

/// 读一个图片文件：校验大小、按文件头认格式与像素尺寸，转成 data URL。
/// 对话框选完与测试共用；路径由调用方给，不写死。
pub(crate) fn load_image_file(path: &Path) -> AppResult<PickedImage> {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let bytes =
        std::fs::read(path).map_err(|err| AppError::Io(format!("读取图片 {name} 失败: {err}")))?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(AppError::InvalidInput(format!(
            "图片太大了：最大 {} MB",
            MAX_IMAGE_BYTES / (1024 * 1024)
        )));
    }
    let (format, size) = image::image_bytes(&bytes)?;
    Ok(PickedImage {
        name,
        mime: format.mime.to_string(),
        width: size.width,
        height: size.height,
        data_url: image::to_data_url(format.mime, &bytes),
    })
}

/// 弹出系统文件对话框选一张图片；取消返回 `None`。会阻塞到用户选完——只能在主线程之外的线程上调。
#[cfg_attr(test, allow(dead_code, reason = "测试构建里不弹系统对话框"))]
fn pick_image_file_blocking() -> AppResult<Option<PickedImage>> {
    let picked = rfd::FileDialog::new()
        .set_title("插入图片")
        .add_filter("图片", &image_extensions())
        .pick_file();
    picked.map(|path| load_image_file(&path)).transpose()
}

async fn pick_image_file() -> AppResult<Option<PickedImage>> {
    #[cfg(test)]
    {
        // 集成测试用 mock 运行时：没有真正的窗口与事件循环，弹不出系统对话框。命令可达即可。
        Ok(None)
    }
    #[cfg(not(test))]
    {
        // 对话框阻塞到用户选完：放线程池，不占异步运行时的线程（系统对话框也要求从主线程之外调）
        tauri::async_runtime::spawn_blocking(pick_image_file_blocking)
            .await
            .map_err(|_| AppError::Io("无法打开文件对话框".to_string()))?
    }
}

/// 桌面端：弹出系统文件对话框选一张图片（PNG / JPG / GIF / WebP / SVG），读成 data URL；
/// 用户取消返回 `None`。选完的图片接着经 `image_insert` 放进页面。
/// 对话框关掉后把焦点还给窗口：不这样的话要先用鼠标点一下界面，快捷键才有反应。
#[tauri::command]
pub async fn image_pick_file<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> AppResult<Option<PickedImage>> {
    let picked = pick_image_file().await?;
    focus_window(&app);
    Ok(picked)
}

/// 只使用系统交互式选区，按 Esc 后无图返回。测试和浏览器桥都不得启动系统截屏。
#[cfg(all(target_os = "macos", not(test)))]
fn capture_region() -> AppResult<Option<PickedImage>> {
    use std::os::unix::fs::DirBuilderExt;
    let dir = std::env::temp_dir().join(format!("capture-{}", uuid::Uuid::new_v4()));
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&dir)
        .map_err(|err| AppError::Io(err.to_string()))?;
    let path = dir.join("screenshot.png");
    let result = match std::process::Command::new("/usr/sbin/screencapture")
        .args(["-i", "-x", "-t", "png"])
        .arg(&path)
        .status()
    {
        Ok(status) if status.success() && path.is_file() => load_image_file(&path).map(Some),
        Ok(_) if !path.exists() => Ok(None),
        _ => Err(AppError::Io("无法截取所选区域".into())),
    };
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_dir(dir);
    result
}

#[tauri::command]
pub async fn screen_capture<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    hide: bool,
) -> AppResult<Option<PickedImage>> {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        use tauri::Manager;
        let window = app
            .get_webview_window("main")
            .ok_or_else(|| AppError::Io("未找到主窗口".into()))?;
        if hide {
            window.hide().map_err(|err| AppError::Io(err.to_string()))?;
        }
        let result = tauri::async_runtime::spawn_blocking(capture_region).await;
        if hide {
            window.show().map_err(|err| AppError::Io(err.to_string()))?;
        }
        focus_window(&app);
        result.map_err(|err| AppError::Io(err.to_string()))?
    }
    #[cfg(any(not(target_os = "macos"), test))]
    {
        let _ = (app, hide);
        Ok(None)
    }
}

/// 把焦点还给应用的窗口（它只有一个）：系统对话框关掉之后调。
#[cfg(not(test))]
fn focus_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    if let Some(window) = app.webview_windows().values().next() {
        let _ = window.set_focus();
    }
}

/// 测试构建里没有真正的窗口：什么都不做（命令对运行时是泛型的，mock 运行时才调得通）。
#[cfg(test)]
fn focus_window<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {}

/// 桌面端：按路径读一个图片文件（PNG / JPG / GIF / WebP / SVG），读成 data URL（还没入库，
/// 接着经 `image_insert` 放进页面）。把文件拖进窗口时系统在原生层接走、只给得出路径，才需要它；
/// 读不了、不是图片都原样报错。联调桥里没有这个命令（浏览器读不了本地路径）。
#[tauri::command]
pub fn image_read_file(req: ImageReadFileRequest) -> AppResult<PickedImage> {
    load_image_file(Path::new(&req.path))
}

// ---------------------------------------------------------------------------
// Tauri 命令薄封装
// ---------------------------------------------------------------------------

pub fn handle_vertical_text_render(req: VerticalDraft) -> AppResult<Option<PickedImage>> {
    Ok(render_vertical(&req).map(|image| PickedImage {
        name: "vertical.svg".into(),
        mime: "image/svg+xml".into(),
        width: image.width,
        height: image.height,
        data_url: image::to_data_url("image/svg+xml", image.svg.as_bytes()),
    }))
}

#[tauri::command]
pub fn vertical_text_render(req: VerticalDraft) -> AppResult<Option<PickedImage>> {
    handle_vertical_text_render(req)
}

/// 只生成矢量图，不写资源表。用户确认时走既有的图片插入与撤销。
pub fn handle_vector_text_render(
    state: &mut EngineState,
    req: Vec<VectorTextRun>,
) -> AppResult<Option<PickedImage>> {
    Ok(outline_text(&req, &state.fonts).map(|image| PickedImage {
        name: "vector.svg".into(),
        mime: "image/svg+xml".into(),
        width: image.width,
        height: image.height,
        data_url: image::to_data_url("image/svg+xml", image.svg.as_bytes()),
    }))
}

#[tauri::command]
pub fn vector_text_render(
    state: State<'_, SharedState>,
    req: Vec<VectorTextRun>,
) -> AppResult<Option<PickedImage>> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_vector_text_render(&mut guard, req)
}

#[tauri::command]
pub fn asset_upload(
    state: State<'_, SharedState>,
    req: AssetUploadRequest,
) -> AppResult<UploadedAsset> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_asset_upload(&mut guard, req)
}

#[tauri::command]
pub fn image_insert(state: State<'_, SharedState>, req: InsertImageRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_image_insert(&mut guard, req)
}

#[tauri::command]
pub fn image_replace(
    state: State<'_, SharedState>,
    req: ImageReplaceRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_image_replace(&mut guard, req)
}

/// `image_crop` 入参：裁剪会话的收尾。`apply` 为真把整段裁剪落成一步撤销（HistoryKind::Crop），
/// 为假整段还原（回到进入裁剪模式前的样子）。
#[derive(Debug, Clone, PartialEq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/ImageCropRequest.ts")]
pub struct ImageCropRequest {
    pub apply: bool,
    pub zoom: f64,
}

/// 裁剪会话收尾：整段裁剪模式（多次拖手柄）是一步撤销——拖的时候只改内存里的 `crop`，
/// 由这里统一应用或还原。没有裁剪会话时什么都不做。
pub fn handle_image_crop(state: &mut EngineState, req: ImageCropRequest) -> AppResult<SceneDto> {
    let zoom = req.zoom;
    let modified = {
        let editor = state
            .editor
            .as_mut()
            .ok_or_else(|| AppError::NotFound("document".into()))?;
        if req.apply {
            super::edit::apply_crop_session(editor)
        } else {
            super::edit::cancel_crop_session(editor);
            false
        }
    };
    if modified {
        commit_autosave(state)?;
    }
    scene_snapshot(state, zoom)
}

#[tauri::command]
pub fn image_crop(state: State<'_, SharedState>, req: ImageCropRequest) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_image_crop(&mut guard, req)
}

#[tauri::command]
pub fn image_replace_batch(
    state: State<'_, SharedState>,
    req: ImageBatchRequest,
) -> AppResult<SceneDto> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_image_replace_batch(&mut guard, req)
}

#[tauri::command]
pub fn asset_get(state: State<'_, SharedState>, req: AssetRequest) -> AppResult<ImageAsset> {
    let guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_asset_get(&guard, req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::arrange::{handle_arrange, handle_clipboard, handle_page};
    use crate::commands::doc::{
        handle_doc_close, handle_doc_new, handle_doc_open, handle_doc_restore,
    };
    use crate::commands::edit::{
        handle_element_delete, handle_gesture_begin, handle_gesture_end, handle_gesture_update,
        handle_glue_points, handle_redo, handle_selection_pick, handle_selection_set, handle_undo,
        hit_element,
    };
    use crate::commands::style::{
        handle_element_style_set, handle_style_copy, handle_text_style_set,
    };
    use crate::commands::text_find::handle_doc_stats;
    use crate::database::Database;
    use crate::engine::dto::{
        ArrangeAction, ArrangeRequest, ClipboardAction, ClipboardRequest, DeleteRequest,
        ElementIdRequest, GestureBeginRequest, GestureKind, GesturePoint, NewDocRequest,
        PageAction, PageRequest, PickRequest, SceneRequest, SelectionSetRequest, ShadowPatch,
        StrokePatch, StyleCopyRequest, StyleRequest, TextStylePatch, TextStyleRequest,
    };
    use crate::engine::geom::handles::Handle;
    use crate::engine::geom::{Bounds, Point};
    use crate::engine::model::{DashStyle, Fill, FillKind, Shadow, ShapeElement, ShapeKind};
    use crate::engine::ops::{Alignment, Reorder};
    use crate::engine::render::RenderItemKind;
    use crate::store::Editor;

    /// 一个真实的 1×1 透明 PNG：测试里的图片都拿它的文件头改尺寸（引擎只读文件头，不解码像素）。
    const PNG_1X1: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    fn assert_close(actual: f64, expected: f64) {
        assert!((actual - expected).abs() < 1e-6, "{actual} ≠ {expected}");
    }

    /// `width × height` 像素的 PNG 字节（改 IHDR 里的尺寸）。
    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = PNG_1X1.to_vec();
        bytes[16..20].copy_from_slice(&width.to_be_bytes());
        bytes[20..24].copy_from_slice(&height.to_be_bytes());
        bytes
    }

    fn png_url(width: u32, height: u32) -> String {
        image::to_data_url("image/png", &png(width, height))
    }

    fn insert_req(data_url: String, x: f64, y: f64) -> InsertImageRequest {
        InsertImageRequest {
            target: None,
            data_url,
            x,
            y,
            zoom: 1.0,
            within: None,
            name: Some("照片.png".to_string()),
        }
    }

    fn new_doc(state: &mut EngineState) {
        handle_doc_new(state, NewDocRequest::default()).expect("新建");
    }

    /// 新建文档并插入一张 400×300 像素的图片（画出来 300×225 pt），中心在 (x, y)。返回场景。
    fn doc_with_image(state: &mut EngineState, x: f64, y: f64) -> SceneDto {
        new_doc(state);
        handle_image_insert(state, insert_req(png_url(400, 300), x, y)).expect("插入图片")
    }

    fn page(state: &EngineState) -> &Page {
        &state.editor.as_ref().expect("编辑器").doc.pages[0]
    }

    fn page_mut(state: &mut EngineState) -> &mut Page {
        &mut state.editor.as_mut().expect("编辑器").doc.pages[0]
    }

    fn editor(state: &EngineState) -> &Editor {
        state.editor.as_ref().expect("编辑器")
    }

    /// 页面上全部图片的（元素 id, 资源 id），按页面顺序。
    fn images(state: &EngineState) -> Vec<(String, String)> {
        page(state)
            .elements
            .iter()
            .filter_map(|element| match element {
                Element::Image(image) => Some((image.base.id.clone(), image.asset_id.clone())),
                _ => None,
            })
            .collect()
    }

    /// 页面上唯一那张图片的（元素 id, 资源 id）。
    fn one_image(state: &EngineState) -> (String, String) {
        let mut list = images(state);
        assert_eq!(list.len(), 1, "页面上应恰好有一张图片");
        list.pop().expect("上面断言过非空")
    }

    /// 第一张图片的可变引用。
    fn first_image(state: &mut EngineState) -> &mut ImageElement {
        let index = page(state)
            .elements
            .iter()
            .position(|element| matches!(element, Element::Image(_)))
            .expect("页面上有图片");
        let Element::Image(image) = &mut page_mut(state).elements[index] else {
            unreachable!("上面按它找到的")
        };
        image
    }

    fn geometry(state: &EngineState, id: &str) -> (f64, f64, f64, f64, f64) {
        let base = page(state)
            .elements
            .iter()
            .find(|element| element.base().id == id)
            .expect("元素")
            .base();
        (base.x, base.y, base.width, base.height, base.rotation)
    }

    fn assert_geometry(state: &EngineState, id: &str, x: f64, y: f64, w: f64, h: f64) {
        let actual = geometry(state, id);
        assert!(
            (actual.0 - x).abs() < 1e-6
                && (actual.1 - y).abs() < 1e-6
                && (actual.2 - w).abs() < 1e-6
                && (actual.3 - h).abs() < 1e-6,
            "{actual:?} ≠ ({x}, {y}, {w}, {h})"
        );
    }

    fn at(x: f64, y: f64) -> GesturePoint {
        GesturePoint {
            x,
            y,
            zoom: 1.0,
            shift: false,
            alt: None,
            snap: None,
            hide_ruler_guides: None,
        }
    }

    fn select(state: &mut EngineState, ids: &[&str]) {
        handle_selection_set(
            state,
            SelectionSetRequest {
                nested: None,
                ids: ids.iter().map(|id| id.to_string()).collect(),
                zoom: 1.0,
            },
        )
        .expect("选中");
    }

    /// 拾取之后的选区（排序后）。
    fn pick(state: &mut EngineState, x: f64, y: f64) -> Vec<String> {
        let mut ids = handle_selection_pick(
            state,
            PickRequest {
                nested: None,
                cycle_after: None,
                x,
                y,
                zoom: 1.0,
                additive: false,
            },
        )
        .expect("拾取")
        .selection
        .map(|selection| selection.ids)
        .unwrap_or_default();
        ids.sort();
        ids
    }

    fn begin(state: &mut EngineState, kind: GestureKind, x: f64, y: f64) {
        handle_gesture_begin(
            state,
            GestureBeginRequest {
                kind,
                x,
                y,
                zoom: 1.0,
                copy: None,
                recognize: None,
                spring: None,
            },
        )
        .expect("开手势");
    }

    fn undo(state: &mut EngineState) -> SceneDto {
        handle_undo(state, SceneRequest { zoom: 1.0 }).expect("撤销")
    }

    fn redo(state: &mut EngineState) -> SceneDto {
        handle_redo(state, SceneRequest { zoom: 1.0 }).expect("重做")
    }

    fn clipboard(state: &mut EngineState, action: ClipboardAction) -> SceneDto {
        handle_clipboard(
            state,
            ClipboardRequest {
                target: None,
                action,
                at: None,
                zoom: 1.0,
            },
        )
        .expect("剪贴板")
    }

    fn arrange(state: &mut EngineState, action: ArrangeAction) -> SceneDto {
        handle_arrange(
            state,
            ArrangeRequest {
                transform_target: None,
                action,
                zoom: 1.0,
            },
        )
        .expect("排列")
    }

    fn delete(state: &mut EngineState) {
        handle_element_delete(state, DeleteRequest { zoom: 1.0 }).expect("删除");
    }

    fn style(
        state: &mut EngineState,
        stroke: Option<StrokePatch>,
        shadow: Option<ShadowPatch>,
    ) -> SceneDto {
        handle_element_style_set(
            state,
            StyleRequest {
                shadow_size: None,
                flow_animation: None,
                shadow_edit: None,
                replace_colors: None,
                fill_opacity: None,
                fill: Some(Fill {
                    image: None,
                    kind: FillKind::Solid,
                    color: Some("#ff0000".to_string()),
                    gradient: None,
                    opacity: 1.0,
                    tone: None,
                    end_tone: None,
                    tile: None,
                }),
                stroke,
                begin_arrow: None,
                end_arrow: None,
                connector_kind: None,
                shadow,
                zoom: 1.0,
                avoid: None,
                text_color: None,
            },
        )
        .expect("样式")
    }

    /// 直接往页面上放一个矩形（不经插入命令）。
    fn put_rect(state: &mut EngineState, x: f64, y: f64, w: f64, h: f64) -> String {
        let mut element = Element::Shape(ShapeElement::new(x, y, w, h, ShapeKind::Rectangle));
        if let Element::Shape(shape) = &mut element {
            shape.base.id = new_id();
        }
        let id = element.base().id.clone();
        page_mut(state).elements.push(element);
        id
    }

    fn temp_path(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("edraw-image-{tag}-{}", new_id()))
    }

    #[test]
    fn attachments_survive_save_import_and_do_not_alias_images() {
        use crate::commands::attachments::handle_element_attachments_set;
        use crate::engine::file_format::{references, Project};
        use serde_json::json;
        let mut state = EngineState::in_memory();
        let scene = doc_with_image(&mut state, 100., 100.);
        let (id, asset) = one_image(&state);
        let request =
            |files| serde_json::from_value(json!({"id":id,"zoom":1,"files":files})).unwrap();
        let data = png_url(400, 300);
        let same = data.split_once(',').unwrap().1;
        assert!(handle_element_attachments_set(
            &mut state,
            request(json!([{"name":"a","file_name":"../b","data":same}]))
        )
        .is_err());
        assert!(handle_element_attachments_set(
            &mut state,
            request(json!([{"name":"a","file_name":"b","asset_id":asset}]))
        )
        .is_err());
        handle_element_attachments_set(&mut state,request(json!([{"name":"a","file_name":"a.png","data":same},{"name":"b","file_name":"b.txt","data":"YWJj"}]))).unwrap();
        let doc = state.db.load_document(&scene.doc.id).unwrap().unwrap();
        let assets = references(&doc)
            .into_iter()
            .map(|id| {
                let bytes = state.db.load_asset(&id).unwrap().unwrap().data;
                (id, bytes)
            })
            .collect();
        let project = Project {
            doc,
            assets,
            shows: vec![],
        };
        let mut copy = Project::decode(&project.encode().unwrap()).unwrap();
        state.db.import_project(&mut copy, None).unwrap();
        assert_eq!(copy.assets.len(), 3);
        let mut changed = copy.doc.pages[0].elements[0].clone();
        let files = crate::engine::protection::base_mut(&mut changed)
            .attachments
            .as_mut()
            .unwrap();
        assert_ne!(files[0].asset_id, asset);
        assert_eq!(&copy.assets[&files[1].asset_id], b"abc");
        files[0].asset_id = asset;
        copy.doc.pages[0].elements[0] = changed;
        assert!(copy.attachment_ids().is_err());
    }

    // ---- 插入 ----

    #[test]
    fn inserting_an_image_centres_it_on_the_drop_point_selects_it_and_stores_the_bytes() {
        let mut state = EngineState::in_memory();
        let scene = doc_with_image(&mut state, 400.0, 300.0);
        let (id, asset_id) = one_image(&state);
        let item = &scene.items[0];
        // 400×300 像素按 96 DPI 是 300×225 pt，中心落在落点上
        assert_eq!(item.kind, RenderItemKind::Image);
        assert_eq!(
            (item.x, item.y, item.width, item.height),
            (250.0, 187.5, 300.0, 225.0)
        );
        assert_eq!(
            item.href.as_deref(),
            Some(format!("asset:{asset_id}").as_str())
        );
        assert_eq!(item.stroke_width, 0.0, "刚插入的图片没有边框");
        assert_eq!(item.shadow, None);
        assert_eq!(scene.selection.as_ref().expect("插入后选中").ids, [id]);
        assert!(scene.doc.can_undo, "插入是一步撤销");
        assert!(!scene.doc.dirty, "插入后自动保存");
        // 字节在资源表里；文档里只有引用
        let asset = state
            .db
            .load_asset(&asset_id)
            .expect("读库")
            .expect("资源在库");
        assert_eq!(asset.data, png(400, 300));
        assert_eq!(
            (asset.mime.as_str(), asset.width, asset.height),
            ("image/png", 400, 300)
        );
        let stored = state
            .db
            .load_document(&scene.doc.id)
            .expect("load")
            .expect("在库");
        assert_eq!(stored, editor(&state).doc, "落库的文档与内存里的一致");
        // 内容范围就是这张图
        assert_eq!(
            scene.content_bounds,
            Some(Bounds::from_rect(250.0, 187.5, 300.0, 225.0))
        );
        // 元素上记着像素尺寸、类型与文件名
        let image = first_image(&mut state);
        assert_eq!((image.pixel_width, image.pixel_height), (400, 300));
        assert_eq!(image.name, "照片.png");
        assert_eq!(image.mime, "image/png");
    }

    #[test]
    fn big_images_shrink_to_the_visible_area_and_small_ones_are_not_enlarged() {
        let mut state = EngineState::in_memory();
        new_doc(&mut state);
        // 可视区 400×300（去掉边距是 368×268）：2000×1000 像素（1500×750 pt）等比缩到刚好装下
        let view = Bounds::from_rect(100.0, 100.0, 400.0, 300.0);
        let scene = handle_image_insert(
            &mut state,
            InsertImageRequest {
                within: Some(view),
                ..insert_req(png_url(2000, 1000), 300.0, 250.0)
            },
        )
        .expect("插入");
        let item = &scene.items[0];
        assert_close(item.width, 368.0);
        assert_close(item.height, 184.0);
        // 中心不动，整张图落在可视区里
        assert_close(item.x + item.width / 2.0, 300.0);
        assert_close(item.y + item.height / 2.0, 250.0);
        assert!(view.contains(Bounds::from_rect(item.x, item.y, item.width, item.height)));
        // 像素尺寸照记原图的
        assert_eq!(first_image(&mut state).pixel_width, 2000);

        // 小图标（16×16 像素 = 12×12 pt）不会被放大
        let scene = handle_image_insert(&mut state, insert_req(png_url(16, 16), 700.0, 500.0))
            .expect("插入");
        let item = &scene.items[1];
        assert_close(item.width, 12.0);
        assert_close(item.height, 12.0);

        // 不给可视区：上限是每边 480 pt（位置会被前面的图片级联开，只看尺寸）
        let scene = handle_image_insert(&mut state, insert_req(png_url(2000, 1000), 400.0, 300.0))
            .expect("插入");
        assert_close(scene.items[2].width, 480.0);
        assert_close(scene.items[2].height, 240.0);
    }

    #[test]
    fn an_image_dropped_on_existing_elements_cascades_to_a_free_spot() {
        let mut state = EngineState::in_memory();
        new_doc(&mut state);
        put_rect(&mut state, 300.0, 225.0, 100.0, 100.0);
        // 160×160 像素 = 120×120 pt，中心正落在那个矩形上：挪到附近的空位（与插入图形同一个级联偏移）。
        // 图片比矩形还大，横竖都得让开整整一格的宽度（6 格 = 120 pt）才不压着：最近的空位是右边那一格
        let scene = handle_image_insert(&mut state, insert_req(png_url(160, 160), 350.0, 275.0))
            .expect("插入");
        let item = &scene.items[1];
        assert_eq!((item.width, item.height), (120.0, 120.0));
        let image_box = Bounds::from_rect(item.x, item.y, item.width, item.height);
        assert!(
            !image_box.intersects(Bounds::from_rect(300.0, 225.0, 100.0, 100.0)),
            "图片压在了矩形上：{image_box:?}"
        );
        assert_close(item.x, 410.0);
        assert_close(item.y, 215.0);
        assert_eq!(scene.selection.expect("插入后选中").ids.len(), 1);
    }

    // ---- 命中与手势 ----

    #[test]
    fn picking_hits_the_whole_image_including_transparent_parts_and_follows_rotation() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (id, _) = one_image(&state);
        // 图片占 (50,37.5)–(350,262.5)：中间（哪怕是透明像素）点得中
        assert_eq!(pick(&mut state, 150.0, 150.0), [id.as_str()]);
        // 边外 3pt（拾取容差 4 屏幕像素内）也算；6pt 外就不算了
        assert_eq!(pick(&mut state, 47.0, 150.0), [id.as_str()]);
        assert!(pick(&mut state, 44.0, 150.0).is_empty());
        assert!(pick(&mut state, 150.0, 270.0).is_empty());
        assert!(pick(&mut state, 357.0, 269.0).is_empty(), "对角外侧");

        // 绕中心 (200,150) 转 90°：占 (87.5,0)–(312.5,300)
        first_image(&mut state).base.rotation = 90.0;
        assert_eq!(
            pick(&mut state, 100.0, 290.0),
            [id.as_str()],
            "转过去的那一竖条"
        );
        assert!(
            pick(&mut state, 60.0, 20.0).is_empty(),
            "原来的位置已经空出来一块"
        );
        assert_eq!(pick(&mut state, 200.0, 150.0), [id]);

        // 直接问命中判定也是同一个结论
        let page = page(&state).clone();
        let element = &page.elements[0];
        assert!(hit_element(&page, element, Point::new(100.0, 290.0), 1.0));
        assert!(!hit_element(&page, element, Point::new(60.0, 20.0), 1.0));
    }

    #[test]
    fn moving_resizing_rotating_and_flipping_an_image_behave_like_a_shape() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (id, _) = one_image(&state);

        // 移动
        begin(&mut state, GestureKind::Move { target: None }, 200.0, 150.0);
        handle_gesture_update(&mut state, at(260.0, 190.0)).expect("手势帧");
        assert_geometry(&state, &id, 110.0, 77.5, 300.0, 225.0);
        handle_gesture_end(&mut state, at(260.0, 190.0)).expect("收尾");
        assert_geometry(&state, &id, 110.0, 77.5, 300.0, 225.0);

        // 东南角手柄按住 Shift 等比缩放（4:3）：角沿对角线拖出去 (100,75) → 放大 1/3：400×300，
        // 固定的西北角 (110,77.5) 不动
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::Se,
                target: None,
            },
            410.0,
            302.5,
        );
        handle_gesture_end(
            &mut state,
            GesturePoint {
                shift: true,
                ..at(510.0, 377.5)
            },
        )
        .expect("收尾");
        assert_geometry(&state, &id, 110.0, 77.5, 400.0, 300.0);

        // 不按 Shift 拉右边的手柄：只拉宽，高不变
        begin(
            &mut state,
            GestureKind::Resize {
                handle: Handle::E,
                target: None,
            },
            510.0,
            227.5,
        );
        handle_gesture_end(&mut state, at(560.0, 227.5)).expect("收尾");
        assert_geometry(&state, &id, 110.0, 77.5, 450.0, 300.0);

        // 旋转手柄：从中心正右方拖到正下方，顺时针 90°；中心 (335,227.5) 不动
        begin(
            &mut state,
            GestureKind::Rotate { target: None },
            435.0,
            227.5,
        );
        handle_gesture_end(&mut state, at(335.0, 327.5)).expect("收尾");
        let (x, y, w, h, rotation) = geometry(&state, &id);
        assert_close(rotation, 90.0);
        assert_close(x + w / 2.0, 335.0);
        assert_close(y + h / 2.0, 227.5);

        // 翻转、设置大小（旋转过的保持中心不动）
        arrange(&mut state, ArrangeAction::Flip { horizontal: true });
        assert!(first_image(&mut state).base.flip_h);
        arrange(
            &mut state,
            ArrangeAction::SetSize {
                width: Some(80.0),
                height: Some(60.0),
                keep_ratio: None,
            },
        );
        assert_geometry(&state, &id, 295.0, 197.5, 80.0, 60.0);
        assert_close(geometry(&state, &id).4, 90.0);

        // 一步撤销撤销一步
        undo(&mut state);
        assert_geometry(&state, &id, 110.0, 77.5, 450.0, 300.0);
        assert!(first_image(&mut state).base.flip_h, "只撤销了设置大小");
    }

    #[test]
    fn a_locked_image_does_not_move_or_delete_but_can_still_be_picked() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (id, _) = one_image(&state);
        arrange(&mut state, ArrangeAction::Lock);
        assert!(first_image(&mut state).base.locked);
        // 锁定后选择集收起；点一下重新选中它（用来解锁）
        assert_eq!(pick(&mut state, 200.0, 150.0), [id.as_str()]);
        let depth = editor(&state).history.depth();
        begin(&mut state, GestureKind::Move { target: None }, 200.0, 150.0);
        handle_gesture_end(&mut state, at(300.0, 300.0)).expect("收尾");
        assert_geometry(&state, &id, 50.0, 37.5, 300.0, 225.0);
        assert_eq!(
            editor(&state).history.depth(),
            depth,
            "锁定的元素不动，也没有新的历史步"
        );
        // 锁定的元素删不掉
        select(&mut state, &[&id]);
        delete(&mut state);
        assert_eq!(page(&state).elements.len(), 1);
        // 解锁之后能删：删掉后资源先留着（撤销一步就回来）
        select(&mut state, &[&id]);
        arrange(&mut state, ArrangeAction::Unlock);
        assert!(!first_image(&mut state).base.locked);
        delete(&mut state);
        assert!(page(&state).elements.is_empty());
        assert_eq!(state.db.asset_count().expect("count"), 1);
    }

    // ---- 撤销 / 替换 / 剪贴板 ----

    #[test]
    fn undo_takes_an_inserted_image_out_and_redo_brings_it_back_with_its_bytes() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (id, asset_id) = one_image(&state);
        let scene = undo(&mut state);
        assert!(scene.items.is_empty(), "一步撤销撤掉插入");
        assert!(scene.selection.is_none());
        // 撤销之后资源还在：重做一步图片就回来
        assert!(state.db.load_asset(&asset_id).expect("load").is_some());
        let scene = redo(&mut state);
        assert_eq!(scene.items.len(), 1);
        assert_eq!(
            scene.items[0].href.as_deref(),
            Some(format!("asset:{asset_id}").as_str())
        );
        assert_eq!(scene.selection.expect("重做后选中").ids, [id]);
        assert_eq!(
            state
                .db
                .load_asset(&asset_id)
                .expect("load")
                .expect("在")
                .data,
            png(400, 300)
        );
    }

    #[test]
    fn replacing_an_image_keeps_its_geometry_and_style_but_swaps_the_bytes() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (id, old_asset) = one_image(&state);
        // 给它一个边框和阴影、转一转
        arrange(&mut state, ArrangeAction::Rotate { degrees: 30.0 });
        style(
            &mut state,
            Some(StrokePatch {
                corner_radius: None,
                line_cap: None,
                arrow_scale: None,
                begin_arrow_scale: None,
                end_arrow_scale: None,
                sketch: None,
                compound: None,
                line_gradient: None,
                clear_line_gradient: None,
                line_gradient_angle: None,
                line_gradient_to: None,
                color: Some("#00ff00".to_string()),
                width: Some(3.0),
                dash: Some(DashStyle::Dash),
                opacity: None,
            }),
            Some(ShadowPatch::Set(Shadow::default())),
        );
        let before = geometry(&state, &id);
        select(&mut state, &[]);

        // 换成一张 100×50 像素的 GIF
        let gif = b"GIF89a\x64\x00\x32\x00rest".to_vec();
        let scene = handle_image_replace(
            &mut state,
            ImageReplaceRequest {
                id: id.clone(),
                data_url: image::to_data_url("image/gif", &gif),
                zoom: 1.0,
                name: Some("动图.gif".to_string()),
            },
        )
        .expect("替换");
        assert_eq!(geometry(&state, &id), before, "位置、尺寸、旋转都不动");
        let new_asset = first_image(&mut state).asset_id.clone();
        {
            let image = first_image(&mut state);
            assert_ne!(image.asset_id, old_asset);
            assert_eq!(image.mime, "image/gif");
            assert_eq!((image.pixel_width, image.pixel_height), (100, 50));
            assert_eq!(image.name, "动图.gif");
            assert_eq!(image.style.stroke.width, 3.0, "边框留着");
            assert!(image.style.shadow.is_some(), "阴影留着");
        }
        assert_eq!(scene.selection, None, "选区不变（替换前没选中）");
        assert_eq!(
            state
                .db
                .load_asset(&new_asset)
                .expect("load")
                .expect("新资源")
                .data,
            gif
        );
        assert_eq!(
            scene.items[0].href.as_deref(),
            Some(format!("asset:{new_asset}").as_str())
        );
        // 旧资源先留着：撤销一步它就回来
        let scene = undo(&mut state);
        assert_eq!(
            scene.items[0].href.as_deref(),
            Some(format!("asset:{old_asset}").as_str())
        );
        assert_eq!(state.db.asset_count().expect("count"), 2);

        // 换的元素不存在 / 不是图片：报错，文档不动
        let depth = editor(&state).history.depth();
        let err = handle_image_replace(
            &mut state,
            ImageReplaceRequest {
                id: "ghost".to_string(),
                data_url: png_url(10, 10),
                zoom: 1.0,
                name: None,
            },
        )
        .expect_err("不存在");
        assert_eq!(err.code(), "not_found");
        let rect_id = put_rect(&mut state, 0.0, 0.0, 50.0, 50.0);
        let err = handle_image_replace(
            &mut state,
            ImageReplaceRequest {
                id: rect_id,
                data_url: png_url(10, 10),
                zoom: 1.0,
                name: None,
            },
        )
        .expect_err("不是图片");
        assert_eq!(err.code(), "invalid_input");
        assert_eq!(editor(&state).history.depth(), depth);
        assert_eq!(
            state.db.asset_count().expect("count"),
            2,
            "拒收的替换不留资源"
        );
    }

    #[test]
    fn batch_replacement_rejects_stale_or_protected_targets_and_undoes_together() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 160.0, 160.0);
        let before =
            handle_image_insert(&mut state, insert_req(png_url(40, 40), 420.0, 220.0)).unwrap();
        let request = ImageBatchRequest {
            target: (before.doc.id.clone(), before.page.id.clone()),
            changes: page(&state)
                .elements
                .iter()
                .map(|el| {
                    let Element::Image(im) = el else { panic!() };
                    ImageReplacement {
                        id: im.base.id.clone(),
                        expected_asset: im.asset_id.clone(),
                        data_url: png_url(22, 32),
                        name: "after.png".into(),
                    }
                })
                .collect(),
            zoom: 1.0,
        };
        let mut wrong = request.clone();
        wrong.target.1.push('x');
        assert!(handle_image_replace_batch(&mut state, wrong).is_err());
        let mut bad = request.clone();
        bad.changes[1].data_url.clear();
        assert!(handle_image_replace_batch(&mut state, bad).is_err());
        let mut repeated = request.clone();
        repeated.changes[1] = repeated.changes[0].clone();
        assert!(handle_image_replace_batch(&mut state, repeated).is_err());
        if let Element::Image(im) = &mut page_mut(&mut state).elements[1] {
            im.base.protection.style = true;
        }
        assert!(handle_image_replace_batch(&mut state, request.clone()).is_err());
        if let Element::Image(im) = &mut page_mut(&mut state).elements[1] {
            im.base.protection.style = false;
        }
        assert_eq!(scene_snapshot(&state, 1.0).unwrap().items, before.items);
        let after = handle_image_replace_batch(&mut state, request.clone()).unwrap();
        assert_eq!(
            after.history.unwrap().undo.len(),
            before.history.unwrap().undo.len() + 1
        );
        assert_eq!(after.selection, before.selection);
        for (a, b) in after.items.iter().zip(&before.items) {
            assert_ne!(a.href, b.href);
            assert_eq!((a.x, a.y, a.width, a.height), (b.x, b.y, b.width, b.height));
        }
        assert!(handle_image_replace_batch(&mut state, request).is_err());
        assert_eq!(undo(&mut state).items, before.items);
        assert_eq!(redo(&mut state).items, after.items);
    }

    #[test]
    fn copy_paste_and_duplicate_share_one_asset() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (id, asset_id) = one_image(&state);
        // 复制 + 粘贴：副本引用同一个资源，库里不多出字节
        clipboard(&mut state, ClipboardAction::Copy);
        let pasted = clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(pasted.items.len(), 2);
        let listed = images(&state);
        assert_eq!(listed.len(), 2, "两张图片");
        let ((original, a), (copy, b)) = (&listed[0], &listed[1]);
        assert_eq!((original, a), (&id, &asset_id));
        assert_ne!(copy, &id);
        assert_eq!(b, &asset_id);
        // 副本错开 20 pt
        assert_close(pasted.items[1].x - pasted.items[0].x, 20.0);
        assert_eq!(state.db.asset_count().expect("count"), 1);
        // 再制同理
        clipboard(&mut state, ClipboardAction::Duplicate);
        assert_eq!(page(&state).elements.len(), 3);
        assert_eq!(state.db.asset_count().expect("count"), 1);
        // 剪切：元素走了，资源留着（撤销一步就回来）；粘贴回来还是同一个资源
        clipboard(&mut state, ClipboardAction::Cut);
        assert_eq!(page(&state).elements.len(), 2);
        assert!(state.db.load_asset(&asset_id).expect("load").is_some());
        clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(page(&state).elements.len(), 3);
        assert!(images(&state).iter().all(|(_, asset)| asset == &asset_id));
        assert_eq!(state.db.asset_count().expect("count"), 1);
    }

    #[test]
    fn a_drag_with_copy_duplicates_the_image_without_duplicating_the_asset() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (id, asset_id) = one_image(&state);
        handle_gesture_begin(
            &mut state,
            GestureBeginRequest {
                kind: GestureKind::Move { target: None },
                x: 200.0,
                y: 150.0,
                zoom: 1.0,
                copy: Some(true),
                recognize: None,
                spring: None,
            },
        )
        .expect("拖出副本");
        handle_gesture_end(&mut state, at(300.0, 250.0)).expect("收尾");
        let copies = images(&state);
        assert_eq!(copies.len(), 2);
        assert!(copies.iter().all(|(_, asset)| asset == &asset_id));
        assert_ne!(copies[1].0, id);
        assert_eq!(state.db.asset_count().expect("count"), 1);
    }

    // ---- 组合 / 对齐 / 层级 ----

    #[test]
    fn images_group_align_and_reorder_with_other_elements() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (id, _) = one_image(&state);
        // 再放一个矩形，和图片组合
        let rect_id = put_rect(&mut state, 400.0, 140.0, 100.0, 50.0);
        select(&mut state, &[&id, &rect_id]);
        arrange(&mut state, ArrangeAction::Group);
        let group = first_image(&mut state).base.group_id.clone();
        assert!(group.is_some(), "图片进了组");
        assert_eq!(
            page(&state).elements[1].base().group_id,
            group,
            "矩形在同一个组里"
        );
        // 点组里的图片 = 选中整组（选择集是空的时点；选区已在组里时再点是进组只选那一个）
        select(&mut state, &[]);
        let mut whole = vec![id.clone(), rect_id.clone()];
        whole.sort();
        assert_eq!(pick(&mut state, 200.0, 150.0), whole);
        // 整组是一个单元：对齐不排乱组内的布局（两个成员都在同一个组里，谁都不动）
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: Alignment::Top,
                target: crate::engine::dto::ArrangeTarget::Selection,
            },
        );
        assert_geometry(&state, &rect_id, 400.0, 140.0, 100.0, 50.0);
        // 解组之后各算一个单元：对齐到共同包围盒的顶边（图片的顶边最高）→ 矩形挪上来
        arrange(&mut state, ArrangeAction::Ungroup);
        assert!(first_image(&mut state).base.group_id.is_none());
        arrange(
            &mut state,
            ArrangeAction::Align {
                alignment: Alignment::Top,
                target: crate::engine::dto::ArrangeTarget::Selection,
            },
        );
        assert_geometry(&state, &rect_id, 400.0, 37.5, 100.0, 50.0);
        assert_geometry(&state, &id, 50.0, 37.5, 300.0, 225.0);

        // 层级：图片置顶（原来在矩形下面）
        select(&mut state, &[&id]);
        arrange(
            &mut state,
            ArrangeAction::Reorder {
                order: Reorder::ToFront,
            },
        );
        let ids: Vec<&str> = page(&state)
            .elements
            .iter()
            .map(|element| element.base().id.as_str())
            .collect();
        assert_eq!(ids, [rect_id.as_str(), id.as_str()]);
    }

    // ---- 统计 / 内容范围 / 自动扩展 ----

    #[test]
    fn an_image_counts_in_stats_bounds_and_page_auto_expand() {
        let mut state = EngineState::in_memory();
        // 落点贴着页面右下角外：自动扩展把页面撑大
        let scene = doc_with_image(&mut state, 830.0, 580.0);
        let (id, _) = one_image(&state);
        assert_geometry(&state, &id, 680.0, 467.5, 300.0, 225.0);
        assert_eq!(
            (scene.page.width, scene.page.height),
            (1000.0, 713.0),
            "页面自动扩展"
        );
        // 统计把图片单列
        let stats = handle_doc_stats(&state).expect("统计");
        assert_eq!(stats.len(), 1);
        assert_eq!(
            (
                stats[0].shapes,
                stats[0].connectors,
                stats[0].texts,
                stats[0].images
            ),
            (0, 0, 0, 1)
        );
        assert_eq!(
            scene.content_bounds,
            Some(Bounds::from_rect(680.0, 467.5, 300.0, 225.0))
        );
        // 适应到绘图：页面缩到刚好装下图片，图片挪到左上角（四周 20）
        let scene = handle_page(
            &mut state,
            PageRequest {
                action: PageAction::FitToDrawing,
                zoom: 1.0,
            },
        )
        .expect("适应到绘图");
        assert_eq!((scene.page.width, scene.page.height), (340.0, 265.0));
        assert_geometry(&state, &id, 20.0, 20.0, 300.0, 225.0);
        // 撤销：页面与图片一起回去
        let scene = undo(&mut state);
        assert_eq!((scene.page.width, scene.page.height), (1000.0, 713.0));
        assert_geometry(&state, &id, 680.0, 467.5, 300.0, 225.0);
    }

    // ---- 样式 ----

    #[test]
    fn images_take_a_border_and_a_shadow_but_never_a_fill() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let scene = style(
            &mut state,
            Some(StrokePatch {
                corner_radius: None,
                line_cap: None,
                arrow_scale: None,
                begin_arrow_scale: None,
                end_arrow_scale: None,
                sketch: None,
                compound: None,
                line_gradient: None,
                clear_line_gradient: None,
                line_gradient_angle: None,
                line_gradient_to: None,
                color: Some("#00ff00".to_string()),
                width: Some(2.0),
                dash: Some(DashStyle::Dash),
                opacity: None,
            }),
            Some(ShadowPatch::Set(Shadow::default())),
        );
        let item = &scene.items[0];
        assert_eq!(item.fill, None, "图片没有填充");
        assert_eq!(item.stroke, "#00ff00");
        assert_eq!(item.stroke_width, 2.0);
        assert_eq!(item.stroke_dasharray.as_deref(), Some("8 6"));
        assert!(item.shadow.is_some());
        // 去掉阴影（边框还在）
        let scene = style(&mut state, None, Some(ShadowPatch::None));
        assert_eq!(scene.items[0].shadow, None);
        assert_eq!(scene.items[0].stroke_width, 2.0, "边框还在");
        // 线宽设成 0 = 去掉边框（界面按「线宽为 0 = 无线条」判定）
        let scene = style(
            &mut state,
            Some(StrokePatch {
                corner_radius: None,
                line_cap: None,
                arrow_scale: None,
                begin_arrow_scale: None,
                end_arrow_scale: None,
                sketch: None,
                compound: None,
                line_gradient: None,
                clear_line_gradient: None,
                line_gradient_angle: None,
                line_gradient_to: None,
                color: None,
                width: Some(0.0),
                dash: None,
                opacity: None,
            }),
            None,
        );
        assert_eq!(scene.items[0].stroke_width, 0.0);

        // 文字样式与图片无关：改了也没有新的历史步
        let depth = editor(&state).history.depth();
        handle_text_style_set(
            &mut state,
            TextStyleRequest {
                editing_id: None,
                style: TextStylePatch {
                    font_size: Some(20.0),
                    ..serde_json::from_str("{}").expect("全不改的文字样式补丁")
                },
                zoom: 1.0,
                auto_fit: None,
                wrap: None,
            },
        )
        .expect("文字样式");
        assert_eq!(editor(&state).history.depth(), depth);

        // 格式刷：图片 → 图片套边框与阴影；形状的样式刷不到图片上
        let pasted = clipboard(&mut state, ClipboardAction::Duplicate);
        let copy = pasted.selection.expect("再制后选中").ids[0].clone();
        select(&mut state, &[&copy]);
        style(
            &mut state,
            Some(StrokePatch {
                corner_radius: None,
                line_cap: None,
                arrow_scale: None,
                begin_arrow_scale: None,
                end_arrow_scale: None,
                sketch: None,
                compound: None,
                line_gradient: None,
                clear_line_gradient: None,
                line_gradient_angle: None,
                line_gradient_to: None,
                color: Some("#0000ff".to_string()),
                width: Some(5.0),
                dash: None,
                opacity: None,
            }),
            None,
        );
        select(&mut state, &[]);
        let first = id_of_first(&state);
        handle_style_copy(
            &mut state,
            StyleCopyRequest {
                source: copy.clone(),
                targets: vec![first],
                zoom: 1.0,
            },
        )
        .expect("格式刷");
        let image = first_image(&mut state);
        assert_eq!(image.style.stroke.color, "#0000ff", "边框跟着源图片");
        assert_eq!(image.style.stroke.width, 5.0);
    }

    fn id_of_first(state: &EngineState) -> String {
        images(state)[0].0.clone()
    }

    // ---- 资源 ----

    #[test]
    fn asset_get_returns_a_data_url_of_the_stored_bytes() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (_, asset_id) = one_image(&state);
        let asset = handle_asset_get(
            &state,
            AssetRequest {
                id: asset_id.clone(),
            },
        )
        .expect("取资源");
        assert_eq!(asset.id, asset_id);
        assert_eq!(asset.mime, "image/png");
        assert_eq!((asset.width, asset.height), (400, 300));
        assert_eq!(asset.data_url, png_url(400, 300));
        // 不存在的资源
        let err = handle_asset_get(
            &state,
            AssetRequest {
                id: "nope".to_string(),
            },
        )
        .expect_err("不存在");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn things_that_are_not_images_are_rejected_without_touching_the_document() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let depth = editor(&state).history.depth();
        for bad in [
            "data:image/png;base64,aGVsbG8=".to_string(), // 不是图片
            "data:image/png;base64,!!!!".to_string(),     // 坏 base64
            "https://example.com/a.png".to_string(),      // 不是 data URL
            "data:image/png,%3Csvg%2F%3E".to_string(),    // 不是 base64
        ] {
            let err =
                handle_image_insert(&mut state, insert_req(bad, 0.0, 0.0)).expect_err("应拒收");
            assert_eq!(err.code(), "invalid_input");
        }
        // 落点不是有限坐标
        let err = handle_image_insert(&mut state, insert_req(png_url(10, 10), f64::NAN, 0.0))
            .expect_err("NaN 落点");
        assert_eq!(err.code(), "invalid_input");
        assert_eq!(page(&state).elements.len(), 1, "文档没动");
        assert_eq!(state.db.asset_count().expect("count"), 1, "没有留下资源");
        assert_eq!(editor(&state).history.depth(), depth);
        // 没打开文档
        let mut empty = EngineState::in_memory();
        let err = handle_image_insert(&mut empty, insert_req(png_url(10, 10), 0.0, 0.0))
            .expect_err("没有文档");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn cut_image_survives_last_tab_close_and_pastes_without_duplicate_bytes() {
        use crate::commands::doc::handle_doc_close;
        use crate::engine::dto::DocCloseRequest;

        let mut state = EngineState::in_memory();
        let original = doc_with_image(&mut state, 200.0, 150.0);
        let (id, asset) = one_image(&state);
        assert!(clipboard(&mut state, ClipboardAction::Cut).items.is_empty());
        handle_doc_close(
            &mut state,
            DocCloseRequest {
                id: original.doc.id,
                zoom: 1.0,
                successor_id: None,
            },
        )
        .unwrap();
        assert!(state.editor.is_none());
        new_doc(&mut state);
        assert_eq!(state.db.asset_count().unwrap(), 1);
        let pasted = clipboard(&mut state, ClipboardAction::Paste);
        assert_eq!(pasted.history.unwrap().undo.len(), 1);
        let (new_id, reused) = one_image(&state);
        assert_ne!(id, new_id);
        assert_eq!(asset, reused);
        assert!(undo(&mut state).items.is_empty());
        assert_eq!(redo(&mut state).items, pasted.items);
        assert_eq!(
            state.db.load_asset(&asset).unwrap().unwrap().data,
            png(400, 300)
        );
    }

    #[test]
    fn stale_paste_and_image_requests_leave_history_and_clipboard_untouched() {
        use crate::commands::arrange::{handle_clipboard_export, handle_clipboard_import};
        use crate::engine::dto::ClipboardImportRequest;

        let mut state = EngineState::in_memory();
        let s = doc_with_image(&mut state, 200.0, 150.0);
        clipboard(&mut state, ClipboardAction::Copy);
        let snapshot = handle_clipboard_export(&mut state).unwrap();
        for pair in [
            (s.doc.id.clone(), "old-page".into()),
            ("old-doc".into(), s.page.id.clone()),
        ] {
            let target = Some(pair);
            assert!(handle_clipboard_import(
                &mut state,
                ClipboardImportRequest {
                    rich: None,
                    target: target.clone(),
                    json: None,
                    text: Some("late".into()),
                    within: None,
                    zoom: 1.0,
                }
            )
            .is_err());
            assert!(handle_clipboard(
                &mut state,
                ClipboardRequest {
                    target: target.clone(),
                    action: ClipboardAction::Paste,
                    at: None,
                    zoom: 1.0,
                }
            )
            .is_err());
            assert!(handle_image_insert(
                &mut state,
                InsertImageRequest {
                    target,
                    ..insert_req(png_url(100, 100), 220.0, 230.0)
                }
            )
            .is_err());
        }
        let (_, asset) = one_image(&state);
        assert!(handle_clipboard_import(
            &mut state,
            ClipboardImportRequest {
                rich: None,
                target: None,
                json: Some(snapshot.replace(&asset, "missing")),
                text: None,
                within: None,
                zoom: 1.0,
            }
        )
        .is_err());
        assert_eq!(handle_clipboard_export(&mut state).unwrap(), snapshot);
        assert_eq!(state.db.asset_count().unwrap(), 1);
        assert_eq!(
            crate::commands::scene_snapshot(&state, 1.0)
                .unwrap()
                .history,
            s.history
        );
    }

    #[test]
    fn a_new_document_prunes_only_the_assets_nobody_references() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (_, kept) = one_image(&state);
        // 第二张图插进去再删掉：页面上没了，但撤销栈还要它——此刻不能收
        let scene = handle_image_insert(&mut state, insert_req(png_url(100, 100), 600.0, 500.0))
            .expect("插入");
        let second = scene.selection.expect("选中").ids[0].clone();
        let pruned = images(&state)
            .iter()
            .find(|(id, _)| id == &second)
            .expect("第二张")
            .1
            .clone();
        delete(&mut state);
        assert_eq!(state.db.asset_count().expect("count"), 2, "删元素不删资源");
        // 撤销：图片带着字节回来
        let scene = undo(&mut state);
        let back = scene
            .items
            .iter()
            .find(|item| item.id == second)
            .expect("回来了");
        assert_eq!(
            back.href.as_deref(),
            Some(format!("asset:{pruned}").as_str())
        );
        assert!(state.db.load_asset(&pruned).expect("load").is_some());
        // 再删一次，然后新建文档：旧编辑器的撤销栈随之丢弃，这张图没人引用了 → 收走；
        // 第一张还在原来的文档里（库里的文档不删）→ 留着
        delete(&mut state);
        new_doc(&mut state);
        assert_eq!(state.db.asset_count().expect("count"), 1);
        assert!(
            state.db.load_asset(&kept).expect("load").is_some(),
            "别的文档还引用着"
        );
        assert!(
            state.db.load_asset(&pruned).expect("load").is_none(),
            "没人引用的资源收走了"
        );
    }

    #[test]
    fn glue_points_of_an_image_are_its_edge_midpoints() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 200.0, 150.0);
        let (id, _) = one_image(&state);
        let points =
            handle_glue_points(&mut state, ElementIdRequest { id: id.clone() }).expect("胶点");
        let points: Vec<(f64, f64)> = points.iter().map(|point| (point.x, point.y)).collect();
        assert_eq!(
            points,
            [(200.0, 37.5), (350.0, 150.0), (200.0, 262.5), (50.0, 150.0)]
        );
        // 唯一选中时场景里带出胶点，选中框有可拖的缩放手柄
        select(&mut state, &[&id]);
        let scene = scene_snapshot(&state, 1.0).expect("场景");
        assert_eq!(scene.glue_points.len(), 4);
        assert!(scene.selection.expect("选中框").resizable);
    }

    // ---- 落盘与重开 ----

    #[test]
    fn an_image_survives_saving_and_reopening_a_file_database() {
        let path = temp_path("reopen");
        let (doc_id, asset_id) = {
            let mut state = EngineState::new(Database::open(&path).expect("open"));
            // 落点伸出页面：自动扩展与图片一起落库
            let scene = doc_with_image(&mut state, 830.0, 580.0);
            assert_eq!(scene.page.width, 1000.0);
            (scene.doc.id.clone(), images(&state)[0].1.clone())
        };
        // 重开：文档里的图片元素、它引用的字节、场景里的引用都还在
        let mut state = EngineState::new(Database::open(&path).expect("reopen"));
        let scene = handle_doc_restore(&mut state)
            .expect("恢复")
            .expect("有草稿");
        assert_eq!(scene.doc.id, doc_id);
        assert_eq!(scene.items.len(), 1);
        assert_eq!(scene.items[0].kind, RenderItemKind::Image);
        assert_eq!(
            scene.items[0].href.as_deref(),
            Some(format!("asset:{asset_id}").as_str())
        );
        assert_eq!((scene.page.width, scene.page.height), (1000.0, 713.0));
        let asset = handle_asset_get(&state, AssetRequest { id: asset_id }).expect("取资源");
        assert_eq!(asset.data_url, png_url(400, 300));
        // 资源在内存里没有缓存：重开后从库里读，字节一样
        let Element::Image(image) = &page(&state).elements[0] else {
            panic!("应是图片")
        };
        assert_eq!(
            (image.pixel_width, image.pixel_height, image.name.as_str()),
            (400, 300, "照片.png")
        );
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
    }

    #[test]
    fn loading_an_image_file_reads_the_bytes_and_rejects_rubbish() {
        let dir = temp_path("load");
        std::fs::create_dir_all(&dir).expect("建临时目录");
        let path = dir.join("dot.png");
        std::fs::write(&path, png(64, 48)).expect("写临时文件");
        let picked = load_image_file(&path).expect("读图片");
        assert_eq!(picked.name, "dot.png");
        assert_eq!(picked.mime, "image/png");
        assert_eq!((picked.width, picked.height), (64, 48));
        assert_eq!(picked.data_url, png_url(64, 48));

        // 不是图片 / 文件不存在
        let text = dir.join("notes.txt");
        std::fs::write(&text, b"just text").expect("写临时文件");
        let err = load_image_file(&text).expect_err("不是图片");
        assert_eq!(err.code(), "invalid_input");
        let err = load_image_file(&dir.join("missing.png")).expect_err("读不到");
        assert_eq!(err.code(), "io");
        std::fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[test]
    fn the_size_limit_applies_to_files_too() {
        // 超过上限的字节在认格式之前就挡掉（不用真写一个 20 MB 的文件）
        let err = image::image_bytes(&vec![0u8; MAX_IMAGE_BYTES + 1]).expect_err("太大");
        assert_eq!(err.code(), "invalid_input");
        assert!(err.to_string().contains("20 MB"), "{err}");
    }

    /// 页面上那张图片的裁剪区。
    fn crop_of(state: &EngineState) -> Option<crate::engine::model::CropRect> {
        page(state)
            .elements
            .iter()
            .find_map(|element| match element {
                Element::Image(image) => Some(image.crop),
                _ => None,
            })
            .flatten()
    }

    fn crop_rect(x: f64, y: f64, width: f64, height: f64) -> crate::engine::model::CropRect {
        crate::engine::model::CropRect {
            x,
            y,
            width,
            height,
        }
    }

    /// 拖一次裁剪手柄：按下 → 跟到 → 松手（松手不落定，裁剪会话还开着）。
    fn drag_crop_handle(
        state: &mut EngineState,
        id: &str,
        handle: Handle,
        press: (f64, f64),
        release: (f64, f64),
    ) {
        begin(
            state,
            GestureKind::Crop {
                element: id.to_string(),
                handle,
            },
            press.0,
            press.1,
        );
        let mut release_point = at(release.0, release.1);
        release_point.shift = false;
        handle_gesture_update(state, release_point.clone()).expect("手势帧");
        handle_gesture_end(state, release_point).expect("松手");
    }

    #[test]
    fn cropping_an_image_is_one_undo_step_of_kind_crop_across_drags() {
        let mut state = EngineState::in_memory();
        let scene = doc_with_image(&mut state, 300.0, 300.0);
        let (id, _) = one_image(&state);
        // 400×300 px 的图按 96 DPI 画成 300×225 pt，中心在 (300, 300)：左上角 (150, 187.5)
        let (x, y, w, h) = match scene.items.iter().find(|i| i.kind == RenderItemKind::Image) {
            Some(item) => (item.x, item.y, item.width, item.height),
            None => panic!("场景里有图片"),
        };
        assert_close(w, 300.0);
        assert_close(h, 225.0);
        // 第一下：拖右下角往里三分之一宽、一半高 → 右边 2/3、下边 1/2
        drag_crop_handle(
            &mut state,
            &id,
            Handle::Se,
            (x + w, y + h),
            (x + w * 2.0 / 3.0, y + h * 0.5),
        );
        let crop = crop_of(&state).expect("有裁剪");
        assert_close(crop.x, 0.0);
        assert_close(crop.y, 0.0);
        assert_close(crop.width, 2.0 / 3.0);
        assert_close(crop.height, 0.5);
        // 松手之后还没入撤销栈（整段裁剪是一步）
        let history = editor(&state).history.summary();
        assert_eq!(history.undo.len(), 1, "只有插入图片那一步：{history:?}");
        // 渲染项带着裁剪区，场景里看得见
        let scene = scene_snapshot(&state, 1.0).unwrap();
        let item = scene
            .items
            .iter()
            .find(|i| i.kind == RenderItemKind::Image)
            .expect("图片渲染项");
        assert_eq!(item.crop, Some(crop_rect(0.0, 0.0, 2.0 / 3.0, 0.5)));
        // 第二下：拖上边往下 1/10 → 顶边 0.1（接着当前的裁剪区，不从头算）
        drag_crop_handle(
            &mut state,
            &id,
            Handle::N,
            (x + w / 3.0, y),
            (x + w / 3.0, y + h * 0.1),
        );
        let crop = crop_of(&state).expect("有裁剪");
        assert_close(crop.y, 0.1);
        assert_close(crop.height, 0.4);
        assert_close(crop.width, 2.0 / 3.0);
        // 应用：整段裁剪落成一步，种类是裁剪、数量一个元素
        let scene = handle_image_crop(
            &mut state,
            ImageCropRequest {
                apply: true,
                zoom: 1.0,
            },
        )
        .expect("应用");
        let undo = &scene.history.expect("历史").undo;
        assert_eq!(undo.len(), 2, "插入 + 裁剪");
        assert_eq!(undo[0].kind, crate::engine::history_kind::HistoryKind::Crop);
        assert_eq!(undo[0].count, 1);
        // 撤销一步回到整张图，重做再回来
        undo_scene(&mut state);
        assert_eq!(crop_of(&state), None);
        redo(&mut state);
        let crop = crop_of(&state).expect("又有了");
        assert_close(crop.y, 0.1);
        assert_close(crop.height, 0.4);
        // 元素框一点没动
        assert_geometry(&state, &id, x, y, w, h);
    }

    fn undo_scene(state: &mut EngineState) -> SceneDto {
        handle_undo(state, SceneRequest { zoom: 1.0 }).expect("撤销")
    }

    #[test]
    fn cancelling_a_crop_session_restores_the_image_before_the_first_drag() {
        let mut state = EngineState::in_memory();
        let scene = doc_with_image(&mut state, 300.0, 300.0);
        let (id, _) = one_image(&state);
        let item = scene
            .items
            .iter()
            .find(|i| i.kind == RenderItemKind::Image)
            .expect("图片");
        let (x, y, w, h) = (item.x, item.y, item.width, item.height);
        drag_crop_handle(
            &mut state,
            &id,
            Handle::E,
            (x + w, y + h / 2.0),
            (x + w * 0.5, y + h / 2.0),
        );
        assert!(crop_of(&state).is_some());
        // Esc：整段还原，不入撤销栈、不动历史
        let before = editor(&state).history.summary();
        let scene = handle_image_crop(
            &mut state,
            ImageCropRequest {
                apply: false,
                zoom: 1.0,
            },
        )
        .expect("还原");
        assert_eq!(crop_of(&state), None);
        assert_eq!(scene.history.expect("历史").undo, before.undo);
        // 没有会话时再调两次都不出事
        handle_image_crop(
            &mut state,
            ImageCropRequest {
                apply: true,
                zoom: 1.0,
            },
        )
        .expect("应用");
        handle_image_crop(
            &mut state,
            ImageCropRequest {
                apply: false,
                zoom: 1.0,
            },
        )
        .expect("还原");
        assert_eq!(crop_of(&state), None);
    }

    #[test]
    fn a_locked_image_or_a_locked_layer_cannot_start_a_crop() {
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 300.0, 300.0);
        let (id, _) = one_image(&state);
        // 元素锁着：起不了手势，拖了也不改
        first_image(&mut state).base.locked = true;
        begin(
            &mut state,
            GestureKind::Crop {
                element: id.clone(),
                handle: Handle::E,
            },
            300.0,
            300.0,
        );
        assert!(editor(&state).gesture.is_none(), "锁定的图片不起裁剪手势");
        handle_gesture_update(&mut state, at(200.0, 300.0)).expect("无手势的帧无事发生");
        assert_eq!(crop_of(&state), None);
        // 解锁但所在层锁着：同样不行
        first_image(&mut state).base.locked = false;
        page_mut(&mut state).default_layer.locked = true;
        begin(
            &mut state,
            GestureKind::Crop {
                element: id.clone(),
                handle: Handle::E,
            },
            300.0,
            300.0,
        );
        assert!(editor(&state).gesture.is_none(), "锁定的层不起裁剪手势");
        assert_eq!(crop_of(&state), None);
    }

    #[test]
    fn replacing_the_picture_keeps_the_crop_and_the_new_gesture_starts_from_it() {
        let mut state = EngineState::in_memory();
        let scene = doc_with_image(&mut state, 300.0, 300.0);
        let (id, _) = one_image(&state);
        let item = scene
            .items
            .iter()
            .find(|i| i.kind == RenderItemKind::Image)
            .expect("图片");
        let (x, y, w, h) = (item.x, item.y, item.width, item.height);
        drag_crop_handle(
            &mut state,
            &id,
            Handle::Se,
            (x + w, y + h),
            (x + w * 0.5, y + h * 0.5),
        );
        // 还没应用就换图：裁剪区不丢
        let new_asset = png_url(200, 200);
        handle_image_replace(
            &mut state,
            ImageReplaceRequest {
                id: id.clone(),
                data_url: new_asset,
                zoom: 1.0,
                name: Some("新图.png".into()),
            },
        )
        .expect("换图");
        // 换图本身就是一次规规矩矩的提交（悬着的裁剪会话先落定成一步）
        let crop = crop_of(&state).expect("换图不丢裁剪");
        assert_close(crop.width, 0.5);
        assert_close(crop.height, 0.5);
        // 从现有裁剪区接着拖：往左拖 0.1 → x 变 0.1（而不是从整张图的 0 算）
        drag_crop_handle(
            &mut state,
            &id,
            Handle::W,
            (x, y + h / 4.0),
            (x + w * 0.1, y + h / 4.0),
        );
        let crop = crop_of(&state).expect("有裁剪");
        assert_close(crop.x, 0.1);
        assert_close(crop.width, 0.4);
    }

    #[test]
    fn crop_handles_follow_the_pointer_on_a_flipped_image() {
        let mut state = EngineState::in_memory();
        let scene = doc_with_image(&mut state, 300.0, 300.0);
        let (id, _) = one_image(&state);
        let (x, y, w, h) = match scene.items.iter().find(|i| i.kind == RenderItemKind::Image) {
            Some(item) => (item.x, item.y, item.width, item.height),
            None => panic!("场景里有图片"),
        };
        // 水平翻转、先裁掉两边各四分之一：右边的 e 手柄（图片坐标 x = 0.75）画在框的左侧 1/4 处
        for element in &mut state.editor.as_mut().unwrap().doc.pages[0].elements {
            if let Element::Image(image) = element {
                if image.base.id == id {
                    image.base.flip_h = true;
                    image.crop = Some(crop_rect(0.25, 0.0, 0.5, 1.0));
                }
            }
        }
        // 在屏幕上把 e 手柄往右拖 1/4 个框宽：图片坐标里它是往左走，裁剪区右边界从 0.75 退到 0.5
        drag_crop_handle(
            &mut state,
            &id,
            Handle::E,
            (x + w * 0.25, y + h * 0.5),
            (x + w * 0.5, y + h * 0.5),
        );
        let crop = crop_of(&state).expect("有裁剪");
        assert_close(crop.x, 0.25);
        assert_close(crop.width, 0.25);
    }

    /// 库里那份文档第一页上那张图片的裁剪区。
    fn stored_crop(state: &EngineState, doc: &str) -> Option<crate::engine::model::CropRect> {
        state
            .db
            .load_document(doc)
            .expect("读库")
            .expect("文档在库里")
            .pages[0]
            .elements
            .iter()
            .find_map(|element| match element {
                Element::Image(image) => Some(image.crop),
                _ => None,
            })
            .flatten()
    }

    #[test]
    fn switching_away_parks_an_open_crop_session_so_the_crop_survives_the_round_trip() {
        use crate::engine::dto::{DocCloseRequest, DocOpenRequest};
        // 裁剪会话松手不落定（等 `image_crop` 收尾）：换文档的入口得先把它落库，否则修改随编辑器丢掉
        let mut state = EngineState::in_memory();
        let scene = doc_with_image(&mut state, 300.0, 300.0);
        let (id, _) = one_image(&state);
        let first_doc = editor(&state).doc.id.clone();
        let item = scene
            .items
            .iter()
            .find(|i| i.kind == RenderItemKind::Image)
            .expect("图片");
        let (x, y, w, h) = (item.x, item.y, item.width, item.height);
        drag_crop_handle(
            &mut state,
            &id,
            Handle::Se,
            (x + w, y + h),
            (x + w * 0.5, y + h * 0.5),
        );
        let crop = crop_of(&state).expect("有裁剪");
        assert!(editor(&state).crop_session.is_some(), "会话开着");
        assert!(editor(&state).dirty, "拖过之后还没落库");
        assert_eq!(stored_crop(&state, &first_doc), None, "库里还是整张图");

        // 新建另一份：原来那份连裁剪一起落库，新编辑器没有会话
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建另一份");
        let second_doc = editor(&state).doc.id.clone();
        assert!(editor(&state).crop_session.is_none());
        assert!(!editor(&state).dirty);
        assert_eq!(stored_crop(&state, &first_doc), Some(crop), "裁剪落库了");

        // 切回去：裁剪区是拖过之后的值；撤销栈是新会话的，裁剪已是落定的一步（不在栈里）
        handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: first_doc.clone(),
                zoom: 1.0,
            },
        )
        .expect("切回");
        assert!(editor(&state).crop_session.is_none());
        assert_eq!(crop_of(&state), Some(crop));
        assert!(editor(&state).history.summary().undo.is_empty());

        // 再拖一下不收尾，关掉它（关的是当前文档）：切到相邻标签之前先落库
        drag_crop_handle(
            &mut state,
            &id,
            Handle::N,
            (x + w / 3.0, y),
            (x + w / 3.0, y + h * 0.2),
        );
        let crop = crop_of(&state).expect("有裁剪");
        assert_close(crop.y, 0.2);
        assert!(editor(&state).dirty);
        let closed = handle_doc_close(
            &mut state,
            DocCloseRequest {
                id: first_doc.clone(),
                zoom: 1.0,
                successor_id: None,
            },
        )
        .expect("关闭");
        assert!(closed.scene.is_some(), "还有别的标签开着，切了过去");
        assert_eq!(editor(&state).doc.id, second_doc);
        assert!(editor(&state).crop_session.is_none());
        assert_eq!(
            stored_crop(&state, &first_doc),
            Some(crop),
            "关标签前落库了"
        );

        // 已经开着文档时 doc_restore 原样返回，现场不动
        handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: first_doc.clone(),
                zoom: 1.0,
            },
        )
        .expect("切回");
        drag_crop_handle(
            &mut state,
            &id,
            Handle::E,
            (x + w, y + h / 2.0),
            (x + w * 0.75, y + h / 2.0),
        );
        let crop = crop_of(&state).expect("有裁剪");
        assert_close(crop.width, 0.25);
        handle_doc_restore(&mut state)
            .expect("恢复")
            .expect("开着文档就有场景");
        assert_eq!(crop_of(&state), Some(crop), "重复恢复不动现场");
        assert_eq!(editor(&state).doc.id, first_doc);
        // 切到另一份才停放并落库
        handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: second_doc.clone(),
                zoom: 1.0,
            },
        )
        .expect("切到另一份");
        assert_eq!(stored_crop(&state, &first_doc), Some(crop));
    }

    #[test]
    fn opening_a_project_or_a_template_parks_an_open_crop_session_too() {
        use crate::commands::project::{handle_project, ProjectRequest};
        use crate::engine::dto::{DocOpenRequest, NewFromTemplateRequest};
        use base64::{engine::general_purpose::STANDARD, Engine};
        // 从模板新建、打开工程、丢弃改动：这三处也换编辑器，同样要先停放
        let mut state = EngineState::in_memory();
        let scene = doc_with_image(&mut state, 300.0, 300.0);
        let (id, _) = one_image(&state);
        let first_doc = editor(&state).doc.id.clone();
        let item = scene
            .items
            .iter()
            .find(|i| i.kind == RenderItemKind::Image)
            .expect("图片");
        let (x, y, w, h) = (item.x, item.y, item.width, item.height);
        let drag = |state: &mut EngineState, handle, press, release| {
            drag_crop_handle(state, &id, handle, press, release);
            assert!(editor(state).dirty, "拖过之后还没落库");
        };

        // 从模板新建：原来那份连开着的裁剪会话一起落库，新编辑器没有会话
        drag(
            &mut state,
            Handle::Se,
            (x + w, y + h),
            (x + w * 0.5, y + h * 0.5),
        );
        let first_crop = crop_of(&state).expect("有裁剪");
        crate::commands::templates::handle_doc_new_from_template(
            &mut state,
            NewFromTemplateRequest {
                chart_svg: None,
                template: "order".to_string(),
                zoom: 1.0,
                title: None,
            },
        )
        .expect("从模板新建");
        assert!(editor(&state).crop_session.is_none());
        assert!(!editor(&state).dirty);
        assert_eq!(stored_crop(&state, &first_doc), Some(first_crop), "落库了");

        // 打开一份工程副本（导入走的是同一条换编辑器的路）
        handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: first_doc.clone(),
                zoom: 1.0,
            },
        )
        .expect("切回");
        drag(
            &mut state,
            Handle::N,
            (x + w / 3.0, y),
            (x + w / 3.0, y + h * 0.2),
        );
        let second_crop = crop_of(&state).expect("有裁剪");
        let data = STANDARD.encode(
            crate::commands::project::capture(&state, &first_doc)
                .expect("打包当前库里的文档")
                .encode()
                .expect("编码"),
        );
        handle_project(&mut state, ProjectRequest::Import { data }).expect("打开工程副本");
        assert_ne!(editor(&state).doc.id, first_doc, "副本占住了编辑器");
        assert!(editor(&state).crop_session.is_none());
        assert_eq!(
            stored_crop(&state, &first_doc),
            Some(second_crop),
            "换走之前把没落库的裁剪落库了"
        );

        // 丢弃改动：先停放再还原。停放若放在还原之后，刚还原的快照就会被没落库的裁剪盖掉
        handle_doc_open(
            &mut state,
            DocOpenRequest {
                id: first_doc.clone(),
                zoom: 1.0,
            },
        )
        .expect("切回");
        let snapshot = crate::commands::project::capture(&state, &first_doc)
            .expect("库里的文档就是快照")
            .encode()
            .expect("编码");
        state
            .db
            .link_project(&first_doc, "/tmp/park.emage", &snapshot)
            .expect("关联工程");
        drag(
            &mut state,
            Handle::E,
            (x + w, y + h / 2.0),
            (x + w * 0.75, y + h / 2.0),
        );
        let third_crop = crop_of(&state).expect("有裁剪");
        assert_ne!(third_crop, second_crop);
        handle_project(
            &mut state,
            ProjectRequest::Discard {
                id: first_doc.clone(),
            },
        )
        .expect("丢弃改动");
        assert!(editor(&state).crop_session.is_none());
        assert!(!editor(&state).dirty);
        assert_eq!(crop_of(&state), Some(second_crop), "编辑器是还原后的文档");
        assert_eq!(
            stored_crop(&state, &first_doc),
            Some(second_crop),
            "库里也是还原后的文档"
        );
    }

    #[test]
    fn applying_a_crop_session_clears_the_leftover_gesture_state() {
        // 松手没等到（松手早到、窗口失焦）的那一下拖动把渲染计划与手势留在编辑器里：收尾要清干净
        let mut state = EngineState::in_memory();
        let scene = doc_with_image(&mut state, 300.0, 300.0);
        let (id, _) = one_image(&state);
        let item = scene
            .items
            .iter()
            .find(|i| i.kind == RenderItemKind::Image)
            .expect("图片");
        let (x, y, w, h) = (item.x, item.y, item.width, item.height);
        begin(
            &mut state,
            GestureKind::Crop {
                element: id.clone(),
                handle: Handle::E,
            },
            x + w,
            y + h / 2.0,
        );
        handle_gesture_update(&mut state, at(x + w * 0.5, y + h / 2.0)).expect("手势帧");
        assert!(editor(&state).gesture.is_some(), "手势还开着");
        assert!(editor(&state).render_plan.is_some(), "渲染计划挂着");
        assert!(editor(&state).crop_session.is_some());
        // 没等到松手就直接应用整段会话
        handle_image_crop(
            &mut state,
            ImageCropRequest {
                apply: true,
                zoom: 1.0,
            },
        )
        .expect("应用");
        let editor = editor(&state);
        assert!(editor.gesture.is_none(), "手势清掉");
        assert!(editor.render_plan.is_none(), "渲染计划清掉");
        assert!(editor.guides.is_empty(), "参考线清掉");
        assert!(editor.snap_glue.is_empty(), "吸附胶点清掉");
        assert!(editor.crop_session.is_none());
        // 拖到一半的位置落成了一步裁剪
        let crop = crop_of(&state).expect("有裁剪");
        assert_close(crop.width, 0.5);
        let undo = &editor.history.summary().undo;
        assert_eq!(undo[0].kind, crate::engine::history_kind::HistoryKind::Crop);
        assert_eq!(undo.len(), 2, "插入 + 裁剪");
    }

    #[test]
    fn read_only_mode_stores_no_assets_for_insert_replace_batch_upload_or_attachments() {
        use crate::commands::attachments::handle_element_attachments_set;
        // 这几条路径都在 `commit_change` 的只读守卫之前就把字节写进资源表：只读下得先挡住
        let mut state = EngineState::in_memory();
        doc_with_image(&mut state, 300.0, 300.0);
        let (id, asset) = one_image(&state);
        let assets_before = state.db.asset_count().expect("数资源");
        assert_eq!(assets_before, 1);
        let (doc_id, page_id) = (editor(&state).doc.id.clone(), page(&state).id.clone());
        let steps_before = editor(&state).history.summary().undo.len();
        state.editor.as_mut().unwrap().read_only = true;

        // 插入：资源不存、文档不动、选区不动
        let kept = handle_image_insert(&mut state, insert_req(png_url(200, 100), 600.0, 100.0))
            .expect("只读下插入");
        assert_eq!(kept.items.len(), 1, "只读下插不进来");
        let selection = kept.selection.expect("选区原样").ids;
        assert_eq!(selection.len(), 1, "选区不动");
        assert_eq!(selection[0], id, "选区不动");
        assert_eq!(
            state.db.asset_count().unwrap(),
            assets_before,
            "插入不存资源"
        );

        // 替换：新图不存、元素还指着旧资源
        let kept = handle_image_replace(
            &mut state,
            ImageReplaceRequest {
                id: id.clone(),
                data_url: png_url(64, 64),
                zoom: 1.0,
                name: Some("新图.png".into()),
            },
        )
        .expect("只读下替换");
        assert_eq!(images(&state)[0].1, asset, "资源没换");
        assert_eq!(kept.items.len(), 1);
        assert_eq!(
            state.db.asset_count().unwrap(),
            assets_before,
            "替换不存资源"
        );

        // 批量替换：同上
        handle_image_replace_batch(
            &mut state,
            ImageBatchRequest {
                target: (doc_id, page_id),
                changes: vec![ImageReplacement {
                    id: id.clone(),
                    expected_asset: asset.clone(),
                    data_url: png_url(64, 64),
                    name: "新图.png".into(),
                }],
                zoom: 1.0,
            },
        )
        .expect("只读下批量替换");
        assert_eq!(images(&state)[0].1, asset, "资源没换");
        assert_eq!(
            state.db.asset_count().unwrap(),
            assets_before,
            "批量替换不存资源"
        );

        // 上传：返回类型不是场景，拒收
        let err = handle_asset_upload(
            &mut state,
            AssetUploadRequest {
                data_url: png_url(8, 8),
                name: None,
            },
        )
        .expect_err("只读下上传拒收");
        assert!(
            matches!(err, AppError::InvalidInput(_)),
            "拒收是 invalid_input：{err:?}"
        );
        assert_eq!(
            state.db.asset_count().unwrap(),
            assets_before,
            "上传不存资源"
        );

        // 附件：字节同样不存，元素上的附件不变
        let kept = handle_element_attachments_set(
            &mut state,
            serde_json::from_value(serde_json::json!({
                "id": id,
                "zoom": 1,
                "files": [{ "name": "说明", "file_name": "a.txt", "data": "aGVsbG8=" }]
            }))
            .unwrap(),
        )
        .expect("只读下加附件");
        assert!(kept.items[0]
            .attachments
            .as_ref()
            .is_none_or(|files| files.is_empty()));
        assert_eq!(
            state.db.asset_count().unwrap(),
            assets_before,
            "附件不存资源"
        );

        // 整段下来没入撤销栈、文档不算改动
        assert_eq!(editor(&state).history.summary().undo.len(), steps_before);
        assert!(!editor(&state).dirty);

        // 关掉只读：照常存
        state.editor.as_mut().unwrap().read_only = false;
        handle_image_insert(&mut state, insert_req(png_url(200, 100), 600.0, 100.0)).expect("插入");
        assert_eq!(state.db.asset_count().unwrap(), assets_before + 1);
    }
}
