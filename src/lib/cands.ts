// 자연어 후보를 저장 전에 고치기 위한 순수 함수 — cands.test.ts 에서 검증한다.
// 최종 검증은 저장할 때 Rust(commit_llm_items)가 DB 기준으로 다시 한다.

import type { LlmCandidate } from "../types";
import { BLOCKS_PER_DAY, BLOCKS_PER_HOUR, BLOCK_MINUTES } from "./time";

export interface Draft {
  /** YYYY-MM-DD. 모델이 낸 날짜를 읽을 수 없으면 "". */
  date: string;
  /** 읽지 못한 시각은 null 이고, 쓴 그대로를 *Text 에 남긴다. */
  start: number | null;
  startText: string;
  end: number | null;
  endText: string;
  /** 지킬 길이(블록) — 시작을 옮길 때 끝을 정한다. */
  span: number;
  label: string;
  /** 사용자가 고른 상태. 문제가 있는 동안은 저장되지 않는다. */
  on: boolean;
}

export interface Busy {
  date: string;
  start_block: number;
  span: number;
  label: string;
}

/** 블록 -> "HH:MM". 하루의 끝은 "24:00"(Rust block_to_hhmm 과 같다). */
export function clock(block: number): string {
  const m = block * BLOCK_MINUTES;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** "13:30", "1330", "13", "오후 1시 반" -> 블록(가까운 5분). 못 읽으면 null. */
export function parseClock(text: string): number | null {
  const s = text.replace(/\s+/g, "");
  const m =
    /^(오전|오후)?(\d{1,2})(?::(\d{1,2})|시(?:(\d{1,2})분?|(반))?)?$/.exec(s) ??
    /^(오전|오후)?(\d{1,2})(\d{2})$/.exec(s);
  if (!m) return null;
  let h = Number(m[2]);
  const min = m[5] ? 30 : Number(m[3] ?? m[4] ?? 0);
  if (m[1]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[1] === "오후" ? 12 : 0);
  }
  if (min > 59) return null;
  const block = h * BLOCKS_PER_HOUR + Math.round(min / BLOCK_MINUTES);
  return h * 60 + min <= 24 * 60 ? block : null;
}

export function toDraft(c: LlmCandidate): Draft {
  const start = c.start_block ?? parseClock(c.start);
  const span = c.span ?? Math.max(1, Math.round((c.duration_minutes || 60) / BLOCK_MINUTES));
  const end = start === null || start + span > BLOCKS_PER_DAY ? null : start + span;
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(c.date) && !isNaN(Date.parse(c.date)) ? c.date : "",
    start,
    startText: start === null ? c.start : clock(start),
    end,
    endText: end === null ? "" : clock(end),
    span,
    label: c.label,
    on: true,
  };
}

/** 시작을 바꾸면 길이를 지킨 채 끝도 따라간다. */
export function withStart(d: Draft, text: string): Draft {
  const start = parseClock(text);
  if (start === null) return { ...d, start, startText: text.trim() };
  const next = { ...d, start, startText: clock(start) };
  const end = start + d.span;
  return end > BLOCKS_PER_DAY ? next : { ...next, end, endText: clock(end) };
}

export function withEnd(d: Draft, text: string): Draft {
  const end = parseClock(text);
  const span = end !== null && d.start !== null && end > d.start ? end - d.start : d.span;
  return { ...d, end, endText: end === null ? text.trim() : clock(end), span };
}

/** 후보마다 저장할 수 없는 이유(없으면 null). 겹치는 후보끼리는 고른 것 중 앞선 것이 이긴다. */
export function checkDrafts(drafts: Draft[], busy: Busy[]): (string | null)[] {
  const taken: Busy[] = [];
  return drafts.map((d) => {
    if (!d.date) return "날짜를 고르세요";
    if (d.start === null) return `시작 시각을 읽을 수 없습니다. 13:30처럼 적으세요`;
    if (d.end === null) return `끝 시각을 읽을 수 없습니다. 13:30처럼 적으세요`;
    if (d.end <= d.start) return "끝 시각이 시작보다 늦어야 합니다";
    const label = d.label.trim();
    if (!label) return "이름을 적으세요";
    if ([...label].length > 60) return "이름은 60자까지 쓸 수 있습니다";
    const me = { date: d.date, start_block: d.start, span: d.end - d.start, label };
    const hit = (list: Busy[]) =>
      list.find(
        (b) =>
          b.date === me.date &&
          b.start_block < me.start_block + me.span &&
          me.start_block < b.start_block + b.span
      );
    const name = (b: Busy) => `${clock(b.start_block)}–${clock(b.start_block + b.span)} ${b.label}`;
    const old = hit(busy);
    if (old) return `이미 있는 일정과 겹칩니다: ${name(old)}`;
    const other = hit(taken);
    if (other) return `위 항목과 겹칩니다: ${name(other)}`;
    if (d.on) taken.push(me);
    return null;
  });
}
