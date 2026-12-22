// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { DayColumn, type DayColumnProps } from "./DayColumn";
import type { CellOccupant, ScheduleEntry } from "./types";
import { rowStarts } from "../../lib/grid";

function setup(
  unit: number,
  rowHeight: number,
  events: ScheduleEntry[],
  extra: Partial<DayColumnProps> = {}
) {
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
      {...extra}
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

describe("DayColumn 선택과 추천", () => {
  const time = (c: HTMLElement) => c.querySelector(".ds-selection__time")?.textContent;

  it("빈 칸 여러 개를 고르면 시간과 길이를 적는다", () => {
    const { container } = setup(3, 18, [], { selRange: { start: 156, end: 167 } });
    expect(time(container)).toBe("13:00–14:00 · 1시간");
  });

  it("한 칸이거나 일정이 끼어 있으면 적지 않는다", () => {
    const one = setup(3, 18, [], { selRange: { start: 156, end: 158 } });
    expect(time(one.container)).toBeUndefined();
    cleanup();
    const busy = setup(3, 18, [ev("a", 160, 2)], { selRange: { start: 156, end: 167 } });
    expect(time(busy.container)).toBeUndefined();
  });

  it("추천이 뜨면 선택 테두리 대신 추천 틀만 보인다", () => {
    const { container } = setup(3, 18, [], {
      selRange: { start: 156, end: 158 },
      ghost: { col: 0, block: 156, label: "점심", span: 12, candCount: 2, candIdx: 0 },
    });
    expect(container.querySelector(".ds-selection")).toBeNull();
    expect(container.querySelector(".ds-ghost")?.textContent).toBe("점심Tab");
    expect(container.querySelectorAll(".ds-ghost__dot")).toHaveLength(2);
  });
});
