//! Tauri 커맨드 — 프론트(React)와의 유일한 경계면.

use crate::db::{rebuild_stats, resolve_activity};
use crate::engine::suggest_cell;
use crate::time::{valid_range, BLOCKS_PER_DAY};
use crate::models::{
    ActivityDto, Candidate, DayNoteDto, EventDto, SaveDayNoteInput, SaveEventInput,
    SuggestionResult,
};
use chrono::{Datelike, Local, NaiveDate};
use rusqlite::{params, Connection};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::State;

pub struct AppState {
    pub db: Mutex<Connection>,
}

fn today() -> NaiveDate {
    Local::now().date_naive()
}

fn now_ms() -> i64 {
    Local::now().timestamp_millis()
}

fn map_err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// events 한 행을 DTO로 변환 (activities.color 조인 포함).
fn row_to_event(row: &rusqlite::Row) -> rusqlite::Result<EventDto> {
    let tags_json: String = row.get("tags")?;
    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
    Ok(EventDto {
        id: row.get("id")?,
        date: row.get("date")?,
        weekday: row.get("weekday")?,
        start_block: row.get("start_block")?,
        span: row.get("span")?,
        activity_id: row.get("activity_id")?,
        label: row.get("label")?,
        tags,
        color: row.get("color")?,
        source: row.get("source")?,
        updated_at: row.get("updated_at")?,
        important: row.get("important")?,
    })
}

const EVENT_SELECT: &str = "SELECT e.id, e.date, e.weekday, e.start_block, e.span, \
    e.activity_id, e.label, e.tags, e.source, e.updated_at, e.important, a.color \
    FROM events e JOIN activities a ON a.id = e.activity_id";

/// 주(월~일)의 모든 일정. `week_start`는 해당 주 월요일(YYYY-MM-DD).
#[tauri::command]
pub fn get_week(state: State<AppState>, week_start: String) -> Result<Vec<EventDto>, String> {
    let start = NaiveDate::parse_from_str(&week_start, "%Y-%m-%d").map_err(map_err)?;
    let end = start + chrono::Duration::days(6);
    let conn = state.db.lock().map_err(map_err)?;
    let mut stmt = conn
        .prepare(&format!(
            "{EVENT_SELECT} WHERE e.deleted = 0 AND e.date BETWEEN ?1 AND ?2 \
             ORDER BY e.date, e.start_block"
        ))
        .map_err(map_err)?;
    let rows = stmt
        .query_map(
            params![start.format("%Y-%m-%d").to_string(), end.format("%Y-%m-%d").to_string()],
            row_to_event,
        )
        .map_err(map_err)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(map_err)?);
    }
    Ok(out)
}

/// 일정 저장(신규/수정). 활동 정규화 + 통계 캐시 재생성까지 처리한다.
#[tauri::command]
pub fn save_event(state: State<AppState>, input: SaveEventInput) -> Result<EventDto, String> {
    if input.label.trim().is_empty() {
        return Err("라벨이 비어 있습니다".into());
    }
    if !valid_range(input.start_block, input.span) {
        return Err("잘못된 블록/지속시간 값입니다".into());
    }
    let conn = state.db.lock().map_err(map_err)?;
    let date = NaiveDate::parse_from_str(&input.date, "%Y-%m-%d").map_err(map_err)?;
    let weekday = date.weekday().num_days_from_monday() as i64;
    let activity_id = resolve_activity(&conn, &input.label).map_err(map_err)?;
    let tags_json = serde_json::to_string(&input.tags).unwrap_or_else(|_| "[]".into());
    let id = input.id.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let ts = now_ms();

    conn.execute(
        "INSERT INTO events
            (id, date, weekday, start_block, span, activity_id, label, tags, source, updated_at, important, deleted)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0)
         ON CONFLICT(id) DO UPDATE SET
            date=excluded.date, weekday=excluded.weekday, start_block=excluded.start_block,
            span=excluded.span, activity_id=excluded.activity_id, label=excluded.label,
            tags=excluded.tags, source=excluded.source, updated_at=excluded.updated_at,
            important=excluded.important, deleted=0",
        params![id, input.date, weekday, input.start_block, input.span,
                activity_id, input.label.trim(), tags_json, input.source, ts, input.important],
    )
    .map_err(map_err)?;

    rebuild_stats(&conn, today()).map_err(map_err)?;

    let event = conn
        .query_row(&format!("{EVENT_SELECT} WHERE e.id = ?1"), params![id], row_to_event)
        .map_err(map_err)?;
    Ok(event)
}

