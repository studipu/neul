// "채우기" 창: 평소 패턴 또는 지난주 기록으로 이번 주 빈 칸을 채운다.
// 후보를 미리 보여 주고, 체크한 것만 저장한다. 기존 일정과 겹치는 것은 고를 수 없다.

import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "./lib/api";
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
  /** 이번 주 7일 (월..일) */
  days: Date[];
  /** 선택한 요일 0=월..6=일 */
  selectedCol: number;
  /** 이번 주에 이미 있는 일정 */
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
      origin: "지난주",
    }));
}

export function FillDialog({ weekStart, days, selectedCol, events, onClose, onApply }: Props) {
  const [origin, setOrigin] = useState<FillOrigin>("pattern");
  const [scope, setScope] = useState<FillScope>("day");
  const [items, setItems] = useState<FillItem[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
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
    setItems(null);
    setErr(null);
    loadSources(origin, cols, days, weekStart)
      .then((src) => {
        if (!alive) return;
        const plan = planFill(src, events);
        setItems(plan);
        setPicked(new Set(plan.filter((p) => !p.conflict).map((p) => p.key)));
      })
      .catch((e) => alive && setErr(String(e)));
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

  const chosen = (items ?? []).filter((i) => !i.conflict && picked.has(i.key));
  const blocked = (items ?? []).filter((i) => i.conflict).length;

  const toggle = (key: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const apply = async () => {
    if (!chosen.length) return;
    setBusy(true);
    setErr(null);
    try {
      await onApply(chosen);
      onClose();
    } catch (e) {
      setErr(`저장하지 못했습니다: ${e}`);
      setBusy(false);
    }
  };

  const dayName = WEEKDAY_LABELS[selectedCol];
  const emptyText =
    origin === "pattern"
      ? `${scope === "day" ? `${dayName}요일에` : "이번 주에"} 채울 만큼 반복된 패턴이 아직 없습니다. 같은 요일·시간에 두세 번 입력하면 생깁니다.`
      : `지난주${scope === "day" ? ` ${dayName}요일` : ""}에 기록된 일정이 없습니다.`;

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
          // Enter = 채우기 (체크박스·버튼 위에서 누른 Enter 는 그 요소의 동작으로 둔다)
          const tag = (e.target as HTMLElement).tagName;
          if (e.key === "Enter" && tag !== "BUTTON" && tag !== "INPUT" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            apply();
          }
        }}
      >
        <div className="settings-head">
          <h2>채우기</h2>
          <button className="settings-x" onClick={onClose} aria-label="닫기" disabled={busy}>
            ✕
          </button>
        </div>

        <div className="fill-opts">
          <div className="seg" role="radiogroup" aria-label="가져올 곳">
            <button
              className={"seg-btn" + (origin === "pattern" ? " on" : "")}
              onClick={() => setOrigin("pattern")}
              aria-pressed={origin === "pattern"}
            >
              평소 패턴
            </button>
            <button
              className={"seg-btn" + (origin === "lastWeek" ? " on" : "")}
              onClick={() => setOrigin("lastWeek")}
              aria-pressed={origin === "lastWeek"}
            >
              지난주 그대로
            </button>
          </div>
          <div className="seg" role="radiogroup" aria-label="범위">
            <button
              className={"seg-btn" + (scope === "day" ? " on" : "")}
              onClick={() => setScope("day")}
              aria-pressed={scope === "day"}
            >
              {dayName}요일만
            </button>
            <button
              className={"seg-btn" + (scope === "week" ? " on" : "")}
              onClick={() => setScope("week")}
              aria-pressed={scope === "week"}
            >
              이번 주 전체
            </button>
          </div>
        </div>

        {items === null && !err && <p className="fill-muted">불러오는 중…</p>}
        {items && items.length === 0 && <p className="fill-muted">{emptyText}</p>}

        {items && items.length > 0 && (
          <ul className="fill-list">
            {items.map((it) => {
              const d = fromISO(it.date);
              const ok = !it.conflict;
              return (
                <li key={it.key}>
                  <label className={"nl-cand fill-item" + (ok ? "" : " fill-item--off")}>
                    <input
                      type="checkbox"
                      checked={ok && picked.has(it.key)}
                      disabled={!ok || busy}
                      onChange={() => toggle(it.key)}
                    />
                    <div className="nl-cand-body">
                      <div className="nl-cand-main">
                        <span className="nl-cand-date">
                          {d.getMonth() + 1}/{d.getDate()} ({WEEKDAY_LABELS[weekdayIndex(d)]})
                        </span>
                        <span className="nl-cand-time">
                          {blockToTime(it.start_block)}–{blockToTime(it.start_block + it.span)}
                        </span>
                        <span className="nl-cand-label">{it.label}</span>
                        <span className="fill-origin">{formatDuration(it.span)} · {it.origin}</span>
                      </div>
                      {it.conflict && <div className="fill-why">{it.conflict}</div>}
                    </div>
                  </label>
                </li>
              );
            })}
          </ul>
        )}

        {err && <div className="llm-msg llm-msg--err">{err}</div>}

        <div className="nl-actions">
          <span className="nl-hint">
            {blocked > 0 ? `겹치는 ${blocked}개는 건너뜀 · ` : ""}Enter 채우기 · Ctrl+Z 한 번으로 취소
          </span>
          <button className="nl-btn nl-btn--primary" onClick={apply} disabled={busy || chosen.length === 0}>
            {busy ? "채우는 중…" : `${chosen.length}개 채우기`}
          </button>
        </div>
      </div>
    </div>
  );
}
