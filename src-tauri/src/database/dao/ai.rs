use crate::{database::Database, error::AppResult};
use rusqlite::OptionalExtension;

impl Database {
    pub fn ai_preferences(&self) -> AppResult<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT config FROM ai_preferences WHERE id=1", [], |r| {
                r.get(0)
            })
            .optional()?)
    }
    pub fn set_ai_preferences(&self, config: &str) -> AppResult<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO ai_preferences(id,config) VALUES(1,?1)",
            [config],
        )?;
        Ok(())
    }
    /// 最近 30 条，新的在前。
    pub fn ai_history(&self) -> AppResult<Vec<String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT entry FROM ai_history ORDER BY id DESC LIMIT 30")?;
        let entries = stmt
            .query_map([], |r| r.get(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(entries)
    }
    /// 记一条（返回行号；只保留最近 30 条），`None` 是清空。
    pub fn record_ai_exchange(&mut self, entry: Option<&str>) -> AppResult<Option<i64>> {
        let tx = self.conn.transaction()?;
        let id = if let Some(entry) = entry {
            tx.execute("INSERT INTO ai_history(entry) VALUES(?1)", [entry])?;
            tx.execute("DELETE FROM ai_history WHERE id NOT IN (SELECT id FROM ai_history ORDER BY id DESC LIMIT 30)",[])?;
            Some(tx.last_insert_rowid())
        } else {
            tx.execute("DELETE FROM ai_history", [])?;
            None
        };
        tx.commit()?;
        Ok(id)
    }
    /// 给记过的那一行补上「应用到了哪份文档、图里的节点文字、当时应用的 Mermaid 与图所有者」
    /// （见 `AiExchange` 的 `doc` / `labels` / `snapshot`）。那一行已经不在了（历史被清空或挤出了 30 条）
    /// 就什么都不做。
    pub fn tag_ai_exchange(
        &self,
        id: i64,
        doc: &str,
        labels: &[String],
        snapshot: Option<(&str, &str)>,
    ) -> AppResult<()> {
        let Some(entry) = self
            .conn
            .query_row("SELECT entry FROM ai_history WHERE id=?1", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
        else {
            return Ok(());
        };
        let mut value: serde_json::Value = serde_json::from_str(&entry)?;
        let Some(object) = value.as_object_mut() else {
            return Ok(());
        };
        object.insert("doc".into(), serde_json::json!(doc));
        object.insert("labels".into(), serde_json::json!(labels));
        if let Some((code, owner)) = snapshot {
            object.insert(
                "snapshot".into(),
                serde_json::json!({ "code": code, "owner": owner }),
            );
        }
        self.conn.execute(
            "UPDATE ai_history SET entry=?2 WHERE id=?1",
            rusqlite::params![id, value.to_string()],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn an_exchange_is_tagged_in_place_and_a_missing_row_is_left_alone() {
        let mut db = crate::database::Database::open_in_memory().expect("内存库");
        assert_eq!(db.record_ai_exchange(None).unwrap(), None);
        let first = db
            .record_ai_exchange(Some(r#"{"task":"diagram","prompt":"p","answer":"a"}"#))
            .unwrap()
            .unwrap();
        let second = db
            .record_ai_exchange(Some(r#"{"task":"diagram","prompt":"q","answer":"b"}"#))
            .unwrap()
            .unwrap();
        db.tag_ai_exchange(
            first,
            "doc1",
            &["开始".into(), "结束".into()],
            Some(("flowchart TD\n  a --> b", "a")),
        )
        .unwrap();
        let rows = db.ai_history().unwrap();
        assert_eq!(rows.len(), 2, "新的在前");
        let newest: serde_json::Value = serde_json::from_str(&rows[0]).unwrap();
        assert_eq!(newest["prompt"], "q");
        assert!(newest.get("doc").is_none(), "没应用过的条目不带 doc");
        let tagged: serde_json::Value = serde_json::from_str(&rows[1]).unwrap();
        assert_eq!(tagged["doc"], "doc1");
        assert_eq!(tagged["labels"], serde_json::json!(["开始", "结束"]));
        assert_eq!(
            tagged["snapshot"],
            serde_json::json!({ "code": "flowchart TD\n  a --> b", "owner": "a" })
        );
        // 再应用一次：以最近一次为准，覆盖掉
        db.tag_ai_exchange(second, "doc2", &["x".into()], None)
            .unwrap();
        let rows = db.ai_history().unwrap();
        let newest: serde_json::Value = serde_json::from_str(&rows[0]).unwrap();
        assert_eq!(newest["labels"], serde_json::json!(["x"]));
        // 行没了：什么都不做，也不报错
        db.tag_ai_exchange(9999, "doc", &[], None).unwrap();
        // 清空之后
        db.record_ai_exchange(None).unwrap();
        assert!(db.ai_history().unwrap().is_empty());
    }

    #[test]
    fn history_keeps_only_the_latest_thirty() {
        let mut db = crate::database::Database::open_in_memory().expect("内存库");
        for n in 0..35 {
            db.record_ai_exchange(Some(&format!(r#"{{"prompt":"{n}"}}"#)))
                .unwrap();
        }
        let rows = db.ai_history().unwrap();
        assert_eq!(rows.len(), 30);
        assert!(rows[0].contains("\"34\""), "最新的在前");
        assert!(rows[29].contains("\"5\""));
    }
}
