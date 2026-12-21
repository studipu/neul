import { useRef, type MouseEvent as ReactMouseEvent } from "react";
import { EventBlock } from "../EventBlock/EventBlock";
import { GhostSuggestion } from "../GhostSuggestion/GhostSuggestion";
import type {
  CellOccupant,
  EditingCell,
  GhostState,
  ScheduleEntry,
  SelectedCell,
} from "./types";

export interface DayColumnProps<E extends ScheduleEntry = ScheduleEntry> {
  col: number;
  isToday: boolean;
  visibleBlocks: number[];
  rangeStart: number;
  rowHeight: number;
  /** Blocks per visible row (1 = one row per block). `visibleBlocks` steps by
     this; events not aligned to it are still drawn at their exact position. */
  unit?: number;
  /** Minutes per block (duration text). */
  blockMinutes: number;
  isHourStart: (block: number) => boolean;
  cellAt: (col: number, block: number) => CellOccupant<E> | undefined;
  selected: SelectedCell;
  /** Multi-block selection range for this column (overrides the single `selected`
     highlight when provided). */
  selRange?: { start: number; end: number };
  onSelect: (block: number) => void;
  /** Mouse pressed on a cell — begins a drag selection (falls back to onSelect). */
  onCellMouseDown?: (block: number) => void;
  /** Pointer entered a cell (used to extend a drag selection). */
  onCellMouseEnter?: (block: number) => void;
  onOpen: (block: number) => void;
  onEventContext: (event: E, x: number, y: number) => void;
  /** Mouse pressed on an event block — may begin a move drag. `grabOffset` is
     how many blocks below the event's start the pointer landed. */
  onEventMouseDown?: (
    event: E,
    grabOffset: number,
    e: ReactMouseEvent<HTMLDivElement>
  ) => void;
  /** Mouse pressed on an event's top/bottom edge handle — may begin a resize.
     Handles are rendered only when this is provided. */
  onEventResizeStart?: (
    event: E,
    edge: "top" | "bottom",
    e: ReactMouseEvent<HTMLDivElement>
  ) => void;
  /** Drop preview for this column while an event is being dragged. */
  dragPreview?: { block: number; span: number; label: string; copy: boolean };
  /** Id of the event currently being dragged (dimmed at its origin). */
  draggingId?: string;
  /** Current time in blocks (may be fractional); draws the now line. */
  nowBlock?: number;
  /** Copy/cut marquee range for this column. */
  marquee?: { start: number; end: number; cut: boolean };
  ghost?: GhostState;
  editing: EditingCell | null;
  onEditChange: (value: string) => void;
  onEditCommit: () => void;
  onEditCancel: () => void;
  /** Called when Backspace is pressed in an empty merged (span>1) editor — split. */
  onEditSplit?: () => void;
}

function fmtMinutes(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h && m) return `${h}시간 ${m}분`;
  return h ? `${h}시간` : `${m}분`;
}

/** A single weekday column inside `ScheduleBoard`: background grid cells,
   confirmed `EventBlock`s, an optional `GhostSuggestion`, the selection ring,
   and the inline editor. */
