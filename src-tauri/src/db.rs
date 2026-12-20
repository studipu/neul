//! SQLite 연결, 스키마 생성, 활동 정규화, 통계 캐시 재생성.

use rusqlite::{params, Connection, OptionalExtension};
use std::path::{Path, PathBuf};

/// 스키마 버전.
/// - 1: 30분 블록 (start_block 0..47)
/// - 2: 15분 블록 (start_block 0..95) — v1 데이터는 start_block·span ×2 로 변환
pub const SCHEMA_VERSION: i64 = 2;

/// DB 파일을 열고 스키마를 보장한 뒤, 필요하면 마이그레이션한다.
/// 마이그레이션이 필요할 때는 실행 전에 DB 파일을 백업하며, 백업에 실패하면
/// 아무것도 바꾸지 않고 오류를 돌려준다.
pub fn open(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(|e| e.to_string())?;
    init_schema(&conn).map_err(|e| e.to_string())?;
    if schema_version(&conn).map_err(|e| e.to_string())? < SCHEMA_VERSION {
        let backup = backup_path(path, schema_version(&conn).unwrap_or(0));
        backup_db(&conn, &backup)?;
        migrate(&conn).map_err(|e| format!("마이그레이션 실패(백업: {}): {e}", backup.display()))?;
    }
    Ok(conn)
}

/// meta.schema_version (없으면 0).
pub fn schema_version(conn: &Connection) -> rusqlite::Result<i64> {
    let v: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    Ok(v.and_then(|s| s.parse().ok()).unwrap_or(0))
}

/// `schedule.db` -> `schedule.v1-backup-20261220-110200.db` (같은 폴더).
fn backup_path(path: &Path, from_version: i64) -> PathBuf {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("schedule");
    let ts = chrono::Local::now().format("%Y%m%d-%H%M%S");
    path.with_file_name(format!("{stem}.v{from_version}-backup-{ts}.db"))
}

/// 열린 DB의 일관된 사본을 만든다. WAL에 남은 내용까지 포함된다.
/// 사본 파일이 실제로 생겼는지까지 확인한다.
pub fn backup_db(conn: &Connection, dest: &Path) -> Result<(), String> {
    if dest.exists() {
        return Err(format!("백업 파일이 이미 있습니다: {}", dest.display()));
    }
    let dest_str = dest
        .to_str()
        .ok_or_else(|| "백업 경로를 문자열로 바꿀 수 없습니다".to_string())?;
    conn.execute("VACUUM INTO ?1", params![dest_str])
        .map_err(|e| format!("DB 백업 실패({}): {e}", dest.display()))?;
    match std::fs::metadata(dest) {
        Ok(m) if m.len() > 0 => Ok(()),
        _ => Err(format!("DB 백업 파일이 만들어지지 않았습니다: {}", dest.display())),
    }
}

/// 현재 버전에서 SCHEMA_VERSION 까지 단계별로 올린다. 단계마다 하나의
/// 트랜잭션이라 중간에 실패하면 그 단계는 통째로 되돌려진다. 이미 최신이면
/// 아무것도 하지 않으므로 여러 번 불러도 안전하다.
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let mut v = schema_version(conn)?;
    while v < SCHEMA_VERSION {
        let tx = conn.unchecked_transaction()?;
        match v {
            // 0 은 schema_version 이 없던 아주 초기 DB — v1 과 같은 30분 데이터로 본다.
            0 | 1 => migrate_30min_to_15min(&tx)?,
            _ => {}
        }
        let next = if v == 0 { 2 } else { v + 1 };
        tx.execute(
            "INSERT INTO meta(key, value) VALUES ('schema_version', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![next.to_string()],
        )?;
        tx.commit()?;
        v = next;
    }
    Ok(())
}

