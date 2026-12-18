//! 命令契约（DTO）：Tauri 命令与浏览器联调桥共用的入参 / 返回类型。
//! 每个类型都导出 TS 绑定；字段改名等于同时改两端契约。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::render::RenderItem;

/// `doc_new` 入参。`template` 暂只支持 `blank`（空白 A4 横向）。
#[derive(Debug, Clone, PartialEq, Default, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/NewDocRequest.ts")]
pub struct NewDocRequest {
    pub template: Option<String>,
    pub title: Option<String>,
}

/// 文档摘要：给标题栏、页面标签栏、撤销重做按钮用的轻量信息。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DocSummary.ts")]
pub struct DocSummary {
    pub id: String,
    pub title: String,
    pub page_count: u32,
    pub active_page: u32,
    pub can_undo: bool,
    pub can_redo: bool,
    pub dirty: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PageSummary.ts")]
pub struct PageSummary {
    pub id: String,
    pub name: String,
    pub index: u32,
    pub width: f64,
    pub height: f64,
}

/// `scene_get` 返回：当前页全量渲染项。只在打开文档 / 切页时调用，之后走增量补丁。
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SceneDto.ts")]
pub struct SceneDto {
    pub doc: DocSummary,
    pub page: PageSummary,
    pub items: Vec<RenderItem>,
}
