//! Tauri 커맨드 — 프론트(React)와의 유일한 경계면.

use crate::db::{rebuild_stats, resolve_activity_created};
use crate::engine::suggest_window;
use crate::llm::{self, Existing, LlmCandidate, LlmSettings, LlmStatus};
use crate::time::{block_to_hhmm, valid_range, BLOCKS_PER_DAY};
use crate::models::{
    ActivityDto, Candidate, DayNoteDto, EventDto, LlmCommitItem, SaveDayNoteInput,
    SaveEventInput, SuggestionResult,
};
use chrono::{Datelike, Local, NaiveDate};
use rusqlite::{params, Connection};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::State;

pub struct AppState {
    pub db: Mutex<Connection>,
}

pub(crate) fn today() -> NaiveDate {
    Local::now().date_naive()
}

pub(crate) fn now_ms() -> i64 {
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
        category_id: row.get("category_id")?,
        source: row.get("source")?,
        updated_at: row.get("updated_at")?,
        important: row.get("important")?,
    })
}

const EVENT_SELECT: &str = "SELECT e.id, e.date, e.weekday, e.start_block, e.span, \
    e.activity_id, e.label, e.tags, e.source, e.updated_at, e.important, \
    COALESCE(c.color, a.color) AS color, c.id AS category_id \
    FROM events e JOIN activities a ON a.id = e.activity_id \
    LEFT JOIN categories c ON c.id = a.category";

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

/// 기간(from..=to, YYYY-MM-DD)의 모든 일정 — 월간 달력용. 최대 62일.
#[tauri::command]
pub fn get_range(state: State<AppState>, from: String, to: String) -> Result<Vec<EventDto>, String> {
    let conn = state.db.lock().map_err(map_err)?;
    range_events(&conn, &from, &to)
}

