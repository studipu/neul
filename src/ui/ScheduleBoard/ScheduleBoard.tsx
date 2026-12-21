import { useRef } from "react";
import type { KeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode, Ref, RefObject } from "react";
import { CellInput } from "./CellInput";
import { DayColumn } from "./DayColumn";
import type {
  CellOccupant,
  DragPreview,
  EditingCell,
  GhostState,
  Marquee,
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
  /** Right-side action slot in the header (e.g. a memo button). */
  action?: ReactNode;
  /** Second header line, e.g. a starred "important" summary. */
  importantLabel?: ReactNode;
}

export interface ScheduleBoardProps<E extends ScheduleEntry = ScheduleEntry> {
  /** One head per column, left to right. */
  columns: ColumnHead[];
  /** Optional per-column cells rendered as a row under the header (e.g. day memos).
     When set, its length must equal `columns`; when omitted, no note row shows. */
  noteCells?: ReactNode[];
  /** Block indices to render, top to bottom (a contiguous, possibly clipped range). */
  visibleBlocks: number[];
  /** First block index in `visibleBlocks`; used as the vertical origin. */
  rangeStart: number;
  /** Pixel height of one row. Defaults to the --ds-row-h token (18). */
  rowHeight?: number;
  /** Blocks per row (default 1). `visibleBlocks` steps by this. */
  unit?: number;
  /** Minutes per block, used for duration text (e.g. tooltips). Defaults to 15. */
  blockMinutes?: number;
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
  /** Mouse pressed on an event block — the caller may start a move drag.
     `grabOffset` is how many blocks below the event's start the pointer landed. */
  onEventMouseDown?: (
    col: number,
    event: E,
    grabOffset: number,
    e: ReactMouseEvent<HTMLDivElement>
  ) => void;
  /** Mouse pressed on an event's top/bottom edge handle — the caller may start
     resizing it. When omitted, no resize handles are rendered. */
  onEventResizeStart?: (
    col: number,
    event: E,
    edge: "top" | "bottom",
    e: ReactMouseEvent<HTMLDivElement>
  ) => void;
  /** Live drop preview while an event block is being dragged (or resized). */
  dragPreview?: DragPreview;
  /** Current time marker. `block` may be fractional. Omit when out of view. */
  now?: { col: number; block: number; label: string };
  /** Excel-style copy/cut marquee over the source range. */
  marquee?: Marquee;

  ghost?: GhostState;
  editing: EditingCell | null;
  /** Typing started with no edit open. The caller should open one holding
     exactly this text; the same input keeps receiving it, so an IME
     composition that is under way continues. */
  onType?: (value: string) => void;
  /** Text to start from when typing on the selected cell (e.g. its label). */
  idleValue?: string;
  onEditChange: (value: string) => void;
  onEditCommit: () => void;
  onEditCancel: () => void;
  /** Backspace in an empty merged (span>1) editor — split back into cells. */
  onEditSplit?: () => void;

  /** Forwarded to the scroll container. */
  boardRef?: Ref<HTMLDivElement>;
  /** The input that holds keyboard focus for the board — focus this one. */
  inputRef?: RefObject<HTMLInputElement | null>;
  onKeyDown?: (e: KeyboardEvent) => void;
}

const DEFAULT_ROW_H = 18;
const MIN_INPUT_H = 24;
const DEFAULT_BLOCK_MINUTES = 15;

/** The week grid: sticky day headers, a time gutter, and one `DayColumn` per
   column with selection, ghost autocomplete, and inline editing. State lives
   with the caller; this component renders it and reports interactions. */
