//! 메뉴 막대 아이콘 옆 글자: 진행 중이면 "**이름** 15:30까지", 아니면 다음 일정을 "다음 16:00 이름",
//! 오늘 남은 일정이 없으면 내일 첫 일정을 "내일 09:00 이름"으로 보인다.
//! 진행 중에는 글자 아래 선 위의 점이 시작에서 끝으로 1분마다 옮겨 간다.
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
/// 이름의 최대 폭(한글 한 글자 = 2, 영문·숫자·빈칸 = 1). 메뉴 막대가 좁으면
/// 맥이 아이콘째 가려 버리므로 짧게 둔다.
const MAX_WIDTH: usize = 16;

struct Entry {
    /// 오늘 0시부터 센 블록. 내일 일정은 `BLOCKS_PER_DAY` 이상이다.
    start: i64,
    span: i64,
    label: String,
}

#[derive(Debug, Default, Clone, PartialEq)]
struct Shown {
    title: String,
    /// `title` 앞쪽에서 굵게 쓸 길이(UTF-16). 지금 일정의 이름만 굵게 한다.
    bold: usize,
    /// 지금 일정의 (지난 분, 전체 분). 글자 아래 선으로 그린다.
    progress: Option<(i64, i64)>,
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

fn minutes(m: i64) -> String {
    match (m / 60, m % 60) {
        (0, m) => format!("{m}분"),
        (h, 0) => format!("{h}시간"),
        (h, m) => format!("{h}시간 {m}분"),
    }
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
        let tomorrow = e.start >= BLOCKS_PER_DAY;
        let day = if tomorrow { "내일" } else { "다음" };
        Shown {
            title: if now { format!("{short} {to}까지") } else { format!("{day} {from} {short}") },
            bold: if now { short.encode_utf16().count() } else { 0 },
            progress: now.then(|| (now_min - start(e), e.span * BLOCK_MINUTES)),
            tooltip: match now {
                true => format!("{label} {from}–{to}, {} 남음", minutes(end(e) - now_min)),
                false => {
                    let day = if tomorrow { "내일 " } else { "" };
                    format!("{label} {day}{from}–{to}, {} 뒤 시작", minutes(start(e) - now_min))
                }
            },
        }
    };
    if let Some(e) = entries.iter().find(|e| start(e) <= now_min && now_min < end(e)) {
        return Some(shown(e, true));
    }
    entries
        .iter()
        .filter(|e| start(e) > now_min)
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

/// 오늘과 내일의 일정. 내일 것은 하루만큼 뒤로 민다.
fn two_days(conn: &Connection, today: chrono::NaiveDate) -> rusqlite::Result<Vec<Entry>> {
    let on = |d: chrono::NaiveDate| entries(conn, &d.format("%Y-%m-%d").to_string());
    let mut list = on(today)?;
    if let Some(tomorrow) = today.succ_opt() {
        list.extend(on(tomorrow)?.into_iter().map(|e| Entry { start: e.start + BLOCKS_PER_DAY, ..e }));
    }
    Ok(list)
}

fn current(app: &tauri::AppHandle) -> Result<Option<Shown>, String> {
    let state = app.try_state::<AppState>().ok_or("DB 없음")?;
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    if !enabled(&conn) {
        return Ok(None);
    }
    let now = chrono::Local::now();
    let list = two_days(&conn, now.date_naive()).map_err(|e| e.to_string())?;
    Ok(pick(&list, (now.hour() * 60 + now.minute()) as i64))
}

/// 아이콘·글자·선을 그림 한 장으로 그린다. 틀(template) 그림이라 색과 밝기는
/// 맥이 옆 아이콘과 같이 맞춘다(어두운 배경, 쓰지 않는 쪽 모니터).
#[cfg(target_os = "macos")]
fn draw(tray: &tauri::tray::TrayIcon, s: &Shown) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSAccessibility, NSImage};
    use objc2_foundation::NSString;
    use std::cell::RefCell;

    thread_local! {
        /// 처음 달린 아이콘. 보일 일정이 없으면 이것만 둔다.
        static ICON: RefCell<Option<objc2::rc::Retained<NSImage>>> = const { RefCell::new(None) };
    }
    let s = s.clone();
    let _ = tray.with_inner_tray_icon(move |t| {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(button) = t.ns_status_item().and_then(|i| i.button(mtm)) else { return };
        let icon = ICON.with_borrow_mut(|i| {
            if i.is_none() {
                *i = button.image();
            }
            i.clone()
        });
        let Some(icon) = icon else { return };
        let image = if s.title.is_empty() { icon } else { compose(icon, &s) };
        button.setImage(Some(&image));
        // 그림 속 글자는 화면 낭독기가 읽지 못하므로 따로 알려 준다.
        let label = if s.title.is_empty() { "늘" } else { &s.tooltip };
        button.setAccessibilityTitle(Some(&NSString::from_str(label)));
    });
}

