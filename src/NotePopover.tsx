// 하루 메모지 — 요일 머리글 바로 아래에 열리는 편집 창.
// 치는 동안 자동 저장하고, 닫을 때 남은 내용을 마저 저장한다. 저장에 실패하면
// 글이 사라지지 않도록 닫지 않고 알린다.

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { combo, MOD } from "./lib/keys";
import { Kbd } from "./ui";
import "./NotePopover.css";

const WIDTH = 300;
const AUTOSAVE_MS = 600;

export interface NotePopoverProps {
  /** 예: "12월 22일 화요일" */
  title: string;
  initial: string;
  /** 화면 좌표: 요일 칸의 왼쪽과 머리글의 아래. */
  x: number;
  y: number;
  onSave: (text: string) => Promise<void>;
  onClose: () => void;
}

export interface NotePopoverHandle {
  /** 창이 열린 동안 Claude 가 덧붙인 글을 편집 중인 글 끝에 합친다. `whole` 은 저장된 전체 메모. */
  append: (added: string, whole: string) => void;
}

const join = (a: string, b: string) => (a.trim() ? `${a.trimEnd()}\n${b}` : b);

export const NotePopover = forwardRef<NotePopoverHandle, NotePopoverProps>(function NotePopover(
  { title, initial, x, y, onSave, onClose },
  ref,
) {
  const [text, setText] = useState(initial);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const box = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(initial);
  const saved = useRef(initial);
  // 한글을 조합하는 중에 글을 바꾸면 조합이 깨지므로, 덧붙일 글을 잠시 여기 둔다.
  const pending = useRef<string[]>([]);
  const composing = useRef(false);
  const caret = useRef<[number, number] | null>(null);
  // 저장이 겹쳐도 친 순서대로 끝나도록 한 줄로 잇는다.
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));

  const flush = () => {
    queue.current = queue.current.then(async () => {
      const t = pending.current.reduce(join, latest.current);
      if (t === saved.current) return true;
      setState("saving");
      try {
        await onSave(t);
        saved.current = t;
        setState("saved");
        return true;
      } catch {
        setState("error");
        return false;
      }
    });
    return queue.current;
  };
  const close = async () => {
    if (await flush()) onClose();
  };
  const merge = () => {
    if (!pending.current.length) return;
    const el = area.current;
    if (el) caret.current = [el.selectionStart, el.selectionEnd];
    latest.current = pending.current.reduce(join, latest.current);
    pending.current = [];
    // 글이 바뀌면 자동 저장이 돌아, 그사이 옛 글이 저장됐더라도 합친 글로 바로잡힌다.
    setText(latest.current);
  };
  useImperativeHandle(ref, () => ({
    append: (added, whole) => {
      if (saved.current === whole) return; // 이미 덧붙은 글로 열린 경우
      pending.current.push(added);
      if (!composing.current) merge();
    },
  }));
  // window 리스너와 타이머가 항상 최신 함수를 부르게 한다.
  const fns = useRef({ flush, close });
  fns.current = { flush, close };

  useEffect(() => {
    if (text === saved.current) return;
    const t = setTimeout(() => void fns.current.flush(), AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [text]);

  useEffect(() => {
    const el = area.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
    const down = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) void fns.current.close();
    };
    window.addEventListener("mousedown", down);
    return () => window.removeEventListener("mousedown", down);
  }, []);

  // 내용만큼 늘어난다(최대 높이는 CSS).
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "";
    el.style.height = `${el.scrollHeight}px`;
    // 덧붙이느라 글이 바뀌어도 쓰던 자리를 지킨다.
    if (caret.current) el.setSelectionRange(...caret.current);
    caret.current = null;
  }, [text]);

  return (
    <div
      ref={box}
      className="note-pop"
      role="dialog"
      aria-label={`${title} 메모`}
      style={{ width: WIDTH, left: Math.max(8, Math.min(x, window.innerWidth - WIDTH - 8)), top: y }}
    >
      <div className="note-pop__title">{title}</div>
      <textarea
        ref={area}
        className="note-pop__text"
        value={text}
        placeholder="이날 기억할 것을 적으세요"
        aria-label="메모"
        onChange={(e) => {
          latest.current = e.currentTarget.value;
          setText(e.currentTarget.value);
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(e) => {
          composing.current = false;
          latest.current = e.currentTarget.value;
          merge();
        }}
        onKeyDown={(e) => {
          e.stopPropagation(); // 보드 단축키로 새지 않게
          if (e.nativeEvent.isComposing) return;
          if (
            e.key === "Escape" ||
            e.key === "Tab" ||
            (e.key === "Enter" && (e.metaKey || e.ctrlKey))
          ) {
            e.preventDefault();
            void close();
          }
        }}
      />
      <div className="note-pop__foot">
        <span role="status" className={state === "error" ? "note-pop__err" : undefined}>
          {state === "error"
            ? "저장하지 못했습니다. 닫으면 다시 시도합니다."
            : state === "saving"
            ? "저장 중…"
            : state === "saved"
            ? "저장됨"
            : "자동으로 저장됩니다"}
        </span>
        {state !== "error" && (
          <span>
            <Kbd>{combo(MOD, "Enter")}</Kbd> 닫기
          </span>
        )}
      </div>
    </div>
  );
});
