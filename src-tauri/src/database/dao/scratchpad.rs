//! 便签簿：存下来的图形片段（`clipboard_export` 导出的元素数组 JSON 原样存下），按存入先后列出。

use rusqlite::params;

use crate::database::{now_ms, Database};
use crate::engine::model::new_id;
use crate::error::AppResult;

/// 便签簿里的一条片段：id、存入时间（Unix 毫秒）与那段 JSON（元素数组）。
pub(crate) struct ScratchRecord {
    pub id: String,
    pub created_at: i64,
    pub data: String,
}

impl Database {
    pub fn list_scratch(&self) -> AppResult<Vec<ScratchRecord>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, created_at, data FROM scratchpad ORDER BY created_at DESC, rowid DESC",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok(ScratchRecord {
                    id: row.get(0)?,
                    created_at: row.get(1)?,
                    data: row.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_scratch(&self, id: &str) -> AppResult<Option<String>> {
        let data = self
            .conn
            .query_row(
                "SELECT data FROM scratchpad WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .ok();
        Ok(data)
    }

    /// 存一条片段，返回它的 id。
    pub fn add_scratch(&mut self, data: &str) -> AppResult<String> {
        let id = new_id();
        self.conn.execute(
            "INSERT INTO scratchpad (id, created_at, data) VALUES (?1, ?2, ?3)",
            params![id, now_ms(), data],
        )?;
        Ok(id)
    }

    /// 删一条片段；不存在返回 `false`。
    pub fn remove_scratch(&mut self, id: &str) -> AppResult<bool> {
        Ok(self
            .conn
            .execute("DELETE FROM scratchpad WHERE id = ?1", params![id])?
            > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scratch_snippets_roundtrip_newest_first() {
        let mut db = Database::open_in_memory().expect("memory db");
        assert!(db.list_scratch().unwrap().is_empty());
        let a = db.add_scratch("[{\"a\":1}]").unwrap();
        let b = db.add_scratch("[{\"b\":2}]").unwrap();
        assert_ne!(a, b);
        let list = db.list_scratch().unwrap();
        assert_eq!(list.len(), 2);
        // 新的在前（同一毫秒也按插入顺序）
        assert_eq!(list[0].id, b);
        assert_eq!(list[0].data, "[{\"b\":2}]");
        assert_eq!(list[1].id, a);
        assert_eq!(db.get_scratch(&a).unwrap().as_deref(), Some("[{\"a\":1}]"));
        assert_eq!(db.get_scratch("missing").unwrap(), None);
        assert!(db.remove_scratch(&a).unwrap());
        assert!(!db.remove_scratch(&a).unwrap());
        assert_eq!(db.list_scratch().unwrap().len(), 1);
        // 重新打开同一个库文件也在（由 database 测试另行覆盖文件库；内存库这里验证 SQL 即可）
    }
}
