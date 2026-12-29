//! 应用设置的读写（`app_settings` 表：键值，一行一个设置项）。
//!
//! 键是设置的点分路径（`text.font_size`、`page.orientation`…），值是 JSON 文本（字符串带引号，
//! 数字 / 布尔原样）。写入是整体替换：一个事务里先清空表、再按当前设置逐项写。
//! 读取从默认值出发、只拿表里有的键盖上去——缺的键、类型对不上的值、不认识的键（更新的版本
//! 写的、或已经删掉的设置项）一律按默认值走：设置坏了不该挡住应用启动。
//! 读出来的最后统一夹到合法范围（[`AppSettings::normalized`]），手改过的库也坏不了事。

use rusqlite::{params, Connection};
use serde_json::Value;

use crate::database::Database;
use crate::engine::dto::AppSettings;
use crate::error::AppResult;

/// 把设置对象摊平成「点分路径 → 叶子值」。设置里只有对象与叶子（没有数组），所以路径是唯一的键。
fn flatten(value: &Value, prefix: &str, out: &mut Vec<(String, Value)>) {
    let Value::Object(map) = value else {
        out.push((prefix.to_string(), value.clone()));
        return;
    };
    for (key, child) in map {
        let path = if prefix.is_empty() {
            key.clone()
        } else {
            format!("{prefix}.{key}")
        };
        flatten(child, &path, out);
    }
}

/// 把 `value` 写到 `root` 里 `key`（点分路径）指的那一项上。路径不存在、或落到的不是叶子
/// （不是设置项的键）就什么都不改并返回假。类型对不对不在这里管——由调用方整份解析时判。
fn overlay(root: &mut Value, key: &str, value: Value) -> bool {
    let Value::Object(map) = root else {
        return false;
    };
    // 最后一段是叶子上的字段名，前面的都是往下走的路径
    let (head, tail) = match key.split_once('.') {
        Some((head, tail)) => (head, Some(tail)),
        None => (key, None),
    };
    let Some(slot) = map.get_mut(head) else {
        return false;
    };
    match tail {
        Some(tail) => overlay(slot, tail, value),
        None if slot.is_object() => false,
        None => {
            *slot = value;
            true
        }
    }
}

/// 表里的全部行（按键排序，测试断言起来稳定）。
fn setting_rows(conn: &Connection) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare("SELECT key, value FROM app_settings ORDER BY key")?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

impl Database {
    /// 读出全部应用设置：表里没有的项、读不了的项按默认值。
    pub fn load_app_settings(&self) -> AppResult<AppSettings> {
        let mut settings = AppSettings::default();
        let mut merged = serde_json::to_value(&settings)?;
        merged["key_bindings"] = Value::Null;
        merged["dictionary"] = Value::Null;
        merged["mcp_token"] = Value::Null;
        for (key, raw) in setting_rows(&self.conn)? {
            // 值不是合法 JSON：当成没有这一行
            let Ok(value) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            // 一个键一个键地试：盖上去之后整份设置还能解析（类型对得上、枚举的取值认识）才算数
            let mut trial = merged.clone();
            if !overlay(&mut trial, &key, value) {
                continue;
            }
            if let Ok(candidate) = serde_json::from_value::<AppSettings>(trial.clone()) {
                merged = trial;
                settings = candidate;
            }
        }
        Ok(settings.normalized())
    }

