//! 应用内更新：清单与安装包都从 GitHub Release 取（地址在 `tauri.conf.json` 的 `plugins.updater`）。
//!
//! 这里是更新状态机：检查 → 后台下载 → 就绪 → 安装并重启，状态快照与下载进度经事件推给前端。
//! 它与引擎无关，但必须拿 `AppHandle`（向更新器要清单、装完重启），所以不放进 `commands/`——
//! 那里的处理函数只依赖引擎状态、联调桥照着同一条路走；浏览器联调桥里的页面不提供应用内更新。
//!
//! 前端只经三个命令读状态 / 触发检查 / 安装：状态变化监听 `updater://state`（载荷是完整快照，
//! 与 `updater_get_state` 的返回同形），下载进度监听 `updater://progress`，安装失败监听
//! `updater://install-failed`。

use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use ts_rs::TS;

/// 状态快照事件，载荷为 [`UpdaterSnapshot`]。
pub const STATE_EVENT: &str = "updater://state";
/// 下载进度事件，载荷为 [`UpdaterProgress`]。
pub const PROGRESS_EVENT: &str = "updater://progress";
/// 安装失败事件，载荷为 [`InstallFailed`]。`updater_install` 立刻返回、安装在后台跑，
/// 失败只能靠事件告诉前端。
pub const INSTALL_FAILED_EVENT: &str = "updater://install-failed";
/// 启动后等一会儿再检查：别和首屏渲染抢网络。
const STARTUP_DELAY: Duration = Duration::from_secs(5);
/// 两次后台检查的间隔。
const CHECK_INTERVAL: Duration = Duration::from_secs(30 * 60);
/// 读清单的超时；下载本身不限时（慢网络也要能下完）。
const CHECK_TIMEOUT: Duration = Duration::from_secs(15);
/// 「已下载待安装」的记录文件，放在应用数据目录。
const RECORD_FILE: &str = "updater.json";

/// 更新状态机状态。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/UpdaterState.ts")]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum UpdaterState {
    /// 不可用：开发构建、桌面冒烟，或服务还没托管起来。
    Disabled,
    /// 空闲，还没检查过。
    Idle,
    Checking,
    /// 正在下载更新；`percent` 在服务器给了总长度时才有。
    Downloading {
        version: String,
        notes: Option<String>,
        percent: Option<u8>,
    },
    /// 已下载就绪，等用户点安装。
    Ready {
        version: String,
        notes: Option<String>,
    },
    UpToDate,
    /// 正在安装：Windows 上安装器会接管退出，macOS / Linux 装完由这里重启进程。
    Installing {
        version: String,
    },
    Error {
        message: String,
    },
}

/// 前端拿到的完整快照：状态字段平铺在 `status` 旁边。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/UpdaterSnapshot.ts")]
#[serde(rename_all = "camelCase")]
pub struct UpdaterSnapshot {
    pub enabled: bool,
    pub current_version: String,
    #[serde(flatten)]
    pub state: UpdaterState,
}

impl UpdaterSnapshot {
    /// 服务没托管起来时回给前端的快照：功能不可用，但版本号照给。
    pub fn disabled(current_version: impl Into<String>) -> Self {
        Self {
            enabled: false,
            current_version: current_version.into(),
            state: UpdaterState::Disabled,
        }
    }
}

/// 下载进度事件载荷。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/UpdaterProgress.ts")]
#[serde(rename_all = "camelCase")]
pub struct UpdaterProgress {
    pub version: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
}

/// 安装失败事件载荷。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/InstallFailed.ts")]
#[serde(rename_all = "camelCase")]
pub struct InstallFailed {
    pub version: String,
    pub message: String,
}

/// 「已下载待安装」的记录：重启后进程里的更新包没了，但界面还该知道有新版本等着装。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct ReadyRecord {
    version: String,
    #[serde(default)]
    notes: Option<String>,
}

/// 已下载的更新包与它的版本号：安装时清单没变就不再下一遍。
#[derive(Clone)]
struct Downloaded {
    version: String,
    bytes: Vec<u8>,
}

/// 更新服务：状态机 + 记录 + 后台检查。
#[derive(Clone)]
pub struct UpdaterService {
    app: AppHandle,
    enabled: bool,
    current_version: String,
    state: Arc<Mutex<UpdaterState>>,
    /// 有检查在途时再来一次 check 直接合并，不重复下载。
    checking: Arc<AtomicBool>,
    payload: Arc<Mutex<Option<Downloaded>>>,
}

impl UpdaterService {
    fn new(app: AppHandle) -> Self {
        let enabled = updater_enabled();
        let current_version = app.package_info().version.to_string();
        let state = if enabled {
            UpdaterState::Idle
        } else {
            UpdaterState::Disabled
        };
        Self {
            app,
            enabled,
            current_version,
            state: Arc::new(Mutex::new(state)),
            checking: Arc::new(AtomicBool::new(false)),
            payload: Arc::new(Mutex::new(None)),
        }
    }

