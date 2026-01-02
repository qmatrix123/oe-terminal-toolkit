use serde::{Deserialize, Serialize};
use sqlx::{sqlite::SqlitePool, FromRow};

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct ToolExtractionRecord {
    pub id: i64,
    pub file_name: String,
    pub file_path: String,
    pub file_hash: Option<String>,
    pub tool_number: Option<String>,
    pub extraction_time: Option<String>,
    pub status: Option<String>,
    pub terminal: Option<String>,
}

/// Initialize SQLite database connection pool
pub async fn init_db(database_path: String) -> Result<SqlitePool, sqlx::Error> {
    let database_url = format!("sqlite:{}", database_path);

    println!("Connecting to database at: {}", database_url);

    let pool = SqlitePool::connect(&database_url).await?;

    Ok(pool)
}

/// Query terminals by terminal numbers (not tool numbers)
pub async fn query_terminals_by_terminal_numbers(
    pool: &SqlitePool,
    terminal_numbers: Vec<String>,
) -> Result<Vec<ToolExtractionRecord>, sqlx::Error> {
    if terminal_numbers.is_empty() {
        return Ok(Vec::new());
    }

    // Build placeholders for SQL IN clause
    let placeholders = terminal_numbers
        .iter()
        .map(|_| "?")
        .collect::<Vec<_>>()
        .join(", ");

    let query_str = format!(
        "SELECT id, file_name, file_path, file_hash, tool_number, extraction_time, status, terminal 
         FROM tool_extraction_history 
         WHERE terminal IN ({}) 
         ORDER BY terminal, extraction_time DESC",
        placeholders
    );

    let mut query = sqlx::query_as::<_, ToolExtractionRecord>(&query_str);

    // Bind each terminal number to the query
    for terminal_number in terminal_numbers {
        query = query.bind(terminal_number);
    }

    let records = query.fetch_all(pool).await?;

    Ok(records)
}
