// 설정 > Claude 연결(MCP, 선택, 기본 꺼짐): Claude 가 일정을 추가·조회하게 할지.

import { useEffect, useState } from "react";
import * as api from "./lib/api";
import type { McpAccess } from "./types";
import "./NlInput.css";

/** 터미널에 붙여 넣을 때 빈칸·따옴표가 든 경로도 한 인자로 읽히게 한다. */
function shellArg(s: string): string {
  return /^[\w/.\-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

function CopyRow({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState<"ok" | "fail" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone("ok");
    } catch {
      setDone("fail");
    }
  };
  return (
    <>
      <pre className="mcp-code">{text}</pre>
      <div className="settings-row">
        <span className="llm-help" role="status">
          {done === "ok" && "복사했습니다"}
          {done === "fail" && "복사하지 못했습니다. 위 글을 끌어서 복사해 주세요."}
        </span>
        <button type="button" className="llm-check" onClick={copy}>
          {label}
        </button>
      </div>
    </>
  );
}

export function McpSettingsSection() {
  const [access, setAccess] = useState<McpAccess | null>(null);
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .mcpGet()
      .then((s) => {
        setAccess(s.access);
        setCommand(s.command);
      })
      .catch((e) => setErr(String(e)));
  }, []);

  const change = async (next: McpAccess) => {
    setBusy(true);
    setErr(null);
    try {
      setAccess(await api.mcpSet(next));
    } catch (e) {
      setErr(`바꾸지 못했습니다: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const on = access === "add" || access === "read";
  const desktop = JSON.stringify({ mcpServers: { neul: { command, args: ["--mcp"] } } }, null, 2);

  return (
    <section className="settings-section">
      <div className="settings-title">Claude 연결 (선택)</div>
      <p className="llm-help">
        이 맥의 Claude Code나 Claude 데스크톱 앱에 “내일 3시에 치과 30분 넣어 줘”처럼 말해 일정을
        추가합니다. “내일 메모에 우유 사기 적어 줘”처럼 하루 메모에도 덧붙입니다. 늘이 켜져 있을 때만
        되고, 수정과 삭제는 할 수 없습니다.
      </p>
      <label className="llm-toggle">
        <input
          type="checkbox"
          checked={on}
          disabled={access === null || busy}
          onChange={(e) => change(e.currentTarget.checked ? "add" : "off")}
        />
        Claude가 일정과 메모를 추가하도록 허용
      </label>
      <label className="llm-toggle">
        <input
          type="checkbox"
          checked={access === "read"}
          disabled={!on || busy}
          onChange={(e) => change(e.currentTarget.checked ? "read" : "add")}
        />
        일정 조회와 빈 시간 찾기도 허용
      </label>
      <p className="llm-help">
        조회를 허용하면 Claude가 읽은 <b>일정 이름과 시각이 Anthropic으로 전송</b>됩니다. 허용하지
        않아도 새 일정이 겹치면 겹친 일정의 시각은 전송됩니다. 이미 적힌 하루 메모는
        보내지 않습니다.
      </p>
      {err && <div className="llm-msg llm-msg--err">{err}</div>}

      {on && command && (
        <>
          <div className="settings-cap">처음 한 번만 등록</div>
          <p className="llm-help">Claude Code: 터미널에 붙여 넣고 실행합니다.</p>
          <CopyRow text={`claude mcp add --scope user neul -- ${shellArg(command)} --mcp`} label="명령 복사" />
          <p className="llm-help">
            Claude 데스크톱 앱: 설정 → 개발자 → 구성 편집에서 여는 파일에 넣고 앱을 다시 켭니다. 이미{" "}
            <code>mcpServers</code>가 있으면 그 안에 <code>neul</code> 부분만 더합니다.
          </p>
          <CopyRow text={desktop} label="설정 복사" />
        </>
      )}
    </section>
  );
}