    /// 整体写回应用设置：表里只留这一次给出的设置项（一个事务，写一半失败就整体回滚）。
    pub fn save_app_settings(&mut self, settings: &AppSettings) -> AppResult<()> {
        let mut rows = Vec::new();
        flatten(&serde_json::to_value(settings)?, "", &mut rows);
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM app_settings", [])?;
        {
            let mut stmt = tx.prepare("INSERT INTO app_settings (key, value) VALUES (?1, ?2)")?;
            for (key, value) in &rows {
                stmt.execute(params![key, value.to_string()])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}

impl Database {
    /// 键级更新，避免两个窗口同时修改不同首选项时覆盖彼此。
    pub fn view_preferences(
        &mut self,
        edits: &[(String, Option<String>)],
    ) -> AppResult<Vec<(String, String)>> {
        let tx = self.conn.transaction()?;
        for (key, value) in edits {
            if key.len() > 256
                || !(matches!(
                    key.as_str(),
                    "language" | "start.favoriteTemplates" | "start.recentTemplates"
                ) || key.starts_with("editor.")
                    || key.starts_with("library.categories"))
                || value.as_ref().is_some_and(|s| s.len() > 512 * 1024)
            {
                return Err(crate::error::AppError::InvalidInput(
                    "视图偏好格式无效".into(),
                ));
            }
            if let Some(value) = value {
                tx.execute("INSERT INTO view_preferences VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![key,value])?;
            } else {
                tx.execute("DELETE FROM view_preferences WHERE key=?1", [key])?;
            }
        }
        let rows = if edits.is_empty() {
            tx.prepare("SELECT key,value FROM view_preferences ORDER BY key")?
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            Vec::new()
        };
        tx.commit()?;
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::dto::{DefaultTextSettings, PageOrientation};
    use crate::error::AppError;

    /// 改过的设置：每一样都动了，默认值里挑不出相同的值。
    fn changed() -> AppSettings {
        AppSettings {
            text: DefaultTextSettings {
                font_family: "PingFang SC".to_string(),
                font_size: 14.0,
                color: "#017fff".to_string(),
                bold: true,
                italic: true,
                underline: true,
            },
            shape: crate::engine::dto::DefaultShapeSettings {
                fill_color: "#d9ecff".to_string(),
                stroke_color: "#0b5ed7".to_string(),
            },
            connector: crate::engine::dto::DefaultConnectorSettings {
                kind: crate::engine::model::ConnectorKind::Curved,
                end_arrow: crate::engine::model::Arrowhead::Open,
                width: 2.5,
                dash: crate::engine::model::DashStyle::Dash,
            },
            page: crate::engine::dto::DefaultPageSettings {
                size: "Letter".to_string(),
                orientation: PageOrientation::Portrait,
            },
            history_limit: 120,
            key_bindings: None,
            dictionary: None,
            freehand_smoothing: false,
            mcp_enabled: false,
            mcp_token: None,
        }
    }

    fn row_count(db: &Database) -> i64 {
        db.conn
            .query_row("SELECT COUNT(*) FROM app_settings", [], |row| row.get(0))
            .expect("count settings")
    }

    fn stored_value(db: &Database, key: &str) -> String {
        db.conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .expect("row")
    }

    #[test]
    fn a_fresh_database_reads_as_default_settings() {
        let mut db = Database::open_in_memory().expect("memory db");
        assert_eq!(
            db.load_app_settings().expect("load"),
            AppSettings::default()
        );
        // 还没写过设置：表是空的，读出来的默认值不是从表里来的
        assert_eq!(row_count(&db), 0);
        db.save_app_settings(&AppSettings::default()).expect("save");
        assert_eq!(row_count(&db), 17, "一行一个设置项");
        assert_eq!(
            db.load_app_settings().expect("load"),
            AppSettings::default()
        );
    }

    #[test]
    fn custom_keys_are_saved_together_and_can_be_reset() {
        let mut db = Database::open_in_memory().unwrap();
        let mut settings = changed();
        settings.dictionary = Some(vec![("en".into(), "Diagrammer".into())]);
        settings.key_bindings = Some(vec![("map".into(), "mod+alt+m".into())]);
        db.save_app_settings(&settings).unwrap();
        assert_eq!(db.load_app_settings().unwrap(), settings);
        db.save_app_settings(&changed()).unwrap();
        assert_eq!(db.load_app_settings().unwrap(), changed());
    }

    #[test]
    fn settings_round_trip_through_the_table() {
        let mut db = Database::open_in_memory().expect("memory db");
        let settings = changed();
        db.save_app_settings(&settings).expect("save");
        // 读的是表里的行（没存过的值读不回来）
        let loaded = db.load_app_settings().expect("load");
        assert_eq!(loaded, settings);

        // 存的是 JSON 文本：数字 / 布尔原样，字符串带引号
        assert_eq!(stored_value(&db, "text.font_size"), "14.0");
        assert_eq!(stored_value(&db, "text.bold"), "true");
        assert_eq!(stored_value(&db, "text.font_family"), "\"PingFang SC\"");
        assert_eq!(stored_value(&db, "page.orientation"), "\"portrait\"");
        assert_eq!(stored_value(&db, "connector.kind"), "\"curved\"");
        assert_eq!(stored_value(&db, "history_limit"), "120");
    }

    #[test]
    fn saving_replaces_every_row_in_one_transaction() {
        let mut db = Database::open_in_memory().expect("memory db");
        db.save_app_settings(&changed()).expect("save");
        // 更新的版本写过的、这里已经不认识的键
        db.conn
            .execute(
                "INSERT INTO app_settings (key, value) VALUES ('theme.color', '\"#ffffff\"')",
                [],
            )
            .expect("stale row");
        assert_eq!(row_count(&db), 18);

        db.save_app_settings(&AppSettings::default()).expect("save");
        assert_eq!(row_count(&db), 17, "整体写回：表里只剩这次的设置项");
        let stale: Option<String> = db
            .conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'theme.color'",
                [],
                |row| row.get(0),
            )
            .ok();
        assert_eq!(stale, None);
        assert_eq!(
            db.load_app_settings().expect("load"),
            AppSettings::default()
        );
    }

    #[test]
    fn missing_broken_and_unknown_rows_fall_back_to_defaults() {
        let db = Database::open_in_memory().expect("memory db");
        for (key, value) in [
            // 只有这一行是好的
            ("text.font_size", "14.0"),
            // 值不是合法 JSON
            ("text.bold", "yes"),
            // 类型对不上：布尔的位置上是字符串
            ("text.italic", "\"true\""),
            // 枚举的取值不认识
            ("page.orientation", "\"diagonal\""),
            // 不是设置项的键：更新的版本写的、与撞在非叶子路径上的
            ("theme.color", "\"#ffffff\""),
            ("text", "5"),
        ] {
            db.conn
                .execute(
                    "INSERT INTO app_settings (key, value) VALUES (?1, ?2)",
                    params![key, value],
                )
                .expect("insert row");
        }
        let loaded = db.load_app_settings().expect("load");
        let mut expected = AppSettings::default();
        expected.text.font_size = 14.0;
        assert_eq!(loaded, expected, "坏的、不认识的行都当没有，好的那行照用");
    }

    #[test]
    fn out_of_range_stored_values_are_clamped() {
        let db = Database::open_in_memory().expect("memory db");
        for (key, value) in [
            ("history_limit", "5000"),
            ("text.font_size", "0"),
            ("shape.fill_color", "\"not-a-color\""),
        ] {
            db.conn
                .execute(
                    "INSERT INTO app_settings (key, value) VALUES (?1, ?2)",
                    params![key, value],
                )
                .expect("insert row");
        }
        let loaded = db.load_app_settings().expect("load");
        assert_eq!(loaded.history_limit, crate::engine::dto::MAX_HISTORY_LIMIT);
        let defaults = AppSettings::default();
        assert_eq!(loaded.text.font_size, defaults.text.font_size);
        assert_eq!(loaded.shape.fill_color, defaults.shape.fill_color);
    }

    #[test]
    fn a_failed_save_leaves_the_old_rows_untouched() {
        let mut db = Database::open_in_memory().expect("memory db");
        db.save_app_settings(&changed()).expect("save");
        // 让写入在中途失败：清空与写入在同一个事务里，失败就整体回滚
        db.conn
            .execute_batch(
                "CREATE TRIGGER block_settings BEFORE INSERT ON app_settings
                 BEGIN SELECT RAISE(ABORT, 'blocked'); END;",
            )
            .expect("trigger");
        let err = db
            .save_app_settings(&AppSettings::default())
            .expect_err("写入被挡住应报错");
        assert_eq!(err.code(), "database");
        assert!(matches!(err, AppError::Database(_)));
        assert_eq!(
            db.load_app_settings().expect("load"),
            changed(),
            "旧设置原样还在"
        );
    }

    #[test]
    fn the_table_is_added_to_database_files_from_before_the_setting_existed() {
        // 未上线阶段不升版本号：新表靠幂等建表语句对已有的库文件生效
        let dir =
            std::env::temp_dir().join(format!("edraw-mage-settings-{}", uuid::Uuid::new_v4()));
        let path = dir.join("data").join(crate::database::DB_FILE_NAME);
        {
            let db = Database::open(&path).expect("create file db");
            db.conn
                .execute_batch("DROP TABLE app_settings")
                .expect("simulate an old file");
        }
        let mut db = Database::open(&path).expect("reopen");
        assert_eq!(
            db.load_app_settings().expect("load"),
            AppSettings::default()
        );
        db.save_app_settings(&changed()).expect("save");
        drop(db);
        let db = Database::open(&path).expect("reopen again");
        assert_eq!(db.load_app_settings().expect("load"), changed());
        drop(db);
        std::fs::remove_dir_all(dir).expect("cleanup");
    }
    #[test]
    fn template_lists_persist_independently_and_reject_unrelated_keys_atomically() {
        let mut db = Database::open_in_memory().unwrap();
        let favorite = "start.favoriteTemplates".to_string();
        let recent = "start.recentTemplates".to_string();
        let lists = vec![
            (favorite.clone(), "[\"order\"]".to_string()),
            (recent.clone(), "[\"leave\"]".to_string()),
        ];
        let edits = lists
            .iter()
            .map(|(k, v)| (k.clone(), Some(v.clone())))
            .collect::<Vec<_>>();
        db.view_preferences(&edits).unwrap();
        assert_eq!(db.view_preferences(&[]).unwrap(), lists);
        assert!(db
            .view_preferences(&[(recent, None), ("start.other".into(), None)])
            .is_err());
        assert_eq!(db.view_preferences(&[]).unwrap(), lists);
        db.view_preferences(&[(favorite, None)]).unwrap();
        assert_eq!(db.view_preferences(&[]).unwrap(), lists[1..]);
    }
}
