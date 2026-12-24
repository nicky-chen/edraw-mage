use super::{assets, documents, slideshows};
use crate::{
    database::{now_ms, AssetRecord, Database},
    engine::{
        file_format::{self, Project},
        image,
        model::{new_id, Document},
    },
    error::{AppError, AppResult},
};
use rusqlite::{params, OptionalExtension};
use std::collections::HashMap;

fn metadata(is_file: bool, bytes: &[u8]) -> AppResult<(&'static str, u32, u32)> {
    if is_file {
        return Ok((crate::engine::attachment::MIME, 0, 0));
    }
    let (format, size) = image::image_bytes(bytes)?;
    Ok((format.mime, size.width, size.height))
}
impl Database {
    /// 资源去重、引用重映射、文档及方案共用事务。失败时不产生可见的半份副本。
    pub fn import_project(&mut self, project: &mut Project, path: Option<&str>) -> AppResult<()> {
        let order = self.next_opened_at()?;
        let tx = self.conn.transaction()?;
        let mut map = HashMap::new();
        let files = project.attachment_ids()?;
        for (id, bytes) in &project.assets {
            let (mime, width, height) = metadata(files.contains(id), bytes)?;
            let existing = tx
                .query_row(
                    "SELECT id FROM assets WHERE mime=?1 AND data=?2 LIMIT 1",
                    params![mime, bytes],
                    |row| row.get::<_, String>(0),
                )
                .optional()?;
            let target = if let Some(id) = existing {
                id
            } else {
                let record = AssetRecord {
                    id: new_id(),
                    data: bytes.clone(),
                    mime: mime.into(),
                    width,
                    height,
                };
                assets::insert_asset(&tx, &record)?;
                record.id
            };
            map.insert(id.clone(), target);
        }
        project.remap(&map)?;
        project.assets = std::mem::take(&mut project.assets)
            .into_iter()
            .map(|(old, data)| (map[&old].clone(), data))
            .collect();
        documents::insert_rows(&tx, &project.doc, "import", order)?;
        slideshows::insert_plans(&tx, &project.doc.id, &project.shows)?;
        if let Some(path) = path {
            tx.execute(
                "INSERT INTO project_paths(document_id,path,snapshot) VALUES(?1,?2,?3)",
                params![project.doc.id, path, project.encode()?],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
    /// 恢复同一数据库内的自动保存。资源按引用共享，避免把整套图片装进内存。
    pub fn recover_document(&mut self, id: &str, name: &str) -> AppResult<Document> {
        self.recover_many(&[(id.into(), name.into())])
    }

    /// 全部副本共用一个事务。逐个加载，最后一份成为当前文档。
    pub fn recover_many(&mut self, copies: &[(String, String)]) -> AppResult<Document> {
        let order = self.next_opened_at()?;
        let tx = self.conn.unchecked_transaction()?;
        let mut last = None;
        for (offset, (id, name)) in copies.iter().enumerate() {
            let mut doc = self
                .load_document(id)?
                .ok_or_else(|| AppError::NotFound("没有可恢复的文档".into()))?;
            let mut shows = self.load_slideshows(id)?;
            doc.title = name.trim().into();
            file_format::reidentify(&mut doc, &mut shows);
            for asset in file_format::references(&doc) {
                if !tx
                    .prepare_cached("SELECT 1 FROM assets WHERE id=?1")?
                    .exists([asset])?
                {
                    return Err(AppError::NotFound("缺少文档资源".into()));
                }
            }
            documents::insert_rows(&tx, &doc, "import", order + offset as i64)?;
            slideshows::insert_plans(&tx, &doc.id, &shows)?;
            last = Some(doc);
        }
        let last = last.ok_or_else(|| AppError::InvalidInput("请选择恢复项".into()))?;
        tx.commit()?;
        Ok(last)
    }

    pub fn restore_linked(&mut self, id: &str) -> AppResult<()> {
        let bytes = self
            .project_snapshot(id)?
            .ok_or_else(|| AppError::NotFound(id.into()))?;
        let archive = Project::decode(&bytes)?;
        if archive.doc.id != id {
            return Err(AppError::InvalidInput("版本与文档不匹配".into()));
        }
        let tx = self.conn.transaction()?;
        let files = archive.attachment_ids()?;
        for (asset_id, data) in archive.assets {
            let (mime, width, height) = metadata(files.contains(&asset_id), &data)?;
            tx.execute(
                "INSERT OR IGNORE INTO assets(id,mime,data,width,height) VALUES(?1,?2,?3,?4,?5)",
                params![asset_id, mime, data, width, height],
            )?;
        }
        documents::replace_pages(&tx, &archive.doc)?;
        tx.execute("DELETE FROM slideshows WHERE document_id=?1", [id])?;
        slideshows::insert_plans(&tx, id, &archive.shows)?;
        tx.commit()?;
        Ok(())
    }
    pub fn project_store(&self, owner: Option<&str>, name: &str, bytes: &[u8]) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO project_records(id,name,owner,created_at,data) VALUES(?1,?2,?3,?4,?5)",
            params![new_id(), name, owner, now_ms(), bytes],
        )?;
        Ok(())
    }
    pub fn project_list(&self, owner: Option<&str>) -> AppResult<Vec<(String, String, i64)>> {
        let mut query=self.conn.prepare("SELECT id,name,created_at FROM project_records WHERE owner IS ?1 ORDER BY created_at DESC,rowid DESC")?;
        let rows = query
            .query_map([owner], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<Result<_, _>>()?;
        Ok(rows)
    }
    pub fn project_record(&self, id: &str) -> AppResult<Vec<u8>> {
        Ok(self
            .conn
            .query_row("SELECT data FROM project_records WHERE id=?1", [id], |r| {
                r.get(0)
            })?)
    }
    pub fn change_record(&self, id: &str, name: Option<&str>) -> AppResult<()> {
        let count = if let Some(name) = name {
            self.conn.execute(
                "UPDATE project_records SET name=?2 WHERE id=?1",
                params![id, name],
            )?
        } else {
            self.conn
                .execute("DELETE FROM project_records WHERE id=?1", [id])?
        };
        if count == 0 {
            return Err(AppError::NotFound("记录已删除".into()));
        }
        Ok(())
    }
    pub fn project_path(&self, id: &str) -> AppResult<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT path FROM project_paths WHERE document_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?)
    }
    pub fn linked_document(&self, path: &str) -> AppResult<Option<String>> {
        let direct = self
            .conn
            .query_row(
                "SELECT document_id FROM project_paths WHERE path=?1",
                [path],
                |r| r.get(0),
            )
            .optional()?;
        if direct.is_some() {
            return Ok(direct);
        }

        // 路径文本不同仍可能是同一个文件。对文件尚不存在的路径也检查父目录别名。
        let target = std::path::Path::new(path);
        let file = same_file::Handle::from_path(target).ok();
        let parent = target.parent().and_then(|p| p.canonicalize().ok());
        if file.is_none() && parent.is_none() {
            return Ok(None);
        }
        let mut stmt = self
            .conn
            .prepare("SELECT document_id,path FROM project_paths")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let saved = std::path::PathBuf::from(row.get::<_, String>(1)?);
            let same_path = parent.is_some()
                && saved.file_name() == target.file_name()
                && saved.parent().and_then(|p| p.canonicalize().ok()) == parent;
            if same_path
                || file
                    .as_ref()
                    .is_some_and(|f| same_file::Handle::from_path(&saved).as_ref().ok() == Some(f))
            {
                return Ok(Some(row.get(0)?));
            }
        }
        Ok(None)
    }
    pub fn link_project(&mut self, id: &str, path: &str, bytes: &[u8]) -> AppResult<()> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO project_paths(document_id,path,snapshot) VALUES(?1,?2,?3)",
            params![id, path, bytes],
        )?;
        tx.execute("UPDATE documents SET edited=1 WHERE id=?1", [id])?;
        tx.commit()?;
        Ok(())
    }
    pub fn project_snapshot(&self, id: &str) -> AppResult<Option<Vec<u8>>> {
        Ok(self
            .conn
            .query_row(
                "SELECT snapshot FROM project_paths WHERE document_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?)
    }
}

#[test]
fn restore_linked_project_recovers_background_and_slide_sequence() {
    use crate::engine::{
        model::{BackgroundImage, Document, PageSize},
        slideshow::Slideshow,
    };
    let mut db = Database::open_in_memory().unwrap();
    let mut doc = Document::new(
        "snapshot",
        PageSize {
            width: 842.,
            height: 595.,
        },
    );
    let image = new_id();
    let data = br#"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="16"></svg>"#.to_vec();
    let id = doc.id.clone();
    db.insert_document(&doc, "blank").unwrap();
    doc.pages[0].background_image = Some(BackgroundImage {
        asset_id: image.clone(),
        fit: Default::default(),
        width: 64.,
        height: 16.,
    });
    let page = doc.pages[0].id.clone();
    let project = Project {
        doc,
        assets: [(image.clone(), data.clone())].into(),
        shows: vec![Slideshow {
            regions: Some(vec![
                None,
                Some(crate::engine::dto::SlideRegion {
                    x: 10.,
                    y: 5.,
                    width: 150.,
                    height: 100.,
                    wide: false,
                }),
            ]),
            id: new_id(),
            name: "sequence".into(),
            pages: vec![page.clone(), page],
        }],
    };
    db.link_project(&id, "example.emage", &project.encode().unwrap())
        .unwrap();
    assert_eq!(
        db.linked_document("example.emage").unwrap(),
        Some(id.clone())
    );
    db.restore_linked(&id).unwrap();
    assert_eq!(db.load_document(&id).unwrap().unwrap(), project.doc);
    assert_eq!(db.load_slideshows(&id).unwrap(), project.shows);
    assert_eq!(db.load_asset(&image).unwrap().unwrap().data, data);
    let copy = db.recover_document(&id, "copy").unwrap();
    assert_ne!(copy.id, id);
    assert_eq!(copy.title, "copy");
    assert_ne!(copy.pages[0].id, project.doc.pages[0].id);
    assert_eq!(
        copy.pages[0].background_image,
        project.doc.pages[0].background_image
    );
    assert!(db.project_path(&copy.id).unwrap().is_none());
    assert_eq!(
        db.project_path(&id).unwrap().as_deref(),
        Some("example.emage")
    );
    let shows = db.load_slideshows(&copy.id).unwrap();
    assert_ne!(shows[0].id, project.shows[0].id);
    assert_eq!(shows[0].pages, vec![copy.pages[0].id.clone(); 2]);
    assert_eq!(shows[0].regions, project.shows[0].regions);
    assert_eq!(db.load_document(&id).unwrap().unwrap(), project.doc);
    assert!(db.recover_document("missing", "copy").is_err());
    assert_eq!(db.list_documents().unwrap().len(), 2);
}

#[test]
fn recovery_dismissal_preserves_originals_and_rolls_back_stale_batches() {
    use crate::engine::model::PageSize;
    let mut db = Database::open_in_memory().unwrap();
    let doc = Document::new(
        "source",
        PageSize {
            width: 500.,
            height: 300.,
        },
    );
    db.insert_document(&doc, "import").unwrap();
    let another = db.recover_document(&doc.id, "second").unwrap();
    let rows = db.recovery_list().unwrap();
    let entries: Vec<_> = rows
        .iter()
        .map(|r| (r.id.clone(), r.updated_at as f64))
        .collect();
    db.save_document(&another).unwrap();
    assert!(db.dismiss_recovery(&entries).is_err());
    assert_eq!(db.recovery_list().unwrap().len(), 2);
    db.dismiss_recovery(&entries[..1]).unwrap();
    assert_eq!(db.recovery_list().unwrap()[0].id, another.id);
    assert_eq!(db.list_documents().unwrap().len(), 2);
    assert_eq!(db.load_document(&doc.id).unwrap().unwrap(), doc);
    db.remember_page(&doc.id, 0).unwrap();
    assert_eq!(db.recovery_list().unwrap().len(), 1);
    db.save_document(&doc).unwrap();
    assert_eq!(db.recovery_list().unwrap().len(), 2);
    let mut copies = vec![
        (doc.id.clone(), "one".into()),
        ("missing".into(), "two".into()),
    ];
    assert!(db.recover_many(&copies).is_err());
    assert_eq!(db.list_documents().unwrap().len(), 2);
    copies[1].0 = another.id;
    let current = db.recover_many(&copies).unwrap();
    let rows = db.list_documents().unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[2].title, "one");
    assert_eq!(rows[3].title, "two");
    assert_eq!(rows[3].id, current.id);
    assert_eq!(db.latest_open_document().unwrap().unwrap().id, current.id);
}

