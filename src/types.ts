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
  color: string | null;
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
  count: number;
}

export interface SuggestionResult {
  candidates: Candidate[];
  show: boolean;
}

export interface ActivityDto {
  id: string;
  canonical: string;
  color: string | null;
  category: string | null;
}
