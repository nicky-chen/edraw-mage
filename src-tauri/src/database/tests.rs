use rusqlite::params;
use std::path::{Path, PathBuf};

use super::{remove_temp_dir, schema, AssetRecord, Database, DB_FILE_NAME, SOURCE_BLANK};
use crate::engine::model::{
    AppliedTheme, BackgroundFit, BackgroundImage, DefaultLayer, Document, Element, ElementBase,
    ImageElement, Layer, LineJumpStyle, Page, PageSize, ShapeElement, ShapeKind,
};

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
    // 第二页带边框和标题与水印（页面装饰）：同样整份落库、读回
    doc.pages[1].frame = Some(crate::engine::decoration::PageFrame {
        border: Some(crate::engine::decoration::FrameBorder {
            sides: crate::engine::decoration::FrameSides::TopBottom,
            color: "#123456".to_string(),
            width: 1.5,
            dash: crate::engine::model::DashStyle::Dash,
            inset: 9.0,
        }),
        title: Some(crate::engine::decoration::FrameTitle {
            text: "流程说明".to_string(),
            position: crate::engine::decoration::TitlePosition::BottomRight,
            font_size: 12.0,
            color: "#515a6e".to_string(),
            date: Some(crate::engine::decoration::FrameDate::Today),
            author: "张三".to_string(),
        }),
    });
    // 第二页还有一张背景图：资源引用、摆放方式与原始显示尺寸一起落库
    doc.pages[1].background_image = Some(BackgroundImage {
        asset_id: "asset-bg".to_string(),
        fit: BackgroundFit::Tile,
        width: 320.0,
        height: 180.0,
    });
    doc.pages[1].watermark = Some(crate::engine::decoration::Watermark {
        text: "草稿".to_string(),
        color: "#8c95a6".to_string(),
        opacity: 15.0,
        font_size: 48.0,
        rotation: -45.0,
        layout: crate::engine::decoration::WatermarkLayout::Tile,
    });
    // 第二页还有一组页面级的样式规则：同样整份落库、读回
    doc.pages[1].style_rules = Some(vec![crate::engine::style_rules::StyleRule {
        field: "state".into(),
        op: crate::engine::style_rules::RuleOperator::Equals,
        value: "done".into(),
        style: crate::engine::style_rules::RuleStyle {
            fill: Some("#2e7d32".into()),
            ..Default::default()
        },
        scale: None,
    }]);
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
/// 删之前先 `drop` 掉手里开过这个库的 `Database` / `EngineState`：Windows 不许删还开着的文件
/// （macOS 上删得掉，所以漏掉只会在 Windows 的 CI 上红）。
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
fn a_damaged_decoration_column_still_opens_the_page() {
    // 页面装饰列的内容损坏：按没有算（记一条日志），页面上的元素内容照常读回
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = sample_doc();
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");
    let page_id = doc.pages[1].id.clone();
    db.conn
        .execute(
            "UPDATE pages SET frame = ?2, watermark = ?2 WHERE id = ?1",
            params![page_id, "not json"],
        )
        .expect("写坏值");
    let back = db.load_document(&doc.id).expect("load").expect("document");
    assert_eq!(back.pages[1].frame, None);
    assert_eq!(back.pages[1].watermark, None);
    assert_eq!(back.pages[0].elements.len(), 1, "元素内容不受影响");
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

    // Windows 不许删还开着的文件：先把手里的连接丢掉，再清临时目录
    drop(db);
    remove_temp_dir(&temp_root(&path));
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

    remove_temp_dir(&temp_root(&path));
}

