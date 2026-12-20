import React from "react";
import ReactDOM from "react-dom/client";
import "./ui/styles.css";
import App from "./App";
import { Widget } from "./Widget";

// ?view=widget 로 열리면 미니 위젯(오늘 일정 글랜스)을 렌더한다.
const isWidget =
  new URLSearchParams(window.location.search).get("view") === "widget";

// 위젯 전용 스타일(투명 배경 등)이 메인 창으로 새지 않도록 마커를 단다.
if (isWidget) document.documentElement.classList.add("is-widget");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{isWidget ? <Widget /> : <App />}</React.StrictMode>,
);
