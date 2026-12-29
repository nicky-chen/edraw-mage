//! 内置 MCP（Model Context Protocol）服务：JSON-RPC 2.0 的 `initialize` / `tools/list` / `tools/call`。
//!
//! 工具直接调现成的命令处理函数（与桌面 IPC、联调桥同一套逻辑），只暴露常用的只读与落图能力：
//! 新建 / 列出文档、插入 Mermaid 与大纲、切页、读场景、导出 SVG。
//! 联调桥在 `/mcp` 上直接挂这份路由；桌面端在「选项」里打开「外部 agent（MCP）」后另起一个
//! 只挂 `/mcp` 的本机监听（带随机访问令牌）。

use std::sync::{Arc, OnceLock};

use axum::{
    body::Bytes,
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::commands;
use crate::commands::mermaid::MermaidInsertRequest;
use crate::commands::outline::OutlineInsertRequest;
use crate::engine::dto::{ExportSvgRequest, NewDocRequest, PageAction, PageRequest, SceneRequest};
use crate::engine::geom::Point;
use crate::error::{AppError, AppResult};
use crate::store::{EngineState, SharedState};

/// 桌面端带令牌的独立 MCP 监听端口。
pub const DEFAULT_MCP_PORT: u16 = 21681;

/// 桌面壳实现这个开关：打开 / 关闭、换令牌时由它起停只挂 `/mcp` 的监听。
pub trait DesktopSwitch: Send + Sync {
    fn apply(&self, enabled: bool, token: Option<String>);
}

static DESKTOP: OnceLock<Box<dyn DesktopSwitch>> = OnceLock::new();

/// 桌面启动时装好起停器（只装一次）。
pub fn install_desktop(switch: Box<dyn DesktopSwitch>) {
    let _ = DESKTOP.set(switch);
}

/// 设置改动后通知桌面壳（未安装时什么都不做，单测与联调桥不受影响）。
pub fn sync_desktop(enabled: bool, token: Option<String>) {
    if let Some(switch) = DESKTOP.get() {
        switch.apply(enabled, token);
    }
}

fn reply(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message.into() } })
}

/// JSON-RPC 响应文本；通知（没有 id）返回 `None`（HTTP 202 空体）。
pub fn dispatch_body(state: &mut EngineState, body: &str) -> Option<String> {
    let request: Value = match serde_json::from_str(body) {
        Ok(value) => value,
        Err(_) => {
            return Some(error(Value::Null, -32700, "Parse error").to_string());
        }
    };
    dispatch_value(state, &request).map(|value| value.to_string())
}

/// 这个服务认的协议版本（只答 JSON，不开 SSE 流）；客户端要一个更新的，就回我们认得的最新那个。
const SUPPORTED_VERSIONS: [&str; 3] = ["2024-11-05", "2025-03-26", "2025-06-18"];

/// 处理一条 JSON-RPC 请求。批量的数组不认（按协议回 `Invalid Request`，id 为 null）。
pub fn dispatch_value(state: &mut EngineState, request: &Value) -> Option<Value> {
    if !request.is_object() {
        return Some(error(Value::Null, -32600, "Invalid Request"));
    }
    let id = request.get("id").cloned();
    let jsonrpc = request.get("jsonrpc").and_then(Value::as_str);
    let method = request.get("method").and_then(Value::as_str);
    let Some(id) = id else {
        // 通知不需要应答（初始化完成、进度通知等）
        return None;
    };
    if jsonrpc != Some("2.0") {
        return Some(error(id, -32600, "Invalid Request"));
    }
    let Some(method) = method else {
        return Some(error(id, -32600, "Invalid Request"));
    };
    let params = request.get("params").cloned().unwrap_or(Value::Null);
    match method {
        "initialize" => {
            let version = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .filter(|version| SUPPORTED_VERSIONS.contains(version))
                .unwrap_or(SUPPORTED_VERSIONS[SUPPORTED_VERSIONS.len() - 1]);
            Some(reply(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "edraw-mage", "version": env!("CARGO_PKG_VERSION") }
                }),
            ))
        }
        "ping" => Some(reply(id, json!({}))),
        "tools/list" => Some(reply(id, tools_catalog())),
        "tools/call" => Some(call_tool(state, id, &params)),
        _ => Some(error(id, -32601, format!("Method not found: {method}"))),
    }
}

