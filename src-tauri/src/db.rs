//! SQLite 연결, 스키마 생성·마이그레이션, 백업·복원, 활동 정규화, 통계 캐시 재생성.

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::path::{Path, PathBuf};

/// 스키마 버전. 올릴 때는 `MIGRATIONS` 끝에 한 단계를 더하고 이 값을 맞춘다.
/// - 1: 30분 블록 (start_block 0..47)
/// - 2: 15분 블록 (start_block 0..95) — v1 데이터는 start_block·span ×2
/// - 3: events.important 컬럼을 정식 마이그레이션으로 (예전엔 ALTER 를 매번 시도)
/// - 4: 5분 블록 (start_block 0..287) — v3 데이터는 start_block·span ×3.
///   화면 칸 단위(5/15/30/60분)는 저장과 분리돼 프론트에서 고른다.
/// - 5: categories 표 + 기본 카테고리. activities.category 는 카테고리 id.
pub const SCHEMA_VERSION: i64 = 6;

/// 마이그레이션 한 단계: `to - 1` → `to`.
struct Migration {
    to: i64,
    name: &'static str,
    run: fn(&Connection) -> rusqlite::Result<()>,
}

/// 순서대로 실행된다. 각 단계는 하나의 트랜잭션이다.
const MIGRATIONS: &[Migration] = &[
    Migration { to: 2, name: "30분 → 15분 블록", run: migrate_30min_to_15min },
    Migration { to: 3, name: "events.important 컬럼", run: ensure_important_column },
    Migration { to: 4, name: "15분 → 5분 블록", run: migrate_15min_to_5min },
    Migration { to: 5, name: "카테고리", run: seed_default_categories },
    Migration { to: 6, name: "구글 캘린더 보낸 기록", run: ensure_gcal_map },
];

/// DB를 열 수 없는 이유. 프론트의 복구 화면이 종류별로 안내한다.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OpenError {
    /// 더 새로운 앱이 만든 DB (앱을 예전 버전으로 되돌린 경우). DB는 건드리지 않았다.
    TooNew { found: i64, supported: i64 },
    /// 파일이 손상됐거나 SQLite DB가 아니다.
    Corrupt { detail: String },
    /// 그 밖의 실패(권한, 디스크, 마이그레이션 오류 등).
    Failed { detail: String },
}

impl std::fmt::Display for OpenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            OpenError::TooNew { found, supported } => write!(
                f,
                "더 새로운 버전의 앱이 만든 데이터입니다(데이터 v{found}, 이 앱은 v{supported}까지 지원)"
            ),
            OpenError::Corrupt { detail } => write!(f, "DB 파일이 손상됐습니다: {detail}"),
            OpenError::Failed { detail } => write!(f, "DB를 열 수 없습니다: {detail}"),
        }
    }
}

fn failed(e: impl std::fmt::Display) -> OpenError {
    OpenError::Failed { detail: e.to_string() }
}

/// DB 파일을 열고 스키마를 보장한 뒤, 필요하면 마이그레이션한다.
///
/// 순서: 무결성 검사 → 버전 확인(더 새로우면 아무것도 쓰지 않고 거절) →
/// 스키마 보장 → (낡았으면) `backup_dir` 에 백업 → 단계별 마이그레이션 → 무결성 검사.
/// 백업에 실패하면 마이그레이션하지 않는다.
pub fn open(path: &Path, backup_dir: &Path) -> Result<Connection, OpenError> {
    let conn = Connection::open(path).map_err(failed)?;
    quick_check(&conn)?;

    let stored = stored_version(&conn).map_err(failed)?;
    if stored > SCHEMA_VERSION {
        return Err(OpenError::TooNew { found: stored, supported: SCHEMA_VERSION });
    }

    conn.pragma_update(None, "journal_mode", "WAL").map_err(failed)?;
    conn.pragma_update(None, "foreign_keys", "ON").map_err(failed)?;
    init_schema(&conn).map_err(failed)?;

    let v = schema_version(&conn).map_err(failed)?;
    if v < SCHEMA_VERSION {
        std::fs::create_dir_all(backup_dir)
            .map_err(|e| failed(format!("백업 폴더를 만들 수 없습니다({}): {e}", backup_dir.display())))?;
        let backup = migration_backup_path(path, backup_dir, v);
        backup_db(&conn, &backup).map_err(failed)?;
        log::info!("schema v{v} → v{SCHEMA_VERSION}, 백업: {}", backup.display());
        migrate(&conn).map_err(|e| {
            failed(format!("마이그레이션 실패(변경 없음, 백업: {}): {e}", backup.display()))
        })?;
        quick_check(&conn)?;
    }
    Ok(conn)
}

