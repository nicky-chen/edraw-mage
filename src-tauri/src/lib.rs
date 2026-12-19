//! edraw-mage 桌面端：装配 Tauri 应用，并提供浏览器联调桥入口。
//!
//! 引擎逻辑全在 `engine/`（纯 Rust，不依赖 tauri），持久化在 `database/`（本地 SQLite）。
//! 这里是装配层：打开数据库、托管引擎状态、把命令挂到 Tauri IPC；
//! 浏览器联调桥（`ipc_bridge`）复用同一批命令处理函数。

mod bindings_export;
mod commands;
mod database;
mod engine;
mod error;
mod ipc_bridge;
mod store;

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
        commands::doc::scene_get,
        commands::arrange::arrange,
        commands::arrange::clipboard,
        commands::arrange::connected_shape_insert,
        commands::arrange::connector_insert,
        commands::arrange::page,
        commands::arrange::selection_all,
        commands::edit::element_insert,
        commands::edit::selection_set,
        commands::edit::selection_pick,
        commands::edit::selection_marquee,
        commands::edit::element_delete,
        commands::edit::text_insert,
        commands::style::element_style_set,
        commands::style::text_commit,
        commands::style::text_style_set,
        commands::style::style_copy,
        commands::theme::theme_apply,
        commands::theme::theme_catalog,
        commands::theme::font_families,
        commands::symbols::symbol_catalog,
        commands::edit::gesture_begin,
        commands::edit::gesture_update,
        commands::edit::gesture_end,
        commands::edit::undo,
        commands::edit::redo,
    ])
}

/// 托管引擎状态。桌面版与测试都走这里：命令签名里的 `State<'_, SharedState>` 依赖的就是这次托管，
/// 换一条路径就可能出现「测试里能调、桌面里调不通」。
fn manage_engine<R: tauri::Runtime>(app: &impl tauri::Manager<R>, state: EngineState) {
    // 重复托管会被 Tauri 静默忽略；装配层只该调一次，重复即编程错误。
    assert!(app.manage(Mutex::new(state)), "引擎状态已被托管过");
}

/// 桌面版状态：库文件放在应用数据目录（`<应用数据目录>/edraw-mage.db`）。
fn desktop_state(app: &tauri::AppHandle) -> Result<EngineState, Box<dyn std::error::Error>> {
    let dir = app.path().app_data_dir()?;
    Ok(EngineState::new(Database::open(dir.join(DB_FILE_NAME))?))
}

/// 完整的桌面应用 builder：插件 + 引擎。
fn build_app() -> tauri::Builder<tauri::Wry> {
    register_engine(
        tauri::Builder::default()
            .plugin(tauri_plugin_log::Builder::new().build())
            .plugin(tauri_plugin_window_state::Builder::default().build()),
    )
}

pub fn run() {
    let app = build_app()
        .build(tauri::generate_context!())
        .expect("failed to build edraw-mage");
    // 先开库、再进事件循环：此刻窗口还没建，不可能有命令进来；开库失败在进事件循环前就能明确报错。
    let state = desktop_state(app.handle()).expect("failed to open database");
    manage_engine(&app, state);
    // `App::run` 不返回 Result：事件循环出错时由 Tauri 自己结束进程。
    app.run(|_, _| {});
}

/// 启动模式，由命令行参数决定。
#[derive(Debug, PartialEq, Eq)]
pub enum Launch {
    Desktop,
    /// 浏览器联调桥：`--webui [port] [--db <path>]`。
    /// 不带 `--db` 用内存库，每次启动都是干净现场（e2e 要的就是可重复）。
    Webui {
        addr: SocketAddr,
        db_path: Option<PathBuf>,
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
            };
        } else if arg == "--db" {
            // 只对联调桥有意义：桌面模式一律用应用数据目录。
            if let Launch::Webui { db_path, .. } = &mut launch {
                *db_path = args.next().map(|path| PathBuf::from(path.as_ref()));
            }
        }
    }
    launch
}

