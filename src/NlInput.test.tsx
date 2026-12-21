// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "./lib/api";
import { NlInput } from "./NlInput";

vi.mock("./lib/api", () => ({ llmStatus: vi.fn(), llmParse: vi.fn(), llmCommit: vi.fn() }));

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
const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;

beforeEach(() => {
  vi.mocked(api.llmStatus).mockResolvedValue(ok);
  vi.mocked(api.llmParse).mockResolvedValue([cand]);
  vi.mocked(api.llmCommit).mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("변환 뒤에도 입력칸에 포커스가 있고, Enter 로는 저장하지 않고 ⌘Enter 로 저장한다", async () => {
  const p = setup();
  await userEvent.type(box(), "내일 보고서{Enter}");
  await screen.findByText("보고서");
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
  expect(screen.queryByText("보고서")).toBeNull();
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