fn tools_catalog() -> Value {
    let at = || {
        json!({
            "type": "object",
            "properties": { "x": { "type": "number" }, "y": { "type": "number" } },
            "required": ["x", "y"]
        })
    };
    json!({
        "tools": [
            {
                "name": "doc_new",
                "description": "Create a new blank document and make it the current document.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "title": { "type": "string" } }
                }
            },
            {
                "name": "doc_list",
                "description": "List documents in the local library, opened ones first.",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "mermaid_insert",
                "description": "Insert a Mermaid diagram into the current page in one undo step. Supports flowchart/graph, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram and mindmap.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "code": { "type": "string" },
                        "at": at()
                    },
                    "required": ["code"]
                }
            },
            {
                "name": "outline_insert",
                "description": "Insert a mind map from indented outline text into the current page in one undo step.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "text": { "type": "string" },
                        "root": { "type": "string" },
                        "at": at()
                    },
                    "required": ["text"]
                }
            },
            {
                "name": "page_switch",
                "description": "Switch the current document to a page by 0-based index.",
                "inputSchema": {
                    "type": "object",
                    "properties": { "index": { "type": "integer", "minimum": 0 } },
                    "required": ["index"]
                }
            },
            {
                "name": "scene_get",
                "description": "Read the current page scene (rendered items, selection, page info) as JSON.",
                "inputSchema": { "type": "object", "properties": {} }
            },
            {
                "name": "export_svg",
                "description": "Export a page of the current document as standalone SVG text (or the current selection if selection is given).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "page": { "type": "integer", "minimum": 0 },
                        "selection": { "type": "array", "items": { "type": "string" } }
                    }
                }
            }
        ]
    })
}

fn call_tool(state: &mut EngineState, id: Value, params: &Value) -> Value {
    let Some(name) = params.get("name").and_then(Value::as_str) else {
        return error(id, -32602, "Invalid params: missing tool name");
    };
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if !args.is_object() {
        return error(id, -32602, "Invalid params: arguments must be an object");
    }
    let known = [
        "doc_new",
        "doc_list",
        "mermaid_insert",
        "outline_insert",
        "page_switch",
        "scene_get",
        "export_svg",
    ];
    if !known.contains(&name) {
        return error(id, -32602, format!("Unknown tool: {name}"));
    }
    let result = run_tool(state, name, args);
    let (text, failed) = match result {
        Ok(text) => (text, false),
        Err(err) => (err.to_string(), true),
    };
    reply(
        id,
        json!({
            "content": [{ "type": "text", "text": text }],
            "isError": failed
        }),
    )
}

fn scene_brief(scene: &crate::engine::dto::SceneDto) -> Value {
    json!({
        "doc": scene.doc,
        "page": {
            "id": scene.page.id,
            "name": scene.page.name,
            "index": scene.page.index,
            "width": scene.page.width,
            "height": scene.page.height,
            "collapsed_groups": scene.page.collapsed_groups,
            "steps": scene.page.steps
        },
        "item_count": scene.items.len(),
        "selection": scene.selection.as_ref().map(|s| s.ids.clone()).unwrap_or_default()
    })
}

#[derive(Deserialize, Default)]
struct NewDocArgs {
    title: Option<String>,
}

#[derive(Deserialize)]
struct MermaidInsertArgs {
    code: String,
    at: Option<At>,
}

#[derive(Deserialize)]
struct OutlineInsertArgs {
    text: String,
    root: Option<String>,
    at: Option<At>,
}

#[derive(Deserialize)]
struct At {
    x: f64,
    y: f64,
}

impl At {
    fn point(&self) -> Point {
        Point::new(self.x, self.y)
    }
}

#[derive(Deserialize)]
struct PageSwitchArgs {
    index: u32,
}

#[derive(Deserialize, Default)]
struct ExportSvgArgs {
    page: Option<u32>,
    selection: Option<Vec<String>>,
}

fn parse_args<T: for<'de> Deserialize<'de>>(args: Value) -> AppResult<T> {
    serde_json::from_value(args)
        .map_err(|err| AppError::InvalidInput(format!("参数格式不正确: {err}")))
}

