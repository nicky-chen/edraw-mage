//! 文档与页面的读写。
//!
//! 页面内容（元素数组）以 JSON 整体存进 `pages.content`；页面的身份、顺序、尺寸
//! 各占一列，列里的值才是可查询、可排序的。

use rusqlite::{params, Connection, OptionalExtension};

use crate::database::{now_ms, Database};
use crate::engine::model::{Document, Page, PageSize};
use crate::error::AppResult;

/// `pages` 表一行的原样读取；JSON 在这里先不解析，出错时才能报成数据格式错误而不是 SQL 错误。
struct PageRow {
    id: String,
    name: String,
    width: f64,
    height: f64,
    content: String,
}

impl PageRow {
    fn into_page(self) -> AppResult<Page> {
        Ok(Page {
            id: self.id,
            name: self.name,
            size: PageSize {
                width: self.width,
                height: self.height,
            },
            elements: serde_json::from_str(&self.content)?,
        })
    }
}

fn insert_page(
    conn: &Connection,
    document_id: &str,
    position: usize,
    page: &Page,
) -> AppResult<()> {
    let content = serde_json::to_string(&page.elements)?;
    conn.execute(
        "INSERT INTO pages (id, document_id, position, name, width, height, content)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            page.id,
            document_id,
            position as i64,
            page.name,
            page.size.width,
            page.size.height,
            content,
        ],
    )?;
    Ok(())
}

impl Database {
    /// 新建文档落库：文档行 + 按顺序的页面行，一个事务写完（任一行失败整体回滚）。
    pub fn insert_document(&mut self, doc: &Document) -> AppResult<()> {
        let tx = self.conn.transaction()?;
        let now = now_ms();
        tx.execute(
            "INSERT INTO documents (id, title, active_page, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?4)",
            params![doc.id, doc.title, doc.active_page as i64, now],
        )?;
        for (position, page) in doc.pages.iter().enumerate() {
            insert_page(&tx, &doc.id, position, page)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// 按 id 读回完整文档；不存在返回 `None`。
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "草稿恢复（doc_open）接入后由命令层调用")
    )]
    pub fn load_document(&self, id: &str) -> AppResult<Option<Document>> {
        let Some((title, active_page)) = self
            .conn
            .query_row(
                "SELECT title, active_page FROM documents WHERE id = ?1",
                params![id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()?
        else {
            return Ok(None);
        };
        let mut stmt = self.conn.prepare(
            "SELECT id, name, width, height, content FROM pages
             WHERE document_id = ?1 ORDER BY position",
        )?;
        let rows = stmt
            .query_map(params![id], |row| {
                Ok(PageRow {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    width: row.get(2)?,
                    height: row.get(3)?,
                    content: row.get(4)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut pages = Vec::with_capacity(rows.len());
        for row in rows {
            pages.push(row.into_page()?);
        }
        Ok(Some(Document {
            id: id.to_string(),
            title,
            pages,
            active_page: active_page as usize,
        }))
    }
}
