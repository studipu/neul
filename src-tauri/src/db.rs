//! SQLite 연결, 스키마 생성, 활동 정규화, 통계 캐시 재생성.

use rusqlite::{params, Connection};
use std::path::Path;

pub const SCHEMA_VERSION: i64 = 1;

/// DB 파일을 열고 스키마를 보장한다.
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    init_schema(&conn)?;
    Ok(conn)
}

pub(crate) fn init_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS meta (
            key   TEXT PRIMARY KEY,
            value TEXT
        );

        -- 원본: 유일한 진실
        CREATE TABLE IF NOT EXISTS activities (
            id        TEXT PRIMARY KEY,
            norm_key  TEXT NOT NULL UNIQUE,  -- 표기 흔들림 흡수용 키
            canonical TEXT NOT NULL,         -- 표시용 대표 라벨
            color     TEXT,
            category  TEXT
        );

        CREATE TABLE IF NOT EXISTS events (
            id          TEXT PRIMARY KEY,
            date        TEXT    NOT NULL,        -- YYYY-MM-DD
            weekday     INTEGER NOT NULL,        -- 0=월 .. 6=일
            start_block INTEGER NOT NULL,        -- 0..47
            span        INTEGER NOT NULL,        -- 30분 블록 수
            activity_id TEXT    NOT NULL REFERENCES activities(id),
            label       TEXT    NOT NULL,
            tags        TEXT    NOT NULL DEFAULT '[]',
            source      TEXT    NOT NULL,        -- autocomplete | manual | llm
            updated_at  INTEGER NOT NULL,        -- epoch ms (LWW 대비)
            deleted     INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_events_cell ON events(weekday, start_block, deleted);
        CREATE INDEX IF NOT EXISTS idx_events_date ON events(date, deleted);

        -- 캐시: events 에서 언제든 재생성 가능
        CREATE TABLE IF NOT EXISTS cell_stats (
            weekday        INTEGER NOT NULL,
            block          INTEGER NOT NULL,
            activity_id    TEXT    NOT NULL,
            count          INTEGER NOT NULL,
            weighted_score REAL    NOT NULL,
            last_seen      TEXT,
            PRIMARY KEY (weekday, block, activity_id)
        );

        CREATE TABLE IF NOT EXISTS duration_stats (
            weekday     INTEGER NOT NULL,
            block       INTEGER NOT NULL,
            activity_id TEXT    NOT NULL,
            span        INTEGER NOT NULL,
            count       INTEGER NOT NULL,
            PRIMARY KEY (weekday, block, activity_id, span)
        );

        -- 날짜별 메모 (date 기준, 이벤트와 독립)
        CREATE TABLE IF NOT EXISTS day_notes (
            date       TEXT PRIMARY KEY,   -- YYYY-MM-DD
            text       TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL DEFAULT 0
        );
        "#,
    )?;

    // events.important 컬럼 멱등 추가. 마이그레이션 러너가 없어 ALTER를 직접 실행한다.
    // 신규 DB엔 컬럼이 없어 추가되고, 이미 있는 기존 DB에선 duplicate-column 에러를 무시한다.
    let _ = conn.execute(
        "ALTER TABLE events ADD COLUMN important INTEGER NOT NULL DEFAULT 0",
        [],
    );

    conn.execute(
        "INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', ?1)",
        params![SCHEMA_VERSION.to_string()],
    )?;
    Ok(())
}

/// 라벨 정규화: 모든 공백 제거 + 소문자화.
/// "팀 회의" 와 "팀회의" 가 같은 키로 묶인다. (1단계 단순 규칙)
pub fn norm_key(label: &str) -> String {
    label
        .chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// 라벨에 해당하는 활동 id를 찾거나 새로 만든다.
pub fn resolve_activity(conn: &Connection, label: &str) -> rusqlite::Result<String> {
    let key = norm_key(label);
    if let Ok(id) = conn.query_row(
        "SELECT id FROM activities WHERE norm_key = ?1",
        params![key],
        |row| row.get::<_, String>(0),
    ) {
        return Ok(id);
    }
    let id = uuid::Uuid::new_v4().to_string();
    // 기존 활동 수를 인덱스로 써서 서로 다른 활동마다 다른 색을 준다.
    let n: i64 = conn
        .query_row("SELECT COUNT(*) FROM activities", [], |row| row.get(0))
        .unwrap_or(0);
    let color = auto_color(n);
    conn.execute(
        "INSERT INTO activities(id, norm_key, canonical, color) VALUES (?1, ?2, ?3, ?4)",
        params![id, key, label.trim(), color],
    )?;
    Ok(id)
}

/// 골든앵글(137.5°)로 색상환을 돌며 활동마다 시각적으로 잘 구분되는 색을 만든다.
/// 인덱스가 커져도 색이 겹치지 않고 고르게 퍼진다.
fn auto_color(index: i64) -> String {
    let hue = (index as f64 * 137.508) % 360.0;
    hsl_to_hex(hue, 0.58, 0.62)
}

fn hsl_to_hex(h: f64, s: f64, l: f64) -> String {
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let hp = (h % 360.0) / 60.0;
    let x = c * (1.0 - ((hp % 2.0) - 1.0).abs());
    let (r1, g1, b1) = match hp as i32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = l - c / 2.0;
    let to = |v: f64| ((v + m) * 255.0).round().clamp(0.0, 255.0) as u8;
    format!("#{:02x}{:02x}{:02x}", to(r1), to(g1), to(b1))
}

/// 통계 캐시(cell_stats, duration_stats)를 events 로부터 통째로 다시 만든다.
/// 개인 단위 데이터라 전체 재계산이 충분히 싸다.
pub fn rebuild_stats(conn: &Connection, today: chrono::NaiveDate) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM cell_stats", [])?;
    conn.execute("DELETE FROM duration_stats", [])?;

    let mut stmt = conn.prepare(
        "SELECT weekday, start_block, activity_id, span, date
         FROM events WHERE deleted = 0",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, String>(4)?,
        ))
    })?;

    for r in rows {
        let (weekday, block, activity_id, span, date) = r?;
        let w = recency_weight(&date, today);

        conn.execute(
            "INSERT INTO cell_stats(weekday, block, activity_id, count, weighted_score, last_seen)
             VALUES (?1, ?2, ?3, 1, ?4, ?5)
             ON CONFLICT(weekday, block, activity_id) DO UPDATE SET
               count = count + 1,
               weighted_score = weighted_score + excluded.weighted_score,
               last_seen = MAX(last_seen, excluded.last_seen)",
            params![weekday, block, activity_id, w, date],
        )?;

        conn.execute(
            "INSERT INTO duration_stats(weekday, block, activity_id, span, count)
             VALUES (?1, ?2, ?3, ?4, 1)
             ON CONFLICT(weekday, block, activity_id, span) DO UPDATE SET
               count = count + 1",
            params![weekday, block, activity_id, span],
        )?;
    }
    Ok(())
}

/// 0.5 ^ (지난주수 / 반감기). 반감기 = 4주.
pub fn recency_weight(date: &str, today: chrono::NaiveDate) -> f64 {
    const HALF_LIFE_WEEKS: f64 = 4.0;
    let d = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").unwrap_or(today);
    let days = (today - d).num_days().max(0) as f64;
    let weeks = days / 7.0;
    0.5_f64.powf(weeks / HALF_LIFE_WEEKS)
}
