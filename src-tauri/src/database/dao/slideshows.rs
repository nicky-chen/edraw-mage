//! 自定义放映方案的读写（`slideshows` 表：每套一行，按 position 排序）。
//!
//! 方案是文档级设置，不跟页面内容一起走（页面在 `pages` 表，每次修改后整份文档落库）：
//! 方案改了才写，整组替换这份文档的方案——一个事务里先删后插，写一半失败整体回滚。
//! `pages` 列兼容旧的页面 id 数组，侧栏序列另带等长的可选区域列表，结构由引擎
//! （`engine::slideshow::Slideshow`）的 serde 契约定义。

use rusqlite::{params, Connection, OptionalExtension};

use crate::database::Database;
use crate::engine::slideshow::Slideshow;
use crate::error::{AppError, AppResult};

fn missing(id: &str) -> AppError {
    AppError::NotFound(format!("文档 {id} 不存在"))
}

/// `slideshows` 表一行的原样读取；JSON 在这里先不解析，出错时才能报成数据格式错误而不是 SQL 错误。
struct Row {
    id: String,
    name: String,
    pages: String,
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(untagged)]
enum StoredPages {
    Plain(Vec<String>),
    Slides {
        pages: Vec<String>,
        regions: Vec<Option<crate::engine::dto::SlideRegion>>,
    },
}

impl Row {
    fn into_plan(self) -> AppResult<Slideshow> {
        let (pages, regions) = match serde_json::from_str(&self.pages)? {
            StoredPages::Plain(ids) => (ids, None),
            StoredPages::Slides { pages, regions } => (pages, Some(regions)),
        };
        Ok(Slideshow {
            id: self.id,
            name: self.name,
            pages,
            regions,
        })
    }
}

