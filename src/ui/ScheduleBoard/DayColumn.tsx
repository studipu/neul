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
  ghost?: GhostState;
  editing: EditingCell | null;
  onEditChange: (value: string) => void;
  onEditCommit: () => void;
  onEditCancel: () => void;
  /** Called when Backspace is pressed in an empty merged (span>1) editor — split. */
  onEditSplit?: () => void;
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
    isHourStart,
    cellAt,
    selected,
    selRange,
    onSelect,
    onCellMouseDown,
    onCellMouseEnter,
    onOpen,
    onEventContext,
    ghost,
    editing,
    onEditChange,
    onEditCommit,
    onEditCancel,
    onEditSplit,
  } = props;

  // Selection highlight range for this column: explicit range, else the single
  // active cell when it lives here.
  const range =
    selRange ??
    (selected.col === col
      ? { start: selected.block, end: selected.block }
      : undefined);

  const height = visibleBlocks.length * rowHeight;
  const top = (block: number) => (block - rangeStart) * rowHeight;

  // Render each event once, from its starting cell.
  const starts = visibleBlocks
    .map((b) => cellAt(col, b))
    .filter((c): c is CellOccupant<E> => !!c && c.isStart)
    .map((c) => c.event);

  return (
    <div className={"ds-day-col" + (isToday ? " ds-day-col--today" : "")} style={{ height }}>
      {/* background cells (click target + grid lines) */}
      {visibleBlocks.map((b) => (
        <div
          key={b}
          className={"ds-bg-cell" + (isHourStart(b) ? " ds-bg-cell--hour" : "")}
          style={{ top: top(b), height: rowHeight }}
          onMouseDown={(e) => {
            e.preventDefault();
            (onCellMouseDown ?? onSelect)(b);
          }}
          onMouseEnter={() => onCellMouseEnter?.(b)}
          onDoubleClick={() => onOpen(b)}
        />
      ))}

      {/* confirmed events */}
      {starts.map((ev) => (
        <EventBlock
          key={ev.id}
          label={ev.label}
          color={ev.color}
          style={{ top: top(ev.start_block) + 1, height: ev.span * rowHeight - 2 }}
          title={`${ev.label} · ${ev.span * 30}분`}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(ev.start_block);
          }}
          onDoubleClick={() => onOpen(ev.start_block)}
          onContextMenu={(e) => {
            e.preventDefault();
            onSelect(ev.start_block);
            onEventContext(ev, e.clientX, e.clientY);
          }}
        />
      ))}

      {/* ghost preview */}
      {ghost && (
        <GhostSuggestion
          label={ghost.label}
          confidence={ghost.confidence}
          candCount={ghost.candCount}
          candIdx={ghost.candIdx}
          style={{
            top: top(ghost.block) + 1,
            height: Math.max(1, ghost.span) * rowHeight - 2,
          }}
        />
      )}

      {/* selection ring (single cell or multi-block range) */}
      {range && !editing && (
        <div
          className="ds-selection"
          style={{
            top: top(range.start),
            height: (range.end - range.start + 1) * rowHeight,
          }}
        />
      )}

      {/* inline editor */}
      {editing && editing.col === col && (
        <input
          className="ds-cell-editor"
          autoFocus
          value={editing.value}
          style={{ top: top(editing.block) + 1, height: editing.span * rowHeight - 2 }}
          onChange={(e) => onEditChange(e.currentTarget.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              onEditCommit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onEditCancel();
            } else if (
              e.key === "Backspace" &&
              editing.value === "" &&
              editing.span > 1 &&
              onEditSplit
            ) {
              // 병합된 빈 칸에서 Backspace → 낱개 셀로 분할.
              e.preventDefault();
              onEditSplit();
            }
          }}
          onBlur={onEditCommit}
        />
      )}
    </div>
  );
}
