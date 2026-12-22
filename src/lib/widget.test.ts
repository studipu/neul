import { describe, expect, it } from "vitest";
import type { EventDto } from "../types";
import { dayItems, minutesText, summaryLine, visibleItems } from "./widget";

const ev = (id: string, startMin: number, mins: number, label = id): EventDto => ({
  id,
  date: "2026-12-22",
  weekday: 1,
  start_block: startMin / 5,
  span: mins / 5,
  activity_id: id,
  label,
  tags: [],
  color: null,
  category_id: null,
  source: "manual",
  updated_at: 0,
  important: false,
} as EventDto);

const day = [ev("c", 14 * 60, 60, "회의"), ev("a", 9 * 60, 60, "운동"), ev("b", 10 * 60, 30, "메일")];

describe("dayItems", () => {
  it("marks past, now and the first upcoming item", () => {
    const items = dayItems(day, 10 * 60 + 10);
    expect(items.map((i) => [i.e.id, i.status, i.isNext])).toEqual([
      ["a", "past", false],
      ["b", "now", false],
      ["c", "upcoming", true],
    ]);
    expect(items[1].minutesLeft).toBe(20);
    expect(items[1].progress).toBeCloseTo(1 / 3);
    expect(items[2].minutesLeft).toBe(14 * 60 - 610);
  });

  it("does not judge another day", () => {
    const items = dayItems(day, null);
    expect(items.every((i) => i.status === "upcoming" && !i.isNext)).toBe(true);
  });
});

describe("visibleItems", () => {
  const items = dayItems(day, 10 * 60 + 10);
  it("folds past items unless asked", () => {
    expect(visibleItems(items, { compact: false, showPast: false }).map((i) => i.e.id)).toEqual(["b", "c"]);
    expect(visibleItems(items, { compact: false, showPast: true })).toHaveLength(3);
  });
  it("keeps only now and next in compact mode", () => {
    expect(visibleItems(items, { compact: true, showPast: true }).map((i) => i.e.id)).toEqual(["b", "c"]);
    // 다 끝난 날은 간단 모드에서 비어 있다.
    expect(visibleItems(dayItems(day, 23 * 60), { compact: true, showPast: false })).toEqual([]);
    // 다른 날은 앞의 두 개.
    expect(visibleItems(dayItems(day, null), { compact: true, showPast: false }).map((i) => i.e.id)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("texts", () => {
  it("formats minutes", () => {
    expect(minutesText(25)).toBe("25분");
    expect(minutesText(60)).toBe("1시간");
    expect(minutesText(65)).toBe("1시간 5분");
  });
  it("summarises the day", () => {
    expect(summaryLine(dayItems(day, 10 * 60 + 10), true)).toBe("지금 메일 · 20분 남음");
    expect(summaryLine(dayItems(day, 8 * 60), true)).toBe("다음 운동까지 1시간");
    expect(summaryLine(dayItems(day, 23 * 60), true)).toBe("오늘 일정을 모두 마쳤습니다");
    expect(summaryLine(dayItems(day, null), false)).toBe("일정 3개");
    expect(summaryLine([], true)).toBe("오늘");
  });
});
