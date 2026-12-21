// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  listBackups: vi.fn(),
  backupNow: vi.fn(async () => {}),
  restoreBackup: vi.fn(async () => {}),
  exportEvents: vi.fn(),
  openFolder: vi.fn(async () => {}),
}));
vi.mock("./lib/api", () => m);

import { DataSettingsSection } from "./DataSettingsSection";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const list = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `b${i}`, kind: "daily", size: 2048, modified: Date.UTC(2026, 11, 20 - i) }));

it("되돌리기는 한 번 더 확인한 뒤에만 실행한다", async () => {
  m.listBackups.mockResolvedValue(list(1));
  render(<DataSettingsSection />);
  await userEvent.click(await screen.findByText("되돌리기"));
  expect(m.restoreBackup).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("취소"));
  expect(screen.queryByText("되돌리고 다시 시작")).toBeNull();
  await userEvent.click(screen.getByText("되돌리기"));
  await userEvent.click(screen.getByText("되돌리고 다시 시작"));
  expect(m.restoreBackup).toHaveBeenCalledWith("b0");
});

it("백업은 다섯 개만 보이고 더 볼 수 있다. 지금 백업하면 목록을 다시 읽는다", async () => {
  m.listBackups.mockResolvedValue(list(7));
  render(<DataSettingsSection />);
  await userEvent.click(await screen.findByText("2개 더 보기"));
  expect(screen.getAllByText("되돌리기")).toHaveLength(7);
  await userEvent.click(screen.getByText("지금 백업"));
  expect(await screen.findByText("지금 상태를 백업했습니다.")).toBeTruthy();
  expect(m.listBackups).toHaveBeenCalledTimes(2);
});

it("내보낸 파일 이름과 실패한 이유를 알려 준다", async () => {
  m.listBackups.mockResolvedValue([]);
  m.exportEvents.mockResolvedValueOnce({ name: "늘 일정.csv", count: 12 }).mockRejectedValueOnce("내보낼 일정이 없습니다");
  render(<DataSettingsSection />);
  await userEvent.click(screen.getByText("엑셀용(CSV)"));
  expect(await screen.findByText(/늘 일정\.csv.*일정 12개/)).toBeTruthy();
  await userEvent.click(screen.getByText("다른 캘린더 앱용(ICS)"));
  expect((await screen.findByRole("alert")).textContent).toBe("내보낼 일정이 없습니다");
});