#[test]
fn corrupt_page_content_is_recovered_instead_of_blocking_the_document() {
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = sample_doc();
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");

    // 一个完整元素都扫不出来的坏 JSON：页面空着打开，记一条给用户看，不再报错拦住整份文档
    db.conn
        .execute("UPDATE pages SET content = '{oops'", [])
        .expect("corrupt");
    let loaded = db
        .load_document(&doc.id)
        .expect("坏 JSON 不让文档打不开")
        .expect("文档还在");
    // 样例文档有两页，两页都写坏了：各记一条
    assert!(loaded.pages.iter().all(|page| page.elements.is_empty()));
    assert_eq!(
        loaded.repair_notes,
        [
            "「页面-1」页面内容不完整（可能写到一半中断）",
            "「页面-2」页面内容不完整（可能写到一半中断）",
        ]
    );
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
fn scratchpad_tags_and_sections_survive_a_file_reopen() {
    use crate::engine::model::DocumentSection;
    let path = temp_db_path();
    std::fs::create_dir_all(path.parent().expect("data dir")).expect("mkdir");
    let id;
    {
        let mut db = Database::open(&path).expect("open");
        let mut doc = Document::new("持久化", PageSize::A4_LANDSCAPE);
        doc.sections.push(DocumentSection {
            id: "s1".to_string(),
            name: "第一节".to_string(),
        });
        doc.pages[0].section_id = Some("s1".to_string());
        doc.pages[0]
            .collapsed_groups
            .push(crate::engine::model::CollapsedGroup {
                group_id: "g1".to_string(),
                bounds: crate::engine::geom::Bounds::from_rect(1.0, 2.0, 30.0, 20.0),
            });
        doc.pages[0].steps.push(crate::engine::model::PageStep {
            ids: vec!["a".to_string(), "b".to_string()],
        });
        // 钻取子组登记：随页面落库
        doc.pages[0]
            .nested_groups
            .push(crate::engine::model::NestedGroup {
                group: "table-1".to_string(),
                parent: "g1".to_string(),
            });
        id = doc.id.clone();
        db.insert_document(&doc, SOURCE_BLANK).expect("insert");
        db.set_document_tags(&id, &["设计".to_string(), "归档".to_string()])
            .expect("tags");
        let scratch = db.add_scratch("[{\"type\":\"shape\"}]").expect("scratch");
        assert!(!scratch.is_empty());
    }
    {
        let db = Database::open(&path).expect("reopen");
        let docs = db.list_documents().expect("list");
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].tags, vec!["设计".to_string(), "归档".to_string()]);
        let doc = db.load_document(&id).expect("load").expect("存在");
        assert_eq!(doc.sections.len(), 1);
        assert_eq!(doc.sections[0].name, "第一节");
        assert_eq!(doc.pages[0].section_id.as_deref(), Some("s1"));
        assert_eq!(doc.pages[0].collapsed_groups.len(), 1);
        assert_eq!(doc.pages[0].collapsed_groups[0].group_id, "g1");
        assert_eq!(doc.pages[0].steps.len(), 1);
        assert_eq!(doc.pages[0].steps[0].ids, vec!["a", "b"]);
        assert_eq!(
            doc.pages[0].nested_groups,
            vec![crate::engine::model::NestedGroup {
                group: "table-1".to_string(),
                parent: "g1".to_string(),
            }]
        );
        let scratch = db.list_scratch().expect("scratch list");
        assert_eq!(scratch.len(), 1);
        assert_eq!(scratch[0].data, "[{\"type\":\"shape\"}]");
    }
    let root = temp_root(&path);
    remove_temp_dir(&root);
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
    assert!(!db.blank_document_is_untouched("old").expect("blank"));
    assert_eq!(
        db.latest_open_document().expect("latest").map(|d| d.id),
        Some("old".into())
    );

    // Windows 不许删还开着的文件：先把手里的连接丢掉，再清临时目录
    drop(db);
    remove_temp_dir(&temp_root(&path));
}

// ---- 图片资源 ----

/// 一小段 PNG 文件头（库不校验图片内容，只是给资源一点字节）。
const PNG_BYTES: &[u8] = &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

fn asset(id: &str) -> AssetRecord {
    AssetRecord {
        id: id.to_string(),
        mime: "image/png".to_string(),
        width: 400,
        height: 300,
        data: PNG_BYTES.to_vec(),
    }
}

/// 一份只带一张图片的文档（图片元素引用 `asset_id`）。
fn doc_with_image(title: &str, asset_id: &str) -> Document {
    let mut doc = Document::new(title, PageSize::A4_LANDSCAPE);
    let mut image = ImageElement::new(
        ElementBase::new(40.0, 30.0, 300.0, 225.0),
        asset_id,
        "image/png",
        400,
        300,
        "a.png",
    );
    image.base.id = format!("img-{asset_id}");
    doc.pages[0].elements.push(Element::Image(image));
    doc
}

#[test]
fn an_older_database_file_gets_the_assets_table_on_open() {
    let path = temp_db_path();
    {
        // 图片元素之前建出来的库：版本号相同，只是没有 assets 表
        let old = Database::open(&path).expect("create db");
        old.conn
            .execute_batch("DROP TABLE assets;")
            .expect("模拟旧库");
    }
    let mut db = Database::open(&path).expect("reopen");
    // 未上线阶段不升版：靠幂等建表语句把缺的表补上
    assert_eq!(
        schema::user_version(&db.conn).expect("version"),
        schema::SCHEMA_VERSION
    );
    db.insert_asset(&asset("a1")).expect("insert");
    assert_eq!(
        db.load_asset("a1").expect("load"),
        Some(asset("a1")),
        "升级后的库能照常读写资源"
    );
    // 文档那一侧的老表没动
    let doc = sample_doc();
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");
    assert_eq!(db.load_document(&doc.id).expect("load"), Some(doc));

    // Windows 不许删还开着的文件：先把手里的连接丢掉，再清临时目录
    drop(db);
    remove_temp_dir(&temp_root(&path));
}

