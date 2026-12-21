use crate::{
    database::{now_ms, Database},
    engine::{
        comments::{CommentAction, DocComment},
        model::new_id,
    },
    error::{AppError, AppResult},
};
use rusqlite::params;

fn checked(text: &str) -> AppResult<&str> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 2000 || text.contains('\0') {
        return Err(AppError::InvalidInput("评论需为 1 到 2000 个字符".into()));
    }
    Ok(text)
}

impl Database {
    pub fn comments(&self, doc: &str, action: CommentAction) -> AppResult<Vec<DocComment>> {
        use CommentAction::*;
        let changed=match action{
        List=>1,
        Add{parent,content}=>self.conn.execute(
            "INSERT INTO comments(id,document_id,parent_id,content,created_at)
             SELECT ?1, ?2, ?3, ?4, ?5 WHERE ?3 IS NULL OR EXISTS (
              SELECT 1 FROM comments WHERE id=?3 AND document_id=?2 AND parent_id IS NULL AND resolved=0)",
            params![new_id(),doc,parent,checked(&content)?,now_ms()])?,
        Update{id,content}=>self.conn.execute("UPDATE comments SET content=?3 WHERE document_id=?1 AND id=?2",params![doc,id,checked(&content)?])?,
        Resolve{id,resolved}=>self.conn.execute("UPDATE comments SET resolved=?3 WHERE document_id=?1 AND id=?2 AND parent_id IS NULL",params![doc,id,resolved])?,
        Delete{id}=>self.conn.execute("DELETE FROM comments WHERE document_id=?1 AND id=?2",params![doc,id])?,
    };
        if changed == 0 {
            return Err(AppError::NotFound("评论不存在或已解决".into()));
        }
        let mut statement=self.conn.prepare("SELECT id,parent_id,content,created_at,resolved FROM comments WHERE document_id=?1 ORDER BY created_at,rowid")?;
        let rows = statement.query_map([doc], |row| {
            Ok(DocComment {
                id: row.get(0)?,
                parent: row.get(1)?,
                content: row.get(2)?,
                created_at: row.get(3)?,
                resolved: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Document, PageSize};
    #[test]
    fn threads_survive_restart_and_are_scoped_to_one_document() {
        use CommentAction::*;
        let path = std::env::temp_dir().join(new_id()).join("comments.db");
        let open = || Database::open(&path).unwrap();
        let first = Document::new("a", PageSize::A4_LANDSCAPE);
        let other = Document::new("b", PageSize::A4_LANDSCAPE);
        let add = |parent| Add {
            parent,
            content: "  hello  ".into(),
        };
        {
            let mut db = open();
            db.insert_document(&first, "blank").unwrap();
            db.insert_document(&other, "blank").unwrap();
            assert!(db.blank_document_is_untouched(&first.id).unwrap());
            let root = db.comments(&first.id, add(None)).unwrap().remove(0);
            assert!(!db.blank_document_is_untouched(&first.id).unwrap());
            assert_eq!(root.content, "hello");
            assert!(db.comments(&other.id, add(Some(root.id.clone()))).is_err());
            let reply = db
                .comments(&first.id, add(Some(root.id.clone())))
                .unwrap()
                .remove(1);
            assert!(db.comments(&first.id, add(Some(reply.id.clone()))).is_err());
            assert!(db.comments(&other.id, Delete { id: reply.id }).is_err());
            db.comments(
                &first.id,
                Resolve {
                    id: root.id.clone(),
                    resolved: true,
                },
            )
            .unwrap();
            assert!(db.comments(&first.id, add(Some(root.id))).is_err());
        }
        {
            let db = open();
            let rows = db.comments(&first.id, List).unwrap();
            assert_eq!(rows.len(), 2);
            assert!(rows[0].resolved);
            assert!(db.comments(&other.id, List).unwrap().is_empty());
            assert!(db
                .comments(
                    &first.id,
                    Delete {
                        id: rows[0].id.clone()
                    }
                )
                .unwrap()
                .is_empty());
            assert!(db.blank_document_is_untouched(&first.id).unwrap());
        }
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