/// v1 -> v2: 30분 블록을 15분 블록으로. 시각·길이는 그대로이고 인덱스만 두 배.
/// 소프트 삭제된 행(되돌리기로 되살아날 수 있음)도 함께 바꾼다.
/// 통계 캐시도 같은 규칙으로 바꿔 두지만, 원래 재생성 가능한 캐시다.
fn migrate_30min_to_15min(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE events SET start_block = start_block * 2, span = span * 2",
        [],
    )?;
    conn.execute("UPDATE cell_stats SET block = block * 2", [])?;
    conn.execute(
        "UPDATE duration_stats SET block = block * 2, span = span * 2",
        [],
    )?;
    Ok(())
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
            start_block INTEGER NOT NULL,        -- 0..95 (15분 블록, time.rs)
            span        INTEGER NOT NULL,        -- 15분 블록 수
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

    // 새 DB면 events 가 비어 있으므로 곧바로 최신 버전으로 표시한다.
    // 기존 DB는 이미 schema_version 이 있어 그대로 남고, open() 이 마이그레이션한다.
    let has_events: i64 = conn.query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0))?;
    let initial = if has_events == 0 { SCHEMA_VERSION } else { 1 };
    conn.execute(
        "INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', ?1)",
        params![initial.to_string()],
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

#[cfg(test)]
mod tests {
    use super::*;

    /// v1(30분 블록) 시절 DB를 흉내 낸다: 스키마는 같고 schema_version 만 1.
    fn v1_db(conn: &Connection) {
        init_schema(conn).unwrap();
        conn.execute("UPDATE meta SET value = '1' WHERE key = 'schema_version'", [])
            .unwrap();
    }

    fn insert_raw(conn: &Connection, id: &str, date: &str, wd: i64, start: i64, span: i64, deleted: i64) {
        let aid = resolve_activity(conn, "팀 회의").unwrap();
        conn.execute(
            "INSERT INTO events(id, date, weekday, start_block, span, activity_id, label, tags, source, updated_at, deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '팀 회의', '[]', 'manual', 0, ?7)",
            params![id, date, wd, start, span, aid, deleted],
        )
        .unwrap();
    }

    fn blocks_of(conn: &Connection, id: &str) -> (i64, i64) {
        conn.query_row(
            "SELECT start_block, span FROM events WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    }

    #[test]
    fn fresh_db_starts_at_current_version() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
    }

    #[test]
    fn v1_blocks_are_doubled_once() {
        let conn = Connection::open_in_memory().unwrap();
        v1_db(&conn);
        insert_raw(&conn, "a", "2026-06-22", 0, 18, 3, 0); // 09:00, 90분
        insert_raw(&conn, "b", "2026-06-23", 1, 0, 1, 0); // 00:00, 30분
        insert_raw(&conn, "c", "2026-06-24", 2, 47, 1, 0); // 23:30, 30분 (마지막 칸)
        insert_raw(&conn, "d", "2026-06-25", 3, 20, 2, 1); // 소프트 삭제된 행도 변환

        migrate(&conn).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), 2);
        assert_eq!(blocks_of(&conn, "a"), (36, 6), "09:00 = 15분 블록 36, 90분 = 6칸");
        assert_eq!(blocks_of(&conn, "b"), (0, 2));
        assert_eq!(blocks_of(&conn, "c"), (94, 2));
        assert_eq!(blocks_of(&conn, "d"), (40, 4));
        // 변환 후에도 모든 일정이 하루(96칸) 안에 있다.
        let bad: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM events WHERE start_block + span > ?1",
                params![crate::time::BLOCKS_PER_DAY],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(bad, 0);

        // 다시 불러도 두 번 곱해지지 않는다.
        migrate(&conn).unwrap();
        assert_eq!(blocks_of(&conn, "a"), (36, 6));
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 4, "행 수가 그대로여야 함");
    }

    #[test]
    fn open_backs_up_before_migrating_and_runs_once() {
        let dir = std::env::temp_dir().join(format!("sa-mig-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("schedule.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "journal_mode", "WAL").unwrap();
            v1_db(&conn);
            insert_raw(&conn, "a", "2026-06-22", 0, 18, 3, 0);
        }

        let conn = open(&path).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), 2);
        assert_eq!(blocks_of(&conn, "a"), (36, 6));

        // 백업 파일은 하나, 내용은 변환 전(v1, 30분) 그대로.
        let backups: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.to_string_lossy().contains(".v1-backup-"))
            .collect();
        assert_eq!(backups.len(), 1, "백업이 정확히 하나 있어야 함: {backups:?}");
        let bconn = Connection::open(&backups[0]).unwrap();
        assert_eq!(schema_version(&bconn).unwrap(), 1);
        assert_eq!(blocks_of(&bconn, "a"), (18, 3));
        drop(bconn);
        drop(conn);

        // 다시 열면 마이그레이션도 백업도 일어나지 않는다.
        let conn = open(&path).unwrap();
        assert_eq!(blocks_of(&conn, "a"), (36, 6));
        let n = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.path().to_string_lossy().contains("-backup-"))
            .count();
        assert_eq!(n, 1);
        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn backup_refuses_to_overwrite() {
        let dir = std::env::temp_dir().join(format!("sa-bak-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let dest = dir.join("x.db");
        std::fs::write(&dest, b"keep").unwrap();
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        assert!(backup_db(&conn, &dest).is_err());
        assert_eq!(std::fs::read(&dest).unwrap(), b"keep");
        std::fs::remove_dir_all(&dir).ok();
    }
}
