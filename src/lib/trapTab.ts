import type { KeyboardEvent } from "react";

/** 창 안에서만 Tab 이 돌게 한다. 창(root)의 onKeyDown 에서 부른다. */
export function trapTab(e: KeyboardEvent, root: HTMLElement | null) {
  if (e.key !== "Tab" || !root) return;
  const items = [
    ...root.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], summary"),
  ].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(":disabled") &&
      !el.closest("[hidden]") &&
      // 접힌 <details> 안의 것은 건너뛴다(제목은 포함).
      (el.tagName === "SUMMARY" || !el.closest("details:not([open])"))
  );
  const first = items[0];
  const last = items[items.length - 1];
  const at = document.activeElement;
  if (e.shiftKey && (at === first || at === root)) {
    e.preventDefault();
    last?.focus();
  } else if (!e.shiftKey && at === last) {
    e.preventDefault();
    first?.focus();
  }
}
