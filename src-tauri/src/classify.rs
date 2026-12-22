//! LLM 카테고리 분류 (선택 기능).
//!
//! - 자동 지정: 처음 보는 제목의 일정이 저장되면(save_event / llm_commit) 뒤에서
//!   그 활동의 카테고리를 고른다. 저장은 기다리지 않는다. 카테고리가 이미 있는
//!   활동은 건드리지 않고, 그사이 사용자가 직접 고른 값도 덮어쓰지 않는다.
//! - 한꺼번에 분류: 카테고리가 없는 활동 전체에 대해 제안만 돌려주고, 사용자가
//!   확인한 것만 `apply_activity_categories` 로 저장한다.
//! - 모델 답은 JSON 스키마의 enum 으로 "카테고리 이름 또는 없음"만 허용하고,
//!   여기서 다시 검증한다. 접속은 llm.rs 와 같이 loopback 만.

use crate::categories;
use crate::commands::{load_llm_settings, AppState};
use crate::llm::{self, LlmSettings};
use crate::models::{ActivityCategoryInput, CategoryDto, CategorySuggestion};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use tauri::{Emitter, Manager, State};

/// 모델이 "어느 카테고리에도 맞지 않음"을 고를 때 쓰는 값.
pub const NONE: &str = "없음";
/// 한 번에 묻는 제목 수. 작은 모델이 목록을 놓치지 않을 만큼만.
pub const BATCH: usize = 15;
/// 프롬프트에 넣는 사용자 자신의 분류 예 최대 개수.
const MAX_EXAMPLES: usize = 40;

/// 자동 지정이 끝났을 때 메인 창에 보내는 이벤트.
pub const EVENT: &str = "activity-categorized";

#[derive(Debug, Clone, Serialize)]
pub struct Categorized {
    pub activity_id: String,
    pub label: String,
    pub category_id: String,
    pub category_name: String,
}

// ── 프롬프트 / 스키마 (순수 함수) ─────────────────────────────

pub fn schema(cats: &[CategoryDto]) -> Value {
    let mut names: Vec<Value> = cats.iter().map(|c| json!(c.name)).collect();
    names.push(json!(NONE));
    json!({
        "type": "object",
        "properties": {
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "n": { "type": "integer" },
                        "category": { "type": "string", "enum": names }
                    },
                    "required": ["n", "category"]
                }
            }
        },
        "required": ["items"]
    })
}

pub fn system_prompt() -> String {
    format!(
        "너는 개인 일정의 제목을 카테고리로 나누는 분류기다.\n\
         규칙:\n\
         - 제목마다 '카테고리' 목록에서 하나를 고른다. 목록에 없는 이름은 쓰지 않는다.\n\
         - 확실하지 않거나 어느 것에도 맞지 않으면 \"{NONE}\"을 고른다. 억지로 고르지 않는다.\n\
         - '사용자의 기존 분류'가 있으면 그 기준을 따른다.\n\
         - 출력은 {{\"items\":[{{\"n\":번호,\"category\":\"이름\"}}]}} 형식의 JSON 하나뿐이고, 모든 번호를 한 번씩 낸다."
    )
}

pub fn user_prompt(titles: &[String], cats: &[CategoryDto], examples: &[(String, String)]) -> String {
    let mut s = String::from("카테고리:\n");
    for c in cats {
        s.push_str(&format!("- {}\n", c.name));
    }
    if !examples.is_empty() {
        s.push_str("\n사용자의 기존 분류:\n");
        for (t, c) in examples.iter().take(MAX_EXAMPLES) {
            s.push_str(&format!("- {t} → {c}\n"));
        }
    }
    s.push_str("\n분류할 제목:\n");
    for (i, t) in titles.iter().enumerate() {
        s.push_str(&format!("{}. {}\n", i + 1, t));
    }
    s
}

pub fn request_body(
    settings: &LlmSettings,
    titles: &[String],
    cats: &[CategoryDto],
    examples: &[(String, String)],
) -> Value {
    json!({
        "model": settings.model,
        "stream": false,
        "think": false,
        "format": schema(cats),
        "options": { "temperature": 0 },
        "messages": [
            { "role": "system", "content": system_prompt() },
            { "role": "user", "content": user_prompt(titles, cats, examples) }
        ]
    })
}

#[derive(Deserialize)]
struct RawItem {
    n: i64,
    category: String,
}
#[derive(Deserialize)]
struct RawOut {
    items: Vec<RawItem>,
}

