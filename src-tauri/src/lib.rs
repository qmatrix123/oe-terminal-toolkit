mod db;
mod manual_entries;

use calamine::{open_workbook, Reader, Xlsx};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::HashSet;
use std::fs;
use tauri::{Manager, State};
use whoami::username;

#[derive(Deserialize)]
struct Config {
    excel_file_path: String,
    sheet_name: String,
    database_path: String,
}

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[tauri::command]
async fn query_terminals(
    pool: State<'_, SqlitePool>,
    tool_numbers: Vec<String>,
) -> Result<Vec<db::ToolExtractionRecord>, String> {
    let records = db::query_terminals_by_terminal_numbers(&pool, tool_numbers.clone())
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    let current_user = username();
    let terminals_str = tool_numbers.join(", ");
    let _ = db::add_query_log(
        &pool,
        current_user,
        terminals_str,
        records.len() as i64,
    ).await;

    Ok(records)
}

#[tauri::command]
async fn add_manual_tool_entry(
    pool: State<'_, SqlitePool>,
    terminal: String,
    tool_number: String,
    wire_gauge: Option<String>,
) -> Result<i64, String> {
    let entry = manual_entries::NewManualEntry {
        terminal,
        tool_number,
        wire_gauge,
    };

    manual_entries::add_manual_entry(&pool, entry)
        .await
        .map_err(|e| format!("Database error: {}", e))
}

#[tauri::command]
async fn get_manual_entries(
    pool: State<'_, SqlitePool>,
    terminal: String,
) -> Result<Vec<manual_entries::ManualToolEntry>, String> {
    manual_entries::get_manual_entries_by_terminal(&pool, &terminal)
        .await
        .map_err(|e| format!("Database error: {}", e))
}

#[tauri::command]
async fn get_manual_entries_batch(
    pool: State<'_, SqlitePool>,
    terminals: Vec<String>,
) -> Result<Vec<manual_entries::ManualToolEntry>, String> {
    manual_entries::get_manual_entries_by_terminals(&pool, terminals)
        .await
        .map_err(|e| format!("Database error: {}", e))
}

#[tauri::command]
async fn delete_manual_entry(pool: State<'_, SqlitePool>, id: i64) -> Result<bool, String> {
    manual_entries::delete_manual_entry(&pool, id)
        .await
        .map_err(|e| format!("Database error: {}", e))
}

#[tauri::command]
async fn update_manual_entry(
    pool: State<'_, SqlitePool>,
    id: i64,
    tool_number: String,
    wire_gauge: Option<String>,
) -> Result<bool, String> {
    manual_entries::update_manual_entry(&pool, id, tool_number, wire_gauge)
        .await
        .map_err(|e| format!("Database error: {}", e))
}

#[tauri::command]
async fn get_query_logs(
    pool: State<'_, SqlitePool>,
    limit: Option<i64>,
) -> Result<Vec<db::QueryLog>, String> {
    let logs = db::get_query_logs(&pool, limit)
        .await
        .map_err(|e| format!("Database error: {}", e))?;
    Ok(logs)
}

#[tauri::command]
async fn open_pdf(app: tauri::AppHandle, file_path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    app.opener()
        .open_url(&file_path, None::<&str>)
        .map_err(|e| format!("Failed to open PDF: {}", e))
}

#[tauri::command]
async fn open_excel_file(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    // Resolve config.json path relative to the app's resource directory
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("Failed to get resource directory: {}", e))?;

    let config_path = resource_dir.join("config.json");

    let config_content = fs::read_to_string(&config_path)
        .map_err(|e| format!("Failed to read config.json at {:?}: {}", config_path, e))?;

    let config: Config = serde_json::from_str(&config_content)
        .map_err(|e| format!("Failed to parse config.json: {}", e))?;

    // Resolve Excel file path - if it's not absolute, treat it as relative to resource directory
    let excel_path = if std::path::Path::new(&config.excel_file_path).is_absolute() {
        config.excel_file_path.clone()
    } else {
        resource_dir
            .join(&config.excel_file_path)
            .to_string_lossy()
            .to_string()
    };

    // Check if file exists
    if !std::path::Path::new(&excel_path).exists() {
        return Err(format!("Excel file not found: {}", excel_path));
    }

    app.opener()
        .open_url(&excel_path, None::<&str>)
        .map_err(|e| format!("Failed to open Excel file: {}", e))
}

#[tauri::command]
async fn get_local_tool_heads(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    // Resolve config.json path relative to the app's resource directory
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("Failed to get resource directory: {}", e))?;

    let config_path = resource_dir.join("config.json");

    let config_content = fs::read_to_string(&config_path)
        .map_err(|e| format!("Failed to read config.json at {:?}: {}", config_path, e))?;

    let config: Config = serde_json::from_str(&config_content)
        .map_err(|e| format!("Failed to parse config.json: {}", e))?;

    // Resolve Excel file path - if it's not absolute, treat it as relative to resource directory
    let excel_path = if std::path::Path::new(&config.excel_file_path).is_absolute() {
        config.excel_file_path.clone()
    } else {
        resource_dir
            .join(&config.excel_file_path)
            .to_string_lossy()
            .to_string()
    };

    let mut workbook: Xlsx<_> = open_workbook(&excel_path)
        .map_err(|e| format!("Failed to open Excel file at '{}': {}", excel_path, e))?;

    // Use the configured sheet name
    let sheet_name = &config.sheet_name;

    let range = workbook
        .worksheet_range(sheet_name)
        .map_err(|e| format!("Failed to read sheet '{}': {}", sheet_name, e))?;

    // Read column B (index 1) and deduplicate, skip header row
    let mut tool_heads = HashSet::new();

    for (idx, row) in range.rows().enumerate() {
        // Skip the first row (header)
        if idx == 0 {
            continue;
        }

        if let Some(cell) = row.get(1) {
            // Column B is index 1
            let value = cell.to_string().trim().to_string();
            if !value.is_empty() {
                tool_heads.insert(value);
            }
        }
    }

    Ok(tool_heads.into_iter().collect())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            tauri::async_runtime::block_on(async {
                // Read config.json to get database path
                let resource_dir = app
                    .path()
                    .resource_dir()
                    .expect("Failed to get resource directory");

                let config_path = resource_dir.join("config.json");
                let config_content = fs::read_to_string(&config_path)
                    .expect(&format!("Failed to read config.json at {:?}", config_path));

                let config: Config = serde_json::from_str(&config_content)
                    .expect("Failed to parse config.json at startup");

                // Initialize database with configured path
                let pool = db::init_db(config.database_path)
                    .await
                    .expect("Failed to initialize database");

                // Initialize manual entries table
                manual_entries::init_manual_entries_table(&pool)
                    .await
                    .expect("Failed to initialize manual entries table");

                // Initialize query logs table
                db::init_query_logs_table(&pool)
                    .await
                    .expect("Failed to initialize query logs table");

                // Store the pool in app state
                app.manage(pool);
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            query_terminals,
            add_manual_tool_entry,
            get_manual_entries,
            get_manual_entries_batch,
            delete_manual_entry,
            update_manual_entry,
            get_query_logs,
            open_pdf,
            open_excel_file,
            get_local_tool_heads
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