#[test]
fn image_bytes_survive_in_a_file_database_across_reopen() {
    let path = temp_db_path();
    let doc = doc_with_image("带图的文档", "a1");
    {
        let mut db = Database::open(&path).expect("create file db");
        db.insert_document(&doc, SOURCE_BLANK).expect("insert");
        db.insert_asset(&asset("a1")).expect("insert");
        // 元素只存引用：页面内容里是 asset_id，没有图片字节
        let content: String = db
            .conn
            .query_row(
                "SELECT content FROM pages WHERE document_id = ?1",
                params![doc.id],
                |row| row.get(0),
            )
            .expect("content");
        assert!(content.contains("\"asset_id\":\"a1\""), "{content}");
        assert!(content.len() < 400, "页面内容里不该有图片字节：{content}");
        // 资源有人引用：清理不动它
        assert_eq!(db.prune_unreferenced_assets().expect("prune"), 0);
    }
    // 重开：文档里的元素与它引用的字节都还在
    let db = Database::open(&path).expect("reopen");
    assert_eq!(db.load_document(&doc.id).expect("load"), Some(doc));
    assert_eq!(db.load_asset("a1").expect("load"), Some(asset("a1")));

    // Windows 不许删还开着的文件：先把手里的连接丢掉，再清临时目录
    drop(db);
    remove_temp_dir(&temp_root(&path));
}

#[test]
fn deleting_a_document_then_pruning_drops_only_the_assets_nobody_references() {
    let mut db = Database::open_in_memory().expect("memory db");
    // 文档甲引用 a、文档乙引用 b；c 是孤儿（资源存进去了、文档那一步没成的）
    let first = doc_with_image("甲", "a");
    let second = doc_with_image("乙", "b");
    db.insert_document(&first, SOURCE_BLANK).expect("insert");
    db.insert_document(&second, SOURCE_BLANK).expect("insert");
    for id in ["a", "b", "c"] {
        db.insert_asset(&asset(id)).expect("insert");
    }
    // 只清一次：收走孤儿，页面还引用着的两个都在
    assert_eq!(db.prune_unreferenced_assets().expect("prune"), 1);
    assert_eq!(db.load_asset("c").expect("load"), None);
    let mut referenced = db.referenced_asset_ids().expect("referenced");
    referenced.sort();
    assert_eq!(referenced, ["a", "b"]);

    // 删掉文档甲：它的页面级联删除；a 现在没人引用，清理收走；乙的 b 还在
    db.delete_document(&first.id).expect("delete");
    assert_eq!(db.load_document(&first.id).expect("load"), None);
    assert_eq!(
        db.load_asset("a").expect("load"),
        Some(asset("a")),
        "删文档不直接删资源"
    );
    assert_eq!(db.prune_unreferenced_assets().expect("prune"), 1);
    assert_eq!(db.load_asset("a").expect("load"), None);
    assert_eq!(db.load_asset("b").expect("load"), Some(asset("b")));
    assert_eq!(db.load_document(&second.id).expect("load"), Some(second));
    // 再清一次：没有可收的了
    assert_eq!(db.prune_unreferenced_assets().expect("prune"), 0);

    // 文档不存在
    let err = db.delete_document("ghost").expect_err("no such doc");
    assert_eq!(err.code(), "not_found");
}

// ---- 图层 ----

fn rect(id: &str, layer: Option<&str>) -> Element {
    let mut element = Element::Shape(ShapeElement::new(
        40.0,
        30.0,
        120.0,
        60.0,
        ShapeKind::Rectangle,
    ));
    if let Element::Shape(shape) = &mut element {
        shape.base.id = id.to_string();
        shape.base.layer_id = layer.map(str::to_string);
    }
    element
}

fn layer(id: &str, name: &str, visible: bool, locked: bool) -> Layer {
    Layer {
        printable: None,
        id: id.to_string(),
        name: name.to_string(),
        visible,
        locked,
    }
}

/// 两页：第一页有两个图层（一层藏着、一层锁定）、默认层锁了、当前层是 `a`；第二页没动过图层。
fn layered_doc() -> Document {
    let mut doc = Document::new("带图层", PageSize::A4_LANDSCAPE);
    let page = &mut doc.pages[0];
    page.layers = vec![
        layer("a", "标注", true, false),
        layer("b", "底稿", false, true),
    ];
    page.default_layer.locked = true;
    page.active_layer = Some("a".to_string());
    page.elements = vec![
        rect("d", None),
        rect("b1", Some("b")),
        rect("a1", Some("a")),
    ];
    doc.pages.push(Page::new("页面-2", PageSize::A4_PORTRAIT));
    doc.pages[1].elements.push(rect("p2", None));
    doc
}

fn layers_column(db: &Database, page_id: &str) -> Option<String> {
    db.conn
        .query_row(
            "SELECT layers FROM pages WHERE id = ?1",
            params![page_id],
            |row| row.get(0),
        )
        .expect("layers column")
}

