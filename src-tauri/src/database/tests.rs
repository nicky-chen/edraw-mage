use rusqlite::params;
use std::path::{Path, PathBuf};

use super::{schema, Database, DB_FILE_NAME};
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
    db.insert_document(&doc).expect("insert");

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
    db.insert_document(&doc).expect("first insert");

    let err = db.insert_document(&doc).expect_err("主键冲突应报错");
    assert_eq!(err.code(), "database");
    assert_eq!(page_count(&db), 2, "第二次插入整体回滚，页面表不能多出行");
}

#[test]
fn deleting_a_document_removes_its_pages() {
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = sample_doc();
    db.insert_document(&doc).expect("insert");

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
        db.insert_document(&doc).expect("insert");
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
    db.insert_document(&doc).expect("insert");

    db.conn
        .execute("UPDATE pages SET content = '{oops'", [])
        .expect("corrupt");
    let err = db.load_document(&doc.id).expect_err("坏 JSON 应报错");
    assert_eq!(err.code(), "json");
}