/// `PRAGMA quick_check`. SQLite 파일이 아니면 첫 읽기에서 실패하므로 그것도 손상으로 본다.
fn quick_check(conn: &Connection) -> Result<(), OpenError> {
    let res: Result<String, _> = conn.query_row("PRAGMA quick_check", [], |r| r.get(0));
    match res {
        Ok(s) if s == "ok" => Ok(()),
        Ok(s) => Err(OpenError::Corrupt { detail: s }),
        Err(e) => Err(OpenError::Corrupt { detail: e.to_string() }),
    }
}

/// 아무것도 쓰지 않고 저장된 버전만 읽는다. meta 테이블이 없으면 0(새 DB 또는 아주 초기 DB).
fn stored_version(conn: &Connection) -> rusqlite::Result<i64> {
    let has_meta: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
        [],
        |r| r.get(0),
    )?;
    if has_meta == 0 {
        return Ok(0);
    }
    schema_version(conn)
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

/// `backups/schedule.v2-backup-20261220-110200.db`
fn migration_backup_path(path: &Path, backup_dir: &Path, from_version: i64) -> PathBuf {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("schedule");
    let ts = chrono::Local::now().format("%Y%m%d-%H%M%S");
    backup_dir.join(format!("{stem}.v{from_version}-backup-{ts}.db"))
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
/// 버전 0(schema_version 이 없던 아주 초기 DB)은 v1 과 같은 30분 데이터로 본다.
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let v = schema_version(conn)?;
    for m in MIGRATIONS.iter().filter(|m| m.to > v) {
        let tx = conn.unchecked_transaction()?;
        (m.run)(&tx)?;
        tx.execute(
            "INSERT INTO meta(key, value) VALUES ('schema_version', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![m.to.to_string()],
        )?;
        tx.commit()?;
        log::info!("마이그레이션 완료: v{} ({})", m.to, m.name);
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

/// 기본 카테고리(이름, 색). 색은 프론트 팔레트(src/lib/palette.ts)와 같은 값.
pub const DEFAULT_CATEGORIES: &[(&str, &str)] = &[
    ("업무", "#7c9cf5"),
    ("공부", "#b79cf5"),
    ("운동", "#4fd1b0"),
    ("생활", "#f2cc5b"),
    ("휴식", "#f08cc8"),
];

/// v4 -> v5 (그리고 새 DB): 카테고리가 하나도 없으면 기본 카테고리를 넣는다.
/// 활동에는 아무것도 배정하지 않으므로 기존 화면 색은 그대로다.
pub fn seed_default_categories(conn: &Connection) -> rusqlite::Result<()> {
    let n: i64 = conn.query_row("SELECT COUNT(*) FROM categories", [], |r| r.get(0))?;
    if n > 0 {
        return Ok(());
    }
    for (i, (name, color)) in DEFAULT_CATEGORIES.iter().enumerate() {
        conn.execute(
            "INSERT INTO categories(id, name, color, sort) VALUES (?1, ?2, ?3, ?4)",
            params![uuid::Uuid::new_v4().to_string(), name, color, i as i64],
        )?;
    }
    Ok(())
}

/// v3 -> v4: 15분 블록을 5분 블록으로. 시각·길이는 그대로이고 인덱스만 세 배.
/// 소프트 삭제된 행과 통계 캐시도 같은 규칙으로 바꾼다(v1 -> v2 와 같은 방식).
fn migrate_15min_to_5min(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE events SET start_block = start_block * 3, span = span * 3",
        [],
    )?;
    conn.execute("UPDATE cell_stats SET block = block * 3", [])?;
    conn.execute(
        "UPDATE duration_stats SET block = block * 3, span = span * 3",
        [],
    )?;
    Ok(())
}

/// v2 -> v3: events.important 가 없으면 추가한다(예전 앱은 시작할 때마다 ALTER 를 시도했다).
/// v5 -> v6: 구글 캘린더 보낸 기록 표. init_schema 가 이미 만들므로 확인만 한다
/// (일정 데이터는 건드리지 않는다).
pub fn ensure_gcal_map(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS gcal_map (
            event_id TEXT PRIMARY KEY, gcal_id TEXT NOT NULL,
            sig TEXT NOT NULL, synced_at INTEGER NOT NULL)",
    )
}

