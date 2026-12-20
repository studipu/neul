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
    /// 0..95 (15분 단위 블록 인덱스, time.rs 참조)
    pub start_block: i64,
    /// 차지하는 15분 블록 수
    pub span: i64,
    pub activity_id: String,
    /// 표시용 원문 라벨
    pub label: String,
    pub tags: Vec<String>,
    pub color: Option<String>,
    /// autocomplete | manual | llm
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
