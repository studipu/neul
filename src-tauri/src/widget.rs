//! 떠 있는 미니 위젯 창: 열고 닫기, 자리·너비·핀·간단 모드 기억, 창 사이 변경 알림.
//!
//! 위젯 설정은 meta 의 `widget_prefs` 에 둔다. 끌어서 옮기는 동안에는 메모리에만 적고,
//! 위젯을 닫을 때와 앱을 끝낼 때 DB 에 쓴다(끄는 도중 DB 잠금을 자주 잡지 않으려고).

use crate::commands::AppState;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const PREFS_KEY: &str = "widget_prefs";
pub const LABEL: &str = "widget";
const DEFAULT_WIDTH: f64 = 320.0;
const MIN_WIDTH: f64 = 240.0;
const MAX_WIDTH: f64 = 520.0;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct WidgetPrefs {
    /// 화면 좌표(논리 픽셀). 없으면 화면 오른쪽 위.
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default)]
    pub width: Option<f64>,
    /// 앱을 끌 때 위젯이 떠 있었는가 — 다음에 켤 때 다시 띄운다.
    #[serde(default)]
    pub open: bool,
    /// 다른 창 위에 고정
    #[serde(default)]
    pub pinned: bool,
    /// 지금·다음 일정만 보이기
    #[serde(default)]
    pub compact: bool,
}

pub struct WidgetState(pub Mutex<WidgetPrefs>);

pub fn load(conn: &Connection) -> WidgetPrefs {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", params![PREFS_KEY], |r| {
        r.get::<_, String>(0)
    })
    .ok()
    .and_then(|v| serde_json::from_str(&v).ok())
    .unwrap_or_default()
}

