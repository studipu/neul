/** Minimal shape the board needs to render an entry. Any richer event type
   (e.g. the app's EventDto) is structurally compatible. */
export interface ScheduleEntry {
  id: string;
  label: string;
  start_block: number;
  span: number;
  color?: string | null;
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
