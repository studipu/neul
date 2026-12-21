// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FillItem } from "./lib/fill";
import { toISO, weekDates } from "./lib/time";
import { RoutineDialog, routineWeek } from "./RoutineDialog";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 23, 10)); // 수요일
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const setup = () => {
  const onApply = vi.fn(async (_: FillItem[]) => {});
  render(
    <RoutineDialog days={weekDates(new Date(2026, 11, 21))} events={[]} onClose={() => {}} onApply={onApply} />
  );
  return onApply;
};
const put = (name: string, v: string) => {
  fireEvent.change(screen.getByLabelText(name), { target: { value: v } });
  fireEvent.blur(screen.getByLabelText(name));
};

it("금요일부터는 다음 주를 채운다", () => {
  expect(toISO(routineWeek(new Date(2026, 11, 24)))).toBe("2026-12-21");
  expect(toISO(routineWeek(new Date(2026, 11, 25)))).toBe("2026-12-28");
});

it("지난 날은 빼고 오늘부터 평일만, 고친 값으로 채운다", async () => {
  const onApply = setup();
  put("1번째 이름", "산책");
  put("1번째 시작 시각", "7");
  for (const n of [2, 3, 4, 5]) fireEvent.click(screen.getByLabelText(`${n}번째 저장`));
  fireEvent.click(screen.getByText("3일 채우기"));
  await waitFor(() => expect(onApply).toHaveBeenCalled());
  expect(onApply.mock.calls[0][0].map((i) => [i.date, i.start_block, i.span, i.label])).toEqual([
    ["2026-12-23", 84, 6, "산책"],
    ["2026-12-24", 84, 6, "산책"],
    ["2026-12-25", 84, 6, "산책"],
  ]);
});

it("고른 줄끼리 겹치면 채우지 못하고, 체크를 풀면 풀린다", () => {
  setup();
  const button = () => screen.getByText("3일 채우기") as HTMLButtonElement;
  put("2번째 끝 시각", "12:30");
  expect(screen.getByText(/위 항목과 겹칩니다/)).toBeTruthy();
  expect(button().disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("3번째 저장"));
  expect(button().disabled).toBe(false);
});

it("일과를 추가하면 새 줄의 이름부터 적는다", () => {
  setup();
  fireEvent.click(screen.getByText("일과 추가"));
  expect(document.activeElement).toBe(screen.getByLabelText("6번째 이름"));
});