fn ensure_important_column(conn: &Connection) -> rusqlite::Result<()> {
    if !has_column(conn, "events", "important")? {
        conn.execute(
            "ALTER TABLE events ADD COLUMN important INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    Ok(())
}

fn has_column(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = stmt.query_map([], |r| r.get::<_, String>(1))?;
    for n in names {
        if n? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

// ── 자동 백업 ─────────────────────────────────────────────────────────

/// 최근 일일 백업 보관 개수.
pub const KEEP_DAILY: usize = 14;
/// 그보다 오래된 백업은 달마다 하나씩, 이 개월 수만큼 보관한다.
pub const KEEP_MONTHLY: usize = 12;

fn daily_name(day: chrono::NaiveDate) -> String {
    format!("schedule-{}.db", day.format("%Y%m%d"))
}

/// `schedule-YYYYMMDD.db` 이면 날짜 부분을 돌려준다.
fn parse_daily(name: &str) -> Option<&str> {
    let d = name.strip_prefix("schedule-")?.strip_suffix(".db")?;
    (d.len() == 8 && d.bytes().all(|b| b.is_ascii_digit())).then_some(d)
}

/// 오늘 일일 백업이 없으면 만들고 오래된 일일 백업을 정리한다.
/// 일정이 하나도 없으면 만들지 않는다. 만든 경우 그 경로를 돌려준다.
/// 마이그레이션 백업(`*.vN-backup-*.db`)은 정리 대상이 아니다.
pub fn daily_backup(
    conn: &Connection,
    dir: &Path,
    today: chrono::NaiveDate,
) -> Result<Option<PathBuf>, String> {
    let n: i64 = conn
        .query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Ok(None);
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let dest = dir.join(daily_name(today));
    if dest.exists() {
        return Ok(None);
    }
    backup_db(conn, &dest)?;
    prune_daily_backups(dir)?;
    Ok(Some(dest))
}

/// 최근 KEEP_DAILY 개는 남기고, 그보다 오래된 것은 달마다 가장 최근 하나씩
/// KEEP_MONTHLY 개월까지 남긴다. 지운 파일 이름을 돌려준다.
pub fn prune_daily_backups(dir: &Path) -> Result<Vec<String>, String> {
    let mut days: Vec<String> = std::fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .filter(|n| parse_daily(n).is_some())
        .collect();
    days.sort_by(|a, b| b.cmp(a)); // 최신 먼저 (YYYYMMDD 는 문자열 순서 = 날짜 순서)

    let mut months_kept: Vec<String> = Vec::new();
    let mut removed = Vec::new();
    for (i, name) in days.iter().enumerate() {
        if i < KEEP_DAILY {
            continue;
        }
        let month = parse_daily(name).unwrap()[..6].to_string();
        if !months_kept.contains(&month) && months_kept.len() < KEEP_MONTHLY {
            months_kept.push(month);
            continue;
        }
        std::fs::remove_file(dir.join(name)).map_err(|e| e.to_string())?;
        removed.push(name.clone());
    }
    Ok(removed)
}

// ── 복원 ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct BackupInfo {
    pub name: String,
    /// "daily" | "migration" | "manual" | "before_restore" | "before_import"
    pub kind: &'static str,
    pub size: u64,
    /// 수정 시각(epoch ms)
    pub modified: i64,
}

fn backup_kind(name: &str) -> Option<&'static str> {
    if parse_daily(name).is_some() {
        Some("daily")
    } else if name.ends_with(".db") && name.starts_with("schedule.manual-backup-") {
        Some("manual")
    } else if name.ends_with(".db") && name.starts_with("schedule.before-restore-backup-") {
        Some("before_restore")
    } else if name.ends_with(".db") && name.starts_with("schedule.before-import-backup-") {
        Some("before_import")
    } else if name.ends_with(".db") && name.contains("-backup-") {
        Some("migration")
    } else {
        None
    }
}

/// 여러 폴더에서 백업 파일을 모아 최신순으로 돌려준다.
/// (예전 버전은 마이그레이션 백업을 DB 옆에 두었으므로 그 폴더도 함께 본다.)
pub fn list_backups(dirs: &[&Path]) -> Vec<BackupInfo> {
    let mut out = Vec::new();
    for dir in dirs {
        let Ok(rd) = std::fs::read_dir(dir) else { continue };
        for e in rd.filter_map(|e| e.ok()) {
            let Some(name) = e.file_name().to_str().map(str::to_owned) else { continue };
            let Some(kind) = backup_kind(&name) else { continue };
            let Ok(meta) = e.metadata() else { continue };
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            out.push(BackupInfo { name, kind, size: meta.len(), modified });
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then(b.name.cmp(&a.name)));
    out
}

/// 이름으로 백업 파일을 찾는다. 경로 구분자가 든 이름은 받지 않는다.
pub fn find_backup(dirs: &[&Path], name: &str) -> Option<PathBuf> {
    if name.contains('/') || name.contains('\\') || backup_kind(name).is_none() {
        return None;
    }
    dirs.iter().map(|d| d.join(name)).find(|p| p.is_file())
}

/// 백업이 이 앱이 열 수 있는 정상 DB인지 확인한다(읽기 전용으로 열어 검사).
pub fn verify_backup(path: &Path) -> Result<(), String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    quick_check(&conn).map_err(|e| e.to_string())?;
    let v = stored_version(&conn).map_err(|e| e.to_string())?;
    if v > SCHEMA_VERSION {
        return Err(format!("더 새로운 버전(v{v})의 백업입니다"));
    }
    conn.query_row("SELECT COUNT(*) FROM events", [], |r| r.get::<_, i64>(0))
        .map_err(|e| format!("일정 테이블이 없습니다: {e}"))?;
    Ok(())
}

/// 백업으로 DB를 되돌린다. DB 연결이 하나도 열려 있지 않을 때만 불러야 한다.
/// 지금 파일은 지우지 않고 `schedule.broken-<ts>.db`(+ -wal, -shm)로 옮겨 둔다.
/// 옮겨 둔 경로를 돌려준다(원래 DB가 없었으면 None).
pub fn restore_backup(db_path: &Path, backup: &Path) -> Result<Option<PathBuf>, String> {
    verify_backup(backup)?;
    let ts = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let stem = db_path.file_stem().and_then(|s| s.to_str()).unwrap_or("schedule");
    let aside = db_path.with_file_name(format!("{stem}.broken-{ts}.db"));
    let moved = if db_path.exists() {
        if aside.exists() {
            return Err(format!("이미 같은 이름의 파일이 있습니다: {}", aside.display()));
        }
        std::fs::rename(db_path, &aside).map_err(|e| format!("현재 DB를 옮기지 못했습니다: {e}"))?;
        Some(aside.clone())
    } else {
        None
    };
    // WAL/SHM 은 옛 DB 의 것이므로 새 파일 옆에 남기면 안 된다.
    for suffix in ["-wal", "-shm"] {
        let side = PathBuf::from(format!("{}{suffix}", db_path.display()));
        if side.exists() {
            let to = PathBuf::from(format!("{}{suffix}", aside.display()));
            std::fs::rename(&side, &to).map_err(|e| format!("{suffix} 파일을 옮기지 못했습니다: {e}"))?;
        }
    }
    if let Err(e) = std::fs::copy(backup, db_path) {
        // 복사에 실패하면 원래 파일을 되돌려 놓는다.
        if let Some(a) = &moved {
            let _ = std::fs::rename(a, db_path);
        }
        return Err(format!("백업을 복사하지 못했습니다: {e}"));
    }
    Ok(moved)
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
            start_block INTEGER NOT NULL,        -- 0..287 (5분 블록, time.rs)
            span        INTEGER NOT NULL,        -- 5분 블록 수
            activity_id TEXT    NOT NULL REFERENCES activities(id),
            label       TEXT    NOT NULL,
            tags        TEXT    NOT NULL DEFAULT '[]',
            source      TEXT    NOT NULL,        -- autocomplete | manual | llm
            updated_at  INTEGER NOT NULL,        -- epoch ms (LWW 대비)
            deleted     INTEGER NOT NULL DEFAULT 0,
            important   INTEGER NOT NULL DEFAULT 0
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

        -- 구글 캘린더로 보낸 기록(gcal.rs). 일정 하나 ↔ 구글 일정 하나.
        CREATE TABLE IF NOT EXISTS gcal_map (
            event_id  TEXT PRIMARY KEY,
            gcal_id   TEXT NOT NULL,
            sig       TEXT NOT NULL,          -- 보낸 내용 요약(바뀌면 다시 보냄)
            synced_at INTEGER NOT NULL
        );

        -- 카테고리: 활동(activities.category)에 붙여 같은 색으로 묶는다
        CREATE TABLE IF NOT EXISTS categories (
            id    TEXT PRIMARY KEY,
            name  TEXT NOT NULL,
            color TEXT NOT NULL,
            sort  INTEGER NOT NULL DEFAULT 0
        );

        -- 날짜별 메모 (date 기준, 이벤트와 독립)
        CREATE TABLE IF NOT EXISTS day_notes (
            date       TEXT PRIMARY KEY,   -- YYYY-MM-DD
            text       TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL DEFAULT 0
        );
        "#,
    )?;

    // 새 DB면 events 가 비어 있으므로 곧바로 최신 버전으로 표시한다.
    // 기존 DB는 이미 schema_version 이 있어 그대로 남고, open() 이 마이그레이션한다.
    // (schema_version 이 없는 아주 초기 DB는 1 로 표시해 30분 → 15분 변환부터 밟는다.)
    let has_events: i64 = conn.query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0))?;
    let initial = if has_events == 0 { SCHEMA_VERSION } else { 1 };
    let inserted = conn.execute(
        "INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', ?1)",
        params![initial.to_string()],
    )?;
    // 막 만든 DB는 마이그레이션을 밟지 않으므로 기본 카테고리를 여기서 넣는다.
    if inserted == 1 && initial == SCHEMA_VERSION {
        seed_default_categories(conn)?;
    }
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
#[cfg(test)]
pub fn resolve_activity(conn: &Connection, label: &str) -> rusqlite::Result<String> {
    resolve_activity_created(conn, label).map(|(id, _)| id)
}

