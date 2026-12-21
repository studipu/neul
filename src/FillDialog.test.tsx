// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FillDialog } from "./FillDialog";
import { weekDates } from "./lib/time";
import type { EventDto } from "./types";

// Tauri 커맨드 대신 가짜 데이터
vi.mock("./lib/api", () => ({
  // 월요일 평소 패턴: 09:00 팀 회의 1시간(신뢰도 80%), 12:00 점심 1시간
  getDaySuggestions: vi.fn(async (weekday: number) =>
    weekday === 0
      ? {
          "36": { activity_id: "a", label: "팀 회의", color: null, score: 1, confidence: 0.8, span: 4, start_block: 36, count: 3 },
          "48": { activity_id: "b", label: "점심", color: null, score: 1, confidence: 0.9, span: 4, start_block: 48, count: 3 },
        }
      : {},
  ),
  // 지난주(12/14 주) 화요일 10:00 운동 30분
  getWeek: vi.fn(async () => [ev("2026-12-15", 40, 2, "운동")]),
}));

function ev(date: string, start: number, span: number, label: string): EventDto {
  return {
    id: `${date}-${start}`,
    date,
    weekday: 0,
    start_block: start,
    span,
    activity_id: "x",
    label,
    tags: [],
    color: null,
    category_id: null,
    source: "manual",
    updated_at: 0,
    important: false,
  };
}

const monday = new Date(2026, 11, 21); // 2026-12-21 (월)
const days = weekDates(monday);

function setup(events: EventDto[] = [], selectedCol = 0) {
  const onApply = vi.fn(async () => {});
  const onClose = vi.fn();
  render(
    <FillDialog
      weekStart={monday}
      days={days}
      selectedCol={selectedCol}
      events={events}
      onClose={onClose}
      onApply={onApply}
    />,
  );
  return { onApply, onClose, user: userEvent.setup() };
}

afterEach(cleanup);

describe("FillDialog", () => {
  it("평소 패턴 후보를 보여 주고, 기존 일정과 겹치는 것은 고를 수 없다", async () => {
    // 월요일 12:30 에 이미 일정 → 점심(12:00–13:00)은 겹침
    const { onApply, user } = setup([ev("2026-12-21", 50, 2, "기존")]);
    await screen.findByText("팀 회의");
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes).toHaveLength(1);
    expect(boxes[0].checked).toBe(true);
    expect(screen.getByText("겹쳐서 건너뛰는 1개")).toBeTruthy();
    expect(screen.getByText("이미 있는 일정과 겹침")).toBeTruthy();
    expect(screen.getByText(/평소 80%/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "1개 채우기" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    const items = (onApply.mock.calls[0] as unknown[])[0] as { label: string; date: string; start_block: number }[];
    expect(items.map((i) => [i.label, i.date, i.start_block])).toEqual([["팀 회의", "2026-12-21", 36]]);
  });

  it("체크를 풀면 저장 대상에서 빠지고, 0개면 버튼이 꺼진다", async () => {
    const { user } = setup();
    await screen.findByText("팀 회의");
    expect(screen.getByRole("button", { name: "2개 채우기" })).toBeTruthy();
    for (const b of screen.getAllByRole("checkbox")) await user.click(b);
    expect((screen.getByRole("button", { name: "0개 채우기" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("전주 그대로 + 한 주 전체: 날짜를 7일 뒤로 옮긴다", async () => {
    const { onApply, user } = setup();
    await screen.findByText("팀 회의");
    await user.click(screen.getByRole("button", { name: "전주 그대로" }));
    await user.click(screen.getByRole("button", { name: "한 주 전체" }));
    await screen.findByText("운동");
    expect(screen.getByText("화요일 12/22")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "1개 채우기" }));
    const items = (onApply.mock.calls[0] as unknown[])[0] as { date: string; start_block: number; span: number }[];
    expect(items).toMatchObject([{ date: "2026-12-22", start_block: 40, span: 2 }]);
  });

  it("전주 그대로 + 월요일만: 화요일 기록은 나오지 않는다", async () => {
    const { user } = setup();
    await screen.findByText("팀 회의");
    await user.click(screen.getByRole("button", { name: "전주 그대로" }));
    await screen.findByText(/전주 월요일에 기록된 일정이 없습니다/);
  });

  it("패턴이 없는 요일은 안내 문구를 보여 준다", async () => {
    setup([], 2);
    await screen.findByText(/수요일에 채울 만큼 반복된 패턴이 아직 없습니다/);
  });

  it("범위를 누르거나 체크를 바꾼 뒤에도 Enter 로 채운다", async () => {
    const { onApply, user } = setup();
    await screen.findByText("팀 회의");
    await user.click(screen.getByRole("button", { name: "한 주 전체" }));
    await screen.findByText("팀 회의");
    await user.click(screen.getAllByRole("checkbox")[0]);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    const items = (onApply.mock.calls[0] as unknown[])[0] as { label: string }[];
    expect(items.map((i) => i.label)).toEqual(["점심"]);
  });

  it("Enter 로 채우고 Esc 로 닫는다", async () => {
    const { onApply, onClose, user } = setup();
    await screen.findByText("팀 회의");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("저장이 실패하면 창을 닫지 않고 오류를 보여 준다", async () => {
    const onApply = vi.fn(async () => {
      throw "디스크 오류";
    });
    const onClose = vi.fn();
    render(
      <FillDialog weekStart={monday} days={days} selectedCol={0} events={[]} onClose={onClose} onApply={onApply} />,
    );
    const user = userEvent.setup();
    await screen.findByText("팀 회의");
    await user.click(screen.getByRole("button", { name: "2개 채우기" }));
    await screen.findByText(/저장하지 못했습니다: 디스크 오류/);
    expect(onClose).not.toHaveBeenCalled();
  });
});
