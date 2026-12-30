//! edraw-mage 桌面端：装配 Tauri 应用，并提供浏览器联调桥入口。
//!
//! 引擎逻辑全在 `engine/`（纯 Rust，不依赖 tauri），持久化在 `database/`（本地 SQLite）。
//! 这里是装配层：打开数据库、托管引擎状态、把命令挂到 Tauri IPC；
//! 桌面窗口与桌面端自带的浏览器入口（WebUI）共享同一份引擎状态，
//! `--webui` 联调桥（`ipc_bridge`）复用同一批命令处理函数。

mod bindings_export;
mod canvas;
mod commands;
mod database;
#[cfg(any(target_os = "macos", test))]
mod dock_icon;
mod engine;
mod error;
mod ipc_bridge;
mod mcp;
mod store;
mod updater;

use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
};

use database::{Database, DB_FILE_NAME};
use store::EngineState;
use tauri::Manager;

/// 把命令表装到 builder 上。桌面运行与集成测试共用这一份注册表，
/// 所以测试里能调通的命令，就是前端实际能调通的命令。
/// 状态与插件不在这里装：它们在应用对象建好之后才轮得到（见 [`manage_engine`] 与 [`run`]）。
fn register_engine<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.invoke_handler(tauri::generate_handler![
        commands::app_info,
        commands::doc::doc_new,
        commands::doc::doc_restore,
        commands::doc::doc_list,
        commands::doc::doc_open,
        commands::doc::doc_close,
        commands::doc::doc_set_tags,
        commands::doc::doc_thumbnail,
        commands::doc::scene_get,
        commands::arrange::arrange,
        commands::theme::quick_style_catalog,
        commands::theme::saved_styles,
        commands::theme::saved_themes,
        commands::arrange::clipboard,
        commands::arrange::connected_shape_insert,
        commands::arrange::connector_insert,
        commands::arrange::page,
        commands::arrange::nav_back,
        commands::arrange::nav_forward,
        commands::doc::set_read_only,
        commands::doc::view_drill,
        commands::arrange::selection_all,
        commands::edit::element_insert,
        commands::edit::selection_set,
        commands::edit::selection_neighbor,
        commands::edit::hover_guides,
        commands::edit::scene_hit,
        commands::edit::eraser_hits,
        commands::edit::bucket_fill,
        commands::edit::selection_pick,
        commands::edit::selection_marquee,
        commands::arrange::selection_by_kind,
        commands::arrange::clipboard_export,
        commands::arrange::clipboard_import,
        commands::arrange::scratch_list,
        commands::arrange::scratch_add,
        commands::arrange::scratch_put,
        commands::arrange::scratch_remove,
        commands::edit::element_delete,
        commands::edit::text_insert,
        commands::style::element_style_set,
        commands::style::text_commit,
        commands::style::text_style_set,
        commands::style::style_copy,
        commands::theme::theme_preview,
        commands::theme::theme_apply,
        commands::theme::theme_catalog,
        commands::theme::font_families,
        commands::settings::view_preferences,
        commands::settings::app_settings_get,
        commands::settings::app_settings_set,
        commands::settings::style_default_set,
        commands::symbols::symbol_catalog,
        commands::symbols::stencil_import,
        commands::symbols::library_edit,
        commands::symbols::symbol_save,
        commands::symbols::symbol_remove,
        commands::edit::glue_points_get,
        commands::doc::pages_render,
        commands::slideshow::slideshow_list,
        commands::slideshow::slideshow_save,
        commands::slideshow::slideshow_remove,
        commands::templates::template_catalog,
        commands::templates::template_insert,
        commands::templates::doc_new_from_template,
        commands::image::image_insert,
        commands::image::image_replace,
        commands::image::image_replace_batch,
        commands::image::image_crop,
        commands::image::asset_get,
        commands::image::vertical_text_render,
        commands::image::vector_text_render,
        commands::image::asset_upload,
        commands::image::screen_capture,
        commands::image::image_pick_file,
        commands::image::image_read_file,
        commands::edit::gesture_begin,
        commands::edit::gesture_update,
        commands::edit::gesture_frame,
        commands::edit::scene_interaction,
        commands::edit::gesture_end,
        commands::edit::gesture_cancel,
        commands::edit::undo,
        commands::edit::redo,
        commands::text_find::text_find,
        commands::text_find::text_replace,
        commands::text_find::doc_stats,
        commands::history::undo_to,
        commands::history::redo_to,
        commands::layers::layer_add,
        commands::layers::layer_set,
        commands::layers::layer_move_elements,
        commands::layers::layer_rename,
        commands::layers::layer_reorder,
        commands::layers::layer_remove,
        commands::symbol_sheet::symbol_sheet,
        commands::path_edit::path_edit,
        commands::ports::ports_edit,
        commands::canvas::native_canvas,
        commands::export::export_svg,
        commands::export::export_pdf,
        commands::export::export_flow_svg,
        commands::export::export_dxf,
        commands::export::file_save,
        commands::fill_tiles::fill_tile_catalog,
        commands::project::project,
        commands::arrange::smart_preview,
        commands::arrange::structure_preview,
        commands::arrange::layout_preview,
        commands::ai::local_ai,
        commands::mermaid::mermaid_parse,
        commands::mermaid::mermaid_insert,
        commands::outline::outline_parse,
        commands::outline::outline_insert,
        commands::table::table_insert,
        commands::qrcode::qrcode_encode,
        commands::element_meta::element_link_set,
        commands::element_meta::element_note_set,
        commands::element_meta::element_tooltip_set,
        commands::attachments::element_attachments_set,
        commands::shape_data::shape_data_set,
        commands::comments::doc_comments,
        commands::element_meta::link_open,
        updater::updater_get_state,
        updater::updater_check,
        updater::updater_install,
    ])
}

/// 托管引擎状态。桌面版与测试都走这里：命令签名里的 `State<'_, SharedState>` 依赖的就是这次托管，
/// 换一条路径就可能出现「测试里能调、桌面里调不通」。
fn manage_engine<R: tauri::Runtime>(app: &impl tauri::Manager<R>, state: EngineState) {
    // 重复托管会被 Tauri 静默忽略；装配层只该调一次，重复即编程错误。
    assert!(
        app.manage(Arc::new(Mutex::new(state))),
        "引擎状态已被托管过"
    );
}

/// 桌面版状态：库文件放在应用数据目录（`<应用数据目录>/edraw-mage.db`），
/// 导入的符号包落在它下面的 `stencils/`（启动时也从这里装载）。
fn desktop_state(app: &tauri::AppHandle) -> Result<EngineState, Box<dyn std::error::Error>> {
    // 隔离桌面画布冒烟：不打开用户文档库。
    #[cfg(debug_assertions)]
    if std::env::var_os("EDRAW_DESKTOP_SMOKE").is_some() {
        let mut state = EngineState::in_memory();
        commands::templates::handle_doc_new_from_template(
            &mut state,
            serde_json::from_value(
                serde_json::json!({"template":"order","title":"画布验证","zoom":1}),
            )?,
        )?;
        return Ok(state);
    }
    let dir = app.path().app_data_dir()?;
    Ok(EngineState::new(Database::open(dir.join(DB_FILE_NAME))?)
        .with_stencils_dir(dir.join("stencils")))
}

/// 完整的桌面应用 builder：插件 + 引擎。
fn build_app() -> tauri::Builder<tauri::Wry> {
    #[cfg(debug_assertions)]
    if std::env::var_os("EDRAW_DESKTOP_SMOKE").is_some() {
        return register_engine(tauri::Builder::default());
    }
    register_engine(
        tauri::Builder::default()
            .plugin(tauri_plugin_log::Builder::new().build())
            .plugin(tauri_plugin_window_state::Builder::default().build())
            .plugin(tauri_plugin_updater::Builder::new().build()),
    )
}

