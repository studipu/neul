import { useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import * as api from "./lib/api";
import type { EventDto } from "./types";
import { shownColor } from "./lib/palette";
import { addDays, blockToTime, fromISO, toISO, WEEKDAY_LABELS, weekdayIndex } from "./lib/time";
import { dayItems, minutesText, summaryLine, visibleItems } from "./lib/widget";
import { WidgetQuickAdd, type QuickAddHandle } from "./WidgetQuickAdd";
import "./Widget.css";

// 위젯 전용 커맨드는 여기서 직접 부른다(api.ts 의 커맨드는 메인 창 권한으로 검사된다).
interface WidgetPrefs {
  pinned: boolean;
  compact: boolean;
}

function Icon({ d, size = 14 }: { d: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}
const CLOSE = "M6 6l12 12M18 6L6 18";
const PREV = "M15 6l-6 6 6 6";
const NEXT = "M9 6l6 6-6 6";
const PIN = "M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7";
const COMPACT = "M5 8h14M5 12h14M5 16h9";
const CHEVRON = "M9 6l6 6-6 6";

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

/** 위젯 안 단추: 누름이 위젯 클릭(메인 창 띄우기)으로 번지지 않게 막는다. */
function ToolButton(props: {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      className={`widget__btn${props.active ? " is-on" : ""}`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        props.onClick();
      }}
      aria-label={props.label}
      aria-pressed={props.active}
      title={props.label}
    >
      {props.children}
    </button>
  );
}

/** 떠 있는 미니 위젯 — 하루 일정 글랜스. 지금 일정의 남은 시간, 핀·간단 모드, 날짜 넘기기. */
export function Widget() {
  const [events, setEvents] = useState<EventDto[]>([]);
  const [now, setNow] = useState<Date>(() => new Date());
  const [offset, setOffset] = useState(0); // 오늘에서 며칠 떨어진 날을 보는가
  const [showPast, setShowPast] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [compact, setCompact] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<QuickAddHandle>(null);
  // 간단 모드에서는 입력칸을 숨긴다. 단축키로 부르면 잠깐 펼친다.
  // 단축키로 새로 열렸으면(주소의 add=1) 처음부터 빠른 추가 칸에 쓴다.
  const [adding, setAdding] = useState(
    () => new URLSearchParams(window.location.search).get("add") === "1"
  );
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const day = useMemo(() => addDays(now, offset), [now, offset]);
  const iso = toISO(day);
  const isToday = offset === 0;

  // 메인 창에서 고른 테마를 따른다(열려 있는 동안 바꿔도).
  useEffect(() => {
    const apply = () => {
      document.documentElement.dataset.theme = localStorage.getItem("theme") || "dark";
    };
    apply();
    // 다른 창이 저장소를 바꾸면 storage 이벤트가 온다.
    window.addEventListener("storage", apply);
    return () => window.removeEventListener("storage", apply);
  }, []);

  useEffect(() => {
    invoke<WidgetPrefs>("widget_get_prefs")
      .then((p) => {
        setPinned(p.pinned);
        setCompact(p.compact);
      })
      .catch(() => {});
  }, []);

  const setMode = (p: boolean, c: boolean) => {
    setPinned(p);
    setCompact(c);
    invoke("widget_set_mode", { pinned: p, compact: c }).catch(() => {});
  };

  // 보는 날의 일정 로드 + 갱신. 현재 시각은 30초마다(지금/다음 판정용).
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const evs = await api.getRange(iso, iso);
        if (alive) setEvents(evs);
      } catch {
        /* 백엔드 미준비 시 무시 */
      }
    };
    load();
    const reload = setInterval(load, 60_000);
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
      clearInterval(reload);
      window.removeEventListener("focus", onFocus);
      offs.forEach((p) => p.then((f) => f()));
    };
  }, [iso]);

  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(tick);
  }, []);

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const items = useMemo(() => dayItems(events, isToday ? nowMin : null), [events, isToday, nowMin]);
  const shown = visibleItems(items, { compact, showPast });
  const pastCount = items.filter((i) => i.status === "past").length;

  // 창 높이를 내용에 맞춘다(네이티브 위젯처럼 빈 박스 없이). 너비는 사용자가
  // 가장자리를 끌어 정한 값을 그대로 둔다(앱이 기억한다).
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const h = Math.ceil(el.offsetHeight);
      if (h < 60) return;
      try {
        getCurrentWebviewWindow()
          .setSize(new LogicalSize(window.innerWidth, h))
          .catch(() => {});
      } catch {
        /* 비-Tauri(미리보기)에서는 무시 */
      }
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 단축키(앱이 보내는 widget-quick-add)로 불리면 빠른 추가 칸에 바로 쓸 수 있게 한다.
  useEffect(() => {
    if (adding) setTimeout(() => addRef.current?.focus(), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const off = listen("widget-quick-add", () => {
      setAdding(true);
      setTimeout(() => addRef.current?.focus(), 0);
    }).catch(() => () => {});
    return () => {
      off.then((f) => f());
    };
  }, []);

  useEffect(() => {
    if (!savedMsg) return;
    const t = setTimeout(() => setSavedMsg(null), 3000);
    return () => clearTimeout(t);
  }, [savedMsg]);

  // 저장한 일정이 있는 날로 옮겨 보여 준다.
  const onSaved = (saved: EventDto[]) => {
    setAdding(false);
    const first = [...saved].sort((a, b) =>
      a.date === b.date ? a.start_block - b.start_block : a.date < b.date ? -1 : 1
    )[0];
    if (!first) return;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    setOffset(Math.round((fromISO(first.date).getTime() - today.getTime()) / 86_400_000));
    setSavedMsg(
      saved.length > 1
        ? `일정 ${saved.length}개를 저장했습니다`
        : `${blockToTime(first.start_block)} ${first.label}, 저장했습니다`
    );
  };

  const dateLabel = `${day.getMonth() + 1}월 ${day.getDate()}일`;
  const rel = offset === -1 ? "어제" : offset === 1 ? "내일" : null;

  // 위젯(단추 제외)을 "클릭"하면 메인 창으로 바뀐다(일정이면 그 칸으로). 위젯은 닫힌다.
  // 끌어서 옮긴 경우에는 띄우지 않는다 — 드래그 영역으로 창을 옮기면 창이
  // 커서를 따라오기 때문에 clientX/Y는 거의 그대로다. 그래서 창 이동에
  // 영향받지 않는 화면 좌표(screenX/Y)로 실제 이동량을 잰다.
  const pressRef = useRef<{ x: number; y: number } | null>(null);
  const DRAG_SLOP = 5; // px

  const openEvent = (ev: EventDto) => {
    invoke("open_in_main", { date: ev.date, startBlock: ev.start_block }).catch(() => {});
  };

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
    // 일정을 눌렀으면 메인 창에서 그 날·그 칸으로 간다. 나머지는 메인 창만 띄운다.
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-open]")?.dataset.open;
    const ev = id ? events.find((x) => x.id === id) : undefined;
    if (ev) openEvent(ev);
    else invoke("show_main_window").catch(() => {});
  };

  return (
    <div
      className={`widget${compact ? " widget--compact" : ""}`}
      ref={rootRef}
      onMouseDown={onWidgetMouseDown}
      onClick={onWidgetClick}
    >
      <header className="widget__bar" data-tauri-drag-region>
        <div className="widget__nav">
          <ToolButton label="전날" onClick={() => setOffset((o) => o - 1)}>
            <Icon d={PREV} />
          </ToolButton>
          <div className="widget__head" data-tauri-drag-region>
            <div className="widget__date" data-tauri-drag-region>
              {dateLabel}
              <span className="widget__dow"> ({WEEKDAY_LABELS[weekdayIndex(day)]})</span>
            </div>
            <div className="widget__sub" data-tauri-drag-region>
              {rel && <span className="widget__rel">{rel} · </span>}
              {summaryLine(items, isToday)}
            </div>
          </div>
          <ToolButton label="다음 날" onClick={() => setOffset((o) => o + 1)}>
            <Icon d={NEXT} />
          </ToolButton>
        </div>
        <div className="widget__tools">
          {!isToday && (
            <button
              className="widget__today"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setOffset(0);
              }}
            >
              오늘
            </button>
          )}
          <ToolButton
            label={compact ? "모든 일정 보기" : "지금·다음 일정만 보기"}
            active={compact}
            onClick={() => setMode(pinned, !compact)}
          >
            <Icon d={COMPACT} />
          </ToolButton>
          <ToolButton
            label={pinned ? "항상 위에 두기 끄기" : "항상 위에 두기"}
            active={pinned}
            onClick={() => setMode(!pinned, compact)}
          >
            <Icon d={PIN} />
          </ToolButton>
          <ToolButton label="위젯 닫기" onClick={() => getCurrentWebviewWindow().close()}>
            <Icon d={CLOSE} />
          </ToolButton>
        </div>
      </header>

      <div className="widget__list">
        {!compact && pastCount > 0 && (
          <button
            className="widget__past"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setShowPast((v) => !v);
            }}
            aria-expanded={showPast}
          >
            <span className={`widget__chev${showPast ? " is-open" : ""}`}>
              <Icon d={CHEVRON} size={12} />
            </span>
            지난 일정 {pastCount}개 {showPast ? "접기" : "보기"}
          </button>
        )}
        {shown.length === 0 ? (
          <div className="widget__empty">
            {!compact && <CalendarIcon />}
            <span>
              {items.length > 0 ? "오늘 남은 일정이 없습니다" : isToday ? "오늘은 일정이 없습니다" : "이날은 일정이 없습니다"}
            </span>
          </div>
        ) : (
          shown.map(({ e, status, isNext, minutesLeft, progress }) => (
            <div
              key={e.id}
              className={`w-item w-item--${status}`}
              data-open={e.id}
              role="button"
              tabIndex={0}
              title="메인 창에서 열기"
              onKeyDown={(k) => {
                if (k.key !== "Enter" && k.key !== " ") return;
                k.preventDefault();
                openEvent(e);
              }}
            >
              <span
                className="w-item__bar"
                style={{ background: shownColor(e.color) ?? "var(--ds-event-default)" }}
              />
              {status === "now" ? (
                <div className="w-item__main">
                  <div className="w-item__row">
                    <span className="w-item__label">{e.label}</span>
                    <span className="w-item__left">{minutesText(minutesLeft)} 남음</span>
                  </div>
                  <span className="w-item__range">
                    {blockToTime(e.start_block)}–{blockToTime(e.start_block + e.span)}
                  </span>
                  <span className="w-item__progress" aria-hidden="true">
                    <span style={{ transform: `scaleX(${progress})` }} />
                  </span>
                </div>
              ) : (
                <>
                  <div className="w-item__time">
                    <span className="w-item__start">{blockToTime(e.start_block)}</span>
                    <span className="w-item__end">{blockToTime(e.start_block + e.span)}</span>
                  </div>
                  <span className="w-item__label">{e.label}</span>
                  {isNext && <span className="w-item__in">{minutesText(minutesLeft)} 뒤</span>}
                </>
              )}
            </div>
          ))
        )}
      </div>
      {savedMsg && <div className="widget__saved" role="status">{savedMsg}</div>}
      {(!compact || adding) && (
        <WidgetQuickAdd ref={addRef} onSaved={onSaved} onEscape={() => setAdding(false)} />
      )}
    </div>
  );
}
