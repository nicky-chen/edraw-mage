use crate::{
    database::Database,
    engine::stencil::StencilPack,
    error::{AppError, AppResult},
};
use rusqlite::{params, OptionalExtension};

impl Database {
    pub fn library_packs(&self) -> AppResult<Vec<String>> {
        let mut query = self
            .conn
            .prepare("SELECT pack FROM user_libraries ORDER BY rowid")?;
        let rows = query.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    pub fn library_pack(&self, id: &str) -> AppResult<StencilPack> {
        let json: String = self
            .conn
            .query_row("SELECT pack FROM user_libraries WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .optional()?
            .ok_or_else(|| AppError::NotFound(id.into()))?;
        Ok(serde_json::from_str(&json)?)
    }
    pub fn put_library(&self, pack: &StencilPack) -> AppResult<()> {
        self.conn.execute(
            "INSERT INTO user_libraries(id,name,pack) VALUES (?1,?2,?3)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name,pack=excluded.pack",
            params![
                pack.source.id,
                pack.source.name,
                serde_json::to_string(pack)?
            ],
        )?;
        Ok(())
    }
    pub fn remove_library(&self, id: &str) -> AppResult<()> {
        self.conn
            .execute("DELETE FROM user_libraries WHERE id=?1", [id])?;
        Ok(())
    }
}
