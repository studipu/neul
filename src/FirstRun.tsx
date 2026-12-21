// 첫 사용 안내 — 보드를 가리거나 막지 않는 작은 카드. 안내가 떠 있어도 바로 칠 수 있다.

import { Kbd } from "./ui";
import "./NlInput.css";
import "./FirstRun.css";

interface Props {
  /** start: 아직 일정이 없다 · learned: 방금 첫 일정을 적었다 */
  step: "start" | "learned";
  onRoutine: () => void;
  onSentence: () => void;
  onClose: () => void;
}

export function FirstRun({ step, onRoutine, onSentence, onClose }: Props) {
  return (
    <aside
      className="first-run"
      aria-label="처음 쓰는 방법"
      onMouseDown={(e) => e.preventDefault()} // 보드가 포커스를 잃지 않아 바로 칠 수 있다
    >
      {step === "start" ? (
        <>
          <button className="first-run__x" onClick={onClose} aria-label="안내 닫기">
            ✕
          </button>
          <h2>첫 일정을 적어 보세요</h2>
          <p>
            칸을 고르고 그대로 글자를 친 뒤 <Kbd>Enter</Kbd>를 누르면 됩니다. 여러 칸을 끌어서 고르면
            긴 일정이 됩니다.
          </p>
          <div className="first-run__actions">
            <button className="nl-btn nl-btn--primary" onClick={onRoutine}>
              평소 하루로 시작
            </button>
            <button className="nl-btn" onClick={onSentence}>
              문장으로 적기
            </button>
          </div>
        </>
      ) : (
        <>
          <h2>잘 적혔습니다</h2>
          <p>
            같은 요일, 같은 시간에 두세 번 적으면 다음부터는 칸에 미리 나타나고 <Kbd>Tab</Kbd>으로 채울
            수 있습니다. 그 전에는 채우기의 ‘전주 그대로’를 쓰면 편합니다.
          </p>
          <div className="first-run__actions">
            <button className="nl-btn" onClick={onClose}>
              알겠어요
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
