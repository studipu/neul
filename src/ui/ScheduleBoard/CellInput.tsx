import { useEffect, useLayoutEffect, useRef, type CSSProperties, type Ref } from "react";
import type { EditingCell } from "./types";

export interface CellInputProps {
  /** The open edit, or null while the board is only being navigated. */
  editing: EditingCell | null;
  /** Text the input holds while idle; typing continues from its end. */
  idleValue: string;
  style: CSSProperties;
  /** First text typed (or composed) while no edit is open. */
  onType?: (value: string) => void;
  onEditChange: (value: string) => void;
  onEditCommit: () => void;
  onEditCancel: () => void;
  onEditSplit?: () => void;
  unit: number;
  inputRef: Ref<HTMLInputElement>;
}

/** The board's one text input. It stays mounted and focused — invisible over
   the selected cell until typing starts, then it *is* the editor.

   An IME composes only inside a focused text field. Opening an editor in
   response to the first key would leave that key outside the composition
   ("한" became "ㅎㅏㄴ"), and remounting or refocusing would cut it short. */
export function CellInput({
  editing,
  idleValue,
  style,
  onType,
  onEditChange,
  onEditCommit,
  onEditCancel,
  onEditSplit,
  unit,
  inputRef,
}: CellInputProps) {
  const el = useRef<HTMLInputElement | null>(null);
  const open = editing !== null;

  // Always call the handlers of the latest render (they close over `editing`).
  const act = useRef({ commit: onEditCommit, cancel: onEditCancel });
  act.current = { commit: onEditCommit, cancel: onEditCancel };

  // Enter/Escape/blur already decided what happens to this edit, so a later
  // blur must not save it again (or save a cancelled one).
  const settled = useRef(false);
  const run = (what: "commit" | "cancel") => {
    settled.current = true;
    act.current[what]();
  };

  // While composing, the IME still has text to deliver: wait for it.
  const composing = useRef(false);
  const afterCompose = useRef<"commit" | "cancel" | null>(null);

  // One physical Enter can arrive as two keydowns when it ends a composition.
  // The second would open the entry that the first just saved.
  const enterHeld = useRef(false);
  useEffect(() => {
    const up = (e: KeyboardEvent) => {
      if (e.key === "Enter") enterHeld.current = false;
    };
    window.addEventListener("keyup", up);
    return () => window.removeEventListener("keyup", up);
  }, []);

  useLayoutEffect(() => {
    if (open) settled.current = false;
  }, [open]);
  // Idle: keep the caret at the end so typing appends.
  useLayoutEffect(() => {
    if (!open) el.current?.setSelectionRange(idleValue.length, idleValue.length);
  }, [open, idleValue]);

  return (
    <input
      ref={(node) => {
        el.current = node;
        if (typeof inputRef === "function") inputRef(node);
        else if (inputRef) inputRef.current = node;
      }}
      className={"ds-cell-editor" + (open ? "" : " ds-cell-editor--idle")}
      style={style}
      value={editing ? editing.value : idleValue}
      aria-label="일정 입력"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      onChange={(e) => {
        settled.current = false;
        (open ? onEditChange : onType)?.(e.currentTarget.value);
      }}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        const next = afterCompose.current;
        afterCompose.current = null;
        if (next) setTimeout(() => run(next));
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
          if (enterHeld.current) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          enterHeld.current = true;
        }
        if (!editing) return; // navigation: the board handles it
        e.stopPropagation();
        if (e.key === "Enter" || e.key === "Escape") {
          const what = e.key === "Enter" ? "commit" : "cancel";
          if (composing.current) {
            afterCompose.current = what;
          } else {
            e.preventDefault();
            run(what);
          }
        } else if (
          e.key === "Backspace" &&
          editing.value === "" &&
          editing.span > unit &&
          onEditSplit
        ) {
          // 병합된 빈 칸에서 Backspace → 낱개 셀로 분할.
          e.preventDefault();
          settled.current = true;
          onEditSplit();
        }
      }}
      onBlur={() => {
        if (open && !settled.current) run("commit");
      }}
    />
  );
}
