// 설정 > 시작: 로그인할 때 자동 실행(기본 꺼짐).

import { useEffect, useState } from "react";
import * as api from "./lib/api";

export function StartupSettingsSection() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .autostartGet()
      .then(setOn)
      .catch((e) => setErr(String(e)));
  }, []);

  const toggle = async (next: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      setOn(await api.autostartSet(next));
    } catch (e) {
      setErr(`바꾸지 못했습니다: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section settings-section--llm">
      <div className="settings-title">시작</div>
      <label className="llm-toggle">
        <input
          type="checkbox"
          checked={on ?? false}
          disabled={on === null || busy}
          onChange={(e) => toggle(e.currentTarget.checked)}
        />
        로그인할 때 늘 실행
      </label>
      <p className="llm-help">창은 띄우지 않고 메뉴 막대 아이콘으로 시작합니다.</p>
      {err && <div className="llm-msg llm-msg--err">{err}</div>}
    </section>
  );
}
