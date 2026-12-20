use rusqlite::params;
use std::path::{Path, PathBuf};

use super::{schema, Database, DB_FILE_NAME, SOURCE_BLANK};
use crate::engine::model::{Document, Element, Page, PageSize, ShapeElement, ShapeKind};

fn sample_doc() -> Document {
    let mut doc = Document::new("季度复盘", PageSize::A4_LANDSCAPE);
    doc.pages[0].elements.push(Element::Shape(ShapeElement::new(
        40.0,
        30.0,
        120.0,
        60.0,
        ShapeKind::RoundedRectangle,
    )));
    doc.pages.push(Page::new(
        "页面-2",
        PageSize {
            width: 1920.0,
            height: 1080.0,
        },
    ));
    // 第二页开着「自动扩展」：这个标记也要原样落库、读回
    doc.pages[1].auto_expand = true;
    doc.active_page = 1;
    doc
}

/// 列表里每一份的（标题，是否开着），断言顺序用。
fn shape(docs: &[crate::engine::dto::DocumentMeta]) -> Vec<(&str, bool)> {
    docs.iter()
        .map(|doc| (doc.title.as_str(), doc.open))
        .collect()
}

fn page_count(db: &Database) -> i64 {
    db.conn
        .query_row("SELECT COUNT(*) FROM pages", [], |row| row.get(0))
        .expect("count pages")
}

/// 临时目录下的库文件路径。父目录故意不存在，顺带验证打开时会自动创建。
fn temp_db_path() -> PathBuf {
    std::env::temp_dir()
        .join(format!("edraw-mage-db-{}", uuid::Uuid::new_v4().simple()))
        .join("data")
        .join(DB_FILE_NAME)
}

/// `temp_db_path()` 对应的唯一临时根目录（`data/` 的上一层），测试结束时整个删掉。
fn temp_root(path: &Path) -> PathBuf {
    path.parent()
        .and_then(Path::parent)
        .expect("temp root")
        .to_path_buf()
}

#[test]
fn fresh_database_is_at_current_schema_version() {
    let db = Database::open_in_memory().expect("memory db");
    assert_eq!(
        schema::user_version(&db.conn).expect("version"),
        schema::SCHEMA_VERSION
    );
}

#[test]
fn document_roundtrips_with_pages_and_elements() {
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = sample_doc();
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");

    let back = db.load_document(&doc.id).expect("load").expect("document");
    assert_eq!(back, doc, "标题、页面顺序、活动页与元素都要原样读回");
}

#[test]
fn missing_document_loads_as_none() {
    let db = Database::open_in_memory().expect("memory db");
    assert_eq!(db.load_document("nope").expect("load"), None);
}

#[test]
fn inserting_the_same_document_twice_leaves_no_extra_rows() {
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = sample_doc();
    db.insert_document(&doc, SOURCE_BLANK)
        .expect("first insert");

    let err = db
        .insert_document(&doc, SOURCE_BLANK)
        .expect_err("主键冲突应报错");
    assert_eq!(err.code(), "database");
    assert_eq!(page_count(&db), 2, "第二次插入整体回滚，页面表不能多出行");
}

#[test]
fn deleting_a_document_removes_its_pages() {
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = sample_doc();
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");

    db.conn
        .execute("DELETE FROM documents WHERE id = ?1", params![doc.id])
        .expect("delete");
    assert_eq!(page_count(&db), 0, "外键级联删除应带走它的页面");
}

#[test]
fn file_database_persists_across_reopen_and_uses_wal() {
    let path = temp_db_path();
    let doc = sample_doc();
    {
        let mut db = Database::open(&path).expect("create file db");
        db.insert_document(&doc, SOURCE_BLANK).expect("insert");
    }
    assert!(path.exists(), "库文件应已落盘，父目录由打开方创建");

    let db = Database::open(&path).expect("reopen");
    assert_eq!(db.load_document(&doc.id).expect("load"), Some(doc));

    let mode: String = db
        .conn
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .expect("journal mode");
    assert_eq!(
        mode.to_ascii_lowercase(),
        "wal",
        "WAL 是库级属性，重开后应保持"
    );

    std::fs::remove_dir_all(temp_root(&path)).expect("cleanup");
}

#[test]
fn database_from_a_newer_app_is_rejected() {
    let path = temp_db_path();
    {
        let db = Database::open(&path).expect("create file db");
        schema::set_user_version(&db.conn, schema::SCHEMA_VERSION + 1).expect("bump version");
    }

    let err = Database::open(&path).expect_err("版本过新的库不应被旧应用打开");
    assert_eq!(err.code(), "database");
    assert!(err.to_string().contains("请先升级应用"), "{err}");

    std::fs::remove_dir_all(temp_root(&path)).expect("cleanup");
}

#[test]
fn corrupt_page_content_is_reported_as_json_error() {
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = sample_doc();
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");

    db.conn
        .execute("UPDATE pages SET content = '{oops'", [])
        .expect("corrupt");
    let err = db.load_document(&doc.id).expect_err("坏 JSON 应报错");
    assert_eq!(err.code(), "json");
}

