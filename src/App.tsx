import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "./App.css";
import * as api from "./lib/api";
import type { Categorized, CategoryDto, EventDto, SuggestionResult } from "./types";
import {
  addDays,
  BLOCK_MINUTES,
  BLOCKS_PER_DAY,
  blockToTime,
  formatDuration,
  fromISO,
  isHourStart,
  mondayOf,
  nowBlock,
  timeToBlock,
  toISO,
  WEEKDAY_LABELS,
  weekDates,
  weekdayIndex,
} from "./lib/time";
import {
  Brand,
  Button,
  HelpBar,
  Kbd,
  ScheduleBoard,
  WeekNav,
} from "./ui";
import type { ColumnHead, DragPreview, GhostState, Marquee } from "./ui";
import { resizeBounds, resizeTo, stepEdge } from "./lib/resize";
import {
  ceilToRow,
  loadUnitMinutes,
  ROW_UNITS,
  rowStarts,
  saveUnitMinutes,
  snapToRow,
  unitOf,
} from "./lib/grid";
import type { ResizeBounds, ResizeEdge } from "./lib/resize";
import { Settings } from "./Settings";
import type { SettingsTab } from "./Settings";
import { NlInput } from "./NlInput";
import { FillDialog } from "./FillDialog";
import { EventMenu } from "./EventMenu";
import { MonthView } from "./MonthView";
import { NotePopover, type NotePopoverHandle } from "./NotePopover";
import { FirstRun } from "./FirstRun";
import { RoutineDialog, routineWeek } from "./RoutineDialog";
import { ImportDialog, type ImportFile } from "./ImportDialog";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { addMonths, firstOfMonth, inMonth, monthGrid } from "./lib/month";
import { categoryTotals, shownColor } from "./lib/palette";
import type { FillItem } from "./lib/fill";
import type { AlignH, AlignV } from "./Settings";
import { invoke } from "@tauri-apps/api/core";
import {
  ChatSparkIcon,
  ChevronLeft,
  ChevronRight,
  SettingsIcon,
  MemoIcon,
  MoonIcon,
  SparklesIcon,
  SunIcon,
  SunriseIcon,
  WidgetIcon,
} from "./icons";

// 메인 창을 숨기고 미니 위젯을 띄운다 — Rust 쪽에서 생성(투명/그림자제거가 확실히 적용됨).
async function switchToWidget() {
  try {
    await invoke("switch_to_widget");
  } catch {
    /* 무시 */
  }
}

const FULL_RANGE: [number, number] = [0, BLOCKS_PER_DAY - 1];
// 07:00 ~ 23:30 (블록 기준, 끝 포함). 1시간 보기에서는 마지막 줄이 24:00까지.
const DAY_RANGE: [number, number] = [timeToBlock(7), timeToBlock(23, 30) - 1];

interface Selected {
  col: number; // 0=월 .. 6=일
  block: number; // 0..BLOCKS_PER_DAY-1
}

interface Editing {
  col: number;
  block: number;
  value: string;
  eventId?: string;
  span: number;
  important?: boolean;
}

/** 블록을 끌어서 옮기는 중의 상태. `grab`은 블록의 시작에서 몇 칸 아래를
   잡았는지 — 잡은 지점이 커서 밑에 그대로 오도록 대상 위치를 보정한다. */
interface DragMove {
  id: string;
  span: number;
  label: string;
  important: boolean;
  srcCol: number;
  srcBlock: number;
  grab: number;
  col: number;
  block: number;
  /** Ctrl/Cmd/Alt를 누른 채 끌면 이동이 아니라 복사. */
  copy: boolean;
}

/** 위/아래 가장자리를 끌어 길이를 바꾸는 중의 상태. */
interface ResizeDrag {
  event: EventDto;
  edge: ResizeEdge;
  bounds: ResizeBounds;
  /** 지금 미리보기 중인 결과 */
  start: number;
  span: number;
  /** 시작할 때의 줄 단위(블록) — 가장자리가 이 경계에 맞춰진다. */
  unit: number;
}

/** 클립보드에 담긴 칸 하나(복사한 범위의 시작 기준 오프셋). */
interface ClipCell {
  offset: number;
  span: number;
  label: string;
  important: boolean;
}

/** 엑셀식 클립보드 — 복사한 범위 전체(빈 칸 포함)를 기억한다. */
interface ClipData {
  cells: ClipCell[];
  /** 복사한 범위의 블록 수. 빈 칸까지 포함하므로 붙여넣기 폭이 된다. */
  len: number;
  cut: boolean;
  /** 원본 열/시작 블록 (외부 텍스트에서 온 경우 -1). */
  col: number;
  start: number;
  /** 원본 주(마퀴를 그 주에서만 보이게 하기 위함). */
  week: string;
  /** 시스템 클립보드에 써 둔 텍스트 — 외부 복사와 구분하는 데 쓴다. */
  text: string;
  /** 시스템 클립보드 쓰기에 성공했는지. 실패했으면 붙여넣기 때 시스템
     클립보드를 참고하지 않고 이 내부 클립보드만 믿는다. */
  synced: boolean;
  /** 잘라내기 확정 시 지울 원본 이벤트 id. */
  ids: string[];
}

/** 되돌리기용 스냅샷 — 한 주의 일정 전체를 바꾸기 직전 상태로 담아둔다.
   개별 동작의 역연산을 만드는 대신 스냅샷을 되돌리므로, 붙여넣기처럼
   여러 번의 삭제+저장으로 이뤄진 동작도 한 번에 취소된다. */
interface Snapshot {
  week: string; // 그 주의 월요일(ISO)
  events: EventDto[];
}

/** 두 일정이 사용자 눈에 같은지(되돌릴 때 불필요한 저장을 건너뛰기 위함). */
function sameEvent(a: EventDto, b: EventDto): boolean {
  return (
    a.date === b.date &&
    a.start_block === b.start_block &&
    a.span === b.span &&
    a.label === b.label &&
    a.important === b.important
  );
}

/** 포인터 아래의 (열, 블록)을 배경 칸의 data-* 속성으로 찾는다. */
function cellFromPoint(x: number, y: number): { col: number; block: number } | null {
  for (const el of document.elementsFromPoint(x, y)) {
    const ds = (el as HTMLElement).dataset;
    if (ds && ds.col !== undefined && ds.block !== undefined) {
      return { col: Number(ds.col), block: Number(ds.block) };
    }
  }
  return null;
}

/** 외부(엑셀·텍스트 편집기)에서 복사한 문자열을 칸 목록으로 읽는다.
   한 줄 = 화면 한 줄(`unit`블록), 라벨 아래의 빈 줄은 그 라벨의 병합 연장으로 본다
   (엑셀에서 세로 병합 셀을 복사하면 나오는 모양과 같다). 결과는 블록 단위. */
function parseClipText(
  text: string,
  unit: number
): { cells: ClipCell[]; len: number } | null {
  if (!text.trim()) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const cells: ClipCell[] = [];
  lines.forEach((line, i) => {
    const label = line.split("\t")[0].trim(); // 여러 열이면 첫 열만 사용
    if (!label) {
      const last = cells[cells.length - 1];
      if (last && last.offset + last.span === i * unit) last.span += unit;
      return;
    }
    cells.push({ offset: i * unit, span: unit, label, important: false });
  });
  return cells.length ? { cells, len: lines.length * unit } : null;
}

