//! 데이터 내보내기(CSV·ICS), 가져오기 저장(파일 해석은 src/lib/ics.ts), 평소 쓰는 중의 백업·되돌리기.
//! 내보낸 파일에는 일정만 들어간다. 메모·카테고리까지 전부 옮기는 것은 백업 파일이다.

use crate::commands::{self, AppState};
use crate::db;
use crate::models::{LlmCommitItem, SaveEventInput};
use crate::recovery::AppPaths;
use crate::time::{block_to_hhmm, valid_range, BLOCKS_PER_DAY, BLOCK_MINUTES};
use chrono::{Duration, Local, NaiveDate, Utc};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{Manager, State};

struct Row {
    id: String,
    date: NaiveDate,
    start: i64,
    span: i64,
    label: String,
    category: Option<String>,
    important: bool,
}

fn rows(conn: &Connection) -> Result<Vec<Row>, String> {
    let mut st = conn
        .prepare(
            "SELECT e.id, e.date, e.start_block, e.span, e.label, c.name, e.important
             FROM events e JOIN activities a ON a.id = e.activity_id
             LEFT JOIN categories c ON c.id = a.category
             WHERE e.deleted = 0 ORDER BY e.date, e.start_block",
        )
        .map_err(|e| e.to_string())?;
    let found = st
        .query_map([], |r| {
            Ok(Row {
                id: r.get(0)?,
                date: r.get::<_, String>(1)?.parse().map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(1, rusqlite::types::Type::Text, Box::new(e))
                })?,
                start: r.get(2)?,
                span: r.get(3)?,
                label: r.get(4)?,
                category: r.get(5)?,
                important: r.get(6)?,
            })
        })
        .and_then(|it| it.collect::<rusqlite::Result<Vec<_>>>());
    found.map_err(|e| e.to_string())
}

fn csv_field(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// 엑셀이 한글을 제대로 읽도록 BOM 을 붙인다.
fn to_csv(rows: &[Row]) -> String {
    use chrono::Datelike;
    let mut out = String::from("\u{feff}날짜,요일,시작,끝,길이(분),이름,카테고리,중요\r\n");
    for r in rows {
        let wd = ["월", "화", "수", "목", "금", "토", "일"][r.date.weekday().num_days_from_monday() as usize];
        out.push_str(&format!(
            "{},{wd},{},{},{},{},{},{}\r\n",
            r.date.format("%Y-%m-%d"),
            block_to_hhmm(r.start),
            block_to_hhmm(r.start + r.span),
            r.span * BLOCK_MINUTES,
            csv_field(&r.label),
            csv_field(r.category.as_deref().unwrap_or("")),
            if r.important { "예" } else { "" },
        ));
    }
    out
}

fn ics_text(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace("\r\n", "\\n")
        .replace(['\n', '\r'], "\\n")
}

/// RFC 5545: 한 줄은 75바이트까지. 글자 중간에서 자르지 않고, 이어지는 줄은 빈칸으로 시작한다.
fn push_line(out: &mut String, line: &str) {
    let mut used = 0;
    for ch in line.chars() {
        if used + ch.len_utf8() > 75 {
            out.push_str("\r\n ");
            used = 1;
        }
        out.push(ch);
        used += ch.len_utf8();
    }
    out.push_str("\r\n");
}

/// 시간대를 붙이지 않은 현지 시각으로 적는다 — 앱이 저장하는 뜻 그대로다.
fn ics_time(date: NaiveDate, block: i64) -> String {
    let (date, block) = if block >= BLOCKS_PER_DAY {
        (date + Duration::days(1), block - BLOCKS_PER_DAY)
    } else {
        (date, block)
    };
    let min = block * BLOCK_MINUTES;
    format!("{}T{:02}{:02}00", date.format("%Y%m%d"), min / 60, min % 60)
}

fn to_ics(rows: &[Row], stamp: &str) -> String {
    let mut out = String::new();
    for l in ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Neul//Neul//KO", "CALSCALE:GREGORIAN"] {
        push_line(&mut out, l);
    }
    for r in rows {
        push_line(&mut out, "BEGIN:VEVENT");
        push_line(&mut out, &format!("UID:{}@neul", r.id));
        push_line(&mut out, &format!("DTSTAMP:{stamp}"));
        push_line(&mut out, &format!("DTSTART:{}", ics_time(r.date, r.start)));
        push_line(&mut out, &format!("DTEND:{}", ics_time(r.date, r.start + r.span)));
        push_line(&mut out, &format!("SUMMARY:{}", ics_text(&r.label)));
        if let Some(c) = &r.category {
            push_line(&mut out, &format!("CATEGORIES:{}", ics_text(c)));
        }
        if r.important {
            push_line(&mut out, "PRIORITY:1");
        }
        push_line(&mut out, "END:VEVENT");
    }
    push_line(&mut out, "END:VCALENDAR");
    out
}

