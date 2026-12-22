// 미니 위젯의 목록 계산: 지금·다음 판정, 남은 시간, 간단 모드·지난 일정 접기.
import type { EventDto } from "../types";
import { BLOCK_MINUTES } from "./time";

export type Status = "past" | "now" | "upcoming";

export interface WidgetItem {
  e: EventDto;
  status: Status;
  isNext: boolean;
  /** 진행 중이면 끝까지 남은 분, 아직이면 시작까지 남은 분, 지났으면 0 */
  minutesLeft: number;
  /** 진행 중인 일정의 진행률(0..1). 그 밖에는 0 */
  progress: number;
}

/**
 * 하루 일정을 시간순으로 정리한다. `nowMin` 은 그날 0시부터 지난 분 —
 * 오늘이 아닌 날이면 `null` (어제는 모두 지난 일, 내일은 모두 앞으로의 일이 아니라
 * 판정 없이 그냥 보여 준다).
 */
export function dayItems(events: EventDto[], nowMin: number | null): WidgetItem[] {
  const sorted = [...events].sort((a, b) => a.start_block - b.start_block);
  let nextMarked = false;
  return sorted.map((e) => {
    const start = e.start_block * BLOCK_MINUTES;
    const end = (e.start_block + e.span) * BLOCK_MINUTES;
    if (nowMin === null) {
      return { e, status: "upcoming" as Status, isNext: false, minutesLeft: 0, progress: 0 };
    }
    let status: Status;
    if (nowMin >= start && nowMin < end) status = "now";
    else if (end <= nowMin) status = "past";
    else status = "upcoming";
    const isNext = status === "upcoming" && !nextMarked;
    if (isNext) nextMarked = true;
    const minutesLeft = status === "now" ? end - nowMin : status === "upcoming" ? start - nowMin : 0;
    const progress = status === "now" ? (nowMin - start) / (end - start) : 0;
    return { e, status, isNext, minutesLeft, progress };
  });
}

/** 화면에 보일 항목. 간단 모드는 지금·다음만, 아니면 지난 일정은 `showPast` 일 때만. */
export function visibleItems(
  items: WidgetItem[],
  opts: { compact: boolean; showPast: boolean }
): WidgetItem[] {
  if (opts.compact) {
    const focus = items.filter((i) => i.status === "now" || i.isNext);
    // 오늘이 아닌 날(판정 없음)은 앞의 두 개만.
    return focus.length > 0 || items.some((i) => i.status !== "upcoming")
      ? focus
      : items.slice(0, 2);
  }
  return opts.showPast ? items : items.filter((i) => i.status !== "past");
}

/** "25분", "1시간", "1시간 5분" */
export function minutesText(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h && r) return `${h}시간 ${r}분`;
  return h ? `${h}시간` : `${r}분`;
}

/** 머리말 아래 한 줄: 지금 하는 일 또는 다음 일까지 남은 시간. */
export function summaryLine(items: WidgetItem[], isToday: boolean): string {
  if (items.length === 0) return isToday ? "오늘" : "일정 없음";
  if (!isToday) return `일정 ${items.length}개`;
  const now = items.find((i) => i.status === "now");
  if (now) return `지금 ${now.e.label} · ${minutesText(now.minutesLeft)} 남음`;
  const next = items.find((i) => i.isNext);
  if (next) return `다음 ${next.e.label}까지 ${minutesText(next.minutesLeft)}`;
  return "오늘 일정을 모두 마쳤습니다";
}
