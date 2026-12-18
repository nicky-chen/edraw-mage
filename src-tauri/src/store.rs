use std::sync::Mutex;

use crate::engine::model::Document;

/// 编辑器后端的全部可变状态。命令处理函数只拿得到它、不碰 `AppHandle`，
/// 这样桌面 IPC 与浏览器联调桥才能共用同一份处理函数。
#[derive(Debug, Default)]
pub struct EngineState {
    pub doc: Option<Document>,
}

pub type SharedState = Mutex<EngineState>;
