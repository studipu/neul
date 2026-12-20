//! 패턴 엔진 — LLM 없이 결정적으로 후보를 추천한다.
//!
//! 점수: score(a) = Σ 0.5^(지난주수 / 반감기),  반감기 4주.
//! 최근성 가중은 "오늘" 기준이라 매번 events 에서 직접 계산한다
//! (저장된 weighted_score 는 시간이 지나면 드리프트하므로 추천에는 쓰지 않음).

use crate::db::recency_weight;
use crate::models::{Candidate, SuggestionResult};
use rusqlite::{params, Connection};
use std::collections::HashMap;

/// 고스트를 띄우기 위한 최소 신뢰도(최상위 후보의 점수 비중).
const CONFIDENCE_THRESHOLD: f64 = 0.34;
/// 노이즈 컷 — 누적 가중치가 이보다 작으면 추천하지 않는다.
const MIN_TOTAL_WEIGHT: f64 = 0.4;
/// 1등이 2등보다 이 비율 이상 앞설 때만 자신 있게 표시.
const DOMINANCE_RATIO: f64 = 1.25;

struct Acc {
    label: String,
    color: Option<String>,
    score: f64,
    count: i64,
    /// span -> (count, 가중치 합) : 최빈 + 동률 시 최근성으로 결정
    spans: HashMap<i64, (i64, f64)>,
    /// 시작 블록 -> (count, 가중치 합) : 같은 규칙
    starts: HashMap<i64, (i64, f64)>,
    last_date: String,
}

/// (weekday, block) 칸 — 정확히 그 블록에서 시작한 기록만 — 의 추천 후보(테스트용).
#[cfg(test)]
pub fn suggest_cell(
    conn: &Connection,
    weekday: i64,
    block: i64,
    today: chrono::NaiveDate,
) -> rusqlite::Result<SuggestionResult> {
    suggest_window(conn, weekday, block, 1, today)
}

/// [start, start+len) 블록 구간에서 시작한 기록을 한 칸으로 묶어 추천한다.
/// 5분 저장이라 09:00/09:05/09:10 처럼 조금씩 흔들리는 시작도 화면 한 줄(len)
/// 안이면 같은 후보로 모인다. 후보의 `start_block`은 그 활동이 가장 자주 시작한 블록.
pub fn suggest_window(
    conn: &Connection,
    weekday: i64,
    start: i64,
    len: i64,
    today: chrono::NaiveDate,
) -> rusqlite::Result<SuggestionResult> {
    let len = len.max(1);
    let mut stmt = conn.prepare(
        "SELECT e.activity_id, e.label, e.span, e.date, COALESCE(c.color, a.color), e.start_block
         FROM events e JOIN activities a ON a.id = e.activity_id
         LEFT JOIN categories c ON c.id = a.category
         WHERE e.weekday = ?1 AND e.start_block >= ?2 AND e.start_block < ?3 AND e.deleted = 0",
    )?;
    let rows = stmt.query_map(params![weekday, start, start + len], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, i64>(5)?,
        ))
    })?;

    let mut accs: HashMap<String, Acc> = HashMap::new();
    for r in rows {
        let (activity_id, label, span, date, color, sb) = r?;
        let w = recency_weight(&date, today);
        let acc = accs.entry(activity_id).or_insert_with(|| Acc {
            label: label.clone(),
            color: color.clone(),
            score: 0.0,
            count: 0,
            spans: HashMap::new(),
            starts: HashMap::new(),
            last_date: date.clone(),
        });
        acc.score += w;
        acc.count += 1;
        let s = acc.spans.entry(span).or_insert((0, 0.0));
        s.0 += 1;
        s.1 += w;
        let st = acc.starts.entry(sb).or_insert((0, 0.0));
        st.0 += 1;
        st.1 += w;
        // 가장 최근에 본 라벨/날짜를 대표로 유지
        if date > acc.last_date {
            acc.last_date = date.clone();
            acc.label = label;
        }
    }

    let total: f64 = accs.values().map(|a| a.score).sum();
    let mut candidates: Vec<Candidate> = accs
        .into_iter()
        .map(|(activity_id, a)| {
            let span = best_span(&a.spans);
            let start_block = best_span(&a.starts);
            Candidate {
                activity_id,
                label: a.label,
                color: a.color,
                score: a.score,
                confidence: if total > 0.0 { a.score / total } else { 0.0 },
                span,
                start_block,
                count: a.count,
            }
        })
        .collect();

    // 점수 내림차순. 동점이면 등장 횟수로 안정 정렬.
    candidates.sort_by(|x, y| {
        y.score
            .partial_cmp(&x.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(y.count.cmp(&x.count))
    });

    let show = decide_show(&candidates, total);
    Ok(SuggestionResult { candidates, show })
}