fn run_tool(state: &mut EngineState, name: &str, args: Value) -> AppResult<String> {
    match name {
        "doc_new" => {
            let args: NewDocArgs = parse_args(args)?;
            let scene = commands::doc::handle_doc_new(
                state,
                NewDocRequest {
                    template: None,
                    title: args.title,
                },
            )?;
            Ok(scene_brief(&scene).to_string())
        }
        "doc_list" => {
            let docs = commands::doc::handle_doc_list(state)?;
            Ok(serde_json::to_string(&docs)?)
        }
        "mermaid_insert" => {
            let args: MermaidInsertArgs = parse_args(args)?;
            let scene = commands::mermaid::handle_mermaid_insert(
                state,
                MermaidInsertRequest {
                    code: args.code,
                    at: args.at.map(|at| at.point()),
                    zoom: 1.0,
                    replace: None,
                },
            )?;
            Ok(scene_brief(&scene).to_string())
        }
        "outline_insert" => {
            let args: OutlineInsertArgs = parse_args(args)?;
            let scene = commands::outline::handle_outline_insert(
                state,
                OutlineInsertRequest {
                    text: args.text,
                    root: args.root,
                    replace: None,
                    zoom: 1.0,
                    at: args.at.map(|at| at.point()),
                },
            )?;
            Ok(scene_brief(&scene).to_string())
        }
        "page_switch" => {
            let args: PageSwitchArgs = parse_args(args)?;
            let scene = commands::arrange::handle_page(
                state,
                PageRequest {
                    action: PageAction::Switch { index: args.index },
                    zoom: 1.0,
                },
            )?;
            Ok(scene_brief(&scene).to_string())
        }
        "scene_get" => {
            let scene = commands::doc::handle_scene_get(state, SceneRequest { zoom: 1.0 })?;
            Ok(serde_json::to_string(&scene)?)
        }
        "export_svg" => {
            let args: ExportSvgArgs = parse_args(args)?;
            let bytes = commands::export::handle_export_svg(
                state,
                ExportSvgRequest {
                    transparent: false,
                    page: args.page,
                    thumbnail: None,
                    selection: args.selection,
                    omit_background: None,
                    crop: None,
                    grid: None,
                    paginate: None,
                    embed_source: None,
                },
            )?;
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        }
        _ => Err(AppError::NotFound(format!("未知工具：{name}"))),
    }
}

type Dispatch = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

struct McpRoute {
    dispatch: Dispatch,
    token: Option<String>,
}

fn authorized(headers: &HeaderMap, token: &str) -> bool {
    let bearer = format!("Bearer {token}");
    headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.trim() == bearer)
        || headers
            .get("x-mcp-token")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.trim() == token)
}

