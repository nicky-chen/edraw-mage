//! Tauri 命令：对引擎处理函数的薄封装。命令本身只做两件事——取状态锁、调处理函数；
//! 任何业务逻辑都写在 `handle_*` 里，让浏览器联调桥（`ipc_bridge`）能复用同一份实现。

pub mod doc;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::AppResult;

/// 全部 Tauri 命令名（不含路径前缀），只给测试做交叉核对用：
/// `ipc_bridge` 的测试断言每个命令都有同名路由；`lib.rs` 的集成测试按真实注册表
/// 把每个命令经 IPC 调一遍。
///
/// 新增命令时三处一起改：这里、`lib.rs` 的 `generate_handler!`、`ipc_bridge::routes`。
#[cfg(test)]
pub(crate) const COMMAND_NAMES: &[&str] = &["app_info", "doc_new", "scene_get"];

/// `app_info` 返回：客户端版本与平台。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/AppInfo.ts")]
pub(crate) struct AppInfo {
    pub version: &'static str,
    pub os: &'static str,
    pub arch: &'static str,
}

#[tauri::command]
pub(crate) fn app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

/// 供联调桥调用的 `app_info` 处理函数（与 Tauri 命令同源）。
pub(crate) fn handle_app_info() -> AppResult<AppInfo> {
    Ok(app_info())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_reports_version_and_platform() {
        let info = app_info();
        assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
        assert!(!info.os.is_empty());
        assert!(!info.arch.is_empty());
    }
}