#[cfg(target_os = "macos")]
fn compose(
    icon: objc2::rc::Retained<objc2_app_kit::NSImage>,
    s: &Shown,
) -> objc2::rc::Retained<objc2_app_kit::NSImage> {
    use objc2::{runtime::AnyObject, runtime::Bool, AnyThread};
    use objc2_app_kit::{
        NSBezierPath, NSColor, NSFont, NSFontAttributeName, NSFontWeightRegular,
        NSFontWeightSemibold, NSImage, NSAttributedStringNSStringDrawing,
    };
    use objc2_foundation::{NSMutableAttributedString, NSPoint, NSRange, NSRect, NSSize, NSString};

    const HEIGHT: f64 = 22.0;
    const GAP: f64 = 5.0;
    /// 점의 지름과 선의 굵기
    const DOT: f64 = 5.0;
    const LINE: f64 = 1.5;

    let text = |t: &str, bold: usize| {
        let a = NSMutableAttributedString::initWithString(NSMutableAttributedString::alloc(), &NSString::from_str(t));
        unsafe {
            let size = NSFont::menuBarFontOfSize(0.0).pointSize();
            // 숫자 폭이 같아야 시각이 바뀌어도 옆 아이콘이 흔들리지 않는다.
            let font = |w| NSFont::monospacedDigitSystemFontOfSize_weight(size, w);
            let set = |value: &AnyObject, range| a.addAttribute_value_range(NSFontAttributeName, value, range);
            set(&font(NSFontWeightRegular), NSRange::new(0, a.length()));
            set(&font(NSFontWeightSemibold), NSRange::new(0, bold));
        }
        a
    };
    let title = text(&s.title, s.bold);
    let (icon_size, text_size) = (icon.size(), title.size());
    let left = icon_size.width + GAP;
    let progress = s.progress;
    // 선이 있으면 글자를 위로 붙여 자리를 낸다.
    let text_y = if progress.is_some() { HEIGHT - text_size.height } else { (HEIGHT - text_size.height) / 2.0 };
    let handler = block2::RcBlock::new(move |_: NSRect| -> Bool {
        icon.drawInRect(NSRect::new(NSPoint::new(0.0, (HEIGHT - icon_size.height) / 2.0), icon_size));
        title.drawAtPoint(NSPoint::new(left, text_y));
        if let Some((gone, total)) = progress {
            // 점은 선의 양 끝을 넘지 않는다.
            let right = left + text_size.width;
            let x = left + (text_size.width - DOT) * gone as f64 / total as f64;
            let bar = |from: f64, to: f64, alpha: f64| {
                NSColor::blackColor().colorWithAlphaComponent(alpha).setFill();
                if to > from {
                    let r = NSRect::new(NSPoint::new(from, (DOT - LINE) / 2.0), NSSize::new(to - from, LINE));
                    NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(r, LINE / 2.0, LINE / 2.0).fill();
                }
            };
            // 남은 쪽은 흐리게, 지나온 쪽과 점은 진하게
            bar(x + DOT + 1.0, right, 0.35);
            bar(left, x + 1.0, 1.0);
            NSBezierPath::bezierPathWithOvalInRect(NSRect::new(NSPoint::new(x, 0.0), NSSize::new(DOT, DOT))).fill();
        }
        Bool::YES
    });
    let width = left + text_size.width;
    let image = NSImage::imageWithSize_flipped_drawingHandler(NSSize::new(width.ceil(), HEIGHT), false, &handler);
    image.setTemplate(true);
    image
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
    fn shows_current_until_its_end_then_the_next() {
        let day = [e(14 * 60, 90, "보고서 초안"), e(16 * 60, 60, "팀 회의")];
        assert_eq!(title(&day, 0).unwrap(), "다음 14:00 보고서 초안");
        assert_eq!(title(&day, 14 * 60).unwrap(), "보고서 초안 15:30까지");
        assert_eq!(title(&day, 15 * 60 + 29).unwrap(), "보고서 초안 15:30까지");
        assert_eq!(title(&day, 15 * 60 + 30).unwrap(), "다음 16:00 팀 회의");
        assert_eq!(title(&day, 17 * 60), None);
        assert_eq!(title(&[], 0), None);
    }

    #[test]
    fn shows_tomorrows_first_when_today_is_done() {
        let day = [e(9 * 60, 60, "운동"), e(33 * 60, 60, "아침 회의"), e(36 * 60, 60, "점심")];
        assert_eq!(title(&day, 8 * 60).unwrap(), "다음 09:00 운동");
        let s = pick(&day, 22 * 60 + 30).unwrap();
        assert_eq!(s.title, "내일 09:00 아침 회의");
        assert_eq!(s.tooltip, "아침 회의 내일 09:00–10:00, 10시간 30분 뒤 시작");
        assert_eq!(s.progress, None);
    }

    #[test]
    fn reads_today_and_tomorrow_only() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE events(date TEXT, start_block INTEGER, span INTEGER, label TEXT, deleted INTEGER);
             INSERT INTO events VALUES ('2026-12-31', 108, 12, '운동', 0), ('2027-01-01', 96, 12, '지운 일정', 1),
               ('2027-01-01', 120, 12, '점심', 0), ('2027-01-02', 0, 12, '모레', 0);",
        )
        .unwrap();
        let list = two_days(&conn, chrono::NaiveDate::from_ymd_opt(2026, 12, 31).unwrap()).unwrap();
        assert_eq!(title(&list, 8 * 60).unwrap(), "다음 09:00 운동");
        assert_eq!(title(&list, 9 * 60).unwrap(), "운동 10:00까지");
        assert_eq!(title(&list, 10 * 60).unwrap(), "내일 10:00 점심");
        assert_eq!(list.len(), 2);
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
        assert_eq!(s.tooltip, "분기 보고서 초안 다시 쓰기 23:00–00:00, 1시간 남음");
        assert_eq!(shorten("분기 보고서 초안"), "분기 보고서 초안");
        assert_eq!(shorten("Weekly product sync"), "Weekly product…");
        assert_eq!(shorten("가나다라마바사아"), "가나다라마바사아");
    }

    #[test]
    fn progress_moves_each_minute_only_while_running() {
        let day = [e(14 * 60, 90, "보고서 초안")];
        let at = |now| pick(&day, now).unwrap();
        assert_eq!(at(13 * 60 + 40).progress, None);
        assert_eq!(at(14 * 60).progress, Some((0, 90)));
        assert_eq!(at(14 * 60 + 13).progress, Some((13, 90)));
        assert_eq!(at(14 * 60 + 13).tooltip, "보고서 초안 14:00–15:30, 1시간 17분 남음");
        assert_eq!(at(15 * 60 + 29).tooltip, "보고서 초안 14:00–15:30, 1분 남음");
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
