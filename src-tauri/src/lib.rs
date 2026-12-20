mod commands;
mod db;
mod engine;
mod llm;
mod models;
mod time;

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

/// 프런트(앱 버튼)에서 호출하는 위젯 토글 커맨드.
#[tauri::command]
fn toggle_widget_window(app: tauri::AppHandle) {
    toggle_widget(&app);
}

/// 위젯에서 호출 — 숨겨진 메인 창을 다시 띄운다.
#[tauri::command]
fn show_main_window(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 떠 있는 미니 위젯 창(오늘 일정 글랜스)을 토글한다.
fn toggle_widget(app: &tauri::AppHandle) {
    // 이미 떠 있으면 닫는다(토글).
    if let Some(w) = app.get_webview_window("widget") {
        let _ = w.close();
        return;
    }
    let built = WebviewWindowBuilder::new(
        app,
        "widget",
        WebviewUrl::App("index.html?view=widget".into()),
    )
    .title("오늘 일정")
    .inner_size(300.0, 300.0)
    .min_inner_size(220.0, 120.0)
    .decorations(false)
    // 일반 떠있는 창: 열면 앞에 보이고, 메인 앱을 클릭하면 뒤로 물러난다.
    // 투명 + 네이티브 vibrancy(NSVisualEffectView)로 둥근 프로스티드 위젯을 만든다.
    .skip_taskbar(true)
    .transparent(true)
    .build();

    if let Ok(w) = built {
        // 네이티브 프로스티드 블러 + 둥근 모서리(공개 API, 빌드 후에도 안정적).
        #[cfg(target_os = "macos")]
        {
            use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};
            let _ = apply_vibrancy(
                &w,
                NSVisualEffectMaterial::HudWindow,
                None,
                Some(18.0), // corner radius
            );
        }
        // 화면 우상단에 배치하고 표면에 띄운다.
        if let Ok(Some(mon)) = app.primary_monitor() {
            let mw = mon.size().width as f64 / mon.scale_factor();
            let _ = w.set_position(tauri::LogicalPosition::new(mw - 320.0, 44.0));
        }
        let _ = w.show();
        let _ = w.set_focus();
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
            // 스키마가 낡았으면 open() 이 DB 파일을 백업한 뒤 마이그레이션한다.
            let conn = db::open(&db_path, &dir.join("backups"))
                .map_err(|e| format!("DB 열기 실패: {e}"))?;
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
        // 메인 창 닫기(X) = 창만 숨김(앱·위젯은 계속 유지).
        // 완전 종료는 트레이 메뉴의 "종료" 또는 Cmd+Q. 위젯 등 보조 창은 그냥 닫힌다.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let _ = window.hide();
                    api.prevent_close();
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
            commands::get_day_notes,
            commands::save_day_note,
            commands::llm_get_settings,
            commands::llm_save_settings,
            commands::llm_status,
            commands::llm_parse,
            commands::llm_commit,
            toggle_widget_window,
            show_main_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
