import { useEffect, useRef, useState } from "react";
import * as api from "./lib/api";
import { formatDuration, fromISO, WEEKDAY_LABELS } from "./lib/time";
import type { EventDto, LlmCandidate, LlmStatus } from "./types";
import "./NlInput.css";

interface NlInputProps {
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
export function NlInput({ onClose, onOpenSettings, onBeforeSave, onSaved }: NlInputProps) {
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [cands, setCands] = useState<LlmCandidate[] | null>(null);
  const [picked, setPicked] = useState<boolean[]>([]);
  const [status, setStatus] = useState<LlmStatus | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  // 열릴 때 연결 상태를 미리 확인(실패해도 입력은 가능 — 변환 시 다시 알려 준다).
  useEffect(() => {
    api.llmStatus().then(setStatus).catch(() => setStatus(null));
    taRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && phase === "idle") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, phase]);

  const parse = async () => {
    if (!text.trim() || phase !== "idle") return;
    setPhase("parsing");
    setError(null);
    setCands(null);
    try {
      const res = await api.llmParse(text);
      setCands(res);
      setPicked(res.map((c) => !c.error));
    } catch (e) {
      setError(String(e)); // 연결 실패·타임아웃·형식 오류 등 — 아무것도 저장되지 않음
    } finally {
      setPhase("idle");
    }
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
        className="settings-panel nl-panel"
        role="dialog"
        aria-label="자연어로 일정 추가"
        onMouseDown={(e) => e.stopPropagation()}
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
        </div>

        {disabled ? (
          <div className="nl-off">
            <p>
              자연어 입력은 선택 기능입니다. 설정에서 켜고 Ollama 모델을 지정하면
              쓸 수 있습니다. 켜지 않아도 그리드·Tab 자동완성은 그대로 동작합니다.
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
              disabled={phase !== "idle"}
              placeholder="예: 내일 오전에 보고서 1시간, 점심 후 운동 30분"
              onChange={(e) => setText(e.currentTarget.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape" && phase === "idle") {
                  e.preventDefault();
                  onClose();
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  parse();
                }
              }}
            />
            <div className="nl-actions">
              <span className="nl-hint">Enter 변환 · Shift+Enter 줄바꿈</span>
              <button
                className="nl-btn"
                onClick={parse}
                disabled={!text.trim() || phase !== "idle"}
              >
                {phase === "parsing" ? "변환 중…" : "변환"}
              </button>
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
              <span className="nl-hint">LLM은 틀릴 수 있어요. 시각과 길이를 확인하세요.</span>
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