    pub fn snapshot(&self) -> UpdaterSnapshot {
        let state = self
            .state
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or(UpdaterState::Disabled);
        UpdaterSnapshot {
            enabled: self.enabled,
            current_version: self.current_version.clone(),
            state,
        }
    }

    /// 状态迁移：记下新状态，并把完整快照广播给前端。
    fn transition(&self, next: UpdaterState) {
        if let Ok(mut guard) = self.state.lock() {
            *guard = next;
        }
        let _ = self.app.emit(STATE_EVENT, self.snapshot());
    }

    fn record_path(&self) -> Option<PathBuf> {
        self.app
            .path()
            .app_data_dir()
            .ok()
            .map(|dir| dir.join(RECORD_FILE))
    }

    /// 装配层调一次：恢复上次「已就绪」的记录，起后台检查。
    pub fn start(&self) {
        if !self.enabled {
            return;
        }
        let record = self.record_path().and_then(|path| read_record(&path));
        match record {
            // 记录的版本仍比当前新：界面照旧显示「有新版本待安装」（安装时会重新下载）
            Some(record) if is_newer_version(&record.version, &self.current_version) => {
                self.transition(UpdaterState::Ready {
                    version: record.version,
                    notes: record.notes,
                });
            }
            // 不比当前新：用户已经手动装过更新的包，别再提示「更新」到旧版本
            Some(_) => {
                self.clear_record();
                self.transition(UpdaterState::Idle);
            }
            None => {}
        }
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(STARTUP_DELAY).await;
            service.background_check().await;
            loop {
                tokio::time::sleep(CHECK_INTERVAL).await;
                service.background_check().await;
            }
        });
    }

    async fn background_check(&self) {
        if let Err(message) = self.check().await {
            log::warn!("[updater] 后台检查失败: {message}");
        }
    }

    /// 检查更新，有新版本就顺手下载。返回 `true` 表示已进入「就绪」。
    /// 已就绪或正在安装时直接返回，不打扰等着安装的用户。
    pub async fn check(&self) -> Result<bool, String> {
        if !self.enabled {
            return Ok(false);
        }
        if matches!(
            self.snapshot().state,
            UpdaterState::Ready { .. } | UpdaterState::Installing { .. }
        ) {
            return Ok(true);
        }
        if self.checking.swap(true, Ordering::SeqCst) {
            return Ok(true);
        }
        let result = self.do_check().await;
        self.checking.store(false, Ordering::SeqCst);
        result
    }

    async fn do_check(&self) -> Result<bool, String> {
        self.transition(UpdaterState::Checking);
        let update = match self.look_up().await {
            Ok(update) => update,
            Err(message) => {
                self.transition(UpdaterState::Error {
                    message: message.clone(),
                });
                return Err(message);
            }
        };
        let Some(update) = update else {
            self.clear_record();
            self.transition(UpdaterState::UpToDate);
            return Ok(false);
        };
        let version = update.version.clone();
        let notes = update.body.clone();
        // 双保险：清单里的版本不比当前新（残留的旧清单）就按已是最新处理，绝不提示「降级更新」
        if !is_newer_version(&version, &self.current_version) {
            self.clear_record();
            self.transition(UpdaterState::UpToDate);
            return Ok(false);
        }
        self.transition(UpdaterState::Downloading {
            version: version.clone(),
            notes: notes.clone(),
            percent: None,
        });
        match self.fetch(&update).await {
            Ok(bytes) => {
                if let Ok(mut payload) = self.payload.lock() {
                    *payload = Some(Downloaded {
                        version: version.clone(),
                        bytes,
                    });
                }
                if let Some(path) = self.record_path() {
                    let _ = write_record(
                        &path,
                        Some(&ReadyRecord {
                            version: version.clone(),
                            notes: notes.clone(),
                        }),
                    );
                }
                self.transition(UpdaterState::Ready { version, notes });
                Ok(true)
            }
            Err(message) => {
                self.transition(UpdaterState::Error {
                    message: message.clone(),
                });
                Err(message)
            }
        }
    }

    fn clear_record(&self) {
        self.clear_payload();
        if let Some(path) = self.record_path() {
            let _ = write_record(&path, None);
        }
    }

    fn clear_payload(&self) {
        if let Ok(mut payload) = self.payload.lock() {
            *payload = None;
        }
    }

    /// 向更新器要清单：`None` 表示已是最新。
    async fn look_up(&self) -> Result<Option<Update>, String> {
        self.app
            .updater_builder()
            .timeout(CHECK_TIMEOUT)
            .build()
            .map_err(|err| format!("初始化更新器失败: {err}"))?
            .check()
            .await
            .map_err(|err| err.to_string())
    }

    /// 下载更新包，边下边广播进度。
    async fn fetch(&self, update: &Update) -> Result<Vec<u8>, String> {
        let app = self.app.clone();
        let version = update.version.clone();
        let mut downloaded: u64 = 0;
        update
            .download(
                move |chunk, total| {
                    downloaded = downloaded.saturating_add(chunk as u64);
                    let _ = app.emit(
                        PROGRESS_EVENT,
                        UpdaterProgress {
                            version: version.clone(),
                            downloaded,
                            total,
                            percent: total.map(|total| compute_percent(downloaded, total)),
                        },
                    );
                },
                || {},
            )
            .await
            .map_err(|err| format!("下载更新失败: {err}"))
    }

    /// 安装已就绪的更新。只在「就绪」态可用；失败时退回「就绪」并广播 `updater://install-failed`，
    /// 已下载的包留着，重试不用再下。
    pub async fn install(&self) -> Result<(), String> {
        if !self.enabled {
            return Err("更新功能未启用".to_string());
        }
        let (version, notes) = match self.snapshot().state {
            UpdaterState::Ready { version, notes } => (version, notes),
            other => return Err(format!("更新尚未就绪，无法安装（当前状态: {other:?}）")),
        };
        self.transition(UpdaterState::Installing {
            version: version.clone(),
        });
        if let Err(message) = self.perform_install().await {
            log::error!("[updater] 安装失败: {message}");
            let _ = self.app.emit(
                INSTALL_FAILED_EVENT,
                InstallFailed {
                    version: version.clone(),
                    message: message.clone(),
                },
            );
            self.transition(UpdaterState::Ready { version, notes });
            return Err(message);
        }
        Ok(())
    }

    /// 安装前再对一次清单：清单里还是这个版本就复用已下载的包，期间又发了新版就装新的。
    async fn perform_install(&self) -> Result<(), String> {
        let update = self
            .look_up()
            .await?
            .ok_or_else(|| "服务器上已经没有可用的更新".to_string())?;
        let cached = self
            .payload
            .lock()
            .ok()
            .and_then(|payload| payload.clone())
            .filter(|downloaded| downloaded.version == update.version)
            .map(|downloaded| downloaded.bytes);
        let bytes = match cached {
            Some(bytes) => bytes,
            None => self.fetch(&update).await?,
        };
        self.clear_record();
        #[cfg(target_os = "windows")]
        {
            // 安装器会接管退出（install 内部 exit）：文档每次修改都已落库，这里没有别的要收尾
            update
                .install(bytes)
                .map_err(|err| format!("安装更新失败: {err}"))
        }
        #[cfg(not(target_os = "windows"))]
        {
            update
                .install(bytes)
                .map_err(|err| format!("安装更新失败: {err}"))?;
            self.app.restart();
        }
    }
}

