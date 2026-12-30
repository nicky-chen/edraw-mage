//! 数据库模块：本地 SQLite 持久化。
//!
//! 应用的落盘数据只有一个去处——应用数据目录下的 `edraw-mage.db`：文档与页面、
//! 应用设置、图片资源（文档里的图片元素只引用它的 id）。引擎（`engine/`）不知道数据库的存在，这里负责把引擎类型（反）序列化进表里。
//!
//! ```text
//! database/
//! ├── mod.rs        Database 结构体 + 打开连接
//! ├── schema.rs     表结构 + 版本迁移
//! └── dao/          数据访问对象（写成 impl Database，按表分文件）
//!     ├── assets.rs
//!     ├── documents.rs
//!     ├── slideshows.rs
//!     └── settings.rs
//! ```
//!
//! 连接不做并发：`Database` 只在 `Mutex<EngineState>` 里被命令处理函数独占使用，
//! 文档的内存状态与库内的行始终在同一把锁下保持一致。

mod dao;
mod schema;
#[cfg(test)]
mod tests;

use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

pub(crate) use dao::AssetRecord;

/// 库文件名。完整路径由装配层决定：桌面版放在应用数据目录，
/// 联调桥由 `--db <path>` 指定（不指定就用内存库）。
pub const DB_FILE_NAME: &str = "edraw-mage.db";

/// 测试收尾：删掉放临时库的目录。自己手里的 `Database` / `EngineState` 得先丢掉——Windows 不许删还开着的文件；
/// 都关掉之后别的进程（杀毒、搜索索引）也可能还扫着刚写过的库文件，照样报「文件被占用」（Os code 32）：
/// 隔一会儿再试几次，仍不行就列出剩下的文件喊一声，不让断言因此红（macOS 上一次就成）。
#[cfg(test)]
pub(crate) fn remove_temp_dir(root: &Path) {
    let mut last = None;
    for _ in 0..20 {
        match std::fs::remove_dir_all(root) {
            Ok(()) => return,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return,
            Err(err) => {
                last = Some(err);
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
    }
    let left: Vec<String> = std::fs::read_dir(root)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    eprintln!(
        "临时目录没删掉（{}），剩下的：{left:?}；{}",
        last.map(|e| e.to_string()).unwrap_or_default(),
        root.display()
    );
}

pub struct Database {
    conn: Connection,
}

impl std::fmt::Debug for Database {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // 连接本身没有可读内容；报出库文件路径（内存库为 None）就够了。
        f.debug_struct("Database")
            .field("path", &self.conn.path())
            .finish()
    }
}

impl Database {
    /// 打开（必要时创建）库文件并迁移到当前表结构。父目录不存在会一并创建。
    pub fn open(path: impl AsRef<Path>) -> AppResult<Self> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                AppError::Io(format!("创建数据目录 {} 失败: {e}", parent.display()))
            })?;
        }
        Self::init(Connection::open(path)?)
    }

    /// 内存库：单测用，联调桥没指定 `--db` 时也用它，进程退出即消失。
    pub fn open_in_memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    /// 单测里直接读写库（模拟写坏的内容）；只给命令层的测试用，库层自己的测试在模块内。
    #[cfg(test)]
    pub(crate) fn test_text(&self, sql: &str) -> String {
        self.conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[cfg(test)]
    pub(crate) fn test_execute(&self, sql: &str) {
        self.conn.execute(sql, []).unwrap();
    }

    fn init(conn: Connection) -> AppResult<Self> {
        conn.execute_batch(
            "PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;",
        )?;
        // WAL 让读写不互斥。它是库级持久属性；个别文件系统（网络盘）不支持，
        // 失败只告警、不阻断启动。内存库没有日志模式可谈，跳过。
        if conn.path().is_some() {
            match conn.query_row("PRAGMA journal_mode = WAL;", [], |row| {
                row.get::<_, String>(0)
            }) {
                Ok(mode) if mode.eq_ignore_ascii_case("wal") => {}
                Ok(mode) => log::warn!("数据库 WAL 模式未生效（当前: {mode}），保持原日志模式"),
                Err(e) => log::warn!("设置 WAL 日志模式失败: {e}"),
            }
        }
        schema::migrate(&conn)?;
        Ok(Self { conn })
    }
}

pub(crate) use dao::documents::SOURCE_BLANK;

/// 当前时间的 Unix 毫秒数，给时间戳列用。
pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
