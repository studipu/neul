// 카테고리·활동 색 팔레트. 다크(진한 글자)와 라이트(옅은 틴트)에서 모두 읽히는 값.
// 기본 카테고리 색은 src-tauri/src/db.rs 의 DEFAULT_CATEGORIES 와 같은 값을 쓴다.

export const PALETTE: { name: string; color: string }[] = [
  { name: "파랑", color: "#7c9cf5" },
  { name: "하늘", color: "#5cc8e8" },
  { name: "청록", color: "#4fd1b0" },
  { name: "초록", color: "#8ad46a" },
  { name: "노랑", color: "#f2cc5b" },
  { name: "주황", color: "#f5a35c" },
  { name: "빨강", color: "#f27a7a" },
  { name: "분홍", color: "#f08cc8" },
  { name: "보라", color: "#b79cf5" },
  { name: "회색", color: "#a3abbd" },
];

export function colorName(color: string): string {
  return PALETTE.find((p) => p.color.toLowerCase() === color.toLowerCase())?.name ?? color;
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
