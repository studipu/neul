import type { ReactNode } from "react";
import "./WeekNav.css";

export interface WeekNavProps {
  /** Human-readable label for the current range, e.g. "2026-06-22 ~ 2026-06-28". */
  label: string;
  onPrev: () => void;
  onToday: () => void;
  onNext: () => void;
  /** Content for the three controls (e.g. chevron icons + "오늘"). */
  prevLabel?: ReactNode;
  todayLabel?: ReactNode;
  nextLabel?: ReactNode;
}

/** Previous / today / next stepper as a compact segmented control, with the
   active range label alongside. */
export function WeekNav({
  label,
  onPrev,
  onToday,
  onNext,
  prevLabel = "‹",
  todayLabel = "오늘",
  nextLabel = "›",
}: WeekNavProps) {
  return (
    <div className="ds-weeknav">
      <div className="ds-weeknav__seg">
        <button
          type="button"
          className="ds-weeknav__btn"
          onClick={onPrev}
          aria-label="이전"
          title="이전"
        >
          {prevLabel}
        </button>
        <button
          type="button"
          className="ds-weeknav__btn ds-weeknav__btn--today"
          onClick={onToday}
        >
          {todayLabel}
        </button>
        <button
          type="button"
          className="ds-weeknav__btn"
          onClick={onNext}
          aria-label="다음"
          title="다음"
        >
          {nextLabel}
        </button>
      </div>
      <span className="ds-weeknav__label">{label}</span>
    </div>
  );
}
