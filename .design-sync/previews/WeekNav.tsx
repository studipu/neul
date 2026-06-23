import { WeekNav } from "schedule-ui";

const noop = () => {};

export const Default = () => (
  <WeekNav
    label="2026-06-22 ~ 2026-06-28"
    onPrev={noop}
    onToday={noop}
    onNext={noop}
  />
);

export const CustomLabels = () => (
  <WeekNav
    label="Jun 22 – Jun 28"
    prevLabel="‹ Prev"
    todayLabel="Today"
    nextLabel="Next ›"
    onPrev={noop}
    onToday={noop}
    onNext={noop}
  />
);
