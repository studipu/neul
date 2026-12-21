// 화면 한 줄의 단위(5/15/30/60분) — 저장 단위(5분 블록, time.ts)와 별개.
//
// 보드는 `unit`블록마다 한 줄을 그린다. 줄 높이와 입력 스냅이 이 단위를 따르고,
// 단위에 맞지 않는 일정(예: 1시간 보기에서 09:15–09:45)도 정확한 위치에 그린다.

import { BLOCK_MINUTES } from "./time";

export interface RowUnit {
  minutes: number;
  /** 한 줄이 몇 블록인지 */
  blocks: number;
  /** 한 줄의 높이(px). 한 줄짜리 일정에도 글자 한 줄(14px)이 온전히 들어가야 한다. */
  rowHeight: number;
  label: string;
}

export const ROW_UNITS: RowUnit[] = [
  { minutes: 5, blocks: 5 / BLOCK_MINUTES, rowHeight: 16, label: "5분" },
  { minutes: 15, blocks: 15 / BLOCK_MINUTES, rowHeight: 18, label: "15분" },
  { minutes: 30, blocks: 30 / BLOCK_MINUTES, rowHeight: 24, label: "30분" },
  { minutes: 60, blocks: 60 / BLOCK_MINUTES, rowHeight: 36, label: "1시간" },
];

export const DEFAULT_UNIT_MINUTES = 15;
const STORAGE_KEY = "rowUnitMinutes";

export function unitOf(minutes: number): RowUnit {
  return (
    ROW_UNITS.find((u) => u.minutes === minutes) ??
    ROW_UNITS.find((u) => u.minutes === DEFAULT_UNIT_MINUTES)!
  );
}

export function loadUnitMinutes(): number {
  const v = Number(localStorage.getItem(STORAGE_KEY));
  return unitOf(v).minutes;
}

export function saveUnitMinutes(minutes: number) {
  localStorage.setItem(STORAGE_KEY, String(minutes));
}

/** 보이는 범위(start..end 블록, 둘 다 포함)를 `unit`블록 줄로 나눈 각 줄의 첫 블록.
   start 는 줄 경계(정시)라고 가정한다. 마지막 줄이 end 를 조금 넘어설 수 있다. */
export function rowStarts(start: number, end: number, unit: number): number[] {
  const rows: number[] = [];
  for (let b = start; b <= end; b += unit) rows.push(b);
  return rows;
}

/** 블록이 속한 줄의 첫 블록. */
export function snapToRow(block: number, rangeStart: number, unit: number): number {
  return rangeStart + Math.floor((block - rangeStart) / unit) * unit;
}

/** 블록이 줄 경계가 아니면 다음 줄의 첫 블록으로 올린다. */
export function ceilToRow(block: number, rangeStart: number, unit: number): number {
  return rangeStart + Math.ceil((block - rangeStart) / unit) * unit;
}