/// 이미 있는 파일은 덮어쓰지 않고 번호를 붙인다.
fn write_new(dir: &Path, stem: &str, ext: &str, body: &str) -> Result<PathBuf, String> {
    for n in 1..1000 {
        let name = if n == 1 { format!("{stem}.{ext}") } else { format!("{stem} {n}.{ext}") };
        let path = dir.join(name);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut f) => {
                return match f.write_all(body.as_bytes()) {
                    Ok(()) => Ok(path),
                    Err(e) => {
                        let _ = std::fs::remove_file(&path); // 방금 만든 반쪽짜리 파일
                        Err(format!("파일을 쓰지 못했습니다: {e}"))
                    }
                };
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("다운로드 폴더에 쓰지 못했습니다: {e}")),
        }
    }
    Err("같은 이름의 파일이 너무 많습니다".into())
}

#[derive(Serialize)]
pub struct Exported {
    name: String,
    count: usize,
}

/// 모든 일정을 다운로드 폴더에 파일로 만든다. `format`: "csv" | "ics"
#[tauri::command]
pub fn export_events(app: tauri::AppHandle, state: State<'_, AppState>, format: String) -> Result<Exported, String> {
    let rows = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        rows(&conn)?
    };
    if rows.is_empty() {
        return Err("내보낼 일정이 없습니다".into());
    }
    let body = match format.as_str() {
        "csv" => to_csv(&rows),
        "ics" => to_ics(&rows, &Utc::now().format("%Y%m%dT%H%M%SZ").to_string()),
        _ => return Err(format!("알 수 없는 형식: {format}")),
    };
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let path = write_new(&dir, &format!("늘 일정 {}", Local::now().format("%Y-%m-%d")), &format, &body)?;
    log::info!("내보내기({format}): {}건", rows.len());
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Exported { name, count: rows.len() })
}

fn backup_as(conn: &Connection, dir: &Path, kind: &str) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("백업 폴더를 만들 수 없습니다: {e}"))?;
    let dest = dir.join(format!("schedule.{kind}-backup-{}.db", Local::now().format("%Y%m%d-%H%M%S%3f")));
    db::backup_db(conn, &dest)?;
    Ok(dest)
}

#[tauri::command]
pub fn backup_now(state: State<'_, AppState>, paths: State<'_, AppPaths>) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    backup_as(&conn, &paths.backup_dir, "manual").map(|_| ())
}

const IMPORT_SOURCE: &str = "import";