/// 모델 답 → 제목 순서대로 카테고리 id (없음/잘못된 답은 None).
/// 범위 밖 번호·목록에 없는 이름은 버리고, 같은 번호가 두 번 오면 처음 것만 쓴다.
pub fn parse(content: &str, count: usize, cats: &[CategoryDto]) -> Result<Vec<Option<String>>, String> {
    let raw: RawOut =
        serde_json::from_str(content.trim()).map_err(|e| format!("분류 결과 형식 오류: {e}"))?;
    let by_name: HashMap<&str, &str> = cats.iter().map(|c| (c.name.as_str(), c.id.as_str())).collect();
    let mut out: Vec<Option<String>> = vec![None; count];
    let mut seen = vec![false; count];
    for it in raw.items {
        if it.n < 1 || it.n as usize > count {
            continue;
        }
        let i = it.n as usize - 1;
        if seen[i] {
            continue;
        }
        seen[i] = true;
        out[i] = by_name.get(it.category.trim()).map(|id| id.to_string());
    }
    Ok(out)
}

/// 제목 목록을 BATCH 개씩 나눠 묻는다. 한 묶음이 실패하면 전체를 실패로 돌린다.
pub fn classify(
    settings: &LlmSettings,
    titles: &[String],
    cats: &[CategoryDto],
    examples: &[(String, String)],
) -> Result<Vec<Option<String>>, String> {
    if !settings.enabled {
        return Err("로컬 LLM이 꺼져 있습니다. 설정에서 켜 주세요.".into());
    }
    if cats.is_empty() {
        return Err("카테고리가 없습니다. 설정 > 카테고리에서 먼저 만들어 주세요.".into());
    }
    let mut out = Vec::with_capacity(titles.len());
    for chunk in titles.chunks(BATCH) {
        let content = llm::chat(settings, &request_body(settings, chunk, cats, examples))?;
        out.extend(parse(&content, chunk.len(), cats)?);
    }
    Ok(out)
}

// ── DB 도우미 ──────────────────────────────────────────────

/// 사용자가 이미 분류한 활동(제목 → 카테고리 이름). 프롬프트의 예시로 쓴다.
pub fn examples(conn: &Connection) -> rusqlite::Result<Vec<(String, String)>> {
    let mut st = conn.prepare(
        "SELECT a.canonical, c.name FROM activities a JOIN categories c ON c.id = a.category
         ORDER BY a.canonical LIMIT ?1",
    )?;
    let rows = st.query_map(params![MAX_EXAMPLES as i64], |r| Ok((r.get(0)?, r.get(1)?)))?;
    rows.collect()
}

/// 카테고리가 없고 지워지지 않은 일정이 하나라도 있는 활동 (id, 제목).
pub fn uncategorized(conn: &Connection) -> rusqlite::Result<Vec<(String, String)>> {
    let mut st = conn.prepare(
        "SELECT a.id, a.canonical FROM activities a
         WHERE a.category IS NULL
           AND EXISTS (SELECT 1 FROM events e WHERE e.activity_id = a.id AND e.deleted = 0)
         ORDER BY a.canonical",
    )?;
    let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    rows.collect()
}

/// 자동 지정 결과를 저장한다. 그사이 카테고리가 생겼으면(사용자가 직접 고름) 건드리지 않는다.
/// 반환: 실제로 바뀌었는지.
pub fn apply_if_unset(conn: &Connection, activity_id: &str, category_id: &str) -> rusqlite::Result<bool> {
    let n = conn.execute(
        "UPDATE activities SET category = ?2
         WHERE id = ?1 AND category IS NULL
           AND EXISTS (SELECT 1 FROM categories WHERE id = ?2)",
        params![activity_id, category_id],
    )?;
    Ok(n > 0)
}

// ── 자동 지정 (뒤에서) ─────────────────────────────────────

/// 새로 생긴 활동들의 카테고리를 뒤에서 고른다. 설정이 꺼져 있으면 아무것도 하지 않는다.
/// 실패는 로그만 남긴다(제목 같은 일정 내용은 로그에 쓰지 않는다).
pub fn spawn_auto(app: tauri::AppHandle, activity_ids: Vec<String>) {
    if activity_ids.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        if let Err(e) = run_auto(&app, &activity_ids) {
            log::warn!("카테고리 자동 지정 실패: {e}");
        }
    });
}

