// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ mcpGet: vi.fn(), mcpSet: vi.fn() }));
vi.mock("./lib/api", () => api);
import { McpSettingsSection } from "./McpSettingsSection";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const add = () => screen.getByRole("checkbox", { name: /추가하도록/ }) as HTMLInputElement;
const read = () => screen.getByRole("checkbox", { name: /조회와/ }) as HTMLInputElement;
const open = async (access: string, command = "/Applications/Neul.app/Contents/MacOS/neul") => {
  api.mcpGet.mockResolvedValue({ access, command });
  api.mcpSet.mockImplementation(async (a: string) => a);
  render(<McpSettingsSection />);
  await waitFor(() => expect(add().disabled).toBe(false));
};

it("꺼져 있으면 조회를 켤 수 없고, 추가부터 차례로 켠다", async () => {
  await open("off");
  expect(add().checked).toBe(false);
  expect(read().disabled).toBe(true);
  expect(screen.queryByText(/claude mcp add/)).toBeNull();
  await userEvent.click(add());
  expect(api.mcpSet).toHaveBeenLastCalledWith("add");
  expect(read().checked).toBe(false);
  await userEvent.click(read());
  expect(api.mcpSet).toHaveBeenLastCalledWith("read");
  expect(
    screen.getByText("claude mcp add --scope user neul -- /Applications/Neul.app/Contents/MacOS/neul --mcp"),
  ).toBeTruthy();
});

it("추가를 끄면 조회도 함께 꺼진다", async () => {
  await open("read");
  await userEvent.click(add());
  expect(api.mcpSet).toHaveBeenLastCalledWith("off");
  expect(read().checked).toBe(false);
});

it("빈칸이 든 경로는 따옴표로 감싼다", async () => {
  await open("add", "/My Apps/Neul.app/neul");
  expect(screen.getByText("claude mcp add --scope user neul -- '/My Apps/Neul.app/neul' --mcp")).toBeTruthy();
});

it("저장하지 못하면 원래 값으로 두고 알린다", async () => {
  await open("off");
  api.mcpSet.mockRejectedValue("잠김");
  await userEvent.click(add());
  expect(await screen.findByText("바꾸지 못했습니다: 잠김")).toBeTruthy();
  expect(add().checked).toBe(false);
});
