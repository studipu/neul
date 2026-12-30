//! LLM 없이 짧은 문장을 일정으로 — 위젯의 빠른 추가용.
//!
//! `when::rewrite` 가 날짜·시각·길이를 숫자로 바꾼 뒤, 남은 말을 일정 이름으로 쓴다.
//! "내일 3시 치과 30분", "7시 반 저녁 약속"처럼 시각이 하나인 문장만 받는다.
//! 애매하면 짐작하지 않고 거절한다(LLM 을 켜면 더 긴 문장도 된다).
//! 결과는 LLM 과 같은 검증(`llm::validate`)을 거친다.

use crate::commands::{self, AppState};
use crate::llm::{self, Existing, LlmCandidate, RawEvent};
use crate::models::LlmCommitItem;
use crate::when::{self, Clause};
use chrono::{Local, NaiveDateTime};
use regex::Regex;
use serde::Serialize;
use std::sync::LazyLock;
use tauri::State;

static DATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(\d{4}-\d{2}-\d{2})\([월화수목금토일]\)(?:에는|에|은|는|이랑|랑|하고|과|와|및|,)?").unwrap()
});
static CLOCK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(\d{2}:\d{2})(?:에|부터)?").unwrap());
static LENGTH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(\d{1,4})분(?:\s*(?:동안|간))?(?:\s*(?:정도|쯤))?").unwrap());
static EDGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[\s,.·에]+|[\s,.·]+$").unwrap());
static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s{2,}").unwrap());

const DEFAULT_MINUTES: i64 = 60;
const HINT: &str = "‘내일 3시 치과 30분’처럼 시각 하나와 할 일을 적어 주세요";

/// 문장 → 검증된 후보(저장하지 않음).
#[cfg(test)]
pub fn parse(text: &str, now: NaiveDateTime, existing: &[Existing]) -> Result<Vec<LlmCandidate>, String> {
    Ok(llm::validate(parse_raw(text, now, existing)?, existing, now.date()))
}

/// 문장 → 검증 전 일정. `existing` 은 "회의 끝나고" 같은 말을 풀 때 쓴다.
pub fn parse_raw(text: &str, now: NaiveDateTime, existing: &[Existing]) -> Result<Vec<RawEvent>, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("문장을 입력하세요".into());
    }
    if !when::has_time(text) {
        return Err(format!("언제인지 알 수 없습니다. {HINT}"));
    }
    let rewritten = when::rewrite(text, now, existing);
    let today = now.date().format("%Y-%m-%d").to_string();
    let mut raw = vec![];
    let mut carry = today;
    for part in when::clauses(&rewritten) {
        raw.extend(clause_events(&part, &mut carry)?);
    }
    Ok(raw)
}

#[derive(Debug, Serialize)]
pub struct QuickParse {
    pub candidates: Vec<LlmCandidate>,
    /// "llm" 또는 "rule" — 어느 쪽이 읽었는지 화면에 알려 준다.
    pub engine: &'static str,
}

/// 위젯 빠른 추가: 로컬 LLM 이 켜져 있으면 LLM 으로 읽고, 꺼져 있거나 응답하지 않으면
/// 규칙으로 읽는다. 둘 다 못 읽으면 LLM 쪽 오류를 먼저 보여 준다.
#[tauri::command]
pub async fn widget_parse(state: State<'_, AppState>, text: String) -> Result<QuickParse, String> {
    let enabled = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        commands::load_llm_settings(&conn).enabled
    };
    let llm_err = if enabled {
        match commands::llm_parse(state.clone(), text.clone()).await {
            Ok(candidates) => return Ok(QuickParse { candidates, engine: "llm" }),
            Err(e) => Some(e),
        }
    } else {
        None
    };
    let now = Local::now().naive_local();
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let from = now.date();
    let around = commands::load_existing(
        &conn,
        &from.format("%Y-%m-%d").to_string(),
        &(from + chrono::Duration::days(13)).format("%Y-%m-%d").to_string(),
    )?;
    let raw = match parse_raw(&text, now, &around) {
        Ok(r) => r,
        Err(e) => return Err(llm_err.map_or(e.clone(), |l| format!("{l} (규칙으로도 읽지 못함: {e})"))),
    };
    // 문장이 가리킨 날짜 전체의 기존 일정으로 겹침을 본다.
    let mut existing = Vec::new();
    let mut dates: Vec<String> = raw.iter().map(|r| r.date.clone()).collect();
    dates.sort();
    dates.dedup();
    for d in dates {
        existing.extend(commands::load_existing(&conn, &d, &d)?);
    }
    Ok(QuickParse { candidates: llm::validate(raw, &existing, now.date()), engine: "rule" })
}

/// 위젯에서 확인한 후보를 저장한다(source = 'quick'). 검증·겹침 규칙은 LLM 저장과 같다.
#[tauri::command]
pub fn widget_commit(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<AppState>,
    items: Vec<LlmCommitItem>,
) -> Result<Vec<crate::models::EventDto>, String> {
    commands::commit_and_notify(app, window.label(), &state, &items, "quick", true)
}

