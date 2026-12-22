// 설정 > 메뉴 막대: 아이콘 옆에 지금·곧 시작할 일정을 보일지(기본 켜짐).

import { useEffect, useState } from "react";
import * as api from "./lib/api";

export function MenubarSettingsSection() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .menubarGet()
      .then(setOn)
      .catch((e) => setErr(String(e)));
  }, []);

  const toggle = async (next: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      setOn(await api.menubarSet(next));
    } catch (e) {
      setErr(`바꾸지 못했습니다: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section">
      <div className="settings-title">메뉴 막대</div>
      <label className="llm-toggle">
        <input
          type="checkbox"
          checked={on ?? false}
          disabled={on === null || busy}
          onChange={(e) => toggle(e.currentTarget.checked)}
        />
        메뉴 막대에 일정 표시
      </label>
      <p className="llm-help">
        지금 일정은 “팀 회의 17:00까지”처럼 보입니다. 지금 일정이 없으면 다음 일정을 “다음 16:00
        팀 회의”처럼, 오늘 일정이 끝났으면 내일 첫 일정을 “내일 09:00 운동”처럼 보여 줍니다.
      </p>
      <p className="llm-help">
        지금 일정 아래의 점은 시간이 지날수록 오른쪽으로 갑니다. 마우스를 올리면 남은 시간이 나옵니다.
      </p>
      <p className="llm-help">화면을 공유하기 전에 끄면 일정 이름이 보이지 않습니다.</p>
      <p className="llm-help">
        맥북 화면에서 안 보이면 노치에 가려진 것입니다. 외장 모니터의 메뉴 막대에서 ⌘를 누른 채 늘
        아이콘을 오른쪽으로 끌어 옮기거나, 안 쓰는 아이콘을 줄여 보세요.
      </p>
      {err && <div className="llm-msg llm-msg--err">{err}</div>}
    </section>
  );
}
