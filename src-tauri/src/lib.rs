mod commands;
mod db;
mod engine;
mod models;

use commands::AppState;
use std::sync::Mutex;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // 앱 데이터 디렉터리에 schedule.db 를 둔다 (로컬-퍼스트).
            let dir = app
                .path()
                .app_data_dir()
                .expect("앱 데이터 디렉터리를 찾을 수 없습니다");
            std::fs::create_dir_all(&dir)?;
            let db_path = dir.join("schedule.db");
            let conn = db::open(&db_path).expect("DB 열기 실패");
            // 시작 시 통계 캐시를 현재 날짜 기준으로 재계산.
            db::rebuild_stats(&conn, chrono::Local::now().date_naive()).ok();
            app.manage(AppState { db: Mutex::new(conn) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_week,
            commands::save_event,
            commands::delete_event,
            commands::get_suggestion,
            commands::get_day_suggestions,
            commands::list_activities,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
