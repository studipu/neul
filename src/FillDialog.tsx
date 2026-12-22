// "채우기" 창: 평소 패턴 또는 전주 기록으로 보고 있는 주의 빈 칸을 채운다.
// 보고 있는 주가 이번 주가 아닐 수 있어(월간 화면에서는 아예 안 보인다) 날짜를 제목에 적는다.
// 후보를 미리 보여 주고, 체크한 것만 저장한다. 기존 일정과 겹치는 것은 고를 수 없다.

import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "./lib/api";
import { combo, MOD } from "./lib/keys";
import { trapTab } from "./lib/trapTab";
import { planFill, type FillItem, type FillSource } from "./lib/fill";
import {
  WEEKDAY_LABELS,
  addDays,
  blockToTime,
  formatDuration,
  fromISO,
  toISO,
  weekdayIndex,
} from "./lib/time";
import type { EventDto } from "./types";
import "./Settings.css";
import "./NlInput.css";
import "./FillDialog.css";

export type FillOrigin = "pattern" | "lastWeek";
export type FillScope = "day" | "week";

interface Props {
  weekStart: Date;
  /** 보고 있는 주 7일 (월..일) */
  days: Date[];
  /** 선택한 요일 0=월..6=일 */
  selectedCol: number;
  /** 그 주에 이미 있는 일정 */
  events: EventDto[];
  onClose: () => void;
  /** 저장. 실패하면 throw — 창에 오류를 보여 준다. */
  onApply: (items: FillItem[]) => Promise<void>;
}

async function loadSources(
  origin: FillOrigin,
  cols: number[],
  days: Date[],
  weekStart: Date,
): Promise<FillSource[]> {
  if (origin === "pattern") {
    const out: FillSource[] = [];
    for (const col of cols) {
      const sugg = await api.getDaySuggestions(col);
      for (const [k, c] of Object.entries(sugg)) {
        out.push({
          date: toISO(days[col]),
          start_block: c.start_block ?? Number(k),
          span: Math.max(1, c.span),
          label: c.label,
          origin: `평소 ${Math.round(c.confidence * 100)}%`,
        });
      }
    }
    return out;
  }
  const last = await api.getWeek(toISO(addDays(weekStart, -7)));
  return last
    .filter((e) => cols.includes(weekdayIndex(fromISO(e.date))))
    .map((e) => ({
      date: toISO(addDays(fromISO(e.date), 7)),
      start_block: e.start_block,
      span: e.span,
      label: e.label,
      tags: e.tags,
      origin: "전주",
    }));
}

const dayTitle = (iso: string) => {
  const d = fromISO(iso);
  return `${WEEKDAY_LABELS[weekdayIndex(d)]}요일 ${d.getMonth() + 1}/${d.getDate()}`;
};

function FillText({ item, note }: { item: FillItem; note?: string | null }) {
  return (
    <>
      <span className="nl-cand-time">
        {blockToTime(item.start_block)}–{blockToTime(item.start_block + item.span)}
      </span>
      <span className="nl-cand-label" title={item.label}>
        {item.label}
      </span>
      <span className="fill-origin">{note ?? `${formatDuration(item.span)} · ${item.origin}`}</span>
    </>
  );
}

