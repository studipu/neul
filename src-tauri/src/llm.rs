//! LLM 레이어 (설계문서 §2.2, §10) — 선택 기능.
//!
//! - 자동완성(Tab 고스트)은 engine.rs 의 패턴 엔진이 맡는다. 이 모듈은 쓰지 않는다.
//! - 자연어 문장을 5분 블록 일정 "후보"로 바꾸는 일만 한다. 저장은 사용자가
//!   확인한 뒤 commands.rs 의 llm_commit 이 다시 검증하고 나서 한다.
//! - Provider 는 Ollama(HTTP). 접속 주소는 loopback(localhost/127.0.0.1/::1)만
//!   허용해 외부 인터넷으로는 아무것도 보내지 않는다.
//! - LLM 출력은 JSON 스키마로 강제하고(Ollama `format`), 여기서 다시 검증한다.

use crate::when::Clause;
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

pub const WEEKDAYS_KO: [&str; 7] = ["월", "화", "수", "목", "금", "토", "일"];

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
         - 요청에 2026-12-28(월) 같은 날짜와 15:00 같은 시각이 있으면 그대로 옮겨 쓴다. '15:00에 90분'은 시작 15:00, 길이 90이다. 날짜가 없으면 오늘이다.\n\
         - 활동마다 일정을 하나씩 만든다. 시각이 두 번 나오면 일정도 둘 이상이다. 하나도 빠뜨리지 않는다.\n\
         - 날짜가 둘이면 같은 활동을 날짜마다 하나씩 만든다.\n\
         - 시각 없이 뒤따르는 활동은 바로 앞 일정이 끝나는 시각부터 시작한다.\n\
         - 날짜는 아래 '날짜 표'에서 고른다. '내일', '모레', '금요일' 같은 말은 날짜 표로 바꾼다.\n\
         - '오전'만 있으면 09:00, '오후'만 있으면 14:00, '저녁'은 19:00 무렵으로 잡는다.\n\
         - '점심 후', '회의 끝나고'처럼 다른 일정에 기대는 말은 '기존 일정'과 같은 문장 안의 앞 일정을 보고, 그 끝난 시각부터 시작한다. 점심 일정이 없으면 점심을 12:00~13:00으로 본다.\n\
         - 기존 일정과 겹치지 않게 잡는다. 자정을 넘기지 않는다.\n\
         - 길이가 없으면 60분으로 한다.\n\
         - label 은 문장에 나온 활동명을 짧게(예: \"보고서\", \"운동\") 쓴다.\n\
         - 문장에 일정이 없으면 {{\"events\":[]}} 를 낸다.\n\
         \n\
         예: '2026-03-02(월) 10:00 서점 들렀다가 11:30에 세차' → 10:00 서점 60분, 11:30 세차 60분.\n\
         예: '2026-03-07(토)하고 2026-03-08(일) 09:00에 수영 90분' → 03-07 09:00 수영 90분, 03-08 09:00 수영 90분.\n\
         예: '2026-03-02(월) 14:00부터 설거지 60분, 다림질 20분' → 14:00 설거지 60분, 15:00 다림질 20분."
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

const NOT_FOUND: &str = "문장에서 일정을 찾지 못했습니다";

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
        return Err(NOT_FOUND.into());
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
    if !crate::when::has_time(text) {
        return Err("언제인지 알 수 없습니다. ‘내일 오후 3시 치과’처럼 시각을 함께 적어 주세요".into());
    }
    let text = crate::when::rewrite(text, now, existing);
    let parts = crate::when::clauses(&text);
    let mut events = vec![];
    for part in &parts {
        match request_clause(settings, part, now, existing) {
            Ok(found) => events.extend(found),
            // 나눈 조각이 일정이 아니면 잘못 나눈 것일 수 있으니 통째로 다시 맡긴다.
            Err(e) if e == NOT_FOUND && parts.len() > 1 => {
                return request_clause(settings, &crate::when::whole(&text), now, existing);
            }
            Err(e) => return Err(e),
        }
    }
    Ok(events)
}

fn request_clause(
    settings: &LlmSettings,
    part: &Clause,
    now: chrono::NaiveDateTime,
    existing: &[Existing],
) -> Result<Vec<RawEvent>, String> {
    let body = chat_request(settings, &system_prompt(), &user_prompt(&part.text, now, existing));
    let mut events = parse_response(&chat(settings, &body)?)?;
    // 길이를 말하지 않았으면 60분 — 모델이 짐작한 길이를 쓰지 않는다.
    if !part.text.contains('분') {
        for e in &mut events {
            e.duration_minutes = 60;
        }
    }
    pin_start(&mut events, part);
    Ok(events)
}

