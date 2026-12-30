//! 데이터 전송 객체(DTO)와 도메인 타입.
//!
//! 설계 원칙: `events`가 유일한 진실(원본), 통계 테이블은 재생성 가능한 캐시.

use serde::{Deserialize, Serialize};

/// 저장된 일정 한 칸(혹은 span으로 묶인 블록 묶음).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EventDto {
    pub id: String,
    /// YYYY-MM-DD
    pub date: String,
    /// 0=월 .. 6=일 (date에서 파생)
    pub weekday: i64,
    /// 0..287 (5분 단위 블록 인덱스, time.rs 참조)
    pub start_block: i64,
    /// 차지하는 5분 블록 수
    pub span: i64,
    pub activity_id: String,
    /// 표시용 원문 라벨
    pub label: String,
    pub tags: Vec<String>,
    /// 표시 색: 활동의 카테고리 색, 카테고리가 없으면 활동 자체의 색
    pub color: Option<String>,
    /// 활동의 카테고리 id (없으면 None)
    pub category_id: Option<String>,
    /// autocomplete | manual | llm | quick | import | mcp
    pub source: String,
    pub updated_at: i64,
    /// 중요 표시(⭐)
    pub important: bool,
}

/// 프론트에서 일정을 저장할 때 들어오는 입력.
/// `id`가 있으면 수정, 없으면 신규.
#[derive(Debug, Clone, Deserialize)]
pub struct SaveEventInput {
    pub id: Option<String>,
    pub date: String,
    pub start_block: i64,
    pub span: i64,
    pub label: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default = "default_source")]
    pub source: String,
    /// 없으면 false. 수정 시엔 프론트가 기존 값을 함께 보낸다.
    #[serde(default)]
    pub important: bool,
}

fn default_source() -> String {
    "manual".to_string()
}

/// 날짜별 메모.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DayNoteDto {
    /// YYYY-MM-DD
    pub date: String,
    pub text: String,
}

/// 메모 저장 입력.
#[derive(Debug, Clone, Deserialize)]
pub struct SaveDayNoteInput {
    pub date: String,
    pub text: String,
}

/// 정규화된 활동.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActivityDto {
    pub id: String,
    pub canonical: String,
    pub color: Option<String>,
    pub category: Option<String>,
}

/// 카테고리 — 활동 여러 개를 한 색으로 묶는다.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CategoryDto {
    pub id: String,
    pub name: String,
    pub color: String,
    pub sort: i64,
}

/// 카테고리 저장 입력. `id`가 있으면 수정, 없으면 새로 만든다(맨 뒤에 붙음).
#[derive(Debug, Clone, Deserialize)]
pub struct SaveCategoryInput {
    pub id: Option<String>,
    pub name: String,
    pub color: String,
}

/// 패턴 엔진이 내놓는 후보 하나.
#[derive(Debug, Clone, Serialize)]
pub struct Candidate {
    pub activity_id: String,
    pub label: String,
    pub color: Option<String>,
    /// 누적 최근성 가중 점수
    pub score: f64,
    /// 0.0~1.0, 전체 후보 점수 합 대비 비중
    pub confidence: f64,
    /// 예측 지속시간(블록 수) = 최빈값
    pub span: i64,
    /// 예측 시작 블록 = 조회 구간 안에서 가장 자주 시작한 블록
    pub start_block: i64,
    /// 과거 등장 횟수
    pub count: i64,
}

/// 한 칸에 대한 추천 결과.
#[derive(Debug, Clone, Serialize)]
pub struct SuggestionResult {
    /// 점수 내림차순 후보 목록 (←→ 로 순환)
    pub candidates: Vec<Candidate>,
    /// 임계값을 넘어 기본적으로 고스트를 띄울지 여부
    pub show: bool,
}

/// 자연어 입력에서 사용자가 확인한 일정 하나(저장 요청).
#[derive(Debug, Clone, Deserialize)]
pub struct LlmCommitItem {
    pub date: String,
    pub start_block: i64,
    pub span: i64,
    pub label: String,
}

/// LLM 한꺼번에 분류의 제안 한 줄 (category_id 가 None 이면 "없음").
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CategorySuggestion {
    pub activity_id: String,
    pub label: String,
    pub category_id: Option<String>,
}

/// 사용자가 확인한 분류 한 줄 (None 이면 카테고리를 뗀다).
#[derive(Debug, Clone, Deserialize)]
pub struct ActivityCategoryInput {
    pub activity_id: String,
    pub category_id: Option<String>,
}

/// 설정 화면의 구글 캘린더 연동 상태 (비밀 값은 담지 않는다).
#[derive(Debug, Clone, Serialize)]
pub struct GcalStatus {
    pub client_id: String,
    pub has_secret: bool,
    pub connected: bool,
    pub sync_from: String,
    pub calendar_ready: bool,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
    /// 로그인이 만료돼 다시 연결해야 한다(연결은 유지된 상태).
    pub needs_reconnect: bool,
    /// 아직 구글에 반영하지 못한 추가·수정·삭제 수.
    pub pending: usize,
    pub syncing: bool,
}