/// 开发构建与桌面冒烟不去碰 GitHub：本机跑的不是要发给用户的包，清单里的版本号对它没有意义。
fn updater_enabled() -> bool {
    !cfg!(debug_assertions) && std::env::var_os("EDRAW_DESKTOP_SMOKE").is_none()
}

/// 装配层调用：托管服务、恢复上次「已就绪」的记录，并起后台检查。
pub fn init(app: AppHandle) {
    let service = UpdaterService::new(app.clone());
    app.manage(service.clone());
    service.start();
}

fn read_record(path: &Path) -> Option<ReadyRecord> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// 写「已就绪」记录；`None` 表示删掉。
fn write_record(path: &Path, record: Option<&ReadyRecord>) -> std::io::Result<()> {
    let Some(record) = record else {
        return match std::fs::remove_file(path) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other,
        };
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, serde_json::to_vec(record).expect("记录序列化"))
}

/// 下载进度百分比（0–100）；总长度未知或为 0 时给 0。
pub(crate) fn compute_percent(downloaded: u64, total: u64) -> u8 {
    if total == 0 {
        return 0;
    }
    (downloaded.saturating_mul(100) / total).min(100) as u8
}

/// `candidate` 是否严格新于 `current`（点分数字比较）。用来拦住「降级更新」：记录里的待安装
/// 版本在用户手动装过更新的包之后就不该再恢复成就绪。解析不了的按字符串不相等算。
pub(crate) fn is_newer_version(candidate: &str, current: &str) -> bool {
    let parse = |text: &str| -> Option<Vec<u64>> {
        text.trim_start_matches('v')
            .split('.')
            .map(|part| part.parse::<u64>().ok())
            .collect()
    };
    match (parse(candidate), parse(current)) {
        (Some(candidate), Some(current)) => {
            let len = candidate.len().max(current.len());
            for i in 0..len {
                let a = candidate.get(i).copied().unwrap_or(0);
                let b = current.get(i).copied().unwrap_or(0);
                if a != b {
                    return a > b;
                }
            }
            false
        }
        _ => candidate != current,
    }
}