#[test]
fn document_with_layers_roundtrips_through_the_database() {
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = layered_doc();
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");

    let back = db.load_document(&doc.id).expect("load").expect("document");
    assert_eq!(
        back, doc,
        "图层、默认层的状态、当前层与元素所在的层都要原样读回"
    );
    let stored = layers_column(&db, &doc.pages[0].id).expect("动过图层的页面写 layers 列");
    assert!(
        stored.contains("\"标注\"") && stored.contains("\"active_layer\":\"a\""),
        "{stored}"
    );
    assert_eq!(
        layers_column(&db, &doc.pages[1].id),
        None,
        "没动过图层的页面这一列留空，与旧版本的行一样"
    );

    // 自动保存走的是整组替换：改完图层再落库，读回的也是改后的样子
    let mut doc = back;
    {
        let page = &mut doc.pages[0];
        page.layers.remove(0);
        if let Element::Shape(shape) = &mut page.elements[2] {
            shape.base.layer_id = None;
        }
        page.default_layer.visible = false;
        page.active_layer = None;
    }
    db.save_document(&doc).expect("save");
    assert_eq!(
        db.load_document(&doc.id).expect("load"),
        Some(doc),
        "删层、改默认层的可见性之后读回的要与内存里一致"
    );
}

#[test]
fn database_without_the_layers_column_is_upgraded_in_place() {
    // 加这一列之前的库：建表语句里没有 layers，版本号已经是 1
    let conn = rusqlite::Connection::open_in_memory().expect("memory db");
    let old_element = serde_json::to_string(&vec![rect("old", None)]).expect("json");
    conn.execute_batch(
        "CREATE TABLE documents (
            id          TEXT PRIMARY KEY,
            title       TEXT NOT NULL,
            active_page INTEGER NOT NULL DEFAULT 0,
            created_at  INTEGER NOT NULL,
            updated_at  INTEGER NOT NULL
        );
        CREATE TABLE pages (
            id          TEXT PRIMARY KEY,
            document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            position    INTEGER NOT NULL,
            name        TEXT NOT NULL,
            width       REAL NOT NULL,
            height      REAL NOT NULL,
            content     TEXT NOT NULL,
            background  TEXT,
            auto_expand INTEGER NOT NULL DEFAULT 0,
            UNIQUE (document_id, position)
        );
        PRAGMA user_version = 1;",
    )
    .expect("old schema");
    conn.execute(
        "INSERT INTO documents (id, title, active_page, created_at, updated_at) VALUES ('old', '旧文档', 0, 1, 1)",
        [],
    )
    .expect("old document");
    conn.execute(
        "INSERT INTO pages (id, document_id, position, name, width, height, content, auto_expand)
         VALUES ('old-page', 'old', 0, '页面-1', 800, 600, ?1, 1)",
        params![old_element],
    )
    .expect("old page");

    // 打开时的迁移：不升版本号，补上 layers 列，旧行原样还在
    schema::migrate(&conn).expect("migrate");
    assert_eq!(
        schema::user_version(&conn).expect("version"),
        schema::SCHEMA_VERSION
    );
    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(pages)")
        .expect("table info")
        .query_map([], |row| row.get(1))
        .expect("columns")
        .filter_map(Result::ok)
        .collect();
    assert!(columns.iter().any(|name| name == "layers"), "{columns:?}");
    let db = Database { conn };
    assert_eq!(page_count(&db), 1, "升级不会动已有的行");

    let doc = db
        .load_document("old")
        .expect("load")
        .expect("old document");
    assert_eq!(doc.title, "旧文档");
    let page = &doc.pages[0];
    assert!(page.auto_expand, "升级不动其它的列");
    assert_eq!(
        page.elements,
        vec![rect("old", None)],
        "旧页面的元素都读回来"
    );
    assert!(
        page.layers.is_empty()
            && page.default_layer == DefaultLayer::default()
            && page.active_layer.is_none(),
        "旧页面读回来是没有图层的页面：一切都在默认层"
    );

    // 升级后的库照常读写带图层的文档
    let mut db = db;
    let layered = layered_doc();
    db.insert_document(&layered, SOURCE_BLANK)
        .expect("insert layered");
    assert_eq!(
        db.load_document(&layered.id).expect("load"),
        Some(layered),
        "旧文档与新文档可以并存"
    );
    assert_eq!(db.load_document("old").expect("load"), Some(doc));
}

// ---- 跳线样式 ----

