//! 메뉴 막대 아이콘 옆 글자: 진행 중이면 "**이름** 15:30까지", 곧 시작하면 "다음 16:00 이름".
//!
//! 글자는 전용 스레드 하나가 바꾼다. 일정을 바꾼 커맨드는 신호만 보내므로
//! DB 잠금을 쥔 채 불러도 막히지 않는다. 끄고 켜는 값은 meta 의 `menubar_title`.

use crate::commands::AppState;
use crate::time::{block_to_hhmm, BLOCKS_PER_DAY, BLOCK_MINUTES};
use chrono::Timelike;
use rusqlite::{params, Connection};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Manager, State};

pub const TRAY_ID: &str = "main";
const KEY: &str = "menubar_title";
/// 다음 일정은 이만큼 앞에서부터 보인다(분).
const SOON_MINUTES: i64 = 30;
/// 이름의 최대 폭(한글 한 글자 = 2, 영문·숫자·빈칸 = 1). 메뉴 막대가 좁으면
/// 맥이 아이콘째 가려 버리므로 짧게 둔다.
const MAX_WIDTH: usize = 16;

struct Entry {
    start: i64,
    span: i64,
    label: String,
}

#[derive(Debug, Default, Clone, PartialEq)]
struct Shown {
    title: String,
    /// `title` 앞쪽에서 굵게 쓸 길이(UTF-16). 지금 일정의 이름만 굵게 한다.
    bold: usize,
    /// 마우스를 올리면 보이는 줄이지 않은 내용
    tooltip: String,
}

fn char_width(c: char) -> usize {
    if c.is_ascii() || c == '…' { 1 } else { 2 }
}

fn shorten(label: &str) -> String {
    if label.chars().map(char_width).sum::<usize>() <= MAX_WIDTH {
        return label.to_string();
    }
    let mut used = 1; // …
    let head: String = label
        .chars()
        .take_while(|c| {
            used += char_width(*c);
            used <= MAX_WIDTH
        })
        .collect();
    format!("{}…", head.trim_end())
}

/// 하루의 끝은 24:00 대신 위젯과 같이 00:00 으로 적는다.
fn clock(block: i64) -> String {
    block_to_hhmm(block % BLOCKS_PER_DAY)
}

/// `now_min` 은 오늘 0시부터 지난 분. 보일 것이 없으면 `None`(아이콘만).
fn pick(entries: &[Entry], now_min: i64) -> Option<Shown> {
    let start = |e: &Entry| e.start * BLOCK_MINUTES;
    let end = |e: &Entry| (e.start + e.span) * BLOCK_MINUTES;
    let shown = |e: &Entry, now: bool| {
        // 줄바꿈이 든 이름도 한 줄로
        let label = e.label.split_whitespace().collect::<Vec<_>>().join(" ");
        let (from, to) = (clock(e.start), clock(e.start + e.span));
        let short = shorten(&label);
        Shown {
            title: if now { format!("{short} {to}까지") } else { format!("다음 {from} {short}") },
            bold: if now { short.encode_utf16().count() } else { 0 },
            tooltip: format!("{label} {from}–{to}"),
        }
    };
    if let Some(e) = entries.iter().find(|e| start(e) <= now_min && now_min < end(e)) {
        return Some(shown(e, true));
    }
    entries
        .iter()
        .filter(|e| start(e) > now_min && start(e) - now_min <= SOON_MINUTES)
        .min_by_key(|e| e.start)
        .map(|e| shown(e, false))
}

fn enabled(conn: &Connection) -> bool {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", params![KEY], |r| r.get::<_, String>(0))
        .map_or(true, |v| v != "0")
}