export function FillDialog({ weekStart, days, selectedCol, events, onClose, onApply }: Props) {
  const [origin, setOrigin] = useState<FillOrigin>("pattern");
  const [scope, setScope] = useState<FillScope>("day");
  const [items, setItems] = useState<FillItem[] | null>(null);
  // 체크를 푼 것만 기억한다 — 목록을 다시 계산해도 고른 상태가 유지된다.
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // 열리면 창으로 포커스를 옮긴다 — 키 입력이 뒤의 그리드로 가지 않게.
  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  const cols = useMemo(
    () => (scope === "day" ? [selectedCol] : [0, 1, 2, 3, 4, 5, 6]),
    [scope, selectedCol],
  );

  useEffect(() => {
    let alive = true;
    loadSources(origin, cols, days, weekStart)
      .then((src) => {
        if (!alive) return;
        setItems(planFill(src, events));
      })
      .catch((e) => alive && setErr(`불러오지 못했습니다: ${e}`));
    return () => {
      alive = false;
    };
  }, [origin, cols, days, weekStart, events]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  // 가져올 곳이나 범위를 바꾸면 처음부터 다시 고른다.
  const reset = () => {
    setItems(null);
    setErr(null);
    setOff(new Set());
  };
  const pickOrigin = (o: FillOrigin) => {
    if (o === origin) return;
    reset();
    setOrigin(o);
  };
  const pickScope = (s: FillScope) => {
    if (s === scope) return;
    reset();
    setScope(s);
  };

  const open = (items ?? []).filter((i) => !i.conflict);
  const blocked = (items ?? []).filter((i) => i.conflict);
  const chosen = open.filter((i) => !off.has(i.key));
  const byDay = [...new Set(open.map((i) => i.date))].map((date) => ({
    date,
    items: open.filter((i) => i.date === date),
  }));

  const toggle = (key: string) =>
    setOff((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const apply = async () => {
    if (!chosen.length || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await onApply(chosen);
      onClose();
    } catch (e) {
      setErr(`저장하지 못했습니다: ${e instanceof Error ? e.message : e}`);
      setBusy(false);
    }
  };

  const dayName = WEEKDAY_LABELS[selectedCol];
  const fmtDay = (d: Date) => `${d.getMonth() + 1}월 ${d.getDate()}일`;
  const when =
    scope === "day"
      ? `${fmtDay(days[selectedCol])} ${dayName}요일`
      : `${fmtDay(days[0])} – ${fmtDay(days[6])}`;
  const emptyText =
    origin === "pattern"
      ? `${scope === "day" ? `${dayName}요일에` : "이 주에"} 채울 만큼 반복된 패턴이 아직 없습니다. 같은 요일·시간에 두세 번 입력하면 생깁니다.`
      : `전주${scope === "day" ? ` ${dayName}요일` : ""}에 기록된 일정이 없습니다.`;

  return (
    <div className="settings-overlay" onMouseDown={() => !busy && onClose()}>
      <div
        className="settings-panel fill-panel"
        role="dialog"
        aria-modal="true"
        aria-label="채우기"
        tabIndex={-1}
        ref={panelRef}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          trapTab(e, panelRef.current);
          // Enter = 채우기. 버튼과 접기 제목 위에서는 그 요소의 동작으로 둔다
          // (체크박스는 Space 로 바꾸므로 Enter 를 써도 된다).
          const tag = (e.target as HTMLElement).tagName;
          if (e.key === "Enter" && tag !== "BUTTON" && tag !== "SUMMARY") {
            e.preventDefault();
            apply();
          }
        }}
      >
        <div className="settings-head">
          <h2>
            채우기 <span className="fill-when">{when}</span>
          </h2>
          <button className="settings-x" onClick={onClose} aria-label="닫기" disabled={busy}>
            ✕
          </button>
        </div>

        {/* 마우스로 고를 때는 포커스를 옮기지 않아, 바로 Enter 로 채울 수 있다. */}
        <div className="fill-opts" onMouseDown={(e) => e.preventDefault()}>
          <div className="seg" role="group" aria-label="가져올 곳">
            <button
              className={"seg-btn" + (origin === "pattern" ? " on" : "")}
              onClick={() => pickOrigin("pattern")}
              aria-pressed={origin === "pattern"}
            >
              평소 패턴
            </button>
            <button
              className={"seg-btn" + (origin === "lastWeek" ? " on" : "")}
              onClick={() => pickOrigin("lastWeek")}
              aria-pressed={origin === "lastWeek"}
            >
              전주 그대로
            </button>
          </div>
          <div className="seg" role="group" aria-label="범위">
            <button
              className={"seg-btn" + (scope === "day" ? " on" : "")}
              onClick={() => pickScope("day")}
              aria-pressed={scope === "day"}
            >
              {dayName}요일만
            </button>
            <button
              className={"seg-btn" + (scope === "week" ? " on" : "")}
              onClick={() => pickScope("week")}
              aria-pressed={scope === "week"}
            >
              한 주 전체
            </button>
          </div>
        </div>

        {items === null && !err && <p className="fill-muted">불러오는 중…</p>}
        {items && items.length === 0 && (
          <>
            <p className="fill-muted">{emptyText}</p>
            {origin === "pattern" && (
              <button className="nl-btn" onClick={() => pickOrigin("lastWeek")}>
                전주 일정으로 채우기
              </button>
            )}
          </>
        )}

        {items && items.length > 0 && (
          <div className="fill-list">
            {open.length === 0 && (
              <p className="fill-muted">채울 빈 칸이 없습니다. 후보가 모두 다른 일정과 겹칩니다.</p>
            )}
            {open.length > 1 && (
              <button
                className="fill-all"
                disabled={busy}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setOff(off.size ? new Set() : new Set(open.map((i) => i.key)))}
              >
                {off.size ? "모두 선택" : "모두 해제"}
              </button>
            )}
            {byDay.map((g) => (
              <section key={g.date}>
                {scope === "week" && <h3 className="fill-day">{dayTitle(g.date)}</h3>}
                <ul>
                  {g.items.map((it) => (
                    <li key={it.key}>
                      <label className="fill-item">
                        <input
                          type="checkbox"
                          checked={!off.has(it.key)}
                          disabled={busy}
                          onChange={() => toggle(it.key)}
                        />
                        <FillText item={it} />
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {blocked.length > 0 && (
              <details className="fill-skip">
                <summary>겹쳐서 건너뛰는 {blocked.length}개</summary>
                <ul>
                  {blocked.map((it) => (
                    <li key={it.key} className="fill-item fill-item--off">
                      {scope === "week" && <span>{WEEKDAY_LABELS[weekdayIndex(fromISO(it.date))]}</span>}
                      <FillText item={it} note={it.conflict} />
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        {err && <div className="llm-msg llm-msg--err">{err}</div>}

        <div className="nl-actions">
          <span className="nl-hint">
            {chosen.length > 0 && `Enter 채우기 · 채운 뒤 ${combo(MOD, "Z")} 한 번으로 취소`}
          </span>
          {open.length > 0 && (
            <button className="nl-btn nl-btn--primary" onClick={apply} disabled={busy || chosen.length === 0}>
              {busy ? "채우는 중…" : `${chosen.length}개 채우기`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