#[test]
fn line_jump_style_is_stored_per_page_and_survives_reopen() {
    let mut doc = sample_doc();
    doc.pages[0].line_jump = Some(LineJumpStyle::Arc);
    doc.pages[1].line_jump = Some(LineJumpStyle::Gap);
    doc.pages[1].setup = Some(crate::engine::model::PageSetup {
        scale: 20,
        rule: crate::engine::model::JumpRule::Earlier,
        paper: Some("letterSmall".into()),
    });
    let mut db = Database::open_in_memory().expect("memory db");
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");

    // 库里存的是样式名
    let names: Vec<(String, Option<String>)> = db
        .conn
        .prepare("SELECT id, line_jump FROM pages ORDER BY position")
        .expect("prepare")
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("rows")
        .collect::<Result<_, _>>()
        .expect("collect");
    assert_eq!(
        names,
        vec![
            (doc.pages[0].id.clone(), Some("arc".to_string())),
            (doc.pages[1].id.clone(), Some("gap".to_string())),
        ]
    );
    let back = db.load_document(&doc.id).expect("load").expect("document");
    assert_eq!(back, doc, "跳线样式随页面原样读回");

    // 改回不画：全量落库后读回是没有样式，库里是空值
    doc.pages[1].line_jump = None;
    db.save_document(&doc).expect("save");
    let back = db.load_document(&doc.id).expect("load").expect("document");
    assert_eq!(back, doc);
    assert_eq!(back.pages[1].line_jump, None);
    assert_eq!(back.pages[0].line_jump, Some(LineJumpStyle::Arc));
}

#[test]
fn pages_from_before_line_jump_read_back_as_no_style() {
    // 跳线样式出现之前建的库：pages 表没有 line_jump 列，页面读回来按不画；升过级的库照样能存能读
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
                content TEXT NOT NULL, background TEXT, auto_expand INTEGER NOT NULL DEFAULT 0);
             INSERT INTO documents VALUES ('old', '旧文档', 0, 1, 1);
             INSERT INTO pages VALUES ('p1', 'old', 0, '页面-1', 842.0, 595.0, '[]', NULL, 1);
             PRAGMA user_version = 1;",
        )
        .expect("old schema");
    }

    let mut db = Database::open(&path).expect("upgrade");
    let mut doc = db.load_document("old").expect("load").expect("document");
    assert_eq!(doc.pages[0].line_jump, None, "旧库的页面没有跳线样式");
    assert!(doc.pages[0].auto_expand);

    doc.pages[0].line_jump = Some(LineJumpStyle::Gap);
    db.save_document(&doc).expect("save");
    let back = db.load_document("old").expect("load").expect("document");
    assert_eq!(back, doc);

    // Windows 不许删还开着的文件：先把手里的连接丢掉，再清临时目录
    drop(db);
    remove_temp_dir(&temp_root(&path));
}

#[test]
fn an_older_database_without_theme_columns_opens_and_records_themes() {
    // 主题落库之前建的库：documents 表有标签条的几列，但没有 theme / theme_scheme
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
             INSERT INTO documents VALUES ('old', '旧文档', 0, 1, 1, 1, 1, 'blank');
             INSERT INTO pages VALUES ('p1', 'old', 0, '页面-1', 842.0, 595.0, '[]');
             PRAGMA user_version = 1;",
        )
        .expect("old schema");
    }

    // 打开时补上两列；旧文档读出来是「没套过主题」
    let mut db = Database::open(&path).expect("upgrade");
    let old = db.load_document("old").expect("load").expect("旧文档");
    assert_eq!(old.theme, None);
    let columns: Vec<String> = db
        .conn
        .prepare("PRAGMA table_info(documents)")
        .expect("columns")
        .query_map([], |row| row.get::<_, String>(1))
        .expect("columns")
        .filter_map(Result::ok)
        .collect();
    assert!(columns.contains(&"theme".to_string()), "补上 theme 列");
    assert!(
        columns.contains(&"theme_scheme".to_string()),
        "补上 theme_scheme 列"
    );

    // 旧文档套上主题并保存：重新打开库文件还在
    let mut doc = old;
    doc.theme = Some(AppliedTheme {
        id: "rose".to_string(),
        scheme: 1,
    });
    db.save_document(&doc).expect("save");
    drop(db);
    let db = Database::open(&path).expect("reopen");
    let theme = db
        .load_document("old")
        .expect("load")
        .expect("旧文档")
        .theme
        .expect("重开后主题还在");
    assert_eq!((theme.id.as_str(), theme.scheme), ("rose", 1));

    // Windows 不许删还开着的文件：先把手里的连接丢掉，再清临时目录
    drop(db);
    remove_temp_dir(&temp_root(&path));
}

#[test]
fn a_broken_theme_row_reads_as_no_theme_or_the_first_scheme() {
    // 库里的行被写坏了：主题标识是空串按没套过算；方案下标是负数或超出 u32 按第 0 组算，不让文档打不开
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = sample_doc();
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");
    for (theme, scheme, expected) in [
        ("", 3_i64, None),
        ("warm", -1_i64, Some(("warm", 0_u32))),
        ("warm", 5_000_000_000_i64, Some(("warm", 0))),
    ] {
        db.conn
            .execute(
                "UPDATE documents SET theme = ?2, theme_scheme = ?3 WHERE id = ?1",
                params![doc.id, theme, scheme],
            )
            .expect("corrupt theme");
        let loaded = db.load_document(&doc.id).expect("load").expect("document");
        assert_eq!(
            loaded.theme.map(|theme| (theme.id, theme.scheme)),
            expected.map(|(id, scheme)| (id.to_string(), scheme)),
            "theme={theme:?} scheme={scheme}"
        );
    }
}

