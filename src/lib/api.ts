// Tauri 커맨드 타입드 래퍼.

import { invoke } from "@tauri-apps/api/core";
import type {
  ActivityDto,
  Candidate,
  DayNoteDto,
  EventDto,
  LlmCandidate,
  LlmCommitItem,
  LlmSettings,
  LlmStatus,
  SaveEventInput,
  SuggestionResult,
} from "../types";

export function getWeek(weekStart: string): Promise<EventDto[]> {
  return invoke("get_week", { weekStart });
}

export function saveEvent(input: SaveEventInput): Promise<EventDto> {
  return invoke("save_event", { input });
}

export function deleteEvent(id: string): Promise<void> {
  return invoke("delete_event", { id });
}

export function getSuggestion(
  weekday: number,
  block: number
): Promise<SuggestionResult> {
  return invoke("get_suggestion", { weekday, block });
}

export function getDaySuggestions(
  weekday: number
): Promise<Record<string, Candidate>> {
  return invoke("get_day_suggestions", { weekday });
}

export function listActivities(): Promise<ActivityDto[]> {
  return invoke("list_activities");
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

/** 확인한 후보 저장(source='llm'). 하나라도 틀리면 아무것도 저장하지 않는다. */
export function llmCommit(items: LlmCommitItem[]): Promise<EventDto[]> {
  return invoke("llm_commit", { items });
}
