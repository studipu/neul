// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "./lib/api";
import { LlmSetup, useLlm } from "./LlmSetup";
import type { LlmStatus } from "./types";

vi.mock("./lib/api", () => ({
  llmStatus: vi.fn(),
  llmStart: vi.fn(),
  llmPull: vi.fn(async () => {}),
  llmPullCancel: vi.fn(async () => {}),
  llmOpenDownload: vi.fn(async () => {}),
  llmGetSettings: vi.fn(async () => ({ enabled: false, model: "m" })),
  llmSaveSettings: vi.fn(),
}));

let now: LlmStatus;
function View({ auto }: { auto?: boolean }) {
  const llm = useLlm(auto);
  return llm.ready ? <p>준비 끝</p> : <LlmSetup llm={llm} intro />;
}
const show = (s: Partial<LlmStatus>, auto?: boolean) => {
  now = {
    enabled: true, installed: true, reachable: true, model: "qwen3:4b", model_installed: false,
    models: [], error: null, pulling: null, pull_error: null, ...s,
  };
  vi.mocked(api.llmStatus).mockImplementation(async () => ({ ...now }));
  render(<View auto={auto} />);
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("꺼진 기능은 시작하기를 누르기 전까지 아무것도 켜지 않는다", async () => {
  vi.mocked(api.llmSaveSettings).mockImplementation(async (s) => {
    now.enabled = true;
    return s;
  });
  show({ enabled: false, reachable: false });
  const begin = await screen.findByText("시작하기");
  expect(api.llmStart).not.toHaveBeenCalled();
  await userEvent.click(begin);
  expect(api.llmSaveSettings).toHaveBeenCalledWith({ enabled: true, model: "m" });
  await waitFor(() => expect(api.llmStart).toHaveBeenCalledTimes(1));
});

it("Ollama 가 꺼져 있으면 저절로 켜고, 실패하면 이유와 단추를 보여 준다", async () => {
  vi.mocked(api.llmStart).mockRejectedValueOnce("응답이 없습니다");
  show({ reachable: false });
  await screen.findByText("응답이 없습니다");
  expect(api.llmStart).toHaveBeenCalledTimes(1);
  vi.mocked(api.llmStart).mockImplementation(async () => {
    now.reachable = true;
  });
  await userEvent.click(screen.getByRole("button", { name: "Ollama 켜기" }));
  await screen.findByText("모델 받기");
});

it("설치돼 있지 않으면 받기 페이지를 열고, 설치되면 저절로 넘어간다", async () => {
  vi.mocked(api.llmStart).mockResolvedValue();
  show({ installed: false, reachable: false });
  await userEvent.click(await screen.findByText("내려받기 페이지 열기"));
  expect(api.llmOpenDownload).toHaveBeenCalled();
  expect(api.llmStart).not.toHaveBeenCalled();
  now.installed = now.reachable = true;
  await screen.findByText("모델 받기", {}, { timeout: 2500 });
});

it("모델을 받는 동안 진행률을 보여 주고, 다 받으면 끝난다", async () => {
  vi.mocked(api.llmPull).mockImplementation(async () => {
    now.pulling = { completed: 5e8, total: 25e8 };
  });
  show({});
  await userEvent.click(await screen.findByText("모델 받기"));
  await screen.findByText("0.5 / 2.5GB · 20%");
  now.pulling = null;
  now.model_installed = true;
  await screen.findByText("준비 끝", {}, { timeout: 2500 });
});

it("설정에서는 단추를 누르기 전까지 Ollama 를 켜지 않는다", async () => {
  show({ reachable: false }, false);
  await screen.findByRole("button", { name: "Ollama 켜기" });
  expect(api.llmStart).not.toHaveBeenCalled();
});
