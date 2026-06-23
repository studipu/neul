mod commands;
mod db;
mod engine;
mod models;

use commands::AppState;
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

/// 메인 창을 보이거나 숨긴다(메뉴바 토글용).
fn toggle_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

/// 떠 있는 미니 위젯 창(오늘 일정 글랜스)을 토글한다.
fn toggle_widget(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("widget") {
        let _ = w.close();
    } else {
        let _ = WebviewWindowBuilder::new(
            app,
            "widget",
            WebviewUrl::App("index.html?view=widget".into()),
        )
        .title("오늘 일정")
        .inner_size(300.0, 420.0)
        .min_inner_size(220.0, 200.0)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .transparent(true)
        .build();
    }
}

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

            // ── 메뉴바(상단바) 트레이 아이콘 ──────────────────────────
            let show_i = MenuItem::with_id(app, "show", "보이기", true, None::<&str>)?;
            let hide_i = MenuItem::with_id(app, "hide", "숨기기", true, None::<&str>)?;
            let widget_i = MenuItem::with_id(app, "widget", "위젯 보기", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_i = MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?;
            let menu =
                Menu::with_items(app, &[&show_i, &hide_i, &widget_i, &sep, &quit_i])?;

            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("일정관리")
                .menu(&menu)
                // 좌클릭은 창 토글, 우클릭(또는 길게)에서 메뉴를 띄운다.
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "hide" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.hide();
                        }
                    }
                    "widget" => toggle_widget(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            Ok(())
        })
        // 메인 창 닫기(X) = 앱 종료. 위젯 등 보조 창은 그냥 닫힌다(앱 유지).
        // 트레이에 남겨두려면 트레이 메뉴의 "숨기기"를 사용한다.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                if window.label() == "main" {
                    window.app_handle().exit(0);
                }
            }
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
