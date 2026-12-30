//! 구글 캘린더 한 방향 연동 (늘 → 구글 계정의 "늘" 캘린더). 선택 기능, 기본 꺼짐.
//!
//! - 이 기능을 켜면 일정 제목·시각이 구글로 전송된다(앱의 유일한 외부 전송, 사용자가 켤 때만).
//! - 권한은 `calendar.app.created` 하나: 이 앱이 만든 캘린더와 그 안의 일정만 다룬다.
//!   사용자의 다른 캘린더는 읽지도 쓰지도 않는다.
//! - 로그인: OAuth 2.0 + PKCE, 리디렉션은 `http://127.0.0.1:<임의 포트>`(데스크톱 앱 방식).
//!   refresh token 과 클라이언트 보안 비밀은 macOS 키체인에 둔다(DB 에 넣지 않는다).
//! - 동기화는 상태 비교 방식이다: "보낼 범위의 일정"과 `gcal_map`(보낸 기록)을 비교해
//!   추가·수정·삭제를 계산한다. 그래서 실패해도 다음 실행에서 저절로 다시 맞춰진다.
//!   구글 쪽에서 고친 내용은 가져오지 않는다(한 방향).

use crate::commands::AppState;
use crate::models::GcalStatus;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Instant;
use tauri::{Manager, State};

pub const SCOPE: &str = "https://www.googleapis.com/auth/calendar.app.created";
const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const API: &str = "https://www.googleapis.com/calendar/v3";

pub const SETTINGS_KEY: &str = "gcal_settings";
const KEYRING_SERVICE: &str = "com.seungu.scheduleagent.gcal";
const KEY_SECRET: &str = "client_secret";
const KEY_REFRESH: &str = "refresh_token";

/// 로그인 창을 기다리는 최대 시간.
const LOGIN_TIMEOUT_SECS: u64 = 300;
/// 변경이 없어도 이 간격마다 한 번 맞춰 본다(실패했던 것 재시도).
const IDLE_SYNC_SECS: u64 = 600;

// ── 설정 ────────────────────────────────────────────────────────

/// meta 테이블의 `gcal_settings` (비밀 값은 키체인에).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct GcalSettings {
    #[serde(default)]
    pub client_id: String,
    /// 이 날짜(YYYY-MM-DD)부터의 일정만 보낸다. 비어 있으면 이번 주 월요일.
    #[serde(default)]
    pub sync_from: String,
    #[serde(default)]
    pub connected: bool,
    /// 구글에 만든 "늘" 캘린더 id.
    #[serde(default)]
    pub calendar_id: Option<String>,
    #[serde(default)]
    pub last_sync_at: Option<i64>,
    #[serde(default)]
    pub last_error: Option<String>,
    /// 로그인이 만료·취소돼 다시 로그인해야 보낼 수 있다(연결과 보낸 기록은 그대로).
    #[serde(default)]
    pub needs_reconnect: bool,
}

impl GcalSettings {
    /// 동기화 결과를 적는다. 인터넷이 끊긴 것 같은 다른 오류로는 '다시 연결 필요'가 풀리지 않는다.
    fn note_sync(&mut self, res: &Result<(), ApiErr>, now: i64) {
        match res {
            Ok(()) => {
                self.last_sync_at = Some(now);
                self.needs_reconnect = false;
            }
            Err(ApiErr::Auth(_)) => self.needs_reconnect = true,
            Err(_) => {}
        }
        self.last_error = res.as_ref().err().map(|e| e.to_string());
    }
}

pub fn load_settings(conn: &Connection) -> GcalSettings {
    let mut s: GcalSettings = conn
        .query_row("SELECT value FROM meta WHERE key = ?1", params![SETTINGS_KEY], |r| {
            r.get::<_, String>(0)
        })
        .ok()
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_default();
    if NaiveDate::parse_from_str(&s.sync_from, "%Y-%m-%d").is_err() {
        let today = Local::now().date_naive();
        let monday = today - Duration::days(today.weekday().num_days_from_monday() as i64);
        s.sync_from = monday.format("%Y-%m-%d").to_string();
    }
    s
}

pub fn save_settings(conn: &Connection, s: &GcalSettings) -> Result<(), String> {
    conn.execute(
        "INSERT INTO meta(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![SETTINGS_KEY, serde_json::to_string(s).map_err(|e| e.to_string())?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ── 키체인 ──────────────────────────────────────────────────────

fn secret_get(key: &str) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, key).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("키체인을 읽을 수 없습니다: {e}")),
    }
}

fn secret_set(key: &str, value: &str) -> Result<(), String> {
    keyring::Entry::new(KEYRING_SERVICE, key)
        .and_then(|e| e.set_password(value))
        .map_err(|e| format!("키체인에 저장할 수 없습니다: {e}"))
}

