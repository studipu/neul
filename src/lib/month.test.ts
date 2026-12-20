import { describe, expect, it } from "vitest";
import { addMonths, byDate, inMonth, monthGrid } from "./month";
import { toISO } from "./time";

describe("month", () => {
  it("월요일 시작 주로 달을 덮는다", () => {
    const g = monthGrid(new Date(2026, 11, 20)); // 2026-12: 1일 화요일, 31일 목요일
    expect(g.length).toBe(35);
    expect(toISO(g[0])).toBe("2026-11-30");
    expect(toISO(g[g.length - 1])).toBe("2027-01-03");
    // 2027-02: 1일 월요일, 28일 일요일 → 딱 4주
    expect(monthGrid(new Date(2027, 1, 1)).length).toBe(28);
    // 2026-08: 1일 토요일, 31일 월요일 → 6주
    expect(monthGrid(new Date(2026, 7, 1)).length).toBe(42);
  });

  it("달 이동·소속·묶기", () => {
    expect(toISO(addMonths(new Date(2026, 11, 20), 1))).toBe("2027-01-01");
    expect(inMonth("2026-12-31", new Date(2026, 11, 5))).toBe(true);
    expect(inMonth("2027-01-01", new Date(2026, 11, 5))).toBe(false);
    const m = byDate([
      { date: "a", n: 1 },
      { date: "b", n: 2 },
      { date: "a", n: 3 },
    ]);
    expect(m.get("a")!.map((x) => x.n)).toEqual([1, 3]);
  });
});