/// 앱이 읽은 시작 시각을 모델이 바꾸지 못하게 한다. 뒤따르는 일정은 그대로 둔다.
fn pin_start(events: &mut [RawEvent], part: &Clause) {
    if let Some(end) = part.end {
        let in_day = |e: &RawEvent, d: Option<&String>| d.is_none_or(|d| &e.date == d);
        let days: Vec<_> = if part.dates.is_empty() { vec![None] } else { part.dates.iter().map(Some).collect() };
        for d in days {
            let total: i64 = events.iter().filter(|e| in_day(e, d)).map(|e| e.duration_minutes).sum();
            if !(0..=end).contains(&total) {
                continue;
            }
            // 마지막 일정이 그 시각에 끝나도록 앞에서부터 이어 붙인다.
            let mut at = end - total;
            for e in events.iter_mut().filter(|e| in_day(e, d)) {
                e.start = format!("{:02}:{:02}", at / 60, at % 60);
                at += e.duration_minutes;
            }
        }
        return;
    }
    let Some(start) = &part.start else { return };
    if part.dates.is_empty() {
        if let Some(e) = events.first_mut() {
            e.start = start.clone();
        }
    }
    for d in &part.dates {
        if let Some(e) = events.iter_mut().find(|e| &e.date == d) {
            e.start = start.clone();
        }
    }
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
        let e = request_events(&settings_for(addr, 10), "내일 오후 3시 회의 30분", at(today(), 11, 0), &[]).unwrap_err();
        assert!(e.contains("형식이 올바르지 않습니다"), "{e}");
        h.join().unwrap();
    }

    #[test]
    fn missing_model_is_reported() {
        let body = json!({ "error": "model 'qwen3:4b' not found" }).to_string();
        let (addr, h) = one_shot_server("404 Not Found", body);
        let e = request_events(&settings_for(addr, 10), "내일 오후 3시 회의 30분", at(today(), 11, 0), &[]).unwrap_err();
        assert!(e.contains("ollama pull qwen3:4b"), "{e}");
        h.join().unwrap();
    }

    #[test]
    fn connection_refused_is_reported() {
        // 바인드 후 바로 닫아 아무도 듣지 않는 포트를 얻는다.
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let s = settings_for(format!("http://127.0.0.1:{port}"), 5);
        let e = request_events(&s, "내일 오후 3시 회의 30분", at(today(), 11, 0), &[]).unwrap_err();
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
        let e = request_events(&s, "내일 오후 3시 회의 30분", at(today(), 11, 0), &[]).unwrap_err();
        assert!(e.contains("시간이 초과"), "{e}");
        h.join().unwrap();
    }

    #[test]
    fn disabled_llm_never_calls_out() {
        let s = LlmSettings { enabled: false, base_url: "http://127.0.0.1:1".into(), ..Default::default() };
        let e = request_events(&s, "내일 오후 3시 회의 30분", at(today(), 11, 0), &[]).unwrap_err();
        assert!(e.contains("꺼져"), "{e}");
    }

    #[test]
    fn start_read_by_the_app_wins() {
        let part = Clause {
            text: String::new(),
            dates: vec!["2026-12-26".into(), "2026-12-27".into()],
            start: Some("10:00".into()),
            end: None,
        };
        let mut es = vec![
            raw("2026-12-26", "10:20", 20, "산책"),
            raw("2026-12-26", "10:40", 30, "빨래"),
            raw("2026-12-27", "11:00", 20, "산책"),
        ];
        pin_start(&mut es, &part);
        assert_eq!(es.iter().map(|e| e.start.as_str()).collect::<Vec<_>>(), ["10:00", "10:40", "10:00"]);
    }

    #[test]
    fn work_before_a_time_ends_there() {
        let part = Clause { text: String::new(), dates: vec![], start: None, end: Some(14 * 60) };
        let mut es = vec![raw("2026-12-26", "14:00", 10, "출력"), raw("2026-12-26", "14:10", 20, "정리")];
        pin_start(&mut es, &part);
        assert_eq!(es.iter().map(|e| e.start.as_str()).collect::<Vec<_>>(), ["13:30", "13:40"]);
    }

    /// 실제 Ollama 로 정답과 비교해 보는 수동 채점(기본 제외). 저장은 하지 않는다.
    /// `SA_LIVE_MODEL=qwen3:4b cargo test live_ollama -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_ollama() {
        let model = std::env::var("SA_LIVE_MODEL").unwrap_or_else(|_| DEFAULT_MODEL.into());
        let s = LlmSettings { enabled: true, model, ..Default::default() };
        let day = NaiveDate::from_ymd_opt(2026, 12, 23).unwrap(); // 수요일
        let now = at(day, 14, 10);
        let ex = |date: &str, start: &str, mins: i64, label: &str| Existing {
            date: date.into(),
            start_block: hhmm_to_block(start).unwrap(),
            span: mins / BLOCK_MINUTES,
            label: label.into(),
        };
        let existing = vec![
            ex("2026-12-23", "12:00", 60, "점심"),
            ex("2026-12-24", "10:00", 60, "팀 회의"),
            ex("2026-12-24", "12:00", 60, "점심"),
        ];
        // (문장, [(날짜의 일, 시작, 분, 이름에 들어갈 말)])
        type Want = (u32, &'static str, i64, &'static str);
        let cases: &[(&str, &[Want])] = &[
            ("내일 오후 3시 치과", &[(24, "15:00", 60, "치과")]),
            ("내일 오전에 보고서 1시간, 점심 후 운동 30분", &[(24, "09:00", 60, "보고서"), (24, "13:00", 30, "운동")]),
            ("모레 저녁 7시에 엄마랑 저녁 2시간", &[(25, "19:00", 120, "저녁")]),
            ("금요일 오후 2시부터 4시까지 스터디", &[(25, "14:00", 120, "스터디")]),
            ("토요일 11시 미용실", &[(26, "11:00", 60, "미용실")]),
            ("오늘 저녁 8시에 헬스 1시간", &[(23, "20:00", 60, "헬스")]),
            ("오늘 밤 10시 독서 40분", &[(23, "22:00", 40, "독서")]),
            ("오늘 5시에 회의", &[(23, "17:00", 60, "회의")]),
            ("다음 주 화요일 오전 10시 면접", &[(29, "10:00", 60, "면접")]),
            ("다음주 월요일 9시반 주간회의 30분", &[(28, "09:30", 30, "회의")]),
            ("28일 오후 1시 병원 예약", &[(28, "13:00", 60, "병원")]),
            ("12월 30일 저녁 6시 송년회 3시간", &[(30, "18:00", 180, "송년회")]),
            ("내일 팀 회의 끝나고 코드 리뷰 45분", &[(24, "11:00", 45, "리뷰")]),
            ("내일 아침 7시 조깅 30분 하고 8시에 아침 식사 30분", &[(24, "07:00", 30, "조깅"), (24, "08:00", 30, "아침")]),
            ("토요일이랑 일요일 오전 10시에 등산 3시간", &[(26, "10:00", 180, "등산"), (27, "10:00", 180, "등산")]),
            ("금요일 1시부터 2시 반까지 디자인 미팅", &[(25, "13:00", 90, "디자인")]),
            ("일요일 정오에 가족 점심", &[(27, "12:00", 60, "점심")]),
            ("내일 14:20~15:05 전화 상담", &[(24, "14:20", 45, "상담")]),
            ("목요일 16시 발표 준비 1시간 반", &[(24, "16:00", 90, "발표")]),
            ("내일 3시에 은행 갔다가 4시에 우체국", &[(24, "15:00", 60, "은행"), (24, "16:00", 60, "우체국")]),
            ("오늘 7시 반 영화 2시간 10분", &[(23, "19:30", 130, "영화")]),
            ("일요일 오전 11시부터 청소 1시간, 빨래 30분", &[(27, "11:00", 60, "청소"), (27, "12:00", 30, "빨래")]),
            ("고마워", &[]),
            ("오늘 날씨 어때?", &[]),
            ("내일 오전 10시 반 통화 15분", &[(24, "10:30", 15, "통화")]), // 팀 회의와 겹침: 시각은 말한 대로여야 한다
        ];
        // 고치는 데 쓰지 않고 채점만 하는 문장(결과를 보기 전에 정했다).
        let fresh: &[(&str, &[Want])] = &[
            ("내일 저녁 6시 반 회식 2시간 반", &[(24, "18:30", 150, "회식")]),
            ("다음 주 수요일 오후 4시 치과 검진", &[(30, "16:00", 60, "치과")]),
            ("오늘 밤 9시부터 10시 반까지 온라인 강의", &[(23, "21:00", 90, "강의")]),
            ("토요일 새벽 6시 공항 가기", &[(26, "06:00", 60, "공항")]),
            ("모레 두 시에 부동산 상담 30분", &[(25, "14:00", 30, "상담")]),
            ("금요일 오전 9시 자료 정리하고 11시에 팀장님 면담 20분", &[(25, "09:00", 60, "자료"), (25, "11:00", 20, "면담")]),
            ("3일 뒤 오후 5시에 택배 보내기", &[(26, "17:00", 60, "택배")]),
            ("내일 점심 먹고 산책 20분", &[(24, "13:00", 20, "산책")]),
            ("12/30 오후 2시 송년 행사", &[(30, "14:00", 60, "송년")]),
            ("일요일 오후 1시 결혼식 참석 2시간", &[(27, "13:00", 120, "결혼식")]),
            ("오늘 4시 반 간식 사기 10분, 6시 요가 50분", &[(23, "16:30", 10, "간식"), (23, "18:00", 50, "요가")]),
            ("내일 오후에 은행 업무 30분", &[(24, "14:00", 30, "은행")]),
            ("다음주 화요일 11시 30분 고객사 미팅 한 시간", &[(29, "11:30", 60, "미팅")]),
            ("월요일 저녁 8시 넷플릭스 보기 1시간 20분", &[(28, "20:00", 80, "넷플릭스")]),
            ("이거 어떻게 써?", &[]),
        ];
        let last: &[(&str, &[Want])] = &[
            ("내일 오전 8시 반부터 요리 수업 1시간 반", &[(24, "08:30", 90, "요리")]),
            ("금요일이랑 토요일 밤 9시에 야식 금지 산책 30분", &[(25, "21:00", 30, "산책"), (26, "21:00", 30, "산책")]),
            ("다음 주 목요일 2시 세미나, 4시 뒷정리 30분", &[(31, "14:00", 60, "세미나"), (31, "16:00", 30, "뒷정리")]),
            ("내일 저녁 7시 농구 두 시간", &[(24, "19:00", 120, "농구")]),
            ("오늘 오후 5시부터 장보기 40분, 저녁 준비 1시간", &[(23, "17:00", 40, "장보기"), (23, "17:40", 60, "저녁")]),
            ("29일 9시부터 12시까지 워크숍", &[(29, "09:00", 180, "워크숍")]),
            ("일요일 아침 10시 교회 갔다가 1시에 할머니 댁 방문 3시간", &[(27, "10:00", 60, "교회"), (27, "13:00", 180, "할머니")]),
            ("모레 13:10 기차 타기 2시간 25분", &[(25, "13:10", 145, "기차")]),
            ("내일 팀 회의 후에 회의록 정리 25분", &[(24, "11:00", 25, "회의록")]),
            ("안녕 반가워", &[]),
        ];
        // 문장 나누기를 넣은 뒤 새로 정한 문장(결과를 보기 전에 정했다).
        let split: &[(&str, &[Want])] = &[
            ("내일 아침 9시 은행 들렀다가 2시에 미용실 1시간 반", &[(24, "09:00", 60, "은행"), (24, "14:00", 90, "미용실")]),
            ("토요일 10시 수영 50분 하고 12시에 친구랑 점심 먹고 3시에 영화 보기 2시간", &[(26, "10:00", 50, "수영"), (26, "12:00", 60, "점심"), (26, "15:00", 120, "영화")]),
            ("오늘 저녁 7시 요가, 내일 오전 11시 병원", &[(23, "19:00", 60, "요가"), (24, "11:00", 60, "병원")]),
            ("모레 점심 먹고 낮잠 30분", &[(25, "13:00", 30, "낮잠")]),
            ("내일 팀 회의 끝나고 산책 15분", &[(24, "11:00", 15, "산책")]),
            ("금요일 치과 오후 3시, 서점 오후 5시", &[(25, "15:00", 60, "치과"), (25, "17:00", 60, "서점")]),
            ("일요일 오후 2시부터 대청소 1시간 반, 분리수거 20분, 7시에 가족 저녁 식사", &[(27, "14:00", 90, "청소"), (27, "15:30", 20, "분리수거"), (27, "19:00", 60, "저녁")]),
            ("내일 오전에 이메일 정리 30분, 오후 4시 거래처 통화 20분", &[(24, "09:00", 30, "이메일"), (24, "16:00", 20, "통화")]),
            ("금요일이랑 토요일 저녁 6시에 달리기 40분, 8시에 독서", &[(25, "18:00", 40, "달리기"), (26, "18:00", 40, "달리기"), (25, "20:00", 60, "독서"), (26, "20:00", 60, "독서")]),
            ("다음 주 수요일 10시 발표 연습 그리고 오후 1시 반 발표 30분", &[(30, "10:00", 60, "연습"), (30, "13:30", 30, "발표")]),
        ];
        // 위 두 오답을 고친 뒤 새로 정한 문장(결과를 보기 전에 정했다).
        let check: &[(&str, &[Want])] = &[
            ("내일 오후에 도서관 가기 2시간, 저녁 8시 산책 30분", &[(24, "14:00", 120, "도서관"), (24, "20:00", 30, "산책")]),
            ("일요일 오전에 화분 정리 40분 하고 빨래 30분", &[(27, "09:00", 40, "화분"), (27, "09:40", 30, "빨래")]),
            ("금요일 12시 반에 동료랑 점심 먹고 2시에 회의 45분", &[(25, "12:30", 60, "점심"), (25, "14:00", 45, "회의")]),
            ("토요일 아침 8시 등산 3시간, 오후 1시 사우나, 저녁 6시 외식 2시간", &[(26, "08:00", 180, "등산"), (26, "13:00", 60, "사우나"), (26, "18:00", 120, "외식")]),
            ("30일 9시 40분 기차 예매 10분", &[(30, "09:40", 10, "예매")]),
            ("오늘 6시에 마트 들렀다가 7시 반에 저녁 준비 40분", &[(23, "18:00", 60, "마트"), (23, "19:30", 40, "저녁")]),
            ("다음 주 월요일 오후 2시 회의 전에 자료 출력 10분", &[(28, "13:50", 10, "출력")]),
            ("모레 오전 11시 줌 미팅 25분, 끝나고 회의록 작성 15분", &[(25, "11:00", 25, "미팅"), (25, "11:25", 15, "회의록")]),
            ("내일 저녁에 부모님께 전화 20분", &[(24, "19:00", 20, "전화")]),
            ("일요일 4시 카페에서 책 읽기 1시간 10분", &[(27, "16:00", 70, "책")]),
        ];
        // "전에"를 고치며 정한 문장(결과를 보기 전에 정했다).
        let before: &[(&str, &[Want])] = &[
            ("내일 팀 회의 전에 발표 자료 확인 20분", &[(24, "09:40", 20, "자료")]),
            ("금요일 오후 4시 면접 전에 예상 질문 정리 1시간", &[(25, "15:00", 60, "질문")]),
            ("내일 점심 전에 은행 업무 30분", &[(24, "11:30", 30, "은행")]),
            ("모레 3시 병원 가기 전에 서류 챙기기 15분", &[(25, "14:45", 15, "서류")]),
            ("토요일 6시 저녁 약속 1시간 전에 출발 준비 20분", &[(26, "17:00", 20, "준비")]),
            ("내일 5시 전까지 보고서 마무리 2시간", &[(24, "15:00", 120, "보고서")]),
            ("일요일 2시 손님 오기 전에 청소 40분, 7시에 영화 2시간", &[(27, "13:20", 40, "청소"), (27, "19:00", 120, "영화")]),
            ("다음 주 화요일 10시 수업 전에 예습", &[(29, "09:00", 60, "예습")]),
            ("내일 9시 출근 전에 스트레칭 10분", &[(24, "08:50", 10, "스트레칭")]),
            ("내일 저녁 8시 자기 전에 일기 쓰기 10분", &[(24, "20:00", 10, "일기")]),
        ];
        for (name, cases) in [
            ("기준 문장", cases),
            ("새 문장", fresh),
            ("마지막 문장", last),
            ("나눈 문장", split),
            ("확인 문장", check),
            ("전에 문장", before),
        ] {
            let (mut right, mut slowest) = (0, 0.0f64);
            for (text, want) in cases {
                let t0 = std::time::Instant::now();
                let r = request_events(&s, text, now, &existing);
                let secs = t0.elapsed().as_secs_f64();
                slowest = slowest.max(secs);
                let got = match r {
                    Ok(raw) => raw,
                    Err(e) if e.contains("찾지 못했습니다") || e.contains("알 수 없습니다") => vec![],
                    Err(e) => panic!("{text}: {e}"),
                };
                let ok = got.len() == want.len()
                    && got.iter().zip(want.iter()).all(|(g, w)| {
                        g.date == format!("2026-12-{:02}", w.0)
                            && g.start == w.1
                            && g.duration_minutes == w.2
                            && g.label.contains(w.3)
                    });
                right += ok as usize;
                println!("{} {secs:.1}s {text}", if ok { "O" } else { "X" });
                if !ok {
                    for g in &got {
                        println!("      {} {} {}분 {}", g.date, g.start, g.duration_minutes, g.label);
                    }
                    println!("      정답 {want:?}");
                }
            }
            println!("{name}: 맞음 {right}/{} · 가장 느림 {slowest:.1}s", cases.len());
        }
    }
}
