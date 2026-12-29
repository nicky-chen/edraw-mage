//! 表结构与版本管理。
//!
//! 版本号写在 SQLite 的 `user_version` 里。改表结构的规矩：
//! - 已上线的版本：把 [`SCHEMA_VERSION`] 加一，并在 [`migrate`] 里补一段「从上一版升上来」的步骤；
//! - 未上线阶段：直接改 [`SCHEMA`]（语句全部幂等），不升版。

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

/// 当前表结构版本。
pub const SCHEMA_VERSION: i32 = 1;

/// 全部建表语句，可重复执行。
const SCHEMA: &str = "
-- 文档：一份图示文件在库内的一行。时间戳为 Unix 毫秒。
-- open / opened_at：文档是不是开着（在标签条上）、什么时候打开的（标签条的顺序）；
-- source：文档从哪来——`blank` 是新建的空白文档，其余是内置模板的标识（关标签时用来判断
-- 一份空白的文档要不要直接删掉）；
-- theme / theme_scheme：文档记住的当前主题——内置主题的标识与配色方案的下标（没套过主题是 NULL）。
CREATE TABLE IF NOT EXISTS documents (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    active_page   INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    open          INTEGER NOT NULL DEFAULT 1,
    opened_at     INTEGER NOT NULL DEFAULT 0,
    source        TEXT NOT NULL DEFAULT 'blank',
    edited        INTEGER NOT NULL DEFAULT 1,
    recovery_hidden INTEGER NOT NULL DEFAULT 0,
    theme         TEXT,
    theme_scheme  INTEGER NOT NULL DEFAULT 0,
    tags          TEXT,
    sections      TEXT
);

-- 页面：按 position 排序；content 是页面内元素数组的 JSON（结构由引擎的 serde 契约定义）；
-- layers 是页面的图层（列表、默认层的状态、当前层）的 JSON，没动过图层的页面为空。
-- 页面：按 position 排序；content 是页面内元素数组的 JSON（结构由引擎的 serde 契约定义）。
-- line_jump：跳线样式（arc 弧形跨线 / gap 断口跨线），空值是不画。
CREATE TABLE IF NOT EXISTS pages (
    id          TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    name        TEXT NOT NULL,
    width       REAL NOT NULL,
    height      REAL NOT NULL,
    content     TEXT NOT NULL,
    background  TEXT,
    auto_expand INTEGER NOT NULL DEFAULT 0,
    layers      TEXT,
    line_jump   TEXT,
    setup       TEXT,
    fields      TEXT,
    ruler_guides TEXT,
    frame       TEXT,
    watermark   TEXT,
    background_image TEXT,
    style_rules TEXT,
    section_id  TEXT,
    collapsed_groups TEXT,
    steps TEXT,
    nested_groups TEXT,
    UNIQUE (document_id, position)
);

-- 便签簿：存下来的图形片段（`clipboard_export` 的 JSON 原样保存），按存入先后列出。
CREATE TABLE IF NOT EXISTS scratchpad (
    id         TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    data       TEXT NOT NULL
);

-- 自定义放映方案（视图 → 幻灯片）：每套一行，按 position 排序（保存的先后）。
-- pages 是页面 id 数组的 JSON（按播放顺序，可重复；结构由引擎的 serde 契约定义）——记的是页面 id
-- 不是下标，页面删了、挪了顺序方案都不用改。方案是文档级设置，不进撤销栈；文档删掉时随外键一并删掉。
CREATE TABLE IF NOT EXISTS slideshows (
    id          TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    name        TEXT NOT NULL,
    pages       TEXT NOT NULL,
    UNIQUE (document_id, position)
);

