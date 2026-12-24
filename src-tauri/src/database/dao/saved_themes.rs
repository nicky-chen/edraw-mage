use crate::{
    database::Database,
    engine::dto::SavedTheme,
    error::{AppError, AppResult},
};

impl Database {
    pub fn saved_themes(&self) -> AppResult<Vec<SavedTheme>> {
        let mut query = self
            .conn
            .prepare("SELECT preset FROM saved_themes ORDER BY rowid DESC")?;
        let mut rows = query.query([])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            result.push(serde_json::from_str(&row.get::<_, String>(0)?)?);
        }
        Ok(result)
    }
    pub fn save_theme(&self, preset: &SavedTheme) -> AppResult<()> {
        let inserted = self.conn.execute(
            "INSERT INTO saved_themes(name,preset) VALUES (?1,?2) ON CONFLICT(name) DO NOTHING",
            rusqlite::params![preset.name, serde_json::to_string(preset)?],
        )?;
        if inserted == 0 {
            return Err(AppError::InvalidInput("主题名称已存在".into()));
        }
        Ok(())
    }
    pub fn remove_theme(&self, name: &str) -> AppResult<()> {
        self.conn
            .execute("DELETE FROM saved_themes WHERE name=?1", [name])?;
        Ok(())
    }
}
