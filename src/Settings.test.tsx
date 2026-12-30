// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("./lib/api", () => ({
  listCategories: async () => [],
  listBackups: async () => [],
  autostartGet: async () => false,
  menubarGet: async () => true,
  mcpGet: async () => ({ access: "off", command: "" }),
  llmStatus: async () => ({ enabled: false, installed: false, reachable: false, model: "", model_installed: false, models: [], error: null, pulling: null, pull_error: null }),
  llmGetSettings: async () => ({
    enabled: false,
    base_url: "http://127.0.0.1:11434",
    model: "qwen3:4b",
    timeout_secs: 60,
    auto_category: false,
  }),
  gcalStatus: async () => ({
    client_id: "",
    has_secret: false,
    connected: false,
    sync_from: "2026-12-21",
    calendar_ready: false,
    last_sync_at: null,
    last_error: null,
    needs_reconnect: false,
    pending: 0,
    syncing: false,
  }),
}));

import { Settings, type SettingsTab } from "./Settings";

afterEach(cleanup);

const open = (initialTab?: SettingsTab) => {
  const onClose = vi.fn();
  const noop = () => {};
  render(
    <Settings
      initialTab={initialTab}
      alignH="center"
      alignV="center"
      onAlignH={noop}
      onAlignV={noop}
      onClose={onClose}
    />
  );
  return onClose;
};
const tab = (name: string) => screen.getByRole("tab", { name });

it("지정한 항목으로 열리고 포커스가 창 안에 있다", () => {
  open("category");
  expect(tab("카테고리").getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(tab("카테고리"));
  expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
});

it("위·아래 키로 항목을 옮기고 끝에서 처음으로 돈다. Esc 로 닫는다", async () => {
  const onClose = open();
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(tab("카테고리"));
  await userEvent.keyboard("{ArrowUp}{ArrowUp}");
  expect(tab("Claude 연결").getAttribute("aria-selected")).toBe("true");
  await userEvent.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("다른 항목에 다녀와도 입력 중인 값이 남는다", async () => {
  open("gcal");
  const id = await screen.findByPlaceholderText("….apps.googleusercontent.com");
  await userEvent.type(id, "abc");
  await userEvent.click(tab("시작"));
  await userEvent.click(tab("구글 캘린더"));
  expect((id as HTMLInputElement).value).toBe("abc");
});

it("Tab 은 창 안에서 돈다", async () => {
  open("startup");
  await screen.findByRole("checkbox");
  screen.getByRole("button", { name: "닫기" }).focus();
  await userEvent.tab();
  expect(document.activeElement).toBe(tab("시작"));
  await userEvent.tab({ shift: true });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "닫기" }));
});
