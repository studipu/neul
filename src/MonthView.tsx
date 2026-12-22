// 월간 달력 — 세부 시간 대신 날마다 일정을 한 줄씩 요약해 보여 준다.
// 날짜를 누르면(또는 Enter) 그 주의 주간 화면으로 간다.

import { useEffect, useMemo, useRef, useState } from "react";
import type { EventDto } from "./types";
import { byDate, inMonth, monthGrid } from "./lib/month";
import { blockToTime, formatDuration, toISO, WEEKDAY_LABELS } from "./lib/time";
import { MemoIcon, StarIcon } from "./icons";
import { shownColor } from "./lib/palette";
import "./MonthView.css";

export interface MonthViewProps {
  month: Date;
  events: EventDto[];
  /** 날짜(ISO)별 메모 — 첫 줄만 보여 준다. */
  notes?: Record<string, string>;
  todayISO: string;
  /** 처음 포커스를 둘 날짜(ISO). 없으면 오늘, 오늘이 다른 달이면 1일. */
  focusISO?: string;
  onPickDay: (d: Date) => void;
  /** 한 칸에 보여 줄 일정 수. 넘치면 "+N개". */
  maxPerDay?: number;
}

export function MonthView({
  month,
  events,
  notes = {},
  todayISO,
  focusISO,
  onPickDay,
  maxPerDay = 4,
}: MonthViewProps) {
  const days = useMemo(() => monthGrid(month), [month]);
  const groups = useMemo(() => byDate(events), [events]);
  const weeks = days.length / 7;

  const initial = () => {
    const want = focusISO ?? todayISO;
    const i = days.findIndex((d) => toISO(d) === want);
    if (i >= 0 && inMonth(want, month)) return i;
    return days.findIndex((d) => d.getDate() === 1);
  };
  const [focus, setFocus] = useState(initial);
  const cells = useRef<(HTMLButtonElement | null)[]>([]);

  // 달이 바뀌면 포커스 위치를 다시 잡는다.
  useEffect(() => {
    setFocus(initial());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  const move = (i: number) => {
    const n = Math.min(days.length - 1, Math.max(0, i));
    setFocus(n);
    cells.current[n]?.focus();
  };

  const onKey = (e: React.KeyboardEvent) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) {
      e.preventDefault();
      move(focus + step[e.key]);
    }
  };

  return (
    <div className="month" role="grid" aria-label="월간 달력" onKeyDown={onKey}>
      <div className="month__head" role="row">
        {WEEKDAY_LABELS.map((w, i) => (
          <div key={w} role="columnheader" className={"month__wd" + (i >= 5 ? " is-weekend" : "")}>
            {w}
          </div>
        ))}
      </div>
      <div className="month__body" style={{ gridTemplateRows: `repeat(${weeks}, minmax(96px, 1fr))` }}>
        {days.map((d, i) => {
          const iso = toISO(d);
          const list = groups.get(iso) ?? [];
          const total = list.reduce((s, e) => s + e.span, 0);
          const note = notes[iso]?.split("\n")[0];
          // 메모가 한 줄을 쓰므로 일정은 그만큼 덜 보인다.
          const shown = list.slice(0, note ? maxPerDay - 1 : maxPerDay);
          const more = list.length - shown.length;
          const out = !inMonth(iso, month);
          return (
            <button
              key={iso}
              type="button"
              role="gridcell"
              ref={(el) => {
                cells.current[i] = el;
              }}
              tabIndex={i === focus ? 0 : -1}
              className={
                "month__day" +
                (out ? " is-out" : "") +
                (iso === todayISO ? " is-today" : "") +
                (i % 7 >= 5 ? " is-weekend" : "")
              }
              aria-label={`${d.getMonth() + 1}월 ${d.getDate()}일, 일정 ${list.length}개${
                total ? `, ${formatDuration(total)}` : ""
              }${note ? `, 메모: ${note}` : ""}`}
              onFocus={() => setFocus(i)}
              onClick={() => onPickDay(d)}
            >
              <span className="month__date">
                <span className="month__num">{d.getDate()}</span>
                {total > 0 && <span className="month__total">{formatDuration(total)}</span>}
              </span>
              <span className="month__list">
                {note && (
                  <span className="month__ev month__note" title={notes[iso]}>
                    <MemoIcon size={12} />
                    <span className="month__label">{note}</span>
                  </span>
                )}
                {shown.map((e) => (
                  <span key={e.id} className="month__ev" title={`${blockToTime(e.start_block)} ${e.label}`}>
                    <span
                      className="month__bar"
                      style={{ background: shownColor(e.color) ?? "var(--ds-event-default)" }}
                    />
                    <span className="month__time">{blockToTime(e.start_block)}</span>
                    {e.important && (
                      <span className="month__star">
                        <StarIcon filled size={11} />
                      </span>
                    )}
                    <span className="month__label">{e.label}</span>
                  </span>
                ))}
                {more > 0 && <span className="month__more">+{more}개</span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