// ---- 阴影与填充的种类扩展：落库往返 ----

#[test]
fn pattern_fills_and_every_shadow_kind_roundtrip_through_the_database() {
    use crate::engine::model::{Fill, Shadow, ShadowKind, TileStyle};
    // 页面以 JSON 落库：新字段（填充的 tile、阴影的 shadow_kind）原样写出去、原样读回来。
    // 表结构不用动（没有新表、新列）。
    let mut db = Database::open_in_memory().expect("memory db");
    let mut doc = sample_doc();
    let mut patterned = ShapeElement::new(40.0, 120.0, 120.0, 60.0, ShapeKind::Rectangle);
    patterned.style.fill = Fill::pattern(TileStyle::Brick, "#191919", "#fff8ef");
    patterned.style.shadow = Some(Shadow {
        shadow_kind: ShadowKind::Inner,
        blur: 5.0,
        ..Shadow::default()
    });
    doc.pages[0].elements.push(Element::Shape(patterned));
    let mut textured = ShapeElement::new(40.0, 200.0, 120.0, 60.0, ShapeKind::Ellipse);
    textured.style.fill = Fill::texture(TileStyle::Weave, "#515a6e", "#f4f4f4");
    textured.style.shadow = Some(Shadow {
        shadow_kind: ShadowKind::Perspective,
        ..Shadow::default()
    });
    doc.pages[0].elements.push(Element::Shape(textured));
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");
    assert_eq!(
        schema::user_version(&db.conn).expect("version"),
        schema::SCHEMA_VERSION
    );

    let back = db.load_document(&doc.id).expect("load").expect("document");
    assert_eq!(back, doc, "图案 / 纹理与阴影的种类都要原样读回");

    // 旧版本写下的行：没有 shadow_kind 与 tile 两个字段，照样读得进来——阴影是向外投影，
    // 缺了单元数据的图案填充还在（渲染时退回前景色的单色，内容不丢）
    let mut legacy = serde_json::to_value(&doc.pages[0].elements).expect("serialize");
    for index in [1usize, 2] {
        let shape = &mut legacy.as_array_mut().expect("array")[index];
        shape["style"]["shadow"]
            .as_object_mut()
            .expect("shadow")
            .remove("shadow_kind");
        shape["style"]["fill"]
            .as_object_mut()
            .expect("fill")
            .remove("tile");
    }
    db.conn
        .execute(
            "UPDATE pages SET content = ?1 WHERE document_id = ?2 AND position = 0",
            params![legacy.to_string(), doc.id],
        )
        .expect("rewrite as legacy");
    let back = db.load_document(&doc.id).expect("load").expect("document");
    let shapes: Vec<&ShapeElement> = back.pages[0]
        .elements
        .iter()
        .filter_map(|element| match element {
            Element::Shape(shape) => Some(shape),
            _ => None,
        })
        .collect();
    assert_eq!(shapes.len(), 3);
    for shape in &shapes[1..] {
        assert_eq!(
            shape.style.shadow.as_ref().map(|shadow| shadow.shadow_kind),
            Some(ShadowKind::Outer),
            "旧版本的阴影都是向外投影"
        );
        assert!(shape.style.fill.tile.is_none());
    }
    assert_eq!(
        shapes[1].style.fill.kind,
        crate::engine::model::FillKind::Pattern
    );
    assert_eq!(shapes[1].style.fill.color.as_deref(), Some("#191919"));
}

#[test]
fn page_only_edits_and_background_assets_survive_reopen_and_cleanup() {
    let path = temp_db_path();
    let mut doc = Document::new("草稿", PageSize::A4_LANDSCAPE);
    {
        let mut db = Database::open(&path).unwrap();
        db.insert_document(&doc, SOURCE_BLANK).unwrap();
        doc.pages[0].name = "改名".into();
        db.save_document(&doc).unwrap();
        assert!(!db.blank_document_is_untouched(&doc.id).unwrap());
        doc.pages[0].name = "页面-1".into();
        db.save_document(&doc).unwrap();
        assert!(!db.blank_document_is_untouched(&doc.id).unwrap());
        db.insert_asset(&asset("bg")).unwrap();
        doc.pages[0].background_image = Some(BackgroundImage {
            asset_id: "bg".into(),
            fit: BackgroundFit::Center,
            width: 20.,
            height: 10.,
        });
        db.save_document(&doc).unwrap();
    }
    let mut db = Database::open(&path).unwrap();
    assert!(!db.blank_document_is_untouched(&doc.id).unwrap());
    assert_eq!(db.prune_unreferenced_assets().unwrap(), 0);
    assert_eq!(db.load_asset("bg").unwrap(), Some(asset("bg")));
    assert_eq!(db.load_document(&doc.id).unwrap().as_ref(), Some(&doc));
    doc.pages[0].background_image = None;
    db.save_document(&doc).unwrap();
    assert_eq!(db.prune_unreferenced_assets().unwrap(), 1);
    drop(db);
    remove_temp_dir(&temp_root(&path));
}

