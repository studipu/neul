// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MonthView } from "./MonthView";
import type { EventDto } from "./types";
import { toISO } from "./lib/time";

afterEach(cleanup);

let n = 0;
const ev = (date: string, start: number, span: number, label: string, important = false): EventDto => ({
  id: `e${n++}`,
  date,
  weekday: 0,
  start_block: start,
  span,
  activity_id: label,
  label,
  tags: [],
  color: "#7c9cf5",
  category_id: null,
  source: "manual",
  updated_at: 0,
  important,
});

describe("MonthView", () => {
  const events = [
    ev("2026-12-21", 108, 12, "팀 회의", true),
    ev("2026-12-21", 144, 12, "점심"),
    ...[1, 2, 3, 4, 5].map((i) => ev("2026-12-22", 100 + i * 12, 6, `일${i}`)),
  ];

  it("달을 덮는 날짜와 하루 요약(시각·라벨·합계·넘침)을 그린다", () => {
    render(
      <MonthView month={new Date(2026, 11, 1)} events={events} todayISO="2026-12-20" onPickDay={() => {}} />
    );
    expect(screen.getAllByRole("gridcell")).toHaveLength(35);
    const mon = screen.getByRole("gridcell", { name: /12월 21일, 일정 2개, 2시간/ });
    expect(mon.textContent).toContain("09:00팀 회의");
    expect(mon.querySelectorAll(".month__star")).toHaveLength(1);
    expect(mon.textContent).toContain("12:00점심");
    const tue = screen.getByRole("gridcell", { name: /12월 22일, 일정 5개/ });
    expect(tue.textContent).toContain("+1개");
    expect(tue.textContent).not.toContain("일5");
  });

  it("메모 첫 줄을 보여 주고 그만큼 일정을 줄인다", () => {
    render(
      <MonthView
        month={new Date(2026, 11, 1)}
        events={events}
        notes={{ "2026-12-22": "초안 마감\n오후 3시" }}
        todayISO="2026-12-20"
        onPickDay={() => {}}
      />
    );
    const tue = screen.getByRole("gridcell", { name: /12월 22일.*메모: 초안 마감/ });
    expect(tue.textContent).toContain("초안 마감");
    expect(tue.textContent).not.toContain("오후 3시");
    expect(tue.textContent).toContain("+2개");
  });

  it("클릭·방향키·Enter로 날짜를 고른다", async () => {
    const onPick = vi.fn();
    render(
      <MonthView month={new Date(2026, 11, 1)} events={events} todayISO="2026-12-20" onPickDay={onPick} />
    );
    await userEvent.click(screen.getByRole("gridcell", { name: /12월 21일/ }));
    expect(toISO(onPick.mock.calls[0][0])).toBe("2026-12-21");
    // 21일에 포커스 → ↓ 한 주 뒤(28일) → Enter
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(toISO(onPick.mock.calls[1][0])).toBe("2026-12-28");
  });
});
