//! 카테고리와 활동 색 — 활동(같은 라벨의 일정 묶음)에 카테고리나 색을 붙인다.
//!
//! 표시 색은 "활동의 카테고리 색, 없으면 활동 자체의 색"이다(commands.rs 의
//! EVENT_SELECT). 카테고리를 지우면 그 카테고리의 활동은 카테고리 없음으로
//! 돌아가고 자기 색으로 보인다. 일정(events)은 건드리지 않는다.

use crate::commands::AppState;
use crate::models::{CategoryDto, SaveCategoryInput};
use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;

const MAX_NAME: usize = 20;

fn map_err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// "#rrggbb" 만 받는다(CSS 에 그대로 들어가므로 다른 문자열은 막는다).
pub fn valid_color(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit())
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<CategoryDto>> {
    let mut stmt = conn.prepare("SELECT id, name, color, sort FROM categories ORDER BY sort, name")?;
    let rows = stmt.query_map([], |r| {
        Ok(CategoryDto { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, sort: r.get(3)? })
    })?;
    rows.collect()
}

pub fn save(conn: &Connection, input: &SaveCategoryInput) -> Result<CategoryDto, String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("카테고리 이름이 비어 있습니다".into());
    }
    if name.chars().count() > MAX_NAME {
        return Err(format!("카테고리 이름은 {MAX_NAME}자까지입니다"));
    }
    if !valid_color(&input.color) {
        return Err(format!("색 형식이 잘못됐습니다: {}", input.color));
    }
    let clash: Option<String> = conn
        .query_row(
            "SELECT id FROM categories WHERE name = ?1 AND id <> COALESCE(?2, '')",
            params![name, input.id],
            |r| r.get(0),
        )
        .optional()
        .map_err(map_err)?;
    if clash.is_some() {
        return Err(format!("같은 이름의 카테고리가 이미 있습니다: {name}"));
    }
    let id = match &input.id {
        Some(id) => {
            let n = conn
                .execute(
                    "UPDATE categories SET name = ?2, color = ?3 WHERE id = ?1",
                    params![id, name, input.color],
                )
                .map_err(map_err)?;
            if n == 0 {
                return Err("해당 카테고리를 찾을 수 없습니다".into());
            }
            id.clone()
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO categories(id, name, color, sort)
                 VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(sort), -1) + 1 FROM categories))",
                params![id, name, input.color],
            )
            .map_err(map_err)?;
            id
        }
    };
    conn.query_row(
        "SELECT id, name, color, sort FROM categories WHERE id = ?1",
        params![id],
        |r| Ok(CategoryDto { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, sort: r.get(3)? }),
    )
    .map_err(map_err)
}

/// 카테고리를 지우고, 그 카테고리였던 활동은 카테고리 없음으로 되돌린다(한 트랜잭션).
pub fn delete(conn: &Connection, id: &str) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(map_err)?;
    tx.execute("UPDATE activities SET category = NULL WHERE category = ?1", params![id])
        .map_err(map_err)?;
    let n = tx.execute("DELETE FROM categories WHERE id = ?1", params![id]).map_err(map_err)?;
    if n == 0 {
        return Err("해당 카테고리를 찾을 수 없습니다".into());
    }
    tx.commit().map_err(map_err)
}

/// 활동에 카테고리를 붙이거나(Some) 뗀다(None).
pub fn assign_category(
    conn: &Connection,
    activity_id: &str,
    category_id: Option<&str>,
) -> Result<(), String> {
    if let Some(cid) = category_id {
        let ok: Option<i64> = conn
            .query_row("SELECT 1 FROM categories WHERE id = ?1", params![cid], |r| r.get(0))
            .optional()
            .map_err(map_err)?;
        if ok.is_none() {
            return Err("해당 카테고리를 찾을 수 없습니다".into());
        }
    }
    let n = conn
        .execute(
            "UPDATE activities SET category = ?2 WHERE id = ?1",
            params![activity_id, category_id],
        )
        .map_err(map_err)?;
    if n == 0 {
        return Err("해당 활동을 찾을 수 없습니다".into());
    }
    Ok(())
}

/// 활동 자체의 색(카테고리가 없을 때 보이는 색)을 바꾼다.
pub fn assign_color(conn: &Connection, activity_id: &str, color: &str) -> Result<(), String> {
    if !valid_color(color) {
        return Err(format!("색 형식이 잘못됐습니다: {color}"));
    }
    let n = conn
        .execute("UPDATE activities SET color = ?2 WHERE id = ?1", params![activity_id, color])
        .map_err(map_err)?;
    if n == 0 {
        return Err("해당 활동을 찾을 수 없습니다".into());
    }
    Ok(())
}

// ── Tauri 커맨드 ────────────────────────────────────────────

#[tauri::command]
pub fn list_categories(state: State<AppState>) -> Result<Vec<CategoryDto>, String> {
    let conn = state.db.lock().map_err(map_err)?;
    list(&conn).map_err(map_err)
}