/// 桌面端启动时顺带在本机开一个浏览器入口（WebUI）：与桌面窗口共用同一份引擎状态和数据库。
/// 端口被占用只在日志里说明，不影响桌面窗口启动。
fn start_desktop_webui(app: &tauri::App<tauri::Wry>) {
    use ipc_bridge::FrontendFile;
    let shared: store::SharedState = app.state::<store::SharedState>().inner().clone();
    let handle = app.handle().clone();
    // 发布构建的前端是编译期内嵌的；开发构建（devUrl）下资产表为空，按路径直接从 dist 目录读。
    // 发布构建先核对路径是否真的在资产表里——Tauri 的 get 在缺文件时会回退到 index.html，
    // 那会把已删除的旧 chunk 伪装成 200 HTML（前端 import() 解析失败）。
    let embedded: std::collections::HashSet<String> = app
        .asset_resolver()
        .iter()
        .map(|(key, _)| key.trim_start_matches('/').to_string())
        .collect();
    let port = ipc_bridge::DEFAULT_WEBUI_PORT;
    std::thread::spawn(move || {
        let runtime = match tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
        {
            Ok(runtime) => runtime,
            Err(err) => {
                eprintln!("WebUI 启动失败: {err}");
                return;
            }
        };
        runtime.block_on(async move {
            let listener = match ipc_bridge::bind(port).await {
                Ok(listener) => listener,
                Err(err) => {
                    eprintln!("WebUI 端口 {port} 未启动（可能已被占用）: {err}");
                    return;
                }
            };
            println!("edraw-mage WebUI 已启动: http://127.0.0.1:{port}");
            let result = ipc_bridge::serve_frontend(listener, shared, move |path| {
                let decoded = percent_encoding::percent_decode_str(path).decode_utf8_lossy();
                if !embedded.is_empty() && !embedded.contains(decoded.as_ref()) {
                    return None;
                }
                handle
                    .asset_resolver()
                    .get(path.to_string())
                    .map(|asset| FrontendFile {
                        bytes: asset.bytes().to_vec(),
                        mime_type: asset.mime_type().to_string(),
                    })
            })
            .await;
            if let Err(err) = result {
                eprintln!("WebUI 服务结束: {err}");
            }
        });
    });
}

/// 正在跑的桌面 MCP 监听：它认的令牌，以及让它停机的发信端。
type Running = Option<(String, tokio::sync::oneshot::Sender<()>)>;

/// 桌面端的「外部 agent（MCP）」开关：打开时另起一个只挂 `/mcp` 的本机监听（带令牌）。
struct DesktopMcpSwitch {
    app: tauri::AppHandle<tauri::Wry>,
    running: Arc<Mutex<Running>>,
}

impl crate::mcp::DesktopSwitch for DesktopMcpSwitch {
    fn apply(&self, enabled: bool, token: Option<String>) {
        let Ok(mut slot) = self.running.lock() else {
            return;
        };
        if enabled
            && slot
                .as_ref()
                .is_some_and(|(current, _)| token.as_deref() == Some(current.as_str()))
        {
            return;
        }
        // 换令牌 / 关掉：让旧的监听停机（它放开端口要一小会儿，新的那边会等）
        if let Some((_, tx)) = slot.take() {
            let _ = tx.send(());
        }
        let Some(token) = token.filter(|_| enabled) else {
            return;
        };
        let app = self.app.clone();
        let router_token = token.clone();
        let dispatch = move |body: &str| {
            use tauri::Manager;
            let state = app.state::<store::SharedState>();
            let mut guard = state.lock().ok()?;
            crate::mcp::dispatch_body(&mut guard, body)
        };
        let app_router = crate::mcp::router(dispatch, Some(router_token));
        let (tx, mut rx) = tokio::sync::oneshot::channel::<()>();
        let running = Arc::clone(&self.running);
        let started = token.clone();
        std::thread::spawn(move || {
            let runtime = match tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                Ok(runtime) => runtime,
                Err(err) => {
                    eprintln!("MCP 监听启动失败: {err}");
                    return;
                }
            };
            runtime.block_on(async move {
                let listener = match crate::mcp::bind_with_retry(
                    crate::mcp::DEFAULT_MCP_PORT,
                    &mut rx,
                )
                .await
                {
                    Some(listener) => listener,
                    None => {
                        // 没监听上：把「正在运行」的记录清掉，下次同步设置时才会再试
                        eprintln!(
                            "MCP 端口 {} 未启动（可能已被占用）",
                            crate::mcp::DEFAULT_MCP_PORT
                        );
                        if let Ok(mut slot) = running.lock() {
                            if slot
                                .as_ref()
                                .is_some_and(|(current, _)| *current == started)
                            {
                                *slot = None;
                            }
                        }
                        return;
                    }
                };
                println!(
                    "edraw-mage MCP 已启动: http://127.0.0.1:{}/mcp",
                    crate::mcp::DEFAULT_MCP_PORT
                );
                let _ = axum::serve(listener, app_router)
                    .with_graceful_shutdown(async move {
                        let _ = rx.await;
                    })
                    .await;
            });
        });
        *slot = Some((token, tx));
    }
}

fn start_desktop_mcp(app: &tauri::App<tauri::Wry>) {
    let (enabled, token) = {
        let shared = app.state::<store::SharedState>();
        let guard = shared.lock().expect("engine state lock");
        (guard.settings.mcp_enabled, guard.settings.mcp_token.clone())
    };
    crate::mcp::install_desktop(Box::new(DesktopMcpSwitch {
        app: app.handle().clone(),
        running: Arc::new(Mutex::new(None)),
    }));
    crate::mcp::sync_desktop(enabled, token);
}

pub fn run() {
    let app = build_app()
        .build(tauri::generate_context!())
        .expect("failed to build edraw-mage");
    // 符号包：应用数据目录下 stencils/ 里的每个 *.json 装进符号库。坏掉的包跳过并在日志里报出来。
    if let Ok(data_dir) = app.path().app_data_dir() {
        report_stencils(&engine::stencil::load_dir(&data_dir.join("stencils")));
    }
    // 先开库、再进事件循环：此刻窗口还没建，不可能有命令进来；开库失败在进事件循环前就能明确报错。
    let state = desktop_state(app.handle()).expect("failed to open database");
    manage_engine(&app, state);
    start_desktop_webui(&app);
    start_desktop_mcp(&app);
    updater::init(app.handle().clone());
    // `App::run` 不返回 Result：事件循环出错时由 Tauri 自己结束进程。
    app.run(|_, _event| {
        #[cfg(target_os = "macos")]
        match _event {
            tauri::RunEvent::Ready => dock_icon::start(dock_icon::START_DELAY),
            tauri::RunEvent::Reopen { .. } => dock_icon::start(std::time::Duration::ZERO),
            _ => {}
        }
    });
}

/// 启动模式，由命令行参数决定。
#[derive(Debug, PartialEq, Eq)]
pub enum Launch {
    Desktop,
    /// 浏览器联调桥：`--webui [port] [--db <path>] [--stencils <dir>]`。
    /// 不带 `--db` 用内存库，每次启动都是干净现场（e2e 要的就是可重复）；
    /// `--stencils` 指定符号包目录（桌面端固定用应用数据目录下的 `stencils/`）。
    Webui {
        addr: SocketAddr,
        db_path: Option<PathBuf>,
        stencils: Option<PathBuf>,
    },
    /// 校验符号包：`--check-stencils <包.json>…`（开发工具链用，不起窗口）。
    CheckStencils {
        paths: Vec<PathBuf>,
    },
}