export function ScheduleBoard<E extends ScheduleEntry = ScheduleEntry>({
  columns,
  noteCells,
  visibleBlocks,
  rangeStart,
  rowHeight = DEFAULT_ROW_H,
  unit = 1,
  blockMinutes = DEFAULT_BLOCK_MINUTES,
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
  onEventMouseDown,
  onEventResizeStart,
  dragPreview,
  now,
  marquee,
  ghost,
  editing,
  onType,
  idleValue = "",
  onEditChange,
  onEditCommit,
  onEditCancel,
  onEditSplit,
  boardRef,
  inputRef,
  onKeyDown,
}: ScheduleBoardProps<E>) {
  const gridCols = {
    gridTemplateColumns: `56px repeat(${columns.length}, minmax(92px, 1fr))`,
  };

  const ownInput = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownInput;
  // Where the input sits: over the open edit, else over the selected cell.
  const at = editing ?? { col: selected.col, block: selected.block, span: unit };

  // Low rows still get an editor tall enough to read, centred on the row.
  const atTop = ((at.block - rangeStart) / unit) * rowHeight;
  const atHeight = (at.span / unit) * rowHeight;
  const inputHeight = Math.max(MIN_INPUT_H, atHeight - 2);

  // An hour label closer than one text line to the now label would collide with it.
  const nearNow = (b: number) =>
    !!now && (Math.abs(b - now.block) / unit) * rowHeight < 14;

  return (
    <div
      className={
        "ds-board" +
        (dragPreview ? " ds-board--dragging" : "") +
        (dragPreview?.resize ? " ds-board--resizing" : "")
      }
      tabIndex={-1}
      ref={boardRef}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        if (e.target === e.currentTarget) input.current?.focus({ preventScroll: true });
      }}
      onMouseDownCapture={(e) => {
        // Cells keep focus on the input (preventDefault), so pressing elsewhere
        // on the board would not blur it: end the edit explicitly.
        if (editing && e.target !== input.current) input.current?.blur();
      }}
    >
      {/* labels and notes stay in view while the body scrolls */}
      <div className="ds-grid-top">
      {/* header row: column labels */}
      <div className="ds-grid-head" style={gridCols}>
        <div className="ds-time-col-head" />
        {columns.map((c, col) => (
          <div
            key={col}
            className={"ds-day-head" + (c.isToday ? " ds-day-head--today" : "")}
          >
            <div className="ds-day-head__row">
              <span className="ds-day-head__label">{c.label}</span>
              {c.sub != null && <span className="ds-day-head__sub">{c.sub}</span>}
              {c.action != null && (
                <span className="ds-day-head__action">{c.action}</span>
              )}
            </div>
            {c.importantLabel != null && (
              <div className="ds-day-head__important">{c.importantLabel}</div>
            )}
          </div>
        ))}
      </div>

      {/* optional per-day note row under the header */}
      {noteCells && (
        <div className="ds-grid-notes" style={gridCols}>
          <div className="ds-notes-gutter" />
          {noteCells.map((cell, col) => (
            <div
              key={col}
              className={"ds-notes-cell" + (columns[col]?.isToday ? " ds-notes-cell--today" : "")}
            >
              {cell}
            </div>
          ))}
        </div>
      )}
      </div>

      {/* body */}
      <div className="ds-grid-body" style={gridCols}>
        {/* time gutter */}
        <div className="ds-time-col" style={{ height: visibleBlocks.length * rowHeight }}>
          {visibleBlocks.map((b) =>
            isHourStart(b) && !nearNow(b) ? (
              <div
                key={b}
                className="ds-time-label"
                style={{ top: ((b - rangeStart) / unit) * rowHeight }}
              >
                {formatTime(b)}
              </div>
            ) : null
          )}
          {now && (
            <div
              className="ds-time-label ds-time-label--now"
              style={{ top: ((now.block - rangeStart) / unit) * rowHeight }}
            >
              {now.label}
            </div>
          )}
        </div>

        {/* day columns */}
        {columns.map((c, col) => {
          const selRange =
            selection && selection.col === col
              ? { start: selection.start, end: selection.end }
              : selected.col === col
              ? { start: selected.block, end: selected.block + unit - 1 }
              : undefined;
          return (
            <DayColumn<E>
              key={col}
              col={col}
              isToday={!!c.isToday}
              visibleBlocks={visibleBlocks}
              rangeStart={rangeStart}
              rowHeight={rowHeight}
              unit={unit}
              blockMinutes={blockMinutes}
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
              onEventMouseDown={
                onEventMouseDown
                  ? (ev, grab, e) => onEventMouseDown(col, ev, grab, e)
                  : undefined
              }
              onEventResizeStart={
                onEventResizeStart
                  ? (ev, edge, e) => onEventResizeStart(col, ev, edge, e)
                  : undefined
              }
              dragPreview={
                dragPreview && dragPreview.col === col ? dragPreview : undefined
              }
              draggingId={dragPreview?.id}
              nowBlock={now && now.col === col ? now.block : undefined}
              marquee={marquee && marquee.col === col ? marquee : undefined}
              ghost={ghost && ghost.col === col ? ghost : undefined}
              editing={editing}
            />
          );
        })}

        <CellInput
          inputRef={input}
          editing={editing}
          idleValue={idleValue}
          unit={unit}
          // Absolutely positioned inside the column's grid area.
          style={{
            // Both ends are needed: an open end would stretch to the board edge.
            gridColumn: `${at.col + 2} / ${at.col + 3}`,
            gridRow: "1 / 2",
            top: Math.max(1, atTop + (atHeight - inputHeight) / 2),
            height: inputHeight,
          }}
          onType={onType}
          onEditChange={onEditChange}
          onEditCommit={onEditCommit}
          onEditCancel={onEditCancel}
          onEditSplit={onEditSplit}
        />
      </div>
    </div>
  );
}