fn store(conn: &Connection, p: &WidgetPrefs) -> Result<(), String> {
    conn.execute(
        "INSERT INTO meta(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![PREFS_KEY, serde_json::to_string(p).map_err(|e| e.to_string())?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 메모리의 위젯 설정을 DB 에 쓴다. DB 를 못 연 채 시작했으면 아무것도 하지 않는다.
pub fn persist(app: &tauri::AppHandle) {
    let (Some(ws), Some(db)) = (app.try_state::<WidgetState>(), app.try_state::<AppState>()) else {
        return;
    };
    let Ok(p) = ws.0.lock().map(|p| p.clone()) else { return };
    let res = match db.db.lock() {
        Ok(conn) => store(&conn, &p),
        Err(e) => Err(e.to_string()),
    };
    if let Err(e) = res {
        log::warn!("위젯 설정 저장 실패: {e}");
    }
}

fn update(app: &tauri::AppHandle, f: impl FnOnce(&mut WidgetPrefs)) {
    if let Some(ws) = app.try_state::<WidgetState>() {
        if let Ok(mut p) = ws.0.lock() {
            f(&mut p);
        }
    }
}

fn prefs(app: &tauri::AppHandle) -> WidgetPrefs {
    app.try_state::<WidgetState>()
        .and_then(|ws| ws.0.lock().ok().map(|p| p.clone()))
        .unwrap_or_default()
}

/// 저장된 자리가 지금 연결된 화면 안에 있는가(모니터를 뗀 뒤 화면 밖에 뜨지 않게).
fn on_screen(app: &tauri::AppHandle, x: f64, y: f64) -> bool {
    app.available_monitors().is_ok_and(|ms| {
        ms.iter().any(|m| {
            let s = m.scale_factor();
            let (px, py) = (m.position().x as f64 / s, m.position().y as f64 / s);
            let (w, h) = (m.size().width as f64 / s, m.size().height as f64 / s);
            x >= px - 40.0 && x < px + w - 60.0 && y >= py - 10.0 && y < py + h - 60.0
        })
    })
}

pub fn clamp_width(w: f64) -> f64 {
    if w.is_finite() { w.clamp(MIN_WIDTH, MAX_WIDTH) } else { DEFAULT_WIDTH }
}

/// 위젯을 띄운다. 이미 떠 있으면 앞으로 가져온다. `focus` 면 키보드 포커스도 준다.
pub fn open(app: &tauri::AppHandle, focus: bool) {
    open_with(app, focus, false);
}

/// `quick` 이면 빠른 추가 칸에 바로 쓸 수 있게 연다(단축키).
fn open_with(app: &tauri::AppHandle, focus: bool, quick: bool) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.show();
        if focus {
            let _ = w.set_focus();
        }
        if quick {
            let _ = app.emit_to(LABEL, "widget-quick-add", ());
        }
        return;
    }
    // 새로 만든 창은 아직 이벤트를 받을 준비가 안 됐으니 주소로 알린다.
    let url = if quick { "index.html?view=widget&add=1" } else { "index.html?view=widget" };
    let p = prefs(app);
    let width = clamp_width(p.width.unwrap_or(DEFAULT_WIDTH));
    let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App(url.into()))
        .title("오늘 일정")
        .inner_size(width, 300.0)
        .min_inner_size(MIN_WIDTH, 120.0)
        .max_inner_size(MAX_WIDTH, 900.0)
        .decorations(false)
        // 일반 떠있는 창: 열면 앞에 보이고, 메인 앱을 클릭하면 뒤로 물러난다(핀을 꽂으면 늘 위).
        // 투명 + 네이티브 vibrancy(NSVisualEffectView)로 둥근 프로스티드 위젯을 만든다.
        .skip_taskbar(true)
        .transparent(true)
        .always_on_top(p.pinned)
        .visible(false)
        .build();

    let w = match built {
        Ok(w) => w,
        Err(e) => {
            log::warn!("위젯 창을 만들지 못함: {e}");
            return;
        }
    };
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};
        let _ = apply_vibrancy(&w, NSVisualEffectMaterial::HudWindow, None, Some(18.0));
    }
    let place = match (p.x, p.y) {
        (Some(x), Some(y)) if on_screen(app, x, y) => Some((x, y)),
        _ => None,
    };
    let (x, y) = place.unwrap_or_else(|| {
        let mw = app
            .primary_monitor()
            .ok()
            .flatten()
            .map_or(1440.0, |m| m.size().width as f64 / m.scale_factor());
        (mw - width - 20.0, 44.0)
    });
    let _ = w.set_position(tauri::LogicalPosition::new(x, y));
    let _ = w.show();
    if focus {
        let _ = w.set_focus();
    }
    update(app, |p| p.open = true);
    persist(app);
}

pub fn close(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.close();
    }
}

/// 메인 창에서 위젯으로 바꾼다. 위젯을 못 띄웠으면 메인 창을 그대로 둔다.
pub fn switch_from_main(app: &tauri::AppHandle) {
    open(app, true);
    if app.get_webview_window(LABEL).is_none() {
        return;
    }
    if let Some(main) = app.get_webview_window("main") {
        // 전체 화면인 창을 숨기면 빈 검은 화면이 남으므로 그대로 둔다.
        if !main.is_fullscreen().unwrap_or(false) {
            let _ = main.hide();
        }
    }
}

/// 떠 있으면 닫고, 없으면 띄운다(메뉴 막대 메뉴).
pub fn toggle(app: &tauri::AppHandle) {
    match app.get_webview_window(LABEL) {
        Some(w) => {
            let _ = w.close();
        }
        None => open(app, true),
    }
}

/// 단축키: 위젯이 앞에 있으면 닫고, 아니면 띄워서 빠른 추가 칸에 포커스를 준다.
pub fn on_shortcut(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        if w.is_focused().unwrap_or(false) {
            let _ = w.close();
            return;
        }
    }
    open_with(app, true, true);
}

