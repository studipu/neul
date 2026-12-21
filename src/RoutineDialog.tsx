// "평소 하루로 시작" — 하루 일과를 한 번 적어 남은 요일을 채운다(첫 사용용).
// 적지 않은 과거를 기록으로 만들지 않도록 오늘부터만 채운다.

import { useEffect, useRef, useState } from "react";
import { EditField } from "./EditField";
import { checkDrafts, clock, withEnd, withStart, type Draft } from "./lib/cands";
import { planFill, type FillItem } from "./lib/fill";
import { combo, MOD } from "./lib/keys";
import { addDays, BLOCKS_PER_DAY, formatDuration, mondayOf, timeToBlock, toISO, weekdayIndex } from "./lib/time";
import { trapTab } from "./lib/trapTab";
import type { EventDto } from "./types";
import "./Settings.css";
import "./NlInput.css";
import "./FillDialog.css";
import "./FirstRun.css";

const row = (label: string, from: number, to: number): Draft => ({
  date: "하루", // 겹침 검사는 같은 날끼리 하므로 모두 같은 값이면 된다
  start: from,
  startText: clock(from),
  end: to,
  endText: clock(to),
  span: to - from,
  label,
  on: true,
});

const EXAMPLE = [
  row("아침 식사", timeToBlock(8), timeToBlock(8, 30)),
  row("업무", timeToBlock(9), timeToBlock(12)),
  row("점심 식사", timeToBlock(12), timeToBlock(13)),
  row("업무", timeToBlock(13), timeToBlock(18)),
  row("저녁 식사", timeToBlock(19), timeToBlock(20)),
];

/** 채울 주의 월요일. 금요일부터는 남은 날이 적어 다음 주를 채운다. */
export function routineWeek(today: Date): Date {
  const monday = mondayOf(today);
  return weekdayIndex(today) >= 4 ? addDays(monday, 7) : monday;
}

interface Props {
  /** 채울 주의 7일 */
  days: Date[];
  events: EventDto[];
  onClose: () => void;
  onApply: (items: FillItem[]) => Promise<void>;
}

