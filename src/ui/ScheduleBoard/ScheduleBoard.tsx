import type { KeyboardEvent, ReactNode, Ref } from "react";
import { DayColumn } from "./DayColumn";
import type {
  CellOccupant,
  EditingCell,
  GhostState,
  ScheduleEntry,
  SelectedCell,
  Selection,
} from "./types";
import "./ScheduleBoard.css";

export interface ColumnHead {
  /** Primary label, e.g. weekday name. */
  label: string;
  /** Secondary label, e.g. day-of-month. */
  sub?: ReactNode;
  /** Highlights the column (e.g. today). */
  isToday?: boolean;
}

export interface ScheduleBoardProps<E extends ScheduleEntry = ScheduleEntry> {
  /** One head per column, left to right. */
  columns: ColumnHead[];
  /** Block indices to render, top to bottom (a contiguous, possibly clipped range). */
  visibleBlocks: number[];
  /** First block index in `visibleBlocks`; used as the vertical origin. */
  rangeStart: number;
  /** Pixel height of one block row. Defaults to the --ds-row-h token (28). */
  rowHeight?: number;
  /** block -> "HH:MM" for the time gutter. */
  formatTime: (block: number) => string;
  /** block -> whether it's an hour boundary (stronger grid line + a time label). */
  isHourStart: (block: number) => boolean;

  cellAt: (col: number, block: number) => CellOccupant<E> | undefined;
  selected: SelectedCell;
  /** Optional multi-block selection; when set, its column shows a range highlight. */
  selection?: Selection;
  onSelect: (col: number, block: number) => void;
  /** Mouse pressed on a cell — begins a drag selection. */
  onCellMouseDown?: (col: number, block: number) => void;
  /** Pointer entered a cell — extends an in-progress drag selection. */
  onCellMouseEnter?: (col: number, block: number) => void;
  onOpen: (col: number, block: number) => void;
  onEventContext: (event: E, x: number, y: number) => void;

  ghost?: GhostState;
  editing: EditingCell | null;
  onEditChange: (value: string) => void;
  onEditCommit: () => void;
  onEditCancel: () => void;
  /** Backspace in an empty merged (span>1) editor — split back into cells. */
  onEditSplit?: () => void;

  /** Forwarded to the scroll/focus container so the caller can focus it. */
  boardRef?: Ref<HTMLDivElement>;
  onKeyDown?: (e: KeyboardEvent) => void;
}

const DEFAULT_ROW_H = 28;

/** The week grid: sticky day headers, a time gutter, and one `DayColumn` per
   column with selection, ghost autocomplete, and inline editing. State lives
   with the caller; this component renders it and reports interactions. */
export function ScheduleBoard<E extends ScheduleEntry = ScheduleEntry>({
  columns,
  visibleBlocks,
  rangeStart,
  rowHeight = DEFAULT_ROW_H,
  formatTime,
  isHourStart,
  cellAt,
  selected,
  selection,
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
  boardRef,
  onKeyDown,
}: ScheduleBoardProps<E>) {
  const gridCols = {
    gridTemplateColumns: `60px repeat(${columns.length}, minmax(96px, 1fr))`,
  };

  return (
    <div className="ds-board" tabIndex={0} ref={boardRef} onKeyDown={onKeyDown}>
      {/* header row: column labels */}
      <div className="ds-grid-head" style={gridCols}>
        <div className="ds-time-col-head" />
        {columns.map((c, col) => (
          <div
            key={col}
            className={"ds-day-head" + (c.isToday ? " ds-day-head--today" : "")}
          >
            <span className="ds-day-head__label">{c.label}</span>
            {c.sub != null && <span className="ds-day-head__sub">{c.sub}</span>}
          </div>
        ))}
      </div>

      {/* body */}
      <div className="ds-grid-body" style={gridCols}>
        {/* time gutter */}
        <div className="ds-time-col" style={{ height: visibleBlocks.length * rowHeight }}>
          {visibleBlocks.map((b) =>
            isHourStart(b) ? (
              <div
                key={b}
                className="ds-time-label"
                style={{ top: (b - rangeStart) * rowHeight }}
              >
                {formatTime(b)}
              </div>
            ) : null
          )}
        </div>

        {/* day columns */}
        {columns.map((c, col) => {
          const selRange =
            selection && selection.col === col
              ? { start: selection.start, end: selection.end }
              : selected.col === col
              ? { start: selected.block, end: selected.block }
              : undefined;
          return (
            <DayColumn<E>
              key={col}
              col={col}
              isToday={!!c.isToday}
              visibleBlocks={visibleBlocks}
              rangeStart={rangeStart}
              rowHeight={rowHeight}
              isHourStart={isHourStart}
              cellAt={cellAt}
              selected={selected}
              selRange={selRange}
              onSelect={(block) => onSelect(col, block)}
              onCellMouseDown={
                onCellMouseDown ? (block) => onCellMouseDown(col, block) : undefined
              }
              onCellMouseEnter={
                onCellMouseEnter ? (block) => onCellMouseEnter(col, block) : undefined
              }
              onOpen={(block) => onOpen(col, block)}
              onEventContext={onEventContext}
              ghost={ghost && ghost.col === col ? ghost : undefined}
              editing={editing}
              onEditChange={onEditChange}
              onEditCommit={onEditCommit}
              onEditCancel={onEditCancel}
              onEditSplit={onEditSplit}
            />
          );
        })}
      </div>
    </div>
  );
}
