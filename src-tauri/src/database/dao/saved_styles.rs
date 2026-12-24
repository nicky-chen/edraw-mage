use crate::{
    database::Database,
    engine::dto::{QuickStyle, QuickStyleCatalog},
    error::{AppError, AppResult},
};

impl Database {
    pub fn saved_styles(&self) -> AppResult<QuickStyleCatalog> {
        let mut catalog = QuickStyleCatalog {
            shape: vec![],
            text: vec![],
            connector: vec![],
        };
        let mut query = self
            .conn
            .prepare("SELECT id,family,preset,name FROM saved_styles ORDER BY rowid DESC")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let mut style: QuickStyle = serde_json::from_str(&row.get::<_, String>(2)?)?;
            style.id = row.get(0)?;
            style.name = row.get(3)?;
            match row.get::<_, String>(1)?.as_str() {
                "shape" => catalog.shape.push(style),
                "text" => catalog.text.push(style),
                "connector" => catalog.connector.push(style),
                _ => continue,
            }
        }
        Ok(catalog)
    }
    pub fn save_style(&self, family: &str, style: &QuickStyle) -> AppResult<()> {
        self.conn.execute("INSERT INTO saved_styles (id,family,preset) VALUES (?1,?2,?3) ON CONFLICT(family,preset) DO NOTHING",
        rusqlite::params![uuid::Uuid::new_v4().to_string(),family,serde_json::to_string(style)?])?;
        Ok(())
    }
    pub fn rename_style(&self, id: &str, name: &str) -> AppResult<()> {
        if self
            .conn
            .execute("UPDATE saved_styles SET name=?1 WHERE id=?2", [name, id])?
            == 0
        {
            return Err(AppError::NotFound("样式不存在".into()));
        }
        Ok(())
    }
    pub fn remove_style(&self, id: &str) -> AppResult<()> {
        self.conn
            .execute("DELETE FROM saved_styles WHERE id=?1", [id])?;
        Ok(())
    }
}
