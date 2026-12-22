import { useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import * as api from "./lib/api";
import type { EventDto } from "./types";
import { shownColor } from "./lib/palette";
import {
  blockToTime,
  mondayOf,
  nowBlock,
  toISO,
  WEEKDAY_LABELS,
  weekdayIndex,
} from "./lib/time";
import "./Widget.css";

type Status = "past" | "now" | "upcoming";

function CloseIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

function CalendarIcon() {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="5" width="18" height="16" rx="3" />
      <path d="M3 9h18M8 3v4M16 3v4" />
    </svg>
  );
}

/** 떠 있는 미니 위젯 — 오늘 일정을 글랜스(읽기 전용). 글라스모피즘 + 지금/다음 강조. */
export function Widget() {
  const [events, setEvents] = useState<EventDto[]>([]);
  const [now, setNow] = useState<Date>(() => new Date());
  const wd = weekdayIndex(now);
  const rootRef = useRef<HTMLDivElement>(null);

  // 메인 창에서 고른 테마를 따른다.
  useEffect(() => {
    const t = (localStorage.getItem("theme") as "dark" | "light") || "dark";
    document.documentElement.dataset.theme = t;
  }, []);

  // 오늘 일정 로드 + 갱신. 현재 시각은 30초마다 갱신(지금/다음 판정용).
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const all = await api.getWeek(toISO(mondayOf(new Date())));
        if (!alive) return;
        setEvents(all.filter((e) => e.weekday === wd));
      } catch {
        /* 백엔드 미준비 시 무시 */
      }
    };
    load();
    const reload = setInterval(load, 60_000);
    const tick = setInterval(() => setNow(new Date()), 30_000);
    const onFocus = () => {
      load();
      setNow(new Date());
    };
    window.addEventListener("focus", onFocus);
    // 메인 창에서 일정·카테고리를 바꾸거나 LLM 이 색을 붙이면 바로 다시 읽는다.
    const offs = ["data-changed", "activity-categorized"].map((name) =>
      listen(name, () => load()).catch(() => () => {})
    );
    return () => {
      alive = false;
      offs.forEach((p) => p.then((f) => f()));
      clearInterval(reload);
      clearInterval(tick);
      window.removeEventListener("focus", onFocus);
    };
  }, [wd]);

  const curBlock = nowBlock(now);

  const items = useMemo(() => {
    const sorted = [...events].sort((a, b) => a.start_block - b.start_block);
    let nextMarked = false;
    return sorted.map((e) => {
      const end = e.start_block + e.span;
      let status: Status;
      if (curBlock >= e.start_block && curBlock < end) status = "now";
      else if (end <= curBlock) status = "past";
      else status = "upcoming";
      const isNext = status === "upcoming" && !nextMarked;
      if (isNext) nextMarked = true;
      return { e, status, isNext };
    });
  }, [events, curBlock]);

  // 창 높이를 내용에 맞춘다(네이티브 위젯처럼 빈 박스 없이). 너비는 사용자가
  // 가장자리를 끌어 정한 값을 그대로 둔다(앱이 기억한다).
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const h = Math.ceil(el.offsetHeight);
    if (h < 80) return;
    try {
      getCurrentWebviewWindow()
        .setSize(new LogicalSize(window.innerWidth, h))
        .catch(() => {});
    } catch {
      /* 비-Tauri(미리보기)에서는 무시 */
    }
  }, [items.length]);

  const remaining = items.filter((i) => i.status !== "past").length;
  const dateLabel = `${now.getMonth() + 1}월 ${now.getDate()}일`;
  const clock = `${String(now.getHours()).padStart(2, "0")}:${String(
    now.getMinutes()
  ).padStart(2, "0")}`;

  // 위젯(닫기 버튼 제외)을 "클릭"하면 숨겨진 메인 창을 다시 띄운다.
  // 끌어서 옮긴 경우에는 띄우지 않는다 — 드래그 영역으로 창을 옮기면 창이
  // 커서를 따라오기 때문에 clientX/Y는 거의 그대로다. 그래서 창 이동에
  // 영향받지 않는 화면 좌표(screenX/Y)로 실제 이동량을 잰다.
  const pressRef = useRef<{ x: number; y: number } | null>(null);
  const DRAG_SLOP = 5; // px

  const onWidgetMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    pressRef.current = { x: e.screenX, y: e.screenY };
  };

  const onWidgetClick = (e: React.MouseEvent) => {
    const p = pressRef.current;
    pressRef.current = null;
    if (!p) return; // 이 위젯에서 시작된 누름이 아니면 무시
    const moved = Math.abs(e.screenX - p.x) + Math.abs(e.screenY - p.y);
    if (moved > DRAG_SLOP) return; // 끌어서 옮긴 것 → 창을 띄우지 않는다
    invoke("show_main_window").catch(() => {});
  };

  return (
    <div
      className="widget"
      ref={rootRef}
      onMouseDown={onWidgetMouseDown}
      onClick={onWidgetClick}
    >
      <header className="widget__bar" data-tauri-drag-region>
        <div className="widget__head" data-tauri-drag-region>
          <div className="widget__date" data-tauri-drag-region>
            {dateLabel}
            <span className="widget__dow"> ({WEEKDAY_LABELS[wd]})</span>
          </div>
          <div className="widget__sub" data-tauri-drag-region>
            {events.length > 0 ? `일정 ${events.length}개 · 남은 ${remaining}개` : "오늘"}
          </div>
        </div>
        <div className="widget__tools">
          <time className="widget__clock">{clock}</time>
          <button
            className="widget__x"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation(); // 닫기는 메인 창 띄우기로 이어지지 않게
              getCurrentWebviewWindow().close();
            }}
            aria-label="위젯 닫기"
            title="닫기"
          >
            <CloseIcon />
          </button>
        </div>
      </header>

      <div className="widget__list">
        {items.length === 0 ? (
          <div className="widget__empty">
            <CalendarIcon />
            <span>오늘 일정이 없습니다</span>
          </div>
        ) : (
          items.map(({ e, status, isNext }) => (
            <div key={e.id} className={`w-item w-item--${status}`}>
              <span
                className="w-item__bar"
                style={{ background: shownColor(e.color) ?? "var(--ds-event-default)" }}
              />
              <div className="w-item__time">
                <span className="w-item__start">{blockToTime(e.start_block)}</span>
                <span className="w-item__end">
                  {blockToTime(e.start_block + e.span)}
                </span>
              </div>
              <span className="w-item__label">{e.label}</span>
              {status === "now" && <span className="w-item__tag w-item__tag--now">지금</span>}
              {isNext && <span className="w-item__tag">다음</span>}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