/// `resolve_activity` 와 같고, 이번에 새로 만든 활동이면 `true` 를 함께 돌려준다
/// (처음 보는 제목만 LLM 카테고리 자동 지정 대상으로 삼기 위해).
pub fn resolve_activity_created(conn: &Connection, label: &str) -> rusqlite::Result<(String, bool)> {
    let key = norm_key(label);
    if let Ok(id) = conn.query_row(
        "SELECT id FROM activities WHERE norm_key = ?1",
        params![key],
        |row| row.get::<_, String>(0),
    ) {
        return Ok((id, false));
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
    Ok((id, true))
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
        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
        // v1(30분) → v2(×2) → v4(×3): 인덱스 ×6, 시각·길이는 그대로
        assert_eq!(blocks_of(&conn, "a"), (108, 18), "09:00 = 5분 블록 108, 90분 = 18칸");
        assert_eq!(blocks_of(&conn, "b"), (0, 6));
        assert_eq!(blocks_of(&conn, "c"), (282, 6));
        assert_eq!(blocks_of(&conn, "d"), (120, 12));
        // 변환 후에도 모든 일정이 하루(288칸) 안에 있다.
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
        assert_eq!(blocks_of(&conn, "a"), (108, 18));
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 4, "행 수가 그대로여야 함");
    }

    fn tmp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sa-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .filter_map(|e| e.file_name().to_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        v.sort();
        v
    }

    #[test]
    fn migrations_are_ordered_and_end_at_schema_version() {
        let tos: Vec<i64> = MIGRATIONS.iter().map(|m| m.to).collect();
        assert!(tos.windows(2).all(|w| w[1] == w[0] + 1), "연속된 버전이어야 함: {tos:?}");
        assert_eq!(*tos.last().unwrap(), SCHEMA_VERSION);
    }

    #[test]
    fn open_backs_up_before_migrating_and_runs_once() {
        let dir = tmp_dir("mig");
        let path = dir.join("schedule.db");
        let bdir = dir.join("backups");
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "journal_mode", "WAL").unwrap();
            v1_db(&conn);
            insert_raw(&conn, "a", "2026-06-22", 0, 18, 3, 0);
        }

        let conn = open(&path, &bdir).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
        assert_eq!(blocks_of(&conn, "a"), (108, 18));

        // 백업 파일은 backups/ 에 하나, 내용은 변환 전(v1, 30분) 그대로.
        let backups = names_in(&bdir);
        assert_eq!(backups.len(), 1, "백업이 정확히 하나 있어야 함: {backups:?}");
        assert!(backups[0].starts_with("schedule.v1-backup-"), "{backups:?}");
        let bconn = Connection::open(bdir.join(&backups[0])).unwrap();
        assert_eq!(schema_version(&bconn).unwrap(), 1);
        assert_eq!(blocks_of(&bconn, "a"), (18, 3));
        drop(bconn);
        drop(conn);

        // 다시 열면 마이그레이션도 백업도 일어나지 않는다.
        let conn = open(&path, &bdir).unwrap();
        assert_eq!(blocks_of(&conn, "a"), (108, 18));
        assert_eq!(names_in(&bdir).len(), 1);
        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// important 컬럼이 생기기 전의 v2 DB도 v3 으로 올라가고 기존 행은 0 이 된다.
    #[test]
    fn v2_without_important_column_gets_it() {
        let dir = tmp_dir("v2");
        let path = dir.join("schedule.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
                 INSERT INTO meta VALUES ('schema_version', '2');
                 CREATE TABLE activities(id TEXT PRIMARY KEY, norm_key TEXT NOT NULL UNIQUE,
                    canonical TEXT NOT NULL, color TEXT, category TEXT);
                 CREATE TABLE events(id TEXT PRIMARY KEY, date TEXT NOT NULL, weekday INTEGER NOT NULL,
                    start_block INTEGER NOT NULL, span INTEGER NOT NULL, activity_id TEXT NOT NULL,
                    label TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL,
                    updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
                 INSERT INTO activities VALUES ('x', '운동', '운동', NULL, NULL);
                 INSERT INTO events VALUES ('e', '2026-06-22', 0, 36, 4, 'x', '운동', '[]', 'manual', 0, 0);",
            )
            .unwrap();
        }
        let conn = open(&path, &dir.join("backups")).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
        let (start, imp): (i64, i64) = conn
            .query_row("SELECT start_block, important FROM events WHERE id = 'e'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!((start, imp), (108, 0), "15분 블록 36 → 5분 블록 108, important 는 0");
        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 앱을 예전 버전으로 되돌린 경우: 열지 않고, 파일도 바꾸지 않는다.
    #[test]
    fn newer_db_is_refused_and_left_untouched() {
        let dir = tmp_dir("new");
        let path = dir.join("schedule.db");
        {
            let conn = Connection::open(&path).unwrap();
            init_schema(&conn).unwrap();
            insert_raw(&conn, "a", "2026-06-22", 0, 36, 4, 0);
            conn.execute("UPDATE meta SET value = '99' WHERE key = 'schema_version'", [])
                .unwrap();
        }
        let before = std::fs::read(&path).unwrap();
        let err = open(&path, &dir.join("backups")).unwrap_err();
        assert_eq!(err, OpenError::TooNew { found: 99, supported: SCHEMA_VERSION });
        assert_eq!(std::fs::read(&path).unwrap(), before, "DB 파일이 바뀌면 안 됨");
        assert!(!dir.join("backups").exists(), "백업도 만들지 않음");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn non_sqlite_file_is_reported_corrupt() {
        let dir = tmp_dir("bad");
        let path = dir.join("schedule.db");
        std::fs::write(&path, vec![0x42u8; 8192]).unwrap();
        let err = open(&path, &dir.join("backups")).unwrap_err();
        assert!(matches!(err, OpenError::Corrupt { .. }), "{err:?}");
        assert_eq!(std::fs::read(&path).unwrap(), vec![0x42u8; 8192]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn daily_backup_once_per_day_and_skips_empty_db() {
        let dir = tmp_dir("daily");
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let day = chrono::NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
        assert_eq!(daily_backup(&conn, &dir, day).unwrap(), None, "빈 DB는 백업 안 함");

        insert_raw(&conn, "a", "2026-12-21", 0, 36, 4, 0);
        let made = daily_backup(&conn, &dir, day).unwrap().expect("첫 백업");
        assert!(made.ends_with("schedule-20261220.db"));
        assert_eq!(daily_backup(&conn, &dir, day).unwrap(), None, "같은 날 두 번은 안 함");

        let b = Connection::open(&made).unwrap();
        assert_eq!(blocks_of(&b, "a"), (36, 4));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn prune_keeps_recent_days_and_one_per_month() {
        let dir = tmp_dir("prune");
        // 2026-12-20 부터 거꾸로 100일치 + 마이그레이션 백업 + 상관없는 파일
        let end = chrono::NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
        for i in 0..100 {
            let d = end - chrono::Duration::days(i);
            std::fs::write(dir.join(daily_name(d)), b"x").unwrap();
        }
        std::fs::write(dir.join("schedule.v1-backup-20261220-110603.db"), b"x").unwrap();
        std::fs::write(dir.join("notes.txt"), b"x").unwrap();

        prune_daily_backups(&dir).unwrap();
        let left = names_in(&dir);
        let daily: Vec<&String> = left.iter().filter(|n| parse_daily(n).is_some()).collect();
        // 최근 14일(12/07~12/20) + 그 이전 달마다 최신 1개: 12/06, 11/30, 10/31, 09/30(남은 마지막 달)
        assert_eq!(daily.len(), KEEP_DAILY + 4, "{daily:?}");
        assert!(left.contains(&"schedule-20261207.db".to_string()));
        assert!(left.contains(&"schedule-20261206.db".to_string()));
        assert!(!left.contains(&"schedule-20261205.db".to_string()));
        assert!(left.contains(&"schedule-20261130.db".to_string()));
        assert!(left.contains(&"schedule-20261031.db".to_string()));
        assert!(left.contains(&"schedule-20260930.db".to_string()));
        assert!(left.contains(&"schedule.v1-backup-20261220-110603.db".to_string()), "마이그레이션 백업은 지우지 않음");
        assert!(left.contains(&"notes.txt".to_string()));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn restore_moves_current_db_aside_and_copies_backup() {
        let dir = tmp_dir("restore");
        let path = dir.join("schedule.db");
        let bdir = dir.join("backups");
        // 백업: 정상 DB
        {
            let conn = open(&path, &bdir).unwrap();
            insert_raw(&conn, "a", "2026-12-21", 0, 36, 4, 0);
            daily_backup(&conn, &bdir, chrono::NaiveDate::from_ymd_opt(2026, 12, 20).unwrap()).unwrap();
        }
        // 현재 DB 가 깨졌다고 치자 (WAL 찌꺼기 포함)
        std::fs::write(&path, b"broken").unwrap();
        std::fs::write(dir.join("schedule.db-wal"), b"stale").unwrap();
        assert!(matches!(open(&path, &bdir), Err(OpenError::Corrupt { .. })));

        let dirs = [bdir.as_path(), dir.as_path()];
        let list = list_backups(&dirs);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].kind, "daily");
        let backup = find_backup(&dirs, &list[0].name).unwrap();

        let aside = restore_backup(&path, &backup).unwrap().expect("옮겨 둔 파일");
        assert_eq!(std::fs::read(&aside).unwrap(), b"broken", "깨진 파일은 지우지 않고 보관");
        assert!(!dir.join("schedule.db-wal").exists(), "옛 WAL 은 새 DB 옆에 남지 않음");
        let conn = open(&path, &bdir).unwrap();
        assert_eq!(blocks_of(&conn, "a"), (36, 4));
        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn restore_rejects_bad_backup_and_keeps_db() {
        let dir = tmp_dir("restore-bad");
        let path = dir.join("schedule.db");
        std::fs::write(&path, b"current").unwrap();
        let bad = dir.join("schedule-20261220.db");
        std::fs::write(&bad, b"not a db at all, not a db at all, not a db").unwrap();
        assert!(restore_backup(&path, &bad).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"current");
        assert_eq!(names_in(&dir).len(), 2, "다른 파일이 생기지 않음");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn find_backup_only_accepts_plain_backup_names() {
        let dir = tmp_dir("find");
        std::fs::write(dir.join("schedule-20261220.db"), b"x").unwrap();
        std::fs::write(dir.join("schedule.db"), b"x").unwrap();
        let dirs = [dir.as_path()];
        assert!(find_backup(&dirs, "schedule-20261220.db").is_some());
        assert!(find_backup(&dirs, "schedule.db").is_none(), "현재 DB는 백업이 아님");
        assert!(find_backup(&dirs, "../schedule-20261220.db").is_none());
        assert!(find_backup(&dirs, "schedule-20261221.db").is_none(), "없는 파일");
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

    #[test]
    fn v4_gets_default_categories_without_touching_activities() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        // v4 시절: categories 표가 비어 있고 활동은 카테고리가 없다.
        conn.execute("DELETE FROM categories", []).unwrap();
        let aid = resolve_activity(&conn, "팀 회의").unwrap();
        let before: (Option<String>, Option<String>) = conn
            .query_row("SELECT color, category FROM activities WHERE id = ?1", params![aid], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        conn.execute("UPDATE meta SET value = '4' WHERE key = 'schema_version'", []).unwrap();
        migrate(&conn).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), SCHEMA_VERSION);
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM categories", [], |r| r.get(0)).unwrap();
        assert_eq!(n, DEFAULT_CATEGORIES.len() as i64);
        let after: (Option<String>, Option<String>) = conn
            .query_row("SELECT color, category FROM activities WHERE id = ?1", params![aid], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(before, after, "활동 색·카테고리는 그대로");
    }
}
