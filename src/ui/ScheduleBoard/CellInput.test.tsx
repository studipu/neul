// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CellInput } from "./CellInput";

afterEach(cleanup);

function Harness({ save, idle = "" }: { save: (v: string) => void; idle?: string }) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <>
      <div onKeyDown={(e) => e.key === "Enter" && value === null && setValue(idle)}>
        <CellInput
          inputRef={{ current: null }}
          style={{}}
          unit={3}
          idleValue={idle}
          editing={value === null ? null : { col: 0, block: 0, span: 3, value }}
          onType={setValue}
          onEditChange={setValue}
          onEditCommit={() => {
            save(value ?? "");
            setValue(null);
          }}
          onEditCancel={() => setValue(null)}
        />
      </div>
      <button>밖</button>
    </>
  );
}
const box = () => screen.getByRole("textbox") as HTMLInputElement;
const isOpen = () => !box().className.includes("idle");
const compose = (...steps: string[]) => {
  fireEvent.compositionStart(box());
  for (const v of steps) fireEvent.change(box(), { target: { value: v } });
};

it("첫 글자부터 같은 입력칸에서 조합한다", () => {
  render(<Harness save={vi.fn()} />);
  const before = box();
  before.focus();
  compose("ㅎ", "하", "한");
  expect(box()).toBe(before);
  expect(document.activeElement).toBe(before);
  expect(before.value).toBe("한");
  expect(isOpen()).toBe(true);
});

it("조합 중 Enter 는 글자가 확정된 뒤 한 번만 저장하고, 겹쳐 온 Enter 로 다시 열지 않는다", async () => {
  const save = vi.fn();
  render(<Harness save={save} />);
  box().focus();
  compose("한", "한글");
  fireEvent.keyDown(box(), { key: "Enter" });
  expect(save).not.toHaveBeenCalled();
  fireEvent.compositionEnd(box());
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledWith("한글");
  fireEvent.keyDown(box(), { key: "Enter" });
  expect(isOpen()).toBe(false);
  fireEvent.keyUp(box(), { key: "Enter" });
  fireEvent.keyDown(box(), { key: "Enter" });
  expect(isOpen()).toBe(true);
});

it("Esc 는 저장하지 않고, Enter 와 바깥 클릭은 한 번만 저장한다", async () => {
  for (const [act, times] of [
    ["{Escape}", 0],
    ["{Enter}", 1],
    [null, 1],
  ] as const) {
    const save = vi.fn();
    render(<Harness save={save} />);
    box().focus();
    await userEvent.keyboard("회의");
    if (act) await userEvent.keyboard(act);
    await userEvent.click(screen.getByText("밖"));
    expect(isOpen()).toBe(false);
    expect(save).toHaveBeenCalledTimes(times);
    cleanup();
  }
});

it("일정 위에서 치면 라벨 뒤에 이어 쓴다", async () => {
  const save = vi.fn();
  render(<Harness save={save} idle="팀 회의" />);
  box().focus();
  await userEvent.keyboard(" 준비{Enter}");
  expect(save).toHaveBeenCalledWith("팀 회의 준비");
});
