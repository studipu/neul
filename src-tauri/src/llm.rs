//! LLM 레이어 (설계문서 §2.2, §10) — 선택 기능.
//!
//! - 자동완성(Tab 고스트)은 engine.rs 의 패턴 엔진이 맡는다. 이 모듈은 쓰지 않는다.
//! - 자연어 문장을 5분 블록 일정 "후보"로 바꾸는 일만 한다. 저장은 사용자가
//!   확인한 뒤 commands.rs 의 llm_commit 이 다시 검증하고 나서 한다.
//! - Provider 는 Ollama(HTTP). 접속 주소는 loopback(localhost/127.0.0.1/::1)만
//!   허용해 외부 인터넷으로는 아무것도 보내지 않는다.
//! - LLM 출력은 JSON 스키마로 강제하고(Ollama `format`), 여기서 다시 검증한다.

use crate::time::{block_to_hhmm, hhmm_to_block, minutes_to_span, valid_range, BLOCK_MINUTES};
use chrono::{Datelike, Duration, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

// ── 설정 ────────────────────────────────────────────────────────

pub const DEFAULT_BASE_URL: &str = "http://127.0.0.1:11434";
pub const DEFAULT_MODEL: &str = "qwen3:4b";
pub const DEFAULT_TIMEOUT_SECS: u64 = 120;

/// LLM 설정 (meta 테이블의 `llm_settings` 에 JSON 으로 저장).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LlmSettings {
    /// 꺼져 있으면 LLM 을 전혀 호출하지 않는다.
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
    pub timeout_secs: u64,
    /// 처음 보는 제목의 일정이 생기면 LLM 이 카테고리를 골라 붙인다(classify.rs).
    /// 예전에 저장된 설정에는 이 필드가 없으므로 기본값(꺼짐)으로 읽는다.
    #[serde(default)]
    pub auto_category: bool,
}

impl Default for LlmSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: DEFAULT_BASE_URL.into(),
            model: DEFAULT_MODEL.into(),
            timeout_secs: DEFAULT_TIMEOUT_SECS,
            auto_category: false,
        }
    }
}

impl LlmSettings {
    /// 저장 전에 값 정리 + 검증.
    pub fn normalized(mut self) -> Result<Self, String> {
        self.base_url = self.base_url.trim().trim_end_matches('/').to_string();
        self.model = self.model.trim().to_string();
        if self.base_url.is_empty() {
            self.base_url = DEFAULT_BASE_URL.into();
        }
        ensure_loopback(&self.base_url)?;
        if self.model.is_empty() {
            return Err("모델 이름이 비어 있습니다".into());
        }
        self.timeout_secs = self.timeout_secs.clamp(5, 600);
        Ok(self)
    }
}

/// `http://<loopback>[:port][/...]` 만 허용한다. 외부 호스트·https·프록시 경유는 거부.
pub fn ensure_loopback(base_url: &str) -> Result<(), String> {
    let rest = base_url
        .strip_prefix("http://")
        .ok_or_else(|| format!("로컬 주소(http://localhost:포트)만 쓸 수 있습니다: {base_url}"))?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return Err(format!("주소에 사용자 정보를 넣을 수 없습니다: {base_url}"));
    }
    let host = if let Some(v6) = authority.strip_prefix('[') {
        v6.split(']').next().unwrap_or("")
    } else {
        authority.split(':').next().unwrap_or("")
    };
    let host = host.to_ascii_lowercase();
    if matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1") {
        Ok(())
    } else {
        Err(format!(
            "외부로 데이터를 보내지 않도록 로컬 주소만 허용합니다(localhost, 127.0.0.1, ::1): {base_url}"
        ))
    }
}

// ── 프롬프트 / 스키마 ──────────────────────────────────────────

/// 프롬프트에 넣을 기존 일정 한 건.
#[derive(Debug, Clone)]
pub struct Existing {
    pub date: String,
    pub start_block: i64,
    pub span: i64,
    pub label: String,
}

const WEEKDAYS_KO: [&str; 7] = ["월", "화", "수", "목", "금", "토", "일"];

