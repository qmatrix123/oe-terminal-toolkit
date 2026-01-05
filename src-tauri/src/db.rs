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

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct QueryLog {
    pub id: i64,
    pub query_time: String,
    pub username: String,
    pub terminals: String,
    pub result_count: i64,
}

pub async fn init_db(database_path: String) -> Result<SqlitePool, sqlx::Error> {
    let database_url = format!("sqlite:{}", database_path);

    println!("Connecting to database at: {}", database_url);

    let pool = SqlitePool::connect(&database_url).await?;

    Ok(pool)
}

pub async fn init_query_logs_table(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    let query = r#"
        CREATE TABLE IF NOT EXISTS query_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            query_time TEXT NOT NULL,
            username TEXT NOT NULL,
            terminals TEXT NOT NULL,
            result_count INTEGER NOT NULL DEFAULT 0
        )
    "#;

    sqlx::query(query).execute(pool).await?;

    Ok(())
}

pub async fn add_query_log(
    pool: &SqlitePool,
    username: String,
    terminals: String,
    result_count: i64,
) -> Result<i64, sqlx::Error> {
    let query = r#"
        INSERT INTO query_logs (query_time, username, terminals, result_count)
        VALUES (datetime('now'), ?, ?, ?)
    "#;

    let result = sqlx::query(query)
        .bind(username)
        .bind(terminals)
        .bind(result_count)
        .execute(pool)
        .await?;

    Ok(result.last_insert_rowid())
}

pub async fn get_query_logs(
    pool: &SqlitePool,
    limit: Option<i64>,
) -> Result<Vec<QueryLog>, sqlx::Error> {
    let limit = limit.unwrap_or(100);

    let query = r#"
        SELECT id, query_time, username, terminals, result_count
        FROM query_logs
        ORDER BY query_time DESC
        LIMIT ?
    "#;

    let logs = sqlx::query_as::<_, QueryLog>(query)
        .bind(limit)
        .fetch_all(pool)
        .await?;

    Ok(logs)
}

pub async fn get_query_logs_by_date(
    pool: &SqlitePool,
    start_date: &str,
    end_date: &str,
) -> Result<Vec<QueryLog>, sqlx::Error> {
    let query = r#"
        SELECT id, query_time, username, terminals, result_count
        FROM query_logs
        WHERE query_time BETWEEN ? AND ?
        ORDER BY query_time DESC
    "#;

    let logs = sqlx::query_as::<_, QueryLog>(query)
        .bind(start_date)
        .bind(end_date)
        .fetch_all(pool)
        .await?;

    Ok(logs)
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
