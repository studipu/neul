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
        진행 중인 일정은 끝나는 시각과 함께, 다음 일정은 시작 30분 전부터 보입니다. 화면을 공유할 때
        일정 이름을 숨기려면 끄세요.
      </p>
      {err && <div className="llm-msg llm-msg--err">{err}</div>}
    </section>
  );
}
