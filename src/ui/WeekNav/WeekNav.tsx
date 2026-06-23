import { Button } from "../Button/Button";
import "./WeekNav.css";

export interface WeekNavProps {
  /** Human-readable label for the current range, e.g. "2026-06-22 ~ 2026-06-28". */
  label: string;
  onPrev: () => void;
  onToday: () => void;
  onNext: () => void;
  /** Labels for the three controls (defaults are Korean). */
  prevLabel?: string;
  todayLabel?: string;
  nextLabel?: string;
}

/** Previous / today / next stepper with the active range label. Built from `Button`. */
export function WeekNav({
  label,
  onPrev,
  onToday,
  onNext,
  prevLabel = "‹ 이전",
  todayLabel = "오늘",
  nextLabel = "다음 ›",
}: WeekNavProps) {
  return (
    <div className="ds-weeknav">
      <Button onClick={onPrev}>{prevLabel}</Button>
      <Button onClick={onToday}>{todayLabel}</Button>
      <Button onClick={onNext}>{nextLabel}</Button>
      <span className="ds-weeknav__label">{label}</span>
    </div>
  );
}
