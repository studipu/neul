import { useState } from "react";
import { flushSync } from "react-dom";

/** 고칠 수 있는 글자. 다 치고 나서(Enter·포커스 이동) 반영하고, Esc 는 되돌린다. */
export function EditField({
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
