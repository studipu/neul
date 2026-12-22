import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { EventDto, LlmCandidate } from "./types";
import { fromISO, WEEKDAY_LABELS, weekdayIndex } from "./lib/time";

// 위젯 창에서만 쓰는 커맨드라 api.ts 를 거치지 않고 직접 부른다.
interface QuickParse {
  candidates: LlmCandidate[];
  engine: "llm" | "rule";
}

export interface QuickAddHandle {
  focus: () => void;
}

function dayText(iso: string): string {
  const d = fromISO(iso);
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAY_LABELS[weekdayIndex(d)]})`;
}

/**
 * 위젯 빠른 추가: 문장을 쓰고 Enter → 읽은 결과 확인 → Enter 로 저장, Esc 로 취소.
 * LLM 이 켜져 있으면 LLM 이, 아니면 앱 규칙이 읽는다(Rust `widget_parse`).
 */
export const WidgetQuickAdd = forwardRef<
  QuickAddHandle,
  { onSaved: (saved: EventDto[]) => void; onEscape?: () => void }
>(function WidgetQuickAdd({ onSaved, onEscape }, ref) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"parse" | "save" | null>(null);
  const [found, setFound] = useState<QuickParse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus() }));

  const ok = found !== null && found.candidates.length > 0 && found.candidates.every((c) => !c.error);

  const parse = async () => {
    if (!text.trim() || busy) return;
    setBusy("parse");
    setErr(null);
    try {
      setFound(await invoke<QuickParse>("widget_parse", { text }));
    } catch (e) {
      setFound(null);
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!found || !ok || busy) return;
    setBusy("save");
    setErr(null);
    try {
      const items = found.candidates.map((c) => ({
        date: c.date,
        start_block: c.start_block!,
        span: c.span!,
        label: c.label,
      }));
      const saved = await invoke<EventDto[]>("widget_commit", { items });
      setText("");
      setFound(null);
      onSaved(saved);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  };

  // 쓴 문장은 남겨 두고 바로 고칠 수 있게 입력칸으로 돌아간다.
  const cancel = () => {
    setFound(null);
    setErr(null);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return; // 한글 조합 중 Enter 는 글자 확정
    if (e.key === "Enter") {
      e.preventDefault();
      if (found) save();
      else parse();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (found || err) cancel();
      else {
        setText("");
        inputRef.current?.blur();
        onEscape?.();
      }
    }
  };

  return (
    <div
      className="wq"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wq__field">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
        <input
          ref={inputRef}
          className="wq__input"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (found) setFound(null); // 고치면 다시 읽어야 한다
            setErr(null);
          }}
          onKeyDown={onKeyDown}
          placeholder="일정 추가, 예: 내일 3시 치과 30분"
          aria-label="빠른 추가"
          disabled={busy === "save"}
          spellCheck={false}
        />
      </div>
      {busy === "parse" && <div className="wq__msg" role="status">날짜와 시각을 읽는 중…</div>}
      {err && <div className="wq__msg wq__msg--err" role="alert">{err}</div>}
      {found && (
        <div className="wq__found">
          <ul className="wq__list">
            {found.candidates.map((c, i) => (
              <li key={i} className={c.error ? "is-bad" : undefined}>
                <span className="wq__when">
                  {dayText(c.date)} {c.start}
                  {c.end ? `–${c.end}` : ""}
                </span>
                <span className="wq__label">{c.label}</span>
                {c.error && <span className="wq__err">{c.error}</span>}
              </li>
            ))}
          </ul>
          <div className="wq__actions">
            <span className="wq__engine">{ok ? (found.engine === "llm" ? "AI가 읽었습니다. 맞나요?" : "이대로 저장할까요?") : "문장을 고쳐 주세요"}</span>
            <button className="wq__btn" onClick={cancel}>
              다시 쓰기
            </button>
            <button className="wq__btn wq__btn--primary" onClick={save} disabled={!ok || busy !== null}>
              {busy === "save" ? "저장 중…" : "일정 저장 ↵"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
