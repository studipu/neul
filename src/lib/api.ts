// Tauri 커맨드 타입드 래퍼.

import { invoke } from "@tauri-apps/api/core";
import type {
  ActivityDto,
  BackupInfo,
  Candidate,
  CategoryDto,
  CategorySuggestion,
  DayNoteDto,
  EventDto,
  GcalStatus,
  LlmCandidate,
  LlmCommitItem,
  LlmSettings,
  LlmStatus,
  McpAccess,
  McpStatus,
  SaveEventInput,
  StartupStatus,
  SuggestionResult,
} from "../types";

export function getWeek(weekStart: string): Promise<EventDto[]> {
  return invoke("get_week", { weekStart });
}

/** 기간(from..=to)의 일정 — 월간 달력용, 최대 62일. */
export function getRange(from: string, to: string): Promise<EventDto[]> {
  return invoke("get_range", { from, to });
}

export function saveEvent(input: SaveEventInput): Promise<EventDto> {
  return invoke("save_event", { input });
}

export function deleteEvent(id: string): Promise<void> {
  return invoke("delete_event", { id });
}

/** `window`: 화면 한 줄의 블록 수 — 줄 안에서 조금씩 다르게 시작한 기록을 묶는다. */
export function getSuggestion(
  weekday: number,
  block: number,
  window = 1
): Promise<SuggestionResult> {
  return invoke("get_suggestion", { weekday, block, window });
}

export function getDaySuggestions(
  weekday: number
): Promise<Record<string, Candidate>> {
  return invoke("get_day_suggestions", { weekday });
}

export function listActivities(): Promise<ActivityDto[]> {
  return invoke("list_activities");
}

export function listCategories(): Promise<CategoryDto[]> {
  return invoke("list_categories");
}

export function saveCategory(input: {
  id?: string;
  name: string;
  color: string;
}): Promise<CategoryDto> {
  return invoke("save_category", { input });
}

export function deleteCategory(id: string): Promise<void> {
  return invoke("delete_category", { id });
}

/** 활동(같은 라벨의 일정 전체)에 카테고리를 붙이거나(null이면) 뗀다. */
export function setActivityCategory(
  activityId: string,
  categoryId: string | null
): Promise<void> {
  return invoke("set_activity_category", { activityId, categoryId });
}

/** 활동 자체의 색(카테고리가 없을 때 보이는 색). */
export function setActivityColor(activityId: string, color: string): Promise<void> {
  return invoke("set_activity_color", { activityId, color });
}

export function getDayNotes(weekStart: string): Promise<DayNoteDto[]> {
  return invoke("get_day_notes", { weekStart });
}

export function saveDayNote(input: {
  date: string;
  text: string;
}): Promise<void> {
  return invoke("save_day_note", { input });
}

// ── 로컬 LLM (선택 기능). 실패는 모두 사람이 읽을 수 있는 문자열로 reject 된다. ──

export function llmGetSettings(): Promise<LlmSettings> {
  return invoke("llm_get_settings");
}

export function llmSaveSettings(settings: LlmSettings): Promise<LlmSettings> {
  return invoke("llm_save_settings", { settings });
}

export function llmStatus(): Promise<LlmStatus> {
  return invoke("llm_status");
}

/** 자연어 -> 검증된 후보(저장하지 않음). */
export function llmParse(text: string): Promise<LlmCandidate[]> {
  return invoke("llm_parse", { text });
}

/** 꺼져 있는 Ollama 를 켜고 모델을 미리 올려 둔다. 응답할 때까지 기다린다. */
export function llmStart(): Promise<void> {
  return invoke("llm_start");
}

/** Ollama 공식 내려받기 페이지를 브라우저로 연다. */
export function llmOpenDownload(): Promise<void> {
  return invoke("llm_open_download");
}

/** 모델 받기를 뒤에서 시작한다. 진행 상황은 llmStatus().pulling. */
export function llmPull(): Promise<void> {
  return invoke("llm_pull");
}

export function llmPullCancel(): Promise<void> {
  return invoke("llm_pull_cancel");
}

