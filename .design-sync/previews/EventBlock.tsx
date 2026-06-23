import { EventBlock } from "schedule-ui";

const Frame = ({ children }: { children: any }) => (
  <div
    style={{
      position: "relative",
      width: 160,
      height: 120,
      background: "var(--ds-panel-2)",
      borderRadius: 6,
    }}
  >
    {children}
  </div>
);

export const Default = () => (
  <Frame>
    <EventBlock label="팀 회의" style={{ top: 8, height: 56 }} />
  </Frame>
);

export const Colored = () => (
  <Frame>
    <EventBlock label="아침 운동" color="#7cf5b0" style={{ top: 8, height: 40 }} />
    <EventBlock
      label="집중 업무"
      color="#f5d97c"
      style={{ top: 56, height: 56 }}
    />
  </Frame>
);
