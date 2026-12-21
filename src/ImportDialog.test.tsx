// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getRange: vi.fn(),
  gcalStatus: vi.fn(async () => ({ connected: false })),
  importEvents: vi.fn(async (items: unknown[]) => items.map((_, i) => `id${i}`)),
  cancelImport: vi.fn(async () => {}),
}));
vi.mock("./lib/api", () => m);

import { ImportDialog } from "./ImportDialog";

const ev = (s: string) => `BEGIN:VEVENT\n${s}\nEND:VEVENT\n`;
const text =
  "BEGIN:VCALENDAR\n" +
  ev("DTSTART:20261222T100000\nDURATION:PT1H\nSUMMARY:회의\nRRULE:FREQ=WEEKLY;COUNT=3") +
  ev("DTSTART:20261223T100000\nDURATION:PT1H\nSUMMARY:병원") +
  ev("DTSTART:20261224T100000\nDURATION:PT1H\nSUMMARY:이미 있음") +
  ev("DTSTART:20250101T100000\nDURATION:PT1H\nSUMMARY:작년 일") +
  ev("DTSTART;VALUE=DATE:20261225\nSUMMARY:성탄절") +
  "END:VCALENDAR";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 21, 9));
  m.getRange.mockResolvedValue([
    { id: "a", date: "2026-12-24", start_block: 120, span: 12, label: "이미 있음" },
    { id: "b", date: "2026-12-29", start_block: 126, span: 6, label: "다른 일" },
  ]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("오늘부터의 일정만, 겹치거나 이미 있는 것은 빼고 저장한 뒤 취소할 수 있다", async () => {
  const onChanged = vi.fn();
  render(<ImportDialog file={{ name: "a.ics", text }} onClose={() => {}} onChanged={onChanged} />);
  expect(await screen.findByText(/12월 22일\(화\) 10:00부터 3번/)).toBeTruthy();
  expect(screen.queryByText("작년 일")).toBeNull();
  expect(screen.getByText("겹쳐서 건너뛰는 일정 1개")).toBeTruthy();
  expect(screen.getByText("가져오지 않음: 이미 있는 일정 1개, 하루 종일 일정 1개")).toBeTruthy();
  await userEvent.click(screen.getByLabelText(/병원/));
  await userEvent.click(screen.getByText("2개 가져오기"));
  expect(m.importEvents).toHaveBeenCalledWith([
    { date: "2026-12-22", start_block: 120, span: 12, label: "회의" },
    { date: "2027-01-05", start_block: 120, span: 12, label: "회의" },
  ]);
  expect(onChanged).toHaveBeenCalledWith("2026-12-22");
  await userEvent.click(await screen.findByText("가져오기 취소"));
  expect(m.cancelImport).toHaveBeenCalledWith(["id0", "id1"]);
  expect(await screen.findByText("2개 가져오기")).toBeTruthy();
});

it("파일 전체 기간을 볼 수 있고, 캘린더 파일이 아니면 이유를 알린다", async () => {
  const { unmount } = render(<ImportDialog file={{ name: "a.ics", text }} onClose={() => {}} onChanged={() => {}} />);
  fireEvent.click(await screen.findByText("파일 전체 기간"));
  expect(await screen.findByText("작년 일")).toBeTruthy();
  unmount();
  render(<ImportDialog file={{ name: "b.zip", text: "PK" }} onClose={() => {}} onChanged={() => {}} />);
  expect(screen.getByRole("alert").textContent).toMatch(/ICS/);
});
