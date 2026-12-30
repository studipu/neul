import { useEffect, useState } from "react";
import * as api from "./lib/api";
import type { GcalStatus } from "./types";
import "./NlInput.css";

const LOGIN_WAIT = "브라우저에서 구글 로그인을 마쳐 주세요(최대 5분)…";

function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 설정 모달 안의 "구글 캘린더 연동" 섹션 (선택, 기본 꺼짐).
   늘 → 구글 계정의 "늘" 캘린더로 한 방향으로 보낸다. 비밀 값은 키체인에 저장되고
   화면으로 다시 돌아오지 않는다. */
export function GcalSettingsSection() {
  const [st, setSt] = useState<GcalStatus | null>(null);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState<"save" | "connect" | "sync" | "disconnect" | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const apply = (s: GcalStatus) => {
    setSt(s);
    setClientId(s.client_id);
    setFrom(s.sync_from);
  };

  useEffect(() => {
    api.gcalStatus().then(apply).catch((e) => setErr(String(e)));
  }, []);

  // 연결돼 있으면 열려 있는 동안 상태를 가끔 새로 읽는다(뒤에서 동기화가 돈다).
  useEffect(() => {
    if (!st?.connected) return;
    const t = setInterval(() => {
      api.gcalStatus().then(setSt).catch(() => {});
    }, 3000);
    return () => clearInterval(t);
  }, [st?.connected]);

  const run = async (kind: NonNullable<typeof busy>, f: () => Promise<GcalStatus>) => {
    setBusy(kind);
    setErr(null);
    try {
      const s = await f();
      if (kind === "save") apply(s);
      else setSt(s);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run("save", async () => {
      const s = await api.gcalSaveSettings(clientId.trim(), secret.trim() || null, from);
      setSecret("");
      return s;
    });

  if (!st) return err ? <div className="llm-msg llm-msg--err">{err}</div> : null;

  const dirty = clientId.trim() !== st.client_id || from !== st.sync_from || secret.trim() !== "";
  const ready = st.client_id !== "" && st.has_secret && !dirty;

  return (
    <section className="settings-section">
      <div className="settings-title">구글 캘린더 연동 (선택)</div>
      <p className="llm-help">
        늘의 일정을 구글 계정의 <b>"늘"</b> 캘린더로 보내 휴대폰에서도 볼 수 있게 합니다(한 방향,
        구글에서 고친 내용은 가져오지 않음). 켜면 <b>일정 제목과 시각이 구글로 전송</b>됩니다. 늘이
        만든 캘린더만 다루고 다른 캘린더는 읽지 않습니다. 설정 방법은 GitHub 저장소의 <code>docs/구글-캘린더-연동.md</code>에 있습니다.
      </p>

      <div className="settings-row">
        <span className="settings-cap">클라이언트 ID</span>
        <input
          className="llm-input"
          value={clientId}
          spellCheck={false}
          placeholder="….apps.googleusercontent.com"
          onChange={(e) => setClientId(e.currentTarget.value)}
        />
      </div>
      <div className="settings-row">
        <span className="settings-cap">보안 비밀</span>
        <input
          className="llm-input"
          type="password"
          value={secret}
          spellCheck={false}
          autoComplete="off"
          placeholder={st.has_secret ? "키체인에 저장됨 (바꿀 때만 입력)" : "GOCSPX-…"}
          onChange={(e) => setSecret(e.currentTarget.value)}
        />
      </div>
      <div className="settings-row">
        <span className="settings-cap">보낼 범위</span>
        <input
          className="llm-input llm-input--date"
          type="date"
          value={from}
          onChange={(e) => setFrom(e.currentTarget.value)}
        />
        <span className="llm-unit">부터의 일정</span>
        <button className="llm-check" onClick={save} disabled={busy !== null || !dirty}>
          {busy === "save" ? "저장 중…" : "저장"}
        </button>
      </div>

      <div className="settings-row">
        {st.connected ? (
          <>
            <span className="llm-help">
              {busy === "connect"
                ? LOGIN_WAIT
                : st.needs_reconnect
                  ? `구글 로그인 만료됨${st.pending > 0 ? ` · 보낼 변경 ${st.pending}건` : ""}`
                  : st.syncing || busy === "sync"
                    ? "보내는 중…"
                    : st.pending > 0
                      ? `보낼 변경 ${st.pending}건`
                      : "모두 반영됨"}
              {st.last_sync_at && ` · 마지막 동기화 ${fmtTime(st.last_sync_at)}`}
            </span>
            {st.needs_reconnect ? (
              // 해제하지 않고 다시 로그인한다 — 구글의 "늘" 캘린더와 보낸 기록을 이어서 쓴다.
              <button
                className="llm-check"
                onClick={() => run("connect", api.gcalConnect)}
                disabled={busy !== null || !ready}
              >
                다시 연결
              </button>
            ) : (
              <button
                className="llm-check"
                onClick={() => run("sync", api.gcalSyncNow)}
                disabled={busy !== null}
              >
                지금 동기화
              </button>
            )}
            <button
              className="llm-check cz-apply"
              onClick={() => run("disconnect", api.gcalDisconnect)}
              disabled={busy !== null}
            >
              연결 해제
            </button>
          </>
        ) : (
          <>
            <span className="llm-help">
              {busy === "connect"
                ? LOGIN_WAIT
                : ready
                  ? "연결되지 않음"
                  : "클라이언트 ID와 보안 비밀을 저장하면 연결할 수 있습니다."}
            </span>
            <button
              className="llm-check"
              onClick={() => run("connect", api.gcalConnect)}
              disabled={busy !== null || !ready}
            >
              구글 계정 연결
            </button>
          </>
        )}
      </div>

      {(err || st.last_error) && <div className="llm-msg llm-msg--err">{err ?? st.last_error}</div>}
    </section>
  );
}
