import { useEffect } from "react";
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

interface SettingsProps {
  alignH: AlignH;
  alignV: AlignV;
  onAlignH: (v: AlignH) => void;
  onAlignV: (v: AlignV) => void;
  onClose: () => void;
  /** 카테고리 이름·색이 바뀌었을 때(보드 색을 다시 불러오도록). */
  onCategoriesChanged?: () => void;
}

/** 설정 모달 — 일정 셀 텍스트 정렬, 카테고리, 시작(자동 실행), 로컬 LLM(선택). */
export function Settings({
  alignH,
  alignV,
  onAlignH,
  onAlignV,
  onClose,
  onCategoriesChanged,
}: SettingsProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="settings-overlay" onMouseDown={onClose}>
      <div
        className="settings-panel"
        role="dialog"
        aria-label="설정"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="settings-head">
          <h2>설정</h2>
          <button className="settings-x" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </div>

        <section className="settings-section">
          <div className="settings-title">일정 텍스트 정렬</div>

          <div className="settings-row">
            <span className="settings-cap">가로</span>
            <div className="seg">
              {H_OPTS.map(([v, l]) => (
                <button
                  key={v}
                  className={"seg-btn" + (alignH === v ? " on" : "")}
                  onClick={() => onAlignH(v)}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-cap">세로</span>
            <div className="seg">
              {V_OPTS.map(([v, l]) => (
                <button
                  key={v}
                  className={"seg-btn" + (alignV === v ? " on" : "")}
                  onClick={() => onAlignV(v)}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>
        </section>

        <div className="settings-preview-label">미리보기</div>
        <div className="settings-preview">
          <div className="ds-event settings-preview-event">
            <span className="ds-event__label">예시 일정</span>
          </div>
        </div>

        <CategorySettingsSection onChanged={onCategoriesChanged} />

        <StartupSettingsSection />

        <LlmSettingsSection onCategoriesChanged={onCategoriesChanged} />

        <GcalSettingsSection />
      </div>
    </div>
  );
}
