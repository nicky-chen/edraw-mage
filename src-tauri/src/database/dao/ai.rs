use crate::{database::Database, error::AppResult};
use rusqlite::OptionalExtension;

/// 一行记录应用到了哪份文档（`entry` 的 JSON 里的 `doc`）；没应用过、或不是合法 JSON 的行返回 `None`。
fn tagged_doc(entry: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(entry)
        .ok()?
        .get("doc")?
        .as_str()
        .map(str::to_string)
}

/// 全部行（新的在前）里，每份文档最新一条应用到了文档上的行：行号与 `entry` 原文。
fn tagged_rows(conn: &rusqlite::Connection) -> AppResult<Vec<(i64, String)>> {
    let mut stmt = conn.prepare("SELECT id, entry FROM ai_history ORDER BY id DESC")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for row in rows {
        let (id, entry) = row?;
        let Some(doc) = tagged_doc(&entry) else {
            continue;
        };
        if !seen.contains(&doc) {
            seen.push(doc);
            out.push((id, entry));
        }
    }
    Ok(out)
}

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
    /// 记一条（返回行号；只保留最近 30 条），`None` 是清空。每份文档最新一条「应用到了文档上」的行
    /// 不淘汰：墓碑清单要读它，别的文档里再来多少条问答都不能把它挤掉（行数有界，Rust 侧扫）。
    pub fn record_ai_exchange(&mut self, entry: Option<&str>) -> AppResult<Option<i64>> {
        let tx = self.conn.transaction()?;
        let id = if let Some(entry) = entry {
            tx.execute("INSERT INTO ai_history(entry) VALUES(?1)", [entry])?;
            let keep = tagged_rows(&tx)?;
            let rows: Vec<i64> = {
                let mut stmt = tx.prepare("SELECT id FROM ai_history ORDER BY id DESC")?;
                let ids = stmt
                    .query_map([], |r| r.get::<_, i64>(0))?
                    .collect::<Result<Vec<_>, _>>()?;
                ids
            };
            let mut survivors: Vec<i64> = rows.iter().take(30).copied().collect();
            for (id, _) in &keep {
                if !survivors.contains(id) {
                    survivors.push(*id);
                }
            }
            for id in rows.iter().filter(|id| !survivors.contains(id)) {
                tx.execute("DELETE FROM ai_history WHERE id=?1", [id])?;
            }
            Some(tx.last_insert_rowid())
        } else {
            tx.execute("DELETE FROM ai_history", [])?;
            None
        };
        tx.commit()?;
        Ok(id)
    }
    /// 某份文档最新一条「应用到了文档上」的行（`entry` 原文）；被挤出最近 30 条也取得到。
    pub fn latest_tagged_ai_exchange(&self, doc: &str) -> AppResult<Option<String>> {
        Ok(tagged_rows(&self.conn)?
            .into_iter()
            .find(|(_, entry)| tagged_doc(entry).as_deref() == Some(doc))
            .map(|(_, entry)| entry))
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

    fn all_ids(db: &crate::database::Database) -> Vec<i64> {
        db.conn
            .prepare("SELECT id FROM ai_history ORDER BY id DESC")
            .unwrap()
            .query_map([], |r| r.get::<_, i64>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    }

    #[test]
    fn history_keeps_only_the_latest_thirty() {
        let mut db = crate::database::Database::open_in_memory().expect("内存库");
        let record = |db: &mut crate::database::Database, n: usize| {
            db.record_ai_exchange(Some(&format!(r#"{{"prompt":"{n}"}}"#)))
                .unwrap()
                .unwrap()
        };
        let mut ids = Vec::new();
        for n in 0..3 {
            ids.push(record(&mut db, n));
        }
        // 第 3 行应用到了文档上
        db.tag_ai_exchange(ids[2], "doc1", &["开始".into()], None)
            .unwrap();
        for n in 3..38 {
            record(&mut db, n);
        }
        let rows = db.ai_history().unwrap();
        assert_eq!(rows.len(), 30, "历史面板照旧只有最近 30 条");
        assert!(rows[0].contains("\"37\""), "最新的在前");
        assert!(rows[29].contains("\"8\""));
        // 带标签的那一行被挤出 30 条也不淘汰：墓碑清单要读它
        let all = all_ids(&db);
        assert_eq!(all.len(), 31, "最近 30 条 + 豁免的那一条");
        assert!(all.contains(&ids[2]), "应用过图的那一行没被挤掉");
        assert!(!all.contains(&ids[0]) && !all.contains(&ids[1]));
        let latest = db.latest_tagged_ai_exchange("doc1").unwrap().unwrap();
        assert!(
            latest.contains("\"2\"") && latest.contains("开始"),
            "{latest}"
        );
        assert!(db.latest_tagged_ai_exchange("nope").unwrap().is_none());
        // 同一份文档再应用一次：以最新那条为准；旧的豁免到下一次记历史时才收（淘汰只在记录时做）
        let newest = record(&mut db, 99);
        db.tag_ai_exchange(newest, "doc1", &[], None).unwrap();
        let all = all_ids(&db);
        assert!(all.contains(&ids[2]), "还没人记新东西，旧的先留着");
        assert!(db
            .latest_tagged_ai_exchange("doc1")
            .unwrap()
            .unwrap()
            .contains("\"99\""));
        record(&mut db, 100);
        let all = all_ids(&db);
        assert!(!all.contains(&ids[2]), "同一份文档只留最新一条");
        assert!(all.contains(&newest));
        assert_eq!(all.len(), 30);
        // 清空
        db.record_ai_exchange(None).unwrap();
        assert!(all_ids(&db).is_empty());
        assert!(db.latest_tagged_ai_exchange("doc1").unwrap().is_none());
    }
}
