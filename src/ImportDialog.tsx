// ICS 가져오기 — 기간과 일정을 고르고, 확인한 것만 한 번에 저장한다.

import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "./lib/api";
import { planFill } from "./lib/fill";
import { icsItems, icsSpan, parseIcs, type IcsFile, type IcsItem } from "./lib/ics";
import { addDays, blockToTime, fromISO, toISO, WEEKDAY_LABELS, weekdayIndex } from "./lib/time";
import { trapTab } from "./lib/trapTab";
import type { EventDto } from "./types";
import "./Settings.css";
import "./NlInput.css";
import "./FillDialog.css";
import "./DataSettingsSection.css";
import "./ImportDialog.css";

const MAX = 5000;

export interface ImportFile {
  name: string;
  text: string;
}

interface Props {
  file: ImportFile;
  onClose: () => void;
  /** 저장하거나 취소한 뒤: 보드를 다시 읽는다. `date` 가 있으면 그 주로 간다. */
  onChanged: (date?: string) => void;
}

const same = (a: IcsItem, b: EventDto) =>
  a.date === b.date && a.start_block === b.start_block && a.span === b.span && a.label === b.label;

const when = (i: IcsItem) => {
  const d = fromISO(i.date);
  return `${d.getMonth() + 1}월 ${d.getDate()}일(${WEEKDAY_LABELS[weekdayIndex(d)]}) ${blockToTime(i.start_block)}`;
};

