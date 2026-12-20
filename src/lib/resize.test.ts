import { describe, expect, it } from "vitest";
import { resizeBounds, resizeTo, stepEdge } from "./resize";

let n = 0;
const ev = (start_block: number, span: number) => ({ id: `e${n++}`, start_block, span });

describe("resize", () => {
  it("아래 가장자리: 다음 일정 시작 전까지, 최소 1칸", () => {
    const t = ev(40, 1);
    const b = resizeBounds(t, [t, ev(44, 2)], 28, 93);
    expect(resizeTo(t, "bottom", 41, b)).toEqual({ start_block: 40, span: 2 });
    // 10:00 일정을 10:30 까지 (15분 칸 2개)
    expect(resizeTo(t, "bottom", 60, b)).toEqual({ start_block: 40, span: 4 });
    expect(resizeTo(t, "bottom", 10, b)).toEqual({ start_block: 40, span: 1 });
  });

  it("위 가장자리: 앞 일정 끝까지, 끝은 고정", () => {
    const t = ev(40, 2);
    const b = resizeBounds(t, [ev(30, 4), t], 28, 93);
    expect(resizeTo(t, "top", 36, b)).toEqual({ start_block: 36, span: 6 });
    expect(resizeTo(t, "top", 20, b)).toEqual({ start_block: 34, span: 8 });
    expect(resizeTo(t, "top", 50, b)).toEqual({ start_block: 41, span: 1 });
  });

  it("줄 단위(15분 = 3블록)에서는 가장자리가 줄 경계에 맞는다", () => {
    const t = ev(111, 6); // 09:15–09:45 (5분 블록)
    const b = resizeBounds(t, [t], 84, 281);
    // 10:00 줄(120)까지 끌면 끝은 10:15(123)
    expect(resizeTo(t, "bottom", 120, b, 3)).toEqual({ start_block: 111, span: 12 });
    // 1시간 줄(12블록): 09:00 줄을 가리키면 끝은 그 줄의 끝인 10:00
    expect(resizeTo(t, "bottom", 108, b, 12)).toEqual({ start_block: 111, span: 9 });
    expect(resizeTo(t, "top", 96, b, 12)).toEqual({ start_block: 96, span: 21 });
  });

  it("키보드: 한 줄씩 경계로, 이웃 일정·최소 길이에서 멈춘다", () => {
    const t = ev(111, 6); // 09:15–09:45
    const other = ev(126, 6); // 10:30–11:00
    const b = resizeBounds(t, [t, other], 84, 281);
    // 15분 줄: 끝 09:45 → 10:00, 시작 09:15 → 09:00
    expect(stepEdge(t, "bottom", 1, b, 84, 3)).toEqual({ start_block: 111, span: 9 });
    expect(stepEdge(t, "top", -1, b, 84, 3)).toEqual({ start_block: 108, span: 9 });
    // 1시간 줄: 끝은 10:00 다음 경계 11:00 이지만 10:30 일정 앞에서 멈춤
    expect(stepEdge({ start_block: 111, span: 9 }, "bottom", 1, b, 84, 12)).toEqual({
      start_block: 111,
      span: 15,
    });
    // 줄이기: 끝 09:45 → 09:30, 한 번 더 → 09:15 는 시작과 같아 불가
    const short = stepEdge(t, "bottom", -1, b, 84, 3)!;
    expect(short).toEqual({ start_block: 111, span: 3 });
    expect(stepEdge(short, "bottom", -1, b, 84, 3)).toBeNull();
    // 단위에 안 맞는 끝(09:40)은 먼저 가까운 경계로
    expect(stepEdge({ start_block: 111, span: 5 }, "bottom", -1, b, 84, 3)).toEqual({
      start_block: 111,
      span: 3,
    });
    // 이웃 일정에 붙어 있으면 바뀌지 않음
    const full = { id: "f", start_block: 111, span: 15 };
    expect(stepEdge(full, "bottom", 1, resizeBounds(full, [full, other], 84, 281), 84, 3)).toBeNull();
  });
});