fn range_events(conn: &Connection, from: &str, to: &str) -> Result<Vec<EventDto>, String> {
    let f = NaiveDate::parse_from_str(from, "%Y-%m-%d").map_err(map_err)?;
    let t = NaiveDate::parse_from_str(to, "%Y-%m-%d").map_err(map_err)?;
    if t < f || (t - f).num_days() > 62 {
        return Err("기간이 잘못됐습니다(최대 62일)".into());
    }
    let mut stmt = conn
        .prepare(&format!(
            "{EVENT_SELECT} WHERE e.deleted = 0 AND e.date BETWEEN ?1 AND ?2 \
             ORDER BY e.date, e.start_block"
        ))
        .map_err(map_err)?;
    let rows = stmt
        .query_map(params![from, to], row_to_event)
        .map_err(map_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(map_err)
}

/// 일정 저장(신규/수정). 활동 정규화 + 통계 캐시 재생성까지 처리한다.
#[tauri::command]
pub fn save_event(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<AppState>,
    input: SaveEventInput,
) -> Result<EventDto, String> {
    if input.label.trim().is_empty() {
        return Err("라벨이 비어 있습니다".into());
    }
    if !valid_range(input.start_block, input.span) {
        return Err("잘못된 블록/지속시간 값입니다".into());
    }
    let conn = state.db.lock().map_err(map_err)?;
    let (id, new_activity) = upsert_event(&conn, &input)?;

    rebuild_stats(&conn, today()).map_err(map_err)?;

    let event = conn
        .query_row(&format!("{EVENT_SELECT} WHERE e.id = ?1"), params![id], row_to_event)
        .map_err(map_err)?;
    drop(conn);
    crate::widget::changed(&app, window.label());
    crate::classify::spawn_auto(app, new_activity.into_iter().collect());
    crate::gcal::poke();
    Ok(event)
}

/// events 한 행을 넣거나 고친다(통계 재생성은 호출한 쪽에서).
/// 반환: (일정 id, 이번에 새로 생긴 활동 id).
pub(crate) fn upsert_event(
    conn: &Connection,
    input: &SaveEventInput,
) -> Result<(String, Option<String>), String> {
    let date = NaiveDate::parse_from_str(&input.date, "%Y-%m-%d").map_err(map_err)?;
    let weekday = date.weekday().num_days_from_monday() as i64;
    let (activity_id, created) = resolve_activity_created(conn, &input.label).map_err(map_err)?;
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
    Ok((id, created.then_some(activity_id)))
}

/// 소프트 삭제(tombstone) + 통계 재생성.
#[tauri::command]
pub fn delete_event(window: tauri::WebviewWindow, state: State<AppState>, id: String) -> Result<(), String> {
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
    drop(conn);
    crate::widget::changed_by(&window);
    crate::gcal::poke();
    Ok(())
}

/// 한 칸(화면 한 줄)의 고스트 추천. `window`는 그 줄의 블록 수(기본 1) —
/// 줄 안에서 조금씩 다르게 시작한 기록을 한 후보로 묶는다.
#[tauri::command]
pub fn get_suggestion(
    state: State<AppState>,
    weekday: i64,
    block: i64,
    window: Option<i64>,
) -> Result<SuggestionResult, String> {
    let conn = state.db.lock().map_err(map_err)?;
    suggest_window(&conn, weekday, block, window.unwrap_or(1), today()).map_err(map_err)
}

/// 채우기 창의 "평소 패턴" — 요일 전체를 15분 구간으로 나눠 표시 가능한 최상위 후보.
/// 반환: 시작 블록(문자열 키) -> Candidate
#[tauri::command]
pub fn get_day_suggestions(
    state: State<AppState>,
    weekday: i64,
) -> Result<HashMap<String, Candidate>, String> {
    let conn = state.db.lock().map_err(map_err)?;
    day_suggestions(&conn, weekday, today()).map_err(map_err)
}

/// 시작 시각이 흔들려도 모이도록 묶는 구간(블록) — 15분.
const DAY_WINDOW: i64 = 3;

fn day_suggestions(
    conn: &Connection,
    weekday: i64,
    today: NaiveDate,
) -> rusqlite::Result<HashMap<String, Candidate>> {
    let mut out = HashMap::new();
    let mut start = 0;
    while start < BLOCKS_PER_DAY {
        let res = suggest_window(conn, weekday, start, DAY_WINDOW, today)?;
        if res.show {
            if let Some(top) = res.candidates.into_iter().next() {
                out.insert(top.start_block.to_string(), top);
            }
        }
        start += DAY_WINDOW;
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

// ── 로컬 LLM (선택 기능) ─────────────────────────────────────────
// 자동완성은 패턴 엔진이 맡고, 아래 커맨드는 자연어 입력 기능에서만 쓴다.
// LLM 이 꺼져 있거나 Ollama 가 없어도 나머지 커맨드는 전혀 영향받지 않는다.

pub(crate) const LLM_SETTINGS_KEY: &str = "llm_settings";

pub(crate) fn load_llm_settings(conn: &Connection) -> LlmSettings {
    conn.query_row(
        "SELECT value FROM meta WHERE key = ?1",
        params![LLM_SETTINGS_KEY],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or_default()
}

/// from..=to 날짜의 (삭제되지 않은) 일정.
pub(crate) fn load_existing(conn: &Connection, from: &str, to: &str) -> Result<Vec<Existing>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT date, start_block, span, label FROM events
             WHERE deleted = 0 AND date BETWEEN ?1 AND ?2 ORDER BY date, start_block",
        )
        .map_err(map_err)?;
    let rows = stmt
        .query_map(params![from, to], |r| {
            Ok(Existing {
                date: r.get(0)?,
                start_block: r.get(1)?,
                span: r.get(2)?,
                label: r.get(3)?,
            })
        })
        .map_err(map_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(map_err)
}

#[tauri::command]
pub fn llm_get_settings(state: State<AppState>) -> Result<LlmSettings, String> {
    let conn = state.db.lock().map_err(map_err)?;
    Ok(load_llm_settings(&conn))
}

#[tauri::command]
pub fn llm_save_settings(state: State<AppState>, settings: LlmSettings) -> Result<LlmSettings, String> {
    let settings = settings.normalized()?;
    let conn = state.db.lock().map_err(map_err)?;
    conn.execute(
        "INSERT INTO meta(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![LLM_SETTINGS_KEY, serde_json::to_string(&settings).map_err(map_err)?],
    )
    .map_err(map_err)?;
    Ok(settings)
}

/// Ollama 연결·모델 설치 여부. HTTP 는 별도 스레드에서 해 UI 를 막지 않는다.
#[tauri::command]
pub async fn llm_status(state: State<'_, AppState>) -> Result<LlmStatus, String> {
    let settings = {
        let conn = state.db.lock().map_err(map_err)?;
        load_llm_settings(&conn)
    };
    tauri::async_runtime::spawn_blocking(move || llm::status(&settings))
        .await
        .map_err(map_err)
}

/// 자연어 문장 -> 검증된 일정 후보(저장하지 않음).
#[tauri::command]
pub async fn llm_parse(state: State<'_, AppState>, text: String) -> Result<Vec<LlmCandidate>, String> {
    let now = Local::now().naive_local();
    let (settings, prompt_existing) = {
        let conn = state.db.lock().map_err(map_err)?;
        let from = now.date().format("%Y-%m-%d").to_string();
        let to = (now.date() + chrono::Duration::days(13)).format("%Y-%m-%d").to_string();
        (load_llm_settings(&conn), load_existing(&conn, &from, &to)?)
    };
    // DB 잠금을 쥔 채로 LLM 을 기다리지 않는다(그동안에도 그리드는 정상 동작).
    let raw = tauri::async_runtime::spawn_blocking(move || {
        llm::request_events(&settings, &text, now, &prompt_existing)
    })
    .await
    .map_err(map_err)??;

    // 모델이 낸 날짜 전체의 기존 일정을 다시 읽어 검증한다.
    let conn = state.db.lock().map_err(map_err)?;
    let mut existing = Vec::new();
    let mut dates: Vec<String> = raw.iter().map(|r| r.date.trim().to_string()).collect();
    dates.sort();
    dates.dedup();
    for d in dates {
        existing.extend(load_existing(&conn, &d, &d)?);
    }
    Ok(llm::validate(raw, &existing, now.date()))
}

/// 사용자가 확인한 후보를 저장한다(source = 'llm'). 저장 직전에 현재 DB 기준으로
/// 다시 검증하고, 하나라도 틀리면 아무것도 저장하지 않는다(트랜잭션).
#[tauri::command]
pub fn llm_commit(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<AppState>,
    items: Vec<LlmCommitItem>,
) -> Result<Vec<EventDto>, String> {
    commit_and_notify(app, window.label(), &state, &items, "llm", true)
}

/// 확인한 후보를 `source` 로 저장하고, 다른 창·자동 분류·구글 동기화에 알린다.
/// `origin` 은 부른 창의 이름, `show_names` 는 `commit_items_as` 참고.
pub(crate) fn commit_and_notify(
    app: tauri::AppHandle,
    origin: &str,
    state: &AppState,
    items: &[LlmCommitItem],
    source: &str,
    show_names: bool,
) -> Result<Vec<EventDto>, String> {
    let conn = state.db.lock().map_err(map_err)?;
    let (ids, new_activities) = commit_items_as(&conn, items, today(), source, show_names)?;
    rebuild_stats(&conn, today()).map_err(map_err)?;
    let mut out = Vec::new();
    for id in ids {
        out.push(
            conn.query_row(&format!("{EVENT_SELECT} WHERE e.id = ?1"), params![id], row_to_event)
                .map_err(map_err)?,
        );
    }
    drop(conn);
    crate::widget::changed(&app, origin);
    crate::classify::spawn_auto(app, new_activities);
    crate::gcal::poke();
    Ok(out)
}

/// 반환: (저장한 일정 id들, 이번에 새로 생긴 활동 id들).
#[cfg(test)]
pub(crate) fn commit_llm_items(
    conn: &Connection,
    items: &[LlmCommitItem],
    today: NaiveDate,
) -> Result<(Vec<String>, Vec<String>), String> {
    commit_items_as(conn, items, today, "llm", true)
}

/// 하나라도 틀리거나 겹치면 아무것도 저장하지 않는다.
/// `show_names` 가 거짓이면 겹친 기존 일정의 이름 대신 시각만 알린다(조회를 허용하지 않은 Claude).
pub(crate) fn commit_items_as(
    conn: &Connection,
    items: &[LlmCommitItem],
    today: NaiveDate,
    source: &str,
    show_names: bool,
) -> Result<(Vec<String>, Vec<String>), String> {
    if items.is_empty() {
        return Err("저장할 일정이 없습니다".into());
    }
    let mut seen: Vec<(String, i64, i64, String)> = Vec::new();
    for (i, it) in items.iter().enumerate() {
        let n = i + 1;
        let d = llm::check_fields(&it.date, it.start_block, it.span, &it.label, today)
            .map_err(|e| format!("{n}번째 일정({}): {e}", it.label))?;
        let date = d.format("%Y-%m-%d").to_string();
        for e in load_existing(conn, &date, &date)? {
            if llm::overlaps(it.start_block, it.span, e.start_block, e.span) {
                let old = if show_names {
                    e.label
                } else {
                    format!("{}–{}", block_to_hhmm(e.start_block), block_to_hhmm(e.start_block + e.span))
                };
                return Err(format!(
                    "{n}번째 일정({})이 기존 일정({old})과 겹쳐 저장하지 않았습니다",
                    it.label
                ));
            }
        }
        if let Some(o) = seen
            .iter()
            .find(|o| o.0 == date && llm::overlaps(it.start_block, it.span, o.1, o.2))
        {
            return Err(format!("{n}번째 일정({})이 {}과 겹칩니다", it.label, o.3));
        }
        seen.push((date, it.start_block, it.span, it.label.trim().to_string()));
    }

    let tx = conn.unchecked_transaction().map_err(map_err)?;
    let mut ids = Vec::new();
    let mut new_activities = Vec::new();
    for (date, start_block, span, label) in seen {
        let (id, created) = upsert_event(
            &tx,
            &SaveEventInput {
                id: None,
                date,
                start_block,
                span,
                label,
                tags: vec![],
                source: source.into(),
                important: false,
            },
        )?;
        ids.push(id);
        new_activities.extend(created);
    }
    tx.commit().map_err(map_err)?;
    Ok((ids, new_activities))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::init_schema;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        init_schema(&c).unwrap();
        c
    }
    fn item(date: &str, start: i64, span: i64, label: &str) -> LlmCommitItem {
        LlmCommitItem { date: date.into(), start_block: start, span, label: label.into() }
    }
    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 20).unwrap()
    }
    fn count(c: &Connection) -> i64 {
        c.query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn commit_saves_with_llm_source() {
        let c = db();
        let (ids, _) = commit_llm_items(&c, &[item("2026-12-21", 108, 12, "보고서"), item("2026-12-21", 156, 6, "운동")], today()).unwrap();
        assert_eq!(ids.len(), 2);
        let (src, wd, sb, sp): (String, i64, i64, i64) = c
            .query_row("SELECT source, weekday, start_block, span FROM events WHERE label='보고서'", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .unwrap();
        assert_eq!((src.as_str(), wd, sb, sp), ("llm", 0, 108, 12));
    }

    #[test]
    fn commit_is_all_or_nothing() {
        let c = db();
        commit_llm_items(&c, &[item("2026-12-21", 144, 12, "점심")], today()).unwrap();
        // 두 번째가 기존 점심과 겹침 → 첫 번째도 저장되지 않아야 함
        let e = commit_llm_items(&c, &[item("2026-12-21", 108, 12, "보고서"), item("2026-12-21", 150, 6, "통화")], today()).unwrap_err();
        assert!(e.contains("겹쳐"), "{e}");
        assert_eq!(count(&c), 1);
        // 범위 밖 / 서로 겹침도 거부
        assert!(commit_llm_items(&c, &[item("2026-12-21", 287, 2, "x")], today()).is_err());
        assert!(commit_llm_items(&c, &[item("2026-12-22", 30, 12, "a"), item("2026-12-22", 36, 6, "b")], today()).is_err());
        assert!(commit_llm_items(&c, &[], today()).is_err());
        assert_eq!(count(&c), 1);
    }

    #[test]
    fn range_returns_live_events_in_order_and_checks_bounds() {
        let c = db();
        commit_llm_items(&c, &[item("2026-12-22", 144, 12, "점심"), item("2026-12-21", 108, 12, "회의")], today()).unwrap();
        commit_llm_items(&c, &[item("2027-01-05", 108, 6, "밖")], today()).unwrap();
        let evs = range_events(&c, "2026-11-30", "2027-01-03").unwrap();
        let labels: Vec<_> = evs.iter().map(|e| e.label.as_str()).collect();
        assert_eq!(labels, ["회의", "점심"]);
        assert!(range_events(&c, "2026-12-01", "2027-03-01").is_err());
        assert!(range_events(&c, "2026-12-10", "2026-12-01").is_err());
        assert!(range_events(&c, "12/01", "2026-12-31").is_err());
    }
}