/// 화면에서 확인한 일정을 저장한다. 하나라도 틀리거나 겹치면 아무것도 저장하지 않는다.
fn import_items(conn: &Connection, items: &[LlmCommitItem]) -> Result<Vec<String>, String> {
    let (Some(first), Some(last)) = (items.iter().map(|i| &i.date).min(), items.iter().map(|i| &i.date).max()) else {
        return Err("가져올 일정이 없습니다".into());
    };
    let mut taken: std::collections::HashMap<String, Vec<(i64, i64)>> = Default::default();
    for e in commands::load_existing(conn, first, last)? {
        taken.entry(e.date).or_default().push((e.start_block, e.span));
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut ids = Vec::with_capacity(items.len());
    for it in items {
        if it.label.trim().is_empty() || !valid_range(it.start_block, it.span) {
            return Err(format!("{} 일정의 이름이나 시각이 올바르지 않습니다", it.date));
        }
        let day = taken.entry(it.date.clone()).or_default();
        if day.iter().any(|&(s, n)| crate::llm::overlaps(it.start_block, it.span, s, n)) {
            return Err(format!("{} {} 일정이 다른 일정과 겹칩니다", it.date, block_to_hhmm(it.start_block)));
        }
        day.push((it.start_block, it.span));
        let input = SaveEventInput {
            id: None,
            date: it.date.clone(),
            start_block: it.start_block,
            span: it.span,
            label: it.label.clone(),
            tags: vec![],
            source: IMPORT_SOURCE.into(),
            important: false,
        };
        ids.push(commands::upsert_event(&tx, &input)?.0);
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(ids)
}

#[tauri::command]
pub fn import_events(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    paths: State<'_, AppPaths>,
    items: Vec<LlmCommitItem>,
) -> Result<Vec<String>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    backup_as(&conn, &paths.backup_dir, "before-import")?;
    let ids = import_items(&conn, &items)?;
    db::rebuild_stats(&conn, commands::today()).map_err(|e| e.to_string())?;
    log::info!("가져오기: {}건", ids.len());
    drop(conn);
    crate::widget::changed_by(&window);
    crate::gcal::poke();
    Ok(ids)
}

/// 방금 가져온 일정만 지운다(가져온 것이 아닌 id 는 건드리지 않는다).
fn cancel_items(conn: &Connection, ids: &[String]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    for id in ids {
        tx.execute(
            "UPDATE events SET deleted = 1, updated_at = ?2 WHERE id = ?1 AND source = ?3",
            params![id, commands::now_ms(), IMPORT_SOURCE],
        )?;
    }
    tx.commit()
}

#[tauri::command]
pub fn cancel_import(window: tauri::WebviewWindow, state: State<'_, AppState>, ids: Vec<String>) -> Result<(), String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    cancel_items(&conn, &ids).map_err(|e| e.to_string())?;
    db::rebuild_stats(&conn, commands::today()).map_err(|e| e.to_string())?;
    drop(conn);
    crate::widget::changed_by(&window);
    crate::gcal::poke();
    Ok(())
}

/// 파일의 내용을 열려 있는 DB 로 통째로 옮긴다(SQLite 백업 API — 실패하면 바뀌지 않는다).
fn copy_into(conn: &mut Connection, file: &Path) -> Result<(), String> {
    let src = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    let b = rusqlite::backup::Backup::new(&src, conn).map_err(|e| e.to_string())?;
    b.run_to_completion(1000, std::time::Duration::from_millis(20), None).map_err(|e| e.to_string())
}

/// 구글 캘린더에 무엇을 보냈는지는 구글 쪽의 현재 상태다. 옛 백업의 기록으로 바꾸면 그 뒤에
/// 보낸 일정이 구글에 남거나 두 번 들어가므로, 되돌려도 지금 기록을 이어 쓴다.
struct GcalState {
    settings: Option<String>,
    map: Vec<(String, String, String, i64)>,
}

fn read_gcal(conn: &Connection) -> rusqlite::Result<GcalState> {
    let settings = conn
        .query_row("SELECT value FROM meta WHERE key = ?1", params![crate::gcal::SETTINGS_KEY], |r| r.get(0))
        .optional()?;
    let mut st = conn.prepare("SELECT event_id, gcal_id, sig, synced_at FROM gcal_map")?;
    let map = st
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(GcalState { settings, map })
}

fn write_gcal(conn: &Connection, g: &GcalState) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    db::ensure_gcal_map(&tx)?;
    tx.execute("DELETE FROM gcal_map", [])?;
    for m in &g.map {
        tx.execute(
            "INSERT INTO gcal_map(event_id, gcal_id, sig, synced_at) VALUES (?1, ?2, ?3, ?4)",
            params![m.0, m.1, m.2, m.3],
        )?;
    }
    tx.execute("DELETE FROM meta WHERE key = ?1", params![crate::gcal::SETTINGS_KEY])?;
    if let Some(s) = &g.settings {
        tx.execute("INSERT INTO meta(key, value) VALUES (?1, ?2)", params![crate::gcal::SETTINGS_KEY, s])?;
    }
    tx.commit()
}