fn weekday_ko(d: NaiveDate) -> &'static str {
    WEEKDAYS_KO[d.weekday().num_days_from_monday() as usize]
}

/// 모델이 따라야 하는 출력 스키마 (Ollama `format`).
pub fn output_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "events": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "date": { "type": "string", "description": "YYYY-MM-DD" },
                        "start": { "type": "string", "description": "HH:MM, 24시간제, 분은 5의 배수" },
                        "duration_minutes": { "type": "integer", "description": "5의 배수" },
                        "label": { "type": "string" }
                    },
                    "required": ["date", "start", "duration_minutes", "label"]
                }
            }
        },
        "required": ["events"]
    })
}

/// 시스템 프롬프트.
pub fn system_prompt() -> String {
    format!(
        "너는 한국어 일정 문장을 일정 목록 JSON으로 바꾸는 변환기다.\n\
         규칙:\n\
         - 출력은 {{\"events\":[{{\"date\":\"YYYY-MM-DD\",\"start\":\"HH:MM\",\"duration_minutes\":정수,\"label\":\"짧은 활동명\"}}]}} 형식의 JSON 하나뿐이다.\n\
         - 시각은 24시간제이고 분은 {BLOCK_MINUTES}의 배수다(예: 00, 05, 10, 15, … 55). 길이도 {BLOCK_MINUTES}분의 배수다.\n\
         - 날짜는 아래 '날짜 표'에서 고른다. '내일', '모레', '금요일' 같은 말은 날짜 표로 바꾼다.\n\
         - '오전'만 있으면 09:00, '오후'만 있으면 14:00, '저녁'은 19:00 무렵으로 잡는다.\n\
         - '점심 후', '회의 끝나고'처럼 다른 일정에 기대는 말은 '기존 일정'과 같은 문장 안의 앞 일정을 보고, 그 끝난 시각부터 시작한다. 점심 일정이 없으면 점심을 12:00~13:00으로 본다.\n\
         - 기존 일정과 겹치지 않게 잡는다. 자정을 넘기지 않는다.\n\
         - 길이가 없으면 60분으로 한다.\n\
         - label 은 문장에 나온 활동명을 짧게(예: \"보고서\", \"운동\") 쓴다.\n\
         - 문장에 일정이 없으면 {{\"events\":[]}} 를 낸다.\n\
         \n\
         시각 변환 예: '오전 9시'=09:00, '오후 3시'=15:00, '3시 반'=15:30(오후 맥락), '9시 15분'=09:15, '저녁 7시 반'=19:30, '밤 10시'=22:00.\n\
         길이 변환 예: '30분'=30, '45분'=45, '1시간'=60, '1시간 반'=90, '2시간'=120, '2시간 15분'=135.\n\
         '~ 후' 예: 기존 일정에 '12:00~13:00 점심'이 있으면 '점심 후'는 13:00 시작이다(끝 시각 = ~ 뒤의 시각)."
    )
}

/// 사용자 메시지: 날짜 표 + 기존 일정 + 요청.
pub fn user_prompt(text: &str, now: chrono::NaiveDateTime, existing: &[Existing]) -> String {
    let today = now.date();
    let mut s = String::new();
    s.push_str(&format!(
        "지금: {} ({}) {}\n\n날짜 표:\n",
        today.format("%Y-%m-%d"),
        weekday_ko(today),
        now.format("%H:%M")
    ));
    for i in 0..14 {
        let d = today + Duration::days(i);
        let rel = match i {
            0 => " 오늘",
            1 => " 내일",
            2 => " 모레",
            _ => "",
        };
        s.push_str(&format!("- {} ({}){rel}\n", d.format("%Y-%m-%d"), weekday_ko(d)));
    }
    s.push_str("\n기존 일정:\n");
    if existing.is_empty() {
        s.push_str("- 없음\n");
    }
    for e in existing {
        s.push_str(&format!(
            "- {} {}~{} {}\n",
            e.date,
            block_to_hhmm(e.start_block),
            block_to_hhmm(e.start_block + e.span),
            e.label
        ));
    }
    s.push_str(&format!("\n요청: {}\n", text.trim()));
    s
}