export function RoutineDialog({ days, events, onClose, onApply }: Props) {
  const [rows, setRows] = useState(EXAMPLE);
  const [everyday, setEveryday] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const added = useRef(false);

  useEffect(() => {
    panel.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  useEffect(() => {
    if (!added.current) return;
    added.current = false;
    const names = panel.current?.querySelectorAll<HTMLElement>(".nl-field--label");
    names?.[names.length - 1]?.focus();
  }, [rows.length]);

  const problems = checkDrafts(rows, []);
  const today = toISO(new Date());
  const targets = days.filter((d) => toISO(d) >= today && (everyday || weekdayIndex(d) < 5));
  const plan = planFill(
    targets.flatMap((d) =>
      rows
        .filter((r, i) => r.on && !problems[i])
        .map((r) => ({
          date: toISO(d),
          start_block: r.start!,
          span: r.end! - r.start!,
          label: r.label.trim(),
          origin: "평소 하루",
        }))
    ),
    events
  );
  const items = plan.filter((p) => !p.conflict);
  const skipped = plan.length - items.length;
  // 고른 줄에 문제가 있으면 빠뜨린 채 채우지 않는다.
  const blocked = rows.some((r, i) => r.on && problems[i]);

  const patch = (i: number, f: (d: Draft) => Draft) =>
    setRows((rs) => rs.map((r, j) => (j === i ? f(r) : r)));
  const add = () => {
    const last = Math.max(0, ...rows.map((r) => r.end ?? 0));
    const from = Math.min(last, BLOCKS_PER_DAY - 12);
    setRows([...rows, row("", from, from + 12)]);
    // 새 줄의 이름부터 적게 한다.
    added.current = true;
  };
  const apply = async () => {
    if (busy || blocked || !items.length) return;
    setBusy(true);
    setErr(null);
    try {
      await onApply(items);
      onClose();
    } catch (e) {
      setErr(`저장하지 못했습니다: ${e instanceof Error ? e.message : e}`);
      setBusy(false);
    }
  };

  const md = (d: Date) => `${d.getMonth() + 1}월 ${d.getDate()}일`;
  const first = targets[0];
  const last = targets[targets.length - 1];

  return (
    <div className="settings-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div
        ref={panel}
        className="settings-panel nl-panel"
        role="dialog"
        aria-modal="true"
        aria-label="평소 하루로 시작"
        tabIndex={-1}
        onKeyDown={(e) => trapTab(e, panel.current)}
      >
        <div className="settings-head">
          <h2>
            평소 하루로 시작{" "}
            {first && (
              <span className="fill-when">
                {first === last ? md(first) : `${md(first)} – ${md(last)}`}
              </span>
            )}
          </h2>
          <button className="settings-x" onClick={onClose} aria-label="닫기" disabled={busy}>
            ✕
          </button>
        </div>
        <p className="routine-help">
          예시를 눌러 내 하루에 맞게 고치세요. 필요 없는 줄은 체크를 풀면 됩니다.
        </p>
        <div className="fill-opts">
          <div className="seg" role="group" aria-label="요일">
            {([false, true] as const).map((v) => (
              <button
                key={String(v)}
                className={"seg-btn" + (everyday === v ? " on" : "")}
                aria-pressed={everyday === v}
                onClick={() => setEveryday(v)}
              >
                {v ? "매일" : "평일만"}
              </button>
            ))}
          </div>
        </div>

        {rows.map((r, i) => (
          <div
            key={i}
            className={"nl-cand" + (r.on && problems[i] ? " nl-cand--bad" : "") + (r.on ? "" : " nl-cand--off")}
          >
            <div className="nl-cand-main">
              <input
                type="checkbox"
                aria-label={`${i + 1}번째 저장`}
                checked={r.on}
                disabled={busy}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  patch(i, (d) => ({ ...d, on }));
                }}
              />
              <span className="nl-times">
                <EditField
                  className="nl-field nl-field--time"
                  aria-label={`${i + 1}번째 시작 시각`}
                  value={r.startText}
                  readOnly={busy}
                  onCommit={(v) => patch(i, (d) => withStart(d, v))}
                />
                –
                <EditField
                  className="nl-field nl-field--time"
                  aria-label={`${i + 1}번째 끝 시각`}
                  value={r.endText}
                  readOnly={busy}
                  onCommit={(v) => patch(i, (d) => withEnd(d, v))}
                />
              </span>
              <EditField
                className="nl-field nl-field--label"
                aria-label={`${i + 1}번째 이름`}
                value={r.label}
                readOnly={busy}
                onCommit={(label) => patch(i, (d) => ({ ...d, label }))}
              />
              <span className="nl-cand-dur">
                {r.start !== null && r.end !== null && r.end > r.start && formatDuration(r.end - r.start)}
              </span>
            </div>
            {r.on && problems[i] && <div className="nl-cand-err">{problems[i]}</div>}
          </div>
        ))}
        <button className="routine-add" onClick={add} disabled={busy}>
          일과 추가
        </button>

        {err && (
          <div className="llm-msg llm-msg--err" role="alert">
            {err}
          </div>
        )}
        <div className="nl-actions">
          <span className="nl-hint">
            {blocked
              ? "빨간 줄을 고치거나 체크를 푸세요"
              : skipped
              ? `이미 있는 일정과 겹치는 ${skipped}개는 건너뜁니다`
              : `채운 뒤 ${combo(MOD, "Z")} 한 번으로 취소`}
          </span>
          <button
            className="nl-btn nl-btn--primary"
            onClick={apply}
            disabled={busy || blocked || !items.length}
          >
            {busy ? "채우는 중…" : `${targets.length}일 채우기`}
          </button>
        </div>
      </div>
    </div>
  );
}
