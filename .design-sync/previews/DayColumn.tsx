import { DayColumn } from "schedule-ui";

// One weekday's worth of entries, keyed "col:block".
const raw = [
  { id: "a", label: "아침 운동", start_block: 16, span: 2, color: "#7cf5b0" },
  { id: "b", label: "팀 회의", start_block: 22, span: 3, color: "#7c9cf5" },
  { id: "c", label: "점심", start_block: 26, span: 2, color: "#f59e7c" },
];
const occ = new Map<string, any>();
for (const e of raw) {
  for (let k = 0; k < e.span; k++) {
    occ.set("0:" + (e.start_block + k), { event: e, isStart: k === 0 });
  }
}
const cellAt = (_col: number, block: number) => occ.get("0:" + block);
const visibleBlocks = Array.from({ length: 18 }, (_, i) => 14 + i); // 07:00 ~ 16:00
const isHourStart = (b: number) => b % 2 === 0;

export const Filled = () => (
  <div
    style={{
      position: "relative",
      width: 200,
      height: visibleBlocks.length * 28,
      background: "var(--ds-bg)",
    }}
  >
    <DayColumn
      col={0}
      isToday
      visibleBlocks={visibleBlocks}
      rangeStart={14}
      rowHeight={28}
      isHourStart={isHourStart}
      cellAt={cellAt}
      selected={{ col: 0, block: 20 }}
      onSelect={() => {}}
      onOpen={() => {}}
      onEventContext={() => {}}
      editing={null}
      onEditChange={() => {}}
      onEditCommit={() => {}}
      onEditCancel={() => {}}
    />
  </div>
);