fn set_enabled(conn: &Connection, on: bool) -> Result<(), String> {
    conn.execute(
        "INSERT INTO meta(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![KEY, if on { "1" } else { "0" }],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

fn entries(conn: &Connection, date: &str) -> rusqlite::Result<Vec<Entry>> {
    conn.prepare("SELECT start_block, span, label FROM events WHERE date = ?1 AND deleted = 0 ORDER BY start_block")?
        .query_map(params![date], |r| Ok(Entry { start: r.get(0)?, span: r.get(1)?, label: r.get(2)? }))?
        .collect()
}

fn current(app: &tauri::AppHandle) -> Result<Option<Shown>, String> {
    let state = app.try_state::<AppState>().ok_or("DB 없음")?;
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    if !enabled(&conn) {
        return Ok(None);
    }
    let now = chrono::Local::now();
    let list = entries(&conn, &now.format("%Y-%m-%d").to_string()).map_err(|e| e.to_string())?;
    Ok(pick(&list, (now.hour() * 60 + now.minute()) as i64))
}

/// 이름은 굵게, 숫자는 폭이 같게 그린다(시각이 바뀌어도 옆 아이콘이 흔들리지 않게).
#[cfg(target_os = "macos")]
fn draw(tray: &tauri::tray::TrayIcon, s: &Shown) {
    use objc2::{runtime::AnyObject, AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSFont, NSFontAttributeName, NSFontWeightRegular, NSFontWeightSemibold};
    use objc2_foundation::{NSMutableAttributedString, NSRange, NSString};

    // 앞의 좁은 빈칸은 아이콘과 이름 사이를 띄운다.
    let (title, bold) = match s.title.as_str() {
        "" => (String::new(), 0),
        t => (format!("\u{2009}{t}"), s.bold + 1),
    };
    let _ = tray.with_inner_tray_icon(move |t| {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(button) = t.ns_status_item().and_then(|i| i.button(mtm)) else { return };
        let text = NSMutableAttributedString::initWithString(
            NSMutableAttributedString::alloc(),
            &NSString::from_str(&title),
        );
        let all = NSRange::new(0, text.length());
        unsafe {
            let size = NSFont::menuBarFontOfSize(0.0).pointSize();
            let font = |w| NSFont::monospacedDigitSystemFontOfSize_weight(size, w);
            let set = |name, value: &AnyObject, range| text.addAttribute_value_range(name, value, range);
            set(NSFontAttributeName, &font(NSFontWeightRegular), all);
            set(NSFontAttributeName, &font(NSFontWeightSemibold), NSRange::new(0, bold));
            // 색은 정하지 않는다. 그래야 맥이 옆 아이콘과 같이 밝기를 맞춘다
            // (어두운 배경, 쓰지 않는 쪽 모니터).
        }
        button.setAttributedTitle(&text);
    });
}

#[cfg(not(target_os = "macos"))]
fn draw(tray: &tauri::tray::TrayIcon, s: &Shown) {
    let _ = tray.set_title(Some(&s.title));
}

struct Notifier(Mutex<Sender<()>>);

/// 일정이나 설정이 바뀌었으니 글자를 다시 정하라고 알린다.
pub fn refresh(app: &tauri::AppHandle) {
    if let Some(n) = app.try_state::<Notifier>() {
        if let Ok(tx) = n.0.lock() {
            let _ = tx.send(());
        }
    }
}

/// 트레이 아이콘을 만든 뒤 한 번 부른다. 분이 바뀔 때와 `refresh` 때 글자를 맞춘다.
pub fn start(app: &tauri::AppHandle) {
    let (tx, rx) = mpsc::channel();
    app.manage(Notifier(Mutex::new(tx)));
    let app = app.clone();
    std::thread::spawn(move || {
        let mut last = Shown::default();
        loop {
            match current(&app) {
                Ok(next) => {
                    let next = next.unwrap_or_default();
                    if next != last {
                        // DB 잠금을 놓은 뒤에 부른다(메인 스레드가 끝낼 때까지 기다리는 호출).
                        if let Some(tray) = app.tray_by_id(TRAY_ID) {
                            let tip = if next.tooltip.is_empty() { "늘" } else { &next.tooltip };
                            draw(&tray, &next);
                            // 누르는 영역도 이때 새 폭에 맞춰지므로 글자 다음에 부른다.
                            let _ = tray.set_tooltip(Some(tip));
                        }
                        last = next;
                    }
                }
                Err(e) => log::warn!("메뉴 막대 글자를 정하지 못함: {e}"),
            }
            let wait = 60 - u64::from(chrono::Local::now().second().min(59));
            match rx.recv_timeout(Duration::from_secs(wait)) {
                // 몰려온 신호는 한 번으로 친다.
                Ok(()) => while rx.try_recv().is_ok() {},
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    });
}

// ── 커맨드 ──────────────────────────────────────────────────────

#[tauri::command]
pub fn menubar_get(state: State<AppState>) -> Result<bool, String> {
    Ok(enabled(&*state.db.lock().map_err(|e| e.to_string())?))
}

/// 바뀐 뒤의 상태를 돌려준다.
#[tauri::command]
pub fn menubar_set(app: tauri::AppHandle, state: State<AppState>, enabled: bool) -> Result<bool, String> {
    set_enabled(&*state.db.lock().map_err(|e| e.to_string())?, enabled)?;
    refresh(&app);
    Ok(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(start_min: i64, minutes: i64, label: &str) -> Entry {
        Entry { start: start_min / BLOCK_MINUTES, span: minutes / BLOCK_MINUTES, label: label.into() }
    }
    fn title(list: &[Entry], now: i64) -> Option<String> {
        pick(list, now).map(|s| s.title)
    }

    #[test]
    fn shows_current_until_its_end_then_the_next_when_close() {
        let day = [e(14 * 60, 90, "보고서 초안"), e(16 * 60, 60, "팀 회의")];
        assert_eq!(title(&day, 13 * 60 + 29), None);
        assert_eq!(title(&day, 13 * 60 + 30).unwrap(), "다음 14:00 보고서 초안");
        assert_eq!(title(&day, 14 * 60).unwrap(), "보고서 초안 15:30까지");
        assert_eq!(title(&day, 15 * 60 + 29).unwrap(), "보고서 초안 15:30까지");
        assert_eq!(title(&day, 15 * 60 + 30).unwrap(), "다음 16:00 팀 회의");
        assert_eq!(title(&day, 17 * 60), None);
        assert_eq!(title(&[], 0), None);
    }

    #[test]
    fn current_wins_over_a_close_next_one() {
        let day = [e(9 * 60, 60, "운동"), e(10 * 60, 60, "회의")];
        assert_eq!(title(&day, 9 * 60 + 55).unwrap(), "운동 10:00까지");
        assert_eq!(title(&day, 10 * 60).unwrap(), "회의 11:00까지");
    }

    #[test]
    fn long_or_multiline_names_fit_and_midnight_reads_as_zero() {
        let s = pick(&[e(23 * 60, 60, "분기 보고서\n초안 다시 쓰기")], 23 * 60).unwrap();
        assert_eq!(s.title, "분기 보고서 초… 00:00까지");
        assert_eq!(s.bold, "분기 보고서 초…".chars().count());
        assert_eq!(s.tooltip, "분기 보고서 초안 다시 쓰기 23:00–00:00");
        assert_eq!(shorten("분기 보고서 초안"), "분기 보고서 초안");
        assert_eq!(shorten("Weekly product sync"), "Weekly product…");
        assert_eq!(shorten("가나다라마바사아"), "가나다라마바사아");
    }

    #[test]
    fn on_by_default_and_remembers_the_choice() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)").unwrap();
        assert!(enabled(&conn));
        set_enabled(&conn, false).unwrap();
        assert!(!enabled(&conn));
        set_enabled(&conn, true).unwrap();
        assert!(enabled(&conn));
    }
}
