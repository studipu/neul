import { describe, expect, it } from "vitest";
import { planFill, type FillSource } from "./fill";

const src = (date: string, start: number, span: number, label = "x"): FillSource => ({
  date,
  start_block: start,
  span,
  label,
  origin: "test",
});

describe("planFill", () => {
  it("빈 날에는 모두 넣을 수 있고 날짜·시각 순으로 정렬한다", () => {
    const out = planFill([src("2026-12-22", 40, 4, "b"), src("2026-12-21", 36, 4, "a")], []);
    expect(out.map((o) => o.label)).toEqual(["a", "b"]);
    expect(out.every((o) => o.conflict === null)).toBe(true);
  });

  it("기존 일정과 조금이라도 겹치면 막는다 (시작 칸만이 아니라 구간 전체)", () => {
    const existing = [{ date: "2026-12-21", start_block: 38, span: 4 }]; // 09:30–10:30
    const out = planFill(
      [
        src("2026-12-21", 36, 4), // 09:00–10:00 → 겹침
        src("2026-12-21", 42, 2), // 10:30–11:00 → 맞닿기만 함
        src("2026-12-22", 38, 4), // 다른 날
      ],
      existing,
    );
    expect(out.map((o) => o.conflict)).toEqual(["이미 있는 일정과 겹침", null, null]);
  });

  it("후보끼리 겹치면 앞선 것만 넣는다", () => {
    const out = planFill([src("2026-12-21", 36, 4, "앞"), src("2026-12-21", 38, 2, "뒤")], []);
    expect(out[0].conflict).toBeNull();
    expect(out[1].conflict).toBe("위 항목과 겹침");
  });

  it("막힌 후보는 다른 후보를 막지 않는다", () => {
    const existing = [{ date: "2026-12-21", start_block: 36, span: 2 }];
    const out = planFill([src("2026-12-21", 36, 6, "막힘"), src("2026-12-21", 40, 2, "뒤")], existing);
    expect(out[0].conflict).not.toBeNull();
    expect(out[1].conflict).toBeNull();
  });

  it("하루를 넘거나 길이가 0이면 막는다", () => {
    const out = planFill([src("2026-12-21", 286, 4), src("2026-12-21", 10, 0)], []);
    expect(out.every((o) => o.conflict === "하루 범위를 벗어남")).toBe(true);
  });

  it("key 는 모두 다르다", () => {
    const out = planFill([src("2026-12-21", 36, 1), src("2026-12-21", 36, 1)], []);
    expect(new Set(out.map((o) => o.key)).size).toBe(2);
  });
});
