//! 文档与页面的读写。
//!
//! 页面内容（元素数组）以 JSON 整体存进 `pages.content`；页面的身份、顺序、尺寸
//! 各占一列，列里的值才是可查询、可排序的。
//! 文档的开合（标签条）也在这里：开着的那几个按打开先后排，收起的留着内容等「打开」找回来；
//! 新建的空白文档仅在没有任何编辑记录时，关标签时直接删掉。
//! 图层（列表、默认层的状态、当前层）是一小份页面内容，以 JSON 存进 `pages.layers`。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::database::{now_ms, Database};
use crate::engine::dto::DocumentMeta;
use crate::engine::model::{
    AppliedTheme, DefaultLayer, Document, DocumentSection, Element, Layer, LineJumpStyle, Page,
    PageSize,
};
use crate::error::{AppError, AppResult};

/// 空白文档的来源标识（`documents.source`）：从「新建」来的文档都是它。
pub const SOURCE_BLANK: &str = "blank";

/// 文档记住的主题落成两列的值：主题标识（没套过主题是 NULL）与配色方案下标。
fn theme_columns(doc: &Document) -> (Option<String>, i64) {
    doc.theme.as_ref().map_or((None, 0), |theme| {
        (Some(theme.id.clone()), i64::from(theme.scheme))
    })
}

/// 从两列读回文档记住的主题：标识是 NULL（或空串）就是没套过；方案下标读坏了按第 0 组算。
fn theme_from_columns(id: Option<String>, scheme: i64) -> Option<AppliedTheme> {
    let id = id.filter(|id| !id.is_empty())?;
    Some(AppliedTheme {
        id,
        scheme: u32::try_from(scheme).unwrap_or(0),
    })
}

/// 文档标签落成一列：空数组存 NULL。
fn tags_column(tags: &[String]) -> Option<String> {
    (!tags.is_empty()).then(|| serde_json::to_string(tags).unwrap_or_else(|_| "[]".into()))
}

/// 从 `documents.tags` 列读回标签：空值、坏 JSON、不是字符串数组的都按空数组算。
fn tags_from_column(raw: Option<String>) -> Vec<String> {
    raw.and_then(|text| serde_json::from_str::<Vec<String>>(&text).ok())
        .unwrap_or_default()
}

/// 页面分节落成一列（`documents.sections`）：空数组存 NULL。
fn sections_column(sections: &[DocumentSection]) -> Option<String> {
    (!sections.is_empty()).then(|| serde_json::to_string(sections).unwrap_or_else(|_| "[]".into()))
}

/// 从 `documents.sections` 列读回分节：坏 JSON 按没有分节算。
fn sections_from_column(raw: Option<String>) -> Vec<DocumentSection> {
    raw.and_then(|text| serde_json::from_str::<Vec<DocumentSection>>(&text).ok())
        .unwrap_or_default()
}

fn missing(id: &str) -> AppError {
    AppError::NotFound(format!("文档 {id} 不存在"))
}

fn is_new_blank(doc: &Document) -> bool {
    let [page] = doc.pages.as_slice() else {
        return false;
    };
    let mut expected = Page::new("页面-1", page.size);
    expected.id.clone_from(&page.id);
    doc.theme.is_none() && doc.sections.is_empty() && *page == expected
}

pub(super) fn insert_rows(
    tx: &Connection,
    doc: &Document,
    source: &str,
    opened_at: i64,
) -> AppResult<()> {
    let now = now_ms();
    let preset = doc
        .template
        .as_deref()
        .filter(|id| crate::engine::templates::workspace(id).is_some())
        .map(|id| {
            if source == SOURCE_BLANK {
                format!("blank/{id}")
            } else {
                id.to_owned()
            }
        });
    let source = preset.as_deref().unwrap_or(source);

    let (theme, theme_scheme) = theme_columns(doc);

    let sections = sections_column(&doc.sections);

    tx.execute(
            "INSERT INTO documents (id, title, active_page, created_at, updated_at, open, opened_at, source,
                                    theme, theme_scheme, edited, sections)
             VALUES (?1, ?2, ?3, ?4, ?4, 1, ?6, ?5, ?7, ?8, ?9, ?10)",
            params![
                doc.id,
                doc.title,
                doc.active_page as i64,
                now,
                source,
                opened_at,
                theme,
                theme_scheme,
                !is_new_blank(doc),
                sections
            ],
        )?;
    for (position, page) in doc.pages.iter().enumerate() {
        insert_page(tx, &doc.id, position, page)?;
    }
    Ok(())
}
fn update_header(tx: &Connection, doc: &Document) -> AppResult<()> {
    let (theme, theme_scheme) = theme_columns(doc);
    let sections = sections_column(&doc.sections);

    let touched = tx.execute(
            "UPDATE documents
             SET edited = 1, recovery_hidden = 0, title = ?2, active_page = ?3, updated_at = MAX(updated_at + 1, ?4), theme = ?5, theme_scheme = ?6, sections = ?7
             WHERE id = ?1",
            params![
                doc.id,
                doc.title,
                doc.active_page as i64,
                now_ms(),
                theme,
                theme_scheme,
                sections
            ],
        )?;
    if touched == 0 {
        return Err(missing(&doc.id));
    }
    Ok(())
}
pub(super) fn replace_pages(tx: &Connection, doc: &Document) -> AppResult<()> {
    update_header(tx, doc)?;
    tx.execute("DELETE FROM pages WHERE document_id = ?1", params![doc.id])?;
    for (position, page) in doc.pages.iter().enumerate() {
        insert_page(tx, &doc.id, position, page)?;
    }
    Ok(())
}
impl Database {
    /// 只记录阅读位置。切换页面不应改动最近编辑时间或重写页面内容。
    pub(crate) fn remember_page(&mut self, id: &str, index: usize) -> AppResult<()> {
        if self.conn.execute(
            "UPDATE documents SET active_page = ?2 WHERE id = ?1",
            params![id, index as i64],
        )? == 0
        {
            return Err(missing(id));
        }
        Ok(())
    }

