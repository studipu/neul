// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CategoryDto } from "./types";

let store: CategoryDto[] = [];
vi.mock("./lib/api", () => ({
  listCategories: vi.fn(async () => store.map((c) => ({ ...c }))),
  saveCategory: vi.fn(async (input: { id?: string; name: string; color: string }) => {
    if (input.id) {
      store = store.map((c) => (c.id === input.id ? { ...c, ...input, id: c.id } : c));
      return store.find((c) => c.id === input.id);
    }
    const c = { id: `n${store.length}`, name: input.name, color: input.color, sort: store.length };
    store = [...store, c];
    return c;
  }),
  deleteCategory: vi.fn(async (id: string) => {
    store = store.filter((c) => c.id !== id);
  }),
}));

import * as api from "./lib/api";
import { CategorySettingsSection } from "./CategorySettingsSection";

beforeEach(() => {
  store = [{ id: "w", name: "업무", color: "#7c9cf5", sort: 0 }];
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("CategorySettingsSection", () => {
  it("추가하면 아직 안 쓴 색을 고르고 변경을 알린다", async () => {
    const onChanged = vi.fn();
    render(<CategorySettingsSection onChanged={onChanged} />);
    await screen.findByDisplayValue("업무");
    await userEvent.type(screen.getByPlaceholderText("새 카테고리 이름"), "독서{Enter}");
    await screen.findByDisplayValue("독서");
    expect(api.saveCategory).toHaveBeenCalledWith({ name: "독서", color: "#5cc8e8" });
    expect(onChanged).toHaveBeenCalled();
  });

  it("삭제는 한 번 더 확인한다", async () => {
    render(<CategorySettingsSection />);
    await screen.findByDisplayValue("업무");
    await userEvent.click(screen.getByRole("button", { name: "업무 삭제" }));
    expect(api.deleteCategory).not.toHaveBeenCalled();
    expect(screen.getByText(/원래 색으로 돌아갑니다/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(screen.queryByDisplayValue("업무")).toBeNull());
    expect(api.deleteCategory).toHaveBeenCalledWith("w");
  });

  it("색을 바꾸고 이름을 고친다", async () => {
    render(<CategorySettingsSection />);
    const name = await screen.findByDisplayValue("업무");
    await userEvent.click(screen.getByRole("button", { name: /업무 색 바꾸기/ }));
    await userEvent.click(screen.getByRole("button", { name: "색: 초록" }));
    expect(api.saveCategory).toHaveBeenLastCalledWith({ id: "w", name: "업무", color: "#8ad46a" });
    await userEvent.clear(name);
    await userEvent.type(name, "일{Enter}");
    await waitFor(() =>
      expect(api.saveCategory).toHaveBeenLastCalledWith({ id: "w", name: "일", color: "#8ad46a" })
    );
  });
});