/// 앱을 쓰는 중에 백업으로 되돌린다. 지금 상태를 먼저 백업하고, 중간에 실패하면 그것으로 돌려놓는다.
/// 옛 형식의 백업은 다시 시작할 때 `db::open` 이 올린다. 끝나면 바로 앱을 다시 시작해야 한다.
pub fn restore_open(conn: &mut Connection, backup: &Path, backup_dir: &Path) -> Result<(), String> {
    db::verify_backup(backup)?;
    let gcal = read_gcal(conn).map_err(|e| e.to_string())?;
    let before = backup_as(conn, backup_dir, "before-restore")?;
    let done = copy_into(conn, backup).and_then(|()| write_gcal(conn, &gcal).map_err(|e| e.to_string()));
    done.map_err(|e| match copy_into(conn, &before) {
        Ok(()) => format!("{e} (일정은 그대로입니다)"),
        Err(e2) => format!("{e} / 원래대로 돌려놓지도 못했습니다: {e2}. 직전 상태는 {} 에 있습니다", before.display()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(date: &str, start: i64, span: i64, label: &str, category: Option<&str>) -> Row {
        Row {
            id: "a1".into(),
            date: date.parse().unwrap(),
            start,
            span,
            label: label.into(),
            category: category.map(Into::into),
            important: false,
        }
    }

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("neul-transfer-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn add(conn: &Connection, id: &str, label: &str) {
        let a = db::resolve_activity(conn, label).unwrap();
        conn.execute(
            "INSERT INTO events(id, date, weekday, start_block, span, activity_id, label, source, updated_at)
             VALUES (?1, '2026-12-21', 0, 108, 12, ?2, ?3, 'manual', 0)",
            params![id, a, label],
        )
        .unwrap();
    }

    fn labels(conn: &Connection) -> Vec<String> {
        rows(conn).unwrap().into_iter().map(|r| r.label).collect()
    }

    #[test]
    fn csv_quotes_and_marks_utf8() {
        let s = to_csv(&[row("2026-12-21", 108, 18, "회의, \"주간\"", Some("업무"))]);
        assert!(s.starts_with('\u{feff}'));
        assert_eq!(s.lines().nth(1).unwrap(), "2026-12-21,월,09:00,10:30,90,\"회의, \"\"주간\"\"\",업무,");
    }

    #[test]
    fn ics_handles_midnight_escapes_and_long_lines() {
        let long = "가".repeat(60);
        let s = to_ics(
            &[row("2026-12-31", 276, 12, "정리; 끝, 회고", None), row("2026-12-21", 108, 12, &long, None)],
            "20261221T000000Z",
        );
        assert!(s.contains("DTSTART:20261231T230000\r\nDTEND:20270101T000000\r\n"));
        assert!(s.contains("SUMMARY:정리\\; 끝\\, 회고\r\n"));
        assert!(s.split("\r\n").all(|l| l.len() <= 75));
        assert!(s.replace("\r\n ", "").contains(&format!("SUMMARY:{long}")));
        assert!(s.ends_with("END:VCALENDAR\r\n"));
    }

    #[test]
    fn never_overwrites_a_file() {
        let d = tmp();
        assert!(write_new(&d, "늘 일정", "csv", "1").unwrap().ends_with("늘 일정.csv"));
        assert!(write_new(&d, "늘 일정", "csv", "2").unwrap().ends_with("늘 일정 2.csv"));
        assert_eq!(std::fs::read_to_string(d.join("늘 일정.csv")).unwrap(), "1");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn restore_brings_back_events_and_keeps_google_state() {
        let d = tmp();
        let (path, dir) = (d.join("schedule.db"), d.join("backups"));
        let mut conn = db::open(&path, &dir).unwrap();
        add(&conn, "old", "예전 일정");
        let saved = backup_as(&conn, &dir, "manual").unwrap();
        conn.execute("UPDATE events SET deleted = 1", []).unwrap();
        add(&conn, "new", "새 일정");
        conn.execute("INSERT INTO gcal_map VALUES ('new', 'g1', 's', 1)", []).unwrap();
        conn.execute("INSERT INTO meta(key, value) VALUES (?1, '{}')", params![crate::gcal::SETTINGS_KEY]).unwrap();

        restore_open(&mut conn, &saved, &dir).unwrap();
        drop(conn);
        // 다시 시작한 것처럼 새로 연다
        let conn = db::open(&path, &dir).unwrap();
        assert_eq!(labels(&conn), ["예전 일정"]);
        let g = read_gcal(&conn).unwrap();
        assert_eq!((g.map.len(), g.settings.as_deref()), (1, Some("{}")));

        // 직전 상태도 목록에 있고, 그것으로 다시 돌아갈 수 있다
        let list = db::list_backups(&[&dir]);
        let before = list.iter().find(|b| b.kind == "before_restore").unwrap();
        assert!(list.iter().any(|b| b.kind == "manual"));
        let mut conn = conn;
        restore_open(&mut conn, &dir.join(&before.name), &dir).unwrap();
        assert_eq!(labels(&conn), ["새 일정"]);
        drop(conn);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn import_is_all_or_nothing_and_can_be_cancelled() {
        let conn = Connection::open_in_memory().unwrap();
        db::init_schema(&conn).unwrap();
        add(&conn, "mine", "내 일정"); // 2026-12-21 09:00~10:00
        let item = |date: &str, start_block, label: &str| LlmCommitItem {
            date: date.into(),
            start_block,
            span: 12,
            label: label.into(),
        };
        let bad = [item("2026-12-22", 108, "회의"), item("2026-12-21", 114, "겹침")];
        assert!(import_items(&conn, &bad).unwrap_err().contains("겹칩니다"));
        assert_eq!(labels(&conn), ["내 일정"]);
        assert!(import_items(&conn, &[item("2026-12-22", 280, "넘침")]).is_err());

        let mut ids = import_items(&conn, &[item("2026-12-22", 108, "회의"), item("2026-12-21", 120, "병원")]).unwrap();
        assert_eq!(labels(&conn), ["내 일정", "병원", "회의"]);
        ids.push("mine".into());
        cancel_items(&conn, &ids).unwrap();
        assert_eq!(labels(&conn), ["내 일정"]);
    }

    #[test]
    fn old_format_backup_is_upgraded_on_next_open() {
        let d = tmp();
        let (path, dir) = (d.join("schedule.db"), d.join("backups"));
        let old = d.join("old.db");
        {
            let c = db::open(&old, &dir).unwrap();
            add(&c, "x", "옛 일정");
            // v5: 구글 기록 표가 없던 때
            c.execute("UPDATE meta SET value = '5' WHERE key = 'schema_version'", []).unwrap();
            c.execute("DROP TABLE gcal_map", []).unwrap();
        }
        let mut conn = db::open(&path, &dir).unwrap();
        restore_open(&mut conn, &old, &dir).unwrap();
        drop(conn);
        let conn = db::open(&path, &dir).unwrap();
        assert_eq!(db::schema_version(&conn).unwrap(), db::SCHEMA_VERSION);
        assert_eq!(labels(&conn), ["옛 일정"]);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn broken_backup_changes_nothing() {
        let d = tmp();
        let (path, dir) = (d.join("schedule.db"), d.join("backups"));
        let mut conn = db::open(&path, &dir).unwrap();
        add(&conn, "a", "그대로");
        let bad = d.join("bad.db");
        std::fs::write(&bad, "not a database at all, just text").unwrap();
        assert!(restore_open(&mut conn, &bad, &dir).is_err());
        assert_eq!(labels(&conn), ["그대로"]);
        std::fs::remove_dir_all(d).unwrap();
    }
}