export default function App() {
  const [weekStart, setWeekStart] = useState<Date>(() => mondayOf(new Date()));
  const [events, setEvents] = useState<EventDto[]>([]);
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  // 이번 주의 날짜별 메모(ISO 날짜 키)와 열려 있는 메모지
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [noteAt, setNoteAt] = useState<{ iso: string; x: number; y: number } | null>(null);
  const noteRef = useRef<NotePopoverHandle>(null);
  const noteIso = useRef<string | null>(null);
  noteIso.current = noteAt?.iso ?? null;
  const [monthNotes, setMonthNotes] = useState<Record<string, string>>({});
  // 시작할 때는 오늘의 지금 칸을 고른다(보이는 시간대 밖이면 가까운 끝).
  const [selected, setSelected] = useState<Selected>(() => {
    const d = new Date();
    const step = unitOf(loadUnitMinutes()).blocks;
    const b = Math.min(DAY_RANGE[1], Math.max(DAY_RANGE[0], nowBlock(d)));
    return { col: weekdayIndex(d), block: snapToRow(b, DAY_RANGE[0], step) };
  });
  // 다중 선택의 고정 끝점(블록). null이면 단일 선택(헤드 = selected.block).
  const [anchor, setAnchor] = useState<number | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [showDawn, setShowDawn] = useState(false);
  // 주간(세부 시간) / 월간(달력 요약) 화면
  const [view, setView] = useState<"week" | "month">(() =>
    localStorage.getItem("view") === "month" ? "month" : "week"
  );
  useEffect(() => localStorage.setItem("view", view), [view]);
  const [month, setMonth] = useState<Date>(() => firstOfMonth(new Date()));
  const [monthEvents, setMonthEvents] = useState<EventDto[]>([]);
  // 화면 한 줄의 단위(5/15/30/60분). 저장은 언제나 5분 블록.
  const [unitMin, setUnitMin] = useState<number>(loadUnitMinutes);
  const rowUnit = unitOf(unitMin);
  const u = rowUnit.blocks;
  useEffect(() => saveUnitMinutes(unitMin), [unitMin]);
  const [theme, setTheme] = useState<"dark" | "light">(
    () => (localStorage.getItem("theme") as "dark" | "light") || "dark"
  );

  // 테마를 <html data-theme>에 반영하고 저장한다.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
  }, [theme]);

  // ── 설정: 일정 셀 텍스트 정렬(기본 가운데) ──────────────────
  // 열려 있으면 처음 보여 줄 항목, 닫혀 있으면 null.
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  // 자연어 입력(로컬 LLM, 선택 기능) 모달
  const [nlOpen, setNlOpen] = useState(false);
  const [fillOpen, setFillOpen] = useState(false);
  const [routineOpen, setRoutineOpen] = useState(false);
  const [importFile, setImportFile] = useState<ImportFile | null>(null);
  // 첫 사용 안내: 일정을 한 번도 적은 적이 없으면 start, 첫 일정을 적고 나면 learned.
  const [intro, setIntro] = useState<"start" | "learned" | null>(null);
  useEffect(() => {
    if (localStorage.getItem("introDone")) return;
    api
      .listActivities()
      .then((a) => a.length === 0 && setIntro("start"))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (events.length > 0) setIntro((v) => (v === "start" ? "learned" : v));
  }, [events]);
  const endIntro = () => {
    localStorage.setItem("introDone", "1");
    setIntro(null);
    focusBoard();
  };
  const [keysOpen, setKeysOpen] = useState(false);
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
  // 보드의 키 입력을 받는 입력칸(늘 떠 있음). 한글 조합이 첫 글자부터 되게 한다.
  const inputRef = useRef<HTMLInputElement>(null);
  // 마우스 드래그 선택 상태(어느 열에서 끌고 있는지).
  const draggingRef = useRef(false);
  const dragColRef = useRef<number | null>(null);

  // 일정 블록을 잡아 다른 칸으로 옮기는 드래그. 화면용 state와 리스너용 ref를
  // 함께 둔다(window 리스너는 최신 state를 못 보므로 ref가 진짜 출처).
  const [drag, setDrag] = useState<DragMove | null>(null);
  const dragMoveRef = useRef<DragMove | null>(null);
  // 눌렀지만 아직 임계값을 못 넘긴 상태(그냥 클릭일 수도 있으므로 대기).
  const pendingDragRef = useRef<{
    ev: EventDto;
    grab: number;
    x: number;
    y: number;
  } | null>(null);

  // 가장자리 끌어 길이 조절. 화면용 state + 리스너용 ref.
  const [resize, setResize] = useState<ResizeDrag | null>(null);
  const resizeRef = useRef<ResizeDrag | null>(null);

  // 엑셀식 복사/잘라내기 클립보드.
  const [clip, setClip] = useState<ClipData | null>(null);

  // 되돌리기/다시 실행 스택 + 현재 상태(스냅샷 뜨기용) 미러.
  const [undoStack, setUndoStack] = useState<Snapshot[]>([]);
  const [redoStack, setRedoStack] = useState<Snapshot[]>([]);
  const snapRef = useRef<Snapshot>({ week: "", events: [] });
  // 되돌리기가 진행 중일 때 중복 실행을 막는다(연타 시 순서 꼬임 방지).
  const undoBusyRef = useRef(false);

  const [rangeStart, rangeEnd] = showDawn ? FULL_RANGE : DAY_RANGE;
  // 줄마다 첫 블록. lastRow = 마지막 줄의 첫 블록, viewEnd = 보이는 마지막 블록.
  const visibleBlocks = useMemo(
    () => rowStarts(rangeStart, rangeEnd, u),
    [rangeStart, rangeEnd, u]
  );
  const lastRow = visibleBlocks[visibleBlocks.length - 1];
  const viewEnd = lastRow + u - 1;
  const snapRow = useCallback(
    (b: number) => Math.min(lastRow, Math.max(rangeStart, snapToRow(b, rangeStart, u))),
    [rangeStart, lastRow, u]
  );

  const days = useMemo(() => weekDates(weekStart), [weekStart]);
  // 현재 시각 표시선. 자정을 넘기면 오늘 열도 함께 바뀐다.
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 20_000);
    return () => clearInterval(t);
  }, []);
  const todayISO = toISO(clock);
  const clockBlock = (clock.getHours() * 60 + clock.getMinutes()) / BLOCK_MINUTES;
  const todayCol = days.findIndex((d) => toISO(d) === todayISO);
  const now =
    todayCol >= 0 && clockBlock >= rangeStart && clockBlock <= viewEnd + 1
      ? {
          col: todayCol,
          block: clockBlock,
          label: `${String(clock.getHours()).padStart(2, "0")}:${String(clock.getMinutes()).padStart(2, "0")}`,
        }
      : undefined;

  // ── 주 데이터 로드 ──────────────────────────────────────────
  const reload = useCallback(async () => {
    const ws = toISO(weekStart);
    const [evs, ns] = await Promise.all([api.getWeek(ws), api.getDayNotes(ws)]);
    setEvents(evs);
    snapRef.current = { week: ws, events: evs }; // 렌더를 기다리지 않고 바로 반영

    const map: Record<string, string> = {};
    for (const n of ns) map[n.date] = n.text;
    setNotes(map);
  }, [weekStart]);

  useEffect(() => {
    reload();
  }, [reload]);

  // 월간: 달력에 보이는 날짜 전체(앞뒤 달 일부 포함)를 불러온다. 주간 데이터가
  // 바뀌면(저장·삭제·채우기) 다시 불러와 맞춘다.
  useEffect(() => {
    if (view !== "month") return;
    const g = monthGrid(month);
    let alive = true;
    api
      .getRange(toISO(g[0]), toISO(g[g.length - 1]))
      .then((evs) => alive && setMonthEvents(evs))
      .catch(() => {});
    // 메모 조회는 주 단위라 보이는 주마다 부른다(4~6번).
    Promise.all(g.filter((_, i) => i % 7 === 0).map((d) => api.getDayNotes(toISO(d))))
      .then((ws) => {
        if (alive) setMonthNotes(Object.fromEntries(ws.flat().map((n) => [n.date, n.text])));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [view, month, events]);

  // 월간에서 날짜를 고르면 그 주의 주간 화면으로, 그 요일을 선택한 채로 간다.
  const pickDay = (d: Date) => {
    setWeekStart(mondayOf(d));
    setAnchor(null);
    setSelected((s) => ({ col: (d.getDay() + 6) % 7, block: s.block }));
    setView("week");
    setTimeout(focusBoard, 0);
  };

  const reloadCategories = useCallback(async () => {
    try {
      setCategories(await api.listCategories());
    } catch {
      /* 카테고리 없이도 보드는 동작한다 */
    }
  }, []);
  useEffect(() => {
    reloadCategories();
  }, [reloadCategories]);

  // LLM 카테고리 자동 지정(뒤에서 끝남) → 보드 색을 다시 불러오고 잠깐 알린다.
  const [autoCat, setAutoCat] = useState<Categorized | null>(null);
  // 방금 한 일을 되돌릴 수 있다는 안내. 다른 것을 바꾸면(pushUndo) 사라지므로
  // 단추가 되돌리는 것은 언제나 안내에 적힌 그 일이다.
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    let alive = true;
    let un: (() => void) | undefined;
    listen<Categorized>("activity-categorized", (e) => {
      setAutoCat(e.payload);
      reload();
    })
      .then((f) => (alive ? (un = f) : f()))
      .catch(() => {});
    return () => {
      alive = false;
      un?.();
    };
  }, [reload]);
  // 위젯에서 일정을 누르면: 그 주의 주간 화면에서 그 칸을 선택한다.
  useEffect(() => {
    let alive = true;
    let un: (() => void) | undefined;
    listen<{ date: string; start_block: number }>("focus-at", (e) => {
      const d = fromISO(e.payload.date);
      const b = e.payload.start_block;
      setView("week");
      setWeekStart(mondayOf(d));
      setAnchor(null);
      setEditing(null);
      if (b < DAY_RANGE[0] || b > DAY_RANGE[1]) setShowDawn(true);
      setSelected({ col: weekdayIndex(d), block: b });
      setTimeout(focusBoard, 0);
    })
      .then((f) => (alive ? (un = f) : f()))
      .catch(() => {});
    return () => {
      alive = false;
      un?.();
    };
  }, []);

  // 다른 창(위젯)에서 일정·카테고리를 바꾸면 다시 읽는다. 되돌리기 기록은 그 변경을
  // 모르므로 비운다 — 남겨 두면 되돌릴 때 위젯에서 넣은 일정을 지울 수 있다.
  useEffect(() => {
    let alive = true;
    let un: (() => void) | undefined;
    listen<{ origin: string }>("data-changed", (e) => {
      if (e.payload.origin === "main") return;
      setUndoStack([]);
      setRedoStack([]);
      reload();
      reloadCategories();
    })
      .then((f) => (alive ? (un = f) : f()))
      .catch(() => {});
    return () => {
      alive = false;
      un?.();
    };
  }, [reload, reloadCategories]);
  // Claude 가 하루 메모에 덧붙였을 때. 그 날짜의 메모 창이 열려 있으면 거기에도 합친다.
  useEffect(() => {
    let alive = true;
    let un: (() => void) | undefined;
    listen<{ date: string; added: string; text: string }>("note-added", ({ payload: n }) => {
      setNotes((m) => ({ ...m, [n.date]: n.text }));
      setMonthNotes((m) => ({ ...m, [n.date]: n.text }));
      if (noteIso.current === n.date) noteRef.current?.append(n.added, n.text);
    })
      .then((f) => (alive ? (un = f) : f()))
      .catch(() => {});
    return () => {
      alive = false;
      un?.();
    };
  }, []);
  useEffect(() => {
    if (!autoCat) return;
    const t = setTimeout(() => setAutoCat(null), 6000);
    return () => clearTimeout(t);
  }, [autoCat]);
  const undoAutoCat = async () => {
    if (!autoCat) return;
    const a = autoCat;
    setAutoCat(null);
    await api.setActivityCategory(a.activity_id, null);
    await reload();
    focusBoard();
  };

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

  // 블록 위의 일정. 그 블록이 비었으면 그 블록이 속한 줄에 걸친 첫 일정
  // (1시간 보기의 09:00 줄을 누르면 09:15 일정이 잡히도록).
  const ownerAt = useCallback(
    (col: number, block: number) => {
      const exact = cellAt(col, block);
      if (exact) return exact;
      const row = snapToRow(block, rangeStart, u);
      for (let b = row; b < row + u; b++) {
        const o = cellAt(col, b);
        if (o) return o;
      }
      return undefined;
    },
    [cellAt, rangeStart, u]
  );
  // 선택 헤드가 속한 줄의 첫 블록(새 일정·추천은 여기서 시작한다).
  const selRow = snapRow(selected.block);

  // 현재 선택 범위(같은 열 내 블록 start..end).
  // - 다중 선택(anchor 설정): anchor..head
  // - 단일 선택이 병합 이벤트 위면: 그 이벤트 전체 span 으로 확장(선택 박스가 칸 전체를 덮음)
  // - 그 외: 단일 칸
  let selStart: number;
  let selEnd: number;
  if (anchor !== null) {
    const aRow = snapRow(anchor);
    selStart = Math.min(aRow, selRow);
    selEnd = Math.max(aRow, selRow) + u - 1;
  } else {
    const owner = ownerAt(selected.col, selected.block);
    if (owner) {
      selStart = owner.event.start_block;
      selEnd = owner.event.start_block + owner.event.span - 1;
    } else {
      selStart = selRow;
      selEnd = selRow + u - 1;
    }
  }
  const selLen = selEnd - selStart + 1;

  // ── 선택 칸이 비었으면 추천 조회 ─────────────────────────────
  useEffect(() => {
    const here = ownerAt(selected.col, selected.block);
    if (here) {
      setSuggestion(null);
      return;
    }
    let alive = true;
    setSuggestion(null); // 앞 칸의 추천이 새 칸에 저장되지 않게. 빈 칸에서 null = 불러오는 중
    api
      .getSuggestion(selected.col, selRow, u)
      .catch((): SuggestionResult => ({ candidates: [], show: false }))
      .then((res) => {
        if (!alive) return;
        setSuggestion(res);
        setCandIdx(0);
        setDismissed(false);
      });
    return () => {
      alive = false;
    };
  }, [selected, selRow, u, ownerAt]);

  const candidates = suggestion?.candidates ?? [];
  const current = candidates[candIdx];
  const ghostActive =
    !!suggestion?.show &&
    !!current &&
    !dismissed &&
    !editing &&
    !drag &&
    !resize &&
    selLen === u;

  const ghost: GhostState | undefined =
    ghostActive && current
      ? {
          col: selected.col,
          block: current.start_block ?? selRow,
          label: current.label,
          span: current.span,
          candCount: candidates.length,
          candIdx,
        }
      : undefined;

  // 화면에 보이는 주/일정을 항상 미러링해 둔다 — 변경 직전에 이 값을 스택에 쌓는다.
  useEffect(() => {
    snapRef.current = { week: toISO(weekStart), events };
  }, [events, weekStart]);

  // ── 동작들 ────────────────────────────────────────────────
  const focusBoard = () => inputRef.current?.focus({ preventScroll: true });

  // 저장이 끝났을 때: 그사이 메모지나 설정으로 옮겨 간 포커스는 뺏지 않는다.
  const refocusBoard = () => {
    const a = document.activeElement;
    if (!a || a === document.body || boardRef.current?.contains(a)) focusBoard();
  };

  // ── 스크롤 ────────────────────────────────────────────────
  // 블록이 보드 위쪽 1/3쯤 오도록 맞춘다(화면을 열 때, "오늘").
  const scrollToBlock = (block: number) => {
    const el = boardRef.current;
    if (!el) return;
    el.scrollTop = ((block - rangeStart) / u) * rowUnit.rowHeight - el.clientHeight / 3;
  };
  useLayoutEffect(() => {
    if (view !== "week") return;
    scrollToBlock(selected.block);
    // 지금 칸이 선택된 채로 열리므로 클릭 없이 바로 키를 받을 수 있게 한다.
    focusBoard();
    // 주간 화면이 열릴 때만 — 이후의 스크롤은 사용자 것이다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  // 키보드로 옮긴 선택이 화면 밖이면 보일 만큼만 따라간다. 마우스 선택은 이미
  // 보이는 칸이므로 움직이지 않는다.
  const keyNavRef = useRef(false);
  useLayoutEffect(() => {
    const el = boardRef.current;
    if (!keyNavRef.current || !el) return;
    keyNavRef.current = false;
    const head = el.querySelector<HTMLElement>(".ds-grid-top")?.offsetHeight ?? 0;
    const y = ((selRow - rangeStart) / u) * rowUnit.rowHeight;
    const room = el.clientHeight - head - rowUnit.rowHeight;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y > el.scrollTop + room) el.scrollTop = y - room;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  // ── 되돌리기 / 다시 실행 ────────────────────────────────────
  // 무언가 바꾸기 "직전"에 부른다. 새 동작이 생기면 다시 실행 스택은 버린다.
  const pushUndo = useCallback(() => {
    setUndoStack((s) => [...s.slice(-49), snapRef.current]);
    setRedoStack([]);
    setNotice(null);
  }, []);

  // DB를 스냅샷 상태에 맞춘다. delete_event가 소프트 삭제라 같은 id로 다시
  // 저장하면 되살아나므로, 지워진 일정도 id 그대로 복원된다.
  const applySnapshot = useCallback(async (snap: Snapshot, curr: EventDto[]) => {
    const targetById = new Map(snap.events.map((e) => [e.id, e]));
    const currById = new Map(curr.map((e) => [e.id, e]));
    // 1) 지금은 있는데 스냅샷엔 없는 것 → 삭제
    for (const e of curr) if (!targetById.has(e.id)) await api.deleteEvent(e.id);
    // 2) 스냅샷에 있는 것 → 사라졌거나 달라졌으면 저장(복원/갱신 모두 처리)
    for (const e of snap.events) {
      const c = currById.get(e.id);
      if (c && sameEvent(c, e)) continue;
      await api.saveEvent({
        id: e.id,
        date: e.date,
        start_block: e.start_block,
        span: e.span,
        label: e.label,
        tags: e.tags,
        source: e.source,
        important: e.important,
      });
    }
  }, []);

  // 한 걸음 되돌리거나(dir="undo") 다시 실행한다(dir="redo").
  const stepHistory = useCallback(
    async (dir: "undo" | "redo") => {
      if (undoBusyRef.current) return;
      const from = dir === "undo" ? undoStack : redoStack;
      const snap = from[from.length - 1];
      if (!snap) return;
      undoBusyRef.current = true;
      setNotice(null);
      try {
        const viewing = snapRef.current.week;
        // 반대편 스택에 쌓을 값은 "보고 있는 주"가 아니라 "스냅샷이 속한 주"의
        // 현재 상태여야 한다. 안 그러면 다른 주로 옮긴 뒤의 다시 실행이 헛돈다.
        const curr =
          snap.week === viewing
            ? snapRef.current.events
            : await api.getWeek(snap.week);
        const here: Snapshot = { week: snap.week, events: curr };
        if (dir === "undo") {
          setUndoStack((st) => st.slice(0, -1));
          setRedoStack((st) => [...st, here]);
        } else {
          setRedoStack((st) => st.slice(0, -1));
          setUndoStack((st) => [...st, here]);
        }
        await applySnapshot(snap, curr);
        setEditing(null);
        setAnchor(null);
        if (snap.week !== viewing) {
          // 다른 주에서 한 일이면 그 주로 이동한다(이동이 reload를 부른다).
          setWeekStart(fromISO(snap.week));
        } else {
          await reload();
        }
        focusBoard();
      } finally {
        undoBusyRef.current = false;
      }
    },
    [applySnapshot, undoStack, redoStack, reload]
  );


  // 드래그 선택: 누른 칸이 시작점(anchor), 끌고 간 칸이 헤드. 같은 열 안에서만.
  const beginDrag = (col: number, block: number) => {
    draggingRef.current = true;
    keyNavRef.current = false;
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

  // dRow 줄만큼 이동(한 줄 = 지금 단위). 줄 중간(단위에 안 맞는 일정의 시작)에
  // 있었다면 그 줄 기준으로 움직인다.
  const moveSel = (dCol: number, dRow: number) => {
    setAnchor(null); // 일반 이동은 다중 선택 해제
    // 월요일의 왼쪽은 지난주 일요일, 일요일의 오른쪽은 다음 주 월요일.
    const col = selected.col + dCol;
    if (col < 0 || col > 6) {
      setWeekStart((w) => addDays(w, dCol * 7));
      setSelected((s) => ({ ...s, col: col < 0 ? 6 : 0 }));
      return;
    }
    setSelected((s) => ({
      col: Math.min(6, Math.max(0, s.col + dCol)),
      block: dRow ? snapRow(snapRow(s.block) + dRow * u) : s.block,
    }));
  };

  // Shift+↑/↓: 같은 열에서 선택 범위를 늘린다(헤드만 이동, anchor 고정).
  const extendSel = (dRow: number) => {
    setAnchor((a) => (a === null ? selRow : a));
    setSelected((s) => ({ ...s, block: snapRow(snapRow(s.block) + dRow * u) }));
  };

  // from 이후 첫 빈 줄(이미 찬 칸은 건너뛴다). 그날 더 없으면 undefined.
  const nextFreeRow = useCallback(
    (col: number, from: number) => visibleBlocks.find((b) => b >= from && !ownerAt(col, b)),
    [visibleBlocks, ownerAt]
  );

  const acceptBusy = useRef(false);
  const acceptGhost = useCallback(async () => {
    if (!current || acceptBusy.current) return;
    acceptBusy.current = true;
    try {
      const span = Math.max(1, current.span);
      const start = current.start_block ?? selRow;
      const col = selected.col;
      pushUndo();
      await api.saveEvent({
        date: toISO(days[col]),
        start_block: start,
        span,
        label: current.label,
        source: "autocomplete",
      });
      await reload();
      const after = ceilToRow(start + span, rangeStart, u);
      setAnchor(null); // 마우스로 고른 칸이면 시작점이 남아 있어 범위 선택이 된다
      setSelected({ col, block: nextFreeRow(col, after) ?? snapRow(after) });
      focusBoard();
    } finally {
      acceptBusy.current = false;
    }
  }, [current, days, selected, selRow, reload, snapRow, nextFreeRow, rangeStart, u, pushUndo]);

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
      pushUndo();
      await api.deleteEvent(eventId);
      await reload();
    }
    focusBoard();
  };

  /** `initial`: 새 일정의 첫 글자. `typed`면 기존 일정도 라벨 대신 이 값으로 연다
     (입력칸이 라벨 뒤에 이미 이어 쓴 상태). */
  const openEditor = (col: number, block: number, initial: string, typed = false) => {
    const owner = ownerAt(col, block);
    if (owner) {
      setEditing({
        col,
        block: owner.event.start_block,
        value: typed ? initial : owner.event.label,
        eventId: owner.event.id,
        span: owner.event.span,
        important: owner.event.important,
      });
    } else {
      setEditing({ col, block: snapRow(block), value: initial, span: u });
    }
  };

  const commitEdit = async () => {
    if (!editing) return;
    const label = editing.value.trim();
    if (!label) {
      // 내용을 비우면(공백) 해당 일정을 삭제한다.
      if (editing.eventId) {
        pushUndo();
        await api.deleteEvent(editing.eventId);
        setEditing(null);
        await reload();
      } else {
        setEditing(null);
      }
      refocusBoard();
      return;
    }
    const prev = editing.eventId
      ? events.find((e) => e.id === editing.eventId)
      : undefined;
    const unchanged =
      prev && prev.label === label && prev.important === (editing.important ?? false);
    if (!unchanged) pushUndo();
    await api.saveEvent({
      id: editing.eventId,
      date: toISO(days[editing.col]),
      start_block: editing.block,
      span: editing.span,
      label,
      source: "manual",
      important: editing.important ?? false,
    });
    setEditing(null);
    await reload();
    refocusBoard();
  };

  // 컨텍스트 메뉴에서 이벤트의 중요 표시를 토글한다(기존 필드 유지 + important 뒤집기).
  const toggleImportant = async (e: EventDto) => {
    setMenu(null);
    pushUndo();
    await api.saveEvent({
      id: e.id,
      date: e.date,
      start_block: e.start_block,
      span: e.span,
      label: e.label,
      source: e.source,
      important: !e.important,
    });
    await reload();
    focusBoard();
  };

  // 날짜 메모 저장(메모지가 부른다). reload 없이 로컬 상태만 갱신해 입력 흐름을 안 끊는다.
  const saveNoteText = async (iso: string, text: string) => {
    await api.saveDayNote({ date: iso, text });
    setNotes((n) => {
      const m = { ...n };
      if (text.trim()) m[iso] = text.trim();
      else delete m[iso];
      return m;
    });
  };


  // 메모지는 그 요일 머리글 바로 아래(미리보기 자리)에 연다.
  const openNote = (col: number) => {
    const head = boardRef.current?.querySelectorAll(".ds-day-head")[col];
    if (!head) return;
    const r = head.getBoundingClientRect();
    setNoteAt({ iso: toISO(days[col]), x: r.left, y: r.bottom });
  };

  // 선택 범위에 걸친 일정을 모두 지운다(엑셀에서 범위를 잡고 Delete 하는 것과 동일).
  const deleteRange = async (col: number, start: number, end: number) => {
    const gone = new Map<string, string>();
    for (let b = start; b <= end; b++) {
      const o = cellAt(col, b);
      if (o) gone.set(o.event.id, o.event.label);
    }
    if (!gone.size) return;
    pushUndo();
    for (const id of gone.keys()) await api.deleteEvent(id);
    await reload();
    setNotice(gone.size === 1 ? `‘${[...gone.values()][0]}’ 삭제됨` : `일정 ${gone.size}개 삭제됨`);
    focusBoard();
  };

  // 채우기 창(평소 패턴 / 지난주 그대로)에서 고른 일정을 저장한다.
  // 모두 보고 있는 주의 일정이라 되돌리기 한 번으로 통째로 취소된다.
  const applyFill = async (items: FillItem[]) => {
    pushUndo();
    let done = 0;
    try {
      for (const it of items) {
        await api.saveEvent({
          date: it.date,
          start_block: it.start_block,
          span: it.span,
          label: it.label,
          tags: it.tags,
          source: "autocomplete",
        });
        done++;
      }
    } catch (e) {
      if (!done) throw e;
      throw new Error(`${items.length}개 중 ${done}개만 채우고 멈췄습니다. ${e}`);
    } finally {
      await reload();
    }
    setNotice(`일정 ${done}개 채움`);
    focusBoard();
  };

  // ── 자연어 입력 저장 전후 ──────────────────────────────────────
  // 저장할 일정이 걸친 주마다 지금 상태를 떠 두고, 저장에 성공하면 되돌리기에 쌓는다.
  // 여러 주에 걸치면 되돌리기 한 번에 한 주씩(뒤쪽 주부터) 취소된다.
  const nlSnaps = useRef<Snapshot[]>([]);
  const nlDraft = useRef("");
  const beforeNlSave = async (dates: string[]) => {
    const weeks = [...new Set(dates.map((d) => toISO(mondayOf(fromISO(d)))))].sort();
    nlSnaps.current = await Promise.all(
      weeks.map(async (week) => ({
        week,
        events: week === snapRef.current.week ? snapRef.current.events : await api.getWeek(week),
      }))
    );
  };

  // 저장 후: 첫 일정이 있는 주로 이동(같은 주면 다시 읽기)하고 그 칸을 선택한다.
  const afterNlSave = async (saved: EventDto[]) => {
    setNlOpen(false);
    nlDraft.current = "";
    const snaps = nlSnaps.current;
    setUndoStack((s) => [...s, ...snaps].slice(-50));
    setRedoStack([]);
    const first = [...saved].sort((a, b) =>
      a.date === b.date ? a.start_block - b.start_block : a.date < b.date ? -1 : 1
    )[0];
    if (first) {
      const week = mondayOf(fromISO(first.date));
      if (toISO(week) !== toISO(weekStart)) setWeekStart(week);
      else await reload();
      setAnchor(null);
      setSelected({ col: first.weekday, block: first.start_block });
    } else {
      await reload();
    }
    focusBoard();
  };

  // ── 블록 이동 드래그 ────────────────────────────────────────
  const updateDrag = (d: DragMove | null) => {
    dragMoveRef.current = d;
    setDrag(d);
  };

  // 이벤트 블록에서 마우스 down — 아직 이동은 시작하지 않고 대기만 한다.
  const beginEventDrag = (
    _col: number,
    ev: EventDto,
    grab: number,
    e: React.MouseEvent
  ) => {
    if (e.button !== 0) return; // 좌클릭만 (우클릭은 컨텍스트 메뉴)
    pendingDragRef.current = { ev, grab, x: e.clientX, y: e.clientY };
  };

  // 놓은 자리에 반영. 대상에 걸친 다른 일정은 덮어쓴다(엑셀 셀 끌어놓기와 동일).
  const commitDrag = useCallback(
    async (d: DragMove) => {
      if (!d.copy && d.col === d.srcCol && d.block === d.srcBlock) {
        focusBoard();
        return;
      }
      pushUndo();
      const victims = new Set<string>();
      for (let b = d.block; b <= d.block + d.span - 1; b++) {
        const o = cellAt(d.col, b);
        if (o && o.event.id !== d.id) victims.add(o.event.id);
      }
      for (const id of victims) await api.deleteEvent(id);
      await api.saveEvent({
        id: d.copy ? undefined : d.id,
        date: toISO(days[d.col]),
        start_block: d.block,
        span: d.span,
        label: d.label,
        source: "manual",
        important: d.important,
      });
      await reload();
      setAnchor(null);
      setSelected({ col: d.col, block: d.block });
      focusBoard();
    },
    [cellAt, days, reload, pushUndo]
  );

  // window 리스너는 한 번만 붙이므로 최신 커밋 함수를 ref로 건네준다.
  const commitDragRef = useRef(commitDrag);
  useEffect(() => {
    commitDragRef.current = commitDrag;
  }, [commitDrag]);

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const p = pendingDragRef.current;
      if (p && !dragMoveRef.current) {
        // 4px 넘게 움직여야 이동으로 친다(클릭/우클릭과 구분).
        if (Math.abs(e.clientX - p.x) + Math.abs(e.clientY - p.y) < 4) return;
        updateDrag({
          id: p.ev.id,
          span: p.ev.span,
          label: p.ev.label,
          important: p.ev.important,
          srcCol: p.ev.weekday,
          srcBlock: p.ev.start_block,
          grab: p.grab,
          col: p.ev.weekday,
          block: p.ev.start_block,
          copy: e.ctrlKey || e.metaKey || e.altKey,
        });
      }
      const d = dragMoveRef.current;
      if (!d) return;
      const copy = e.ctrlKey || e.metaKey || e.altKey;
      const hit = cellFromPoint(e.clientX, e.clientY);
      if (!hit) {
        if (copy !== d.copy) updateDrag({ ...d, copy });
        return;
      }
      // 잡은 지점이 커서 아래 오도록 보정하고, 보이는 시간 범위 안으로 자른다
      // (접혀 있는 새벽 칸으로 떨어져 사라지는 일이 없게).
      const maxStart = Math.max(rangeStart, viewEnd - d.span + 1);
      const block = Math.min(maxStart, Math.max(rangeStart, hit.block - d.grab));
      if (block !== d.block || hit.col !== d.col || copy !== d.copy) {
        updateDrag({ ...d, col: hit.col, block, copy });
      }
    };
    const up = () => {
      pendingDragRef.current = null;
      const d = dragMoveRef.current;
      if (!d) return;
      updateDrag(null);
      void commitDragRef.current(d);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [rangeStart, viewEnd]);

  // ── 가장자리 끌어 길이 조절 ──────────────────────────────────
  const updateResize = (r: ResizeDrag | null) => {
    resizeRef.current = r;
    setResize(r);
  };

  // 손잡이를 누르면 시작. 같은 날 이웃 일정과 보이는 범위로 한계를 미리 정한다.
  const beginResize = (_col: number, ev: EventDto, edge: ResizeEdge) => {
    pendingDragRef.current = null;
    const sameDay = events.filter((e) => e.date === ev.date);
    updateResize({
      event: ev,
      edge,
      bounds: resizeBounds(ev, sameDay, rangeStart, viewEnd),
      start: ev.start_block,
      span: ev.span,
      unit: u,
    });
  };

  const commitResize = useCallback(
    async (r: ResizeDrag) => {
      const ev = r.event;
      if (r.start === ev.start_block && r.span === ev.span) {
        focusBoard();
        return;
      }
      pushUndo();
      await api.saveEvent({
        id: ev.id,
        date: ev.date,
        start_block: r.start,
        span: r.span,
        label: ev.label,
        tags: ev.tags,
        source: ev.source,
        important: ev.important,
      });
      await reload();
      setAnchor(null);
      setSelected({ col: ev.weekday, block: r.start });
      focusBoard();
    },
    [reload, pushUndo]
  );
  const commitResizeRef = useRef(commitResize);
  useEffect(() => {
    commitResizeRef.current = commitResize;
  }, [commitResize]);

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      // 다른 요일 열 위로 가도 세로 위치(블록)만 쓴다.
      const hit = cellFromPoint(e.clientX, e.clientY);
      if (!hit) return;
      const next = resizeTo(r.event, r.edge, hit.block, r.bounds, r.unit);
      if (next.start_block !== r.start || next.span !== r.span) {
        updateResize({ ...r, start: next.start_block, span: next.span });
      }
    };
    const up = () => {
      const r = resizeRef.current;
      if (!r) return;
      updateResize(null);
      void commitResizeRef.current(r);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, []);

  // ── 키보드로 길이 조절 (Alt+↑↓ 끝, Alt+Shift+↑↓ 시작) ─────────
  const keyResizeBusy = useRef(false);
  const keyResize = async (edge: ResizeEdge, dir: 1 | -1) => {
    if (anchor !== null || keyResizeBusy.current) return;
    const owner = ownerAt(selected.col, selected.block);
    if (!owner) return;
    const ev = owner.event;
    const sameDay = events.filter((e) => e.date === ev.date);
    const b = resizeBounds(ev, sameDay, rangeStart, viewEnd);
    const next = stepEdge(ev, edge, dir, b, rangeStart, u);
    if (!next) return;
    keyResizeBusy.current = true;
    try {
      pushUndo();
      await api.saveEvent({
        id: ev.id,
        date: ev.date,
        start_block: next.start_block,
        span: next.span,
        label: ev.label,
        tags: ev.tags,
        source: ev.source,
        important: ev.important,
      });
      await reload();
      setSelected({ col: ev.weekday, block: next.start_block });
    } finally {
      keyResizeBusy.current = false;
    }
  };

  // ── 엑셀식 복사 / 잘라내기 / 붙여넣기 ────────────────────────
  // 선택 범위 전체(빈 칸 포함)를 담고, 같은 내용을 시스템 클립보드에도 쓴다.
  const copySelection = async (cut: boolean) => {
    const col = selected.col;
    const cells: ClipCell[] = [];
    const ids: string[] = [];
    // 시스템 클립보드 텍스트는 화면 한 줄 = 텍스트 한 줄.
    const lines: string[] = new Array(Math.ceil(selLen / u)).fill("");
    for (let b = selStart; b <= selEnd; b++) {
      const o = cellAt(col, b);
      if (!o) continue;
      const ev = o.event;
      const s = Math.max(ev.start_block, selStart);
      if (b !== s) continue; // 이벤트당 한 번만(범위 밖으로 걸친 건 잘라서)
      const e = Math.min(ev.start_block + ev.span - 1, selEnd);
      cells.push({
        offset: s - selStart,
        span: e - s + 1,
        label: ev.label,
        important: ev.important,
      });
      ids.push(ev.id);
      const line = Math.floor((s - selStart) / u);
      if (!lines[line]) lines[line] = ev.label;
    }
    const text = lines.join("\n");
    let synced = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      synced = false; // 권한이 없으면 내부 클립보드만 쓴다
    }
    setClip({
      cells,
      len: selLen,
      cut,
      col,
      start: selStart,
      week: toISO(weekStart),
      text,
      synced,
      ids,
    });
  };

  const pasteHere = async () => {
    let data = clip;
    // 시스템 클립보드가 우리가 복사한 것과 다르면 외부에서 복사한 것으로 본다.
    if (!data || data.synced) {
      let text: string | null = null;
      try {
        text = await navigator.clipboard.readText();
      } catch {
        /* 못 읽으면 내부 클립보드로 진행 */
      }
      if (text !== null && (!data || text !== data.text)) {
        const parsed = parseClipText(text, u);
        data = parsed
          ? {
              ...parsed,
              cut: false,
              col: -1,
              start: -1,
              week: "",
              text,
              synced: true,
              ids: [],
            }
          : null;
      }
    }
    if (!data) return;

    const col = selected.col;
    const start = selStart;
    // 엑셀처럼 — 범위를 직접 잡아둔 상태에서 그 길이가 클립보드의 배수면
    // 그만큼 반복해 채운다. 단일 칸 선택이면 한 번만 붙인다.
    const reps =
      anchor !== null && selLen > data.len && selLen % data.len === 0
        ? selLen / data.len
        : 1;
    const total = Math.min(data.len * reps, viewEnd + 1 - start);
    if (total < 1) return;

    const items: { block: number; span: number; label: string; important: boolean }[] =
      [];
    for (let r = 0; r < reps; r++) {
      for (const c of data.cells) {
        const block = start + r * data.len + c.offset;
        const span = Math.min(c.span, viewEnd + 1 - block);
        if (block > viewEnd || span < 1) continue;
        items.push({ block, span, label: c.label, important: c.important });
      }
    }

    pushUndo();
    // 1) 잘라내기면 원본부터 비운다.
    const removed = new Set<string>();
    if (data.cut) {
      for (const id of data.ids) {
        removed.add(id);
        await api.deleteEvent(id);
      }
    }
    // 2) 붙여넣을 자리에 걸친 기존 일정 제거(붙여넣기 = 덮어쓰기).
    for (let b = start; b <= start + total - 1; b++) {
      const o = cellAt(col, b);
      if (o && !removed.has(o.event.id)) {
        removed.add(o.event.id);
        await api.deleteEvent(o.event.id);
      }
    }
    // 3) 새로 기록.
    for (const it of items) {
      await api.saveEvent({
        date: toISO(days[col]),
        start_block: it.block,
        span: it.span,
        label: it.label,
        source: "manual",
        important: it.important,
      });
    }
    if (data.cut) setClip(null); // 잘라내기 클립보드는 1회용(엑셀과 동일)
    await reload();
    setAnchor(null);
    setSelected({ col, block: start });
    focusBoard();
  };

  // ── 보드 키보드 핸들러 ───────────────────────────────────────
  const onBoardKey = (e: React.KeyboardEvent) => {
    if (editing) return; // 입력 중엔 에디터가 처리
    if ((e.target as HTMLElement).closest("button")) return; // 메모 버튼의 Enter 등
    const k = e.key;
    keyNavRef.current = true;

    // 되돌리기 / 다시 실행 + 엑셀식 복사/잘라내기/붙여넣기.
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const c = k.toLowerCase();
      if (c === "a") {
        // 보이지 않는 입력칸의 글자가 통째로 선택되지 않게
        e.preventDefault();
        return;
      }
      if (c === "z") {
        e.preventDefault();
        stepHistory(e.shiftKey ? "redo" : "undo");
        return;
      }
      if (c === "y") {
        // 윈도우 관례 — Ctrl+Y 도 다시 실행.
        e.preventDefault();
        stepHistory("redo");
        return;
      }
      if (c === "c" || c === "x") {
        e.preventDefault();
        copySelection(c === "x");
        return;
      }
      if (c === "v") {
        e.preventDefault();
        pasteHere();
        return;
      }
      if (k === "ArrowLeft" || k === "ArrowRight") {
        e.preventDefault();
        setAnchor(null);
        setWeekStart((w) => addDays(w, k === "ArrowLeft" ? -7 : 7));
        return;
      }
      if (k === "Enter") {
        e.preventDefault();
        openNote(selected.col);
        return;
      }
      if (c === "/" || e.code === "Slash") {
        e.preventDefault();
        setKeysOpen(true);
        return;
      }
    }

    if ((k === "ArrowUp" || k === "ArrowDown") && e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      keyResize(e.shiftKey ? "top" : "bottom", k === "ArrowUp" ? -1 : 1);
      return;
    }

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
    } else if (k === "Tab" && !e.shiftKey) {
      const loading = !suggestion && !ownerAt(selected.col, selected.block);
      const next = nextFreeRow(selected.col, selEnd + 1);
      if (ghostActive) {
        e.preventDefault();
        acceptGhost();
      } else if (loading || acceptBusy.current) {
        e.preventDefault();
      } else if (next !== undefined) {
        e.preventDefault();
        setAnchor(null);
        setSelected((s) => ({ ...s, block: next }));
      }
      // 그날 빈 칸이 더 없으면 막지 않는다. Shift+Tab과 함께 표를 벗어나는 길.
    } else if (k === "Escape") {
      e.preventDefault();
      if (ghostActive) setDismissed(true);
      else if (clip) setClip(null); // 복사 마퀴 해제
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
      deleteRange(selected.col, selStart, selEnd);
      setAnchor(null);
    }
    // 글자 키는 여기서 다루지 않는다 — 입력칸이 직접 받고 startTyping 이 이어받는다.
  };

  // 여러 빈 칸을 선택한 상태로 입력하면 병합하며 쓴다.
  const typeMerges = selLen > 1 && rangeAllEmpty(selected.col, selStart, selEnd);
  const startTyping = (text: string) => {
    if (typeMerges) openMergedEditor(text);
    else openEditor(selected.col, selected.block, text, true);
  };
  const idleValue = typeMerges
    ? ""
    : ownerAt(selected.col, selected.block)?.event.label ?? "";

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

  // 카테고리·색은 활동(같은 이름의 일정 전체)에 붙는다. 주 단위 되돌리기
  // 대상이 아니다(메뉴에서 바로 다시 바꿀 수 있다).
  const setMenuCategory = async (categoryId: string | null) => {
    if (!menu) return;
    const ev = menu.event;
    setMenu(null);
    await api.setActivityCategory(ev.activity_id, categoryId);
    await reload();
    focusBoard();
  };
  const setMenuColor = async (color: string) => {
    if (!menu) return;
    const ev = menu.event;
    setMenu(null);
    await api.setActivityColor(ev.activity_id, color);
    await reload();
    focusBoard();
  };

  // 카테고리별 합계(범례) — 주간은 이번 주, 월간은 그 달.
  const legend = useMemo(() => {
    const src =
      view === "month" ? monthEvents.filter((e) => inMonth(e.date, month)) : events;
    const totals = categoryTotals(src);
    return categories
      .filter((c) => totals.has(c.id))
      .map((c) => ({ ...c, span: totals.get(c.id)! }));
  }, [view, events, monthEvents, month, categories]);

  const deleteFromMenu = async () => {
    if (!menu) return;
    pushUndo();
    await api.deleteEvent(menu.event.id);
    setMenu(null);
    await reload();
    setNotice(`‘${menu.event.label}’ 삭제됨`);
    focusBoard();
  };

  // 아래 막대에는 지금 선택에서 바로 쓸 수 있는 키만 보인다. 전체는 단축키 창에.
  const hints: [string, string][] =
    view === "month"
      ? [
          ["←→↑↓", "날짜 이동"],
          ["Enter", "그 주 열기"],
        ]
      : editing
      ? [
          ["Enter", "저장"],
          ["Esc", "취소"],
        ]
      : ghostActive
      ? [
          ["Tab", "추천대로 채우기"],
          ...(candidates.length > 1 ? ([["←→", "다른 추천"]] as [string, string][]) : []),
          ["Esc", "닫기"],
        ]
      : anchor === null && ownerAt(selected.col, selected.block)
      ? [
          ["Enter", "편집"],
          ["Del", "삭제"],
          ["우클릭", "카테고리·색"],
        ]
      : selLen > u && rangeAllEmpty(selected.col, selStart, selEnd)
      ? [
          ["글자 입력", "한 일정으로 묶기"],
          ["Esc", "선택 해제"],
        ]
      : [
          ["글자 입력", "바로 쓰기"],
          ["끌기", "여러 칸 선택"],
        ];

  // ── 렌더 ─────────────────────────────────────────────────
  const dragPreview: DragPreview | undefined = drag
    ? {
        col: drag.col,
        block: drag.block,
        span: drag.span,
        label: drag.label,
        copy: drag.copy,
        id: drag.id,
      }
    : resize
    ? {
        col: resize.event.weekday,
        block: resize.start,
        span: resize.span,
        label: `${blockToTime(resize.start)}–${blockToTime(resize.start + resize.span)} · ${formatDuration(resize.span)}`,
        copy: false,
        id: resize.event.id,
        resize: true,
      }
    : undefined;

  // 복사 마퀴는 복사한 그 주에서만 보여준다.
  const marquee: Marquee | undefined =
    clip && clip.col >= 0 && clip.week === toISO(weekStart)
      ? {
          col: clip.col,
          start: clip.start,
          end: clip.start + clip.len - 1,
          cut: clip.cut,
        }
      : undefined;

  const fmtMD = (d: Date) => `${d.getMonth() + 1}월 ${d.getDate()}일`;
  const weekLabel =
    days[0].getMonth() === days[6].getMonth()
      ? `${fmtMD(days[0])} – ${days[6].getDate()}일`
      : `${fmtMD(days[0])} – ${fmtMD(days[6])}`;

  // 지금 보고 있는 기간의 합계 — "이번"은 오늘이 든 주·달에만 쓴다.
  const legendCap =
    view === "month"
      ? inMonth(todayISO, month) ? "이번 달" : "이 달"
      : todayCol >= 0 ? "이번 주" : "이 주";

  const columns: ColumnHead[] = days.map((d, col) => ({
    label: WEEKDAY_LABELS[col],
    sub: d.getDate(),
    isToday: toISO(d) === todayISO,
    action: notes[toISO(d)] ? undefined : (
      <button
        type="button"
        className="note-add"
        title="메모 쓰기"
        aria-label={`${fmtMD(d)} 메모 쓰기`}
        onClick={() => openNote(col)}
      >
        <MemoIcon size={14} />
      </button>
    ),
  }));

  // 머리글 아래 메모 줄 — 이번 주에 메모가 있을 때만 생기고, 있는 날만 채운다.
  const noteCells = days.some((d) => notes[toISO(d)])
    ? days.map((d, col) => {
        const text = notes[toISO(d)];
        return text ? (
          <button
            key={col}
            type="button"
            className="note-line"
            aria-label={`${fmtMD(d)} 메모: ${text}`}
            onClick={() => openNote(col)}
          >
            <span>{text}</span>
          </button>
        ) : null;
      })
    : undefined;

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
          title={navigator.language.toLowerCase().split("-")[0] === "ko" ? "늘" : "Neul"}
        />
        <WeekNav
          label={
            view === "month" ? `${month.getFullYear()}년 ${month.getMonth() + 1}월` : weekLabel
          }
          prevLabel={<ChevronLeft />}
          todayLabel="오늘"
          nextLabel={<ChevronRight />}
          onPrev={() =>
            view === "month"
              ? setMonth((m) => addMonths(m, -1))
              : setWeekStart((w) => addDays(w, -7))
          }
          onToday={() => {
            if (view === "month") {
              setMonth(firstOfMonth(new Date()));
              return;
            }
            setWeekStart(mondayOf(new Date()));
            scrollToBlock(nowBlock(new Date()));
          }}
          onNext={() =>
            view === "month"
              ? setMonth((m) => addMonths(m, 1))
              : setWeekStart((w) => addDays(w, 7))
          }
        />
        <div className="seg view-seg" role="group" aria-label="화면">
          {(
            [
              ["week", "주"],
              ["month", "월"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={"seg-btn" + (view === v ? " on" : "")}
              aria-pressed={view === v}
              onClick={() => {
                if (v === "month" && view !== "month") setMonth(firstOfMonth(weekStart));
                setView(v);
                if (v === "week") setTimeout(focusBoard, 0);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="actions">
          <Button
            icon
            className="tip"
            data-tip="위젯"
            onClick={switchToWidget}
            aria-label="위젯으로 바꾸기"
          >
            <WidgetIcon />
          </Button>
          {view === "week" && (
            <div className="seg unit-seg" role="group" aria-label="한 줄 단위">
              {ROW_UNITS.map((ru) => (
                <button
                  key={ru.minutes}
                  type="button"
                  className={"seg-btn tip" + (ru.minutes === unitMin ? " on" : "")}
                  data-tip={`한 줄 = ${ru.label}`}
                  aria-pressed={ru.minutes === unitMin}
                  onClick={() => {
                    setUnitMin(ru.minutes);
                    focusBoard();
                  }}
                >
                  {ru.label}
                </button>
              ))}
            </div>
          )}
          {view === "week" && (
            <Button
              icon
              className="tip"
              data-tip={showDawn ? "새벽 접기" : "새벽 펼치기"}
              onClick={() => setShowDawn((v) => !v)}
              aria-label="새벽 시간"
              aria-pressed={showDawn}
            >
              <SunriseIcon />
            </Button>
          )}
          <Button
            icon
            className="tip"
            data-tip={theme === "dark" ? "라이트 모드" : "다크 모드"}
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            aria-label="테마 전환"
          >
            {theme === "dark" ? <SunIcon /> : <MoonIcon />}
          </Button>
          <Button
            icon
            className="tip"
            data-tip="설정"
            onClick={() => setSettingsTab("look")}
            aria-label="설정"
          >
            <SettingsIcon />
          </Button>

          <span className="topbar__divider" aria-hidden="true" />

          <Button
            className="tip"
            data-tip="문장으로 일정 추가 (AI)"
            onClick={() => setNlOpen(true)}
            aria-label="문장으로 일정 추가"
          >
            <span className="btn-icon-text">
              <ChatSparkIcon /> 문장으로 적기
            </span>
          </Button>

          <Button
            variant="accent"
            className="tip"
            data-tip="평소 패턴이나 지난주 기록으로 빈 칸 채우기"
            onClick={() => setFillOpen(true)}
          >
            <span className="btn-icon-text">
              <SparklesIcon /> 채우기
            </span>
          </Button>
        </div>
      </header>

      {view === "month" ? (
        <MonthView
          month={month}
          events={monthEvents}
          notes={monthNotes}
          todayISO={todayISO}
          focusISO={inMonth(toISO(days[selected.col]), month) ? toISO(days[selected.col]) : undefined}
          onPickDay={pickDay}
        />
      ) : (
        <ScheduleBoard<EventDto>
          boardRef={boardRef}
          inputRef={inputRef}
          onKeyDown={onBoardKey}
          columns={columns}
          noteCells={noteCells}
          visibleBlocks={visibleBlocks}
          rangeStart={rangeStart}
          rowHeight={rowUnit.rowHeight}
          unit={u}
          blockMinutes={BLOCK_MINUTES}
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
          onEventContext={(event, x, y) => {
            // macOS의 Ctrl+클릭처럼 컨텍스트 메뉴가 열리면 대기 중인 이동은 취소.
            pendingDragRef.current = null;
            setMenu({ event, x, y });
          }}
          onEventMouseDown={beginEventDrag}
          onEventResizeStart={(col, ev, edge) => beginResize(col, ev, edge)}
          dragPreview={dragPreview}
          marquee={marquee}
          now={now}
          ghost={ghost}
          editing={editing}
          onType={startTyping}
          idleValue={idleValue}
          onEditChange={(v) => setEditing((ed) => (ed ? { ...ed, value: v } : ed))}
          onEditCommit={commitEdit}
          onEditCancel={() => {
            setEditing(null);
            focusBoard();
          }}
          onEditSplit={splitMerged}
        />
      )}

      {intro && view === "week" && !editing && (
        <FirstRun
          step={intro}
          onRoutine={() => {
            setWeekStart(routineWeek(new Date()));
            setRoutineOpen(true);
          }}
          onSentence={() => setNlOpen(true)}
          onClose={endIntro}
        />
      )}

      <HelpBar>
        {legend.length > 0 && (
          <div className="cat-legend" aria-label="카테고리별 시간">
            <span className="cat-legend__cap">{legendCap}</span>
            {legend.map((c) => (
              <span key={c.id} className="cat-legend__item">
                <span className="cat-legend__sw" style={{ background: shownColor(c.color) }} />
                {c.name} <b>{formatDuration(c.span)}</b>
              </span>
            ))}
          </div>
        )}
        <div className="key-hints">
          {hints.map(([key, what]) => (
            <span key={key}>
              <Kbd>{key}</Kbd> {what}
            </span>
          ))}
          <button type="button" className="keys-open" onClick={() => setKeysOpen(true)}>
            단축키
          </button>
        </div>
      </HelpBar>

      {noteAt && (
        <NotePopover
          key={noteAt.iso}
          ref={noteRef}
          title={`${fmtMD(fromISO(noteAt.iso))} ${WEEKDAY_LABELS[weekdayIndex(fromISO(noteAt.iso))]}요일`}
          initial={notes[noteAt.iso] ?? ""}
          x={noteAt.x}
          y={noteAt.y}
          onSave={(t) => saveNoteText(noteAt.iso, t)}
          onClose={() => {
            setNoteAt(null);
            focusBoard();
          }}
        />
      )}

      {keysOpen && (
        <ShortcutsDialog
          onClose={() => {
            setKeysOpen(false);
            focusBoard();
          }}
        />
      )}

      <div className="toasts" role="status">
        {autoCat && (
          <div className="toast">
            <span>
              ‘{autoCat.label}’ → <b>{autoCat.category_name}</b> (자동 분류)
            </span>
            <button onClick={undoAutoCat}>되돌리기</button>
          </div>
        )}
        {notice && (
          <div className="toast">
            <span>{notice}</span>
            <button onClick={() => stepHistory("undo")}>되돌리기</button>
          </div>
        )}
      </div>

      {settingsTab && (
        <Settings
          initialTab={settingsTab}
          alignH={alignH}
          alignV={alignV}
          onAlignH={setAlignH}
          onAlignV={setAlignV}
          onClose={() => {
            setSettingsTab(null);
            focusBoard();
          }}
          onImport={(f) => {
            setSettingsTab(null);
            setImportFile(f);
          }}
          onCategoriesChanged={() => {
            reloadCategories();
            reload();
          }}
        />
      )}

      {fillOpen && (
        <FillDialog
          weekStart={weekStart}
          days={days}
          selectedCol={selected.col}
          events={events}
          onClose={() => {
            setFillOpen(false);
            focusBoard();
          }}
          onApply={applyFill}
        />
      )}
      {routineOpen && (
        <RoutineDialog
          days={days}
          events={events}
          onClose={() => {
            setRoutineOpen(false);
            focusBoard();
          }}
          onApply={applyFill}
        />
      )}
      {importFile && (
        <ImportDialog
          file={importFile}
          onClose={() => {
            setImportFile(null);
            focusBoard();
          }}
          onChanged={async (date) => {
            // 가져오기 전의 상태로 되돌리면 가져온 일정이 말없이 사라지므로 비운다.
            setUndoStack([]);
            setRedoStack([]);
            const week = date && mondayOf(fromISO(date));
            if (week && toISO(week) !== toISO(weekStart)) setWeekStart(week);
            else await reload();
          }}
        />
      )}
      {nlOpen && (
        <NlInput
          draft={nlDraft.current}
          onDraft={(t) => (nlDraft.current = t)}
          onClose={() => {
            setNlOpen(false);
            focusBoard();
          }}
          onBeforeSave={beforeNlSave}
          onSaved={afterNlSave}
        />
      )}

      {menu && (
        <EventMenu
          x={menu.x}
          y={menu.y}
          event={menu.event}
          categories={categories}
          onToggleImportant={() => toggleImportant(menu.event)}
          onCategory={setMenuCategory}
          onColor={setMenuColor}
          onDelete={deleteFromMenu}
          onManageCategories={() => {
            setMenu(null);
            setSettingsTab("category");
          }}
        />
      )}

    </div>
  );
}