/// 解析启动参数。
pub fn launch_from_args<I, S>(args: I) -> Launch
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut launch = Launch::Desktop;
    let mut args = args.into_iter().peekable();
    while let Some(arg) = args.next() {
        let arg = arg.as_ref();
        if arg == "--webui" {
            // 端口可省略：紧跟着的是纯数字才当作端口，否则按默认端口算。
            let mut port = ipc_bridge::DEFAULT_WEBUI_PORT;
            if let Some(parsed) = args
                .peek()
                .and_then(|next| next.as_ref().parse::<u16>().ok())
            {
                port = parsed;
                args.next();
            }
            launch = Launch::Webui {
                addr: SocketAddr::from(([127, 0, 0, 1], port)),
                db_path: None,
                stencils: None,
            };
        } else if arg == "--db" {
            // 只对联调桥有意义：桌面模式一律用应用数据目录。
            if let Launch::Webui { db_path, .. } = &mut launch {
                *db_path = args.next().map(|path| PathBuf::from(path.as_ref()));
            }
        } else if arg == "--stencils" {
            // 只对联调桥有意义：桌面端固定读应用数据目录下的 stencils/。
            if let Launch::Webui { stencils, .. } = &mut launch {
                *stencils = args.next().map(|path| PathBuf::from(path.as_ref()));
            }
        } else if arg == "--check-stencils" {
            // 后面一直到下一个参数开关为止都是符号包的路径。
            let mut paths = Vec::new();
            while let Some(next) = args.peek().filter(|next| !next.as_ref().starts_with("--")) {
                paths.push(PathBuf::from(next.as_ref()));
                args.next();
            }
            launch = Launch::CheckStencils { paths };
        }
    }
    launch
}

/// 校验符号包入口（`edraw-mage --check-stencils <包.json>…`）：读入、按引擎的定义校验，
/// 并把每个符号按默认尺寸展开一遍路径。不起窗口、不开库，给转换脚本产出的包把关。
/// 返回第一个出错的包与原因。
pub fn run_check_stencils(paths: &[PathBuf]) -> Result<(), String> {
    for path in paths {
        let report = |error: String| format!("{}: {error}", path.display());
        let json = std::fs::read_to_string(path).map_err(|error| report(error.to_string()))?;
        let pack = engine::stencil::StencilPack::parse(&json)
            .map_err(|error| report(error.to_string()))?;
        for stencil in &pack.stencils {
            let (outline, _) = stencil.paths(stencil.width, stencil.height);
            if outline.is_empty() {
                return Err(report(format!("符号「{}」展开后没有轮廓", stencil.id)));
            }
        }
        println!(
            "{}: {} 个符号，校验通过",
            path.display(),
            pack.stencils.len()
        );
    }
    Ok(())
}

/// 浏览器联调桥入口（`edraw-mage --webui [port] [--db <path>]`）：不起窗口，只起 HTTP 服务。
/// 前端在普通浏览器里打开 `http://127.0.0.1:<port>`，经 `POST /ipc/:command` 驱动真实引擎。
/// 把符号包装载结果打到日志：总数一行，坏掉的包每个一行。
fn report_stencils(report: &engine::stencil::LoadReport) {
    println!("符号包：{} 个包、{} 个符号", report.packs, report.stencils);
    for error in &report.errors {
        eprintln!("符号包装载失败：{error}");
    }
}

