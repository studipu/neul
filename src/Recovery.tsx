// DB를 열 수 없을 때 앱 대신 뜨는 복구 화면.
// 데이터는 지우지 않는다: 복원은 지금 파일을 옆으로 옮겨 두고 백업을 복사한다.

import { useEffect, useState } from "react";
import { Button } from "./ui";
import * as api from "./lib/api";
import type { BackupInfo, OpenError, StartupStatus } from "./types";
import "./Recovery.css";

function describe(err: OpenError): { title: string; body: string } {
  switch (err.kind) {
    case "too_new":
      return {
        title: "더 새로운 버전에서 쓰던 데이터입니다",
        body: `이 데이터는 새 버전의 앱이 만든 형식(v${err.found})이라 지금 앱(v${err.supported}까지 지원)으로는 열 수 없습니다. 데이터는 그대로 두었습니다. 최신 버전을 설치한 뒤 다시 실행하세요.`,
      };
    case "corrupt":
      return {
        title: "일정 데이터 파일이 손상됐습니다",
        body: "파일을 읽을 수 없습니다. 아래 백업 중 하나로 되돌릴 수 있습니다. 지금 파일은 지우지 않고 옆에 보관합니다.",
      };
    case "failed":
      return {
        title: "일정 데이터를 열지 못했습니다",
        body: "디스크 공간이나 폴더 권한 문제일 수 있습니다. 원인을 해결한 뒤 다시 시도하거나, 백업으로 되돌릴 수 있습니다.",
      };
  }
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function Recovery({ status }: { status: StartupStatus }) {
  const err = status.error!;
  const { title, body } = describe(err);
  const canRestore = err.kind !== "too_new";
  const detail = err.kind === "too_new" ? null : err.detail;

  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme =
      (localStorage.getItem("theme") as "dark" | "light") || "dark";
    if (!canRestore) return;
    api
      .listBackups()
      .then((list) => {
        setBackups(list);
        if (list.length > 0) setPicked(list[0].name);
      })
      .catch((e) => setMessage(String(e)));
  }, [canRestore]);

  const restore = async () => {
    if (!picked) return;
    setBusy(true);
    setMessage(null);
    try {
      await api.restoreBackup(picked); // 성공하면 앱이 다시 시작된다
    } catch (e) {
      setMessage(`복원하지 못했습니다: ${e}`);
      setBusy(false);
      setConfirming(false);
    }
  };

  const folder = (which: "data" | "backups" | "logs") =>
    api.openFolder(which).catch((e) => setMessage(String(e)));

  return (
    <main className="rc">
      <section className="rc-card" role="alert">
        <h1 className="rc-title">{title}</h1>
        <p className="rc-body">{body}</p>
        {detail && <pre className="rc-detail">{detail}</pre>}
        <p className="rc-path">
          데이터 파일: <code>{status.db_path}</code>
        </p>

        {canRestore && (
          <>
            <h2 className="rc-sub">백업에서 복원</h2>
            {backups === null ? (
              <p className="rc-muted">백업을 찾는 중…</p>
            ) : backups.length === 0 ? (
              <p className="rc-muted">
                백업이 없습니다. 백업은 매일 처음 실행할 때와 데이터 형식이 바뀔 때 만들어집니다.
              </p>
            ) : (
              <ul className="rc-list" role="radiogroup" aria-label="백업 목록">
                {backups.map((b) => (
                  <li key={b.name}>
                    <label className={`rc-item ${picked === b.name ? "is-picked" : ""}`}>
                      <input
                        type="radio"
                        name="backup"
                        checked={picked === b.name}
                        onChange={() => {
                          setPicked(b.name);
                          setConfirming(false);
                        }}
                        disabled={busy}
                      />
                      <span className="rc-item-time">{fmtTime(b.modified)}</span>
                      <span className="rc-item-kind">
                        {b.kind === "daily" ? "자동 백업" : "업데이트 전 백업"}
                      </span>
                      <span className="rc-item-size">{fmtSize(b.size)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}

            {picked && !confirming && (
              <Button variant="accent" onClick={() => setConfirming(true)} disabled={busy}>
                이 백업으로 복원…
              </Button>
            )}
            {picked && confirming && (
              <div className="rc-confirm">
                <p>
                  <strong>{fmtTime(backups!.find((b) => b.name === picked)!.modified)}</strong>{" "}
                  시점으로 되돌립니다. 그 이후에 입력한 일정은 이 백업에 없습니다. 지금 파일은{" "}
                  <code>schedule.broken-…db</code> 이름으로 같은 폴더에 남겨 둡니다.
                </p>
                <div className="rc-row">
                  <Button variant="accent" onClick={restore} disabled={busy}>
                    {busy ? "복원 중…" : "복원하고 다시 시작"}
                  </Button>
                  <Button onClick={() => setConfirming(false)} disabled={busy}>
                    취소
                  </Button>
                </div>
              </div>
            )}
          </>
        )}

        {message && <p className="rc-error">{message}</p>}

        <div className="rc-row rc-footer">
          <Button onClick={() => api.restartApp()}>다시 시도</Button>
          <Button onClick={() => folder("data")}>데이터 폴더 열기</Button>
          <Button onClick={() => folder("logs")}>로그 폴더 열기</Button>
        </div>
      </section>
    </main>
  );
}

/** 복구 모드에서 위젯 창에 뜨는 짧은 안내. */
export function WidgetUnavailable() {
  return (
    <div className="widget rc-widget">
      <p>일정 데이터를 열 수 없습니다.</p>
      <p className="rc-muted">메인 창에서 복구하세요.</p>
    </div>
  );
}