export function DayColumn<E extends ScheduleEntry = ScheduleEntry>(
  props: DayColumnProps<E>
) {
  const {
    col,
    isToday,
    visibleBlocks,
    rangeStart,
    rowHeight,
    unit = 1,
    blockMinutes,
    isHourStart,
    cellAt,
    selected,
    selRange,
    onSelect,
    onCellMouseDown,
    onCellMouseEnter,
    onOpen,
    onEventContext,
    onEventMouseDown,
    onEventResizeStart,
    dragPreview,
    draggingId,
    nowBlock,
    marquee,
    ghost,
    editing,
    onEditChange,
    onEditCommit,
    onEditCancel,
    onEditSplit,
  } = props;

  // Enter/Escape already decided what happens to the text. Closing the editor
  // unmounts a focused input, which also fires blur — without this flag that
  // blur would save a cancelled entry (or save a committed one twice).
  const settled = useRef(false);

  // Selection highlight range for this column: explicit range, else the single
  // active cell when it lives here.
  const range =
    selRange ??
    (selected.col === col
      ? { start: selected.block, end: selected.block }
      : undefined);

  const height = visibleBlocks.length * rowHeight;
  const top = (block: number) => ((block - rangeStart) / unit) * rowHeight;
  const len = (span: number) => (span / unit) * rowHeight;

  // Render each event once, from its starting block — scanning every block in
  // view, since with unit > 1 an event may start between row boundaries.
  const viewEnd = visibleBlocks.length
    ? visibleBlocks[visibleBlocks.length - 1] + unit
    : rangeStart;
  const starts: E[] = [];
  for (let b = rangeStart; b < viewEnd; b++) {
    const c: CellOccupant<E> | undefined = cellAt(col, b);
    if (c && c.isStart) starts.push(c.event);
  }
  // The row the pointer is in (its first block), from a y offset in the column.
  const rowAt = (y: number) => rangeStart + Math.floor(y / rowHeight) * unit;

  return (
    <div className={"ds-day-col" + (isToday ? " ds-day-col--today" : "")} style={{ height }}>
      {/* background cells (click target + grid lines). data-col/data-block let a
         move drag resolve the cell under the pointer via elementsFromPoint. */}
      {visibleBlocks.map((b) => (
        <div
          key={b}
          className={"ds-bg-cell" + (isHourStart(b) ? " ds-bg-cell--hour" : "")}
          data-col={col}
          data-block={b}
          style={{ top: top(b), height: rowHeight }}
          onMouseDown={(e) => {
            e.preventDefault();
            (onCellMouseDown ?? onSelect)(b);
          }}
          onMouseEnter={() => onCellMouseEnter?.(b)}
          onDoubleClick={() => onOpen(b)}
        />
      ))}

      {/* now line goes under the events so it never strikes through a label;
         the dot at the column edge stays on top. */}
      {nowBlock !== undefined && (
        <div className="ds-now" style={{ top: top(nowBlock) }} aria-hidden="true" />
      )}

      {/* confirmed events */}
      {starts.map((ev) => (
        <EventBlock
          key={ev.id}
          className={draggingId === ev.id ? "ds-event--dragging" : undefined}
          label={ev.label}
          color={ev.color}
          important={ev.important}
          style={{ top: top(ev.start_block), height: len(ev.span) }}
          title={`${ev.label} · ${fmtMinutes(ev.span * blockMinutes)} (끌어서 이동, Ctrl+끌기로 복사, 위·아래 가장자리를 끌어 길이 조절)`}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(ev.start_block);
            if (onEventMouseDown) {
              // grab = (pointer's row start) − event start, in blocks. Moving by
              // whole rows keeps an off-grid start's offset (09:15 → 10:15).
              const rect = e.currentTarget.getBoundingClientRect();
              const y = top(ev.start_block) + (e.clientY - rect.top);
              const grab = Math.min(ev.span - 1, rowAt(y) - ev.start_block);
              onEventMouseDown(ev, grab, e);
            }
          }}
          onDoubleClick={() => onOpen(ev.start_block)}
          onContextMenu={(e) => {
            e.preventDefault();
            onSelect(ev.start_block);
            onEventContext(ev, e.clientX, e.clientY);
          }}
        />
      ))}

      {/* top/bottom edge handles for resizing (rendered above the blocks so the
         edges win over the block's own move-drag). */}
      {onEventResizeStart &&
        starts.map((ev) =>
          (["top", "bottom"] as const).map((edge) => (
            <div
              key={`${ev.id}-${edge}`}
              className={`ds-resize-handle ds-resize-handle--${edge}`}
              style={{
                top:
                  edge === "top"
                    ? top(ev.start_block) - 3
                    : top(ev.start_block + ev.span) - 4,
              }}
              title={edge === "top" ? "끌어서 시작 시각 조절" : "끌어서 끝 시각 조절"}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                onSelect(ev.start_block);
                onEventResizeStart(ev, edge, e);
              }}
            />
          ))
        )}

      {nowBlock !== undefined && (
        <div className="ds-now-dot" style={{ top: top(nowBlock) }} aria-hidden="true" />
      )}

      {/* ghost preview */}
      {ghost && (
        <GhostSuggestion
          label={ghost.label}
          confidence={ghost.confidence}
          candCount={ghost.candCount}
          candIdx={ghost.candIdx}
          style={{
            top: top(ghost.block) + 1,
            height: len(Math.max(1, ghost.span)) - 2,
          }}
        />
      )}

      {/* copy/cut marquee (marching ants over the source range) */}
      {marquee && (
        <div
          className={"ds-marquee" + (marquee.cut ? " ds-marquee--cut" : "")}
          style={{
            top: top(marquee.start),
            height: len(marquee.end - marquee.start + 1),
          }}
        />
      )}

      {/* drop preview while dragging an event onto this column */}
      {dragPreview && (
        <div
          className={"ds-drop" + (dragPreview.copy ? " ds-drop--copy" : "")}
          style={{
            top: top(dragPreview.block),
            height: len(dragPreview.span),
          }}
        >
          <span className="ds-drop__label">
            {dragPreview.copy ? "+ " : ""}
            {dragPreview.label}
          </span>
        </div>
      )}

      {/* selection ring (single cell or multi-block range) */}
      {range && !editing && (
        <div
          className={
            "ds-selection" +
            (cellAt(col, range.start) ? " ds-selection--on-event" : "")
          }
          style={{
            top: top(range.start),
            height: len(range.end - range.start + 1),
          }}
        />
      )}

      {/* inline editor */}
      {editing && editing.col === col && (
        <input
          className="ds-cell-editor"
          autoFocus
          value={editing.value}
          style={{ top: top(editing.block) + 1, height: Math.max(12, len(editing.span) - 2) }}
          onFocus={() => {
            settled.current = false;
          }}
          onChange={(e) => {
            settled.current = false;
            onEditChange(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              settled.current = true;
              onEditCommit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              settled.current = true;
              onEditCancel();
            } else if (
              e.key === "Backspace" &&
              editing.value === "" &&
              editing.span > unit &&
              onEditSplit
            ) {
              // 병합된 빈 칸에서 Backspace → 낱개 셀로 분할.
              e.preventDefault();
              onEditSplit();
            }
          }}
          onBlur={() => {
            if (!settled.current) onEditCommit();
          }}
        />
      )}
    </div>
  );
}
