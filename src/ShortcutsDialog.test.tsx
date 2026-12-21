// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { ShortcutsDialog } from "./ShortcutsDialog";

afterEach(cleanup);

it("열리면 포커스를 받고 Esc 로 닫힌다", async () => {
  const onClose = vi.fn();
  render(<ShortcutsDialog onClose={onClose} />);
  expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "단축키" }));
  await userEvent.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledTimes(1);
});
