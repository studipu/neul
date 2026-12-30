mod categories;
mod classify;
mod commands;
mod db;
mod engine;
mod gcal;
mod llm;
mod mcp;
mod menubar;
mod models;
mod ollama;
mod quick;
mod recovery;
mod time;
mod transfer;
mod when;
mod widget;

use commands::AppState;
use recovery::{AppPaths, StartupState};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WindowEvent,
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

/// 메인 창의 위젯 버튼: 메인 창을 숨기고 위젯을 띄운다.
#[tauri::command]
fn switch_to_widget(app: tauri::AppHandle) {
    widget::switch_from_main(&app);
}

/// 웹뷰의 오류·CSP 차단을 앱 로그 파일로 남긴다(문의 대응용).
/// 프론트는 일정 내용이 아닌 오류 위치·종류만 보낸다. 길이는 잘라서 남긴다.
#[tauri::command]
fn client_log(window: tauri::WebviewWindow, level: String, message: String) {
    let msg: String = message.chars().take(500).collect();
    let who = window.label().to_string();
    match level.as_str() {
        "error" => log::error!(target: "webview", "[{who}] {msg}"),
        "warn" => log::warn!(target: "webview", "[{who}] {msg}"),
        _ => log::info!(target: "webview", "[{who}] {msg}"),
    }
}

/// 로그인 시 자동 실행 여부.
#[tauri::command]
fn autostart_get(app: tauri::AppHandle) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

/// 로그인 시 자동 실행을 켜거나 끈다(macOS: ~/Library/LaunchAgents). 바뀐 뒤 상태를 돌려준다.
#[tauri::command]
fn autostart_set(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    let al = app.autolaunch();
    if enabled { al.enable() } else { al.disable() }.map_err(|e| e.to_string())?;
    log::info!("로그인 시 자동 실행: {}", if enabled { "켬" } else { "끔" });
    al.is_enabled().map_err(|e| e.to_string())
}

/// 로그인 자동 실행으로 켜졌을 때 붙는 인자. 이때는 창 없이 트레이에서만 시작한다.
const AUTOSTART_ARG: &str = "--autostart";

/// 위젯에서 호출 — 메인 창을 띄우고 위젯을 닫는다.
#[tauri::command]
fn show_main_window(app: tauri::AppHandle) {
    show_main(&app);
    widget::close(&app);
}

/// 일일 백업을 별도 연결로 만든다(시작을 늦추지 않게). 실패해도 앱은 계속 돈다.
/// 메뉴 막대에 며칠씩 켜 두는 앱이라 한 시간마다 날짜가 바뀌었는지 본다.
fn spawn_daily_backup(db_path: std::path::PathBuf, backup_dir: std::path::PathBuf) {
    // 파일이 없을 때 빈 DB를 만들지 않도록 CREATE 는 빼고 연다.
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE;
    std::thread::spawn(move || loop {
        let res = rusqlite::Connection::open_with_flags(&db_path, flags)
            .map_err(|e| e.to_string())
            .and_then(|c| db::daily_backup(&c, &backup_dir, chrono::Local::now().date_naive()));
        match res {
            Ok(Some(p)) => log::info!("일일 백업: {}", p.display()),
            Ok(None) => {}
            Err(e) => log::warn!("일일 백업 실패: {e}"),
        }
        std::thread::sleep(std::time::Duration::from_secs(3600));
    });
}

/// 메인 창을 앞으로 가져온다(두 번째 실행, 트레이 "보이기").
pub(crate) fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 앱 데이터 폴더. 개발 빌드에서만 `SCHEDULE_AGENT_DATA_DIR` 로 바꿀 수 있다
/// (실제 데이터를 건드리지 않고 복구 화면 등을 시험하기 위해서). 배포 빌드는 무시한다.
fn data_dir(app: &tauri::App) -> Result<std::path::PathBuf, String> {
    #[cfg(debug_assertions)]
    if let Some(d) = std::env::var_os("SCHEDULE_AGENT_DATA_DIR") {
        return Ok(d.into());
    }
    app.path()
        .app_data_dir()
        .map_err(|e| format!("앱 데이터 폴더를 찾을 수 없습니다: {e}"))
}

/// 패닉도 로그 파일에 남긴다(사용자가 문의할 때 진단용).
fn install_panic_log() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("panic: {info}");
        default(info);
    }));
}

