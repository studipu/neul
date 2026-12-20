// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EventMenu } from "./EventMenu";
import type { CategoryDto, EventDto } from "./types";

const cats: CategoryDto[] = [
  { id: "w", name: "업무", color: "#7c9cf5", sort: 0 },
  { id: "s", name: "공부", color: "#b79cf5", sort: 1 },
];

const ev = (category_id: string | null): EventDto => ({
  id: "e1",
  date: "2026-12-21",
  weekday: 0,
  start_block: 108,
  span: 12,
  activity_id: "a1",
  label: "팀 회의",
  tags: [],
  color: category_id ? "#7c9cf5" : "#f27a7a",
  category_id,
  source: "manual",
  updated_at: 0,
  important: false,
});

function setup(category_id: string | null) {
  const p = {
    onToggleImportant: vi.fn(),
    onCategory: vi.fn(),
    onColor: vi.fn(),
    onDelete: vi.fn(),
    onManageCategories: vi.fn(),
  };
  render(<EventMenu x={10} y={10} event={ev(category_id)} categories={cats} {...p} />);
  return p;
}

afterEach(cleanup);

describe("EventMenu", () => {
  it("카테고리 없는 일정: 카테고리를 고르거나 색을 바꿀 수 있다", async () => {
    const p = setup(null);
    await userEvent.click(screen.getByRole("menuitemradio", { name: /공부/ }));
    expect(p.onCategory).toHaveBeenCalledWith("s");
    await userEvent.click(screen.getByRole("button", { name: "색: 회색" }));
    expect(p.onColor).toHaveBeenCalledWith("#a3abbd");
    expect(screen.queryByText("카테고리 없음")).toBeNull();
  });

  it("카테고리 있는 일정: 체크 표시, 다시 누르거나 '없음'으로 해제, 색 팔레트는 숨김", async () => {
    const p = setup("w");
    const work = screen.getByRole("menuitemradio", { name: /업무/ });
    expect(work.getAttribute("aria-checked")).toBe("true");
    await userEvent.click(work);
    expect(p.onCategory).toHaveBeenLastCalledWith(null);
    await userEvent.click(screen.getByText("카테고리 없음"));
    expect(p.onCategory).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole("button", { name: /^색:/ })).toBeNull();
    await userEvent.click(screen.getByText("카테고리 관리…"));
    expect(p.onManageCategories).toHaveBeenCalled();
  });
});
