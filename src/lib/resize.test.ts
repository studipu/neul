import { describe, expect, it } from "vitest";
import { resizeBounds, resizeTo } from "./resize";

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
});
