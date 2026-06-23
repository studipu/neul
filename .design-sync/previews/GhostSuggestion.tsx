import { GhostSuggestion } from "schedule-ui";

const Frame = ({ children }: { children: any }) => (
  <div
    style={{
      position: "relative",
      width: 160,
      height: 72,
      background: "var(--ds-panel-2)",
      borderRadius: 6,
    }}
  >
    {children}
  </div>
);

export const Default = () => (
  <Frame>
    <GhostSuggestion label="팀 회의" confidence={0.82} style={{ top: 8, height: 56 }} />
  </Frame>
);

export const MultipleCandidates = () => (
  <Frame>
    <GhostSuggestion
      label="아침 운동"
      confidence={0.64}
      candCount={3}
      candIdx={1}
      style={{ top: 8, height: 56 }}
    />
  </Frame>
);
