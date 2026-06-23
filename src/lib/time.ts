// 30분 고정 블록 시간 모델 + 주(week) 날짜 유틸.

export const BLOCK_MINUTES = 30;
export const BLOCKS_PER_DAY = 48; // 0..47

export const WEEKDAY_LABELS = ["월", "화", "수", "목", "금", "토", "일"];

/** 블록 인덱스 -> "HH:MM" */
export function blockToTime(block: number): string {
  const mins = block * BLOCK_MINUTES;
  const h = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** 정시 여부(매시 00분) — 그리드 가로줄 강조용 */
export function isHourStart(block: number): boolean {
  return block % 2 === 0;
}

/** 로컬 기준 YYYY-MM-DD */
export function toISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function fromISO(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** 0=월 .. 6=일 */
export function weekdayIndex(d: Date): number {
  return (d.getDay() + 6) % 7;
}

/** 해당 날짜가 속한 주의 월요일 */
export function mondayOf(d: Date): Date {
  const r = new Date(d);
  r.setDate(d.getDate() - weekdayIndex(d));
  r.setHours(0, 0, 0, 0);
  return r;
}

export function addDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(d.getDate() + n);
  return r;
}

/** 월요일 기준 주의 7일 날짜 배열 */
export function weekDates(monday: Date): Date[] {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}
