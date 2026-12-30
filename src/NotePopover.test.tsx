// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { createRef } from "react";
import { NotePopover, type NotePopoverHandle } from "./NotePopover";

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

const openWithRef = (save: (t: string) => Promise<void>, initial: string) => {
  const ref = createRef<NotePopoverHandle>();
  const onClose = vi.fn();
  render(<NotePopover ref={ref} title="t" initial={initial} x={0} y={0} onSave={save} onClose={onClose} />);
  return { ref, onClose, area: screen.getByLabelText("메모") as HTMLTextAreaElement };
};

it("쓰는 중에 Claude 가 덧붙인 글을 합쳐 저장하고, 커서 자리를 지킨다", async () => {
  const save = vi.fn(async () => {});
  const { ref, onClose, area } = openWithRef(save, "기획서");
  await userEvent.keyboard(" 마감");
  act(() => ref.current!.append("우유 사기", "기획서\n우유 사기"));
  act(() => ref.current!.append("택배", "기획서\n우유 사기\n택배"));
  expect(area.value).toBe("기획서 마감\n우유 사기\n택배");
  expect(area.selectionStart).toBe("기획서 마감".length);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(save).toHaveBeenLastCalledWith("기획서 마감\n우유 사기\n택배");
});

it("한글 조합이 끝난 뒤에 합치고, 이미 덧붙은 글이면 다시 넣지 않는다", () => {
  const { ref, area } = openWithRef(async () => {}, "가");
  act(() => ref.current!.append("이미", "가"));
  expect(area.value).toBe("가");
  fireEvent.compositionStart(area);
  act(() => ref.current!.append("우유", "가\n우유"));
  expect(area.value).toBe("가");
  fireEvent.compositionEnd(area);
  expect(area.value).toBe("가\n우유");
});
