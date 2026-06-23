import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./App.css";
import * as api from "./lib/api";
import type { EventDto, SuggestionResult } from "./types";
import {
  addDays,
  blockToTime,
  isHourStart,
  mondayOf,
  toISO,
  WEEKDAY_LABELS,
  weekDates,
} from "./lib/time";
import {
  Brand,
  Button,
  ContextMenu,
  HelpBar,
  Kbd,
  ScheduleBoard,
  WeekNav,
} from "./ui";
import type { ColumnHead, GhostState } from "./ui";
import { Settings } from "./Settings";
import type { AlignH, AlignV } from "./Settings";

const FULL_RANGE: [number, number] = [0, 47];
const DAY_RANGE: [number, number] = [14, 46]; // 07:00 ~ 23:00

interface Selected {
  col: number; // 0=월 .. 6=일
  block: number; // 0..47
}

interface Editing {
  col: number;
  block: number;
  value: string;
  eventId?: string;
  span: number;
}

export default function App() {
  const [weekStart, setWeekStart] = useState<Date>(() => mondayOf(new Date()));
  const [events, setEvents] = useState<EventDto[]>([]);
  const [selected, setSelected] = useState<Selected>({ col: 0, block: 18 });
  // 다중 선택의 고정 끝점(블록). null이면 단일 선택(헤드 = selected.block).
  const [anchor, setAnchor] = useState<number | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [showDawn, setShowDawn] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">(
    () => (localStorage.getItem("theme") as "dark" | "light") || "dark"
  );

  // 테마를 <html data-theme>에 반영하고 저장한다.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
  }, [theme]);

  // ── 설정: 일정 셀 텍스트 정렬(기본 가운데) ──────────────────
  const [settingsOpen, setSettingsOpen] = useState(false);
  const savedAlign = (() => {
    try {
      return JSON.parse(localStorage.getItem("cellAlign") || "{}");
    } catch {
      return {};
    }
  })();
  const [alignH, setAlignH] = useState<AlignH>(savedAlign.h ?? "center");
  const [alignV, setAlignV] = useState<AlignV>(savedAlign.v ?? "center");

  // 정렬을 CSS 변수로 반영(EventBlock이 이를 사용)하고 저장한다.
  useEffect(() => {
    const root = document.documentElement;
    const vFlex =
      alignV === "top" ? "flex-start" : alignV === "bottom" ? "flex-end" : "center";
    root.style.setProperty("--ds-event-vert", vFlex);
    root.style.setProperty("--ds-event-text-align", alignH);
    localStorage.setItem("cellAlign", JSON.stringify({ h: alignH, v: alignV }));
  }, [alignH, alignV]);

  const [suggestion, setSuggestion] = useState<SuggestionResult | null>(null);
  const [candIdx, setCandIdx] = useState(0);
  const [dismissed, setDismissed] = useState(false);

  const [menu, setMenu] = useState<{ x: number; y: number; event: EventDto } | null>(
    null
  );

  const boardRef = useRef<HTMLDivElement>(null);
  // 마우스 드래그 선택 상태(어느 열에서 끌고 있는지).
  const draggingRef = useRef(false);
  const dragColRef = useRef<number | null>(null);

  const [rangeStart, rangeEnd] = showDawn ? FULL_RANGE : DAY_RANGE;
  const visibleBlocks = useMemo(
    () => Array.from({ length: rangeEnd - rangeStart + 1 }, (_, i) => rangeStart + i),
    [rangeStart, rangeEnd]
  );

  const days = useMemo(() => weekDates(weekStart), [weekStart]);
  const todayISO = toISO(new Date());

  // ── 주 데이터 로드 ──────────────────────────────────────────
  const reload = useCallback(async () => {
    const ws = toISO(weekStart);
    setEvents(await api.getWeek(ws));
  }, [weekStart]);

  useEffect(() => {
    reload();
  }, [reload]);

  // (col,block) -> 점유 이벤트 인덱스
  const occ = useMemo(() => {
    const map = new Map<string, { event: EventDto; isStart: boolean }>();
    for (const e of events) {
      for (let k = 0; k < e.span; k++) {
        map.set(`${e.weekday}:${e.start_block + k}`, { event: e, isStart: k === 0 });
      }
    }
    return map;
  }, [events]);

  const cellAt = useCallback(
    (col: number, block: number) => occ.get(`${col}:${block}`),
    [occ]
  );

  // 현재 선택 범위(같은 열 내 블록 start..end).
  // - 다중 선택(anchor 설정): anchor..head
  // - 단일 선택이 병합 이벤트 위면: 그 이벤트 전체 span 으로 확장(선택 박스가 칸 전체를 덮음)
  // - 그 외: 단일 칸
  let selStart: number;
  let selEnd: number;
  if (anchor !== null) {
    selStart = Math.min(anchor, selected.block);
    selEnd = Math.max(anchor, selected.block);
  } else {
    const owner = cellAt(selected.col, selected.block);
    if (owner) {
      selStart = owner.event.start_block;
      selEnd = owner.event.start_block + owner.event.span - 1;
    } else {
      selStart = selected.block;
      selEnd = selected.block;
    }
  }
  const selLen = selEnd - selStart + 1;

  // ── 선택 칸이 비었으면 추천 조회 ─────────────────────────────
  useEffect(() => {
    const here = cellAt(selected.col, selected.block);
    if (here) {
      setSuggestion(null);
      return;
    }
    let alive = true;
    api.getSuggestion(selected.col, selected.block).then((res) => {
      if (!alive) return;
      setSuggestion(res);
      setCandIdx(0);
      setDismissed(false);
    });
    return () => {
      alive = false;
    };
  }, [selected, cellAt]);

  const candidates = suggestion?.candidates ?? [];
  const current = candidates[candIdx];
  const ghostActive =
    !!suggestion?.show && !!current && !dismissed && !editing && selLen === 1;

  const ghost: GhostState | undefined =
    ghostActive && current
      ? {
          col: selected.col,
          block: selected.block,
          label: current.label,
          span: current.span,
          confidence: current.confidence,
          candCount: candidates.length,
          candIdx,
        }
      : undefined;

  // ── 동작들 ────────────────────────────────────────────────
  const focusBoard = () => boardRef.current?.focus();

  // 드래그 선택: 누른 칸이 시작점(anchor), 끌고 간 칸이 헤드. 같은 열 안에서만.
  const beginDrag = (col: number, block: number) => {
    draggingRef.current = true;
    dragColRef.current = col;
    setAnchor(block);
    setSelected({ col, block });
    focusBoard();
  };
  const dragTo = (col: number, block: number) => {
    if (!draggingRef.current || col !== dragColRef.current) return;
    setSelected({ col, block }); // anchor 고정, 헤드만 이동 → 범위 확장
  };

  // 드래그 종료(보드 밖에서 떼도 처리되도록 window 리스너).
  useEffect(() => {
    const up = () => {
      draggingRef.current = false;
      dragColRef.current = null;
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  const moveSel = (dCol: number, dBlock: number) => {
    setAnchor(null); // 일반 이동은 다중 선택 해제
    setSelected((s) => ({
      col: Math.min(6, Math.max(0, s.col + dCol)),
      block: Math.min(rangeEnd, Math.max(rangeStart, s.block + dBlock)),
    }));
  };

  // Shift+↑/↓: 같은 열에서 선택 범위를 늘린다(헤드만 이동, anchor 고정).
  const extendSel = (dBlock: number) => {
    setAnchor((a) => (a === null ? selected.block : a));
    setSelected((s) => ({
      ...s,
      block: Math.min(rangeEnd, Math.max(rangeStart, s.block + dBlock)),
    }));
  };

  const acceptGhost = useCallback(async () => {
    if (!current) return;
    const span = Math.max(1, current.span);
    await api.saveEvent({
      date: toISO(days[selected.col]),
      start_block: selected.block,
      span,
      label: current.label,
      source: "autocomplete",
    });
    await reload();
    // 다음 빈 칸으로 포커스 이동
    const next = Math.min(rangeEnd, selected.block + span);
    setSelected((s) => ({ ...s, block: next }));
    focusBoard();
  }, [current, days, selected, reload, rangeEnd]);

  // 범위 내 칸이 모두 비어있나?
  const rangeAllEmpty = (col: number, start: number, end: number) => {
    for (let b = start; b <= end; b++) if (cellAt(col, b)) return false;
    return true;
  };

  // 다중 선택을 한 칸으로 병합하며 편집기를 연다(저장 시 span=범위 길이).
  const openMergedEditor = (initial: string) => {
    setAnchor(null);
    setEditing({ col: selected.col, block: selStart, value: initial, span: selLen });
  };

  // 병합된 빈 칸에서 Backspace → 병합 해제(이벤트 삭제 → 낱개 빈 셀로 복귀).
  const splitMerged = async () => {
    if (!editing) return;
    const { col, block, eventId } = editing;
    setEditing(null);
    setAnchor(null);
    setSelected({ col, block });
    if (eventId) {
      await api.deleteEvent(eventId);
      await reload();
    }
    focusBoard();
  };

  const openEditor = (col: number, block: number, initial: string) => {
    const owner = cellAt(col, block);
    if (owner) {
      setEditing({
        col,
        block: owner.event.start_block,
        value: owner.event.label,
        eventId: owner.event.id,
        span: owner.event.span,
      });
    } else {
      setEditing({ col, block, value: initial, span: 1 });
    }
  };

  const commitEdit = async () => {
    if (!editing) return;
    const label = editing.value.trim();
    if (!label) {
      // 내용을 비우면(공백) 해당 일정을 삭제한다.
      if (editing.eventId) {
        await api.deleteEvent(editing.eventId);
        setEditing(null);
        await reload();
      } else {
        setEditing(null);
      }
      focusBoard();
      return;
    }
    await api.saveEvent({
      id: editing.eventId,
      date: toISO(days[editing.col]),
      start_block: editing.block,
      span: editing.span,
      label,
      source: "manual",
    });
    setEditing(null);
    await reload();
    focusBoard();
  };

  const deleteAt = async (col: number, block: number) => {
    const owner = cellAt(col, block);
    if (!owner) return;
    await api.deleteEvent(owner.event.id);
    await reload();
    focusBoard();
  };

  const applyDayTemplate = async () => {
    const weekday = selected.col;
    const dayName = WEEKDAY_LABELS[weekday];
    const sugg = await api.getDaySuggestions(weekday);
    const keys = Object.keys(sugg);
    if (keys.length === 0) {
      alert(`${dayName}요일에 적용할 만한 패턴이 아직 없습니다.`);
      return;
    }
    if (!confirm(`${dayName}요일에 평소 템플릿(${keys.length}칸)을 채울까요?`)) return;
    for (const k of keys) {
      const block = Number(k);
      if (cellAt(weekday, block)) continue; // 이미 찬 칸은 건너뜀
      const c = sugg[k];
      await api.saveEvent({
        date: toISO(days[weekday]),
        start_block: block,
        span: Math.max(1, c.span),
        label: c.label,
        source: "autocomplete",
      });
    }
    await reload();
    focusBoard();
  };

  // ── 보드 키보드 핸들러 ───────────────────────────────────────
  const onBoardKey = (e: React.KeyboardEvent) => {
    if (editing) return; // 입력 중엔 에디터가 처리
    const k = e.key;

    if (k === "ArrowUp") {
      e.preventDefault();
      if (e.shiftKey) extendSel(-1);
      else moveSel(0, -1);
    } else if (k === "ArrowDown") {
      e.preventDefault();
      if (e.shiftKey) extendSel(1);
      else moveSel(0, 1);
    } else if (k === "ArrowLeft") {
      e.preventDefault();
      if (ghostActive && candidates.length > 1) {
        setCandIdx((i) => (i - 1 + candidates.length) % candidates.length);
      } else {
        moveSel(-1, 0);
      }
    } else if (k === "ArrowRight") {
      e.preventDefault();
      if (ghostActive && candidates.length > 1) {
        setCandIdx((i) => (i + 1) % candidates.length);
      } else {
        moveSel(1, 0);
      }
    } else if (k === "Tab") {
      if (ghostActive) {
        e.preventDefault();
        acceptGhost();
      }
    } else if (k === "Escape") {
      e.preventDefault();
      if (ghostActive) setDismissed(true);
      else if (anchor !== null) setAnchor(null); // 다중 선택 해제
    } else if (k === "Enter") {
      e.preventDefault();
      if (selLen > 1 && rangeAllEmpty(selected.col, selStart, selEnd)) {
        openMergedEditor("");
      } else {
        openEditor(selected.col, selected.block, "");
      }
    } else if (k === "Backspace" || k === "Delete") {
      e.preventDefault();
      deleteAt(selected.col, selected.block);
      setAnchor(null);
    } else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      // 여러 빈 칸을 선택한 상태로 입력 → 병합하며 텍스트 입력.
      if (selLen > 1 && rangeAllEmpty(selected.col, selStart, selEnd)) {
        openMergedEditor(k);
      } else {
        openEditor(selected.col, selected.block, k);
      }
    }
  };

  // 에디터 열릴 때 선택도 맞춰두고 다중 선택은 해제한다.
  useEffect(() => {
    if (editing) {
      setSelected({ col: editing.col, block: editing.block });
      setAnchor(null);
    }
  }, [editing]);

  // 컨텍스트 메뉴 닫기 (바깥 클릭 / Esc / 스크롤)
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const deleteFromMenu = async () => {
    if (!menu) return;
    await api.deleteEvent(menu.event.id);
    setMenu(null);
    await reload();
    focusBoard();
  };

  // ── 렌더 ─────────────────────────────────────────────────
  const weekLabel = `${toISO(days[0])} ~ ${toISO(days[6])}`;

  const columns: ColumnHead[] = days.map((d, col) => ({
    label: WEEKDAY_LABELS[col],
    sub: d.getDate(),
    isToday: toISO(d) === todayISO,
  }));

  return (
    <div className="app">
      <header className="topbar">
        <Brand
          logo={
            <img
              src="/logo.svg"
              alt=""
              width={26}
              height={26}
              style={{ display: "block", borderRadius: 6 }}
            />
          }
          title="일정관리"
          tag="쓸수록 똑똑해지는 로컬 그리드"
        />
        <WeekNav
          label={weekLabel}
          onPrev={() => setWeekStart((w) => addDays(w, -7))}
          onToday={() => setWeekStart(mondayOf(new Date()))}
          onNext={() => setWeekStart((w) => addDays(w, 7))}
        />
        <div className="actions">
          <Button onClick={() => setSettingsOpen(true)} title="설정">
            ⚙ 설정
          </Button>
          <Button
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            title="테마 전환"
          >
            {theme === "dark" ? "☀️ 라이트" : "🌙 다크"}
          </Button>
          <Button onClick={() => setShowDawn((v) => !v)}>
            {showDawn ? "새벽 접기" : "새벽 펼치기"}
          </Button>
          <Button variant="accent" onClick={applyDayTemplate}>
            하루 템플릿 적용
          </Button>
        </div>
      </header>

      <ScheduleBoard<EventDto>
        boardRef={boardRef}
        onKeyDown={onBoardKey}
        columns={columns}
        visibleBlocks={visibleBlocks}
        rangeStart={rangeStart}
        formatTime={blockToTime}
        isHourStart={isHourStart}
        cellAt={cellAt}
        selected={selected}
        selection={{ col: selected.col, start: selStart, end: selEnd }}
        onSelect={(col, block) => {
          setAnchor(null);
          setSelected({ col, block });
          focusBoard();
        }}
        onCellMouseDown={beginDrag}
        onCellMouseEnter={dragTo}
        onOpen={(col, block) => openEditor(col, block, "")}
        onEventContext={(event, x, y) => setMenu({ event, x, y })}
        ghost={ghost}
        editing={editing}
        onEditChange={(v) => setEditing((ed) => (ed ? { ...ed, value: v } : ed))}
        onEditCommit={commitEdit}
        onEditCancel={() => {
          setEditing(null);
          focusBoard();
        }}
        onEditSplit={splitMerged}
      />

      <HelpBar>
        <Kbd>↑↓</Kbd> 시간 이동 <Kbd>←→</Kbd> 요일 이동 / 고스트시 후보 전환{" "}
        <Kbd>드래그 / Shift+↑↓</Kbd> 범위 선택 → <Kbd>입력</Kbd> 병합 작성{" "}
        <Kbd>Tab</Kbd> 수락(span 채움) <Kbd>Enter</Kbd> 편집 <Kbd>Del</Kbd> 삭제{" "}
        <Kbd>병합칸 비우고 ⌫</Kbd> 분할 <Kbd>Esc</Kbd> 고스트/선택 해제
      </HelpBar>

      {settingsOpen && (
        <Settings
          alignH={alignH}
          alignV={alignV}
          onAlignH={setAlignH}
          onAlignV={setAlignV}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          title={menu.event.label}
          items={[{ label: "🗑 삭제", tone: "danger", onClick: deleteFromMenu }]}
        />
      )}
    </div>
  );
}
