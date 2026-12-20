// Tauri 커맨드 타입드 래퍼.

import { invoke } from "@tauri-apps/api/core";
import type {
  ActivityDto,
  Candidate,
  DayNoteDto,
  EventDto,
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
