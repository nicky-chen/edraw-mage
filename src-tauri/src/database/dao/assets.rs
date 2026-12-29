//! 图片资源的读写：字节整体存进 `assets.data`（BLOB），文档里的图片元素只引用 `id`
//! （`pages.content` 里的 `asset_id`）。
//!
//! 资源与元素不在一张表里、也没有外键：撤销栈里还留着被删掉的图片元素（撤销一步它就回来），
//! 所以删元素时不删资源；只在确定没有任何撤销栈还会用到它的时候清理（见 [`Database::prune_unreferenced_assets`]）。

use rusqlite::{params, Connection};

use crate::database::Database;
use crate::error::AppResult;

/// 库里的一个图片资源。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetRecord {
    pub id: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

/// 页面内容里引用资源的写法（`ImageElement` 序列化后的 `asset_id` 字段）的首尾两截，中间夹着资源 id。
/// 找引用时按这个子串匹配、不解析 JSON：页面内容坏了也不至于把它引用的图片当成没人要的删掉。
const REFERENCE_HEAD: &str = "\"asset_id\":\"";
const REFERENCE_TAIL: &str = "\"";

/// 库里任何页面都没引用的资源（按上面的写法找引用）。便签簿里存的片段也引用资源：便签要能一直贴得回来。
const UNREFERENCED: &str = "NOT EXISTS (
        SELECT 1 FROM pages WHERE instr(pages.content, ?1 || assets.id || ?2) > 0
           OR instr(pages.background_image, ?1 || assets.id || ?2) > 0
    ) AND NOT EXISTS (SELECT 1 FROM page_edits WHERE instr(element, ?1 || assets.id || ?2) > 0)
    AND NOT EXISTS (SELECT 1 FROM scratchpad WHERE instr(scratchpad.data, ?1 || assets.id || ?2) > 0)";

pub(super) fn insert_asset(conn: &Connection, asset: &AssetRecord) -> AppResult<()> {
    conn.execute(
        "INSERT INTO assets (id, mime, data, width, height) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            asset.id,
            asset.mime,
            asset.data,
            asset.width as i64,
            asset.height as i64
        ],
    )?;
    Ok(())
}

fn row_to_asset(id: String, row: &rusqlite::Row<'_>) -> rusqlite::Result<AssetRecord> {
    Ok(AssetRecord {
        id,
        mime: row.get(0)?,
        data: row.get(1)?,
        width: row.get::<_, i64>(2)?.max(0) as u32,
        height: row.get::<_, i64>(3)?.max(0) as u32,
    })
}