/// macOS 메뉴 막대: Tauri 기본 메뉴와 같은 구성·단축키에 한국어 이름만 붙인다.
/// (기본 메뉴는 영어 항목명을 쓴다.)
#[cfg(target_os = "macos")]
fn korean_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use tauri::menu::{AboutMetadata, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
    fn p(text: &'static str) -> Option<&'static str> {
        Some(text)
    }
    let about = AboutMetadata {
        name: Some("늘".into()),
        version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };
    let app_menu = Submenu::with_items(
        app,
        "늘",
        true,
        &[
            &PredefinedMenuItem::about(app, p("늘에 관하여"), Some(about))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, p("서비스"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, p("늘 가리기"))?,
            &PredefinedMenuItem::hide_others(app, p("기타 가리기"))?,
            &PredefinedMenuItem::show_all(app, p("모두 보기"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, p("늘 종료"))?,
        ],
    )?;
    let file_menu = Submenu::with_items(
        app,
        "파일",
        true,
        &[&PredefinedMenuItem::close_window(app, p("윈도우 닫기"))?],
    )?;
    let edit_menu = Submenu::with_items(
        app,
        "편집",
        true,
        &[
            &PredefinedMenuItem::undo(app, p("실행 취소"))?,
            &PredefinedMenuItem::redo(app, p("실행 복귀"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, p("오려두기"))?,
            &PredefinedMenuItem::copy(app, p("복사하기"))?,
            &PredefinedMenuItem::paste(app, p("붙여넣기"))?,
            &PredefinedMenuItem::select_all(app, p("전체 선택"))?,
        ],
    )?;
    let view_menu = Submenu::with_items(
        app,
        "보기",
        true,
        &[&PredefinedMenuItem::fullscreen(app, p("전체 화면 시작"))?],
    )?;
    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "윈도우",
        true,
        &[
            &PredefinedMenuItem::minimize(app, p("최소화"))?,
            &PredefinedMenuItem::maximize(app, p("확대/축소"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, p("윈도우 닫기"))?,
        ],
    )?;
    let help_menu = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "도움말", true, &[])?;
    Menu::with_items(
        app,
        &[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu, &help_menu],
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Claude 가 띄운 중계 프로세스. 앱을 시작하기 전에 갈라져 창도 DB 도 열지 않는다.
    if std::env::args().nth(1).as_deref() == Some(mcp::ARG) {
        return mcp::relay();
    }
    use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(korean_menu);

    builder
        // 두 번째 실행은 새 프로세스를 띄우지 않고 기존 창을 앞으로 가져온다.
        // 같은 DB를 두 프로세스가 쓰지 않게 하는 장치이기도 하다. (가장 먼저 등록)
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        // 로그: 앱 로그 폴더에 5MB씩 최대 3개. 일정 라벨 같은 내용은 남기지 않는다.
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    Target::new(TargetKind::LogDir { file_name: Some("app".into()) }),
                    Target::new(TargetKind::Stdout),
                ])
                .level(log::LevelFilter::Info)
                .max_file_size(5_000_000)
                .rotation_strategy(RotationStrategy::KeepSome(3))
                .timezone_strategy(TimezoneStrategy::UseLocal)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        // 로그인 시 자동 실행 — 기본은 꺼짐, 설정에서 켠다.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        .setup(|app| {
            install_panic_log();
            log::info!(
                "시작: v{} ({} {})",
                app.package_info().version,
                std::env::consts::OS,
                std::env::consts::ARCH
            );

            // 앱 데이터 디렉터리에 schedule.db 를 둔다 (로컬-퍼스트).
            let dir = data_dir(app)?;
            std::fs::create_dir_all(&dir)?;
            mcp::start(app.handle(), &dir);
            let paths = AppPaths::new(dir, app.path().app_log_dir().ok());

            // DB를 열지 못해도 앱은 뜬다 — 프론트가 복구 화면을 보여 준다.
            // 스키마가 낡았으면 open() 이 backups/ 에 백업한 뒤 마이그레이션한다.
            let error = match db::open(&paths.db_path, &paths.backup_dir) {
                Ok(conn) => {
                    // 시작 시 통계 캐시를 현재 날짜 기준으로 재계산.
                    db::rebuild_stats(&conn, chrono::Local::now().date_naive()).ok();
                    app.manage(widget::WidgetState(Mutex::new(widget::load(&conn))));
                    app.manage(AppState { db: Mutex::new(conn) });
                    spawn_daily_backup(paths.db_path.clone(), paths.backup_dir.clone());
                    // 구글 캘린더 연동(선택). 연결돼 있지 않으면 아무것도 보내지 않는다.
                    gcal::start_worker(app.handle().clone());
                    None
                }
                Err(e) => {
                    log::error!("DB 열기 실패: {e}");
                    Some(e)
                }
            };
            // 로그인 자동 실행이면 창을 띄우지 않는다(트레이 아이콘으로 연다).
            // 복구가 필요한 상태라면 사용자가 알아야 하므로 창을 그대로 둔다.
            let from_login = std::env::args().any(|a| a == AUTOSTART_ARG);
            if from_login && error.is_none() {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
                log::info!("로그인 자동 실행: 창 없이 시작");
            }
            app.manage(StartupState { error });
            app.manage(paths);

            // ── 메뉴바(상단바) 트레이 아이콘 ──────────────────────────
            let show_i = MenuItem::with_id(app, "show", "보이기", true, None::<&str>)?;
            let hide_i = MenuItem::with_id(app, "hide", "숨기기", true, None::<&str>)?;
            let widget_i = MenuItem::with_id(app, "widget", "위젯 보기 (⌃⌥N)", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_i = MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?;
            let menu =
                Menu::with_items(app, &[&show_i, &hide_i, &widget_i, &sep, &quit_i])?;

            // 맥은 배경 없는 단색 아이콘을 템플릿으로 줘서 메뉴 막대 색에 맞춰 그리게 한다.
            // 다른 운영체제에는 템플릿이 없어 검은 그림이 묻히므로 앱 아이콘을 쓴다.
            let tray_icon = if cfg!(target_os = "macos") {
                tauri::include_image!("./icons/tray.png")
            } else {
                app.default_window_icon().unwrap().clone()
            };
            TrayIconBuilder::with_id(menubar::TRAY_ID)
                .icon(tray_icon)
                .icon_as_template(cfg!(target_os = "macos"))
                .tooltip("늘")
                .menu(&menu)
                // 좌클릭은 창 토글, 우클릭(또는 길게)에서 메뉴를 띄운다.
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main(app),
                    "hide" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.hide();
                        }
                    }
                    "widget" => widget::toggle(app),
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
            // 아이콘 옆에 지금 일정을 적는다(DB 를 연 경우만).
            if app.try_state::<AppState>().is_some() {
                menubar::start(app.handle());
            }

            // 어디서든 ⌃⌥N 으로 위젯을 열고 빠른 추가 칸에 바로 쓴다.
            // 다른 앱이 이미 쓰고 있으면 등록에 실패할 뿐 앱은 그대로 돈다.
            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
                let sc = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN);
                app.handle().plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(move |app, s, e| {
                            if e.state == ShortcutState::Pressed && s == &sc {
                                widget::on_shortcut(app);
                            }
                        })
                        .build(),
                )?;
                if let Err(e) = app.global_shortcut().register(sc) {
                    log::warn!("위젯 단축키(⌃⌥N)를 등록하지 못함: {e}");
                }
            }

            // 지난번에 위젯을 띄워 둔 채 끝냈으면 다시 띄운다(DB 를 연 경우만).
            if app.try_state::<widget::WidgetState>().is_some() {
                widget::restore(app.handle());
            }

            Ok(())
        })
        // 메인 창 닫기(X) = 창만 숨김(앱·위젯은 계속 유지).
        // 완전 종료는 트레이 메뉴의 "종료" 또는 Cmd+Q. 위젯 등 보조 창은 그냥 닫힌다.
        .on_window_event(|window, event| {
            if window.label() == widget::LABEL {
                widget::on_window_event(window, event);
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_week,
            commands::get_range,
            commands::save_event,
            commands::delete_event,
            commands::get_suggestion,
            commands::get_day_suggestions,
            commands::list_activities,
            categories::list_categories,
            categories::save_category,
            categories::delete_category,
            categories::set_activity_category,
            categories::set_activity_color,
            commands::get_day_notes,
            commands::save_day_note,
            commands::llm_get_settings,
            commands::llm_save_settings,
            commands::llm_status,
            commands::llm_parse,
            commands::llm_commit,
            ollama::llm_start,
            ollama::llm_open_download,
            ollama::llm_pull,
            ollama::llm_pull_cancel,
            classify::llm_suggest_categories,
            classify::apply_activity_categories,
            gcal::gcal_status,
            gcal::gcal_save_settings,
            gcal::gcal_connect,
            gcal::gcal_sync_now,
            gcal::gcal_disconnect,
            recovery::startup_status,
            recovery::list_backups,
            recovery::restore_backup,
            recovery::open_folder,
            recovery::restart_app,
            transfer::export_events,
            transfer::backup_now,
            transfer::import_events,
            transfer::cancel_import,
            switch_to_widget,
            show_main_window,
            widget::widget_get_prefs,
            widget::widget_set_mode,
            widget::open_in_main,
            quick::widget_parse,
            quick::widget_commit,
            client_log,
            autostart_get,
            autostart_set,
            menubar::menubar_get,
            menubar::menubar_set,
            mcp::mcp_get,
            mcp::mcp_set,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                widget::persist(app);
                ollama::stop_child();
            }
        });
}