#[test]
fn sparse_writes_survive_reopen_abort_and_page_compaction() {
    use crate::engine::history::Revision;
    let mut db = Database::open_in_memory().unwrap();
    let mut doc = sample_doc();
    let page = &mut doc.pages[0];
    for x in 0..250 {
        page.elements.push(Element::Shape(ShapeElement::new(
            x as f64,
            0.,
            1.,
            1.,
            ShapeKind::Rectangle,
        )));
    }
    let id = page.id.clone();
    db.insert_document(&doc, SOURCE_BLANK).unwrap();
    let base = |db: &Database| {
        db.conn
            .query_row("SELECT content FROM pages WHERE id=?1", [&id], |r| {
                r.get::<_, String>(0)
            })
            .unwrap()
    };
    let snapshot = base(&db);
    let write = Revision::Elements(id.clone(), vec![39]);
    for x in [777., 888.] {
        let Element::Shape(s) = &mut doc.pages[0].elements[39] else {
            unreachable!()
        };
        s.base.x = x;
        db.save_revision(&doc, Some(&write)).unwrap();
        assert_eq!(db.load_document(&doc.id).unwrap().unwrap(), doc);
        assert_eq!(base(&db), snapshot);
    }
    let before = doc.clone();
    doc.title = "未提交".into();
    db.conn.execute_batch("CREATE TRIGGER reject_delta BEFORE INSERT ON page_edits BEGIN SELECT RAISE(ABORT,'reject'); END;").unwrap();
    assert!(db.save_revision(&doc, Some(&write)).is_err());
    assert_eq!(db.load_document(&doc.id).unwrap().unwrap(), before);
    doc.pages[0].elements.remove(2);
    db.save_revision(&doc, Some(&Revision::Page(id.clone())))
        .unwrap();
    assert_ne!(base(&db), snapshot);
    assert_eq!(db.load_document(&doc.id).unwrap().unwrap(), doc);
}

#[test]
fn an_older_database_without_style_rules_opens_and_saves_rules() {
    // 样式规则落库之前建的库：pages 表没有 style_rules 列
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
             INSERT INTO documents VALUES ('old', '旧文档', 0, 1, 1, 1, 1, 'blank');
             INSERT INTO pages VALUES ('p1', 'old', 0, '页面-1', 842.0, 595.0, '[]');
             PRAGMA user_version = 1;",
        )
        .expect("old schema");
    }

    // 打开时补上这一列；旧文档读出来是「没有规则」
    let mut db = Database::open(&path).expect("upgrade");
    let mut doc = db.load_document("old").expect("load").expect("旧文档");
    assert_eq!(doc.pages[0].style_rules, None, "旧库的页面没有样式规则");
    let columns: Vec<String> = db
        .conn
        .prepare("PRAGMA table_info(pages)")
        .expect("columns")
        .query_map([], |row| row.get::<_, String>(1))
        .expect("列")
        .collect::<Result<_, _>>()
        .expect("列名");
    assert!(columns.iter().any(|name| name == "style_rules"));

    // 写一组规则、存回去、读出来一致；清空之后列里不留空数组
    doc.pages[0].style_rules = Some(vec![crate::engine::style_rules::StyleRule {
        field: "load".into(),
        op: crate::engine::style_rules::RuleOperator::Scale,
        value: String::new(),
        style: Default::default(),
        scale: Some(crate::engine::style_rules::ColorScale {
            min: 0.0,
            max: 100.0,
            colors: vec!["#ffffff".into(), "#d32f2f".into()],
            target: crate::engine::style_rules::RuleTarget::Fill,
        }),
    }]);
    db.save_document(&doc).expect("save");
    let back = db.load_document("old").expect("load").expect("document");
    assert_eq!(back, doc);
    let stored: Option<String> = db
        .conn
        .query_row("SELECT style_rules FROM pages WHERE id = 'p1'", [], |r| {
            r.get(0)
        })
        .expect("column");
    assert!(stored.as_deref().is_some_and(|json| json.contains("scale")));

    doc.pages[0].style_rules = None;
    db.save_document(&doc).expect("save");
    let back = db.load_document("old").expect("load").expect("document");
    assert_eq!(back, doc);

    // Windows 不许删还开着的文件：先把手里的连接丢掉，再清临时目录
    drop(db);
    remove_temp_dir(&temp_root(&path));
}

