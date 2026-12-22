// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { WidgetQuickAdd } from "./WidgetQuickAdd";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const cand = {
  date: "2026-12-24", weekday: 3, start: "15:00", end: "15:30", duration_minutes: 30,
  start_block: 180, span: 6, label: "치과", error: null,
};
const box = () => screen.getByLabelText("빠른 추가") as HTMLInputElement;

beforeEach(() => {
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === "widget_parse") return { candidates: [cand], engine: "rule" };
    if (cmd === "widget_commit") return [{ id: "e1", date: cand.date, start_block: 180, label: "치과" }];
    throw new Error(cmd);
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("reads, shows and saves with two Enters", async () => {
  const onSaved = vi.fn();
  render(<WidgetQuickAdd onSaved={onSaved} />);
  await userEvent.type(box(), "내일 3시 치과 30분{Enter}");
  expect(invoke).toHaveBeenCalledWith("widget_parse", { text: "내일 3시 치과 30분" });
  expect(await screen.findByText("치과")).toBeTruthy();
  expect(screen.getByText(/15:00–15:30/)).toBeTruthy();
  expect(screen.getByText("앱이 읽음")).toBeTruthy();
  await userEvent.keyboard("{Enter}");
  expect(invoke).toHaveBeenCalledWith("widget_commit", {
    items: [{ date: "2026-12-24", start_block: 180, span: 6, label: "치과" }],
  });
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(box().value).toBe("");
});

it("does not save when a candidate has an error", async () => {
  vi.mocked(invoke).mockImplementation(async () => ({
    candidates: [{ ...cand, error: "기존 일정(회의)과 겹칩니다" }],
    engine: "llm",
  }));
  render(<WidgetQuickAdd onSaved={vi.fn()} />);
  await userEvent.type(box(), "3시 치과{Enter}");
  expect(await screen.findByText("기존 일정(회의)과 겹칩니다")).toBeTruthy();
  expect((screen.getByText("저장 ↵") as HTMLButtonElement).disabled).toBe(true);
  await userEvent.keyboard("{Enter}");
  expect(invoke).not.toHaveBeenCalledWith("widget_commit", expect.anything());
});

it("shows parse errors and clears them with Escape", async () => {
  vi.mocked(invoke).mockRejectedValue("언제인지 알 수 없습니다");
  const onEscape = vi.fn();
  render(<WidgetQuickAdd onSaved={vi.fn()} onEscape={onEscape} />);
  await userEvent.type(box(), "고마워{Enter}");
  expect(await screen.findByText("언제인지 알 수 없습니다")).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByText("언제인지 알 수 없습니다")).toBeNull();
  expect(onEscape).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  expect(onEscape).toHaveBeenCalledTimes(1);
});