fn secret_delete(key: &str) -> Result<(), String> {
    match keyring::Entry::new(KEYRING_SERVICE, key).and_then(|e| e.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("키체인에서 지울 수 없습니다: {e}")),
    }
}

// ── OAuth (순수 함수) ────────────────────────────────────────────

/// RFC 3986 unreserved 이외는 %XX 로.
pub fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn dec(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'+' {
            out.push(b' ');
        } else if b == b'%' && i + 2 < bytes.len() {
            match std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                Some(v) => {
                    out.push(v);
                    i += 2;
                }
                None => out.push(b'%'),
            }
        } else {
            out.push(b);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// PKCE challenge = base64url(sha256(verifier)), 패딩 없음 (RFC 7636 S256).
pub fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// 64자 무작위 verifier (uuid v4 두 개, 허용 문자만).
fn pkce_verifier() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

pub fn auth_url(client_id: &str, redirect: &str, challenge: &str, state: &str) -> String {
    format!(
        "{AUTH_URL}?client_id={}&redirect_uri={}&response_type=code&scope={}\
         &code_challenge={}&code_challenge_method=S256&state={}\
         &access_type=offline&prompt=consent",
        enc(client_id),
        enc(redirect),
        enc(SCOPE),
        enc(challenge),
        enc(state)
    )
}

/// 브라우저가 보낸 리디렉션 요청의 첫 줄(`GET /?state=..&code=.. HTTP/1.1`)에서 code 를 꺼낸다.
/// - Ok(None): 이 요청은 로그인 결과가 아니다(예: /favicon.ico) — 계속 기다린다.
/// - Err: 사용자가 거절했거나 state 가 다르다.
pub fn parse_callback(request_line: &str, expected_state: &str) -> Result<Option<String>, String> {
    let target = request_line.split_whitespace().nth(1).unwrap_or("");
    let Some((_, query)) = target.split_once('?') else { return Ok(None) };
    let q: HashMap<String, String> = query
        .split('&')
        .filter_map(|kv| kv.split_once('='))
        .map(|(k, v)| (k.to_string(), dec(v)))
        .collect();
    if let Some(e) = q.get("error") {
        return Err(if e == "access_denied" {
            "구글 로그인에서 권한을 허락하지 않았습니다".into()
        } else {
            format!("구글 로그인 오류: {e}")
        });
    }
    let Some(code) = q.get("code") else { return Ok(None) };
    if q.get("state").map(String::as_str) != Some(expected_state) {
        return Err("로그인 응답이 이 요청과 맞지 않습니다(state 불일치)".into());
    }
    Ok(Some(code.clone()))
}

// ── 일정 → 구글 이벤트 (순수 함수) ───────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct SyncEvent {
    pub id: String,
    pub date: String,
    pub start_block: i64,
    pub span: i64,
    pub label: String,
    pub important: bool,
}

impl SyncEvent {
    /// 구글에 보낸 내용의 요약. 바뀌면 다시 보낸다.
    pub fn sig(&self) -> String {
        format!("{}|{}|{}|{}|{}", self.date, self.start_block, self.span, self.important as u8, self.label)
    }
}

/// 날짜 + 자정부터의 분 → 이 컴퓨터 시간대의 RFC 3339 (예: 2026-12-21T09:00:00+09:00).
pub fn local_rfc3339(date: NaiveDate, minutes: i64) -> String {
    let ndt = date.and_hms_opt(0, 0, 0).expect("자정") + Duration::minutes(minutes);
    match Local.from_local_datetime(&ndt).earliest() {
        Some(dt) => dt.to_rfc3339(),
        // 서머타임으로 없는 시각: 한 시간 뒤로 민다.
        None => Local
            .from_local_datetime(&(ndt + Duration::hours(1)))
            .earliest()
            .map(|d| d.to_rfc3339())
            .unwrap_or_else(|| format!("{}Z", ndt.format("%Y-%m-%dT%H:%M:%S"))),
    }
}

pub fn event_body(e: &SyncEvent) -> Result<Value, String> {
    let date = NaiveDate::parse_from_str(&e.date, "%Y-%m-%d").map_err(|x| x.to_string())?;
    let m = crate::time::BLOCK_MINUTES;
    let mut body = json!({
        "summary": e.label,
        "description": "늘(Neul)에서 보낸 일정입니다. 늘에서 고치면 여기도 바뀝니다.",
        "start": { "dateTime": local_rfc3339(date, e.start_block * m) },
        "end": { "dateTime": local_rfc3339(date, (e.start_block + e.span) * m) },
        // 휴대폰 알림이 갑자기 쏟아지지 않게 기본 알림은 끈다.
        "reminders": { "useDefault": false },
        "extendedProperties": { "private": { "neul_id": e.id } }
    });
    if e.important {
        body["colorId"] = json!("11"); // 토마토(빨강)
    }
    Ok(body)
}

