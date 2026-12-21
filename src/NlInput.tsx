import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import * as api from "./lib/api";
import { combo, MOD } from "./lib/keys";
import { trapTab } from "./lib/trapTab";
import {
  checkDrafts,
  toDraft,
  withEnd,
  withStart,
  type Busy,
  type Draft,
} from "./lib/cands";
import { addDays, formatDuration, fromISO, toISO, WEEKDAY_LABELS, weekdayIndex } from "./lib/time";
import type { EventDto, LlmStatus } from "./types";
import "./NlInput.css";

interface NlInputProps {
  /** 닫았다 다시 열어도 쓰던 문장이 남게 하는 초안. */
  draft: string;
  onDraft: (text: string) => void;
  onClose: () => void;
  /** 설정 모달 열기(LLM 이 꺼져 있을 때 안내용). */
  onOpenSettings: () => void;
  /** 저장 직전 — 되돌리기 스냅샷 등. 저장될 일정의 날짜 목록을 받는다. */
  onBeforeSave: (dates: string[]) => Promise<void>;
  /** 저장 후 — 다시 읽고 해당 주로 이동 등. */
  onSaved: (saved: EventDto[]) => void;
}

/** 날짜 칸에서 고를 수 있는 날: 오늘부터 2주(모델에게 준 날짜 표와 같다). */
const pickDays = () => Array.from({ length: 14 }, (_, i) => toISO(addDays(new Date(), i)));

/** 겹침을 미리 보여 주기 위한 기존 일정. 못 읽어도 저장할 때 다시 검사하므로 넘어간다. */
async function loadBusy(dates: string[]): Promise<Busy[]> {
  const near = pickDays();
  const far = [...new Set(dates)].filter((d) => !near.includes(d));
  const parts = await Promise.all(
    [[near[0], near[near.length - 1]], ...far.map((d) => [d, d])].map(([a, b]) =>
      api.getRange(a, b).catch(() => [])
    )
  );
  return parts.flat();
}

const dayLabel = (iso: string) => {
  const d = fromISO(iso);
  return `${d.getMonth() + 1}/${d.getDate()} (${WEEKDAY_LABELS[weekdayIndex(d)]})`;
};

/** 고칠 수 있는 글자. 다 치고 나서(Enter·포커스 이동) 반영하고, Esc 는 되돌린다. */
function Field({
  value,
  onCommit,
  ...rest
}: {
  value: string;
  onCommit: (v: string) => void;
  className: string;
  "aria-label": string;
  readOnly: boolean;
}) {
  const [text, setText] = useState<string | null>(null); // null = 고치는 중이 아님
  const commit = () => {
    if (text !== null && text !== value) onCommit(text);
    setText(null);
  };
  return (
    <input
      {...rest}
      type="text"
      autoComplete="off"
      spellCheck={false}
      value={text ?? value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          flushSync(commit);
          e.currentTarget.select();
        } else if (e.key === "Escape" && text !== null) {
          e.stopPropagation(); // 창은 닫지 않는다
          setText(null);
        }
      }}
    />
  );
}

function CandRow({
  n,
  cand: c,
  problem,
  locked,
  onPatch,
}: {
  n: number;
  cand: Draft;
  problem: string | null;
  locked: boolean;
  onPatch: (f: (d: Draft) => Draft) => void;
}) {
  const days = pickDays();
  if (c.date && !days.includes(c.date)) days.unshift(c.date);
  const saves = c.on && !problem;
  return (
    <div className={"nl-cand" + (problem ? " nl-cand--bad" : "") + (c.on ? "" : " nl-cand--off")}>
      <div className="nl-cand-main">
        <input
          type="checkbox"
          aria-label={`${n}번째 후보 저장`}
          checked={saves}
          disabled={!!problem || locked}
          onChange={(e) => {
            const on = e.currentTarget.checked;
            onPatch((d) => ({ ...d, on }));
          }}
        />
        <select
          className="nl-field nl-field--date"
          aria-label={`${n}번째 날짜`}
          value={c.date}
          disabled={locked}
          onChange={(e) => {
            const date = e.currentTarget.value;
            onPatch((d) => ({ ...d, date }));
          }}
        >
          {!c.date && <option value="">날짜</option>}
          {days.map((d) => (
            <option key={d} value={d}>
              {dayLabel(d)}
            </option>
          ))}
        </select>
        <span className="nl-times">
          <Field
            className="nl-field nl-field--time"
            aria-label={`${n}번째 시작 시각`}
            value={c.startText}
            readOnly={locked}
            onCommit={(v) => onPatch((d) => withStart(d, v))}
          />
          –
          <Field
            className="nl-field nl-field--time"
            aria-label={`${n}번째 끝 시각`}
            value={c.endText}
            readOnly={locked}
            onCommit={(v) => onPatch((d) => withEnd(d, v))}
          />
        </span>
        <Field
          className="nl-field nl-field--label"
          aria-label={`${n}번째 이름`}
          value={c.label}
          readOnly={locked}
          onCommit={(label) => onPatch((d) => ({ ...d, label }))}
        />
        <span className="nl-cand-dur">
          {c.start !== null && c.end !== null && c.end > c.start && formatDuration(c.end - c.start)}
        </span>
      </div>
      {problem && <div className="nl-cand-err">{problem}</div>}
    </div>
  );
}