/// 当前状态快照；服务还没托管起来时回「不可用」的快照而不是报错。
/// 命令表是按运行时泛型注册的（测试用 mock 运行时），所以这里也带上 `R`。
#[tauri::command]
pub(crate) async fn updater_get_state<R: tauri::Runtime>(
    app: AppHandle<R>,
) -> Result<UpdaterSnapshot, String> {
    Ok(match app.try_state::<UpdaterService>() {
        Some(service) => service.snapshot(),
        None => UpdaterSnapshot::disabled(app.package_info().version.to_string()),
    })
}

/// 检查更新（有新版本就后台下载，状态经事件推送）。可重复调用，并发会合并。
#[tauri::command]
pub(crate) async fn updater_check<R: tauri::Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if let Some(service) = app.try_state::<UpdaterService>() {
        service.check().await?;
    }
    Ok(())
}

/// 安装已就绪的更新并重启。立刻返回：安装最后会重启进程，命令永远等不到返回，前端据
/// `installing` 状态显示「正在重启」；失败靠 `updater://install-failed` 通知。
#[tauri::command]
pub(crate) async fn updater_install<R: tauri::Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if let Some(service) = app.try_state::<UpdaterService>() {
        let service = service.inner().clone();
        tauri::async_runtime::spawn(async move {
            if let Err(err) = service.install().await {
                log::error!("[updater] 安装失败: {err}");
            }
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_is_camel_case_with_flattened_kebab_status() {
        let snapshot = UpdaterSnapshot {
            enabled: true,
            current_version: "0.1.0".into(),
            state: UpdaterState::Downloading {
                version: "0.2.0".into(),
                notes: None,
                percent: Some(40),
            },
        };
        assert_eq!(
            serde_json::to_value(&snapshot).expect("序列化"),
            serde_json::json!({
                "enabled": true,
                "currentVersion": "0.1.0",
                "status": "downloading",
                "version": "0.2.0",
                "notes": null,
                "percent": 40,
            })
        );
        assert_eq!(
            serde_json::to_value(UpdaterState::Ready {
                version: "0.2.0".into(),
                notes: Some("修复".into()),
            })
            .expect("序列化"),
            serde_json::json!({ "status": "ready", "version": "0.2.0", "notes": "修复" })
        );
        assert_eq!(
            serde_json::to_value(UpdaterState::Disabled).expect("序列化"),
            serde_json::json!({ "status": "disabled" })
        );
    }

    #[test]
    fn disabled_snapshot_keeps_version() {
        let snapshot = UpdaterSnapshot::disabled("1.2.3");
        assert!(!snapshot.enabled);
        assert_eq!(snapshot.current_version, "1.2.3");
        assert_eq!(snapshot.state, UpdaterState::Disabled);
    }

    #[test]
    fn percent_is_capped_and_tolerates_unknown_total() {
        assert_eq!(compute_percent(0, 0), 0);
        assert_eq!(compute_percent(50, 200), 25);
        assert_eq!(compute_percent(200, 200), 100);
        assert_eq!(compute_percent(300, 200), 100);
    }

    #[test]
    fn newer_version_compares_numerically_and_never_downgrades() {
        assert!(is_newer_version("0.2.0", "0.1.0"));
        assert!(is_newer_version("0.10.0", "0.9.9"));
        assert!(is_newer_version("v1.0", "0.9.9"));
        assert!(!is_newer_version("0.1.0", "0.1.0"));
        assert!(!is_newer_version("0.1.9", "0.2.0"));
        assert!(!is_newer_version("0.1.0", "0.1"));
        // 解析不了的退化为字符串不等：相等就不算新
        assert!(!is_newer_version("abc", "abc"));
        assert!(is_newer_version("abc", "abd-1"));
    }

    #[test]
    fn ready_record_round_trips_and_deletes() {
        let dir = std::env::temp_dir().join(format!("edraw-updater-{}", std::process::id()));
        let path = dir.join("updater.json");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(read_record(&path).is_none());
        let record = ReadyRecord {
            version: "0.2.0".into(),
            notes: Some("修复".into()),
        };
        write_record(&path, Some(&record)).expect("写记录");
        assert_eq!(read_record(&path), Some(record.clone()));
        // 旧记录没有 notes 字段也读得回来
        std::fs::write(&path, r#"{"version":"0.3.0"}"#).expect("写旧记录");
        assert_eq!(
            read_record(&path).map(|r| r.version).as_deref(),
            Some("0.3.0")
        );
        write_record(&path, None).expect("删记录");
        assert!(read_record(&path).is_none());
        // 删不存在的文件不算错
        write_record(&path, None).expect("再删一次");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
