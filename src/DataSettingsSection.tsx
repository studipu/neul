// 설정 > 데이터: 내보내기, 지금 백업, 백업에서 되돌리기.

import { useEffect, useState } from "react";
import * as api from "./lib/api";
import { BACKUP_KIND, fmtSize, fmtTime } from "./lib/backup";
import type { BackupInfo } from "./types";
import "./NlInput.css";
import "./DataSettingsSection.css";

const SHORT = 5;

export function DataSettingsSection() {
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ at: "export" | "backup"; ok: boolean; text: string } | null>(null);

  const load = () => api.listBackups().then(setBackups);
  useEffect(() => {
    load().catch((e) => setMsg({ at: "backup", ok: false, text: String(e) }));
  }, []);

  const run = async (at: "export" | "backup", what: string, job: () => Promise<string>) => {
    setBusy(what);
    setMsg(null);
    try {
      setMsg({ at, ok: true, text: await job() });
    } catch (e) {
      setMsg({ at, ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const exportAs = (format: "csv" | "ics") =>
    run("export", format, async () => {
      const r = await api.exportEvents(format);
      return `다운로드 폴더에 ‘${r.name}’을 만들었습니다(일정 ${r.count}개).`;
    });
  const open = (at: "export" | "backup", which: "downloads" | "backups") =>
    api.openFolder(which).catch((e) => setMsg({ at, ok: false, text: String(e) }));

  const note = (at: "export" | "backup") =>
    msg?.at === at && (
      <div className={`llm-msg llm-msg--${msg.ok ? "ok" : "err"}`} role={msg.ok ? "status" : "alert"}>
        {msg.text}
      </div>
    );
  const shown = all ? backups : backups?.slice(0, SHORT);

  return (
    <>
      <section className="settings-section">
        <div className="settings-title">내보내기</div>
        <p className="llm-help">모든 일정을 다운로드 폴더에 파일로 만듭니다. 메모는 들어가지 않습니다.</p>
        <div className="data-actions">
          <button className="nl-btn" disabled={!!busy} onClick={() => exportAs("csv")}>
            엑셀용(CSV)
          </button>
          <button className="nl-btn" disabled={!!busy} onClick={() => exportAs("ics")}>
            다른 캘린더 앱용(ICS)
          </button>
          {msg?.at === "export" && msg.ok && (
            <button className="data-link" onClick={() => open("export", "downloads")}>
              폴더 열기
            </button>
          )}
        </div>
        {note("export")}
      </section>

      <section className="settings-section data-backup">
        <div className="settings-title">백업</div>
        <p className="llm-help">
          하루에 한 번 자동으로 백업합니다. 일정과 메모, 카테고리가 모두 들어갑니다. 이 컴퓨터 안에만
          있으니, 중요한 백업은 폴더를 열어 다른 곳에도 복사해 두세요.
        </p>
        <div className="data-actions">
          <button
            className="nl-btn"
            disabled={!!busy}
            onClick={() =>
              run("backup", "backup", async () => {
                await api.backupNow();
                await load();
                return "지금 상태를 백업했습니다.";
              })
            }
          >
            {busy === "backup" ? "백업하는 중…" : "지금 백업"}
          </button>
          <button className="data-link" onClick={() => open("backup", "backups")}>
            백업 폴더 열기
          </button>
        </div>
        {note("backup")}

        {backups?.length === 0 && <p className="llm-help">아직 백업이 없습니다.</p>}
        {!!shown?.length && (
          <ul className="data-list" aria-label="백업 목록">
            {shown.map((b) => (
              <li key={b.name}>
                <div className="data-row">
                  <span className="data-time">{fmtTime(b.modified)}</span>
                  <span className="data-kind">{BACKUP_KIND[b.kind]}</span>
                  <span className="data-kind">{fmtSize(b.size)}</span>
                  <button
                    className="data-link"
                    disabled={!!busy}
                    aria-expanded={picked === b.name}
                    aria-label={`${fmtTime(b.modified)} 백업으로 되돌리기`}
                    onClick={() => setPicked(picked === b.name ? null : b.name)}
                  >
                    되돌리기
                  </button>
                </div>
                {picked === b.name && (
                  <div className="data-confirm">
                    <p>
                      일정과 메모를 이때로 되돌리고 앱을 다시 시작합니다. 그 뒤에 적은 내용은 사라지지만,
                      지금 상태를 먼저 백업하므로 다시 돌아올 수 있습니다.
                    </p>
                    <div className="data-actions">
                      <button
                        className="nl-btn nl-btn--primary"
                        disabled={!!busy}
                        onClick={() =>
                          // 성공하면 앱이 다시 시작된다
                          run("backup", "restore", async () => {
                            await api.restoreBackup(b.name);
                            return "되돌렸습니다. 앱을 다시 시작합니다.";
                          })
                        }
                      >
                        {busy === "restore" ? "되돌리는 중…" : "되돌리고 다시 시작"}
                      </button>
                      <button className="nl-btn" disabled={!!busy} onClick={() => setPicked(null)}>
                        취소
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {!all && (backups?.length ?? 0) > SHORT && (
          <button className="data-link data-more" onClick={() => setAll(true)}>
            {backups!.length - SHORT}개 더 보기
          </button>
        )}
      </section>
    </>
  );
}
