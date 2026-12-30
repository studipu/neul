// Rust DTO와 1:1 대응하는 프론트 타입.

export interface EventDto {
  id: string;
  date: string; // YYYY-MM-DD
  weekday: number; // 0=월 .. 6=일
  start_block: number; // 0..95 (15분 블록)
  span: number;
  activity_id: string;
  label: string;
  tags: string[];
  /** 표시 색: 활동의 카테고리 색, 없으면 활동 자체의 색 */
  color: string | null;
  /** 활동의 카테고리 id */
  category_id: string | null;
  source: string;
  updated_at: number;
  important: boolean;
}

export interface SaveEventInput {
  id?: string;
  date: string;
  start_block: number;
  span: number;
  label: string;
  tags?: string[];
  source?: string;
  important?: boolean;
}

export interface DayNoteDto {
  date: string; // YYYY-MM-DD
  text: string;
}

export interface Candidate {
  activity_id: string;
  label: string;
  color: string | null;
  score: number;
  confidence: number;
  span: number;
  /** 예측 시작 블록(조회한 줄 안에서 가장 자주 시작한 블록) */
  start_block: number;
  count: number;
}

export interface SuggestionResult {
  candidates: Candidate[];
  show: boolean;
}

export interface CategoryDto {
  id: string;
  name: string;
  color: string;
  sort: number;
}

export interface ActivityDto {
  id: string;
  canonical: string;
  color: string | null;
  category: string | null;
}

// ── 로컬 LLM (선택 기능) ──────────────────────────────────────

export interface LlmSettings {
  enabled: boolean;
  base_url: string;
  model: string;
  timeout_secs: number;
  /** 처음 보는 제목의 일정에 LLM 이 카테고리를 붙인다. */
  auto_category: boolean;
}

/** LLM 한꺼번에 분류의 제안 한 줄 (category_id 가 null 이면 "없음"). */
export interface CategorySuggestion {
  activity_id: string;
  label: string;
  category_id: string | null;
}

/** 자동 지정이 끝났을 때 오는 이벤트(activity-categorized)의 내용. */
export interface Categorized {
  activity_id: string;
  label: string;
  category_id: string;
  category_name: string;
}

export interface LlmStatus {
  enabled: boolean;
  reachable: boolean;
  model: string;
  model_installed: boolean;
  models: string[];
  error: string | null;
  /** 이 컴퓨터에 Ollama 가 있는지(꺼져 있어도 true) */
  installed: boolean;
  /** 모델을 받는 중이면 바이트 수 */
  pulling: { completed: number; total: number } | null;
  pull_error: string | null;
}

/** LLM 이 낸 후보 하나(검증 결과 포함). error 가 있으면 저장 불가. */
export interface LlmCandidate {
  date: string;
  weekday: number | null;
  start: string;
  duration_minutes: number;
  label: string;
  start_block: number | null;
  span: number | null;
  end: string | null;
  error: string | null;
}

export interface LlmCommitItem {
  date: string;
  start_block: number;
  span: number;
  label: string;
}

/** DB를 열 수 없는 이유(Rust db::OpenError). */
export type OpenError =
  | { kind: "too_new"; found: number; supported: number }
  | { kind: "corrupt"; detail: string }
  | { kind: "failed"; detail: string };

export interface StartupStatus {
  ok: boolean;
  error: OpenError | null;
  db_path: string;
  backup_dir: string;
}

export interface BackupInfo {
  name: string;
  kind: "daily" | "migration" | "manual" | "before_restore" | "before_import";
  size: number;
  /** epoch ms */
  modified: number;
}

/** 설정 > 구글 캘린더 연동 상태 (비밀 값은 오지 않는다). */
export interface GcalStatus {
  client_id: string;
  has_secret: boolean;
  connected: boolean;
  sync_from: string;
  calendar_ready: boolean;
  last_sync_at: number | null;
  last_error: string | null;
  /** 로그인이 만료돼 다시 연결해야 한다(연결은 유지된 상태) */
  needs_reconnect: boolean;
  pending: number;
  syncing: boolean;
}

/** Claude 연결에서 허용한 범위: 꺼짐 · 추가만 · 추가와 조회 */
export type McpAccess = "off" | "add" | "read";

export interface McpStatus {
  access: McpAccess;
  command: string;
}