export function ImportDialog({ file, onClose, onChanged }: Props) {
  const parsed = useMemo<{ ics: IcsFile } | { error: string }>(() => {
    try {
      return { ics: parseIcs(file.text) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [file]);
  const ics = "ics" in parsed ? parsed.ics : null;
  const whole = useMemo(() => (ics ? icsSpan(ics) : null), [ics]);

  const today = toISO(new Date());
  const ahead = toISO(addDays(new Date(), 90));
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(ahead);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [existing, setExisting] = useState<EventDto[] | null>(null);
  const [google, setGoogle] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ ids: string[]; first: string } | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  const valid = !!from && !!to && from <= to;
  useEffect(() => {
    panel.current?.focus();
    api
      .gcalStatus()
      .then((s) => setGoogle(s.connected))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!valid) return;
    let live = true;
    setExisting(null);
    // 자정을 넘는 일정의 뒷부분은 다음 날에 들어간다.
    api
      .getRange(from, toISO(addDays(fromISO(to), 1)))
      .then((e) => live && setExisting(e))
      .catch((e) => live && setErr(String(e)));
    return () => {
      live = false;
    };
  }, [from, to, valid]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const found = useMemo(() => (ics && valid ? icsItems(ics, from, to) : null), [ics, from, to, valid]);
  const tooMany = (found?.items.length ?? 0) > MAX;
  const { groups, plan, already } = useMemo(() => {
    const items = found && existing && !tooMany ? found.items : [];
    const byDate = new Map<string, EventDto[]>();
    for (const e of existing ?? []) byDate.set(e.date, [...(byDate.get(e.date) ?? []), e]);
    const fresh = items.filter((i) => !byDate.get(i.date)?.some((e) => same(i, e)));
    const groups = new Map<string, IcsItem[]>();
    for (const i of fresh) {
      const g = groups.get(i.label);
      if (g) g.push(i);
      else groups.set(i.label, [i]);
    }
    for (const g of groups.values()) {
      g.sort((a, b) => a.date.localeCompare(b.date) || a.start_block - b.start_block);
    }
    const plan = planFill(
      fresh.filter((i) => !off.has(i.label)).map((i) => ({ ...i, origin: "" })),
      existing ?? []
    );
    return {
      groups: [...groups].sort(([, a], [, b]) => a[0].date.localeCompare(b[0].date) || a[0].start_block - b[0].start_block),
      plan,
      already: items.length - fresh.length,
    };
  }, [found, existing, off, tooMany]);
  const take = plan.filter((p) => !p.conflict);
  const clash = plan.filter((p) => p.conflict);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const ids = await api.importEvents(
        take.map(({ date, start_block, span, label }) => ({ date, start_block, span, label }))
      );
      setSaved({ ids, first: take[0].date });
      onChanged(take[0].date);
    } catch (e) {
      setErr(`가져오지 못했습니다(저장된 것 없음): ${e}`);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.cancelImport(saved!.ids);
      setSaved(null);
      onChanged();
      setExisting(await api.getRange(from, toISO(addDays(fromISO(to), 1))));
    } catch (e) {
      setErr(`취소하지 못했습니다: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const allOn = groups.every(([l]) => !off.has(l));
  const left = [
    already && `이미 있는 일정 ${already}개`,
    found?.allDay && `하루 종일 일정 ${found.allDay}개`,
    found?.long && `24시간이 넘는 일정 ${found.long}개`,
  ].filter(Boolean);
  const showAll = () => {
    setFrom(whole!.first);
    setTo(whole!.last && whole!.last < today ? whole!.last : [whole!.last ?? ahead, ahead].sort()[1]);
  };

  return (
    <div className="settings-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div
        ref={panel}
        className="settings-panel fill-panel"
        role="dialog"
        aria-modal="true"
        aria-label="캘린더 가져오기"
        tabIndex={-1}
        onKeyDown={(e) => trapTab(e, panel.current)}
      >
        <div className="settings-head">
          <h2 className="import-head">
            캘린더 가져오기 <span className="fill-when">{file.name}</span>
          </h2>
          <button className="settings-x" onClick={onClose} aria-label="닫기" disabled={busy}>
            ✕
          </button>
        </div>

        {"error" in parsed || !whole ? (
          <div className="llm-msg llm-msg--err" role="alert">
            {"error" in parsed ? parsed.error : "이 파일에는 일정이 없습니다"}
          </div>
        ) : saved ? (
          <>
            <div className="llm-msg llm-msg--ok" role="status">
              일정 {saved.ids.length}개를 가져왔습니다.
            </div>
            <p className="fill-muted">
              나중에 되돌리려면 설정 → 데이터의 백업 목록에서 ‘가져오기 직전’을 고르세요.
              그 뒤에 적은 내용도 함께 되돌아갑니다.
            </p>
            {err && <div className="llm-msg llm-msg--err" role="alert">{err}</div>}
            <div className="nl-actions import-end">
              <button className="nl-btn" onClick={cancel} disabled={busy}>
                {busy ? "취소하는 중…" : "가져오기 취소"}
              </button>
              <button className="nl-btn nl-btn--primary" onClick={onClose} disabled={busy}>
                확인
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="fill-opts import-range">
              <input
                className="llm-input llm-input--date"
                type="date"
                aria-label="첫 날"
                value={from}
                disabled={busy}
                onChange={(e) => setFrom(e.currentTarget.value)}
              />
              –
              <input
                className="llm-input llm-input--date"
                type="date"
                aria-label="마지막 날"
                value={to}
                disabled={busy}
                onChange={(e) => setTo(e.currentTarget.value)}
              />
              <button className="data-link" onClick={showAll} disabled={busy}>
                파일 전체 기간
              </button>
            </div>

            {!valid ? (
              <p className="fill-muted">마지막 날이 첫 날보다 뒤여야 합니다.</p>
            ) : tooMany ? (
              <p className="fill-muted">
                일정이 {found!.items.length}개입니다. 한 번에 {MAX}개까지 가져올 수 있으니 기간을 줄여 주세요.
              </p>
            ) : !existing ? (
              <p className="fill-muted">일정을 확인하는 중…</p>
            ) : groups.length === 0 ? (
              <p className="fill-muted">
                {already ? "이 기간의 일정은 이미 모두 있습니다." : "이 기간에는 가져올 일정이 없습니다."}
              </p>
            ) : (
              <div className="fill-list">
                <button
                  className="fill-all"
                  disabled={busy}
                  onClick={() => setOff(allOn ? new Set(groups.map(([l]) => l)) : new Set())}
                >
                  {allOn ? "모두 해제" : "모두 선택"}
                </button>
                <ul>
                  {groups.map(([label, items]) => (
                    <li key={label}>
                      <label className="fill-item">
                        <input
                          type="checkbox"
                          checked={!off.has(label)}
                          disabled={busy}
                          onChange={() => {
                            const next = new Set(off);
                            if (!next.delete(label)) next.add(label);
                            setOff(next);
                          }}
                        />
                        <span className="import-label">{label}</span>
                        <span className="fill-origin">
                          {when(items[0])}
                          {items.length > 1 && `부터 ${items.length}번`}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {clash.length > 0 && (
              <details className="fill-skip">
                <summary>겹쳐서 건너뛰는 일정 {clash.length}개</summary>
                <ul className="import-clash">
                  {clash.slice(0, 50).map((c) => (
                    <li key={c.key}>
                      {when(c)} {c.label} · {c.conflict}
                    </li>
                  ))}
                  {clash.length > 50 && <li>그 밖에 {clash.length - 50}개</li>}
                </ul>
              </details>
            )}
            {left.length > 0 && <p className="llm-help import-note">가져오지 않음: {left.join(", ")}</p>}
            {ics!.unknownRules.length > 0 && (
              <p className="llm-help import-note">
                반복 방식을 알 수 없어 첫 번만 가져옴: {ics!.unknownRules.slice(0, 3).join(", ")}
                {ics!.unknownRules.length > 3 && ` 외 ${ics!.unknownRules.length - 3}개`}
              </p>
            )}
            {ics!.unknownZones.length > 0 && (
              <p className="llm-help import-note">
                알 수 없는 시간대라 적힌 시각 그대로 읽음: {ics!.unknownZones.slice(0, 3).join(", ")}
              </p>
            )}
            {google && take.length > 0 && (
              <p className="llm-help import-note">
                구글 캘린더에 연결되어 있어, 가져온 일정도 구글의 ‘늘’ 캘린더로 보냅니다.
              </p>
            )}
            {err && <div className="llm-msg llm-msg--err" role="alert">{err}</div>}
            <div className="nl-actions">
              <span className="nl-hint">가져온 뒤 바로 취소할 수 있습니다</span>
              <button className="nl-btn nl-btn--primary" onClick={save} disabled={busy || !take.length}>
                {busy ? "가져오는 중…" : `${take.length}개 가져오기`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
