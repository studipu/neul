// 카테고리·활동 색 팔레트. color 는 DB 에 저장된 값(바꾸지 않는다), shown 은 화면에 그리는 값.
// 색감을 바꿀 때는 shown 만 고치면 이미 저장된 일정에도 바로 적용된다.
// 기본 카테고리 색은 src-tauri/src/db.rs 의 DEFAULT_CATEGORIES 와 같은 값을 쓴다.

export const PALETTE: { name: string; color: string; shown: string }[] = [
  { name: "파랑", color: "#7c9cf5", shown: "#6d9eeb" },
  { name: "하늘", color: "#5cc8e8", shown: "#55bbd8" },
  { name: "청록", color: "#4fd1b0", shown: "#3db59c" },
  { name: "초록", color: "#8ad46a", shown: "#8abf62" },
  { name: "노랑", color: "#f2cc5b", shown: "#f0b650" },
  { name: "주황", color: "#f5a35c", shown: "#ee7f5e" },
  { name: "빨강", color: "#f27a7a", shown: "#e0627a" },
  { name: "분홍", color: "#f08cc8", shown: "#e07fae" },
  { name: "보라", color: "#b79cf5", shown: "#a58ae2" },
  { name: "회색", color: "#a3abbd", shown: "#97a5a1" },
];

export function colorName(color: string): string {
  return PALETTE.find((p) => p.color.toLowerCase() === color.toLowerCase())?.name ?? color;
}

/** 저장된 색 → 화면에 그릴 색. 팔레트에 없는 색(활동마다 자동으로 붙은 색)은 그대로. */
export function shownColor(color: string): string;
export function shownColor(color: string | null | undefined): string | null;
export function shownColor(color: string | null | undefined): string | null {
  if (!color) return null;
  return PALETTE.find((p) => p.color === color.toLowerCase())?.shown ?? color;
}

/** 카테고리별 이번 주 합계(블록). 카테고리 없는 일정은 빠진다. */
export function categoryTotals(
  events: { category_id: string | null; span: number }[]
): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of events) {
    if (!e.category_id) continue;
    m.set(e.category_id, (m.get(e.category_id) ?? 0) + e.span);
  }
  return m;
}
