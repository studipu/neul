import React from "react";
import ReactDOM from "react-dom/client";
import "./ui/styles.css";
import App from "./App";
import { Widget } from "./Widget";
import { Recovery, WidgetUnavailable } from "./Recovery";
import { startupStatus } from "./lib/api";
import type { StartupStatus } from "./types";

// ?view=widget 로 열리면 미니 위젯(오늘 일정 글랜스)을 렌더한다.
const isWidget =
  new URLSearchParams(window.location.search).get("view") === "widget";

// 위젯 전용 스타일(투명 배경 등)이 메인 창으로 새지 않도록 마커를 단다.
if (isWidget) document.documentElement.classList.add("is-widget");

async function boot() {
  // DB를 열지 못한 채 시작했으면 앱 대신 복구 화면을 띄운다.
  // (Tauri 밖 — 브라우저 미리보기 — 에서는 상태를 알 수 없으니 그냥 앱을 띄운다.)
  let status: StartupStatus | null = null;
  try {
    status = await startupStatus();
  } catch {
    status = null;
  }
  const broken = status !== null && !status.ok;
  const root = broken ? (
    isWidget ? (
      <WidgetUnavailable />
    ) : (
      <Recovery status={status!} />
    )
  ) : isWidget ? (
    <Widget />
  ) : (
    <App />
  );
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>{root}</React.StrictMode>,
  );
}

boot();
