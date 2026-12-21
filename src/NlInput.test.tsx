// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "./lib/api";
import { NlInput } from "./NlInput";

vi.mock("./lib/api", () => ({ llmStatus: vi.fn(), llmParse: vi.fn(), llmCommit: vi.fn(), getRange: vi.fn() }));

const ok = { enabled: true, reachable: true, model: "m", model_installed: true, models: [], error: null };
const cand = {
  date: "2026-12-23", weekday: 2, start: "10:00", end: "11:00", duration_minutes: 60,
  start_block: 120, span: 12, label: "보고서", error: null,
};
const setup = (draft = "") => {
  const p = { draft, onDraft: vi.fn(), onClose: vi.fn(), onOpenSettings: vi.fn(), onBeforeSave: vi.fn(async () => {}), onSaved: vi.fn() };
  render(<NlInput {...p} />);
  return p;
};
const box = () => screen.getAllByRole("textbox")[0] as HTMLTextAreaElement;
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;

beforeEach(() => {
  vi.mocked(api.llmStatus).mockResolvedValue(ok);
  vi.mocked(api.llmParse).mockResolvedValue([cand]);
  vi.mocked(api.getRange).mockResolvedValue([]);
  vi.mocked(api.llmCommit).mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("변환 뒤에도 입력칸에 포커스가 있고, Enter 로는 저장하지 않고 ⌘Enter 로 저장한다", async () => {
  const p = setup();
  await userEvent.type(box(), "내일 보고서{Enter}");
  await screen.findByDisplayValue("보고서");
  expect(document.activeElement).toBe(box());
  expect(api.llmCommit).not.toHaveBeenCalled();
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  await waitFor(() => expect(p.onSaved).toHaveBeenCalled());
  expect(p.onBeforeSave).toHaveBeenCalledWith(["2026-12-23"]);
});

it("변환 중 Esc 는 창을 닫지 않고 취소하며, 늦게 온 답은 버린다", async () => {
  let done!: (v: (typeof cand)[]) => void;
  vi.mocked(api.llmParse).mockReturnValue(new Promise((r) => (done = r)));
  const p = setup();
  await userEvent.type(box(), "내일 보고서{Enter}");
  await screen.findByText(/변환 중/);
  await userEvent.keyboard("{Escape}");
  expect(p.onClose).not.toHaveBeenCalled();
  done([cand]);
  await Promise.resolve();
  expect(screen.queryByDisplayValue("보고서")).toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(p.onClose).toHaveBeenCalledTimes(1);
});

it("쓰던 문장을 이어서 보여 주고, 연결을 다시 확인할 수 있다", async () => {
  vi.mocked(api.llmStatus).mockResolvedValueOnce({ ...ok, reachable: false, error: "연결할 수 없습니다" });
  setup("쓰던 문장");
  expect(box().value).toBe("쓰던 문장");
  await userEvent.click(await screen.findByText("다시 확인"));
  await screen.findByText(/연결됨/);
});

it("겹쳐서 막힌 후보를 고치면 저장된다 — 고치던 칸에서 바로 ⌘Enter 를 눌러도", async () => {
  vi.mocked(api.getRange).mockImplementation(async (from, to) =>
    from <= cand.date && cand.date <= to ? [{ date: cand.date, start_block: 120, span: 12, label: "회의" } as never] : []
  );
  setup();
  await userEvent.type(box(), "내일 보고서{Enter}");
  await screen.findByText(/이미 있는 일정과 겹칩니다: 10:00–11:00 회의/);
  await userEvent.click(field("1번째 이름"));
  await userEvent.keyboard("초안");
  await userEvent.click(field("1번째 시작 시각"));
  await userEvent.keyboard("오후 1시{Meta>}{Enter}{/Meta}");
  await waitFor(() => expect(api.llmCommit).toHaveBeenCalledTimes(1));
  expect(api.llmCommit).toHaveBeenCalledWith([{ date: cand.date, start_block: 156, span: 12, label: "초안" }]);
});

it("고치던 칸의 Esc 는 값만 되돌리고 창은 닫지 않는다", async () => {
  const p = setup();
  await userEvent.type(box(), "내일 보고서{Enter}");
  await screen.findByDisplayValue("보고서");
  await userEvent.click(field("1번째 시작 시각"));
  await userEvent.keyboard("15{Escape}");
  expect(field("1번째 시작 시각").value).toBe("10:00");
  expect(p.onClose).not.toHaveBeenCalled();
});
