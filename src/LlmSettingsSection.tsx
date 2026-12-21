import { useEffect, useState } from "react";
import * as api from "./lib/api";
import type { LlmSettings } from "./types";
import { LlmSetup, useLlm } from "./LlmSetup";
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
  // 설정 창은 모든 항목을 한꺼번에 띄운다 — 다른 항목을 보러 왔을 때 Ollama 를 켜지 않게 한다.
  const llm = useLlm(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .llmGetSettings()
      .then(setS)
      .catch((e) => setErr(String(e)));
  }, []);

  const save = async (next: LlmSettings) => {
    setS(next);
    try {
      setS(await api.llmSaveSettings(next));
      setErr(null);
      llm.refresh();
    } catch (e) {
      setErr(String(e));
    }
  };

  if (!s) return err ? <div className="llm-msg llm-msg--err">{err}</div> : null;

  return (
    <section className="settings-section">
      <div className="settings-title">AI 입력 (선택)</div>
      <p className="llm-help">
        “내일 오전에 보고서 1시간”처럼 쓴 문장을 일정으로 바꾸고, 카테고리를 골라 줍니다. AI는 이
        컴퓨터 안에서만 돌고, 일정은 밖으로 나가지 않습니다. 끄더라도 Tab 추천은 그대로 쓸 수 있습니다.
      </p>

      <label className="llm-toggle">
        <input
          type="checkbox"
          checked={s.enabled}
          onChange={(e) => save({ ...s, enabled: e.currentTarget.checked })}
        />
        AI 입력 사용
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

      {s.enabled &&
        (llm.ready ? (
          <div className="llm-msg llm-msg--ok">준비됐습니다 · {llm.status?.model}</div>
        ) : (
          <LlmSetup llm={llm} />
        ))}

      <details className="llm-adv">
        <summary>고급 설정</summary>
        <div className="settings-row">
          <span className="settings-cap">모델</span>
          <input
            className="llm-input"
            value={s.model}
            spellCheck={false}
            onChange={(e) => setS({ ...s, model: e.currentTarget.value })}
            onBlur={() => save(s)}
            placeholder="qwen3:4b"
            list="llm-models"
          />
          <datalist id="llm-models">
            {llm.status?.models.map((m) => <option key={m} value={m} />)}
          </datalist>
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
          <span className="settings-cap">시간 제한</span>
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
        </div>
      </details>

      {err && <div className="llm-msg llm-msg--err">{err}</div>}
      {s.enabled && llm.ready && <CategorizeSection onApplied={onCategoriesChanged} />}
    </section>
  );
}