type Phase = "idle" | "parsing" | "saving";

/** 자연어 입력 모달.
   문장 → (Rust) 로컬 LLM → 검증된 후보 목록 → 사용자가 고른 것만 저장(source='llm').
   LLM 이 꺼져 있거나 Ollama 가 없으면 안내만 하고 앱의 다른 기능에는 영향이 없다. */
export function NlInput({ draft, onDraft, onClose, onOpenSettings, onBeforeSave, onSaved }: NlInputProps) {
  const [text, setText] = useState(draft);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [cands, setCands] = useState<Draft[] | null>(null);
  const [busy, setBusy] = useState<Busy[]>([]); // 고를 수 있는 날짜들의 기존 일정
  const [status, setStatus] = useState<LlmStatus | null>(null);
  const [waited, setWaited] = useState(0); // 변환을 기다린 시간(초)
  const taRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const run = useRef(0); // 지금 기다리는 변환의 번호 — 취소하면 늦게 온 답을 버린다

  const checkStatus = () => {
    setStatus(null);
    api.llmStatus().then(setStatus).catch(() => setStatus(null));
  };

  // 열릴 때 연결 상태를 미리 확인(실패해도 입력은 가능 — 변환 시 다시 알려 준다).
  useEffect(() => {
    checkStatus();
    const el = taRef.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
    return () => {
      run.current++;
    };
  }, []);

  useEffect(() => {
    if (phase !== "parsing") return;
    setWaited(0);
    const t = setInterval(() => setWaited((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (phase === "parsing") cancel();
      else if (phase === "idle") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, phase]);

  const parse = async () => {
    if (!text.trim() || phase !== "idle") return;
    const id = ++run.current;
    setPhase("parsing");
    setError(null);
    setCands(null);
    try {
      const res = await api.llmParse(text);
      const drafts = res.map(toDraft);
      const dates = [...pickDays(), ...drafts.map((d) => d.date).filter(Boolean)];
      const have = await loadBusy(dates);
      if (id !== run.current) return;
      setBusy(have);
      setCands(drafts);
    } catch (e) {
      if (id !== run.current) return;
      setError(String(e)); // 연결 실패·타임아웃·형식 오류 등 — 아무것도 저장되지 않음
      checkStatus();
    }
    setPhase("idle");
  };

  // 기다리기를 그만둔다. 이미 보낸 요청은 뒤에서 끝나지만 답은 쓰지 않는다.
  const cancel = () => {
    run.current++;
    setPhase("idle");
    taRef.current?.focus();
  };

  const problems = useMemo(() => checkDrafts(cands ?? [], busy), [cands, busy]);
  const chosen = (cands ?? []).filter((c, i) => c.on && !problems[i]);
  const patch = (i: number, f: (d: Draft) => Draft) =>
    setCands((cs) => cs && cs.map((c, j) => (j === i ? f(c) : c)));

  const save = async () => {
    if (!chosen.length || phase !== "idle") return;
    setPhase("saving");
    setError(null);
    try {
      await onBeforeSave(chosen.map((c) => c.date));
      const saved = await api.llmCommit(
        chosen.map((c) => ({
          date: c.date,
          start_block: c.start!,
          span: c.end! - c.start!,
          label: c.label.trim(),
        }))
      );
      onSaved(saved);
    } catch (e) {
      setError(String(e));
      setPhase("idle");
    }
  };

  // ⌘Enter 는 고치던 칸의 값을 먼저 반영하므로, 그 뒤의 최신 save 를 불러야 한다.
  const latestSave = useRef(save);
  latestSave.current = save;

  const disabled = status && !status.enabled;

  return (
    <div className="settings-overlay" onMouseDown={() => phase === "idle" && onClose()}>
      <div
        ref={panelRef}
        className="settings-panel nl-panel"
        role="dialog"
        aria-modal="true"
        aria-label="자연어로 일정 추가"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          trapTab(e, panelRef.current);
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            latestSave.current();
          }
        }}
      >
        <div className="settings-head">
          <h2>자연어로 일정 추가</h2>
          <button className="settings-x" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </div>

        <div className="nl-status">
          {status === null ? (
            <span className="nl-dot" />
          ) : !status.enabled ? (
            <span className="nl-dot nl-dot--off" />
          ) : status.reachable && status.model_installed ? (
            <span className="nl-dot nl-dot--ok" />
          ) : (
            <span className="nl-dot nl-dot--err" />
          )}
          {status === null
            ? "연결 확인 중…"
            : !status.enabled
            ? "로컬 LLM이 꺼져 있습니다"
            : status.reachable && status.model_installed
            ? `로컬 LLM 연결됨 · ${status.model}`
            : status.error}
          {status?.enabled && !(status.reachable && status.model_installed) && (
            <button className="nl-recheck" onClick={checkStatus}>
              다시 확인
            </button>
          )}
        </div>

        {disabled ? (
          <div className="nl-off">
            <p>
              “내일 오전에 보고서 1시간”처럼 쓴 문장을 일정으로 바꿔 줍니다. 이 컴퓨터에서
              도는 AI 프로그램 Ollama가 필요하고, 쓴 문장은 밖으로 나가지 않습니다.
            </p>
            <button className="nl-btn nl-btn--primary" onClick={onOpenSettings}>
              설정 열기
            </button>
          </div>
        ) : (
          <>
            <textarea
              ref={taRef}
              className="nl-text"
              rows={3}
              value={text}
              readOnly={phase !== "idle"} // disabled 로 두면 기다리는 동안 포커스를 잃는다
              placeholder="예: 내일 오전에 보고서 1시간, 점심 후 운동 30분"
              onChange={(e) => {
                setText(e.currentTarget.value);
                onDraft(e.currentTarget.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  parse();
                }
              }}
            />
            <div className="nl-actions">
              <span className="nl-hint" role="status">
                {phase === "parsing"
                  ? `변환 중… ${waited}초${waited >= 10 ? " · 처음 쓸 때는 모델을 불러오느라 오래 걸립니다" : ""}`
                  : "Enter 변환 · Shift+Enter 줄바꿈"}
              </span>
              {phase === "parsing" ? (
                <button className="nl-btn" onClick={cancel}>
                  취소
                </button>
              ) : (
                <button
                  className={"nl-btn" + (cands ? "" : " nl-btn--primary")}
                  onClick={parse}
                  disabled={!text.trim() || phase !== "idle"}
                >
                  {cands ? "다시 변환" : "변환"}
                </button>
              )}
            </div>
          </>
        )}

        {error && (
          <div className="llm-msg llm-msg--err nl-error" role="alert">
            {error}
            <div className="nl-error-sub">저장된 일정은 없습니다.</div>
          </div>
        )}

        {cands && (
          <div className="nl-cands">
            <div className="nl-cands-title">
              후보 {cands.length}개 · 틀린 곳은 눌러서 고치세요
            </div>
            {cands.map((c, i) => (
              <CandRow
                key={i}
                n={i + 1}
                cand={c}
                problem={problems[i]}
                locked={phase !== "idle"}
                onPatch={(f) => patch(i, f)}
              />
            ))}
            <div className="nl-actions">
              <span className="nl-hint">체크한 것만 저장됩니다 · {combo(MOD, "Enter")} 저장</span>
              <button
                className="nl-btn nl-btn--primary"
                onClick={save}
                disabled={!chosen.length || phase !== "idle"}
              >
                {phase === "saving" ? "저장 중…" : `선택한 ${chosen.length}개 저장`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
