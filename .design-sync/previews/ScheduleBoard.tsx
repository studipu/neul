import { ScheduleBoard } from "schedule-ui";

const WEEK = ["월", "화", "수", "목", "금"];

// Mock week of entries: { col, ...ScheduleEntry }.
const raw = [
  { col: 0, id: "m1", label: "아침 운동", start_block: 16, span: 2, color: "#7cf5b0" },
  { col: 0, id: "m2", label: "팀 스탠드업", start_block: 20, span: 1, color: "#7c9cf5" },
  { col: 1, id: "t1", label: "집중 업무", start_block: 18, span: 4, color: "#f5d97c" },
  { col: 2, id: "w1", label: "팀 회의", start_block: 22, span: 3, color: "#7c9cf5" },
  { col: 3, id: "r1", label: "점심 약속", start_block: 24, span: 2, color: "#f59e7c" },
  { col: 4, id: "f1", label: "주간 회고", start_block: 28, span: 2, color: "#b79cf5" },
];

const occ = new Map<string, any>();
for (const e of raw) {
  for (let k = 0; k < e.span; k++) {
    occ.set(e.col + ":" + (e.start_block + k), {
      event: e,
      isStart: k === 0,
    });
  }
}
const cellAt = (col: number, block: number) => occ.get(col + ":" + block);

const visibleBlocks = Array.from({ length: 18 }, (_, i) => 14 + i); // 07:00 ~ 16:00
const isHourStart = (b: number) => b % 2 === 0;
const formatTime = (b: number) => {
  const m = b * 30;
  const h = Math.floor(m / 60) % 24;
  const mm = m % 60;
  return String(h).padStart(2, "0") + ":" + String(mm).padStart(2, "0");
};
const columns = WEEK.map((label, i) => ({ label, sub: 22 + i, isToday: i === 2 }));

export const WeekView = () => (
  <div
    style={{
      display: "flex",
      flexDirection: "column",
      height: visibleBlocks.length * 28 + 60,
      background: "var(--ds-bg)",
    }}
  >
    <ScheduleBoard
      columns={columns}
      visibleBlocks={visibleBlocks}
      rangeStart={14}
      rowHeight={28}
      formatTime={formatTime}
      isHourStart={isHourStart}
      cellAt={cellAt}
      selected={{ col: 1, block: 24 }}
      onSelect={() => {}}
      onOpen={() => {}}
      onEventContext={() => {}}
      ghost={{
        col: 1,
        block: 24,
        label: "운동",
        span: 2,
        confidence: 0.71,
        candCount: 2,
        candIdx: 0,
      }}
      editing={null}
      onEditChange={() => {}}
      onEditCommit={() => {}}
      onEditCancel={() => {}}
    />
  </div>
);