#[tauri::command]
pub fn save_category(
    window: tauri::WebviewWindow,
    state: State<AppState>,
    input: SaveCategoryInput,
) -> Result<CategoryDto, String> {
    let conn = state.db.lock().map_err(map_err)?;
    let r = save(&conn, &input);
    drop(conn);
    crate::widget::changed_by(&window);
    r
}

#[tauri::command]
pub fn delete_category(window: tauri::WebviewWindow, state: State<AppState>, id: String) -> Result<(), String> {
    let conn = state.db.lock().map_err(map_err)?;
    let r = delete(&conn, &id);
    drop(conn);
    crate::widget::changed_by(&window);
    r
}

#[tauri::command]
pub fn set_activity_category(
    window: tauri::WebviewWindow,
    state: State<AppState>,
    activity_id: String,
    category_id: Option<String>,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(map_err)?;
    let r = assign_category(&conn, &activity_id, category_id.as_deref());
    drop(conn);
    crate::widget::changed_by(&window);
    r
}

#[tauri::command]
pub fn set_activity_color(
    window: tauri::WebviewWindow,
    state: State<AppState>,
    activity_id: String,
    color: String,
) -> Result<(), String> {
    let conn = state.db.lock().map_err(map_err)?;
    let r = assign_color(&conn, &activity_id, &color);
    drop(conn);
    crate::widget::changed_by(&window);
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{init_schema, resolve_activity, DEFAULT_CATEGORIES};

    fn mem_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        conn
    }

    fn input(id: Option<&str>, name: &str, color: &str) -> SaveCategoryInput {
        SaveCategoryInput { id: id.map(Into::into), name: name.into(), color: color.into() }
    }

    fn color_of(conn: &Connection, aid: &str) -> (Option<String>, Option<String>) {
        conn.query_row(
            "SELECT COALESCE(c.color, a.color), c.id FROM activities a
             LEFT JOIN categories c ON c.id = a.category WHERE a.id = ?1",
            params![aid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    }

    #[test]
    fn new_db_has_default_categories_in_order() {
        let conn = mem_db();
        let names: Vec<_> = list(&conn).unwrap().into_iter().map(|c| c.name).collect();
        let want: Vec<_> = DEFAULT_CATEGORIES.iter().map(|(n, _)| n.to_string()).collect();
        assert_eq!(names, want);
        // 다시 불러도 두 번 넣지 않는다.
        crate::db::seed_default_categories(&conn).unwrap();
        assert_eq!(list(&conn).unwrap().len(), DEFAULT_CATEGORIES.len());
    }

    #[test]
    fn save_validates_and_appends() {
        let conn = mem_db();
        assert!(save(&conn, &input(None, "  ", "#112233")).is_err());
        assert!(save(&conn, &input(None, "독서", "red")).is_err());
        assert!(save(&conn, &input(None, "독서", "#11223g")).is_err());
        assert!(save(&conn, &input(None, "업무", "#112233")).unwrap_err().contains("이미"));
        let c = save(&conn, &input(None, " 독서 ", "#112233")).unwrap();
        assert_eq!((c.name.as_str(), c.sort), ("독서", DEFAULT_CATEGORIES.len() as i64));
        let r = save(&conn, &input(Some(&c.id), "책", "#445566")).unwrap();
        assert_eq!((r.name.as_str(), r.color.as_str(), r.sort), ("책", "#445566", c.sort));
        // 자기 이름 그대로 저장하는 건 충돌이 아니다.
        assert!(save(&conn, &input(Some(&c.id), "책", "#445566")).is_ok());
        assert!(save(&conn, &input(Some("nope"), "x", "#445566")).is_err());
    }

    #[test]
    fn category_color_wins_and_delete_falls_back() {
        let conn = mem_db();
        let aid = resolve_activity(&conn, "팀 회의").unwrap();
        let (own, cat) = color_of(&conn, &aid);
        assert!(cat.is_none());
        let own = own.unwrap();

        let work = list(&conn).unwrap().into_iter().find(|c| c.name == "업무").unwrap();
        assign_category(&conn, &aid, Some(&work.id)).unwrap();
        assert_eq!(color_of(&conn, &aid), (Some(work.color.clone()), Some(work.id.clone())));

        delete(&conn, &work.id).unwrap();
        assert_eq!(color_of(&conn, &aid), (Some(own), None));
        assert!(delete(&conn, &work.id).is_err());
    }

    #[test]
    fn activity_color_and_category_checks() {
        let conn = mem_db();
        let aid = resolve_activity(&conn, "운동").unwrap();
        assign_color(&conn, &aid, "#a3abbd").unwrap();
        assert_eq!(color_of(&conn, &aid).0.as_deref(), Some("#a3abbd"));
        assert!(assign_color(&conn, &aid, "url(x)").is_err());
        assert!(assign_color(&conn, "nope", "#a3abbd").is_err());
        assert!(assign_category(&conn, &aid, Some("nope")).is_err());
        assign_category(&conn, &aid, None).unwrap();
    }
}