#[derive(Debug, Clone, PartialEq)]
pub struct MapRow {
    pub event_id: String,
    pub gcal_id: String,
    pub sig: String,
}

#[derive(Debug, Default, PartialEq)]
pub struct Plan {
    pub inserts: Vec<SyncEvent>,
    pub updates: Vec<(SyncEvent, String)>,
    /// (event_id, gcal_id)
    pub deletes: Vec<(String, String)>,
}

impl Plan {
    pub fn len(&self) -> usize {
        self.inserts.len() + self.updates.len() + self.deletes.len()
    }
}

/// 보낼 일정과 보낸 기록을 비교한다.
pub fn plan(desired: &[SyncEvent], map: &[MapRow]) -> Plan {
    let by_id: HashMap<&str, &MapRow> = map.iter().map(|m| (m.event_id.as_str(), m)).collect();
    let mut p = Plan::default();
    for e in desired {
        match by_id.get(e.id.as_str()) {
            None => p.inserts.push(e.clone()),
            Some(m) if m.sig != e.sig() => p.updates.push((e.clone(), m.gcal_id.clone())),
            Some(_) => {}
        }
    }
    let wanted: std::collections::HashSet<&str> = desired.iter().map(|e| e.id.as_str()).collect();
    for m in map {
        if !wanted.contains(m.event_id.as_str()) {
            p.deletes.push((m.event_id.clone(), m.gcal_id.clone()));
        }
    }
    p
}

// ── DB ──────────────────────────────────────────────────────────

pub fn desired(conn: &Connection, from: &str) -> rusqlite::Result<Vec<SyncEvent>> {
    let mut st = conn.prepare(
        "SELECT id, date, start_block, span, label, important FROM events
         WHERE deleted = 0 AND date >= ?1 ORDER BY date, start_block",
    )?;
    let rows = st.query_map(params![from], |r| {
        Ok(SyncEvent {
            id: r.get(0)?,
            date: r.get(1)?,
            start_block: r.get(2)?,
            span: r.get(3)?,
            label: r.get(4)?,
            important: r.get(5)?,
        })
    })?;
    rows.collect()
}

pub fn mapping(conn: &Connection) -> rusqlite::Result<Vec<MapRow>> {
    let mut st = conn.prepare("SELECT event_id, gcal_id, sig FROM gcal_map")?;
    let rows = st.query_map([], |r| Ok(MapRow { event_id: r.get(0)?, gcal_id: r.get(1)?, sig: r.get(2)? }))?;
    rows.collect()
}

fn map_put(conn: &Connection, event_id: &str, gcal_id: &str, sig: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO gcal_map(event_id, gcal_id, sig, synced_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(event_id) DO UPDATE SET gcal_id = excluded.gcal_id, sig = excluded.sig,
            synced_at = excluded.synced_at",
        params![event_id, gcal_id, sig, Local::now().timestamp_millis()],
    )?;
    Ok(())
}

fn map_remove(conn: &Connection, event_id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM gcal_map WHERE event_id = ?1", params![event_id])?;
    Ok(())
}

// ── HTTP ────────────────────────────────────────────────────────

#[derive(Debug)]
enum ApiErr {
    /// 404/410: 구글 쪽에 없음.
    NotFound,
    /// 인증 문제: 다시 연결해야 한다.
    Auth(String),
    /// 이번 실행은 멈추고 다음에 다시(네트워크·한도·서버 오류 등).
    Stop(String),
}

/// DB 오류 등은 다음에 다시 해 볼 일로 다룬다.
impl From<String> for ApiErr {
    fn from(m: String) -> Self {
        ApiErr::Stop(m)
    }
}

impl std::fmt::Display for ApiErr {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ApiErr::NotFound => write!(f, "구글에서 찾을 수 없습니다"),
            ApiErr::Auth(m) | ApiErr::Stop(m) => write!(f, "{m}"),
        }
    }
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(30)).build()
}

fn api_err(e: ureq::Error) -> ApiErr {
    match e {
        ureq::Error::Status(404 | 410, _) => ApiErr::NotFound,
        ureq::Error::Status(401, _) => ApiErr::Auth("구글 인증이 만료됐습니다. 다시 연결해 주세요.".into()),
        ureq::Error::Status(code, r) => {
            let body = r.into_string().unwrap_or_default();
            let msg: String = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|v| v["error"]["message"].as_str().map(str::to_string))
                .unwrap_or(body)
                .chars()
                .take(200)
                .collect();
            ApiErr::Stop(format!("구글 API 오류 {code}: {msg}"))
        }
        ureq::Error::Transport(t) => ApiErr::Stop(format!("구글에 연결할 수 없습니다: {t}")),
    }
}

static TOKEN: Mutex<Option<(String, Instant)>> = Mutex::new(None);