pub fn run_webui(
    addr: SocketAddr,
    db_path: Option<PathBuf>,
    stencils: Option<PathBuf>,
) -> std::io::Result<()> {
    if let Some(dir) = &stencils {
        report_stencils(&engine::stencil::load_dir(dir));
    }
    let state = match db_path {
        Some(path) => {
            let db = Database::open(&path).map_err(std::io::Error::other)?;
            println!("数据库: {}", path.display());
            EngineState::new(db)
        }
        None => EngineState::in_memory(),
    };
    // 导入的包写回 `--stencils` 指定的目录（下次启动还在）；没指定就只在本次运行里有效
    let state = match stencils {
        Some(dir) => state.with_stencils_dir(dir),
        None => state,
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        // 先监听再报「已启动」：端口被占时不能先说启动了、再报失败
        let listener = ipc_bridge::bind(addr.port()).await?;
        println!("edraw-mage 联调桥已启动: http://{addr}");
        ipc_bridge::serve(
            listener,
            Arc::new(Mutex::new(state)),
            ipc_bridge::dist_dir(),
        )
        .await
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use store::SharedState;
    use tauri::{
        ipc::{CallbackFn, InvokeBody, InvokeResponseBody},
        test::{self, MockRuntime},
        webview::InvokeRequest,
        WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    };

    /// IPC 请求要落在窗口自己的来源上：macOS / Linux 是 `tauri://localhost`，Windows 是 `http://tauri.localhost`。
    /// 写死前者的话 Windows 会把它当成远程来源，mock 应用没有 capability，命令全被 ACL 拒掉。
    fn request(webview: &WebviewWindow<MockRuntime>, cmd: &str, body: Value) -> InvokeRequest {
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: webview.url().expect("webview url"),
            body: InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: test::INVOKE_KEY.to_string(),
        }
    }

    /// 按真实注册表建应用，并挂一个 webview 窗口（IPC 请求必须落在窗口上）。
    /// 状态与桌面版走同一个托管函数，只换成内存库：测试不碰真实的应用数据目录。
    fn app_with_webview() -> (tauri::App<MockRuntime>, WebviewWindow<MockRuntime>) {
        let app = register_engine(test::mock_builder())
            .build(test::mock_context(test::noop_assets()))
            .expect("build app");
        manage_engine(&app, EngineState::in_memory());
        let webview = WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into()))
            .build()
            .expect("build webview");
        (app, webview)
    }

    fn invoke(webview: &WebviewWindow<MockRuntime>, cmd: &str, body: Value) -> Value {
        test::get_ipc_response(webview, request(webview, cmd, body))
            .expect("ipc response")
            .deserialize::<Value>()
            .expect("deserialize")
    }

    #[test]
    fn every_command_is_reachable_through_tauri_ipc() {
        // 这条用例会往「我的库」里存一个符号再删掉：与别的动「我的库」的用例串行
        let _my_library = engine::stencil::library_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (_app, webview) = app_with_webview();
        // 每个命令用各自的入参（形状见 engine::dto 的 TS 契约）
        // `file_save` 的落点：临时目录里的一个文件（给了 `path` 就不开对话框）
        let export_target =
            std::env::temp_dir().join(format!("edraw-file-save-{}", uuid::Uuid::new_v4()));
        let bodies: &[(&str, Value)] = &[
            ("app_info", json!({})),
            (
                "doc_new",
                json!({ "req": { "template": "blank", "title": "桌面文档" } }),
            ),
            ("scene_get", json!({ "req": { "zoom": 1.0 } })),
            (
                "element_insert",
                json!({ "req": { "shape": "rectangle", "x": 10.0, "y": 10.0, "width": 50.0, "height": 30.0, "zoom": 1.0 } }),
            ),
            (
                "selection_set",
                json!({ "req": { "ids": [], "zoom": 1.0 } }),
            ),
            (
                "selection_neighbor",
                json!({ "req": { "direction": 1, "zoom": 1.0 } }),
            ),
            (
                "scene_hit",
                json!({"req":{"x":0,"y":0,"zoom":1,"additive":false}}),
            ),
            ("eraser_hits", json!({ "req": { "path": [] } })),
            // 油漆桶：点在页面之外（没有封闭面）——静默无事，不改动页面
            (
                "bucket_fill",
                json!({ "req": { "x": -10000.0, "y": -10000.0, "fill": "#ffffff", "zoom": 1.0 } }),
            ),
            (
                "selection_pick",
                json!({ "req": { "x": 20.0, "y": 20.0, "zoom": 1.0, "additive": false } }),
            ),
            (
                "selection_marquee",
                json!({ "req": { "x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0, "contains": false, "zoom": 1.0 } }),
            ),
            // 按类型选择：选中页面上的图形（上一步插入了矩形）；剪贴板导出 / 导入：空数组，粘贴无事发生
            (
                "selection_by_kind",
                json!({ "req": { "kinds": ["shape", "connector", "text"], "zoom": 1.0 } }),
            ),
            ("clipboard_export", json!({})),
            (
                "clipboard_import",
                json!({ "req": { "json": "[]", "text": null, "within": null, "zoom": 1.0 } }),
            ),
            ("element_delete", json!({ "req": { "zoom": 1.0 } })),
            (
                "gesture_begin",
                json!({ "req": { "kind": { "kind": "move" }, "x": 20.0, "y": 20.0, "zoom": 1.0 } }),
            ),
            (
                "gesture_update",
                json!({ "req": { "x": 40.0, "y": 20.0, "zoom": 1.0, "shift": false } }),
            ),
            (
                "scene_interaction",
                json!({"req":{"key":"expired","doc_id":"d","page_id":"p","action":{"kind":"zoom","request":{"zoom":1.0}}}}),
            ),
            (
                "gesture_frame",
                json!({"req":{"token":"expired","point":{"x":40.0,"y":20.0,"zoom":1.0}}}),
            ),
            (
                "gesture_end",
                json!({ "req": { "x": 40.0, "y": 20.0, "zoom": 1.0, "shift": false } }),
            ),
            ("gesture_cancel", json!({ "req": { "zoom": 1.0 } })),
            ("undo", json!({ "req": { "zoom": 1.0 } })),
            ("redo", json!({ "req": { "zoom": 1.0 } })),
            (
                "text_insert",
                json!({ "req": { "x": 10.0, "y": 10.0, "width": 120.0, "height": 40.0, "zoom": 1.0 } }),
            ),
            (
                "connector_insert",
                json!({ "req": { "start": { "x": 10.0, "y": 10.0 }, "end": { "x": 90.0, "y": 50.0 }, "connector": "straight", "zoom": 1.0 } }),
            ),
            // 上一步插入了文本框：从它往外快速添加一个相连图形
            (
                "connected_shape_insert",
                json!({ "req": { "source": "", "port": 1, "shape": "ellipse", "zoom": 1.0 } }),
            ),
            ("selection_all", json!({ "req": { "zoom": 1.0 } })),
            (
                "arrange",
                json!({ "req": { "action": { "kind": "nudge", "dx": 1.0, "dy": 0.0 }, "zoom": 1.0 } }),
            ),
            ("saved_themes", json!({"req":{"kind":"list"}})),
            ("saved_styles", json!({"req":{"kind":"list"}})),
            (
                "quick_style_catalog",
                json!({ "req": { "theme": "business" } }),
            ),
            (
                "clipboard",
                json!({ "req": { "action": "copy", "zoom": 1.0 } }),
            ),
            (
                "element_style_set",
                json!({ "req": { "fill": { "kind": "none", "color": null }, "stroke": { "color": "#191919", "width": 1.0, "dash": "solid" }, "begin_arrow": null, "end_arrow": null, "connector_kind": null, "zoom": 1.0 } }),
            ),
            (
                "text_style_set",
                json!({ "req": { "style": { "font_family": null, "font_size": 12.0, "color": null, "bold": true, "italic": null, "underline": null, "align": null, "v_align": null }, "zoom": 1.0 } }),
            ),
            (
                "text_commit",
                json!({ "req": { "id": "", "content": "桌面文本", "zoom": 1.0 } }),
            ),
            (
                "page",
                json!({ "req": { "action": { "kind": "switch", "index": 0 }, "zoom": 1.0 } }),
            ),
            // 页面导航前进 / 后退：没有导航栈时无事发生（只验证命令可达）
            ("nav_back", json!({ "req": { "zoom": 1.0 } })),
            ("nav_forward", json!({ "req": { "zoom": 1.0 } })),
            // 只读查看开关：样例里关着（不影响后面的命令）
            (
                "set_read_only",
                json!({ "req": { "on": false, "zoom": 1.0 } }),
            ),
            // 组钻取：样例里退出（没有钻取时无事发生）
            ("view_drill", json!({ "req": { "zoom": 1.0 } })),
            (
                "style_copy",
                json!({ "req": { "source": "", "targets": [], "zoom": 1.0 } }),
            ),
            (
                "theme_preview",
                json!({ "req": { "theme": "business", "zoom": 1.0 } }),
            ),
            (
                "theme_apply",
                json!({ "req": { "theme": "business", "zoom": 1.0 } }),
            ),
            ("theme_catalog", json!({})),
            ("hover_guides", json!({ "req": { "id": "a" } })),
            ("glue_points_get", json!({ "req": { "id": "a" } })),
            ("font_families", json!({})),
            // 应用设置：写入的是默认值，不影响后面命令的断言
            ("project", json!({"req":{"kind":"list","owner":null}})),
            (
                "smart_preview",
                json!({"req":{"kind":"smart_shape","source":"","rule":{"layout":"grid","count":4,"columns":2,"vertical":false,"reverse":false,"gap_x":20,"gap_y":20,"sweep":360,"angle":0,"diameter":300}}}),
            ),
            (
                "structure_preview",
                json!({"req":{"kind":"fork","yes":"Y","no":"N"}}),
            ),
            ("layout_preview", json!({"req":{"mode":"grid","gap":32}})),
            (
                "doc_comments",
                json!({"req":{"document":"","action":{"kind":"list"}}}),
            ),
            ("local_ai", json!({"req":{"kind":"preferences"}})),
            ("view_preferences", json!({"req":{"edits":[]}})),
            ("app_settings_get", json!({})),
            (
                "style_default_set",
                json!({"req":{"kind":"font","family":"Microsoft YaHei UI"}}),
            ),
            (
                "app_settings_set",
                json!({ "settings": {
                    "text": { "font_family": "Microsoft YaHei", "font_size": 10.0, "color": "#191919", "bold": false, "italic": false, "underline": false },
                    "shape": { "fill_color": "#ffffff", "stroke_color": "#191919" },
                    "connector": { "kind": "orthogonal", "end_arrow": "triangle", "width": 1.0, "dash": "solid" },
                    "page": { "size": "A4", "orientation": "landscape" },
                    "history_limit": 60
                } }),
            ),
            ("symbol_catalog", json!({})),
            (
                "library_edit",
                json!({"req":{"kind":"create","name":"自建库"}}),
            ),
            (
                "stencil_import",
                json!({ "req": { "json": r#"{"schema":2,"source":{"id":"ipc_smoke","name":"联调桥冒烟","license":"","notice":""},"stencils":[{"id":"box","name":"方框","width":80.0,"height":60.0,"aspect":"variable","outline":"M0 0 H1 V1 H0 Z","details":"","filled":true}]}"# } }),
            ),
            // 「我的库」：把当前页上的一个图形存成符号，再把它删掉（符号标识由名称决定）
            (
                "symbol_save",
                json!({ "req": { "ids": [], "name": "桌面符号" } }),
            ),
            (
                "symbol_remove",
                json!({ "req": { "symbol": format!("{}/{}", engine::stencil::MY_LIBRARY_ID, engine::stencil::symbol_id("桌面符号")) } }),
            ),
            ("pages_render", json!({})),
            // 自定义放映方案：列出来、存一套（新建）、按它的标识删掉（文档级设置，不入撤销栈）
            ("slideshow_list", json!({})),
            (
                "slideshow_save",
                json!({ "req": { "name": "桌面放映", "pages": [0, 0], "zoom": 1.0 } }),
            ),
            (
                "slideshow_remove",
                json!({ "req": { "id": "", "zoom": 1.0 } }),
            ),
            // 查找：此刻页面上已有带文字的元素（text_commit 写进去的）；空查找内容返回空结果
            (
                "text_find",
                json!({ "req": { "query": "桌面", "case_sensitive": false, "whole_word": false } }),
            ),
            // 替换：没有匹配的替换不改文档、不入撤销栈，只验证命令可达
            (
                "text_replace",
                json!({ "req": { "query": "不存在的词", "replacement": "x", "case_sensitive": false, "whole_word": false, "scope": "all", "element_id": null, "start": null, "zoom": 1.0 } }),
            ),
            ("doc_stats", json!({})),
            // 草稿恢复在已有文档时被忽略（当前文档优先），只验证命令可达
            ("doc_restore", json!({})),
            // 多文档标签：列表、切回第一份文档、关掉没占住编辑器的那一份（入参在循环里补）
            ("doc_list", json!({})),
            ("doc_open", json!({ "req": { "id": "", "zoom": 1.0 } })),
            ("doc_close", json!({ "req": { "id": "", "zoom": 1.0 } })),
            (
                "doc_set_tags",
                json!({ "req": { "id": "", "tags": ["冒烟"] } }),
            ),
            ("doc_thumbnail", json!({ "req": { "id": "" } })),
            (
                "template_insert",
                json!({"req":{"template":"chart_line","at":{"x":410.0,"y":300.0},"values":[4,9,1],"zoom":1.0}}),
            ),
            // 大纲成图（改现场）：从模板新建之后才轮到它，一张小图不撑页面，末尾对页面尺寸的断言照旧成立
            (
                "outline_insert",
                json!({ "req": { "text": "计划\n  需求\n", "zoom": 1.0 } }),
            ),
            // 内置模板：目录带缩略图；从模板新建会把当前文档换成模板的内容
            ("template_catalog", json!({ "req": { "zoom": 1.0 } })),
            (
                "doc_new_from_template",
                json!({ "req": { "template": "order", "zoom": 1.0 } }),
            ),
            // 历史下拉的多步跳转：从模板新建的文档还没有历史，跳转无事发生（只验证命令可达）
            ("undo_to", json!({ "req": { "steps": 1, "zoom": 1.0 } })),
            ("redo_to", json!({ "req": { "steps": 1, "zoom": 1.0 } })),
            // 图片：文件头是 1×1 PNG 的测试图（内嵌 base64）。落在当前页（模板的 A4 纵向）里面、
            // 找空位也不出页面——页面不会被自动扩展，末尾对页面尺寸的断言照旧成立。
            // 替换 / 取资源要的 id 在循环里按场景填
            (
                "image_insert",
                json!({ "req": { "data_url": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "x": 297.0, "y": 420.0, "zoom": 1.0, "within": { "min_x": 0.0, "min_y": 0.0, "max_x": 595.0, "max_y": 842.0 }, "name": "dot.png" } }),
            ),
            (
                "image_replace",
                json!({ "req": { "id": "", "data_url": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "zoom": 1.0, "name": null } }),
            ),
            ("image_replace_batch", json!({"req":{"zoom":1.0}})),
            // 裁剪会话的收尾：没有裁剪会话时还原无事发生（只验证命令可达）
            (
                "image_crop",
                json!({ "req": { "apply": false, "zoom": 1.0 } }),
            ),
            (
                "vertical_text_render",
                json!({"req":{"width":600,"height":300,"rtl":true,"runs":[{"text":"Ab","family":"Arial","size":12,"color":"#123456","background":null,"bold":false,"italic":false,"underline":false,"strike":false,"tracking":2,"leading":1.5}]}}),
            ),
            (
                "vector_text_render",
                json!({"req":[{"text":"Ab","family":"Arial","size":36,"bold":false,"italic":false,"underline":false,"script":"none"}]}),
            ),
            ("asset_get", json!({ "req": { "id": "" } })),
            // 资源上传（页面背景图这类引用用）：同一张 1×1 PNG
            (
                "asset_upload",
                json!({ "req": { "data_url": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==" } }),
            ),
            // 桌面端的系统文件对话框：mock 运行时里弹不出来，命令自己返回「用户取消了」
            ("screen_capture", json!({"hide": true})),
            ("image_pick_file", json!({})),
            // 桌面端拖进窗口的文件：按路径读。路径在循环前换成一个真的临时文件（上面那张测试图）
            ("image_read_file", json!({ "req": { "path": "" } })),
            // 图层：建一层、藏起来、把页面上第一个元素挪进去、改名、重排，最后删掉（元素回默认层）
            (
                "layer_add",
                json!({ "req": { "name": "冒烟图层", "zoom": 1.0 } }),
            ),
            (
                "layer_set",
                json!({ "req": { "visible": false, "locked": null, "active": null, "zoom": 1.0 } }),
            ),
            (
                "layer_move_elements",
                json!({ "req": { "layer": "", "ids": null, "zoom": 1.0 } }),
            ),
            (
                "layer_rename",
                json!({ "req": { "id": "", "name": "冒烟图层二", "zoom": 1.0 } }),
            ),
            (
                "layer_reorder",
                json!({ "req": { "id": "", "order": "down", "zoom": 1.0 } }),
            ),
            ("layer_remove", json!({ "req": { "id": "", "zoom": 1.0 } })),
            (
                "path_edit",
                json!({"req":{"id":null,"page_id":"","op":{"kind":"draw","nodes":[],"closed":false},"commit":false}}),
            ),
            (
                "symbol_sheet",
                json!({"req":{"id":"","page_id":"","edit":null}}),
            ),
            // 连接点工具：重置页面上第一个图形的自定义连接点（模板里的图形没有，空修改）
            (
                "ports_edit",
                json!({ "req": { "action": { "kind": "reset", "id": "" }, "zoom": 1.0 } }),
            ),
            // 导出：返回原始字节（不走 JSON）；`file_save` 给了 `path` 就不开对话框，直接写临时文件
            (
                "native_canvas",
                json!({"req":{"width":1,"height":1,"left":0,"top":0,"scale":1,"ids":[]}}),
            ),
            ("export_svg", json!({ "req": {} })),
            ("export_pdf", json!({})),
            ("export_flow_svg", json!({})),
            ("export_dxf", json!({})),
            (
                "file_save",
                json!({ "req": {
                    "file_name": "桌面导出",
                    "extension": "txt",
                    "filter_name": "文本文件",
                    "data": "桌面导出".as_bytes(),
                    "path": export_target.display().to_string()
                } }),
            ),
            // 图案 / 纹理的样式目录：只读，无入参
            ("fill_tile_catalog", json!({})),
            // Mermaid 绘图：解析只读（带行号的问题与预览），插入把图一步撤销放进当前页
            (
                "mermaid_parse",
                json!({ "req": { "code": "flowchart LR\n  A[请求] --> B[应答]\n" } }),
            ),
            (
                "mermaid_insert",
                json!({ "req": { "code": "flowchart LR\n  A[请求] --> B[应答]\n", "at": null, "zoom": 1.0 } }),
            ),
            // 大纲成图的解析只读（问题 + 预览）
            (
                "outline_parse",
                json!({ "req": { "text": "计划\n  需求\n  设计\n" } }),
            ),
            // 表格：在当前页铺一张 2×2、带表头行的表（6 个单元格同一组、一步撤销）
            (
                "table_insert",
                json!({ "req": { "rows": 2, "cols": 2, "header": true, "x": 20.0, "y": 20.0, "width": 180.0, "height": 72.0, "zoom": 1.0 } }),
            ),
            // 二维码：只算矩阵、不动文档；空文本会报 invalid_input，这条用正常内容
            (
                "qrcode_encode",
                json!({ "req": { "text": "https://example.com/" } }),
            ),
            // 元素超链接 / 注释：给当前页第一个元素设上（id 在循环里补）；link_open 在测试里只校验不开浏览器
            (
                "element_link_set",
                json!({ "req": { "ids": [""], "link": "https://example.com/smoke", "zoom": 1.0 } }),
            ),
            (
                "element_note_set",
                json!({ "req": { "id": "", "note": "冒烟注释", "zoom": 1.0 } }),
            ),
            (
                "element_tooltip_set",
                json!({ "req": { "id": "", "tooltip": "冒烟提示", "zoom": 1.0 } }),
            ),
            (
                "shape_data_set",
                json!({"req":{"id":"","fields":[{"name":"site","kind":"text","value":"A","prompt":"","choices":[],"format":"decimal","decimals":0,"unit":"","grouping":false}],"zoom":1.0}}),
            ),
            (
                "element_attachments_set",
                json!({"req":{"id":"","files":[{"name":"file","file_name":"a.txt","data":"aGk="}],"zoom":1.0}}),
            ),
            (
                "link_open",
                json!({ "req": { "url": "https://example.com/smoke" } }),
            ),
            // 更新器没有托管起来（测试应用不装它）：回「不可用」的快照，检查与安装都是空操作
            ("updater_get_state", json!({})),
            ("updater_check", json!({})),
            ("updater_install", json!({})),
            ("scratch_list", json!({})),
            ("scratch_add", json!({ "req": { "zoom": 1.0 } })),
            (
                "scratch_put",
                json!({ "req": { "id": "", "x": 100.0, "y": 100.0, "zoom": 1.0 } }),
            ),
            ("scratch_remove", json!({ "req": { "id": "" } })),
        ];
        // 第一份文档（「桌面文档」）与多文档那一步新建的第二份，`doc_open` / `doc_close` 要按 id 点名
        let mut first_doc_id = String::new();
        let mut second_doc_id = String::new();
        let mut scratch_id = String::new();
        // 「按路径读图片」要一个真文件：把上面那张 1×1 的测试图落成临时文件，测完删掉（几十字节）
        let image_path =
            std::env::temp_dir().join(format!("edraw-mage-ipc-{}.png", std::process::id()));
        std::fs::write(
            &image_path,
            {
                use base64::Engine as _;
                base64::engine::general_purpose::STANDARD.decode(
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
                )
                .expect("base64")
            },
        )
        .expect("写临时图片");
        // 新建出来的那个图层：后面几条图层命令都对着它
        let mut layer_id = String::new();
        for name in commands::COMMAND_NAMES {
            let mut body = bodies
                .iter()
                .find(|(registered, _)| registered == name)
                .unwrap_or_else(|| panic!("命令 {name} 没有测试入参"))
                .1
                .clone();
            if *name == "doc_list" {
                let docs = invoke(&webview, "doc_list", json!({}));
                first_doc_id = docs[0]["id"].as_str().expect("文档 id").to_string();
                assert_eq!(docs[0]["title"], "桌面文档");
                assert_eq!(docs[0]["open"], true);
                assert_eq!(docs.as_array().expect("文档列表").len(), 1);
            }
            if matches!(*name, "scene_interaction" | "native_canvas") {
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                body["req"]["doc_id"] = scene["doc"]["id"].clone();
                body["req"]["page_id"] = scene["page"]["id"].clone();
            }
            if matches!(*name, "doc_set_tags" | "doc_thumbnail") {
                body["req"]["id"] = json!(first_doc_id);
            }
            if *name == "scratch_add" {
                // 先保证页面上有东西可选（空页就放一个小矩形），全选后再存进便签簿
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                if scene["items"]
                    .as_array()
                    .is_some_and(|items| items.is_empty())
                {
                    invoke(
                        &webview,
                        "element_insert",
                        json!({ "req": { "shape": "rectangle", "x": 20.0, "y": 20.0, "width": 40.0, "height": 30.0, "zoom": 1.0, "exact": true } }),
                    );
                }
                let selected = invoke(&webview, "selection_all", json!({ "req": { "zoom": 1.0 } }));
                assert!(!selected["selection"]["ids"]
                    .as_array()
                    .expect("全选")
                    .is_empty());
            }
            if matches!(*name, "scratch_put" | "scratch_remove") {
                body["req"]["id"] = json!(scratch_id);
            }
            if *name == "doc_open" {
                // 先新建第二份（它占住编辑器，第一份留在标签条上），再切回第一份
                let second = invoke(
                    &webview,
                    "doc_new",
                    json!({ "req": { "template": "blank", "title": "第二份文档" } }),
                );
                second_doc_id = second["doc"]["id"].as_str().expect("文档 id").to_string();
                body["req"]["id"] = json!(first_doc_id);
            }
            if *name == "doc_close" {
                // 关的是没占住编辑器的那一份：现场不动
                body["req"]["id"] = json!(second_doc_id);
            }
            if *name == "slideshow_list" {
                // 这一步排在存方案之前：当前文档还没有方案
                assert_eq!(invoke(&webview, "slideshow_list", json!({})), json!([]));
            }
            if *name == "slideshow_remove" {
                // 上一步存的那一套：按场景里带下来的标识点名
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                let plans = scene["slideshows"].as_array().expect("方案列表");
                assert_eq!(plans.len(), 1);
                assert_eq!(plans[0]["name"], "桌面放映");
                assert_eq!(plans[0]["pages"], json!([0, 0]));
                body["req"]["id"] = plans[0]["id"].clone();
            }
            // 作用于「某个元素」的两条命令：取当前页第一个元素（element_insert 插入的矩形）
            if *name == "connected_shape_insert" {
                // 前面的 element_delete 把矩形删掉了：补一个图形当来源
                invoke(
                    &webview,
                    "element_insert",
                    json!({ "req": { "shape": "rectangle", "x": 10.0, "y": 10.0, "width": 50.0, "height": 30.0, "zoom": 1.0 } }),
                );
            }
            if matches!(
                *name,
                "connected_shape_insert"
                    | "text_commit"
                    | "style_copy"
                    | "glue_points_get"
                    | "hover_guides"
            ) {
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                let items = scene["items"].as_array().expect("渲染项");
                let id = items.last().expect("元素")["id"].as_str().expect("元素 id");
                body["req"]["source"] = json!(id);
                body["req"]["id"] = json!(id);
            }
            if matches!(*name, "image_replace" | "asset_get") {
                // 作用于「那张图片」的命令：取场景里第一个图片渲染项的元素 id 与资源 id
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                let item = scene["items"]
                    .as_array()
                    .expect("渲染项")
                    .iter()
                    .find(|item| item["kind"] == "image")
                    .expect("页面上有图片");
                body["req"]["id"] = if *name == "asset_get" {
                    let href = item["href"].as_str().expect("图片渲染项带引用");
                    json!(href.strip_prefix("asset:").expect("引用以 asset: 开头"))
                } else {
                    item["id"].clone()
                };
            }
            if *name == "image_replace_batch" {
                let scene = invoke(&webview, "scene_get", json!({"req":{"zoom":1.0}}));
                let item = scene["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|item| item["kind"] == "image")
                    .unwrap();
                body["req"] = json!({"zoom":1.0,"target":[scene["doc"]["id"],scene["page"]["id"]],"changes":[{
                    "id":item["id"],"expected_asset":item["href"].as_str().unwrap().strip_prefix("asset:").unwrap(),
                    "name":"batch.png","data_url":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
                }]});
            }
            if *name == "image_read_file" {
                body["req"]["path"] = json!(image_path.to_string_lossy());
            }
            if *name == "symbol_save" {
                // 存的是当前页上第一个图形（最后插进去的几个元素里有连接线，存不了）
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                let id = scene["items"]
                    .as_array()
                    .expect("渲染项")
                    .iter()
                    .find(|item| item["kind"] == "shape")
                    .expect("页面上有图形")["id"]
                    .as_str()
                    .expect("元素 id");
                body["req"]["ids"] = json!([id]);
            }
            if *name == "layer_set" {
                body["req"]["id"] = json!(layer_id);
            }
            if *name == "layer_move_elements" {
                // 把页面上第一个元素挪进藏起来的那一层
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                let id = scene["items"].as_array().expect("渲染项")[0]["id"]
                    .as_str()
                    .expect("元素 id");
                body["req"]["layer"] = json!(layer_id);
                body["req"]["ids"] = json!([id]);
            }
            if matches!(*name, "layer_rename" | "layer_reorder" | "layer_remove") {
                body["req"]["id"] = json!(layer_id);
            }
            if *name == "path_edit" {
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                body["req"]["page_id"] = scene["page"]["id"].clone();
            }
            if matches!(*name, "symbol_sheet" | "ports_edit") {
                // 连接点工具只管图形：取当前页第一个图形
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                let id = scene["items"]
                    .as_array()
                    .expect("渲染项")
                    .iter()
                    .find(|item| item["kind"] == "shape")
                    .expect("页面上有图形")["id"]
                    .as_str()
                    .expect("元素 id");
                if *name == "symbol_sheet" {
                    body["req"]["page_id"] = scene["page"]["id"].clone();
                    body["req"]["id"] = json!(id);
                } else {
                    body["req"]["action"]["id"] = json!(id);
                }
            }
            if *name == "doc_comments" {
                let scene = invoke(&webview, "scene_get", json!({"req":{"zoom":1.0}}));
                body["req"]["document"] = scene["doc"]["id"].clone();
            }
            if matches!(
                *name,
                "element_link_set"
                    | "element_note_set"
                    | "element_tooltip_set"
                    | "element_attachments_set"
                    | "shape_data_set"
            ) {
                // 作用于页面上第一个元素：链接与注释各设一次（note 设的时候链接已经在了）
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                let id = scene["items"].as_array().expect("渲染项")[0]["id"]
                    .as_str()
                    .expect("元素 id");
                if *name == "element_link_set" {
                    body["req"]["ids"] = json!([id]);
                } else {
                    body["req"]["id"] = json!(id);
                }
            }
            let res = test::get_ipc_response(&webview, request(&webview, name, body));
            assert!(res.is_ok(), "命令 {name} 未注册或调用失败: {res:?}");
            if *name == "scratch_add" {
                let InvokeResponseBody::Json(json) = res.as_ref().expect("上面已断言成功")
                else {
                    panic!("scratch_add 返回 JSON");
                };
                let list: Value = serde_json::from_str(json).expect("解析便签列表");
                assert_eq!(list.as_array().expect("列表").len(), 1);
                scratch_id = list[0]["id"].as_str().expect("便签 id").to_string();
            }
            // 导出命令回的是原始字节（不走 JSON）：SVG 文件、PDF 文件
            match *name {
                "native_canvas" => {
                    let InvokeResponseBody::Raw(bytes) = res.unwrap() else {
                        panic!("画布应返回像素")
                    };
                    assert_eq!(bytes, [0; 4]);
                }
                "export_flow_svg" | "export_svg" | "export_pdf" | "export_dxf" => {
                    let InvokeResponseBody::Raw(bytes) = res.expect("上面已断言成功") else {
                        panic!("{name} 应返回原始字节");
                    };
                    if matches!(*name, "export_svg" | "export_flow_svg") {
                        assert!(bytes.starts_with(b"<?xml version="), "{:?}", &bytes[..40]);
                        assert!(bytes.ends_with(b"</svg>"));
                    } else if *name == "export_dxf" {
                        assert!(bytes.starts_with(b"0\r\nSECTION\r\n"));
                        assert!(bytes.ends_with(b"0\r\nEOF\r\n"));
                    } else {
                        assert!(bytes.starts_with(b"%PDF-"));
                    }
                }
                "file_save" => {
                    let InvokeResponseBody::Json(json) = res.expect("上面已断言成功") else {
                        panic!("file_save 返回 JSON");
                    };
                    let saved: Value = serde_json::from_str(&json).expect("解析");
                    assert_eq!(saved["saved"], true);
                    assert_eq!(saved["path"], format!("{}.txt", export_target.display()));
                    let written = format!("{}.txt", export_target.display());
                    assert_eq!(
                        std::fs::read(&written).expect("写盘了"),
                        "桌面导出".as_bytes()
                    );
                    std::fs::remove_file(&written).ok();
                }
                _ => {}
            }
            if matches!(
                *name,
                "element_link_set"
                    | "element_note_set"
                    | "element_tooltip_set"
                    | "element_attachments_set"
                    | "shape_data_set"
            ) {
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                let first = &scene["items"].as_array().expect("渲染项")[0];
                assert_eq!(first["link"], "https://example.com/smoke");
                if *name == "shape_data_set" {
                    assert_eq!(first["properties"][0]["value"], "A");
                }
                if *name == "element_attachments_set" {
                    assert_eq!(first["attachments"][0]["file_name"], "a.txt");
                }
                if *name == "element_note_set" {
                    assert_eq!(first["note"], "冒烟注释");
                }
                if *name == "element_tooltip_set" {
                    assert_eq!(first["tooltip"], "冒烟提示");
                }
            }
            if *name == "doc_new" {
                // 新建文档的标题透传；趁后面的命令还没改现场时验
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                assert_eq!(scene["doc"]["title"], "桌面文档");
                assert_eq!(scene["page"]["width"], 842.0);
                assert_eq!(scene["items"], json!([]));
            }
            if *name == "layer_add" {
                // 场景随页面带出图层列表：默认层在下、新图层在上，新图层是当前层
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                let layers = scene["page"]["layers"].as_array().expect("图层列表");
                assert_eq!(layers.len(), 2);
                assert_eq!(layers[0]["id"], json!(null), "默认层在最下面");
                assert_eq!(layers[1]["name"], "冒烟图层");
                assert_eq!(layers[1]["active"], true);
                layer_id = layers[1]["id"].as_str().expect("图层 id").to_string();
            }
            if *name == "slideshow_remove" {
                // 删完：场景与 slideshow_list 里都不再有方案
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                assert_eq!(scene["slideshows"], json!([]));
                assert_eq!(invoke(&webview, "slideshow_list", json!({})), json!([]));
            }
        }
        // 逆向：测试入参覆盖每个注册命令
        for (registered, _) in bodies {
            assert!(
                commands::COMMAND_NAMES.contains(registered),
                "入参表里的 {registered} 不在注册表中"
            );
        }
        let _ = std::fs::remove_file(&image_path);
        // 最后一条改现场的命令从内置模板新建：导出命令只读，场景还是模板的内容（标题取模板名、A4 纵向、页面有东西）
        let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
        assert_eq!(scene["doc"]["title"], "订单处理流程");
        assert_eq!(scene["page"]["width"], 595.0);
        assert_eq!(scene["page"]["height"], 842.0);
        assert!(
            !scene["items"].as_array().expect("渲染项").is_empty(),
            "从模板新建的文档应有内容"
        );
        // 便签簿那几条最后跑过：存进去的片段删掉了，系统里不再有便签
        let scratch = invoke(&webview, "scratch_list", json!({}));
        assert_eq!(scratch, json!([]));
        // 文档标签：给第一份文档设的标签留在了库里
        let docs = invoke(&webview, "doc_list", json!({}));
        assert_eq!(docs[0]["tags"], json!(["冒烟"]));
    }

    #[test]
    fn unregistered_command_is_rejected_by_ipc() {
        // 反向用例：证明上面那条「逐个命令调通」的断言不是空转。
        let (_app, webview) = app_with_webview();
        let res = test::get_ipc_response(&webview, request(&webview, "no_such_command", json!({})));
        assert!(res.is_err(), "未注册的命令应当被拒绝");
    }

    #[test]
    fn command_errors_reach_the_frontend_as_code_and_message() {
        let (_app, webview) = app_with_webview();
        let err = test::get_ipc_response(
            &webview,
            request(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } })),
        )
        .expect_err("no document yet");
        assert_eq!(err["code"], "not_found");
        assert!(err["message"].as_str().unwrap().contains("尚未打开文档"));
    }

    #[test]
    fn engine_state_is_managed_for_command_handlers() {
        let app = register_engine(test::mock_builder())
            .build(test::mock_context(test::noop_assets()))
            .expect("build app");
        manage_engine(&app, EngineState::in_memory());
        // 命令签名里的 `State<'_, SharedState>` 依赖这次托管；类型不对会在调用时 panic。
        let _state: tauri::State<'_, SharedState> = app.state();
    }

    #[test]
    fn engine_and_database_sources_never_reference_tauri() {
        // 架构边界的硬约束：引擎与持久化是纯 Rust，传输层（桌面 IPC / 联调桥）才能互换。
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).expect("read module dir") {
                let path = entry.expect("dir entry").path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|ext| ext == "rs") {
                    out.push(path);
                }
            }
        }
        for module in ["engine", "database"] {
            let mut files = Vec::new();
            walk(
                &std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("src")
                    .join(module),
                &mut files,
            );
            assert!(!files.is_empty(), "{module}/ 下应有源码");
            for file in files {
                let source = std::fs::read_to_string(&file).expect("read source");
                // 只认代码级引用：路径（tauri::）、use、插件 crate。注释里提到框架名不算依赖。
                let needles = [
                    "tauri::",
                    "use tauri",
                    "extern crate tauri",
                    "tauri_plugin_",
                ];
                assert!(
                    !needles.iter().any(|needle| source.contains(needle)),
                    "{} 不得引用 tauri",
                    file.display()
                );
            }
        }
    }

    #[test]
    fn launch_flags_select_bridge_mode_port_and_database() {
        let launch = |args: &[&str]| launch_from_args(args.iter().copied());
        let webui = |args: &[&str]| match launch(args) {
            Launch::Webui { addr, db_path, .. } => (addr, db_path),
            Launch::Desktop | Launch::CheckStencils { .. } => {
                panic!("应进入联调桥模式: {args:?}")
            }
        };
        let default = "127.0.0.1:21680".parse().unwrap();

        assert_eq!(webui(&["--webui"]), (default, None));
        assert_eq!(
            webui(&["--webui", "24680"]).0,
            "127.0.0.1:24680".parse().unwrap()
        );
        assert_eq!(webui(&["--webui", "--other"]).0, default);
        assert_eq!(
            webui(&["--webui", "--db", "/tmp/mage.db"]),
            (default, Some(PathBuf::from("/tmp/mage.db")))
        );
        assert_eq!(launch(&[]), Launch::Desktop, "没有 --webui 就走桌面模式");
        assert_eq!(launch(&["--webui-extra"]), Launch::Desktop);
        assert_eq!(
            launch(&["--db", "x.db"]),
            Launch::Desktop,
            "--db 单独出现不改变启动模式"
        );
    }

    #[test]
    fn launch_flag_collects_stencil_pack_paths() {
        let packs = |args: &[&str]| match launch_from_args(args.iter().copied()) {
            Launch::CheckStencils { paths } => paths,
            other => panic!("应进入符号包校验模式: {other:?}"),
        };
        assert_eq!(
            packs(&["--check-stencils", "a.json", "dir/b.json"]),
            vec![PathBuf::from("a.json"), PathBuf::from("dir/b.json")]
        );
        // 到下一个参数开关为止；一个都没给也算这个模式（由入口提示用法）
        assert_eq!(
            packs(&["--check-stencils", "a.json", "--db", "x.db"]),
            vec![PathBuf::from("a.json")]
        );
        assert!(packs(&["--check-stencils"]).is_empty());
        // 后出现的模式开关说了算
        assert!(matches!(
            launch_from_args(["--check-stencils", "a.json", "--webui"]),
            Launch::Webui { .. }
        ));
    }

    #[test]
    fn launch_flag_takes_the_stencil_dir_for_the_bridge() {
        let launch = launch_from_args(["--webui", "20999", "--stencils", "design/stencils"]);
        let Launch::Webui {
            addr,
            db_path,
            stencils,
        } = launch
        else {
            panic!("应是联调桥：{launch:?}");
        };
        assert_eq!(addr.port(), 20999);
        assert_eq!(db_path, None);
        assert_eq!(
            stencils.as_deref(),
            Some(std::path::Path::new("design/stencils"))
        );
    }

    #[test]
    fn checking_stencil_packs_reports_the_first_problem() {
        let dir = std::env::temp_dir().join(format!("edraw-check-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("建临时目录");
        let good = dir.join("good.json");
        let bad = dir.join("bad.json");
        let missing = dir.join("missing.json");
        std::fs::write(&good, VALID_PACK).expect("写符号包");
        std::fs::write(&bad, VALID_PACK.replace("\"schema\": 2", "\"schema\": 99"))
            .expect("写符号包");
        let cleanup = |dir: &std::path::Path| std::fs::remove_dir_all(dir).ok();

        // 合法的包逐个过；轮到有问题的包就带着文件名报错，后面的不再看
        assert_eq!(run_check_stencils(std::slice::from_ref(&good)), Ok(()));
        let error = run_check_stencils(&[good.clone(), bad.clone(), missing.clone()])
            .expect_err("版本不对的包应被拒收");
        assert!(
            error.starts_with(&format!("{}: ", bad.display())),
            "{error}"
        );
        assert!(error.contains("格式版本"), "{error}");
        let error =
            run_check_stencils(std::slice::from_ref(&missing)).expect_err("读不到文件应报错");
        assert!(
            error.starts_with(&format!("{}: ", missing.display())),
            "{error}"
        );
        cleanup(&dir);
    }

    /// 一个最小的合法符号包（转换脚本产出的格式）。
    const VALID_PACK: &str = r#"{
  "schema": 2,
  "generator": "test",
  "source": { "id": "flowchart", "name": "flowchart.xml", "license": "Apache-2.0" },
  "stencils": [
    {"id":"flowchart_process","name":"Process","width":98,"height":60,"aspect":"variable","outline":"M 0 0 L 1 0 L 1 1 L 0 1 Z","details":"","filled":true}
  ]
}"#;

    #[test]
    fn bridge_state_is_independent_of_tauri() {
        // 联调桥不经过 Tauri：同一份处理函数在裸状态上也能跑通。
        let state: SharedState = Arc::new(Mutex::new(EngineState::in_memory()));
        ipc_bridge::call(&state, "doc_new", json!({ "req": {} })).expect("doc_new");
        let scene = ipc_bridge::call(&state, "scene_get", json!({ "req": { "zoom": 1.0 } }))
            .expect("scene_get");
        assert_eq!(scene["doc"]["title"], "未命名文档");
    }
}
