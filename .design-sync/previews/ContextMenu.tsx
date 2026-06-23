import { ContextMenu } from "schedule-ui";

export const WithDelete = () => (
  <ContextMenu
    x={16}
    y={16}
    title="팀 회의 · 90분"
    items={[{ label: "🗑 삭제", tone: "danger", onClick: () => {} }]}
  />
);

export const MultiItem = () => (
  <ContextMenu
    x={16}
    y={16}
    title="헬스"
    items={[
      { label: "편집", onClick: () => {} },
      { label: "복제", onClick: () => {} },
      { label: "🗑 삭제", tone: "danger", onClick: () => {} },
    ]}
  />
);
