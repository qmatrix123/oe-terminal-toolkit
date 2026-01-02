use serde::{Deserialize, Serialize};
use sqlx::{sqlite::SqlitePool, FromRow};

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct ManualToolEntry {
    pub id: i64,
    pub terminal: String,
    pub tool_number: String,
    pub wire_gauge: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct NewManualEntry {
    pub terminal: String,
    pub tool_number: String,
    pub wire_gauge: Option<String>,
}

/// Initialize manual_tool_entries table
pub async fn init_manual_entries_table(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS manual_tool_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            terminal TEXT NOT NULL,
            tool_number TEXT NOT NULL,
            wire_gauge TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )",
    )
    .execute(pool)
    .await?;

    // Create index for faster queries
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_terminal ON manual_tool_entries(terminal)")
        .execute(pool)
        .await?;

    Ok(())
}

/// Add a new manual tool entry
pub async fn add_manual_entry(
    pool: &SqlitePool,
    entry: NewManualEntry,
) -> Result<i64, sqlx::Error> {
    let result = sqlx::query(
        "INSERT INTO manual_tool_entries (terminal, tool_number, wire_gauge) VALUES (?, ?, ?)",
    )
    .bind(&entry.terminal)
    .bind(&entry.tool_number)
    .bind(&entry.wire_gauge)
    .execute(pool)
    .await?;

    Ok(result.last_insert_rowid())
}

/// Get all manual entries for a specific terminal
pub async fn get_manual_entries_by_terminal(
    pool: &SqlitePool,
    terminal: &str,
) -> Result<Vec<ManualToolEntry>, sqlx::Error> {
    let entries = sqlx::query_as::<_, ManualToolEntry>(
        "SELECT id, terminal, tool_number, wire_gauge, 
                datetime(created_at, 'localtime') as created_at 
         FROM manual_tool_entries 
         WHERE terminal = ? 
         ORDER BY created_at DESC",
    )
    .bind(terminal)
    .fetch_all(pool)
    .await?;

    Ok(entries)
}

/// Get all manual entries for multiple terminals
pub async fn get_manual_entries_by_terminals(
    pool: &SqlitePool,
    terminals: Vec<String>,
) -> Result<Vec<ManualToolEntry>, sqlx::Error> {
    if terminals.is_empty() {
        return Ok(Vec::new());
    }

    let placeholders = terminals.iter().map(|_| "?").collect::<Vec<_>>().join(", ");

    let query_str = format!(
        "SELECT id, terminal, tool_number, wire_gauge, 
                datetime(created_at, 'localtime') as created_at 
         FROM manual_tool_entries 
         WHERE terminal IN ({}) 
         ORDER BY terminal, created_at DESC",
        placeholders
    );

    let mut query = sqlx::query_as::<_, ManualToolEntry>(&query_str);

    for terminal in terminals {
        query = query.bind(terminal);
    }

    let entries = query.fetch_all(pool).await?;

    Ok(entries)
}

/// Delete a manual entry by ID
pub async fn delete_manual_entry(pool: &SqlitePool, id: i64) -> Result<bool, sqlx::Error> {
    let result = sqlx::query("DELETE FROM manual_tool_entries WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await?;

    Ok(result.rows_affected() > 0)
}

/// Update a manual entry
pub async fn update_manual_entry(
    pool: &SqlitePool,
    id: i64,
    tool_number: String,
    wire_gauge: Option<String>,
) -> Result<bool, sqlx::Error> {
    let result =
        sqlx::query("UPDATE manual_tool_entries SET tool_number = ?, wire_gauge = ? WHERE id = ?")
            .bind(tool_number)
            .bind(wire_gauge)
            .bind(id)
            .execute(pool)
            .await?;

    Ok(result.rows_affected() > 0)
}