/// 浏览器联调桥入口（`edraw-mage --webui [port] [--db <path>]`）：不起窗口，只起 HTTP 服务。
/// 前端在普通浏览器里打开 `http://127.0.0.1:<port>`，经 `POST /ipc/:command` 驱动真实引擎。
pub fn run_webui(addr: SocketAddr, db_path: Option<PathBuf>) -> std::io::Result<()> {
    let state = match db_path {
        Some(path) => {
            let db = Database::open(&path).map_err(std::io::Error::other)?;
            println!("数据库: {}", path.display());
            EngineState::new(db)
        }
        None => EngineState::in_memory(),
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        println!("edraw-mage 联调桥已启动: http://{addr}");
        ipc_bridge::serve(
            Arc::new(Mutex::new(state)),
            ipc_bridge::dist_dir(),
            addr.port(),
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
        ipc::{CallbackFn, InvokeBody},
        test::{self, MockRuntime},
        webview::InvokeRequest,
        WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    };

    fn request(cmd: &str, body: Value) -> InvokeRequest {
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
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
        test::get_ipc_response(webview, request(cmd, body))
            .expect("ipc response")
            .deserialize::<Value>()
            .expect("deserialize")
    }

    #[test]
    fn every_command_is_reachable_through_tauri_ipc() {
        let (_app, webview) = app_with_webview();
        // 每个命令用各自的入参（形状见 engine::dto 的 TS 契约）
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
                "selection_pick",
                json!({ "req": { "x": 20.0, "y": 20.0, "zoom": 1.0, "additive": false } }),
            ),
            (
                "selection_marquee",
                json!({ "req": { "x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0, "contains": false, "zoom": 1.0 } }),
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
                "gesture_end",
                json!({ "req": { "x": 40.0, "y": 20.0, "zoom": 1.0, "shift": false } }),
            ),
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
            (
                "style_copy",
                json!({ "req": { "source": "", "targets": [], "zoom": 1.0 } }),
            ),
            (
                "theme_apply",
                json!({ "req": { "theme": "business", "zoom": 1.0 } }),
            ),
            ("theme_catalog", json!({})),
            ("font_families", json!({})),
            ("symbol_catalog", json!({})),
            // 草稿恢复在已有文档时被忽略（当前文档优先），只验证命令可达
            ("doc_restore", json!({})),
        ];
        for name in commands::COMMAND_NAMES {
            let mut body = bodies
                .iter()
                .find(|(registered, _)| registered == name)
                .unwrap_or_else(|| panic!("命令 {name} 没有测试入参"))
                .1
                .clone();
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
                "connected_shape_insert" | "text_commit" | "style_copy"
            ) {
                let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
                let items = scene["items"].as_array().expect("渲染项");
                let id = items.last().expect("元素")["id"].as_str().expect("元素 id");
                body["req"]["source"] = json!(id);
                body["req"]["id"] = json!(id);
            }
            let res = test::get_ipc_response(&webview, request(name, body));
            assert!(res.is_ok(), "命令 {name} 未注册或调用失败: {res:?}");
        }
        // 逆向：测试入参覆盖每个注册命令
        for (registered, _) in bodies {
            assert!(
                commands::COMMAND_NAMES.contains(registered),
                "入参表里的 {registered} 不在注册表中"
            );
        }
        let scene = invoke(&webview, "scene_get", json!({ "req": { "zoom": 1.0 } }));
        assert_eq!(scene["doc"]["title"], "桌面文档");
        assert_eq!(scene["page"]["width"], 842.0);
    }

    #[test]
    fn unregistered_command_is_rejected_by_ipc() {
        // 反向用例：证明上面那条「逐个命令调通」的断言不是空转。
        let (_app, webview) = app_with_webview();
        let res = test::get_ipc_response(&webview, request("no_such_command", json!({})));
        assert!(res.is_err(), "未注册的命令应当被拒绝");
    }

    #[test]
    fn command_errors_reach_the_frontend_as_code_and_message() {
        let (_app, webview) = app_with_webview();
        let err = test::get_ipc_response(
            &webview,
            request("scene_get", json!({ "req": { "zoom": 1.0 } })),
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
            Launch::Webui { addr, db_path } => (addr, db_path),
            Launch::Desktop => panic!("应进入联调桥模式: {args:?}"),
        };
        let default = "127.0.0.1:20178".parse().unwrap();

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
    fn bridge_state_is_independent_of_tauri() {
        // 联调桥不经过 Tauri：同一份处理函数在裸状态上也能跑通。
        let state: SharedState = Mutex::new(EngineState::in_memory());
        ipc_bridge::call(&state, "doc_new", json!({ "req": {} })).expect("doc_new");
        let scene = ipc_bridge::call(&state, "scene_get", json!({ "req": { "zoom": 1.0 } }))
            .expect("scene_get");
        assert_eq!(scene["doc"]["title"], "未命名文档");
    }
}
