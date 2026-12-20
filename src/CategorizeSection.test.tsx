// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("./lib/api", () => ({
  listCategories: vi.fn(async () => [
    { id: "w", name: "업무", color: "#7c9cf5", sort: 0 },
    { id: "s", name: "공부", color: "#b79cf5", sort: 1 },
  ]),
  llmSuggestCategories: vi.fn(async () => [
    { activity_id: "a1", label: "영어 공부", category_id: "s" },
    { activity_id: "a2", label: "반포 과외", category_id: "s" },
    { activity_id: "a3", label: "아침", category_id: null },
  ]),
  applyActivityCategories: vi.fn(async (items: unknown[]) => items.length),
}));

import * as api from "./lib/api";
import { CategorizeSection } from "./CategorizeSection";

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("CategorizeSection", () => {
  it("제안을 보여 주고, 체크하거나 고친 줄만 저장한다", async () => {
    const onApplied = vi.fn();
    render(<CategorizeSection onApplied={onApplied} />);
    await userEvent.click(screen.getByRole("button", { name: "한꺼번에 분류" }));
    await screen.findByText("영어 공부");
    expect(api.applyActivityCategories).not.toHaveBeenCalled(); // 제안만, 저장 안 함

    // "없음" 제안은 체크할 수 없다
    const boxes = screen.getAllByRole("checkbox");
    expect((boxes[2] as HTMLInputElement).disabled).toBe(true);
    // 반포 과외는 업무로 고친다
    await userEvent.selectOptions(screen.getByLabelText("반포 과외 카테고리"), "w");
    expect(screen.getByText("체크한 2개만 저장합니다.")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "적용" }));
    expect(api.applyActivityCategories).toHaveBeenCalledWith([
      { activity_id: "a1", category_id: "s" },
      { activity_id: "a2", category_id: "w" },
    ]);
    await screen.findByText("2개 일정 제목에 카테고리를 붙였습니다.");
    expect(onApplied).toHaveBeenCalled();
  });

  it("체크를 풀면 그 줄은 저장하지 않는다", async () => {
    render(<CategorizeSection />);
    await userEvent.click(screen.getByRole("button", { name: "한꺼번에 분류" }));
    await screen.findByText("영어 공부");
    await userEvent.click(screen.getAllByRole("checkbox")[1]);
    await userEvent.click(screen.getByRole("button", { name: "적용" }));
    expect(api.applyActivityCategories).toHaveBeenCalledWith([{ activity_id: "a1", category_id: "s" }]);
  });
});
