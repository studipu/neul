// AI 입력 준비 — Ollama 설치 → 켜기 → 모델 받기를 터미널 없이 끝내게 한다.
// 자연어 창과 설정이 같이 쓴다. 상태를 계속 살펴 끝난 단계는 저절로 넘어간다.

import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./lib/api";
import type { LlmStatus } from "./types";
import "./LlmSetup.css";

const POLL_MS = 1500;
/** 기본 모델의 크기. 다른 모델은 받기 시작해야 알 수 있다. */
const KNOWN_SIZE: Record<string, string> = { "qwen3:4b": "약 2.5GB" };

export interface Llm {
  status: LlmStatus | null;
  /** 바로 쓸 수 있다 */
  ready: boolean;
  /** 앱이 Ollama 를 켜는 중 */
  starting: boolean;
  error: string | null;
  refresh: () => void;
  start: () => void;
  enable: () => Promise<void>;
  act: (f: () => Promise<void>) => Promise<void>;
}

const isReady = (s: LlmStatus | null) =>
  !!s && s.enabled && s.reachable && s.model_installed;

/** 준비될 때까지 상태를 살핀다. `auto` 면 켠 기능인데 Ollama 가 꺼져 있을 때 알아서 켠다. */
export function useLlm(auto = true): Llm {
  const [status, setStatus] = useState<LlmStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const tried = useRef(false); // 저절로 켜기는 한 번만. 실패하면 단추로 다시 한다.

  const refresh = useCallback(
    () =>
      void api
        .llmStatus()
        .then((s) => alive.current && setStatus(s))
        .catch((e) => alive.current && setError(String(e))),
    []
  );

  const act = useCallback(
    async (f: () => Promise<void>) => {
      setError(null);
      try {
        await f();
      } catch (e) {
        if (alive.current) setError(String(e));
      }
      refresh();
    },
    [refresh]
  );

  const start = useCallback(() => {
    tried.current = true;
    setStarting(true);
    void act(api.llmStart).then(() => alive.current && setStarting(false));
  }, [act]);

  const enable = useCallback(
    () =>
      act(async () => {
        await api.llmSaveSettings({ ...(await api.llmGetSettings()), enabled: true });
      }),
    [act]
  );

  useEffect(() => {
    alive.current = true;
    refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  const ready = isReady(status);
  const waiting = !!status?.enabled && !ready;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [waiting, refresh]);

  // 이미 켜져 있어도 한 번 불러 모델을 미리 올려 둔다.
  const canStart = !!status?.enabled && status.installed && (ready || !status.reachable);
  useEffect(() => {
    if (auto && canStart && !tried.current) start();
  }, [auto, canStart, start]);

  return { status, ready, starting, error, refresh, start, enable, act };
}

const gb = (n: number) => (n / 1e9).toFixed(1);

export function LlmSetup({ llm, intro = false }: { llm: Llm; intro?: boolean }) {
  const { status: s, starting, act } = llm;
  const about = intro && (
    <p className="llm-setup__about">
      “내일 오전에 보고서 1시간, 점심 후 운동 30분”처럼 쓰면 AI가 일정으로 바꿔 줍니다. AI는 이
      컴퓨터 안에서만 돌아서 쓴 내용이 밖으로 나가지 않습니다.
    </p>
  );
  const err = llm.error ?? s?.pull_error;
  const alert = err && (
    <div className="llm-msg llm-msg--err" role="alert">
      {err}
    </div>
  );

  if (!s) return <div className="llm-setup">{alert || <p className="llm-help">확인하는 중…</p>}</div>;
  if (!s.enabled)
    return (
      <div className="llm-setup">
        {about}
        <button className="nl-btn nl-btn--primary" autoFocus onClick={() => void llm.enable()}>
          시작하기
        </button>
        {alert}
      </div>
    );

  const step = !s.installed ? 0 : !s.reachable ? 1 : 2;
  const size = KNOWN_SIZE[s.model];
  const p = s.pulling;
  const steps = [
    {
      name: "Ollama 설치",
      body: (
        <>
          <p>
            AI를 이 컴퓨터에서 돌려 주는 무료 프로그램입니다. 받은 파일을 열어 설치하면 다음 단계로
            저절로 넘어갑니다.
          </p>
          <button className="nl-btn nl-btn--primary" onClick={() => void act(api.llmOpenDownload)}>
            내려받기 페이지 열기
          </button>
        </>
      ),
    },
    {
      name: "Ollama 켜기",
      body: starting ? (
        <p role="status">켜는 중…</p>
      ) : (
        <>
          <p>Ollama가 꺼져 있습니다.</p>
          <button className="nl-btn nl-btn--primary" onClick={llm.start}>
            Ollama 켜기
          </button>
        </>
      ),
    },
    {
      name: "AI 모델 받기",
      body: p ? (
        <>
          <progress
            aria-label="모델 받기"
            max={p.total || undefined}
            value={p.total ? p.completed : undefined}
          />
          <div className="llm-setup__row">
            <span>
              {p.total
                ? `${gb(p.completed)} / ${gb(p.total)}GB · ${Math.floor((p.completed / p.total) * 100)}%`
                : "받을 준비를 하는 중…"}
            </span>
            <button className="nl-btn" onClick={() => void act(api.llmPullCancel)}>
              취소
            </button>
          </div>
          <p>이 창을 닫아도 계속 받습니다. 앱은 켜 두세요.</p>
        </>
      ) : (
        <>
          <p>
            {size ? `${size}를 한 번만 받으면 됩니다.` : `모델 ${s.model}을(를) 한 번만 받으면 됩니다.`}{" "}
            그 뒤로는 인터넷 없이도 쓸 수 있습니다.
          </p>
          <button className="nl-btn nl-btn--primary" onClick={() => void act(api.llmPull)}>
            모델 받기
          </button>
        </>
      ),
    },
  ];

  return (
    <div className="llm-setup">
      {about}
      <ol className="llm-steps">
        {steps.map((st, i) => (
          <li
            key={st.name}
            className={i < step ? "is-done" : i === step ? "is-now" : undefined}
            aria-current={i === step ? "step" : undefined}
          >
            <span className="llm-steps__mark" aria-hidden="true">
              {i < step ? "✓" : i + 1}
            </span>
            <div>
              <div className="llm-steps__name">
                {st.name}
                {i < step && <span className="llm-steps__done"> 완료</span>}
              </div>
              {i === step && <div className="llm-steps__body">{st.body}</div>}
            </div>
          </li>
        ))}
      </ol>
      {alert}
    </div>
  );
}