/// Ollama /api/chat 요청 본문. 결정적 출력을 위해 temperature 0,
/// 생각(thinking) 모드는 끈다(지원하지 않는 모델/버전은 이 필드를 무시).
pub fn chat_request(settings: &LlmSettings, system: &str, user: &str) -> Value {
    json!({
        "model": settings.model,
        "stream": false,
        "think": false,
        "format": output_schema(),
        "options": { "temperature": 0 },
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": user }
        ]
    })
}

// ── 응답 파서 / 검증 ───────────────────────────────────────────

/// 모델이 낸 일정 한 건(검증 전).
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct RawEvent {
    pub date: String,
    pub start: String,
    pub duration_minutes: i64,
    pub label: String,
}

#[derive(Debug, Deserialize)]
struct RawResponse {
    events: Vec<RawEvent>,
}

/// 모델 응답 본문(JSON 문자열)을 읽는다. 형식이 틀리면 Err — 이때는 아무것도
/// 저장하지 않고 오류만 보여 준다.
pub fn parse_response(content: &str) -> Result<Vec<RawEvent>, String> {
    let mut body = content.trim();
    // 스키마를 지정해도 일부 모델이 ```json 펜스를 두르는 경우가 있어 벗겨 준다.
    if let Some(inner) = body.strip_prefix("```") {
        let inner = inner.strip_prefix("json").unwrap_or(inner);
        body = inner.trim().strip_suffix("```").unwrap_or(inner).trim();
    }
    if body.is_empty() {
        return Err("LLM 응답이 비어 있습니다".into());
    }
    let parsed: RawResponse = serde_json::from_str(body)
        .map_err(|e| format!("LLM 응답 형식이 올바르지 않습니다: {e}"))?;
    if parsed.events.is_empty() {
        return Err("문장에서 일정을 찾지 못했습니다".into());
    }
    if parsed.events.len() > 50 {
        return Err(format!("일정이 너무 많습니다({}건). 문장을 나눠 주세요", parsed.events.len()));
    }
    Ok(parsed.events)
}

/// 검증을 거친 후보. `error` 가 있으면 저장할 수 없는 후보다.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LlmCandidate {
    pub date: String,
    pub weekday: Option<i64>,
    /// 모델이 낸 원래 값(오류 표시용)
    pub start: String,
    pub duration_minutes: i64,
    pub label: String,
    pub start_block: Option<i64>,
    pub span: Option<i64>,
    /// "HH:MM" 끝 시각
    pub end: Option<String>,
    pub error: Option<String>,
}

/// 허용 날짜 범위: 오늘 기준 30일 전 ~ 365일 뒤.
pub const PAST_DAYS: i64 = 30;
pub const FUTURE_DAYS: i64 = 365;

pub fn overlaps(a_start: i64, a_span: i64, b_start: i64, b_span: i64) -> bool {
    a_start < b_start + b_span && b_start < a_start + a_span
}

/// 한 건의 날짜·시각·길이·라벨 검증. 성공하면 (date, start_block, span).
pub fn check_fields(
    date: &str,
    start_block: i64,
    span: i64,
    label: &str,
    today: NaiveDate,
) -> Result<NaiveDate, String> {
    let d = NaiveDate::parse_from_str(date.trim(), "%Y-%m-%d")
        .map_err(|_| format!("날짜 형식이 YYYY-MM-DD 가 아닙니다: \"{date}\""))?;
    if d < today - Duration::days(PAST_DAYS) || d > today + Duration::days(FUTURE_DAYS) {
        return Err(format!(
            "날짜가 허용 범위({}일 전~{}일 뒤) 밖입니다: {date}",
            PAST_DAYS, FUTURE_DAYS
        ));
    }
    if !valid_range(start_block, span) {
        return Err("하루(00:00~24:00) 범위를 벗어납니다".into());
    }
    let label = label.trim();
    if label.is_empty() {
        return Err("활동 이름이 비어 있습니다".into());
    }
    if label.chars().count() > 60 {
        return Err("활동 이름이 너무 깁니다(60자 이하)".into());
    }
    Ok(d)
}

