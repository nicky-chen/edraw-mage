//! 附件只保留元数据。字节在资源表内，不随场景、历史与剪贴板反复复制。
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
pub const MIME: &str = "application/octet-stream";
pub const MAX_FILES: usize = 32;
pub const MAX_BYTES: usize = 20 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Attachment.ts")]
pub struct Attachment {
    pub name: String,
    pub file_name: String,
    pub asset_id: String,
    pub size: u32,
}
pub fn validate(files: &[Attachment]) -> AppResult<()> {
    let valid = |name: &str| {
        !name.trim().is_empty()
            && name.chars().count() <= 255
            && !name.chars().any(char::is_control)
    };
    if files.len() > MAX_FILES
        || files.iter().any(|f| {
            !valid(&f.name)
                || !valid(&f.file_name)
                || f.asset_id.is_empty()
                || f.file_name.contains(['/', '\\', ':'])
                || matches!(f.file_name.trim(), "." | "..")
        })
        || files.iter().map(|f| u64::from(f.size)).sum::<u64>() > MAX_BYTES as u64
    {
        return Err(AppError::InvalidInput(
            "请检查附件名称、数量与总大小".into(),
        ));
    }
    Ok(())
}
