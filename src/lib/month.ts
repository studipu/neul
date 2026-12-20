// 월간 달력 계산(순수 함수).

import { addDays, mondayOf, toISO } from "./time";

export function firstOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

export function addMonths(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + n, 1);
}

/** 그 달을 덮는 월요일 시작 주들의 날짜(4~6주 × 7일). */
export function monthGrid(month: Date): Date[] {
  const first = firstOfMonth(month);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const start = mondayOf(first);
  const end = addDays(mondayOf(last), 6);
  const out: Date[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** 날짜(ISO)별로 묶는다. 입력 순서(시작 시각 순)를 유지한다. */
export function byDate<T extends { date: string }>(items: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const list = m.get(it.date);
    if (list) list.push(it);
    else m.set(it.date, [it]);
  }
  return m;
}

/** 그 달에 속한 날짜(ISO)인지. */
export function inMonth(iso: string, month: Date): boolean {
  return iso.startsWith(toISO(firstOfMonth(month)).slice(0, 7));
}
