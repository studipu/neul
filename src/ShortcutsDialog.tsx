// 단축키 전체 목록. 아래 막대에는 지금 쓸 수 있는 키만 보이고, 나머지는 여기 모은다.

import { useEffect, useRef } from "react";
import "./Settings.css";
import "./ShortcutsDialog.css";
import { ALT, combo, CTRL, MOD, SHIFT } from "./lib/keys";
import { Kbd } from "./ui";

const GROUPS: { title: string; rows: [string[], string][] }[] = [
  {
    title: "이동과 선택",
    rows: [
      [["↑", "↓"], "시간 이동"],
      [["←", "→"], "요일 이동 (끝에서는 옆 주로)"],
      [["Tab"], "다음 빈 칸 (추천이 보이면 추천대로 채우기)"],
      [[combo(MOD, "←→")], "이전 주, 다음 주"],
      [["끌기", combo(SHIFT, "↑↓")], "여러 칸 선택"],
      [["Esc"], "선택 해제"],
    ],
  },
  {
    title: "추천이 보일 때",
    rows: [
      [["Tab"], "추천대로 채우기"],
      [["←", "→"], "다른 추천 보기"],
      [["Esc"], "추천 닫기"],
    ],
  },
  {
    title: "쓰기와 고치기",
    rows: [
      [["글자 입력"], "바로 쓰기 (여러 칸이면 하나로 묶기)"],
      [["Enter"], "편집"],
      [["Del"], "삭제"],
      [["빈 편집칸에서 ⌫"], "묶은 칸 나누기"],
      [["우클릭"], "카테고리, 색, 중요 표시"],
      [[combo(MOD, "Enter")], "그날 메모 열고 닫기"],
    ],
  },
  {
    title: "옮기기와 길이",
    rows: [
      [["일정 끌기"], "이동"],
      [[combo(MOD, "끌기")], "복사"],
      [["위·아래 가장자리 끌기"], "길이 조절"],
      [[combo(ALT, "↑↓")], "끝 시각 조절"],
      [[combo(ALT, SHIFT, "↑↓")], "시작 시각 조절"],
    ],
  },
  {
    title: "편집 기록",
    rows: [
      [[combo(MOD, "C"), combo(MOD, "X"), combo(MOD, "V")], "복사, 잘라내기, 붙여넣기"],
      [[combo(MOD, "Z")], "되돌리기"],
      [[combo(MOD, SHIFT, "Z")], "다시 실행"],
      [[combo(MOD, "/")], "이 목록 열기"],
    ],
  },
  {
    title: "위젯 (어느 앱에서든)",
    rows: [
      [[combo(CTRL, ALT, "N")], "위젯 열고 빠른 추가 (위젯이 앞에 있으면 닫기)"],
      [["Enter"], "읽은 결과 보기, 한 번 더 누르면 저장"],
      [["Esc"], "취소"],
    ],
  },
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => panel.current?.focus(), []);

  return (
    <div className="settings-overlay" onMouseDown={onClose}>
      <div
        ref={panel}
        className="settings-panel keys-panel"
        role="dialog"
        aria-modal="true"
        aria-label="단축키"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          } else if (e.key === "Tab") {
            // 안에서 포커스를 받는 것은 닫기 버튼뿐이라 밖으로 나가지 않게만 한다.
            e.preventDefault();
            panel.current?.querySelector("button")?.focus();
          }
        }}
      >
        <div className="settings-head">
          <h2>단축키</h2>
          <button className="settings-x" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </div>
        <div className="keys-groups">
          {GROUPS.map((g) => (
            <section key={g.title} className="keys-group">
              <h3>{g.title}</h3>
              <dl>
                {g.rows.map(([keys, what]) => (
                  <div key={what} className="keys-row">
                    <dt>
                      {keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
