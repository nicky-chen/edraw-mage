use serde::{ser::SerializeStruct, Serialize, Serializer};
use thiserror::Error;

/// 命令层统一错误。给前端序列化成 `{code, message}`：前端按 code 分流、按 message 展示。
#[derive(Debug, Error)]
pub enum AppError {
    #[error("无效输入: {0}")]
    InvalidInput(String),
    #[error("未找到: {0}")]
    NotFound(String),
    #[error("引擎状态锁不可用")]
    StateLock,
    #[error("数据格式错误: {0}")]
    Json(#[from] serde_json::Error),
    #[error("数据库错误: {0}")]
    Database(String),
    #[error("读写本地文件失败: {0}")]
    Io(String),
}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        Self::Database(err.to_string())
    }
}

impl AppError {
    /// 稳定的机器可读错误码，前端据此分流；改码名等于改契约。
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidInput(_) => "invalid_input",
            Self::NotFound(_) => "not_found",
            Self::StateLock => "state_lock",
            Self::Json(_) => "json",
            Self::Database(_) => "database",
            Self::Io(_) => "io",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("code", self.code())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_errors_map_to_the_database_code() {
        let conn = rusqlite::Connection::open_in_memory().expect("memory db");
        let err: AppError = conn
            .execute("SELECT * FROM no_such_table", [])
            .expect_err("no table")
            .into();
        assert_eq!(err.code(), "database");
        assert!(err.to_string().contains("no_such_table"), "{err}");
    }
}