async fn handle_mcp(
    State(route): State<Arc<McpRoute>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Some(token) = &route.token {
        if !authorized(&headers, token) {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "unauthorized" })),
            )
                .into_response();
        }
    }
    let raw = String::from_utf8_lossy(&body).into_owned();
    let dispatch = route.dispatch.clone();
    let result = tokio::task::spawn_blocking(move || dispatch(&raw)).await;
    match result {
        Ok(Some(text)) => ([(header::CONTENT_TYPE, "application/json")], text).into_response(),
        Ok(None) => StatusCode::ACCEPTED.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn not_found() -> impl IntoResponse {
    (StatusCode::NOT_FOUND, "Not Found")
}

/// 只挂 `POST /mcp`（其余路径一律 404；`GET /mcp` 是「本服务不开 SSE 流」的 405）；`token` 给了就要求
/// 请求头带 `Authorization: Bearer <token>` 或 `X-MCP-Token`。
pub fn router<F>(dispatch: F, token: Option<String>) -> Router
where
    F: Fn(&str) -> Option<String> + Send + Sync + 'static,
{
    Router::new()
        .route(
            "/mcp",
            post(handle_mcp).get(|| async { StatusCode::METHOD_NOT_ALLOWED }),
        )
        .fallback(not_found)
        .with_state(Arc::new(McpRoute {
            dispatch: Arc::new(dispatch),
            token,
        }))
}

/// 绑定 MCP 端口，最多等两秒：换令牌 / 关了马上又开时，旧监听收到停机信号后要一小会儿才放开端口。
/// 等的过程中收到了停机信号（`shutdown`）就不再试，返回 `None`。
pub async fn bind_with_retry(
    port: u16,
    shutdown: &mut tokio::sync::oneshot::Receiver<()>,
) -> Option<tokio::net::TcpListener> {
    for attempt in 0..20 {
        tokio::select! {
            _ = &mut *shutdown => return None,
            result = tokio::net::TcpListener::bind(("127.0.0.1", port)) => {
                match result {
                    Ok(listener) => return Some(listener),
                    Err(_) if attempt < 19 => {
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    }
                    Err(err) => {
                        eprintln!("端口 {port} 绑不上：{err}");
                        return None;
                    }
                }
            }
        }
    }
    None
}

/// 联调桥 `/mcp` 处理函数（无令牌，与 `/ipc` 同一套共享状态）。
pub async fn bridge_mcp(State(state): State<SharedState>, body: Bytes) -> Response {
    let raw = String::from_utf8_lossy(&body).into_owned();
    let result = tokio::task::spawn_blocking(move || {
        let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
        Ok::<_, AppError>(dispatch_body(&mut guard, &raw))
    })
    .await;
    match result {
        Ok(Ok(Some(text))) => ([(header::CONTENT_TYPE, "application/json")], text).into_response(),
        Ok(Ok(None)) => StatusCode::ACCEPTED.into_response(),
        Ok(Err(err)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use std::sync::{Arc, Mutex};

    fn state() -> EngineState {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        state
    }

    fn call(state: &mut EngineState, value: Value) -> Value {
        dispatch_value(state, &value).expect("有应答")
    }

    #[test]
    fn initialize_and_tools_list_describe_the_curated_tools() {
        let mut state = state();
        let init = call(
            &mut state,
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}),
        );
        assert_eq!(init["result"]["protocolVersion"], "2024-11-05");
        assert!(init["result"]["capabilities"]["tools"].is_object());
        assert_eq!(init["result"]["serverInfo"]["name"], "edraw-mage");
        let list = call(
            &mut state,
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
        );
        let names: Vec<&str> = list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        for expected in [
            "doc_new",
            "doc_list",
            "mermaid_insert",
            "outline_insert",
            "page_switch",
            "scene_get",
            "export_svg",
        ] {
            assert!(names.contains(&expected), "{names:?}");
        }
    }

    #[test]
    fn tools_call_edits_the_document_and_reports_errors_as_tool_results() {
        let mut state = state();
        let result = call(
            &mut state,
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"mermaid_insert","arguments":{"code":"flowchart TD\n  a[开始] --> b[结束]"}}}),
        );
        assert_eq!(result["result"]["isError"], false, "{result}");
        let report: Value =
            serde_json::from_str(result["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(report["item_count"], 3);
        let scene = call(
            &mut state,
            json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"scene_get","arguments":{}}}),
        );
        let full: Value =
            serde_json::from_str(scene["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert!(full["items"].as_array().unwrap().len() >= 3);
        // 导出 SVG：文本就是 SVG 原文
        let svg = call(
            &mut state,
            json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"export_svg","arguments":{"page":0}}}),
        );
        assert_eq!(svg["result"]["isError"], false);
        assert!(svg["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("<svg"));
        // 坏代码是工具错误（isError），不是协议错误，且不改文档
        let before = state.editor.as_ref().unwrap().doc.clone();
        let bad = call(
            &mut state,
            json!({"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"mermaid_insert","arguments":{"code":"flowchart TD\n  a -> b"}}}),
        );
        assert_eq!(bad["result"]["isError"], true);
        assert_eq!(state.editor.as_ref().unwrap().doc, before);
        // 未知工具是 JSON-RPC 错误；未知方法 -32601；逻辑错误没有 id 不回
        let unknown = call(
            &mut state,
            json!({"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"nope","arguments":{}}}),
        );
        assert_eq!(unknown["error"]["code"], -32602);
        assert_eq!(
            call(&mut state, json!({"jsonrpc":"2.0","id":8,"method":"nope"}))["error"]["code"],
            -32601
        );
        assert!(dispatch_value(
            &mut state,
            &json!({"jsonrpc":"2.0","method":"notifications/initialized"})
        )
        .is_none());
    }

    #[test]
    fn doc_list_and_outline_and_page_switch_work_through_tools() {
        let mut state = state();
        let outline = call(
            &mut state,
            json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"outline_insert","arguments":{"text":"项目\n  需求\n  设计"}}}),
        );
        assert_eq!(outline["result"]["isError"], false, "{outline}");
        let added = call(
            &mut state,
            json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"page_switch","arguments":{"index":1}}}),
        );
        assert_eq!(added["result"]["isError"], true, "没有第 1 页");
        // 新建第二份文档后能列出
        call(
            &mut state,
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"doc_new","arguments":{"title":"MCP 新文档"}}}),
        );
        let list = call(
            &mut state,
            json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"doc_list","arguments":{}}}),
        );
        assert!(list["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("MCP 新文档"));
    }

    async fn http(
        app: &Router,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Value,
    ) -> (StatusCode, String) {
        use tower::ServiceExt;
        let mut builder = axum::http::Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        let request = builder
            .header("content-type", "application/json")
            .body(axum::body::Body::from(body.to_string()))
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), 10 * 1024 * 1024)
            .await
            .unwrap();
        (status, String::from_utf8_lossy(&bytes).into_owned())
    }

    #[test]
    fn the_desktop_router_only_mounts_mcp_and_requires_the_token() {
        let shared = Arc::new(Mutex::new(state()));
        let app = router(
            move |raw| {
                let mut guard = shared.lock().unwrap();
                dispatch_body(&mut guard, raw)
            },
            Some("secret-token".to_string()),
        );
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let init = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}});
            let (status, body) =
                http(&app, "POST", "/mcp", Some("secret-token"), init.clone()).await;
            assert_eq!(status, StatusCode::OK, "{body}");
            assert!(body.contains("protocolVersion"));
            let (status, _) = http(&app, "POST", "/mcp", None, init.clone()).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED);
            let (status, _) = http(&app, "POST", "/mcp", Some("wrong"), init).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED);
            // 别的路径（包括 /ipc、静态页、/）一律 404
            for uri in ["/", "/index.html", "/ipc/doc_list"] {
                let (status, _) = http(
                    &app,
                    "POST",
                    uri,
                    Some("secret-token"),
                    json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
                )
                .await;
                assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
            }
        });
    }

    #[test]
    fn protocol_edge_cases_answer_the_way_json_rpc_expects() {
        let mut state = state();
        // 认得的版本原样回；更新 / 乱写的版本回我们认得的最新那个
        for (asked, answered) in [
            ("2024-11-05", "2024-11-05"),
            ("2025-06-18", "2025-06-18"),
            ("2099-01-01", "2025-06-18"),
        ] {
            let init = call(
                &mut state,
                json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":asked}}),
            );
            assert_eq!(init["result"]["protocolVersion"], answered);
        }
        // 不是对象（批量数组等）按协议回 Invalid Request、id 为 null；缺 jsonrpc / 缺 method 同样
        let batch = dispatch_value(
            &mut state,
            &json!([{"jsonrpc":"2.0","id":1,"method":"tools/list"}]),
        )
        .unwrap();
        assert_eq!(batch["error"]["code"], -32600);
        assert!(batch["id"].is_null());
        assert_eq!(
            call(&mut state, json!({"id":1,"method":"tools/list"}))["error"]["code"],
            -32600
        );
        assert_eq!(
            call(&mut state, json!({"jsonrpc":"2.0","id":1}))["error"]["code"],
            -32600
        );
        // 解析不了
        let parse_error = dispatch_body(&mut state, "{not json").unwrap();
        assert!(parse_error.contains("-32700"), "{parse_error}");
    }

    #[test]
    fn the_desktop_listener_waits_for_the_old_one_to_release_the_port() {
        // 端口先被占着，150ms 后放开：带重试的绑定要等得到
        let holder = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = holder.local_addr().unwrap().port();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(150));
            drop(holder);
        });
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (_tx, mut rx) = tokio::sync::oneshot::channel::<()>();
            let listener = bind_with_retry(port, &mut rx).await;
            assert!(listener.is_some(), "端口放开后应该绑得上");
        });
        // 一直被占着：等满两秒就放弃
        let holder = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = holder.local_addr().unwrap().port();
        rt.block_on(async {
            let (_tx, mut rx) = tokio::sync::oneshot::channel::<()>();
            let started = std::time::Instant::now();
            assert!(bind_with_retry(port, &mut rx).await.is_none());
            assert!(started.elapsed() >= std::time::Duration::from_millis(1900));
        });
        drop(holder);
        // 等的过程中要求停机：立刻停，不再试
        let holder = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = holder.local_addr().unwrap().port();
        rt.block_on(async {
            let (tx, mut rx) = tokio::sync::oneshot::channel::<()>();
            tx.send(()).unwrap();
            let started = std::time::Instant::now();
            assert!(bind_with_retry(port, &mut rx).await.is_none());
            assert!(started.elapsed() < std::time::Duration::from_millis(500));
        });
    }

    #[test]
    fn get_on_mcp_is_method_not_allowed() {
        let shared = Arc::new(Mutex::new(state()));
        let app = router(
            move |raw| {
                let mut guard = shared.lock().unwrap();
                dispatch_body(&mut guard, raw)
            },
            None,
        );
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (status, _) = http(&app, "GET", "/mcp", None, json!({})).await;
            assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
            let (status, _) = http(&app, "PUT", "/mcp", None, json!({})).await;
            assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
        });
    }
}
