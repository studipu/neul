import { useEffect, useRef, useState } from "react";
import * as api from "./lib/api";
import { combo, MOD } from "./lib/keys";
import { trapTab } from "./lib/trapTab";
import { formatDuration, fromISO, WEEKDAY_LABELS } from "./lib/time";
import type { EventDto, LlmCandidate, LlmStatus } from "./types";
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

type Phase = "idle" | "parsing" | "saving";

/** 자연어 입력 모달.
   문장 → (Rust) 로컬 LLM → 검증된 후보 목록 → 사용자가 고른 것만 저장(source='llm').
   LLM 이 꺼져 있거나 Ollama 가 없으면 안내만 하고 앱의 다른 기능에는 영향이 없다. */
export function NlInput({ draft, onDraft, onClose, onOpenSettings, onBeforeSave, onSaved }: NlInputProps) {
  const [text, setText] = useState(draft);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [cands, setCands] = useState<LlmCandidate[] | null>(null);
  const [picked, setPicked] = useState<boolean[]>([]);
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
      if (id !== run.current) return;
      setCands(res);
      setPicked(res.map((c) => !c.error));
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

  const chosen = (cands ?? []).filter(
    (c, i) => picked[i] && !c.error && c.start_block !== null && c.span !== null
  );

  const save = async () => {
    if (!chosen.length || phase !== "idle") return;
    setPhase("saving");
    setError(null);
    try {
      await onBeforeSave(chosen.map((c) => c.date));
      const saved = await api.llmCommit(
        chosen.map((c) => ({
          date: c.date,
          start_block: c.start_block!,
          span: c.span!,
          label: c.label,
        }))
      );
      onSaved(saved);
    } catch (e) {
      setError(String(e));
      setPhase("idle");
    }
  };

  const disabled = status && !status.enabled;
  const fmtDate = (iso: string, wd: number | null) => {
    const d = fromISO(iso);
    return `${d.getMonth() + 1}/${d.getDate()} (${WEEKDAY_LABELS[wd ?? 0]})`;
  };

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
            save();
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
              후보 {cands.length}개 — 확인한 것만 저장됩니다
            </div>
            {cands.map((c, i) => (
              <label
                key={i}
                className={"nl-cand" + (c.error ? " nl-cand--bad" : "")}
              >
                <input
                  type="checkbox"
                  checked={!!picked[i] && !c.error}
                  disabled={!!c.error || phase !== "idle"}
                  onChange={(e) => {
                    const v = e.currentTarget.checked;
                    setPicked((p) => p.map((x, j) => (j === i ? v : x)));
                  }}
                />
                <div className="nl-cand-body">
                  <div className="nl-cand-main">
                    <span className="nl-cand-date">
                      {c.weekday !== null ? fmtDate(c.date, c.weekday) : c.date}
                    </span>
                    <span className="nl-cand-time">
                      {c.start}
                      {c.end ? `–${c.end}` : ""}
                    </span>
                    <span className="nl-cand-label">{c.label || "(이름 없음)"}</span>
                    {c.span !== null && (
                      <span className="nl-cand-dur">{formatDuration(c.span)}</span>
                    )}
                  </div>
                  {c.error && <div className="nl-cand-err">{c.error}</div>}
                </div>
              </label>
            ))}
            <div className="nl-actions">
              <span className="nl-hint">AI가 틀릴 수 있으니 시각을 확인하세요 · {combo(MOD, "Enter")} 저장</span>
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
