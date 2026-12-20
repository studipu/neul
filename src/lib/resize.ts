// 일정 블록의 위/아래 가장자리를 끌어 길이를 바꿀 때의 범위 계산(순수 함수).

export type ResizeEdge = "top" | "bottom";

export interface ResizeBounds {
  /** 시작 블록이 내려갈 수 있는 가장 이른 값(이 블록 포함). */
  minStart: number;
  /** 끝(배타적)이 올라갈 수 있는 가장 늦은 값. */
  maxEnd: number;
}

interface Span {
  id: string;
  start_block: number;
  span: number;
}

/** 같은 날 다른 일정을 덮지 않도록, 바로 앞 일정의 끝 ~ 바로 뒤 일정의 시작까지만
   늘릴 수 있다. 화면에 보이는 범위(rangeStart..rangeEnd) 밖으로도 늘리지 않는다.
   단, 원래 범위가 이미 그 밖에 걸쳐 있으면 원래 값까지는 허용(강제로 줄이지 않음). */
export function resizeBounds(
  target: Span,
  sameDay: Span[],
  rangeStart: number,
  rangeEnd: number
): ResizeBounds {
  const start = target.start_block;
  const end = target.start_block + target.span;
  let minStart = Math.min(start, rangeStart);
  let maxEnd = Math.max(end, rangeEnd + 1);
  for (const o of sameDay) {
    if (o.id === target.id) continue;
    const oEnd = o.start_block + o.span;
    if (oEnd <= start) minStart = Math.max(minStart, oEnd);
    if (o.start_block >= end) maxEnd = Math.min(maxEnd, o.start_block);
  }
  return { minStart, maxEnd };
}

/** 포인터가 있는 줄(`block` = 그 줄의 첫 블록, 줄 길이 `unit` 블록)으로 해당
   가장자리를 옮긴 결과. 새 가장자리는 줄 경계에 맞춰지고, 최소 1블록은 유지한다. */
export function resizeTo(
  target: { start_block: number; span: number },
  edge: ResizeEdge,
  block: number,
  b: ResizeBounds,
  unit = 1
): { start_block: number; span: number } {
  const start = target.start_block;
  const end = target.start_block + target.span;
  if (edge === "bottom") {
    // 포인터 줄까지 포함 → 끝 = 그 줄의 끝
    const newEnd = Math.min(b.maxEnd, Math.max(start + 1, block + unit));
    return { start_block: start, span: newEnd - start };
  }
  const newStart = Math.max(b.minStart, Math.min(end - 1, block));
  return { start_block: newStart, span: end - newStart };
}

/** 키보드로 가장자리를 한 줄씩 옮긴다(Alt+↑↓ 끝, Alt+Shift+↑↓ 시작).
   줄 경계(rangeStart 기준 `unit`블록)에 맞춰 다음/이전 경계로 가고, 이웃 일정과
   보이는 범위(b)를 넘지 않는다. 더 줄일 수 없거나 바뀌지 않으면 null. */
export function stepEdge(
  target: { start_block: number; span: number },
  edge: ResizeEdge,
  dir: 1 | -1,
  b: ResizeBounds,
  rangeStart: number,
  unit: number
): { start_block: number; span: number } | null {
  const start = target.start_block;
  const end = start + target.span;
  const pos = edge === "bottom" ? end : start;
  const rel = (pos - rangeStart) / unit;
  const next = rangeStart + (dir > 0 ? Math.floor(rel) + 1 : Math.ceil(rel) - 1) * unit;
  let res: { start_block: number; span: number };
  if (edge === "bottom") {
    const newEnd = Math.min(next, b.maxEnd);
    if (newEnd <= start) return null;
    res = { start_block: start, span: newEnd - start };
  } else {
    const newStart = Math.max(next, b.minStart);
    if (newStart >= end) return null;
    res = { start_block: newStart, span: end - newStart };
  }
  return res.start_block === start && res.span === target.span ? null : res;
}