/// 최빈값(span 또는 시작 블록). 동률이면 최근성 가중치가 큰 쪽.
fn best_span(spans: &HashMap<i64, (i64, f64)>) -> i64 {
    spans
        .iter()
        .max_by(|a, b| {
            a.1 .0
                .cmp(&b.1 .0)
                .then(a.1 .1.partial_cmp(&b.1 .1).unwrap_or(std::cmp::Ordering::Equal))
        })
        .map(|(span, _)| *span)
        .unwrap_or(1)
}

/// 임계값·우세도·노이즈컷을 모두 통과해야 기본 고스트를 띄운다.
fn decide_show(candidates: &[Candidate], total: f64) -> bool {
    let Some(top) = candidates.first() else {
        return false;
    };
    if total < MIN_TOTAL_WEIGHT || top.confidence < CONFIDENCE_THRESHOLD {
        return false;
    }
    match candidates.get(1) {
        Some(second) if second.score > 0.0 => top.score / second.score >= DOMINANCE_RATIO,
        _ => true, // 후보가 하나뿐이면 통과
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{init_schema, rebuild_stats, resolve_activity};
    use chrono::NaiveDate;

    fn mem_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        conn
    }

    /// label 의 일정을 (weekday, block, span) 에 date 로 하나 넣는다.
    fn insert(conn: &Connection, label: &str, weekday: i64, block: i64, span: i64, date: &str) {
        let aid = resolve_activity(conn, label).unwrap();
        conn.execute(
            "INSERT INTO events(id, date, weekday, start_block, span, activity_id, label, tags, source, updated_at, deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '[]', 'manual', 0, 0)",
            rusqlite::params![uuid::Uuid::new_v4().to_string(), date, weekday, block, span, aid, label],
        )
        .unwrap();
    }

    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 6, 23).unwrap() // 화요일
    }

    #[test]
    fn recurring_activity_is_suggested_with_its_span() {
        let conn = mem_db();
        // 최근 4주 월요일 블록 18 "팀 회의" 3칸
        for date in ["2026-06-01", "2026-06-08", "2026-06-15", "2026-06-22"] {
            insert(&conn, "팀 회의", 0, 18, 3, date);
        }
        rebuild_stats(&conn, today()).unwrap();

        let res = suggest_cell(&conn, 0, 18, today()).unwrap();
        assert!(res.show, "반복 패턴이면 고스트를 띄워야 함");
        let top = &res.candidates[0];
        assert_eq!(top.label, "팀 회의");
        assert_eq!(top.span, 3, "예측 지속시간은 최빈 span(3) 이어야 함");
        assert!(top.confidence > 0.9);
    }

    #[test]
    fn label_variants_merge_into_one_activity() {
        let conn = mem_db();
        // 표기 흔들림: "팀 회의" 와 "팀회의" 가 같은 활동으로 묶여야 함
        insert(&conn, "팀 회의", 0, 18, 2, "2026-06-08");
        insert(&conn, "팀회의", 0, 18, 2, "2026-06-15");
        insert(&conn, "팀 회의", 0, 18, 2, "2026-06-22");

        let res = suggest_cell(&conn, 0, 18, today()).unwrap();
        assert_eq!(res.candidates.len(), 1, "변형 라벨은 하나의 후보로 합쳐져야 함");
        assert_eq!(res.candidates[0].count, 3);
    }

    #[test]
    fn ambiguous_cell_is_not_shown() {
        let conn = mem_db();
        // 같은 칸에 서로 다른 활동이 한 번씩 → 우세도 부족, 고스트 비표시
        insert(&conn, "헬스", 2, 30, 2, "2026-06-16");
        insert(&conn, "장보기", 2, 30, 2, "2026-06-09");

        let res = suggest_cell(&conn, 2, 30, today()).unwrap();
        assert!(!res.show, "1·2등이 비슷하면 고스트를 띄우지 않아야 함");
        assert_eq!(res.candidates.len(), 2);
    }

    #[test]
    fn recency_outweighs_old_frequency() {
        let conn = mem_db();
        // 예전에 자주 했지만(8~12주 전) 최근엔 다른 활동이 자리잡은 경우
        for date in ["2026-03-30", "2026-04-06", "2026-04-13"] {
            insert(&conn, "예전루틴", 0, 20, 2, date);
        }
        for date in ["2026-06-08", "2026-06-15", "2026-06-22"] {
            insert(&conn, "새루틴", 0, 20, 2, date);
        }
        let res = suggest_cell(&conn, 0, 20, today()).unwrap();
        assert_eq!(res.candidates[0].label, "새루틴", "최근 습관이 더 무거워야 함");
    }

    /// 30분 시절 기록으로 나온 추천이 마이그레이션(30분 → 15분 → 5분) 뒤에도 같은
    /// 시각·길이로 그대로 나와야 한다(블록 번호와 span 만 여섯 배).
    #[test]
    fn suggestions_survive_block_migrations() {
        let conn = mem_db();
        conn.execute("UPDATE meta SET value = '1' WHERE key = 'schema_version'", [])
            .unwrap();
        // 30분 블록: 월 09:00(18) 팀 회의 90분(3칸), 월 12:00(24) 점심 60분(2칸)
        for date in ["2026-06-01", "2026-06-08", "2026-06-15", "2026-06-22"] {
            insert(&conn, "팀 회의", 0, 18, 3, date);
            insert(&conn, "점심", 0, 24, 2, date);
        }
        // 애매한 칸(고스트 비표시)도 비표시로 남아야 한다.
        insert(&conn, "헬스", 2, 36, 2, "2026-06-16");
        insert(&conn, "장보기", 2, 36, 2, "2026-06-09");

        let before_meet = suggest_cell(&conn, 0, 18, today()).unwrap();
        let before_lunch = suggest_cell(&conn, 0, 24, today()).unwrap();
        let before_amb = suggest_cell(&conn, 2, 36, today()).unwrap();

        crate::db::migrate(&conn).unwrap();
        rebuild_stats(&conn, today()).unwrap();

        for (before, wd, b5) in [(&before_meet, 0, 108), (&before_lunch, 0, 144), (&before_amb, 2, 216)] {
            let after = suggest_cell(&conn, wd, b5, today()).unwrap();
            assert_eq!(after.show, before.show);
            assert_eq!(after.candidates.len(), before.candidates.len());
            for (a, b) in after.candidates.iter().zip(&before.candidates) {
                assert_eq!(a.label, b.label);
                assert_eq!(a.span, b.span * 6, "길이(분)는 같아야 함");
                assert!((a.confidence - b.confidence).abs() < 1e-12);
                assert_eq!(a.count, b.count);
            }
        }
        let meet = suggest_cell(&conn, 0, 108, today()).unwrap();
        assert!(meet.show);
        assert_eq!(meet.candidates[0].label, "팀 회의");
        assert_eq!(meet.candidates[0].span, 18, "90분 = 5분 블록 18칸");
        // 옛 블록 번호(18 = 이제 01:30)에는 아무 추천도 남지 않는다.
        assert!(suggest_cell(&conn, 0, 18, today()).unwrap().candidates.is_empty());
    }

    #[test]
    fn empty_cell_yields_nothing() {
        let conn = mem_db();
        let res = suggest_cell(&conn, 4, 24, today()).unwrap();
        assert!(!res.show);
        assert!(res.candidates.is_empty());
    }

    /// 5분 저장: 09:00/09:05/09:10 에 흩어진 기록도 15분 구간으로 보면 한 후보로 모이고,
    /// 시작 시각은 가장 잦은 09:05 가 된다.
    #[test]
    fn jittered_starts_group_within_window() {
        let conn = mem_db();
        insert(&conn, "운동", 0, 108, 12, "2026-06-01"); // 09:00
        insert(&conn, "운동", 0, 109, 12, "2026-06-08"); // 09:05
        insert(&conn, "운동", 0, 109, 12, "2026-06-15"); // 09:05
        insert(&conn, "운동", 0, 110, 12, "2026-06-22"); // 09:10

        // 정확히 한 블록만 보면 흩어져서 약하다
        let exact = suggest_cell(&conn, 0, 108, today()).unwrap();
        assert_eq!(exact.candidates[0].count, 1);

        let res = suggest_window(&conn, 0, 108, 3, today()).unwrap();
        assert!(res.show);
        let top = &res.candidates[0];
        assert_eq!((top.label.as_str(), top.count, top.start_block, top.span), ("운동", 4, 109, 12));
        // 구간 밖(09:15~)은 섞이지 않는다
        assert!(suggest_window(&conn, 0, 111, 3, today()).unwrap().candidates.is_empty());
    }
}