/// 위젯 창 이벤트: 자리·너비를 기억하고, 사용자가 닫으면 다음 실행 때 띄우지 않는다.
/// 앱 종료로 사라질 때는 CloseRequested 가 오지 않으므로 `open` 이 그대로 남는다.
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    let app = window.app_handle();
    let scale = window.scale_factor().unwrap_or(1.0);
    match event {
        tauri::WindowEvent::Moved(pos) => {
            let (x, y) = (pos.x as f64 / scale, pos.y as f64 / scale);
            update(app, |p| {
                p.x = Some(x);
                p.y = Some(y);
            });
        }
        tauri::WindowEvent::Resized(size) => {
            let w = size.width as f64 / scale;
            if w > 0.0 {
                update(app, |p| p.width = Some(clamp_width(w)));
            }
        }
        tauri::WindowEvent::CloseRequested { .. } => {
            update(app, |p| p.open = false);
            persist(app);
        }
        _ => {}
    }
}

/// 앱을 켤 때 지난번에 위젯이 떠 있었으면 다시 띄운다(포커스는 뺏지 않는다).
pub fn restore(app: &tauri::AppHandle) {
    if prefs(app).open {
        open(app, false);
    }
}

// ── 창 사이 변경 알림 ────────────────────────────────────────────

/// 일정·카테고리가 바뀌었음을 모든 창에 알린다. `origin` 은 바꾼 창의 이름
/// — 그 창은 이미 화면을 고쳤으니 다시 읽지 않아도 된다.
pub fn changed(app: &tauri::AppHandle, origin: &str) {
    let _ = app.emit("data-changed", serde_json::json!({ "origin": origin }));
    crate::menubar::refresh(app);
}

/// 커맨드를 부른 창이 바꾼 경우.
pub fn changed_by(window: &tauri::WebviewWindow) {
    changed(window.app_handle(), window.label());
}

// ── 커맨드 ──────────────────────────────────────────────────────

#[tauri::command]
pub fn widget_get_prefs(app: tauri::AppHandle) -> WidgetPrefs {
    prefs(&app)
}

/// 핀(다른 창 위에 고정)과 간단 모드를 바꾼다. 핀은 바로 창에 적용한다.
#[tauri::command]
pub fn widget_set_mode(app: tauri::AppHandle, pinned: bool, compact: bool) -> WidgetPrefs {
    update(&app, |p| {
        p.pinned = pinned;
        p.compact = compact;
    });
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.set_always_on_top(pinned);
    }
    persist(&app);
    prefs(&app)
}

/// 위젯에서 일정을 누르면 메인 창을 띄워 그 날·그 칸으로 옮기고, 위젯은 닫는다.
#[tauri::command]
pub fn open_in_main(app: tauri::AppHandle, date: String, start_block: i64) -> Result<(), String> {
    chrono::NaiveDate::parse_from_str(&date, "%Y-%m-%d").map_err(|_| "잘못된 날짜입니다".to_string())?;
    if !(0..crate::time::BLOCKS_PER_DAY).contains(&start_block) {
        return Err("잘못된 시각입니다".into());
    }
    crate::show_main(&app);
    app.emit_to("main", "focus-at", serde_json::json!({ "date": date, "start_block": start_block }))
        .map_err(|e| e.to_string())?;
    close(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefs_round_trip_and_defaults() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)").unwrap();
        assert_eq!(load(&conn), WidgetPrefs::default());
        let p = WidgetPrefs { x: Some(10.0), y: Some(44.0), width: Some(320.0), open: true, pinned: true, compact: false };
        store(&conn, &p).unwrap();
        assert_eq!(load(&conn), p);
        // 예전 형식이나 깨진 값이면 기본값으로 연다.
        conn.execute("UPDATE meta SET value = '{\"open\":true}' WHERE key = ?1", params![PREFS_KEY]).unwrap();
        assert_eq!(load(&conn), WidgetPrefs { open: true, ..Default::default() });
        conn.execute("UPDATE meta SET value = 'x' WHERE key = ?1", params![PREFS_KEY]).unwrap();
        assert_eq!(load(&conn), WidgetPrefs::default());
    }

    #[test]
    fn width_is_clamped() {
        assert_eq!(clamp_width(100.0), MIN_WIDTH);
        assert_eq!(clamp_width(2000.0), MAX_WIDTH);
        assert_eq!(clamp_width(f64::NAN), DEFAULT_WIDTH);
        assert_eq!(clamp_width(333.0), 333.0);
    }
}