/// 모델 출력 전체를 검증한다. 기존 일정, 그리고 같은 응답 안의 앞선 후보와
/// 겹치면 오류로 표시한다(덮어쓰기 없음).
pub fn validate(raw: Vec<RawEvent>, existing: &[Existing], today: NaiveDate) -> Vec<LlmCandidate> {
    let mut accepted: Vec<(String, i64, i64, String)> = Vec::new();
    raw.into_iter()
        .map(|r| {
            let mut c = LlmCandidate {
                date: r.date.trim().to_string(),
                weekday: None,
                start: r.start.trim().to_string(),
                duration_minutes: r.duration_minutes,
                label: r.label.trim().to_string(),
                start_block: None,
                span: None,
                end: None,
                error: None,
            };
            let result = (|| -> Result<(i64, i64, NaiveDate), String> {
                let start_block = hhmm_to_block(&r.start)?;
                let span = minutes_to_span(r.duration_minutes)?;
                let d = check_fields(&r.date, start_block, span, &r.label, today)?;
                Ok((start_block, span, d))
            })();
            match result {
                Err(e) => c.error = Some(e),
                Ok((start_block, span, d)) => {
                    c.weekday = Some(d.weekday().num_days_from_monday() as i64);
                    c.start_block = Some(start_block);
                    c.span = Some(span);
                    c.end = Some(block_to_hhmm(start_block + span));
                    let date = d.format("%Y-%m-%d").to_string();
                    c.date = date.clone();
                    if let Some(e) = existing
                        .iter()
                        .find(|e| e.date == date && overlaps(start_block, span, e.start_block, e.span))
                    {
                        c.error = Some(format!(
                            "기존 일정과 겹칩니다: {}~{} {}",
                            block_to_hhmm(e.start_block),
                            block_to_hhmm(e.start_block + e.span),
                            e.label
                        ));
                    } else if let Some(a) = accepted
                        .iter()
                        .find(|a| a.0 == date && overlaps(start_block, span, a.1, a.2))
                    {
                        c.error = Some(format!(
                            "같은 요청의 다른 후보와 겹칩니다: {}~{} {}",
                            block_to_hhmm(a.1),
                            block_to_hhmm(a.1 + a.2),
                            a.3
                        ));
                    } else {
                        accepted.push((date, start_block, span, c.label.clone()));
                    }
                }
            }
            c
        })
        .collect()
}

// ── Ollama HTTP 클라이언트 ─────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct LlmStatus {
    pub enabled: bool,
    pub reachable: bool,
    pub model: String,
    pub model_installed: bool,
    pub models: Vec<String>,
    pub error: Option<String>,
    /// 이 컴퓨터에 Ollama 가 있는지(꺼져 있어도 true).
    pub installed: bool,
    /// 모델을 받는 중이면 진행 상황, 마지막에 실패했으면 그 이유.
    pub pulling: Option<crate::ollama::PullProgress>,
    pub pull_error: Option<String>,
}

fn agent(settings: &LlmSettings) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(3))
        .timeout(std::time::Duration::from_secs(settings.timeout_secs))
        .redirects(0) // 리다이렉트로 다른 호스트에 가지 않게
        .build()
}

/// ureq 오류를 사용자에게 보일 문구로.
pub(crate) fn describe_error(settings: &LlmSettings, err: ureq::Error) -> String {
    match err {
        ureq::Error::Status(code, resp) => {
            let body = resp.into_string().unwrap_or_default();
            let detail = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
                .unwrap_or(body);
            if code == 404 && detail.contains("not found") {
                format!(
                    "모델 '{}'이(가) 설치되어 있지 않습니다. 터미널에서 `ollama pull {}` 을 실행하세요.",
                    settings.model, settings.model
                )
            } else {
                format!("Ollama 오류(HTTP {code}): {detail}")
            }
        }
        ureq::Error::Transport(t) => {
            let msg = t.to_string();
            let lower = msg.to_lowercase();
            if lower.contains("timed out") || lower.contains("timeout") {
                format!(
                    "Ollama 응답 시간이 초과되었습니다({}초). 모델이 처음 올라오는 중이면 잠시 뒤 다시 시도하거나, 설정에서 시간 제한을 늘리세요.",
                    settings.timeout_secs
                )
            } else if t.kind() == ureq::ErrorKind::ConnectionFailed
                || lower.contains("connection refused")
            {
                format!(
                    "Ollama에 연결할 수 없습니다({}). Ollama가 실행 중인지 확인하세요(`ollama serve`).",
                    settings.base_url
                )
            } else {
                format!("Ollama 통신 오류: {msg}")
            }
        }
    }
}

