import { Button } from "schedule-ui";

export const Default = () => <Button>이전 주</Button>;

export const Accent = () => <Button variant="accent">하루 템플릿 적용</Button>;

export const Disabled = () => <Button disabled>비활성</Button>;

export const Group = () => (
  <div style={{ display: "flex", gap: 8 }}>
    <Button>새벽 펼치기</Button>
    <Button variant="accent">하루 템플릿 적용</Button>
  </div>
);