#[test]
fn linked_project_aliases_preserve_the_owner_and_ignore_unrelated_names() {
    use crate::engine::model::PageSize;
    let mut db = Database::open_in_memory().unwrap();
    let doc = Document::new("工程", PageSize::A4_LANDSCAPE);
    db.insert_document(&doc, "blank").unwrap();
    let dir = std::env::temp_dir().join(new_id());
    std::fs::create_dir(&dir).unwrap();
    let original = dir.join("original.emage");
    let alias = dir.join("alias.emage");
    std::fs::write(&original, b"original").unwrap();
    std::fs::hard_link(&original, &alias).unwrap();
    db.link_project(&doc.id, &original.to_string_lossy(), b"snapshot")
        .unwrap();
    let owner = |p: &std::path::Path| db.linked_document(&p.to_string_lossy()).unwrap();
    assert_eq!(owner(&alias), Some(doc.id.clone()));
    let sub = dir.join("nested");
    std::fs::create_dir(&sub).unwrap();
    let other = sub.join("original.emage");
    std::fs::write(&other, b"other").unwrap();
    assert_eq!(owner(&other), None);
    #[cfg(unix)]
    {
        let link = dir.join("link");
        std::os::unix::fs::symlink(&dir, &link).unwrap();
        assert_eq!(owner(&link.join("original.emage")), Some(doc.id.clone()));
    }
    std::fs::remove_file(&original).unwrap();
    assert_eq!(owner(&sub.join("../original.emage")), Some(doc.id.clone()));
    assert_eq!(owner(&alias), None);
    std::fs::remove_dir_all(dir).unwrap();
}