/** 확인한 후보 저장(source='llm'). 하나라도 틀리면 아무것도 저장하지 않는다. */
export function llmCommit(items: LlmCommitItem[]): Promise<EventDto[]> {
  return invoke("llm_commit", { items });
}

/** 카테고리가 없는 활동 전체에 대한 LLM 제안(저장하지 않음). */
export function llmSuggestCategories(): Promise<CategorySuggestion[]> {
  return invoke("llm_suggest_categories");
}

/** 확인한 분류를 한 번에 저장한다(하나라도 틀리면 아무것도 저장하지 않음). */
export function applyActivityCategories(
  items: { activity_id: string; category_id: string | null }[]
): Promise<number> {
  return invoke("apply_activity_categories", { items });
}

// ── 시작 상태 / 복구 ──────────────────────────────────────────

export function startupStatus(): Promise<StartupStatus> {
  return invoke("startup_status");
}

export function listBackups(): Promise<BackupInfo[]> {
  return invoke("list_backups");
}

/** 성공하면 앱이 다시 시작되므로 돌아오지 않는다. */
export function restoreBackup(name: string): Promise<void> {
  return invoke("restore_backup", { name });
}

export function backupNow(): Promise<void> {
  return invoke("backup_now");
}

/** 확인한 일정을 한 번에 저장한다(하나라도 틀리면 아무것도 저장하지 않음). 저장한 id 들을 돌려준다. */
export function importEvents(items: LlmCommitItem[]): Promise<string[]> {
  return invoke("import_events", { items });
}

/** 방금 가져온 일정을 지운다. */
export function cancelImport(ids: string[]): Promise<void> {
  return invoke("cancel_import", { ids });
}

/** 모든 일정을 다운로드 폴더에 파일로 만든다. */
export function exportEvents(format: "csv" | "ics"): Promise<{ name: string; count: number }> {
  return invoke("export_events", { format });
}

export function openFolder(which: "data" | "backups" | "logs" | "downloads"): Promise<void> {
  return invoke("open_folder", { which });
}

export function restartApp(): Promise<void> {
  return invoke("restart_app");
}

export function autostartGet(): Promise<boolean> {
  return invoke("autostart_get");
}

/** 바뀐 뒤의 실제 상태를 돌려준다. */
export function autostartSet(enabled: boolean): Promise<boolean> {
  return invoke("autostart_set", { enabled });
}

/** 메뉴 막대 아이콘 옆에 일정을 보이는가. */
export function menubarGet(): Promise<boolean> {
  return invoke("menubar_get");
}

export function menubarSet(enabled: boolean): Promise<boolean> {
  return invoke("menubar_set", { enabled });
}

/** Claude 연결(MCP)에서 허용한 범위와, Claude 에 등록할 실행 파일 경로. */
export function mcpGet(): Promise<McpStatus> {
  return invoke("mcp_get");
}

export function mcpSet(access: McpAccess): Promise<McpAccess> {
  return invoke("mcp_set", { access });
}

/** 웹뷰 오류를 앱 로그 파일로. 실패해도 조용히 넘어간다. */
export function clientLog(level: "info" | "warn" | "error", message: string): void {
  invoke("client_log", { level, message }).catch(() => {});
}

// ── 구글 캘린더 연동 (선택) ─────────────────────────────────

export function gcalStatus(): Promise<GcalStatus> {
  return invoke("gcal_status");
}

/** 보안 비밀은 값이 있을 때만 키체인에 저장된다(null 이면 그대로). */
export function gcalSaveSettings(
  clientId: string,
  clientSecret: string | null,
  syncFrom: string
): Promise<GcalStatus> {
  return invoke("gcal_save_settings", { clientId, clientSecret, syncFrom });
}

/** 브라우저에서 구글 로그인 → 연결 → 첫 동기화(최대 5분 기다림). */
export function gcalConnect(): Promise<GcalStatus> {
  return invoke("gcal_connect");
}

export function gcalSyncNow(): Promise<GcalStatus> {
  return invoke("gcal_sync_now");
}

export function gcalDisconnect(): Promise<GcalStatus> {
  return invoke("gcal_disconnect");
}
