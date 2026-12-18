//! edraw-mage 桌面端：装配 Tauri 应用，并提供浏览器联调桥入口。
//!
//! 引擎逻辑全在 `engine/`（纯 Rust，不依赖 tauri）。这里是装配层：托管引擎状态、
//! 把命令挂到 Tauri IPC；浏览器联调桥（`ipc_bridge`）复用同一批命令处理函数。

mod bindings_export;
mod commands;
mod engine;
mod error;
mod ipc_bridge;
mod store;

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
};

use store::EngineState;

/// 把引擎状态与命令表装到 builder 上。桌面运行与集成测试共用这一份注册表，
/// 所以测试里能调通的命令，就是前端实际能调通的命令。
///
/// 插件不在这里装：插件的 setup 会读写真实的应用数据目录，不该在 `cargo test` 里发生。
fn register_engine<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .manage(Mutex::new(EngineState::default()))
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::doc::doc_new,
            commands::doc::scene_get
        ])
}

/// 完整的桌面应用 builder：插件 + 引擎。
fn build_app() -> tauri::Builder<tauri::Wry> {
    register_engine(
        tauri::Builder::default()
            .plugin(tauri_plugin_log::Builder::new().build())
            .plugin(tauri_plugin_window_state::Builder::default().build())
            .plugin(tauri_plugin_store::Builder::default().build()),
    )
}

pub fn run() {
    build_app()
        .run(tauri::generate_context!())
        .expect("failed to run edraw-mage");
}

/// 从启动参数里找 `--webui [端口]`。没有该参数返回 `None`（走桌面模式）。
pub fn webui_addr_from_args<I, S>(args: I) -> Option<SocketAddr>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let arg = arg.as_ref();
        if arg != "--webui" {
            continue;
        }
        // 端口可省略；紧跟着的不是数字就按默认端口算。
        let port = match args.next() {
            Some(next) => next
                .as_ref()
                .parse::<u16>()
                .unwrap_or(ipc_bridge::DEFAULT_WEBUI_PORT),
            None => ipc_bridge::DEFAULT_WEBUI_PORT,
        };
        return Some(SocketAddr::from(([127, 0, 0, 1], port)));
    }
    None
}

/// 浏览器联调桥入口（`edraw-mage --webui [port]`）：不起窗口，只起 HTTP 服务。
/// 前端在普通浏览器里打开 `http://127.0.0.1:<port>`，经 `POST /ipc/:command` 驱动真实引擎。
pub fn run_webui(addr: SocketAddr) -> std::io::Result<()> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    let state = Arc::new(Mutex::new(EngineState::default()));
    runtime.block_on(async {
        println!("edraw-mage 联调桥已启动: http://{addr}");
        ipc_bridge::serve(state, ipc_bridge::dist_dir(), addr.port()).await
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
        Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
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
    fn app_with_webview() -> (tauri::App<MockRuntime>, WebviewWindow<MockRuntime>) {
        let app = register_engine(test::mock_builder())
            .build(test::mock_context(test::noop_assets()))
            .expect("build app");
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
        // 同一份入参发给所有命令：用不到参数的命令会忽略它。
        let body = json!({ "req": { "template": "blank", "title": "桌面文档" } });
        for name in commands::COMMAND_NAMES {
            let res = test::get_ipc_response(&webview, request(name, body.clone()));
            assert!(res.is_ok(), "命令 {name} 未注册或调用失败: {res:?}");
        }
        let scene = invoke(&webview, "scene_get", json!({}));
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
        let err = test::get_ipc_response(&webview, request("scene_get", json!({})))
            .expect_err("no document yet");
        assert_eq!(err["code"], "not_found");
        assert!(err["message"].as_str().unwrap().contains("尚未打开文档"));
    }

    #[test]
    fn engine_state_is_managed_for_command_handlers() {
        let app = register_engine(test::mock_builder())
            .build(test::mock_context(test::noop_assets()))
            .expect("build app");
        // 命令签名里的 `State<'_, SharedState>` 依赖这里托管的状态；类型不对会在调用时 panic。
        let _state: tauri::State<'_, SharedState> = app.state();
    }

    #[test]
    fn webui_flag_selects_bridge_mode() {
        let addr = |args: &[&str]| webui_addr_from_args(args.iter().copied());
        assert_eq!(addr(&["--webui"]), Some("127.0.0.1:20168".parse().unwrap()));
        assert_eq!(
            addr(&["--webui", "24680"]),
            Some("127.0.0.1:24680".parse().unwrap())
        );
        assert_eq!(
            addr(&["--webui", "--other"]),
            Some("127.0.0.1:20168".parse().unwrap())
        );
        assert_eq!(addr(&[]), None, "没有 --webui 就走桌面模式");
        assert_eq!(addr(&["--webui-extra"]), None);
    }

    #[test]
    fn bridge_state_is_independent_of_tauri() {
        // 联调桥不经过 Tauri：同一份处理函数在裸状态上也能跑通。
        let state: SharedState = Mutex::new(EngineState::default());
        ipc_bridge::call(&state, "doc_new", json!({ "req": {} })).expect("doc_new");
        let scene = ipc_bridge::call(&state, "scene_get", json!({})).expect("scene_get");
        assert_eq!(scene["doc"]["title"], "未命名文档");
    }
}
