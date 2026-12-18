use std::sync::Mutex;

use crate::database::Database;
use crate::engine::model::Document;
use crate::engine::text::SystemFonts;

/// 编辑器后端的全部可变状态。命令处理函数只拿得到它、不碰 `AppHandle`，
/// 这样桌面 IPC 与浏览器联调桥才能共用同一份处理函数。
pub struct EngineState {
    pub doc: Option<Document>,
    pub db: Database,
    /// 文本排版的系统字体度量。构造便宜（不扫盘），首个度量请求才建索引。
    pub fonts: SystemFonts,
}

impl EngineState {
    pub fn new(db: Database) -> Self {
        Self {
            doc: None,
            db,
            fonts: SystemFonts::new(),
        }
    }

    /// 内存库版：单测用；联调桥没指定 `--db` 时也用它，每次启动都是干净现场。
    pub fn in_memory() -> Self {
        Self::new(Database::open_in_memory().expect("SQLite 内存库不应打开失败"))
    }
}

pub type SharedState = Mutex<EngineState>;
