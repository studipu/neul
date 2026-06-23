import { useEffect, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import * as api from "./lib/api";
import type { EventDto } from "./types";
import {
  blockToTime,
  mondayOf,
  toISO,
  WEEKDAY_LABELS,
  weekdayIndex,
} from "./lib/time";
import "./Widget.css";

/** 떠 있는 미니 위젯 — 오늘 일정을 읽기 전용으로 한눈에 보여준다. */
export function Widget() {
  const [events, setEvents] = useState<EventDto[]>([]);
  const today = new Date();
  const wd = weekdayIndex(today);

  // 메인 창에서 고른 테마를 그대로 따른다.
  useEffect(() => {
    const t = (localStorage.getItem("theme") as "dark" | "light") || "dark";
    document.documentElement.dataset.theme = t;
  }, []);

  // 오늘 일정 로드 + 1분마다/포커스 시 갱신.
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const ws = toISO(mondayOf(new Date()));
      try {
        const all = await api.getWeek(ws);
        if (!alive) return;
        setEvents(
          all
            .filter((e) => e.weekday === wd)
            .sort((a, b) => a.start_block - b.start_block)
        );
      } catch {
        /* 백엔드 미준비 시 무시 */
      }
    };
    load();
    const id = setInterval(load, 60_000);
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, [wd]);

  const dateLabel = `${today.getMonth() + 1}월 ${today.getDate()}일 (${WEEKDAY_LABELS[wd]})`;

  return (
    <div className="widget">
      <header className="widget__bar" data-tauri-drag-region>
        <span className="widget__title" data-tauri-drag-region>
          오늘 · {dateLabel}
        </span>
        <button
          className="widget__x"
          onClick={() => getCurrentWebviewWindow().close()}
          aria-label="닫기"
        >
          ✕
        </button>
      </header>

      <div className="widget__list">
        {events.length === 0 ? (
          <div className="widget__empty">오늘 일정이 없습니다</div>
        ) : (
          events.map((e) => (
            <div className="widget__item" key={e.id}>
              <span
                className="widget__dot"
                style={{ background: e.color ?? "var(--ds-event-default)" }}
              />
              <span className="widget__time">
                {blockToTime(e.start_block)}
              </span>
              <span className="widget__label">{e.label}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