fn clear_token_cache() {
    if let Ok(mut t) = TOKEN.lock() {
        *t = None;
    }
}

/// refresh token 으로 access token 을 받는다(만료 1분 전까지 캐시).
fn access_token(client_id: &str) -> Result<String, ApiErr> {
    if let Ok(t) = TOKEN.lock() {
        if let Some((tok, until)) = t.as_ref() {
            if Instant::now() < *until {
                return Ok(tok.clone());
            }
        }
    }
    let secret = secret_get(KEY_SECRET)
        .map_err(ApiErr::Stop)?
        .ok_or_else(|| ApiErr::Auth("클라이언트 보안 비밀이 없습니다. 설정에서 넣어 주세요.".into()))?;
    let refresh = secret_get(KEY_REFRESH)
        .map_err(ApiErr::Stop)?
        .ok_or_else(|| ApiErr::Auth("구글 계정이 연결돼 있지 않습니다.".into()))?;
    let resp = agent()
        .post(TOKEN_URL)
        .send_form(&[
            ("client_id", client_id),
            ("client_secret", &secret),
            ("refresh_token", &refresh),
            ("grant_type", "refresh_token"),
        ])
        .map_err(|e| match e {
            ureq::Error::Status(400 | 401, _) => {
                ApiErr::Auth("구글 연결이 만료되었거나 취소됐습니다. 다시 연결해 주세요.".into())
            }
            other => api_err(other),
        })?;
    let v: Value = resp.into_json().map_err(|e| ApiErr::Stop(e.to_string()))?;
    let tok = v["access_token"]
        .as_str()
        .ok_or_else(|| ApiErr::Stop("구글 응답에 access_token 이 없습니다".into()))?
        .to_string();
    let secs = v["expires_in"].as_u64().unwrap_or(3600).saturating_sub(60);
    if let Ok(mut t) = TOKEN.lock() {
        *t = Some((tok.clone(), Instant::now() + std::time::Duration::from_secs(secs)));
    }
    Ok(tok)
}

fn create_calendar(token: &str) -> Result<String, ApiErr> {
    let v: Value = agent()
        .post(&format!("{API}/calendars"))
        .set("Authorization", &format!("Bearer {token}"))
        .send_json(json!({
            "summary": "늘",
            "description": "늘(Neul) 앱이 만든 캘린더입니다. 늘에서 바꾼 일정이 여기에 반영됩니다."
        }))
        .map_err(api_err)?
        .into_json()
        .map_err(|e| ApiErr::Stop(e.to_string()))?;
    v["id"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| ApiErr::Stop("구글 응답에 캘린더 id 가 없습니다".into()))
}

fn insert_event(token: &str, cal: &str, e: &SyncEvent) -> Result<String, ApiErr> {
    let body = event_body(e).map_err(ApiErr::Stop)?;
    let v: Value = agent()
        .post(&format!("{API}/calendars/{}/events", enc(cal)))
        .set("Authorization", &format!("Bearer {token}"))
        .send_json(body)
        .map_err(api_err)?
        .into_json()
        .map_err(|e| ApiErr::Stop(e.to_string()))?;
    v["id"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| ApiErr::Stop("구글 응답에 일정 id 가 없습니다".into()))
}

fn update_event(token: &str, cal: &str, gid: &str, e: &SyncEvent) -> Result<(), ApiErr> {
    let body = event_body(e).map_err(ApiErr::Stop)?;
    agent()
        .put(&format!("{API}/calendars/{}/events/{}", enc(cal), enc(gid)))
        .set("Authorization", &format!("Bearer {token}"))
        .send_json(body)
        .map_err(api_err)?;
    Ok(())
}

fn delete_event(token: &str, cal: &str, gid: &str) -> Result<(), ApiErr> {
    agent()
        .delete(&format!("{API}/calendars/{}/events/{}", enc(cal), enc(gid)))
        .set("Authorization", &format!("Bearer {token}"))
        .call()
        .map_err(api_err)?;
    Ok(())
}

// ── 동기화 ──────────────────────────────────────────────────────

static SYNCING: AtomicBool = AtomicBool::new(false);

pub fn is_syncing() -> bool {
    SYNCING.load(Ordering::SeqCst)
}

fn with_db<T>(app: &tauri::AppHandle, f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
    let state = app.state::<AppState>();
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    f(&conn)
}

fn record(app: &tauri::AppHandle, res: &Result<(), ApiErr>) {
    let _ = with_db(app, |c| {
        let mut s = load_settings(c);
        s.note_sync(res, Local::now().timestamp_millis());
        save_settings(c, &s)
    });
}

