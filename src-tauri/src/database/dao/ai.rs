use crate::{database::Database, error::AppResult};
use rusqlite::OptionalExtension;

impl Database {
    pub fn ai_preferences(&self) -> AppResult<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT config FROM ai_preferences WHERE id=1", [], |r| {
                r.get(0)
            })
            .optional()?)
    }
    pub fn set_ai_preferences(&self, config: &str) -> AppResult<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO ai_preferences(id,config) VALUES(1,?1)",
            [config],
        )?;
        Ok(())
    }
    pub fn ai_history(&self) -> AppResult<Vec<String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT entry FROM ai_history ORDER BY id DESC LIMIT 30")?;
        let entries = stmt
            .query_map([], |r| r.get(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(entries)
    }
    pub fn record_ai_exchange(&mut self, entry: Option<&str>) -> AppResult<()> {
        let tx = self.conn.transaction()?;
        if let Some(entry) = entry {
            tx.execute("INSERT INTO ai_history(entry) VALUES(?1)", [entry])?;
            tx.execute("DELETE FROM ai_history WHERE id NOT IN (SELECT id FROM ai_history ORDER BY id DESC LIMIT 30)",[])?;
        } else {
            tx.execute("DELETE FROM ai_history", [])?;
        }
        tx.commit()?;
        Ok(())
    }
}
