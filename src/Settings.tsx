import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import "./Settings.css";
import { LlmSettingsSection } from "./LlmSettingsSection";
import { StartupSettingsSection } from "./StartupSettingsSection";
import { CategorySettingsSection } from "./CategorySettingsSection";
import { GcalSettingsSection } from "./GcalSettingsSection";

export type AlignH = "left" | "center" | "right";
export type AlignV = "top" | "center" | "bottom";

const H_OPTS: [AlignH, string][] = [
  ["left", "왼쪽"],
  ["center", "가운데"],
  ["right", "오른쪽"],
];
const V_OPTS: [AlignV, string][] = [
  ["top", "위"],
  ["center", "가운데"],
  ["bottom", "아래"],
];

export type SettingsTab = "look" | "category" | "startup" | "llm" | "gcal";

const TABS: [SettingsTab, string][] = [
  ["look", "일정 모양"],
  ["category", "카테고리"],
  ["startup", "시작"],
  ["llm", "로컬 LLM"],
  ["gcal", "구글 캘린더"],
];

interface SettingsProps {
  /** 처음 보여 줄 항목. */
  initialTab?: SettingsTab;
  alignH: AlignH;
  alignV: AlignV;
  onAlignH: (v: AlignH) => void;
  onAlignV: (v: AlignV) => void;
  onClose: () => void;
  /** 카테고리 이름·색이 바뀌었을 때(보드 색을 다시 불러오도록). */
  onCategoriesChanged?: () => void;
}

/** 설정 모달 — 왼쪽에서 항목을 고르고 오른쪽에서 바꾼다. */
export function Settings({
  initialTab = "look",
  alignH,
  alignV,
  onAlignH,
  onAlignV,
  onClose,
  onCategoriesChanged,
}: SettingsProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const panel = useRef<HTMLDivElement>(null);

  // 열리면 고른 항목에 포커스를 둔다 — 키 입력이 뒤의 보드로 가지 않게.
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const onTabKey = (e: ReactKeyboardEvent) => {
    const i = TABS.findIndex(([id]) => id === tab);
    const next =
      e.key === "ArrowDown"
        ? (i + 1) % TABS.length
        : e.key === "ArrowUp"
        ? (i - 1 + TABS.length) % TABS.length
        : e.key === "Home"
        ? 0
        : e.key === "End"
        ? TABS.length - 1
        : -1;
    if (next < 0) return;
    e.preventDefault();
    setTab(TABS[next][0]);
    document.getElementById(`settings-tab-${TABS[next][0]}`)?.focus();
  };

  // Tab 이 창 안에서 돌게 한다.
  const trapTab = (e: ReactKeyboardEvent) => {
    if (e.key !== "Tab" || !panel.current) return;
    const items = [
      ...panel.current.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]"),
    ].filter(
      (el) => el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[hidden]")
    );
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  };

  const panes: Record<SettingsTab, ReactNode> = {
    look: (
      <section className="settings-section">
        <div className="settings-title">일정 모양</div>
        <p className="llm-help">주간 화면의 일정 칸에서 글자를 놓을 자리입니다.</p>
        <div className="settings-row">
          <span className="settings-cap">가로</span>
          <div className="seg" role="group" aria-label="가로 정렬">
            {H_OPTS.map(([v, l]) => (
              <button
                key={v}
                className={"seg-btn" + (alignH === v ? " on" : "")}
                aria-pressed={alignH === v}
                onClick={() => onAlignH(v)}
              >
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-row">
          <span className="settings-cap">세로</span>
          <div className="seg" role="group" aria-label="세로 정렬">
            {V_OPTS.map(([v, l]) => (
              <button
                key={v}
                className={"seg-btn" + (alignV === v ? " on" : "")}
                aria-pressed={alignV === v}
                onClick={() => onAlignV(v)}
              >
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-row settings-row--top">
          <span className="settings-cap">미리보기</span>
          <div className="settings-preview">
            <div className="ds-event settings-preview-event">
              <span className="ds-event__label">예시 일정</span>
            </div>
          </div>
        </div>
      </section>
    ),
    category: <CategorySettingsSection onChanged={onCategoriesChanged} />,
    startup: <StartupSettingsSection />,
    llm: <LlmSettingsSection onCategoriesChanged={onCategoriesChanged} />,
    gcal: <GcalSettingsSection />,
  };

  return (
    <div className="settings-overlay" onMouseDown={onClose}>
      <div
        ref={panel}
        className="settings-panel settings-panel--split"
        role="dialog"
        aria-modal="true"
        aria-label="설정"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={trapTab}
      >
        <div className="settings-nav">
          <h2>설정</h2>
          <div role="tablist" aria-label="설정 항목" aria-orientation="vertical" onKeyDown={onTabKey}>
            {TABS.map(([id, label]) => (
              <button
                key={id}
                id={`settings-tab-${id}`}
                type="button"
                role="tab"
                className="settings-tab"
                aria-selected={tab === id}
                aria-controls={`settings-pane-${id}`}
                tabIndex={tab === id ? 0 : -1}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-body">
          {/* 항목을 오가도 입력 중인 값과 진행 중인 작업이 남도록 모두 그려 두고 숨긴다. */}
          {TABS.map(([id]) => (
            <div
              key={id}
              id={`settings-pane-${id}`}
              className="settings-pane"
              role="tabpanel"
              aria-labelledby={`settings-tab-${id}`}
              hidden={tab !== id}
            >
              {panes[id]}
            </div>
          ))}
        </div>
        <button className="settings-x settings-x--corner" onClick={onClose} aria-label="닫기">
          ✕
        </button>
      </div>
    </div>
  );
}
