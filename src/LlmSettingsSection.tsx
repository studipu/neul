import { useEffect, useState } from "react";
import * as api from "./lib/api";
import type { LlmSettings, LlmStatus } from "./types";
import { CategorizeSection } from "./CategorizeSection";
import "./NlInput.css";

/** 설정 모달 안의 "로컬 LLM" 섹션 — 스스로 불러오고 저장한다.
   LLM 은 선택 기능이라 기본은 꺼짐. 주소는 로컬(loopback)만 허용된다(Rust 에서 검사). */
export function LlmSettingsSection({
  onCategoriesChanged,
}: {
  /** 한꺼번에 분류를 적용했을 때(보드 색을 다시 불러오도록). */
  onCategoriesChanged?: () => void;
} = {}) {
  const [s, setS] = useState<LlmSettings | null>(null);
  const [status, setStatus] = useState<LlmStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .llmGetSettings()
      .then(setS)
      .catch((e) => setErr(String(e)));
  }, []);

  const save = async (next: LlmSettings) => {
    setS(next);
    setStatus(null);
    try {
      setS(await api.llmSaveSettings(next));
      setErr(null);
    } catch (e) {
      setErr(String(e));
    }
  };

  const check = async () => {
    setChecking(true);
    try {
      setStatus(await api.llmStatus());
    } catch (e) {
      setErr(String(e));
    } finally {
      setChecking(false);
    }
  };

  if (!s) return err ? <div className="llm-msg llm-msg--err">{err}</div> : null;

  return (
    <section className="settings-section settings-section--llm">
      <div className="settings-title">로컬 LLM (선택)</div>
      <p className="llm-help">
        자연어 입력과 카테고리 분류에만 쓰입니다. Tab 자동완성은 LLM 없이 동작합니다.
        내 컴퓨터의 Ollama에만 연결하고, 외부로는 아무것도 보내지 않습니다.
      </p>

      <label className="llm-toggle">
        <input
          type="checkbox"
          checked={s.enabled}
          onChange={(e) => save({ ...s, enabled: e.currentTarget.checked })}
        />
        자연어 입력 사용
      </label>

      <label className={`llm-toggle${s.enabled ? "" : " llm-toggle--off"}`}>
        <input
          type="checkbox"
          checked={s.auto_category}
          disabled={!s.enabled}
          onChange={(e) => save({ ...s, auto_category: e.currentTarget.checked })}
        />
        새 일정 카테고리 자동 지정
        <span className="llm-unit">처음 보는 제목만, 이미 있는 카테고리는 바꾸지 않음</span>
      </label>

      <div className="settings-row">
        <span className="settings-cap">모델</span>
        <input
          className="llm-input"
          value={s.model}
          spellCheck={false}
          onChange={(e) => setS({ ...s, model: e.currentTarget.value })}
          onBlur={() => save(s)}
          placeholder="qwen3:4b"
        />
      </div>
      <div className="settings-row">
        <span className="settings-cap">주소</span>
        <input
          className="llm-input"
          value={s.base_url}
          spellCheck={false}
          onChange={(e) => setS({ ...s, base_url: e.currentTarget.value })}
          onBlur={() => save(s)}
          placeholder="http://127.0.0.1:11434"
        />
      </div>
      <div className="settings-row">
        <span className="settings-cap">제한</span>
        <input
          className="llm-input llm-input--num"
          type="number"
          min={5}
          max={600}
          value={s.timeout_secs}
          onChange={(e) => setS({ ...s, timeout_secs: Number(e.currentTarget.value) || 0 })}
          onBlur={() => save(s)}
        />
        <span className="llm-unit">초</span>
        <button className="llm-check" onClick={check} disabled={checking}>
          {checking ? "확인 중…" : "연결 확인"}
        </button>
      </div>

      {err && <div className="llm-msg llm-msg--err">{err}</div>}
      {s.enabled && <CategorizeSection onApplied={onCategoriesChanged} />}
      {status &&
        (status.reachable && status.model_installed ? (
          <div className="llm-msg llm-msg--ok">
            연결됨 · {status.model} 사용 가능
          </div>
        ) : (
          <div className="llm-msg llm-msg--err">
            {status.error}
            {status.reachable && status.models.length > 0 && (
              <div className="llm-models">설치된 모델: {status.models.join(", ")}</div>
            )}
          </div>
        ))}
    </section>
  );
}
