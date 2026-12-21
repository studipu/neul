// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DayColumn } from "./DayColumn";
import type { CellOccupant, ScheduleEntry } from "./types";
import { rowStarts } from "../../lib/grid";

function setup(unit: number, rowHeight: number, events: ScheduleEntry[]) {
  const occ = new Map<number, CellOccupant>();
  for (const e of events)
    for (let k = 0; k < e.span; k++) occ.set(e.start_block + k, { event: e, isStart: k === 0 });
  const noop = () => {};
  return render(
    <DayColumn
      col={0}
      isToday={false}
      visibleBlocks={rowStarts(84, 281, unit)}
      rangeStart={84}
      rowHeight={rowHeight}
      unit={unit}
      blockMinutes={5}
      isHourStart={(b) => b % 12 === 0}
      cellAt={(_c, b) => occ.get(b)}
      selected={{ col: 1, block: 84 }}
      onSelect={noop}
      onOpen={noop}
      onEventContext={noop}
      editing={null}
      onEditChange={noop}
      onEditCommit={noop}
      onEditCancel={noop}
    />
  );
}

const ev = (id: string, start_block: number, span: number): ScheduleEntry => ({
  id,
  label: id,
  start_block,
  span,
});

afterEach(cleanup);

describe("DayColumn 줄 단위", () => {
  it("1시간 보기: 줄 중간에서 시작하는 일정도 정확한 위치·높이로 그린다", () => {
    // 09:15–09:45 (블록 111, 6칸), 10:00–11:30 (120, 18칸)
    const { container } = setup(12, 36, [ev("a", 111, 6), ev("b", 120, 18)]);
    const blocks = [...container.querySelectorAll<HTMLElement>(".ds-event")];
    expect(blocks.map((b) => b.textContent)).toEqual(["a", "b"]);
    // 07:00 기준 27블록 = 2.25줄 → 81px, 6블록 = 0.5줄 → 18px
    expect(blocks[0].style.top).toBe("81px");
    expect(blocks[0].style.height).toBe("18px");
    expect(blocks[1].style.top).toBe("108px");
    expect(blocks[1].style.height).toBe("54px");
    // 배경 줄은 17개(07:00–23:00), 각 36px
    expect(container.querySelectorAll(".ds-bg-cell").length).toBe(17);
  });

  it("5분 보기: 한 블록이 한 줄", () => {
    const { container } = setup(1, 12, [ev("a", 111, 6)]);
    const el = container.querySelector<HTMLElement>(".ds-event")!;
    expect(el.style.top).toBe(`${27 * 12}px`);
    expect(el.style.height).toBe("72px");
    expect(container.querySelectorAll(".ds-bg-cell").length).toBe(198);
  });
});

describe("DayColumn 편집칸", () => {
  function Editor({ save }: { save: (v: string) => void }) {
    const [value, setValue] = useState<string | null>("");
    const noop = () => {};
    return (
      <>
        <DayColumn
          col={0}
          isToday={false}
          visibleBlocks={rowStarts(84, 281, 3)}
          rangeStart={84}
          rowHeight={18}
          unit={3}
          blockMinutes={5}
          isHourStart={(b) => b % 12 === 0}
          cellAt={() => undefined}
          selected={{ col: 0, block: 84 }}
          onSelect={noop}
          onOpen={noop}
          onEventContext={noop}
          editing={value === null ? null : { col: 0, block: 84, value, span: 3 }}
          onEditChange={setValue}
          onEditCommit={() => {
            save(value ?? "");
            setValue(null);
          }}
          onEditCancel={() => setValue(null)}
        />
        <button>밖</button>
      </>
    );
  }

  it("Esc 는 저장하지 않고, Enter 와 바깥 클릭은 한 번만 저장한다", async () => {
    for (const [act, times] of [
      ["{Escape}", 0],
      ["{Enter}", 1],
      [null, 1],
    ] as const) {
      const save = vi.fn();
      render(<Editor save={save} />);
      await userEvent.type(screen.getByRole("textbox"), "회의");
      if (act) await userEvent.keyboard(act);
      else await userEvent.click(screen.getByText("밖"));
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(save).toHaveBeenCalledTimes(times);
      cleanup();
    }
  });
});
