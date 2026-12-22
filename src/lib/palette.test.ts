import { describe, expect, it } from "vitest";
import { categoryTotals, colorName, PALETTE, shownColor } from "./palette";

describe("palette", () => {
  it("색 이름과 카테고리 합계", () => {
    expect(PALETTE).toHaveLength(10);
    expect(colorName("#7C9CF5")).toBe("파랑");
    expect(colorName("#123456")).toBe("#123456");
    const t = categoryTotals([
      { category_id: "w", span: 12 },
      { category_id: null, span: 6 },
      { category_id: "w", span: 3 },
      { category_id: "s", span: 6 },
    ]);
    expect([...t]).toEqual([
      ["w", 15],
      ["s", 6],
    ]);
  });

  it("저장된 색은 화면용 색으로 바꿔 그리고, 팔레트 밖의 색은 그대로 둔다", () => {
    for (const p of PALETTE) {
      expect(shownColor(p.color)).toBe(p.shown);
      expect(shownColor(p.color.toUpperCase())).toBe(p.shown);
    }
    expect(shownColor("#123456")).toBe("#123456");
    expect(shownColor(null)).toBeNull();
  });
});
