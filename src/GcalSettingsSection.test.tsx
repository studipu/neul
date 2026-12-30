// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { GcalStatus } from "./types";

let st: GcalStatus;
vi.mock("./lib/api", () => ({
  gcalStatus: vi.fn(async () => ({ ...st })),
  gcalSaveSettings: vi.fn(async (clientId: string, secret: string | null, syncFrom: string) => {
    st = { ...st, client_id: clientId, sync_from: syncFrom, has_secret: st.has_secret || !!secret };
    return { ...st };
  }),
  gcalConnect: vi.fn(async () => {
    st = { ...st, connected: true, needs_reconnect: false, last_error: null, calendar_ready: true, pending: 0, last_sync_at: Date.now() };
    return { ...st };
  }),
  gcalSyncNow: vi.fn(async () => ({ ...st })),
  gcalDisconnect: vi.fn(async () => {
    st = { ...st, connected: false };
    return { ...st };
  }),
}));

import * as api from "./lib/api";
import { GcalSettingsSection } from "./GcalSettingsSection";

beforeEach(() => {
  st = {
    client_id: "",
    has_secret: false,
    connected: false,
    sync_from: "2026-12-14",
    calendar_ready: false,
    last_sync_at: null,
    last_error: null,
    needs_reconnect: false,
    pending: 0,
    syncing: false,
  };
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("GcalSettingsSection", () => {
  it("ID·보안 비밀을 저장해야 연결할 수 있고, 비밀은 저장 후 화면에서 지운다", async () => {
    render(<GcalSettingsSection />);
    const connect = await screen.findByRole("button", { name: "구글 계정 연결" });
    expect((connect as HTMLButtonElement).disabled).toBe(true);

    await userEvent.type(screen.getByPlaceholderText("….apps.googleusercontent.com"), "abc.apps.googleusercontent.com");
    const secretBox = screen.getByPlaceholderText("GOCSPX-…") as HTMLInputElement;
    await userEvent.type(secretBox, "GOCSPX-x");
    await userEvent.click(screen.getByRole("button", { name: "저장" }));
    expect(api.gcalSaveSettings).toHaveBeenCalledWith("abc.apps.googleusercontent.com", "GOCSPX-x", "2026-12-14");
    expect((await screen.findByPlaceholderText("키체인에 저장됨 (바꿀 때만 입력)") as HTMLInputElement).value).toBe("");

    await userEvent.click(screen.getByRole("button", { name: "구글 계정 연결" }));
    await screen.findByText(/모두 반영됨/);
    expect(api.gcalConnect).toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "연결 해제" }));
    await screen.findByRole("button", { name: "구글 계정 연결" });
  });

  it("로그인이 만료되면 해제하지 않고 바로 다시 연결한다", async () => {
    st = {
      ...st, client_id: "a.apps.googleusercontent.com", has_secret: true, connected: true, pending: 2,
      needs_reconnect: true, last_error: "구글 연결이 만료되었거나 취소됐습니다. 다시 연결해 주세요.",
    };
    render(<GcalSettingsSection />);
    await screen.findByText(/구글 로그인 만료됨 · 보낼 변경 2건/);
    expect(screen.queryByRole("button", { name: "지금 동기화" })).toBeNull();
    // 로그인을 취소하면 버튼이 남아 다시 누를 수 있다
    vi.mocked(api.gcalConnect).mockRejectedValueOnce("구글 로그인이 취소됐습니다");
    await userEvent.click(screen.getByRole("button", { name: "다시 연결" }));
    await screen.findByText("구글 로그인이 취소됐습니다");
    await userEvent.click(screen.getByRole("button", { name: "다시 연결" }));
    await screen.findByText(/모두 반영됨/);
    expect(api.gcalDisconnect).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "다시 연결" })).toBeNull();
    screen.getByRole("button", { name: "지금 동기화" });
  });

  it("오류를 보여 준다", async () => {
    st = { ...st, client_id: "a.apps.googleusercontent.com", has_secret: true, connected: true, last_error: "구글 인증이 만료됐습니다. 다시 연결해 주세요." };
    render(<GcalSettingsSection />);
    await screen.findByText("구글 인증이 만료됐습니다. 다시 연결해 주세요.");
  });
});