/// 한 번 맞춘다. 연결돼 있지 않으면 아무것도 하지 않는다(네트워크도 쓰지 않음).
pub fn sync_once(app: &tauri::AppHandle) -> Result<(), String> {
    if SYNCING.swap(true, Ordering::SeqCst) {
        return Ok(()); // 이미 도는 중 — 끝나면 상태가 갱신된다
    }
    let res = sync_inner(app, true);
    SYNCING.store(false, Ordering::SeqCst);
    record(app, &res);
    res.map_err(|e| e.to_string())
}

fn sync_inner(app: &tauri::AppHandle, may_recreate: bool) -> Result<(), ApiErr> {
    let settings = with_db(app, |c| Ok(load_settings(c)))?;
    if !settings.connected || settings.client_id.is_empty() {
        return Ok(());
    }
    let token = access_token(&settings.client_id)?;

    let cal = match settings.calendar_id.clone() {
        Some(c) => c,
        None => {
            let id = create_calendar(&token)?;
            log::info!("구글 캘린더 '늘' 생성");
            with_db(app, |c| {
                let mut s = load_settings(c);
                s.calendar_id = Some(id.clone());
                save_settings(c, &s)?;
                c.execute("DELETE FROM gcal_map", []).map_err(|e| e.to_string())?;
                Ok(())
            })?;
            id
        }
    };

    let p = with_db(app, |c| {
        let d = desired(c, &settings.sync_from).map_err(|e| e.to_string())?;
        let m = mapping(c).map_err(|e| e.to_string())?;
        Ok(plan(&d, &m))
    })?;
    if p.len() > 0 {
        log::info!(
            "구글 캘린더 동기화: 추가 {} · 수정 {} · 삭제 {}",
            p.inserts.len(),
            p.updates.len(),
            p.deletes.len()
        );
    }

    // 캘린더 자체가 구글에서 지워졌으면 새로 만들고 처음부터 다시 보낸다.
    let calendar_gone = |app: &tauri::AppHandle| -> Result<(), String> {
        log::warn!("구글의 '늘' 캘린더를 찾을 수 없어 새로 만듭니다");
        with_db(app, |c| {
            let mut s = load_settings(c);
            s.calendar_id = None;
            save_settings(c, &s)?;
            c.execute("DELETE FROM gcal_map", []).map_err(|e| e.to_string())?;
            Ok(())
        })
    };

    for e in &p.inserts {
        match insert_event(&token, &cal, e) {
            Ok(gid) => with_db(app, |c| map_put(c, &e.id, &gid, &e.sig()).map_err(|x| x.to_string()))?,
            Err(ApiErr::NotFound) if may_recreate => {
                calendar_gone(app)?;
                return sync_inner(app, false);
            }
            Err(x) => return Err(x),
        }
    }
    for (e, gid) in &p.updates {
        match update_event(&token, &cal, gid, e) {
            Ok(()) => with_db(app, |c| map_put(c, &e.id, gid, &e.sig()).map_err(|x| x.to_string()))?,
            // 구글에서 그 일정만 지워졌으면 다시 넣는다.
            Err(ApiErr::NotFound) => match insert_event(&token, &cal, e) {
                Ok(new_gid) => {
                    with_db(app, |c| map_put(c, &e.id, &new_gid, &e.sig()).map_err(|x| x.to_string()))?
                }
                Err(ApiErr::NotFound) if may_recreate => {
                    calendar_gone(app)?;
                    return sync_inner(app, false);
                }
                Err(x) => return Err(x),
            },
            Err(x) => return Err(x),
        }
    }
    for (event_id, gid) in &p.deletes {
        match delete_event(&token, &cal, gid) {
            Ok(()) | Err(ApiErr::NotFound) => {
                with_db(app, |c| map_remove(c, event_id).map_err(|x| x.to_string()))?
            }
            Err(x) => return Err(x),
        }
    }
    Ok(())
}

// ── 백그라운드 작업 ──────────────────────────────────────────────

static POKE: OnceLock<mpsc::Sender<()>> = OnceLock::new();

/// 일정이 바뀌었음을 알린다(연결돼 있지 않으면 일꾼이 아무것도 하지 않는다).
pub fn poke() {
    if let Some(tx) = POKE.get() {
        let _ = tx.send(());
    }
}

