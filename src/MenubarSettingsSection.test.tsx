// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ menubarGet: vi.fn(), menubarSet: vi.fn() }));
vi.mock("./lib/api", () => api);
import { MenubarSettingsSection } from "./MenubarSettingsSection";

afterEach(cleanup);
const box = () => screen.getByRole("checkbox") as HTMLInputElement;

it("저장된 값을 보이고, 끄면 저장한다", async () => {
  api.menubarGet.mockResolvedValue(true);
  api.menubarSet.mockResolvedValue(false);
  render(<MenubarSettingsSection />);
  await waitFor(() => expect(box().checked).toBe(true));
  await userEvent.click(box());
  expect(api.menubarSet).toHaveBeenCalledWith(false);
  expect(box().checked).toBe(false);
});

it("저장하지 못하면 원래 값으로 두고 알린다", async () => {
  api.menubarGet.mockResolvedValue(true);
  api.menubarSet.mockRejectedValue("잠김");
  render(<MenubarSettingsSection />);
  await waitFor(() => expect(box().checked).toBe(true));
  await userEvent.click(box());
  expect(await screen.findByText("바꾸지 못했습니다: 잠김")).toBeTruthy();
  expect(box().checked).toBe(true);
});