fn run_auto(app: &tauri::AppHandle, activity_ids: &[String]) -> Result<(), String> {
    let state = app.state::<AppState>();
    // 1) 준비: DB 잠금은 LLM 을 기다리는 동안 쥐지 않는다.
    let (settings, cats, examples, targets) = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        let settings = load_llm_settings(&conn);
        if !(settings.enabled && settings.auto_category) {
            return Ok(());
        }
        let cats = categories::list(&conn).map_err(|e| e.to_string())?;
        if cats.is_empty() {
            return Ok(());
        }
        let mut targets = Vec::new();
        for id in activity_ids {
            let row: Option<String> = conn
                .query_row(
                    "SELECT canonical FROM activities WHERE id = ?1 AND category IS NULL",
                    params![id],
                    |r| r.get(0),
                )
                .ok();
            if let Some(label) = row {
                targets.push((id.clone(), label));
            }
        }
        let examples = examples(&conn).map_err(|e| e.to_string())?;
        (settings, cats, examples, targets)
    };
    if targets.is_empty() {
        return Ok(());
    }
    // 2) LLM
    let titles: Vec<String> = targets.iter().map(|t| t.1.clone()).collect();
    let picks = classify(&settings, &titles, &cats, &examples)?;
    // 3) 저장 + 알림
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    for ((aid, label), pick) in targets.into_iter().zip(picks) {
        let Some(cid) = pick else { continue };
        if apply_if_unset(&conn, &aid, &cid).map_err(|e| e.to_string())? {
            let name = cats.iter().find(|c| c.id == cid).map(|c| c.name.clone()).unwrap_or_default();
            let _ = app.emit(
                EVENT,
                Categorized { activity_id: aid, label, category_id: cid, category_name: name },
            );
        }
    }
    Ok(())
}

// ── 한꺼번에 분류 (커맨드) ─────────────────────────────────

/// 카테고리가 없는 활동 전체에 대한 제안. 저장하지 않는다.
#[tauri::command]
pub async fn llm_suggest_categories(
    state: State<'_, AppState>,
) -> Result<Vec<CategorySuggestion>, String> {
    let (settings, cats, examples, targets) = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        (
            load_llm_settings(&conn),
            categories::list(&conn).map_err(|e| e.to_string())?,
            examples(&conn).map_err(|e| e.to_string())?,
            uncategorized(&conn).map_err(|e| e.to_string())?,
        )
    };
    if targets.is_empty() {
        return Ok(vec![]);
    }
    let titles: Vec<String> = targets.iter().map(|t| t.1.clone()).collect();
    let picks = tauri::async_runtime::spawn_blocking(move || {
        classify(&settings, &titles, &cats, &examples)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(targets
        .into_iter()
        .zip(picks)
        .map(|((activity_id, label), category_id)| CategorySuggestion { activity_id, label, category_id })
        .collect())
}

/// 사용자가 확인한 분류를 한 번에 저장한다(하나라도 틀리면 아무것도 저장하지 않음).
#[tauri::command]
pub fn apply_activity_categories(
    window: tauri::WebviewWindow,
    state: State<AppState>,
    items: Vec<ActivityCategoryInput>,
) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let r = apply_all(&conn, &items);
    drop(conn);
    crate::widget::changed_by(&window);
    r
}