/// 앱 시작 때 한 번. 알림이 오면 잠깐 모았다가, 없으면 IDLE_SYNC_SECS 마다 맞춘다.
pub fn start_worker(app: tauri::AppHandle) {
    let (tx, rx) = mpsc::channel::<()>();
    if POKE.set(tx).is_err() {
        return;
    }
    std::thread::spawn(move || loop {
        match rx.recv_timeout(std::time::Duration::from_secs(IDLE_SYNC_SECS)) {
            Ok(()) => {
                std::thread::sleep(std::time::Duration::from_millis(1500));
                while rx.try_recv().is_ok() {}
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if let Err(e) = sync_once(&app) {
            log::warn!("구글 캘린더 동기화 실패: {e}");
        }
    });
    poke(); // 시작할 때 한 번
}

// ── 로그인 ──────────────────────────────────────────────────────

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>늘</title>\
<body style=\"font-family:-apple-system,sans-serif;padding:48px;text-align:center\">\
<h2>구글 캘린더 연결이 끝났습니다</h2><p>이 창을 닫고 늘로 돌아가세요.</p></body>";
const FAIL_PAGE: &str = "<!doctype html><meta charset=utf-8><title>늘</title>\
<body style=\"font-family:-apple-system,sans-serif;padding:48px;text-align:center\">\
<h2>연결하지 못했습니다</h2><p>늘의 설정 화면에서 안내를 확인하세요.</p></body>";

fn respond(stream: &mut std::net::TcpStream, status: &str, body: &str) {
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
}

/// 브라우저 로그인 → code → 토큰. refresh token 을 키체인에 저장한다.
fn login(app: &tauri::AppHandle, client_id: &str) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let secret = secret_get(KEY_SECRET)?
        .ok_or("클라이언트 보안 비밀이 없습니다. 먼저 저장해 주세요.")?;
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let redirect = format!("http://127.0.0.1:{}", listener.local_addr().map_err(|e| e.to_string())?.port());
    let verifier = pkce_verifier();
    let state = uuid::Uuid::new_v4().simple().to_string();
    let url = auth_url(client_id, &redirect, &pkce_challenge(&verifier), &state);
    app.opener().open_url(url, None::<&str>).map_err(|e| format!("브라우저를 열 수 없습니다: {e}"))?;

    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + std::time::Duration::from_secs(LOGIN_TIMEOUT_SECS);
    let code = loop {
        if Instant::now() > deadline {
            return Err("구글 로그인을 기다리다 시간이 지났습니다. 다시 시도해 주세요.".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let line = req.lines().next().unwrap_or("");
                match parse_callback(line, &state) {
                    Ok(Some(code)) => {
                        respond(&mut stream, "200 OK", DONE_PAGE);
                        break code;
                    }
                    Ok(None) => respond(&mut stream, "404 Not Found", ""),
                    Err(e) => {
                        respond(&mut stream, "200 OK", FAIL_PAGE);
                        return Err(e);
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(std::time::Duration::from_millis(200));
            }
            Err(e) => return Err(e.to_string()),
        }
    };

    let resp = agent()
        .post(TOKEN_URL)
        .send_form(&[
            ("code", code.as_str()),
            ("client_id", client_id),
            ("client_secret", &secret),
            ("redirect_uri", &redirect),
            ("grant_type", "authorization_code"),
            ("code_verifier", &verifier),
        ])
        .map_err(|e| match e {
            ureq::Error::Status(c, r) => format!(
                "토큰 발급 실패({c}): {}",
                r.into_string().unwrap_or_default().chars().take(200).collect::<String>()
            ),
            other => format!("구글에 연결할 수 없습니다: {other}"),
        })?;
    let v: Value = resp.into_json().map_err(|e| e.to_string())?;
    let refresh = v["refresh_token"]
        .as_str()
        .ok_or("구글이 refresh token 을 주지 않았습니다. 구글 계정의 '서드파티 액세스'에서 늘을 지우고 다시 연결해 주세요.")?;
    secret_set(KEY_REFRESH, refresh)?;
    clear_token_cache();
    if let (Some(tok), Some(secs)) = (v["access_token"].as_str(), v["expires_in"].as_u64()) {
        if let Ok(mut t) = TOKEN.lock() {
            *t = Some((tok.to_string(), Instant::now() + std::time::Duration::from_secs(secs.saturating_sub(60))));
        }
    }
    Ok(())
}

// ── 커맨드 ──────────────────────────────────────────────────────

fn status(conn: &Connection) -> Result<GcalStatus, String> {
    let s = load_settings(conn);
    let pending = if s.connected {
        let d = desired(conn, &s.sync_from).map_err(|e| e.to_string())?;
        let m = mapping(conn).map_err(|e| e.to_string())?;
        plan(&d, &m).len()
    } else {
        0
    };
    Ok(GcalStatus {
        client_id: s.client_id,
        has_secret: secret_get(KEY_SECRET).ok().flatten().is_some(),
        connected: s.connected,
        sync_from: s.sync_from,
        calendar_ready: s.calendar_id.is_some(),
        last_sync_at: s.last_sync_at,
        last_error: s.last_error,
        needs_reconnect: s.connected && s.needs_reconnect,
        pending,
        syncing: SYNCING.load(Ordering::SeqCst),
    })
}

#[tauri::command]
pub fn gcal_status(state: State<AppState>) -> Result<GcalStatus, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    status(&conn)
}

/// 클라이언트 ID·보내기 시작 날짜 저장. 보안 비밀은 값이 있을 때만 키체인에 저장한다.
#[tauri::command]
pub fn gcal_save_settings(
    state: State<AppState>,
    client_id: String,
    client_secret: Option<String>,
    sync_from: String,
) -> Result<GcalStatus, String> {
    let client_id = client_id.trim().to_string();
    if !client_id.is_empty() && !client_id.ends_with(".apps.googleusercontent.com") {
        return Err("클라이언트 ID 는 ….apps.googleusercontent.com 으로 끝나야 합니다".into());
    }
    NaiveDate::parse_from_str(sync_from.trim(), "%Y-%m-%d").map_err(|_| "날짜 형식이 잘못됐습니다")?;
    if let Some(sec) = client_secret.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        secret_set(KEY_SECRET, sec)?;
        clear_token_cache();
    }
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let mut s = load_settings(&conn);
    if s.client_id != client_id {
        // 다른 클라이언트면 예전 연결은 쓸 수 없다.
        s.connected = false;
        clear_token_cache();
    }
    s.client_id = client_id;
    s.sync_from = sync_from.trim().to_string();
    save_settings(&conn, &s)?;
    drop(conn);
    poke();
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    status(&conn)
}

/// 브라우저에서 구글 로그인 → 연결 → 첫 동기화.
#[tauri::command]
pub async fn gcal_connect(app: tauri::AppHandle) -> Result<GcalStatus, String> {
    let client_id = with_db(&app, |c| Ok(load_settings(c).client_id))?;
    if client_id.is_empty() {
        return Err("클라이언트 ID 를 먼저 저장해 주세요".into());
    }
    let a = app.clone();
    tauri::async_runtime::spawn_blocking(move || login(&a, &client_id))
        .await
        .map_err(|e| e.to_string())??;
    with_db(&app, |c| {
        let mut s = load_settings(c);
        s.connected = true;
        s.needs_reconnect = false;
        s.last_error = None;
        save_settings(c, &s)
    })?;
    log::info!("구글 캘린더 연결됨");
    let a = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || sync_once(&a)).await;
    with_db(&app, status)
}

