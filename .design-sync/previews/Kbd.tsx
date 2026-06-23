import { Kbd } from "schedule-ui";

export const Keys = () => (
  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
    <Kbd>↑↓</Kbd>
    <Kbd>←→</Kbd>
    <Kbd>Tab</Kbd>
    <Kbd>Enter</Kbd>
    <Kbd>Esc</Kbd>
  </div>
);

export const InSentence = () => (
  <div style={{ color: "var(--ds-muted)", fontSize: 12 }}>
    <Kbd>Tab</Kbd> 으로 추천을 수락하고 <Kbd>Esc</Kbd> 로 무시합니다.
  </div>
);