pub fn apply_all(conn: &Connection, items: &[ActivityCategoryInput]) -> Result<usize, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for it in items {
        categories::assign_category(&tx, &it.activity_id, it.category_id.as_deref())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(items.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{init_schema, resolve_activity};

    fn cats() -> Vec<CategoryDto> {
        ["업무", "공부", "운동"]
            .iter()
            .enumerate()
            .map(|(i, n)| CategoryDto { id: format!("c{i}"), name: n.to_string(), color: "#000000".into(), sort: i as i64 })
            .collect()
    }

    #[test]
    fn schema_only_allows_category_names_or_none() {
        let s = schema(&cats());
        let e = &s["properties"]["items"]["items"]["properties"]["category"]["enum"];
        assert_eq!(e, &json!(["업무", "공부", "운동", NONE]));
    }

    #[test]
    fn prompt_lists_numbered_titles_and_user_examples() {
        let p = user_prompt(&["영어 공부".into(), "헬스".into()], &cats(), &[("팀 회의".into(), "업무".into())]);
        assert!(p.contains("1. 영어 공부\n2. 헬스"));
        assert!(p.contains("- 팀 회의 → 업무"));
    }

    #[test]
    fn parse_maps_names_and_drops_bad_answers() {
        let out = parse(
            r#"{"items":[{"n":1,"category":"공부"},{"n":2,"category":"없음"},{"n":3,"category":"여행"},
               {"n":1,"category":"업무"},{"n":9,"category":"운동"}]}"#,
            4,
            &cats(),
        )
        .unwrap();
        assert_eq!(out, vec![Some("c1".into()), None, None, None]);
        assert!(parse("not json", 1, &cats()).is_err());
    }

    #[test]
    fn disabled_or_no_categories_never_calls_out() {
        let off = LlmSettings { base_url: "http://127.0.0.1:1".into(), ..Default::default() };
        assert!(classify(&off, &["a".into()], &cats(), &[]).unwrap_err().contains("꺼져"));
        let on = LlmSettings { enabled: true, ..off };
        assert!(classify(&on, &["a".into()], &[], &[]).unwrap_err().contains("카테고리가 없"));
    }

    #[test]
    fn auto_apply_never_overwrites_a_user_choice() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let list = categories::list(&conn).unwrap();
        let (work, study) = (&list[0].id, &list[1].id);
        let a = resolve_activity(&conn, "영어 공부").unwrap();
        // 사용자가 먼저 골랐다면 자동 결과는 버린다
        categories::assign_category(&conn, &a, Some(work)).unwrap();
        assert!(!apply_if_unset(&conn, &a, study).unwrap());
        // 비어 있으면 붙고, 없는 카테고리는 붙지 않는다
        let b = resolve_activity(&conn, "수학").unwrap();
        assert!(!apply_if_unset(&conn, &b, "nope").unwrap());
        assert!(apply_if_unset(&conn, &b, study).unwrap());
        let got: Option<String> =
            conn.query_row("SELECT category FROM activities WHERE id = ?1", params![b], |r| r.get(0)).unwrap();
        assert_eq!(got.as_deref(), Some(study.as_str()));
    }

    #[test]
    fn uncategorized_skips_activities_without_live_events_and_apply_is_atomic() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let study = categories::list(&conn).unwrap()[1].id.clone();
        let a = resolve_activity(&conn, "영어").unwrap();
        let _orphan = resolve_activity(&conn, "옛 일정").unwrap();
        conn.execute(
            "INSERT INTO events(id,date,weekday,start_block,span,activity_id,label,tags,source,updated_at,important,deleted)
             VALUES ('e1','2026-12-21',0,108,12,?1,'영어','[]','manual',0,0,0)",
            params![a],
        )
        .unwrap();
        assert_eq!(uncategorized(&conn).unwrap(), vec![(a.clone(), "영어".to_string())]);

        let bad = [
            ActivityCategoryInput { activity_id: a.clone(), category_id: Some(study.clone()) },
            ActivityCategoryInput { activity_id: "없는 활동".into(), category_id: Some(study.clone()) },
        ];
        assert!(apply_all(&conn, &bad).is_err());
        assert_eq!(uncategorized(&conn).unwrap().len(), 1, "실패하면 아무것도 바뀌지 않는다");
        assert_eq!(apply_all(&conn, &bad[..1]).unwrap(), 1);
        assert!(uncategorized(&conn).unwrap().is_empty());
    }

    /// 실제 Ollama 로 분류해 보는 수동 테스트(기본 제외).
    /// `cargo test live_classify -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_classify() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let cats = categories::list(&conn).unwrap();
        let s = LlmSettings { enabled: true, ..Default::default() };
        let titles: Vec<String> = [
            "영어 공부", "헬스", "팀 회의", "C++ 코테 연습", "자소서", "점심", "산책", "넷플릭스",
            "장보기", "아침", "반포 과외", "보고서 작성", "요가", "낮잠", "치과",
        ]
        .iter()
        .map(|t| t.to_string())
        .collect();
        let t0 = std::time::Instant::now();
        let out = classify(&s, &titles, &cats, &[]).unwrap();
        println!("{:.1}s", t0.elapsed().as_secs_f64());
        for (t, c) in titles.iter().zip(out) {
            let name = c.and_then(|id| cats.iter().find(|x| x.id == id).map(|x| x.name.clone()));
            println!("  {t} → {}", name.unwrap_or_else(|| NONE.into()));
        }
    }
}
