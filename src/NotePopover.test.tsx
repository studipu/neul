// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { NotePopover } from "./NotePopover";

afterEach(cleanup);

const open = (onSave: (t: string) => Promise<void>, initial = "") => {
  const onClose = vi.fn();
  render(
    <NotePopover title="12월 22일 화요일" initial={initial} x={0} y={0} onSave={onSave} onClose={onClose} />
  );
  return onClose;
};

it("Esc 로 닫으면 저장하고, 바뀐 것이 없으면 저장하지 않는다", async () => {
  const save = vi.fn(async () => {});
  let onClose = open(save, "기획서");
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(save).not.toHaveBeenCalled();
  cleanup();

  onClose = open(save, "기획서");
  await userEvent.keyboard(" 마감{Escape}");
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(save.mock.calls).toEqual([["기획서 마감"]]);
});

it("닫지 않아도 잠시 뒤 저장한다", async () => {
  const save = vi.fn(async () => {});
  open(save);
  await userEvent.keyboard("장보기");
  await waitFor(() => expect(save).toHaveBeenCalledWith("장보기"), { timeout: 1500 });
  expect(await screen.findByText("저장됨")).toBeTruthy();
});

it("저장에 실패하면 닫지 않고, 다시 닫을 때 재시도한다", async () => {
  const save = vi.fn<(t: string) => Promise<void>>().mockRejectedValueOnce(new Error("x"));
  save.mockResolvedValue(undefined);
  const onClose = open(save);
  await userEvent.keyboard("회의{Escape}");
  expect(await screen.findByText(/저장하지 못했습니다/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  await userEvent.click(document.body);
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(save).toHaveBeenLastCalledWith("회의");
});