/// 소프트 삭제(tombstone) + 통계 재생성.
#[tauri::command]
pub fn delete_event(state: State<AppState>, id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(map_err)?;
    let changed = conn
        .execute(
            "UPDATE events SET deleted = 1, updated_at = ?2 WHERE id = ?1",
            params![id, now_ms()],
        )
        .map_err(map_err)?;
    if changed == 0 {
        return Err("해당 일정을 찾을 수 없습니다".into());
    }
    rebuild_stats(&conn, today()).map_err(map_err)?;
    Ok(())
}

/// 한 칸의 고스트 추천.
#[tauri::command]
pub fn get_suggestion(
    state: State<AppState>,
    weekday: i64,
    block: i64,
) -> Result<SuggestionResult, String> {
    let conn = state.db.lock().map_err(map_err)?;
    suggest_cell(&conn, weekday, block, today()).map_err(map_err)
}

/// 하루 템플릿 적용용 — 요일 전체에서 표시 가능한 블록별 최상위 후보.
/// 반환: block(문자열 키) -> Candidate
#[tauri::command]
pub fn get_day_suggestions(
    state: State<AppState>,
    weekday: i64,
) -> Result<HashMap<String, Candidate>, String> {
    let conn = state.db.lock().map_err(map_err)?;
    let mut out = HashMap::new();
    for block in 0..BLOCKS_PER_DAY {
        let res = suggest_cell(&conn, weekday, block, today()).map_err(map_err)?;
        if res.show {
            if let Some(top) = res.candidates.into_iter().next() {
                out.insert(block.to_string(), top);
            }
        }
    }
    Ok(out)
}

/// 등록된 활동 목록 (색/카테고리 참조용).
#[tauri::command]
pub fn list_activities(state: State<AppState>) -> Result<Vec<ActivityDto>, String> {
    let conn = state.db.lock().map_err(map_err)?;
    let mut stmt = conn
        .prepare("SELECT id, canonical, color, category FROM activities ORDER BY canonical")
        .map_err(map_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(ActivityDto {
                id: row.get(0)?,
                canonical: row.get(1)?,
                color: row.get(2)?,
                category: row.get(3)?,
            })
        })
        .map_err(map_err)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(map_err)?);
    }
    Ok(out)
}

/// 주(월~일)의 날짜별 메모. 비어있는 메모는 제외한다.
#[tauri::command]
pub fn get_day_notes(
    state: State<AppState>,
    week_start: String,
) -> Result<Vec<DayNoteDto>, String> {
    let start = NaiveDate::parse_from_str(&week_start, "%Y-%m-%d").map_err(map_err)?;
    let end = start + chrono::Duration::days(6);
    let conn = state.db.lock().map_err(map_err)?;
    let mut stmt = conn
        .prepare(
            "SELECT date, text FROM day_notes \
             WHERE text <> '' AND date BETWEEN ?1 AND ?2 ORDER BY date",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map(
            params![
                start.format("%Y-%m-%d").to_string(),
                end.format("%Y-%m-%d").to_string()
            ],
            |row| {
                Ok(DayNoteDto {
                    date: row.get(0)?,
                    text: row.get(1)?,
                })
            },
        )
        .map_err(map_err)?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(map_err)?);
    }
    Ok(out)
}

/// 날짜 메모 저장(빈 텍스트면 삭제).
#[tauri::command]
pub fn save_day_note(state: State<AppState>, input: SaveDayNoteInput) -> Result<(), String> {
    let conn = state.db.lock().map_err(map_err)?;
    let text = input.text.trim();
    if text.is_empty() {
        conn.execute("DELETE FROM day_notes WHERE date = ?1", params![input.date])
            .map_err(map_err)?;
    } else {
        conn.execute(
            "INSERT INTO day_notes(date, text, updated_at) VALUES(?1, ?2, ?3)
             ON CONFLICT(date) DO UPDATE SET text=excluded.text, updated_at=excluded.updated_at",
            params![input.date, text, now_ms()],
        )
        .map_err(map_err)?;
    }
    Ok(())
}