/// 지금 바로 맞춘다.
#[tauri::command]
pub async fn gcal_sync_now(app: tauri::AppHandle) -> Result<GcalStatus, String> {
    let a = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || sync_once(&a)).await;
    with_db(&app, status)
}

/// 연결 해제: 구글에 토큰 취소를 요청하고 키체인에서 지운다.
/// 구글의 "늘" 캘린더와 보낸 기록은 남겨 두어, 같은 계정으로 다시 연결하면 이어서 쓴다.
#[tauri::command]
pub async fn gcal_disconnect(app: tauri::AppHandle) -> Result<GcalStatus, String> {
    let refresh = secret_get(KEY_REFRESH).ok().flatten();
    if let Some(tok) = refresh {
        let _ = tauri::async_runtime::spawn_blocking(move || {
            agent().post(REVOKE_URL).send_form(&[("token", tok.as_str())])
        })
        .await;
    }
    secret_delete(KEY_REFRESH)?;
    clear_token_cache();
    with_db(&app, |c| {
        let mut s = load_settings(c);
        s.connected = false;
        s.needs_reconnect = false;
        s.last_error = None;
        save_settings(c, &s)
    })?;
    log::info!("구글 캘린더 연결 해제");
    with_db(&app, status)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::init_schema;

    fn ev(id: &str, date: &str, start: i64, span: i64, label: &str) -> SyncEvent {
        SyncEvent { id: id.into(), date: date.into(), start_block: start, span, label: label.into(), important: false }
    }

    #[test]
    fn pkce_matches_rfc7636_example() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let v = pkce_verifier();
        assert!(v.len() >= 43 && v.len() <= 128 && v.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[test]
    fn auth_url_asks_only_for_app_created_calendars() {
        let u = auth_url("abc.apps.googleusercontent.com", "http://127.0.0.1:5000", "CH", "ST");
        assert!(u.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"));
        assert!(u.contains("scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.app.created&"));
        assert!(u.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A5000&"));
        assert!(u.contains("code_challenge=CH&code_challenge_method=S256&state=ST"));
        assert!(u.contains("access_type=offline"));
    }

    #[test]
    fn callback_parsing() {
        assert_eq!(
            parse_callback("GET /?state=ST&code=4%2F0Ab-x&scope=a+b HTTP/1.1", "ST").unwrap(),
            Some("4/0Ab-x".into())
        );
        assert_eq!(parse_callback("GET /favicon.ico HTTP/1.1", "ST").unwrap(), None);
        assert!(parse_callback("GET /?state=OTHER&code=x HTTP/1.1", "ST").is_err());
        assert!(parse_callback("GET /?error=access_denied&state=ST HTTP/1.1", "ST")
            .unwrap_err()
            .contains("허락하지"));
    }

    #[test]
    fn event_body_uses_local_times_and_no_reminders() {
        let mut e = ev("e1", "2026-12-21", 108, 12, "보고서");
        let b = event_body(&e).unwrap();
        assert_eq!(b["summary"], "보고서");
        assert!(b["start"]["dateTime"].as_str().unwrap().starts_with("2026-12-21T09:00:00"));
        assert!(b["end"]["dateTime"].as_str().unwrap().starts_with("2026-12-21T10:00:00"));
        assert_eq!(b["reminders"]["useDefault"], false);
        assert_eq!(b["extendedProperties"]["private"]["neul_id"], "e1");
        assert!(b.get("colorId").is_none());
        // 자정에 끝나는 일정은 다음 날 00:00
        e.start_block = 276;
        e.important = true;
        let b = event_body(&e).unwrap();
        assert!(b["end"]["dateTime"].as_str().unwrap().starts_with("2026-12-22T00:00:00"));
        assert_eq!(b["colorId"], "11");
    }

    #[test]
    fn plan_inserts_updates_and_deletes() {
        let a = ev("a", "2026-12-21", 108, 12, "보고서");
        let b = ev("b", "2026-12-21", 156, 6, "운동");
        let mut b2 = b.clone();
        b2.span = 12;
        let map = vec![
            MapRow { event_id: "b".into(), gcal_id: "gb".into(), sig: b.sig() },
            MapRow { event_id: "c".into(), gcal_id: "gc".into(), sig: "x".into() },
        ];
        let p = plan(&[a.clone(), b2.clone()], &map);
        assert_eq!(p.inserts, vec![a.clone()]);
        assert_eq!(p.updates, vec![(b2, "gb".to_string())]);
        assert_eq!(p.deletes, vec![("c".to_string(), "gc".to_string())]);
        // 이미 맞으면 할 일 없음
        assert_eq!(plan(&[b.clone()], &map[..1]).len(), 0);
    }

    #[test]
    fn desired_respects_start_date_and_soft_delete() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let aid = crate::db::resolve_activity(&conn, "보고서").unwrap();
        for (id, date, del) in [("old", "2026-12-13", 0), ("now", "2026-12-21", 0), ("gone", "2026-12-22", 1)] {
            conn.execute(
                "INSERT INTO events(id,date,weekday,start_block,span,activity_id,label,tags,source,updated_at,important,deleted)
                 VALUES (?1,?2,0,108,12,?3,'보고서','[]','manual',0,0,?4)",
                params![id, date, aid, del],
            )
            .unwrap();
        }
        let d = desired(&conn, "2026-12-14").unwrap();
        assert_eq!(d.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), vec!["now"]);
        map_put(&conn, "gone", "g1", "s").unwrap();
        let p = plan(&d, &mapping(&conn).unwrap());
        assert_eq!(p.inserts.len(), 1);
        assert_eq!(p.deletes, vec![("gone".to_string(), "g1".to_string())]);
        map_remove(&conn, "gone").unwrap();
        assert!(mapping(&conn).unwrap().is_empty());
    }

    #[test]
    fn expired_login_asks_to_reconnect_until_a_sync_succeeds() {
        let mut s = GcalSettings { connected: true, calendar_id: Some("cal".into()), ..Default::default() };
        s.note_sync(&Err(ApiErr::Stop("인터넷 끊김".into())), 1);
        assert!(!s.needs_reconnect, "다른 오류에는 다시 연결을 권하지 않는다");
        s.note_sync(&Err(ApiErr::Auth("만료".into())), 2);
        assert!(s.needs_reconnect);
        assert_eq!(s.last_error.as_deref(), Some("만료"));
        // 만료된 채 인터넷까지 끊겨도 버튼이 사라지지 않는다
        s.note_sync(&Err(ApiErr::Stop("인터넷 끊김".into())), 3);
        assert!(s.needs_reconnect);
        assert_eq!((s.last_sync_at, s.connected, s.calendar_id.as_deref()), (None, true, Some("cal")));
        s.note_sync(&Ok(()), 4);
        assert!(!s.needs_reconnect);
        assert_eq!((s.last_sync_at, s.last_error), (Some(4), None));
        // 예전 버전이 저장한 설정도 읽힌다
        let old: GcalSettings = serde_json::from_str(r#"{"client_id":"a","connected":true}"#).unwrap();
        assert!(old.connected && !old.needs_reconnect);
    }

    #[test]
    fn settings_default_sync_from_is_this_monday() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let s = load_settings(&conn);
        assert!(!s.connected);
        let d = NaiveDate::parse_from_str(&s.sync_from, "%Y-%m-%d").unwrap();
        assert_eq!(d.weekday(), chrono::Weekday::Mon);
    }
}