fn clause_events(part: &Clause, carry: &mut String) -> Result<Vec<RawEvent>, String> {
    let t = part.text.as_str();
    let clocks: Vec<&str> = CLOCK.captures_iter(t).map(|c| c.get(1).unwrap().as_str()).collect();
    if clocks.len() > 1 {
        return Err(format!("시각이 여러 개라 나눌 수 없습니다. 하나씩 적거나 LLM 을 켜 주세요. {HINT}"));
    }
    let lengths: Vec<i64> = LENGTH.captures_iter(t).filter_map(|c| c[1].parse().ok()).collect();
    if lengths.len() > 1 {
        return Err(format!("길이가 여러 개라 알 수 없습니다. {HINT}"));
    }
    let minutes = lengths.first().copied().unwrap_or(DEFAULT_MINUTES);

    let start = match (&part.start, part.end, clocks.first()) {
        (Some(s), _, _) => s.clone(),
        // "3시 전까지 보고서": 그 시각에 끝나도록 거꾸로 잡는다.
        (None, Some(end), _) => {
            let s = end - minutes;
            if s < 0 {
                return Err("하루 안에 들어가지 않습니다".into());
            }
            format!("{:02}:{:02}", s / 60, s % 60)
        }
        (None, None, Some(c)) => c.to_string(),
        (None, None, None) => return Err(format!("시작 시각을 알 수 없습니다. {HINT}")),
    };

    let mut dates: Vec<String> = part.dates.clone();
    if dates.is_empty() {
        dates = DATE.captures_iter(t).map(|c| c[1].to_string()).collect();
    }
    dates.dedup();
    if dates.is_empty() {
        dates.push(carry.clone());
    }
    *carry = dates.last().cloned().unwrap_or_default();

    let label = DATE.replace_all(t, " ");
    let label = CLOCK.replace_all(&label, " ");
    let label = LENGTH.replace_all(&label, " ");
    let label = SPACES.replace_all(&label, " ");
    let label = EDGE.replace_all(&label, "").to_string();
    if label.chars().filter(|c| c.is_alphanumeric()).count() == 0 {
        return Err(format!("무엇을 하는지 알 수 없습니다. {HINT}"));
    }
    Ok(dates
        .into_iter()
        .map(|date| RawEvent { date, start: start.clone(), duration_minutes: minutes, label: label.clone() })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    // 2026-12-23(수) 14:10
    fn now() -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, 23).unwrap().and_hms_opt(14, 10, 0).unwrap()
    }
    fn ok(text: &str) -> Vec<(String, String, i64, String)> {
        let existing = [Existing { date: "2026-12-24".into(), start_block: 120, span: 12, label: "팀 회의".into() }];
        parse(text, now(), &existing)
            .unwrap_or_else(|e| panic!("{text}: {e}"))
            .into_iter()
            .map(|c| {
                assert_eq!(c.error, None, "{text}");
                (c.date, c.start, c.duration_minutes, c.label)
            })
            .collect()
    }
    fn one(date: &str, start: &str, min: i64, label: &str) -> Vec<(String, String, i64, String)> {
        vec![(date.into(), start.into(), min, label.into())]
    }

    #[test]
    fn simple_sentences() {
        assert_eq!(ok("3시 회의"), one("2026-12-23", "15:00", 60, "회의"));
        assert_eq!(ok("내일 3시 치과 30분"), one("2026-12-24", "15:00", 30, "치과"));
        assert_eq!(ok("오늘 저녁 7시 반에 저녁 약속"), one("2026-12-23", "19:30", 60, "저녁 약속"));
        assert_eq!(ok("다음 주 화요일 오전 10시 병원 1시간 30분"), one("2026-12-29", "10:00", 90, "병원"));
        assert_eq!(ok("16:00~17:30 보고서"), one("2026-12-23", "16:00", 90, "보고서"));
        assert_eq!(ok("저녁 7시부터 9시까지 공부"), one("2026-12-23", "19:00", 120, "공부"));
        assert_eq!(ok("내일 팀 회의 끝나고 리뷰 30분"), one("2026-12-24", "11:00", 30, "리뷰"));
        assert_eq!(ok("내일 3시 전까지 보고서"), one("2026-12-24", "14:00", 60, "보고서"));
    }

    #[test]
    fn several_dates_and_times() {
        assert_eq!(
            ok("토요일이랑 일요일 오전 10시에 등산 2시간"),
            vec![
                ("2026-12-26".into(), "10:00".into(), 120, "등산".into()),
                ("2026-12-27".into(), "10:00".into(), 120, "등산".into())
            ]
        );
        assert_eq!(
            ok("오늘 저녁 7시 영화, 내일 9시 회의"),
            vec![
                ("2026-12-23".into(), "19:00".into(), 60, "영화".into()),
                ("2026-12-24".into(), "09:00".into(), 60, "회의".into())
            ]
        );
    }

    #[test]
    fn refuses_what_it_cannot_read() {
        for t in ["", "고마워", "내일 회의", "3시", "내일 회의 3시, 치과 5시", "3시 회의 30분 산책 20분"] {
            assert!(parse(t, now(), &[]).is_err(), "{t}");
        }
    }

    #[test]
    fn checks_like_the_llm_path() {
        let existing = [Existing { date: "2026-12-23".into(), start_block: 180, span: 12, label: "회의".into() }];
        let c = parse("3시 산책", now(), &existing).unwrap();
        assert!(c[0].error.as_deref().is_some_and(|e| e.contains("겹")), "{:?}", c[0].error);
    }
}
