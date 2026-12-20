// "채우기" 계획: 후보 일정(평소 패턴 / 지난주 기록)을 이번 주 칸에 넣을 수 있는지 판정한다.
// 화면과 분리한 순수 함수 — fill.test.ts 에서 검증한다.

import { BLOCKS_PER_DAY } from "./time";

export interface FillSource {
  date: string; // YYYY-MM-DD (넣을 날짜)
  start_block: number;
  span: number;
  label: string;
  tags?: string[];
  /** 어디서 왔는지 보여 줄 짧은 설명 (예: "평소 72%", "지난주") */
  origin: string;
}

export interface FillItem extends FillSource {
  key: string;
  /** 넣을 수 없는 이유. null 이면 넣을 수 있다. */
  conflict: string | null;
}

export interface Occupied {
  date: string;
  start_block: number;
  span: number;
}

const overlaps = (a: Occupied, b: Occupied) =>
  a.date === b.date &&
  a.start_block < b.start_block + b.span &&
  b.start_block < a.start_block + a.span;

/**
 * 날짜·시작 순으로 정렬하고, 기존 일정과 겹치거나 앞선 후보와 겹치는 것은
 * conflict 로 표시한다(앞선 것이 이긴다). 하루를 넘는 것도 막는다.
 */
export function planFill(sources: FillSource[], existing: Occupied[]): FillItem[] {
  const sorted = [...sources].sort(
    (a, b) => a.date.localeCompare(b.date) || a.start_block - b.start_block || a.label.localeCompare(b.label),
  );
  const accepted: Occupied[] = [];
  return sorted.map((s, i) => {
    let conflict: string | null = null;
    if (s.span < 1 || s.start_block < 0 || s.start_block + s.span > BLOCKS_PER_DAY) {
      conflict = "하루 범위를 벗어남";
    } else if (existing.some((e) => overlaps(e, s))) {
      conflict = "이미 있는 일정과 겹침";
    } else if (accepted.some((e) => overlaps(e, s))) {
      conflict = "위 항목과 겹침";
    } else {
      accepted.push(s);
    }
    return { ...s, key: `${s.date}-${s.start_block}-${i}`, conflict };
  });
}
