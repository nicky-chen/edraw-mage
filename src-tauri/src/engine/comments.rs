//! 讨论属于文档，保存在本机，不随画布编辑历史变化。
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/DocComment.ts")]
pub struct DocComment {
    pub id: String,
    pub parent: Option<String>,
    pub content: String,
    #[ts(type = "number")]
    pub created_at: i64,
    pub resolved: bool,
}
#[derive(Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CommentAction.ts")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CommentAction {
    List,
    Add {
        parent: Option<String>,
        content: String,
    },
    Update {
        id: String,
        content: String,
    },
    Resolve {
        id: String,
        resolved: bool,
    },
    Delete {
        id: String,
    },
}
#[derive(Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CommentsRequest.ts")]
pub struct CommentsRequest {
    pub document: String,
    pub action: CommentAction,
}