/// GET /api/tags — 연결 여부와 설치된 모델 목록.
pub fn status(settings: &LlmSettings) -> LlmStatus {
    let (pulling, pull_error) = crate::ollama::pull_status();
    let mut st = LlmStatus {
        enabled: settings.enabled,
        reachable: false,
        model: settings.model.clone(),
        model_installed: false,
        models: vec![],
        error: None,
        installed: crate::ollama::installed(),
        pulling,
        pull_error,
    };
    if let Err(e) = ensure_loopback(&settings.base_url) {
        st.error = Some(e);
        return st;
    }
    let url = format!("{}/api/tags", settings.base_url);
    match agent(settings).get(&url).call() {
        Ok(resp) => {
            st.reachable = true;
            st.installed = true;
            let v: Value = resp.into_json().unwrap_or(Value::Null);
            st.models = v
                .get("models")
                .and_then(|m| m.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m.get("name").and_then(|n| n.as_str()).map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let want = &settings.model;
            st.model_installed = st.models.iter().any(|m| {
                m == want || (!want.contains(':') && m.strip_suffix(":latest") == Some(want))
            });
            if !st.model_installed {
                st.error = Some(format!(
                    "모델 '{want}'이(가) 설치되어 있지 않습니다. `ollama pull {want}`"
                ));
            }
        }
        Err(e) => st.error = Some(describe_error(settings, e)),
    }
    st
}

/// POST /api/chat — 모델 응답의 message.content 문자열을 돌려준다.
pub fn chat(settings: &LlmSettings, body: &Value) -> Result<String, String> {
    ensure_loopback(&settings.base_url)?;
    let url = format!("{}/api/chat", settings.base_url);
    let resp = agent(settings)
        .post(&url)
        .send_json(body.clone())
        .map_err(|e| describe_error(settings, e))?;
    let v: Value = resp
        .into_json()
        .map_err(|e| format!("Ollama 응답을 읽을 수 없습니다: {e}"))?;
    v.get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .map(str::to_string)
        .ok_or_else(|| "Ollama 응답에 message.content 가 없습니다".into())
}

/// 문장 -> 모델이 낸 일정(형식만 확인, 검증 전). 프롬프트 구성 → 호출 → 파싱.
/// `existing` 은 프롬프트에 넣을 기존 일정(가까운 2주). 검증은 `validate` 로 따로 한다
/// — 모델이 2주 밖 날짜를 낼 수도 있어 그 날짜의 일정까지 다시 읽어 검사해야 하므로.
pub fn request_events(
    settings: &LlmSettings,
    text: &str,
    now: chrono::NaiveDateTime,
    existing: &[Existing],
) -> Result<Vec<RawEvent>, String> {
    if !settings.enabled {
        return Err("로컬 LLM이 꺼져 있습니다. 설정에서 켜 주세요.".into());
    }
    if text.trim().is_empty() {
        return Err("문장을 입력하세요".into());
    }
    let body = chat_request(settings, &system_prompt(), &user_prompt(text, now, existing));
    let content = chat(settings, &body)?;
    parse_response(&content)
}

/// 테스트용 기준 시각 생성 도우미.
#[cfg(test)]
pub fn at(date: NaiveDate, h: u32, m: u32) -> chrono::NaiveDateTime {
    date.and_time(chrono::NaiveTime::from_hms_opt(h, m, 0).unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 20).unwrap() // 일요일
    }

    fn raw(date: &str, start: &str, mins: i64, label: &str) -> RawEvent {
        RawEvent { date: date.into(), start: start.into(), duration_minutes: mins, label: label.into() }
    }

    // ── 파서 ──

    #[test]
    fn parses_valid_response() {
        let body = r#"{"events":[
            {"date":"2026-12-21","start":"09:00","duration_minutes":60,"label":"보고서"},
            {"date":"2026-12-21","start":"13:00","duration_minutes":30,"label":"운동"}]}"#;
        let ev = parse_response(body).unwrap();
        assert_eq!(ev.len(), 2);
        assert_eq!(ev[0], raw("2026-12-21", "09:00", 60, "보고서"));
    }

    #[test]
    fn strips_code_fence() {
        let body = "```json\n{\"events\":[{\"date\":\"2026-12-21\",\"start\":\"09:00\",\"duration_minutes\":15,\"label\":\"메일\"}]}\n```";
        assert_eq!(parse_response(body).unwrap().len(), 1);
    }

    #[test]
    fn rejects_malformed_responses() {
        for bad in [
            "",
            "내일 9시에 보고서",                                                  // JSON 아님
            r#"{"events":[{"date":"2026-12-21","start":"09:00","label":"x"}]}"#,      // 필드 누락
            r#"{"events":[{"date":"2026-12-21","start":"09:00","duration_minutes":"60","label":"x"}]}"#, // 타입 틀림
            r#"{"items":[]}"#,                                                     // 키 틀림
            r#"{"events":[{"date":"2026-12-21""#,                                  // 잘림
        ] {
            let e = parse_response(bad).unwrap_err();
            assert!(!e.is_empty(), "입력 {bad:?} 는 거부돼야 함");
        }
        assert!(parse_response(r#"{"events":[]}"#).unwrap_err().contains("찾지 못했"));
    }

    // ── 검증 ──

    #[test]
    fn valid_candidates_convert_to_15min_blocks() {
        let out = validate(
            vec![raw("2026-12-21", "09:00", 60, "보고서"), raw("2026-12-21", "13:15", 30, " 운동 ")],
            &[],
            today(),
        );
        assert!(out.iter().all(|c| c.error.is_none()), "{out:?}");
        assert_eq!((out[0].start_block, out[0].span), (Some(108), Some(12)));
        assert_eq!(out[0].weekday, Some(0)); // 월
        assert_eq!(out[0].end.as_deref(), Some("10:00"));
        assert_eq!((out[1].start_block, out[1].span), (Some(159), Some(6)));
        assert_eq!(out[1].label, "운동");
    }

    #[test]
    fn flags_out_of_range_and_off_boundary() {
        let out = validate(
            vec![
                raw("2026-12-21", "09:12", 60, "a"),  // 5분 경계 아님
                raw("2026-12-21", "09:00", 52, "b"),  // 길이가 5분 배수 아님
                raw("2026-12-21", "23:30", 60, "c"),  // 자정 넘김
                raw("2026-12-21", "25:00", 30, "d"),  // 없는 시각
                raw("2027-12-31", "09:00", 30, "e"),  // 1년 넘게 뒤
                raw("2026-10-01", "09:00", 30, "f"),  // 30일보다 전
                raw("21-12-2026", "09:00", 30, "g"),  // 날짜 형식
                raw("2026-12-21", "10:00", 0, "h"),   // 0분
                raw("2026-12-21", "11:00", 30, "  "), // 빈 라벨
            ],
            &[],
            today(),
        );
        let errs: Vec<_> = out.iter().map(|c| c.error.clone().unwrap_or_default()).collect();
        assert!(out.iter().all(|c| c.error.is_some() && c.start_block.is_none()), "{errs:?}");
        assert!(errs[0].contains("5분 경계"));
        assert!(errs[1].contains("5분 단위"));
        assert!(errs[2].contains("하루"));
        assert!(errs[4].contains("범위"));
        assert!(errs[6].contains("YYYY-MM-DD"));
    }

    #[test]
    fn flags_overlaps_with_existing_and_each_other() {
        let existing = vec![Existing {
            date: "2026-12-21".into(),
            start_block: 144, // 12:00
            span: 12,         // ~13:00
            label: "점심".into(),
        }];
        let out = validate(
            vec![
                raw("2026-12-21", "12:30", 30, "통화"),   // 점심과 겹침
                raw("2026-12-21", "13:00", 30, "운동"),   // 점심 직후 — 겹치지 않음
                raw("2026-12-21", "13:15", 30, "독서"),   // 운동과 겹침
                raw("2026-12-22", "12:30", 30, "통화"),   // 다른 날 — 괜찮음
            ],
            &existing,
            today(),
        );
        assert!(out[0].error.as_deref().unwrap().contains("기존 일정과 겹칩니다"));
        assert!(out[1].error.is_none());
        assert!(out[2].error.as_deref().unwrap().contains("다른 후보와 겹칩니다"));
        assert!(out[3].error.is_none());
    }

    // ── 설정 / 주소 ──

    #[test]
    fn only_loopback_urls_are_allowed() {
        for ok in ["http://127.0.0.1:11434", "http://localhost:11434", "http://[::1]:11434", "http://LOCALHOST"] {
            assert!(ensure_loopback(ok).is_ok(), "{ok}");
        }
        for bad in [
            "https://127.0.0.1:11434",
            "http://example.com:11434",
            "http://192.168.0.10:11434",
            "http://localhost.evil.com",
            "http://user@evil.com",
            "http://127.0.0.1@evil.com",
            "ftp://localhost",
            "localhost:11434",
        ] {
            assert!(ensure_loopback(bad).is_err(), "{bad}");
        }
        assert!(LlmSettings { base_url: "http://8.8.8.8".into(), ..Default::default() }
            .normalized()
            .is_err());
    }

    #[test]
    fn prompt_contains_dates_and_existing_events() {
        let p = user_prompt(
            "내일 오전에 보고서 1시간",
            at(today(), 11, 0),
            &[Existing { date: "2026-12-21".into(), start_block: 144, span: 12, label: "점심".into() }],
        );
        assert!(p.contains("2026-12-20 (일)"));
        assert!(p.contains("2026-12-21 (월) 내일"));
        assert!(p.contains("2026-12-21 12:00~13:00 점심"));
        assert!(p.contains("요청: 내일 오전에 보고서 1시간"));
        let req = chat_request(&LlmSettings::default(), "s", &p);
        assert_eq!(req["stream"], false);
        assert_eq!(req["format"]["required"][0], "events");
    }

    // ── HTTP: 가짜 Ollama 로 연결/오류 경로 확인 ──

    /// 한 번의 요청에 `status`/`body` 로 답하는 로컬 서버. 받은 요청 본문을 돌려준다.
    fn one_shot_server(status: &'static str, body: String) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("http://{}", listener.local_addr().unwrap());
        let h = std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(sock.try_clone().unwrap());
            let mut len = 0usize;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap();
                }
            }
            let mut req = vec![0u8; len];
            reader.read_exact(&mut req).unwrap();
            let resp = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            sock.write_all(resp.as_bytes()).unwrap();
            String::from_utf8(req).unwrap()
        });
        (addr, h)
    }

    fn settings_for(base_url: String, timeout_secs: u64) -> LlmSettings {
        LlmSettings { enabled: true, base_url, model: "qwen3:4b".into(), timeout_secs, auto_category: false }
    }

    #[test]
    fn end_to_end_with_fake_ollama() {
        let content = r#"{"events":[{"date":"2026-12-21","start":"09:00","duration_minutes":60,"label":"보고서"}]}"#;
        let body = json!({ "message": { "role": "assistant", "content": content } }).to_string();
        let (addr, h) = one_shot_server("200 OK", body);
        let raw = request_events(&settings_for(addr, 10), "내일 오전에 보고서 1시간", at(today(), 11, 0), &[]).unwrap();
        let out = validate(raw, &[], today());
        assert_eq!(out.len(), 1);
        assert_eq!((out[0].start_block, out[0].span), (Some(108), Some(12)));
        let sent: Value = serde_json::from_str(&h.join().unwrap()).unwrap();
        assert_eq!(sent["model"], "qwen3:4b");
        assert_eq!(sent["think"], false);
        assert!(sent["format"].is_object(), "JSON 스키마를 format 으로 보내야 함");
    }

    #[test]
    fn malformed_model_output_is_an_error() {
        let body = json!({ "message": { "content": "내일 9시에 보고서를 하세요" } }).to_string();
        let (addr, h) = one_shot_server("200 OK", body);
        let e = request_events(&settings_for(addr, 10), "x", at(today(), 11, 0), &[]).unwrap_err();
        assert!(e.contains("형식이 올바르지 않습니다"), "{e}");
        h.join().unwrap();
    }

    #[test]
    fn missing_model_is_reported() {
        let body = json!({ "error": "model 'qwen3:4b' not found" }).to_string();
        let (addr, h) = one_shot_server("404 Not Found", body);
        let e = request_events(&settings_for(addr, 10), "x", at(today(), 11, 0), &[]).unwrap_err();
        assert!(e.contains("ollama pull qwen3:4b"), "{e}");
        h.join().unwrap();
    }

    #[test]
    fn connection_refused_is_reported() {
        // 바인드 후 바로 닫아 아무도 듣지 않는 포트를 얻는다.
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let s = settings_for(format!("http://127.0.0.1:{port}"), 5);
        let e = request_events(&s, "x", at(today(), 11, 0), &[]).unwrap_err();
        assert!(e.contains("연결할 수 없습니다"), "{e}");
        let st = status(&s);
        assert!(!st.reachable && st.error.unwrap().contains("연결할 수 없습니다"));
    }

    #[test]
    fn timeout_is_reported() {
        // 연결은 받지만 답하지 않는 서버.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("http://{}", listener.local_addr().unwrap());
        let h = std::thread::spawn(move || {
            let (_sock, _) = listener.accept().unwrap();
            std::thread::sleep(std::time::Duration::from_secs(4));
        });
        let mut s = settings_for(addr, 5);
        s.timeout_secs = 1; // normalized() 를 거치지 않으므로 1초 그대로
        let e = request_events(&s, "x", at(today(), 11, 0), &[]).unwrap_err();
        assert!(e.contains("시간이 초과"), "{e}");
        h.join().unwrap();
    }

    #[test]
    fn disabled_llm_never_calls_out() {
        let s = LlmSettings { enabled: false, base_url: "http://127.0.0.1:1".into(), ..Default::default() };
        let e = request_events(&s, "내일 회의", at(today(), 11, 0), &[]).unwrap_err();
        assert!(e.contains("꺼져"), "{e}");
    }

    /// 실제 Ollama 로 돌려 보는 수동 테스트(기본 제외).
    /// `SA_LIVE_MODEL=qwen3:4b cargo test live_ollama -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_ollama() {
        let model = std::env::var("SA_LIVE_MODEL").unwrap_or_else(|_| DEFAULT_MODEL.into());
        let s = LlmSettings { enabled: true, model, ..Default::default() };
        let now = at(today(), 11, 0); // 2026-12-20(일) 11:00
        let existing = vec![Existing { date: "2026-12-21".into(), start_block: 144, span: 12, label: "점심".into() }];
        for text in [
            "내일 오전에 보고서 1시간, 점심 후 운동 30분",
            "모레 오후 3시 치과 45분",
            "금요일 저녁 7시 반에 친구 만나기 2시간",
            "다음 주 월요일 9시 15분 팀 회의 1시간 반",
            // 예시에 없는 표현 / 일부러 문제를 넣은 입력
            "토요일 오전 10시 45분 장보기 1시간 15분",
            "수요일 아침 8시에 영어 공부 40분",
            "오늘 밤 11시 반부터 산책 1시간",
            "목요일 오후에 회의 2개: 2시 기획 회의 1시간, 그다음 디자인 리뷰 30분",
            "고마워",
        ] {
            let t0 = std::time::Instant::now();
            let r = request_events(&s, text, now, &existing).map(|raw| validate(raw, &existing, today()));
            println!("\n[{}] {:.1}s  {text}", s.model, t0.elapsed().as_secs_f64());
            match r {
                Ok(cs) => {
                    for c in cs {
                        println!(
                            "  {} {}~{} {} ({}분){}",
                            c.date,
                            c.start,
                            c.end.clone().unwrap_or("?".into()),
                            c.label,
                            c.duration_minutes,
                            c.error.map(|e| format!("  ✗ {e}")).unwrap_or_default()
                        );
                    }
                }
                Err(e) => println!("  오류: {e}"),
            }
        }
    }
}