-- 应用设置（「选项」对话框）：一行一个设置项，与文档无关。key 是设置的点分路径
-- （text.font_size、page.orientation…），value 是 JSON 文本（字符串带引号，数字 / 布尔原样）。
CREATE TABLE IF NOT EXISTS project_records (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT REFERENCES documents(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL, data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS project_paths (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    path TEXT NOT NULL UNIQUE, snapshot BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS user_libraries (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pack TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_themes (
    name TEXT PRIMARY KEY COLLATE NOCASE NOT NULL,
    preset TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_styles (
    id TEXT PRIMARY KEY,
    family TEXT NOT NULL,
    preset TEXT NOT NULL,
    name TEXT,
    UNIQUE (family, preset)
);
CREATE TABLE IF NOT EXISTS ai_preferences (id INTEGER PRIMARY KEY CHECK(id=1), config TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS comments_document ON comments(document_id);
CREATE INDEX IF NOT EXISTS comments_parent ON comments(parent_id);

CREATE TABLE IF NOT EXISTS ai_history (id INTEGER PRIMARY KEY, entry TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS page_edits (
    page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    slot INTEGER NOT NULL,
    element TEXT NOT NULL,
    PRIMARY KEY(page_id,slot)
);
CREATE TABLE IF NOT EXISTS view_preferences (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- 图片资源：文档里的图片元素只引用这里的 id（pages.content 里的 asset_id），字节整体存 BLOB。
-- 一张图被多个元素引用（复制 / 粘贴）只存一份；没有任何页面引用的资源由清理收走（见 dao/assets.rs）。
CREATE TABLE IF NOT EXISTS assets (
    id          TEXT PRIMARY KEY,
    mime        TEXT NOT NULL,
    data        BLOB NOT NULL,
    width       INTEGER NOT NULL,
    height      INTEGER NOT NULL
);
";

pub(super) fn user_version(conn: &Connection) -> AppResult<i32> {
    Ok(conn.query_row("PRAGMA user_version", [], |row| row.get(0))?)
}

pub(super) fn set_user_version(conn: &Connection, version: i32) -> AppResult<()> {
    conn.execute_batch(&format!("PRAGMA user_version = {version};"))?;
    Ok(())
}

/// 给已有的表补一列（已有就跳过）。未上线阶段新增的列靠它对旧的开发库文件生效。
fn ensure_column(conn: &Connection, table: &str, column: &str, decl: &str) -> AppResult<()> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let exists = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == column);
    drop(stmt);
    if !exists {
        conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {decl};"))?;
    }
    Ok(())
}

/// 把连接上的库带到 [`SCHEMA_VERSION`]：先拒绝比应用更新的库，再幂等建表，最后逐版升级。
pub fn migrate(conn: &Connection) -> AppResult<()> {
    let version = user_version(conn)?;
    if version > SCHEMA_VERSION {
        return Err(AppError::Database(format!(
            "库文件版本 {version} 比应用支持的 {SCHEMA_VERSION} 新，请先升级应用"
        )));
    }
    conn.execute_batch(SCHEMA)?;
    ensure_column(conn, "saved_styles", "name", "TEXT")?;
    ensure_column(conn, "pages", "background", "TEXT")?;
    ensure_column(conn, "pages", "auto_expand", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(conn, "pages", "line_jump", "TEXT")?;
    ensure_column(conn, "pages", "setup", "TEXT")?;
    ensure_column(conn, "pages", "fields", "TEXT")?;
    ensure_column(conn, "pages", "ruler_guides", "TEXT")?;
    // 页面装饰（边框和标题 / 水印）：整份设置的 JSON，结构与引擎的 serde 契约一致
    ensure_column(conn, "pages", "frame", "TEXT")?;
    ensure_column(conn, "pages", "watermark", "TEXT")?;
    // 页面背景图：整份设置的 JSON（资源 id、摆放方式、原始显示尺寸）
    ensure_column(conn, "pages", "background_image", "TEXT")?;
    // 页面级的样式规则：规则数组的 JSON，结构与引擎的 serde 契约一致
    ensure_column(conn, "pages", "style_rules", "TEXT")?;
    // 多文档标签：已有的开发库里原先的文档都当作「开着」
    ensure_column(conn, "documents", "open", "INTEGER NOT NULL DEFAULT 1")?;
    ensure_column(conn, "documents", "opened_at", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(conn, "documents", "source", "TEXT NOT NULL DEFAULT 'blank'")?;
    ensure_column(conn, "pages", "layers", "TEXT")?;
    // 文档记住的当前主题：主题标识（没套过是 NULL）与配色方案下标
    // 老库缺少编辑记录，保守保留所有文档。
    ensure_column(conn, "documents", "edited", "INTEGER NOT NULL DEFAULT 1")?;
    ensure_column(
        conn,
        "documents",
        "recovery_hidden",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_column(conn, "documents", "theme", "TEXT")?;
    ensure_column(
        conn,
        "documents",
        "theme_scheme",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    // 文档标签（字符串数组的 JSON）与页面分节（分节数组的 JSON、页面归属的节 id）
    ensure_column(conn, "documents", "tags", "TEXT")?;
    ensure_column(conn, "documents", "sections", "TEXT")?;
    ensure_column(conn, "pages", "section_id", "TEXT")?;
    // 组折叠（折叠组列表的 JSON）与动画分步（每步元素 id 列表的 JSON）
    ensure_column(conn, "pages", "collapsed_groups", "TEXT")?;
    ensure_column(conn, "pages", "steps", "TEXT")?;
    // 钻取子组登记（钻取时落进页面的编组：组 → 被钻取的组，数组的 JSON）
    ensure_column(conn, "pages", "nested_groups", "TEXT")?;
    // 逐版升级：每段只负责「从上一版到这一版」，已到版本的库会跳过。
    // 0 → 1：初始表结构已由上面的建表语句建好，这里只落版本号。
    if version < 1 {
        set_user_version(conn, 1)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_version_roundtrips() {
        let conn = Connection::open_in_memory().expect("memory db");
        assert_eq!(user_version(&conn).expect("version"), 0);
        set_user_version(&conn, 7).expect("set");
        assert_eq!(user_version(&conn).expect("version"), 7);
    }
}