fn rows_of(conn: &Connection, document_id: &str) -> AppResult<Vec<Row>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, pages FROM slideshows
         WHERE document_id = ?1 ORDER BY position",
    )?;
    let rows = stmt
        .query_map(params![document_id], |row| {
            Ok(Row {
                id: row.get(0)?,
                name: row.get(1)?,
                pages: row.get(2)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub(super) fn insert_plans(
    conn: &Connection,
    document_id: &str,
    plans: &[Slideshow],
) -> AppResult<()> {
    {
        let mut stmt = conn.prepare(
            "INSERT INTO slideshows (id, document_id, position, name, pages)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        for (position, plan) in plans.iter().enumerate() {
            stmt.execute(params![
                plan.id,
                document_id,
                position as i64,
                plan.name,
                match &plan.regions {
                    None => serde_json::to_string(&plan.pages)?,
                    Some(regions) => serde_json::to_string(&StoredPages::Slides {
                        pages: plan.pages.clone(),
                        regions: regions.clone()
                    })?,
                },
            ])?;
        }
    }
    Ok(())
}
impl Database {
    /// 读出一份文档的全部方案（按保存先后）。这份文档一套都没存过——包括方案这个功能
    /// 出现之前存下的旧文档——就是空列表。
    pub fn load_slideshows(&self, document_id: &str) -> AppResult<Vec<Slideshow>> {
        let mut plans = Vec::new();
        for row in rows_of(&self.conn, document_id)? {
            plans.push(row.into_plan()?);
        }
        Ok(plans)
    }

    /// 整组替换一份文档的方案（一个事务）。文档不存在报 `not_found`，库里什么都没动。
    pub fn save_slideshows(&mut self, document_id: &str, plans: &[Slideshow]) -> AppResult<()> {
        let tx = self.conn.transaction()?;
        if tx
            .query_row(
                "SELECT 1 FROM documents WHERE id = ?1",
                params![document_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
            .is_none()
        {
            return Err(missing(document_id));
        }
        tx.execute(
            "DELETE FROM slideshows WHERE document_id = ?1",
            params![document_id],
        )?;
        insert_plans(&tx, document_id, plans)?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::{schema, Database, SOURCE_BLANK};
    use crate::engine::model::{Document, PageSize};

    fn plan(id: &str, name: &str, pages: &[&str]) -> Slideshow {
        Slideshow {
            regions: None,
            id: id.to_string(),
            name: name.to_string(),
            pages: pages.iter().map(|page| page.to_string()).collect(),
        }
    }

    fn ids(plans: &[Slideshow]) -> Vec<&str> {
        plans.iter().map(|plan| plan.id.as_str()).collect()
    }

    fn row_count(db: &Database) -> i64 {
        db.conn
            .query_row("SELECT COUNT(*) FROM slideshows", [], |row| row.get(0))
            .expect("count slideshows")
    }

    #[test]
    fn a_fresh_database_has_no_plans() {
        let db = Database::open_in_memory().expect("memory db");
        assert!(db.load_slideshows("nope").expect("load").is_empty());
        assert_eq!(row_count(&db), 0);
        assert_eq!(
            schema::user_version(&db.conn).expect("version"),
            schema::SCHEMA_VERSION,
            "未上线阶段新表靠幂等建表语句，不升版本号"
        );
    }

    #[test]
    fn plans_round_trip_in_saved_order_with_page_ids_and_duplicates() {
        let mut db = Database::open_in_memory().expect("memory db");
        let doc = Document::new("季度复盘", PageSize::A4_LANDSCAPE);
        db.insert_document(&doc, SOURCE_BLANK).expect("insert");
        let plans = vec![
            plan("s2", "第二套", &["p3"]),
            plan("s1", " 第一套 ", &["p2", "p1", "p2"]),
        ];
        db.save_slideshows(&doc.id, &plans).expect("save");

        let back = db.load_slideshows(&doc.id).expect("load");
        assert_eq!(back, plans, "标识、名字、页面顺序与重复的页面都要原样读回");
        assert_eq!(ids(&back), ["s2", "s1"], "读回的顺序就是保存时给出的顺序");
        assert_eq!(row_count(&db), 2);
    }

    #[test]
    fn saving_replaces_the_whole_group_of_that_document_only() {
        let mut db = Database::open_in_memory().expect("memory db");
        let first = Document::new("甲", PageSize::A4_LANDSCAPE);
        let second = Document::new("乙", PageSize::A4_LANDSCAPE);
        db.insert_document(&first, SOURCE_BLANK).expect("insert");
        db.insert_document(&second, SOURCE_BLANK).expect("insert");
        db.save_slideshows(&first.id, &[plan("a", "甲的方案", &["p1"])])
            .expect("save");
        db.save_slideshows(&second.id, &[plan("b", "乙的方案", &["p1"])])
            .expect("save");

        // 改甲的方案（删一套、留一套、再挪顺序）不碰乙的
        db.save_slideshows(&first.id, &[plan("c", "新的", &["p1", "p2"])])
            .expect("replace");
        assert_eq!(
            ids(&db.load_slideshows(&first.id).expect("load")),
            ["c"],
            "整组替换：没再给出的 a 不在了"
        );
        assert_eq!(ids(&db.load_slideshows(&second.id).expect("load")), ["b"]);
        assert_eq!(row_count(&db), 2);

        // 清空也是整组替换
        db.save_slideshows(&first.id, &[]).expect("clear");
        assert!(db.load_slideshows(&first.id).expect("load").is_empty());
        assert_eq!(row_count(&db), 1);
    }

    #[test]
    fn documents_saved_before_plans_existed_read_back_as_empty() {
        // 旧文档（没有方案）：读得回来是空列表；之后存的方案只属于这一份文档
        let mut db = Database::open_in_memory().expect("memory db");
        let old = Document::new("旧文档", PageSize::A4_LANDSCAPE);
        db.insert_document(&old, SOURCE_BLANK).expect("insert");
        // 页面整组替换（自动保存）不会带走方案：先存方案，再模拟几次自动保存
        db.save_slideshows(&old.id, &[plan("s", "方案", &["p1"])])
            .expect("save");
        db.save_document(&old).expect("autosave");
        db.save_document(&old).expect("autosave");
        let back = db.load_slideshows(&old.id).expect("load");
        assert_eq!(back, vec![plan("s", "方案", &["p1"])], "自动保存不动方案");

        let other = Document::new("另一份", PageSize::A4_LANDSCAPE);
        db.insert_document(&other, SOURCE_BLANK).expect("insert");
        assert!(db.load_slideshows(&other.id).expect("load").is_empty());
    }

    #[test]
    fn saving_for_a_missing_document_is_rejected_without_writing() {
        let mut db = Database::open_in_memory().expect("memory db");
        let err = db
            .save_slideshows("ghost", &[plan("s", "方案", &["p1"])])
            .expect_err("no such document");
        assert_eq!(err.code(), "not_found");
        assert_eq!(row_count(&db), 0);
    }

    #[test]
    fn a_blank_document_with_saved_plans_is_not_untouched() {
        // 一笔没画的空白文档存了方案：关标签时不当作「没动过」删掉——方案会跟着文档一起没
        let mut db = Database::open_in_memory().expect("memory db");
        let doc = Document::new("未命名文档", PageSize::A4_LANDSCAPE);
        db.insert_document(&doc, SOURCE_BLANK).expect("insert");
        assert!(db.blank_document_is_untouched(&doc.id).expect("blank"));
        db.save_slideshows(&doc.id, &[plan("s1", "方案", &["p1"])])
            .expect("save");
        assert!(!db.blank_document_is_untouched(&doc.id).expect("has plans"));
    }

    #[test]
    fn a_failed_save_leaves_the_old_rows_untouched() {
        let mut db = Database::open_in_memory().expect("memory db");
        let doc = Document::new("季度复盘", PageSize::A4_LANDSCAPE);
        db.insert_document(&doc, SOURCE_BLANK).expect("insert");
        let before = vec![plan("s1", "原来的", &["p1"])];
        db.save_slideshows(&doc.id, &before).expect("save");
        // 让写入在中途失败：清空与写入在同一个事务里，失败就整体回滚
        db.conn
            .execute_batch(
                "CREATE TRIGGER block_slideshows BEFORE INSERT ON slideshows
                 BEGIN SELECT RAISE(ABORT, 'blocked'); END;",
            )
            .expect("trigger");
        let err = db
            .save_slideshows(&doc.id, &[plan("s2", "新的", &["p1", "p2"])])
            .expect_err("写入被挡住应报错");
        assert_eq!(err.code(), "database");
        assert_eq!(
            db.load_slideshows(&doc.id).expect("load"),
            before,
            "旧的方案原样还在（清空那一步也回滚了）"
        );
    }

    #[test]
    fn deleting_a_document_takes_its_plans_along() {
        let mut db = Database::open_in_memory().expect("memory db");
        let doc = Document::new("季度复盘", PageSize::A4_LANDSCAPE);
        db.insert_document(&doc, SOURCE_BLANK).expect("insert");
        db.save_slideshows(&doc.id, &[plan("s1", "方案", &["p1"])])
            .expect("save");
        db.delete_document(&doc.id).expect("delete");
        assert_eq!(row_count(&db), 0, "外键级联删除应带走它的方案");
    }

    #[test]
    fn corrupt_pages_json_is_reported_as_a_json_error() {
        let mut db = Database::open_in_memory().expect("memory db");
        let doc = Document::new("季度复盘", PageSize::A4_LANDSCAPE);
        db.insert_document(&doc, SOURCE_BLANK).expect("insert");
        db.save_slideshows(&doc.id, &[plan("s1", "方案", &["p1"])])
            .expect("save");
        db.conn
            .execute("UPDATE slideshows SET pages = '{oops'", [])
            .expect("corrupt");
        let err = db.load_slideshows(&doc.id).expect_err("坏 JSON 应报错");
        assert_eq!(err.code(), "json");
    }

    /// 临时目录下的库文件路径；父目录故意不存在，顺带验证打开时会自动创建。
    fn temp_db_path() -> std::path::PathBuf {
        std::env::temp_dir()
            .join(format!(
                "edraw-mage-slideshows-{}",
                uuid::Uuid::new_v4().simple()
            ))
            .join("data")
            .join(crate::database::DB_FILE_NAME)
    }

    #[test]
    fn plans_persist_across_reopen_and_old_files_get_the_table() {
        // 方案这一功能出现之前建的库：有 documents / pages，没有 slideshows 表
        let path = temp_db_path();
        std::fs::create_dir_all(path.parent().expect("data dir")).expect("mkdir");
        {
            let conn = rusqlite::Connection::open(&path).expect("old db");
            conn.execute_batch(
                "CREATE TABLE documents (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, active_page INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
                    open INTEGER NOT NULL DEFAULT 1, opened_at INTEGER NOT NULL DEFAULT 0,
                    source TEXT NOT NULL DEFAULT 'blank');
                 CREATE TABLE pages (
                    id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                    position INTEGER NOT NULL, name TEXT NOT NULL, width REAL NOT NULL, height REAL NOT NULL,
                    content TEXT NOT NULL);
                 INSERT INTO documents VALUES ('old', '旧文档', 0, 1, 1, 1, 0, 'blank');
                 INSERT INTO pages VALUES ('p1', 'old', 0, '页面-1', 842.0, 595.0, '[]');
                 PRAGMA user_version = 1;",
            )
            .expect("old schema");
        }

        // 打开即补上这张表：旧文档读出来一套方案都没有，文档本身照常读回
        let mut db = Database::open(&path).expect("upgrade");
        assert!(db.load_slideshows("old").expect("load").is_empty());
        assert_eq!(
            db.load_document("old").expect("load").map(|doc| doc.title),
            Some("旧文档".to_string())
        );
        db.save_slideshows("old", &[plan("s1", "汇报", &["p1", "p1"])])
            .expect("save");
        drop(db);

        // 关掉重开（等于重启应用）：方案还在
        let db = Database::open(&path).expect("reopen");
        assert_eq!(
            db.load_slideshows("old").expect("load"),
            vec![plan("s1", "汇报", &["p1", "p1"])]
        );
        // Windows 不许删还开着的文件：先丢掉连接，再清临时目录
        drop(db);
        crate::database::remove_temp_dir(
            path.parent().and_then(|p| p.parent()).expect("temp root"),
        );
    }
}