#[test]
fn drill_subgroups_are_stored_per_page_and_an_older_database_gets_the_column() {
    use crate::engine::history::Revision;
    use crate::engine::model::NestedGroup;
    use rusqlite::OptionalExtension as _;
    // 内存库：登记写进去、读回来一致；没有登记的页面列里是空值（不留空数组）
    let mut db = Database::open_in_memory().expect("memory db");
    let mut doc = Document::new("钻取", PageSize::A4_LANDSCAPE);
    doc.pages[0].nested_groups.push(NestedGroup {
        group: "table-1".to_string(),
        parent: "group-9".to_string(),
    });
    doc.pages.push(Page::new("页面-2", PageSize::A4_LANDSCAPE));
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");
    let back = db.load_document(&doc.id).expect("load").expect("存在");
    assert_eq!(back.pages[0].nested_groups, doc.pages[0].nested_groups);
    assert!(back.pages[1].nested_groups.is_empty());
    let stored: Option<Option<String>> = db
        .conn
        .query_row(
            "SELECT nested_groups FROM pages WHERE id = ?1",
            [&doc.pages[1].id],
            |r| r.get(0),
        )
        .optional()
        .expect("column");
    assert_eq!(stored.flatten(), None, "没有登记的页面列里是空值");
    // 整页那一步的差量落库（`Revision::Page`：删行重插）也带上它
    db.save_revision(&doc, Some(&Revision::Page(doc.pages[0].id.clone())))
        .expect("save revision");
    let back = db.load_document(&doc.id).expect("load").expect("存在");
    assert_eq!(back.pages[0].nested_groups.len(), 1);

    // 钻取子组落库之前建的开发库：pages 表没有 nested_groups 列，打开时补上；旧页面读出来是没有登记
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
                content TEXT NOT NULL, collapsed_groups TEXT, steps TEXT);
             INSERT INTO documents VALUES ('old', '旧文档', 0, 1, 1, 1, 1, 'blank');
             INSERT INTO pages VALUES ('p1', 'old', 0, '页面-1', 842.0, 595.0, '[]', NULL, NULL);
             PRAGMA user_version = 1;",
        )
        .expect("old schema");
    }
    let mut db = Database::open(&path).expect("upgrade");
    let mut doc = db.load_document("old").expect("load").expect("旧文档");
    assert!(doc.pages[0].nested_groups.is_empty(), "旧库的页面没有登记");
    let columns: Vec<String> = db
        .conn
        .prepare("PRAGMA table_info(pages)")
        .expect("columns")
        .query_map([], |row| row.get::<_, String>(1))
        .expect("列")
        .collect::<Result<_, _>>()
        .expect("列名");
    assert!(columns.iter().any(|name| name == "nested_groups"));
    assert_eq!(
        schema::user_version(&db.conn).expect("版本"),
        1,
        "补列不升版本号"
    );
    // 登记一条、存回去、读出来一致；清掉之后列里不留空数组
    doc.pages[0].nested_groups.push(NestedGroup {
        group: "table-1".to_string(),
        parent: "group-9".to_string(),
    });
    db.save_document(&doc).expect("save");
    let back = db.load_document("old").expect("load").expect("document");
    assert_eq!(back, doc);
    doc.pages[0].nested_groups.clear();
    db.save_document(&doc).expect("save");
    let back = db.load_document("old").expect("load").expect("document");
    assert_eq!(back, doc);
    let stored: Option<String> = db
        .conn
        .query_row("SELECT nested_groups FROM pages WHERE id = 'p1'", [], |r| {
            r.get(0)
        })
        .expect("column");
    assert_eq!(stored, None);
    // Windows 不许删还开着的文件：先把手里的连接丢掉，再清临时目录
    drop(db);
    remove_temp_dir(&temp_root(&path));
}

#[test]
fn a_scratchpad_entry_keeps_the_assets_it_references_alive() {
    let mut db = Database::open_in_memory().expect("memory db");
    let doc = doc_with_image("甲", "a");
    db.insert_document(&doc, SOURCE_BLANK).expect("insert");
    db.insert_asset(&asset("a")).expect("insert");
    // 把带图的片段存进便签簿，再删掉文档：便签还引用着这张图，孤儿清理不能把它收走
    let json = r#"[{"kind":"image","asset_id":"a"}]"#;
    let scratch_id = db.add_scratch(json).expect("scratch");
    db.delete_document(&doc.id).expect("delete");
    assert_eq!(db.prune_unreferenced_assets().expect("prune"), 0);
    assert_eq!(db.load_asset("a").expect("load"), Some(asset("a")));
    // 便签删掉之后才是孤儿
    assert!(db.remove_scratch(&scratch_id).expect("remove"));
    assert_eq!(db.prune_unreferenced_assets().expect("prune"), 1);
    assert_eq!(db.load_asset("a").expect("load"), None);
}

#[test]
fn remove_temp_dir_removes_the_directory_and_tolerates_a_missing_one() {
    let root =
        std::env::temp_dir().join(format!("edraw-mage-rm-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(root.join("data")).expect("mkdir");
    std::fs::write(root.join("data").join(DB_FILE_NAME), b"db").expect("write");
    remove_temp_dir(&root);
    assert!(!root.exists());
    // 已经不在了：安静返回，不报错也不重试
    remove_temp_dir(&root);
}