impl Database {
    pub fn insert_attachments(&mut self, records: &[AssetRecord]) -> AppResult<()> {
        if records.is_empty() {
            return Ok(());
        }
        let tx = self.conn.transaction()?;
        for record in records {
            insert_asset(&tx, record)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// 存一个图片资源（`id` 由调用方给：新插入的图片是新发的 id，恢复 / 导入的沿用原来的）。
    /// 同一个 id 已存在时报 `database` 错误，不覆盖。
    pub fn insert_asset(&mut self, asset: &AssetRecord) -> AppResult<()> {
        insert_asset(&self.conn, asset)
    }

    /// 按 id 读回资源；不存在返回 `None`。
    pub fn load_asset(&self, id: &str) -> AppResult<Option<AssetRecord>> {
        let mut stmt = self
            .conn
            .prepare("SELECT mime, data, width, height FROM assets WHERE id = ?1")?;
        let mut rows = stmt.query(params![id])?;
        match rows.next()? {
            Some(row) => Ok(Some(row_to_asset(id.to_string(), row)?)),
            None => Ok(None),
        }
    }

    /// 校验图片引用时只读取元数据，避免成组粘贴时反复加载原图。
    pub(crate) fn matches_image(&self, id: &str, width: u32, height: u32) -> AppResult<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id=?1 AND mime LIKE 'image/%' AND width=?2 AND height=?3)",
            params![id,width,height], |row|row.get(0),
        )?)
    }

    pub(crate) fn has_asset(&self, id: &str) -> AppResult<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id=?1)",
            [id],
            |row| row.get(0),
        )?)
    }

    /// 资源总数（测试与诊断用）。
    #[cfg_attr(not(test), expect(dead_code, reason = "目前只有测试在数资源"))]
    pub fn asset_count(&self) -> AppResult<u64> {
        Ok(self
            .conn
            .query_row("SELECT COUNT(*) FROM assets", [], |row| row.get(0))?)
    }

    /// 删除文档：文档行与它的全部页面（外键级联）。文档不存在报 `not_found`。
    /// 它的图片资源不在这里删——别的文档可能引用着，清理由 [`Database::prune_unreferenced_assets`] 做。
    /// 此刻库里的页面引用到的图片资源 id。
    #[cfg_attr(not(test), expect(dead_code, reason = "目前只有测试在核对清理结果"))]
    pub fn referenced_asset_ids(&self) -> AppResult<Vec<String>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT assets.id FROM assets WHERE NOT {UNREFERENCED}"
        ))?;
        let ids = stmt
            .query_map(params![REFERENCE_HEAD, REFERENCE_TAIL], |row| {
                row.get::<_, String>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(ids)
    }

    /// 清掉没有任何页面引用的图片资源，返回删掉的个数。
    ///
    /// 只能在没有打开的文档、撤销栈为空的时候调（新建文档、草稿恢复、启动时）：撤销栈里的旧快照
    /// 可能还引用着页面上已经删掉的图片，那时清理会把「撤销一步就回来」的图片的字节弄丢。
    /// 判定看库里全部文档的全部页面：别的文档还引用着的一律留着。
    #[cfg(test)]
    pub fn prune_unreferenced_assets(&mut self) -> AppResult<usize> {
        self.prune_except_clipboard(&[])
    }

    pub(crate) fn prune_except_clipboard(
        &mut self,
        clipboard: &[crate::engine::model::Element],
    ) -> AppResult<usize> {
        // 与页面内容用同一套引用规则，包含图片、卡片照片和附件。
        let snapshot = serde_json::to_string(clipboard)?;
        let removed = self.conn.execute(
            &format!(
                "DELETE FROM assets WHERE {UNREFERENCED} AND instr(?3, ?1 || assets.id || ?2) = 0"
            ),
            params![REFERENCE_HEAD, REFERENCE_TAIL, snapshot],
        )?;
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 子串匹配得认得出元素 JSON 里的引用，且不被别的字段或转义过的文字骗到。
    #[test]
    fn the_reference_pattern_matches_only_a_real_reference() {
        let id = "0123456789abcdef0123456789abcdef";
        let pattern = format!("{REFERENCE_HEAD}{id}{REFERENCE_TAIL}");
        let element =
            format!(r#"{{"type":"image","base":{{}},"asset_id":"{id}","mime":"image/png"}}"#);
        assert!(element.contains(&pattern));
        // 别的资源（前缀相同的 id）不算
        assert!(!format!(r#"{{"asset_id":"{id}0"}}"#).contains(&pattern));
        // 文字内容里出现这串字（序列化后引号带反斜杠）不算引用
        let text =
            format!(r#"{{"type":"text","text":{{"content":"\\\"asset_id\\\":\\\"{id}\\\""}}}}"#);
        assert!(!text.contains(&pattern), "{text}");
    }

    #[test]
    fn loading_a_missing_asset_is_none() {
        let db = Database::open_in_memory().expect("memory db");
        assert_eq!(db.load_asset("nope").expect("load"), None);
        assert_eq!(db.asset_count().expect("count"), 0);
    }

    #[test]
    fn inserting_the_same_id_twice_is_rejected_and_keeps_the_first() {
        let mut db = Database::open_in_memory().expect("memory db");
        let asset = AssetRecord {
            id: "a1".to_string(),
            mime: "image/png".to_string(),
            width: 10,
            height: 20,
            data: vec![1, 2, 3],
        };
        db.insert_asset(&asset).expect("first");
        let err = db
            .insert_asset(&AssetRecord {
                data: vec![9],
                ..asset.clone()
            })
            .expect_err("主键冲突应报错");
        assert_eq!(err.code(), "database");
        assert_eq!(db.load_asset("a1").expect("load"), Some(asset));
        assert_eq!(db.asset_count().expect("count"), 1);
    }
}
