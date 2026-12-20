// Schedule UI — design system barrel.
// Importing this module pulls in the design tokens + every component's styles,
// so the library ships a single self-contained stylesheet.
import "./tokens.css";

export { Button } from "./Button/Button";
export type { ButtonProps, ButtonVariant } from "./Button/Button";

export { Kbd } from "./Kbd/Kbd";
export type { KbdProps } from "./Kbd/Kbd";

export { ContextMenu } from "./ContextMenu/ContextMenu";
export type { ContextMenuProps, ContextMenuItem } from "./ContextMenu/ContextMenu";

export { Brand } from "./Brand/Brand";
export type { BrandProps } from "./Brand/Brand";

export { WeekNav } from "./WeekNav/WeekNav";
export type { WeekNavProps } from "./WeekNav/WeekNav";

export { EventBlock } from "./EventBlock/EventBlock";
export type { EventBlockProps } from "./EventBlock/EventBlock";

export { GhostSuggestion } from "./GhostSuggestion/GhostSuggestion";
export type { GhostSuggestionProps } from "./GhostSuggestion/GhostSuggestion";

export { HelpBar } from "./HelpBar/HelpBar";
export type { HelpBarProps } from "./HelpBar/HelpBar";

export { ScheduleBoard } from "./ScheduleBoard/ScheduleBoard";
export type { ScheduleBoardProps, ColumnHead } from "./ScheduleBoard/ScheduleBoard";
export { DayColumn } from "./ScheduleBoard/DayColumn";
export type { DayColumnProps } from "./ScheduleBoard/DayColumn";
export type {
  ScheduleEntry,
  CellOccupant,
  SelectedCell,
  Selection,
  EditingCell,
  GhostState,
  DragPreview,
  Marquee,
} from "./ScheduleBoard/types";
