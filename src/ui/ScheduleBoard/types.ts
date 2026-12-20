/** Minimal shape the board needs to render an entry. Any richer event type
   (e.g. the app's EventDto) is structurally compatible. */
export interface ScheduleEntry {
  id: string;
  label: string;
  start_block: number;
  span: number;
  color?: string | null;
  important?: boolean;
}

/** Result of looking up what occupies a (col, block) cell. */
export interface CellOccupant<E extends ScheduleEntry = ScheduleEntry> {
  event: E;
  /** True only on the cell where the event begins. */
  isStart: boolean;
}

/** The currently selected cell (the active head of a selection). */
export interface SelectedCell {
  col: number;
  block: number;
}

/** A contiguous multi-block selection within one column (start..end inclusive). */
export interface Selection {
  col: number;
  start: number;
  end: number;
}

/** Active inline-edit state for a single cell. */
export interface EditingCell {
  col: number;
  block: number;
  value: string;
  span: number;
}

/** Active ghost (autocomplete) preview anchored to a cell. */
export interface GhostState {
  col: number;
  block: number;
  label: string;
  span: number;
  confidence: number;
  candCount: number;
  candIdx: number;
}

/** Drop preview shown while an event block is dragged onto another cell. */
export interface DragPreview {
  /** Target column. */
  col: number;
  /** Target start block. */
  block: number;
  span: number;
  label: string;
  /** Ctrl/Cmd/Alt held — the drop copies instead of moving. */
  copy: boolean;
  /** Edge-resize preview (shows a resize cursor) rather than a move. */
  resize?: boolean;
  /** Id of the dragged event, so its origin can be rendered dimmed. */
  id: string;
}

/** Excel-style marching-ants marquee over a copied (or cut) range. */
export interface Marquee {
  col: number;
  start: number;
  end: number;
  /** Cut ranges are drawn differently from copied ones. */
  cut: boolean;
}