    pub(crate) fn document_times(&self, id: &str) -> AppResult<(i64, i64)> {
        Ok(self.conn.query_row(
            "SELECT created_at, updated_at FROM documents WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    }

    /// 下一个「打开时间」：标签条按它排先后。同一毫秒里连开几份也得分得出先后，
    /// 所以至少比库里已有的最大值大 1（旧库的行是 0，不会比真实时间戳大）。
    pub(super) fn next_opened_at(&self) -> AppResult<i64> {
        let latest = self.conn.query_row(
            "SELECT IFNULL(MAX(opened_at), 0) FROM documents",
            [],
            |row| row.get::<_, i64>(0),
        )?;
        Ok(now_ms().max(latest + 1))
    }
}
/// `pages.layers` 列的内容：页面的图层列表、默认层的状态与当前层。
#[derive(Serialize, Deserialize)]
struct LayersColumn {
    #[serde(default)]
    layers: Vec<Layer>,
    #[serde(default)]
    default_layer: DefaultLayer,
    #[serde(default)]
    active_layer: Option<String>,
}

/// 页面写进 `layers` 列的值。没动过图层的页面（没有图层、默认层可见且没锁定、当前层是默认层）
/// 存空值——旧版本的行、模板搭出来的页面都是这样，读的时候按「没有图层」算。
fn layers_column(page: &Page) -> AppResult<Option<String>> {
    let untouched = page.layers.is_empty()
        && page.default_layer == DefaultLayer::default()
        && page.active_layer.is_none();
    if untouched {
        return Ok(None);
    }
    Ok(Some(serde_json::to_string(&LayersColumn {
        layers: page.layers.clone(),
        default_layer: page.default_layer,
        active_layer: page.active_layer.clone(),
    })?))
}

/// `pages` 表一行的原样读取；JSON 在这里先不解析，出错时才能报成数据格式错误而不是 SQL 错误。
struct PageRow {
    id: String,
    name: String,
    width: f64,
    height: f64,
    content: String,
    background: Option<String>,
    auto_expand: bool,
    layers: Option<String>,
    /// 库里存的样式名（`arc` / `gap`）；读不出名字的按没有样式。
    line_jump: Option<LineJumpStyle>,
    frame: Option<String>,
    watermark: Option<String>,
    background_image: Option<String>,
    setup: Option<String>,
    fields: Option<String>,
    ruler_guides: Option<String>,
    style_rules: Option<String>,
    section_id: Option<String>,
    collapsed_groups: Option<String>,
    steps: Option<String>,
    /// 钻取子组登记（`NestedGroup` 数组的 JSON）；空值是没有。
    nested_groups: Option<String>,
}

/// 列里的 JSON（边框和标题 / 水印）：`None`（列是空）与坏 JSON（内容损坏）都按没有算，
/// 坏 JSON 记一条日志——页面上的元素内容还在，不能因为装饰读不了整页打不开。
fn json_column<T: serde::de::DeserializeOwned>(column: Option<String>, what: &str) -> Option<T> {
    let text = column?;
    serde_json::from_str(&text)
        .map_err(|err| {
            log::warn!("页面列 {what} 的内容损坏，按没有算: {err}");
            err
        })
        .ok()
}

// 大页仍按原来的 JSON 数组落库。按字节均分附近找可能的元素边界，只有每段都是完整
// 元素数组才接受。嵌套 type、旧格式等切错边界时交回整页解析，不跳过任何原始内容。
fn decode_elements(json: &str) -> serde_json::Result<Vec<Element>> {
    let workers = (json.len() / (4 * 1024 * 1024)).min(6);
    if workers > 1 {
        let workers = workers.min(std::thread::available_parallelism().map_or(1, usize::from));
        if let Some(elements) = decode_chunks(json, workers) {
            return Ok(elements);
        }
    }
    serde_json::from_str(json)
}

fn decode_chunks(json: &str, workers: usize) -> Option<Vec<Element>> {
    let raw = json
        .trim_matches([' ', '\n', '\t', '\r'])
        .strip_prefix('[')?
        .strip_suffix(']')?;
    let mut start = 0;
    let mut chunks = Vec::new();
    for i in 1..workers {
        let mut offset = (raw.len() / workers * i).max(start);
        while !raw.is_char_boundary(offset) {
            offset += 1;
        }
        let next = offset + raw[offset..].find(r#"{"type":"#)?;
        let head = raw[start..next].trim_end_matches([' ', '\n', '\t', '\r']);
        chunks.push(head.strip_suffix(',')?);
        start = next;
    }
    if chunks.is_empty() {
        return None;
    }
    chunks.push(&raw[start..]);
    std::thread::scope(|scope| {
        let jobs = chunks
            .into_iter()
            .map(|chunk| {
                std::thread::Builder::new()
                    .spawn_scoped(scope, move || {
                        serde_json::from_str::<Vec<Element>>(&format!("[{chunk}]"))
                    })
                    .ok()
            })
            .collect::<Option<Vec<_>>>()?;
        let parts = jobs
            .into_iter()
            .map(|job| job.join().ok()?.ok())
            .collect::<Option<Vec<_>>>()?;
        if parts.iter().any(Vec::is_empty) {
            return None;
        }
        let mut all = Vec::with_capacity(parts.iter().map(Vec::len).sum());
        for part in parts {
            all.extend(part);
        }
        Some(all)
    })
}

#[test]
fn ordered_decode_matches_whole_array() {
    use crate::engine::model::{ShapeElement, ShapeKind, TextProps};
    let expected: Vec<_> = (0..80)
        .map(|i| {
            let mut s = ShapeElement::new(i as f64, 0., 30., 40., ShapeKind::Rectangle);
            s.text = Some(TextProps::new(
                format!("测试 {i} }},{{\\\"type\\\": 😀"),
                Default::default(),
            ));
            Element::Shape(s)
        })
        .collect();
    let json = serde_json::to_string(&expected).unwrap();
    assert_eq!(decode_chunks(&json, 5).unwrap(), expected);
    assert_eq!(
        decode_chunks(&json.replace(r#"},{"type":"#, r#"}, {"type":"#), 4).unwrap(),
        expected
    );
    assert!(decode_chunks(&json.replace("},{", ",{"), 3).is_none());
}

impl PageRow {
    /// 图层列读不出来按默认层算；元素内容整页解析失败才逐元素恢复（健康的页照旧一遍读出）。
    /// 返回页面与处理记录（每条一句话）。两者都不让整份文档打不开。
    fn into_page_recovered(self) -> AppResult<(Page, Vec<String>)> {
        let mut notes = Vec::new();
        let (layers, default_layer, active_layer) = match self.layers {
            Some(json) => match serde_json::from_str::<LayersColumn>(&json) {
                Ok(column) => (column.layers, column.default_layer, column.active_layer),
                Err(err) => {
                    log::warn!("页面 {} 的图层设置读不出来，按默认层算: {err}", self.id);
                    notes.push("图层设置读不出来，按默认层算".into());
                    (Vec::new(), DefaultLayer::default(), None)
                }
            },
            None => (Vec::new(), DefaultLayer::default(), None),
        };
        let (elements, content) = match decode_elements(&self.content) {
            Ok(elements) => (elements, Vec::new()),
            Err(err) => {
                log::warn!("页面 {} 的元素内容读不出来，逐元素恢复: {err}", self.id);
                let recovered = crate::engine::repair::recover(&self.content);
                (recovered.elements, recovered.notes)
            }
        };
        notes.extend(content);
        Ok((
            Page {
                id: self.id,
                name: self.name,
                size: PageSize {
                    width: self.width,
                    height: self.height,
                },
                elements,
                background: self.background,
                auto_expand: self.auto_expand,
                layers,
                default_layer,
                active_layer,
                line_jump: self.line_jump,
                setup: json_column(self.setup, "setup"),
                fields: json_column(self.fields, "fields"),
                ruler_guides: json_column(self.ruler_guides, "ruler_guides"),
                style_rules: json_column(self.style_rules, "style_rules"),
                frame: json_column(self.frame, "frame"),
                watermark: json_column(self.watermark, "watermark"),
                background_image: json_column(self.background_image, "background_image"),
                expansion_offset: None,
                section_id: self.section_id,
                view_hidden_layers: Vec::new(),
                collapsed_groups: json_column(self.collapsed_groups, "collapsed_groups")
                    .unwrap_or_default(),
                steps: json_column(self.steps, "steps").unwrap_or_default(),
                view_drill: None,
                nested_groups: json_column(self.nested_groups, "nested_groups").unwrap_or_default(),
            },
            notes,
        ))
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
        "INSERT INTO pages (id, document_id, position, name, width, height, content, background,
         auto_expand, layers, line_jump, frame, watermark, background_image, setup, ruler_guides, fields, style_rules, section_id, collapsed_groups, steps, nested_groups)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)",
        params![
            page.id,
            document_id,
            position as i64,
            page.name,
            page.size.width,
            page.size.height,
            content,
            page.background,
            page.auto_expand,
            layers_column(page)?,
            page.line_jump.map(LineJumpStyle::as_str),
            page.frame.as_ref().map(serde_json::to_string).transpose()?,
            page.watermark
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            page.background_image
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            page.setup.as_ref().map(serde_json::to_string).transpose()?,
            page.ruler_guides.as_ref().map(serde_json::to_string).transpose()?,
            page.fields
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            page.style_rules
                .as_ref()
                .filter(|rules| !rules.is_empty())
                .map(serde_json::to_string)
                .transpose()?,
            page.section_id,
            (!page.collapsed_groups.is_empty())
                .then(|| serde_json::to_string(&page.collapsed_groups).ok())
                .flatten(),
            (!page.steps.is_empty())
                .then(|| serde_json::to_string(&page.steps).ok())
                .flatten(),
            (!page.nested_groups.is_empty())
                .then(|| serde_json::to_string(&page.nested_groups).ok())
                .flatten(),
        ],
    )?;
    Ok(())
}

impl Database {
    /// 新建文档落库：文档行 + 按顺序的页面行，一个事务写完（任一行失败整体回滚）。
    /// `source` 是文档的来处（[`SOURCE_BLANK`] 或内置模板的标识）；新文档都算开着。
    pub fn insert_document(&mut self, doc: &Document, source: &str) -> AppResult<()> {
        let opened_at = self.next_opened_at()?;
        let tx = self.conn.transaction()?;
        insert_rows(&tx, doc, source, opened_at)?;
        tx.commit()?;
        Ok(())
    }

    /// 固定下标的更新只写差量。插入、删除、层序变化合并该页，跨页变更重建文档。
    pub(crate) fn save_revision(
        &mut self,
        doc: &Document,
        revision: Option<&crate::engine::history::Revision>,
    ) -> AppResult<()> {
        use crate::engine::history::Revision;
        let (id, slots) = match revision {
            Some(Revision::Elements(id, slots)) => (id, Some(slots)),
            Some(Revision::Page(id)) => (id, None),
            _ => return self.save_document(doc),
        };
        let Some((position, page)) = doc.pages.iter().enumerate().find(|(_, p)| &p.id == id) else {
            return self.save_document(doc);
        };
        let tx = self.conn.transaction()?;
        update_header(&tx, doc)?;
        if let Some(slots) = slots.filter(|_| page.elements.len() > 200) {
            let mut stmt=tx.prepare("INSERT INTO page_edits(page_id,slot,element) VALUES (?1,?2,?3) ON CONFLICT(page_id,slot) DO UPDATE SET element=excluded.element")?;
            for &slot in slots {
                let element = page
                    .elements
                    .get(slot)
                    .ok_or_else(|| AppError::Database("图元下标已变化".into()))?;
                stmt.execute(params![id, slot as i64, serde_json::to_string(element)?])?;
            }
        } else {
            tx.execute(
                "DELETE FROM pages WHERE document_id=?1 AND id=?2",
                params![doc.id, id],
            )?;
            insert_page(&tx, &doc.id, position, page)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// 导入、跨页修改或缺少变更记录时，整组替换。
    pub fn save_document(&mut self, doc: &Document) -> AppResult<()> {
        let tx = self.conn.transaction()?;
        replace_pages(&tx, doc)?;
        tx.commit()?;
        Ok(())
    }

    /// 目标只追加新页，旧页及其附属数据不重写。撤销只恢复源文档。
    pub(crate) fn transfer_pages(
        &mut self,
        source: Option<&Document>,
        target: &Document,
        start: Option<usize>,
    ) -> AppResult<()> {
        let opened = self.next_opened_at()?;
        let tx = self.conn.transaction()?;
        if let Some(source) = source {
            replace_pages(&tx, source)?;
        }
        if let Some(start) = start {
            update_header(&tx, target)?;
            for (index, page) in target.pages.iter().enumerate().skip(start) {
                insert_page(&tx, &target.id, index, page)?;
            }
        } else {
            insert_rows(&tx, target, "blank", opened)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// 最近打开着的文档（启动时恢复用）：开着的那几个里最后打开的一份。
    /// 标签都收起了的库返回 `None`。
    pub fn latest_open_document(&self) -> AppResult<Option<Document>> {
        let Some(id) = self
            .conn
            .query_row(
                "SELECT id FROM documents WHERE open != 0
                 ORDER BY opened_at DESC, updated_at DESC LIMIT 1",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()?
        else {
            return Ok(None);
        };
        self.load_document(&id)
    }

    /// 全部文档的元信息：开着的那几个按打开先后排在前面（标签条的顺序），
    /// 收起的跟在后面、最近修改的在前（「打开」对话框的顺序）。
    pub fn list_documents(&self) -> AppResult<Vec<DocumentMeta>> {
        self.document_rows(false)
    }

    pub fn recovery_list(&self) -> AppResult<Vec<DocumentMeta>> {
        self.document_rows(true)
    }

    /// 只移除恢复入口。列表打开后被改过的文档不能被旧勾选误移除。
    pub fn dismiss_recovery(&mut self, entries: &[(String, f64)]) -> AppResult<()> {
        let tx = self.conn.transaction()?;
        for (id, timestamp) in entries {
            if tx.execute("UPDATE documents SET recovery_hidden=1 WHERE id=?1 AND updated_at=?2 AND recovery_hidden=0",
                params![id,timestamp])? != 1 {
                return Err(AppError::InvalidInput("恢复列表已改变，请重新打开".into()));
            }
        }
        tx.commit()?;
        Ok(())
    }

    fn document_rows(&self, recovery_only: bool) -> AppResult<Vec<DocumentMeta>> {
        let mut stmt = self.conn.prepare(
            "SELECT d.id, d.title,
                    (SELECT COUNT(*) FROM pages p WHERE p.document_id = d.id),
                    d.updated_at, d.open, d.tags
             FROM documents d
             WHERE ?1 = 0 OR d.recovery_hidden = 0
             ORDER BY d.open DESC,
                      CASE WHEN d.open != 0 THEN d.opened_at ELSE 0 END,
                      CASE WHEN d.open != 0 THEN d.created_at ELSE 0 END,
                      CASE WHEN d.open != 0 THEN 0 ELSE d.updated_at END DESC",
        )?;
        let docs = stmt
            .query_map([recovery_only], |row| {
                Ok(DocumentMeta {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    page_count: row.get::<_, i64>(2)? as u32,
                    updated_at: row.get(3)?,
                    open: row.get::<_, i64>(4)? != 0,
                    tags: tags_from_column(row.get(5)?),
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(docs)
    }

    /// 把文档标成开着或收起。原本没开的文档这次打开，排到标签条的最后；已经开着的
    /// （只是切过去看）打开的先后不变。
    pub fn set_document_open(&self, id: &str, open: bool) -> AppResult<()> {
        let opened_at = self.next_opened_at()?;
        let touched = self.conn.execute(
            "UPDATE documents
             SET open = ?2,
                 opened_at = CASE WHEN ?2 != 0 AND open = 0 THEN ?3 ELSE opened_at END
             WHERE id = ?1",
            params![id, open, opened_at],
        )?;
        if touched == 0 {
            return Err(missing(id));
        }
        Ok(())
    }

    /// 改文档标签（元数据，不进撤销栈）：空数组把标签列清成 NULL；顺带把这份空白草稿记成
    /// 「改过」，免得关标签时被当作从未编辑的草稿删掉。
    pub fn set_document_tags(&self, id: &str, tags: &[String]) -> AppResult<()> {
        let tags = tags_column(tags);
        let touched = self.conn.execute(
            "UPDATE documents
             SET tags = ?2, edited = 1, recovery_hidden = 0, updated_at = MAX(updated_at + 1, ?3)
             WHERE id = ?1",
            params![id, tags, now_ms()],
        )?;
        if touched == 0 {
            return Err(missing(id));
        }
        Ok(())
    }

    /// 只改库内标题，工程文件路径保持不变。命名过的空白草稿也要保留。
    pub fn rename_document(&self, id: &str, title: &str) -> AppResult<()> {
        if self.conn.execute(
            "UPDATE documents SET title=?2, edited=1, recovery_hidden=0, updated_at=MAX(updated_at+1,?3) WHERE id=?1 AND title<>?2",
            params![id,title,now_ms()])? == 0 && !self.conn.prepare("SELECT 1 FROM documents WHERE id=?1")?.exists([id])?{
            return Err(missing(id));
        }
        Ok(())
    }

    /// 删除文档（页面随外键一并删掉）。
    pub fn delete_document(&self, id: &str) -> AppResult<()> {
        let touched = self
            .conn
            .execute("DELETE FROM documents WHERE id = ?1", params![id])?;
        if touched == 0 {
            return Err(missing(id));
        }
        Ok(())
    }

    /// 只清理能证明从未编辑的草稿，页面属性、撤销到空和旧库文档都要保留。
    pub fn blank_document_is_untouched(&self, id: &str) -> AppResult<bool> {
        self.conn
            .query_row(
                "SELECT (source = ?2 OR source LIKE 'blank/%') AND edited = 0 AND NOT EXISTS (
                SELECT 1 FROM slideshows WHERE document_id = ?1
             ) AND NOT EXISTS (
                SELECT 1 FROM comments WHERE document_id = ?1
             ) FROM documents WHERE id = ?1",
                params![id, SOURCE_BLANK],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| missing(id))
    }

    /// 按 id 读回完整文档；不存在返回 `None`。
    pub fn load_document(&self, id: &str) -> AppResult<Option<Document>> {
        let Some((title, active_page, theme, theme_scheme, source, sections)) = self
            .conn
            .query_row(
                "SELECT title, active_page, theme, theme_scheme, source, sections FROM documents WHERE id = ?1",
                params![id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .optional()?
        else {
            return Ok(None);
        };
        let mut stmt = self.conn.prepare(
            "SELECT id, name, width, height, content, background, auto_expand, layers, line_jump, frame, watermark, background_image, setup, fields, ruler_guides, style_rules, section_id, collapsed_groups, steps, nested_groups FROM pages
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
                    background: row.get(5)?,
                    auto_expand: row.get::<_, i64>(6)? != 0,
                    layers: row.get(7)?,
                    line_jump: row
                        .get::<_, Option<String>>(8)?
                        .and_then(|name| LineJumpStyle::parse(&name)),
                    frame: row.get(9)?,
                    watermark: row.get(10)?,
                    background_image: row.get(11)?,
                    setup: row.get(12)?,
                    fields: row.get(13)?,
                    ruler_guides: row.get(14)?,
                    style_rules: row.get(15)?,
                    section_id: row.get(16)?,
                    collapsed_groups: row.get(17)?,
                    steps: row.get(18)?,
                    nested_groups: row.get(19)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut pages = Vec::with_capacity(rows.len());
        // 宽松恢复的记录：哪个页面跳过 / 修好了什么，打开文档时告诉用户一次
        let mut repair_notes = Vec::new();
        for row in rows {
            let (mut page, notes) = row.into_page_recovered()?;
            let name = page.name.clone();
            let mut edits = self.conn.prepare_cached(
                "SELECT slot,element FROM page_edits WHERE page_id=?1 ORDER BY slot",
            )?;
            let mut changes = edits.query([&page.id])?;
            while let Some(change) = changes.next()? {
                let slot: usize = change.get(0)?;
                let json = change.get::<_, String>(1)?;
                // 差量读不出来、修不好，或者指向原页里对不上的位置：沿用原页里的那个元素
                let item = match crate::engine::repair::recover_edit(&json) {
                    Ok(item) => item,
                    Err(reason) => {
                        log::warn!("页面 {name} 的第 {slot} 条差量{reason}，沿用原页里的元素");
                        repair_notes.push(format!(
                            "「{name}」第 {} 条修改{reason}，沿用之前的版本",
                            slot + 1
                        ));
                        continue;
                    }
                };
                let Some(current) = page
                    .elements
                    .get_mut(slot)
                    .filter(|old| old.base().id == item.base().id)
                else {
                    log::warn!("页面 {name} 的第 {slot} 条差量与原页不一致，沿用原页里的元素");
                    repair_notes.push(format!(
                        "「{name}」第 {} 条修改与原页对不上，沿用之前的版本",
                        slot + 1
                    ));
                    continue;
                };
                *current = item;
            }
            for note in notes {
                repair_notes.push(format!("「{name}」{note}"));
            }
            pages.push(page);
        }
        Ok(Some(Document {
            id: id.to_string(),
            title,
            pages,
            active_page: active_page as usize,
            theme: theme_from_columns(theme, theme_scheme),
            sections: sections_from_column(sections),
            template: crate::engine::templates::workspace(
                source.strip_prefix("blank/").unwrap_or(&source),
            )
            .map(|w| w.template),
            repair_notes,
        }))
    }
}

#[cfg(test)]
mod section_tag_tests {
    use super::*;
    use crate::engine::model::{DocumentSection, PageSize};

    #[test]
    fn tags_round_trip_and_bad_json_reads_as_empty() {
        let mut db = Database::open_in_memory().unwrap();
        let doc = Document::new("带标签", PageSize::A4_LANDSCAPE);
        db.insert_document(&doc, SOURCE_BLANK).unwrap();
        assert!(db.list_documents().unwrap()[0].tags.is_empty());
        db.set_document_tags(&doc.id, &["设计".to_string(), "v2".to_string()])
            .unwrap();
        let listed = db.list_documents().unwrap();
        assert_eq!(listed[0].tags, vec!["设计".to_string(), "v2".to_string()]);
        db.set_document_tags(&doc.id, &[]).unwrap();
        assert!(db.list_documents().unwrap()[0].tags.is_empty());
        // 库里的标签列坏了：按空数组算，不影响列出文档
        db.conn
            .execute(
                "UPDATE documents SET tags = 'not json' WHERE id = ?1",
                params![doc.id],
            )
            .unwrap();
        assert!(db.list_documents().unwrap()[0].tags.is_empty());
        let err = db
            .set_document_tags("missing", &["x".to_string()])
            .expect_err("不存在的文档");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn sections_and_section_ids_round_trip_and_mark_a_blank_doc_edited() {
        let mut db = Database::open_in_memory().unwrap();
        let mut doc = Document::new("分节", PageSize::A4_LANDSCAPE);
        doc.pages.push(Page::new("页面-2", PageSize::A4_LANDSCAPE));
        doc.sections.push(DocumentSection {
            id: "s1".to_string(),
            name: "第一节".to_string(),
        });
        doc.pages[0].section_id = Some("s1".to_string());
        db.insert_document(&doc, SOURCE_BLANK).unwrap();
        // 只建了分节的空白文档不算「从未编辑」（关标签时不会直接删掉）
        assert!(!db.blank_document_is_untouched(&doc.id).unwrap());
        let loaded = db.load_document(&doc.id).unwrap().unwrap();
        assert_eq!(loaded.sections, doc.sections);
        assert_eq!(loaded.pages[0].section_id.as_deref(), Some("s1"));
        assert_eq!(loaded.pages[1].section_id, None);
        // 整份保存：改名与换页归属都落库
        let mut edited = loaded;
        edited.sections[0].name = "改名了".to_string();
        edited.pages[0].section_id = None;
        edited.pages[1].section_id = Some("s1".to_string());
        db.save_document(&edited).unwrap();
        let loaded = db.load_document(&doc.id).unwrap().unwrap();
        assert_eq!(loaded.sections[0].name, "改名了");
        assert_eq!(loaded.pages[0].section_id, None);
        assert_eq!(loaded.pages[1].section_id.as_deref(), Some("s1"));
        // 列里的坏 JSON：按没有分节算
        db.conn
            .execute(
                "UPDATE documents SET sections = 'oops' WHERE id = ?1",
                params![doc.id],
            )
            .unwrap();
        assert!(db
            .load_document(&doc.id)
            .unwrap()
            .unwrap()
            .sections
            .is_empty());
    }
}

#[cfg(test)]
mod transfer_tests {
    use super::*;

    /// 一份三页元素的文档（一个图形、一个文本框、一条钉在图形上的线），返回它与库里那一页的 id。
    fn document_with_elements() -> (Document, String) {
        let size = PageSize {
            width: 600.,
            height: 400.,
        };
        let mut doc = Document::new("recover", size);
        let mut shape = crate::engine::model::ShapeElement::new(
            10.,
            10.,
            80.,
            50.,
            crate::engine::model::ShapeKind::Rectangle,
        );
        shape.text = Some(crate::engine::model::TextProps::new(
            "订单",
            crate::engine::model::TextStyle::default(),
        ));
        let page = &mut doc.pages[0];
        page.elements.push(Element::Shape(shape));
        let id = page.id.clone();
        (doc, id)
    }

    fn content_of(db: &Database, page: &str) -> String {
        db.conn
            .query_row(
                "SELECT content FROM pages WHERE id=?1",
                params![page],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn set_content(db: &mut Database, page: &str, content: &str) {
        db.conn
            .execute(
                "UPDATE pages SET content=?1 WHERE id=?2",
                params![content, page],
            )
            .unwrap();
    }

    #[test]
    fn a_broken_element_does_not_take_the_document_down() {
        let mut db = Database::open_in_memory().unwrap();
        let (doc, page_id) = document_with_elements();
        db.insert_document(&doc, SOURCE_BLANK).unwrap();
        assert!(db
            .load_document(&doc.id)
            .unwrap()
            .unwrap()
            .repair_notes
            .is_empty());
        let good = content_of(&db, &page_id);
        let single = serde_json::from_str::<Vec<serde_json::Value>>(&good)
            .unwrap()
            .remove(0);
        let mut thin = single.clone();
        thin["base"].as_object_mut().unwrap().remove("height");
        let mut future = single.clone();
        future["type"] = serde_json::json!("hologram");
        let mut muted = single.clone();
        muted["text"] = serde_json::json!({ "content": 7 });
        set_content(
            &mut db,
            &page_id,
            &format!(
                "[{thin}, {future}, {muted}, {single}, \"oops\"]",
                thin = thin,
                future = future,
                muted = muted,
                single = single,
            ),
        );
        let loaded = db.load_document(&doc.id).unwrap().expect("文档还能打开");
        assert_eq!(loaded.pages[0].elements.len(), 3);
        // 第一个元素补了高度、第三个丢掉了坏掉的文字、第四个原样
        assert_eq!(loaded.pages[0].elements[0].base().height, 50.);
        assert!(matches!(&loaded.pages[0].elements[1], Element::Shape(s) if s.text.is_none()));
        assert_eq!(loaded.pages[0].elements[2], doc.pages[0].elements[0]);
        let id = doc.pages[0].elements[0].base().id.as_str();
        assert_eq!(
            loaded.repair_notes,
            [
                format!("「页面-1」第 1 个元素（{id}）缺少 `height`，已按缺省值补上"),
                "「页面-1」第 2 个元素的种类「hologram」这里不认识，已跳过".to_string(),
                format!("「页面-1」第 3 个元素（{id}）的 `text` 读不出来，已丢掉这一项"),
                "「页面-1」第 5 个元素不是对象，已跳过".to_string(),
            ]
        );
    }

    #[test]
    fn a_truncated_page_keeps_its_complete_elements() {
        let mut db = Database::open_in_memory().unwrap();
        let (doc, page_id) = document_with_elements();
        db.insert_document(&doc, SOURCE_BLANK).unwrap();
        let good = content_of(&db, &page_id);
        // 写到一半中断：后面的元素只剩个头，数组也没收尾
        let cut = format!(
            "{}{}",
            &good[..good.len() - 1],
            r#", {"type":"shape","base":{"id":"half"}}"#
        );
        set_content(&mut db, &page_id, &cut);
        let loaded = db.load_document(&doc.id).unwrap().expect("文档还能打开");
        assert_eq!(loaded.pages[0].elements.len(), 2);
        assert_eq!(loaded.pages[0].elements[0], doc.pages[0].elements[0]);
        assert_eq!(loaded.pages[0].elements[1].base().id, "half");
        assert_eq!(loaded.repair_notes.len(), 2, "{:?}", loaded.repair_notes);
        assert!(
            loaded.repair_notes[0].contains("页面内容不完整"),
            "{}",
            loaded.repair_notes[0]
        );
        // 整页连一个完整对象都没有：页面空着打开，也记一条
        set_content(&mut db, &page_id, r#"[{"type":"sha"#);
        let loaded = db.load_document(&doc.id).unwrap().expect("文档还能打开");
        assert!(loaded.pages[0].elements.is_empty());
        assert_eq!(
            loaded.repair_notes,
            ["「页面-1」页面内容不完整（可能写到一半中断）"]
        );
    }

    #[test]
    fn a_bad_delta_falls_back_to_the_element_in_the_page() {
        let mut db = Database::open_in_memory().unwrap();
        let (doc, page_id) = document_with_elements();
        db.insert_document(&doc, SOURCE_BLANK).unwrap();
        let baseline = db.load_document(&doc.id).unwrap().unwrap();
        let good = content_of(&db, &page_id);
        // 差量读不出来：沿用原页里的元素
        db.conn
            .execute(
                "INSERT INTO page_edits(page_id,slot,element) VALUES (?1,0,?2)",
                params![page_id, "{not json"],
            )
            .unwrap();
        let loaded = db.load_document(&doc.id).unwrap().expect("文档还能打开");
        assert_eq!(loaded.pages[0].elements, baseline.pages[0].elements);
        assert_eq!(loaded.repair_notes.len(), 1, "{:?}", loaded.repair_notes);
        assert!(
            loaded.repair_notes[0].contains("第 1 条修改"),
            "{}",
            loaded.repair_notes[0]
        );
        // 指向原页里没有的位置：同样沿用
        db.conn
            .execute(
                "INSERT INTO page_edits(page_id,slot,element) VALUES (?1,7,?2)",
                // 一个完好无损的元素，只是原页里没有第 8 个位置
                params![page_id, &good[1..good.len() - 1]],
            )
            .unwrap();
        let loaded = db.load_document(&doc.id).unwrap().expect("文档还能打开");
        assert_eq!(loaded.pages[0].elements, baseline.pages[0].elements);
        assert_eq!(loaded.repair_notes.len(), 2, "{:?}", loaded.repair_notes);
        assert!(
            loaded.repair_notes[1].contains("对不上"),
            "{}",
            loaded.repair_notes[1]
        );
        // 图层列坏了：按默认层算，元素照旧
        db.conn
            .execute(
                "UPDATE pages SET layers=?1 WHERE id=?2",
                params!["{broken", page_id],
            )
            .unwrap();
        let loaded = db.load_document(&doc.id).unwrap().expect("文档还能打开");
        assert!(loaded.pages[0].layers.is_empty());
        assert_eq!(loaded.pages[0].elements.len(), 1);
        assert!(loaded
            .repair_notes
            .iter()
            .any(|note| note.contains("图层设置读不出来")));
    }

    #[test]
    fn transfer_pages_rolls_back_source_if_destination_write_fails() {
        let mut db = Database::open_in_memory().unwrap();
        let size = PageSize {
            width: 600.,
            height: 400.,
        };
        let mut source = Document::new("source", size);
        source.pages.push(Page::new("second", size));
        let mut target = Document::new("dest", size);
        db.insert_document(&source, SOURCE_BLANK).unwrap();
        db.insert_document(&target, SOURCE_BLANK).unwrap();
        let mut remaining = source.clone();
        target.pages.push(remaining.pages.pop().unwrap());
        db.conn.execute_batch("CREATE TRIGGER fail_transfer BEFORE INSERT ON pages WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT,'write interrupted'); END;").unwrap();
        assert!(db
            .transfer_pages(Some(&remaining), &target, Some(1))
            .is_err());
        assert_eq!(db.load_document(&source.id).unwrap().unwrap(), source);
        target.pages.pop();
        assert_eq!(db.load_document(&target.id).unwrap().unwrap(), target);
    }
}
