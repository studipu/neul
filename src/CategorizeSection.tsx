import { useState } from "react";
import * as api from "./lib/api";
import type { CategoryDto, CategorySuggestion } from "./types";

interface Row extends CategorySuggestion {
  checked: boolean;
}

/** 설정 > 로컬 LLM 안의 "카테고리 없는 일정 한꺼번에 분류".
   LLM 제안을 목록으로 보여 주고, 체크한 줄만 저장한다. 바로 저장하지 않는다. */
export function CategorizeSection({ onApplied }: { onApplied?: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [cats, setCats] = useState<CategoryDto[]>([]);
  const [busy, setBusy] = useState<"suggest" | "apply" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const suggest = async () => {
    setBusy("suggest");
    setMsg(null);
    try {
      const [cs, sug] = await Promise.all([api.listCategories(), api.llmSuggestCategories()]);
      setCats(cs);
      if (sug.length === 0) {
        setRows(null);
        setMsg({ ok: true, text: "카테고리가 없는 일정이 없습니다." });
      } else {
        setRows(sug.map((s) => ({ ...s, checked: s.category_id !== null })));
      }
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const update = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs && rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));

  const picked = (rows ?? []).filter((r) => r.checked && r.category_id);

  const apply = async () => {
    setBusy("apply");
    try {
      const n = await api.applyActivityCategories(
        picked.map((r) => ({ activity_id: r.activity_id, category_id: r.category_id }))
      );
      setRows(null);
      setMsg({ ok: true, text: `${n}개 일정 제목에 카테고리를 붙였습니다.` });
      onApplied?.();
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="cz">
      <div className="settings-row">
        <span className="llm-help">카테고리가 없는 기존 일정을 LLM이 분류해 제안합니다.</span>
        <button className="llm-check" onClick={suggest} disabled={busy !== null}>
          {busy === "suggest" ? "분류 중…" : "한꺼번에 분류"}
        </button>
      </div>

      {rows && (
        <>
          <ul className="cz-list" aria-label="분류 제안">
            {rows.map((r, i) => (
              <li key={r.activity_id} className="cz-row">
                <label className="cz-label">
                  <input
                    type="checkbox"
                    checked={r.checked}
                    disabled={!r.category_id}
                    onChange={(e) => update(i, { checked: e.currentTarget.checked })}
                  />
                  <span className="cz-title">{r.label}</span>
                </label>
                <select
                  className="cz-select"
                  aria-label={`${r.label} 카테고리`}
                  value={r.category_id ?? ""}
                  onChange={(e) => {
                    const v = e.currentTarget.value || null;
                    update(i, { category_id: v, checked: v !== null });
                  }}
                >
                  <option value="">없음</option>
                  {cats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
          <div className="settings-row cz-actions">
            <span className="llm-help">체크한 {picked.length}개만 저장합니다.</span>
            <button className="llm-check" onClick={() => setRows(null)} disabled={busy !== null}>
              취소
            </button>
            <button
              className="llm-check cz-apply"
              onClick={apply}
              disabled={busy !== null || picked.length === 0}
            >
              {busy === "apply" ? "저장 중…" : "적용"}
            </button>
          </div>
        </>
      )}

      {msg && <div className={`llm-msg llm-msg--${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
    </div>
  );
}