#[test]
fn documents_are_listed_open_first_in_open_order() {
    let mut db = Database::open_in_memory().expect("memory db");
    let first = Document::new("第一份", PageSize::A4_LANDSCAPE);
    let second = Document::new("第二份", PageSize::A4_LANDSCAPE);
    let third = Document::new("第三份", PageSize::A4_LANDSCAPE);
    db.insert_document(&first, SOURCE_BLANK).expect("insert");
    db.insert_document(&second, "weekly").expect("insert");
    db.insert_document(&third, SOURCE_BLANK).expect("insert");
    db.set_document_open(&second.id, false).expect("close");

    let listed = db.list_documents().expect("list");
    // 开着的按打开先后排在前面，收起的跟在后面；页数、时间戳一并列出
    assert_eq!(
        shape(&listed),
        [("第一份", true), ("第三份", true), ("第二份", false)]
    );
    assert_eq!(listed[0].page_count, 1);
    assert!(listed[0].updated_at > 0);

    // 重新打开：排到标签条最后
    db.set_document_open(&second.id, true).expect("reopen");
    let listed = db.list_documents().expect("list");
    assert_eq!(
        shape(&listed),
        [("第一份", true), ("第三份", true), ("第二份", true)]
    );
    // 已经开着的再「打开」只是切过去看，先后不变
    db.set_document_open(&first.id, true).expect("switch");
    let again = db.list_documents().expect("list");
    assert_eq!(shape(&again), shape(&listed));

    // 启动恢复拿到最后打开的那一份；标签全收起就没有可恢复的
    let latest = db.latest_open_document().expect("latest").expect("open");
    assert_eq!(latest.id, second.id);
    for id in [&first.id, &second.id, &third.id] {
        db.set_document_open(id, false).expect("close");
    }
    assert_eq!(db.latest_open_document().expect("latest"), None);
}

#[test]
fn an_untouched_blank_document_is_told_apart_from_drawn_or_template_ones() {
    let mut db = Database::open_in_memory().expect("memory db");
    let blank = Document::new("未命名文档", PageSize::A4_LANDSCAPE);
    db.insert_document(&blank, SOURCE_BLANK).expect("insert");
    assert!(db.blank_document_is_untouched(&blank.id).expect("blank"));

    // 从模板来的文档有名字：哪怕页面是空的也不删
    let template = Document::new("订单处理流程", PageSize::A4_LANDSCAPE);
    assert!(template.pages[0].elements.is_empty());
    db.insert_document(&template, "order").expect("insert");
    assert!(!db
        .blank_document_is_untouched(&template.id)
        .expect("template"));

    // 画过东西的空白文档也不删
    let drawn = sample_doc();
    db.insert_document(&drawn, SOURCE_BLANK).expect("insert");
    assert!(!db.blank_document_is_untouched(&drawn.id).expect("drawn"));

    let err = db.blank_document_is_untouched("nope").expect_err("认不出");
    assert_eq!(err.code(), "not_found");
}

#[test]
fn deleting_through_the_dao_takes_the_pages_and_reports_missing_ids() {
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = sample_doc();
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");

    db.delete_document(&doc.id).expect("delete");
    assert_eq!(page_count(&db), 0, "页面随文档一并删掉");
    assert_eq!(db.load_document(&doc.id).expect("load"), None);
    assert_eq!(db.list_documents().expect("list").len(), 0);
    for err in [
        db.delete_document(&doc.id).expect_err("重复删除"),
        db.set_document_open(&doc.id, true)
            .expect_err("开不存在的文档"),
    ] {
        assert_eq!(err.code(), "not_found");
    }
}

#[test]
fn an_older_database_without_tab_columns_opens_with_everything_open() {
    // 多文档之前建的库：documents 表没有 open / opened_at / source 三列
    let path = temp_db_path();
    std::fs::create_dir_all(path.parent().expect("data dir")).expect("mkdir");
    {
        let conn = rusqlite::Connection::open(&path).expect("old db");
        conn.execute_batch(
            "CREATE TABLE documents (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, active_page INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
             CREATE TABLE pages (
                id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                position INTEGER NOT NULL, name TEXT NOT NULL, width REAL NOT NULL, height REAL NOT NULL,
                content TEXT NOT NULL);
             INSERT INTO documents VALUES ('old', '旧文档', 0, 1, 1);
             INSERT INTO pages VALUES ('p1', 'old', 0, '页面-1', 842.0, 595.0, '[]');
             PRAGMA user_version = 1;",
        )
        .expect("old schema");
    }

    let db = Database::open(&path).expect("upgrade");
    let listed = db.list_documents().expect("list");
    assert_eq!(listed.len(), 1);
    assert_eq!((listed[0].title.as_str(), listed[0].open), ("旧文档", true));
    assert!(db.blank_document_is_untouched("old").expect("blank"));
    assert_eq!(
        db.latest_open_document().expect("latest").map(|d| d.id),
        Some("old".into())
    );

    std::fs::remove_dir_all(temp_root(&path)).expect("cleanup");
}
