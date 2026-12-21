import { expect, it } from "vitest";
import { ROW_UNITS } from "../../lib/grid";
import { fitLabel } from "./EventBlock";

it("어느 단위든 한 줄 높이에 글자 한 줄이 온전히 들어간다", () => {
  for (const u of ROW_UNITS) {
    const { lines, padding } = fitLabel(u.rowHeight);
    expect(lines).toBeGreaterThanOrEqual(1);
    expect(lines * 14 + padding * 2).toBeLessThanOrEqual(u.rowHeight);
  }
});

it("줄을 반쯤 자르지 않는다", () => {
  expect(fitLabel(9).lines).toBe(0);
  expect(fitLabel(16).lines).toBe(1);
  expect(fitLabel(28).lines).toBe(1);
  expect(fitLabel(32).lines).toBe(2);
  expect(fitLabel(400)).toEqual({ lines: 3, padding: 2 });
});
