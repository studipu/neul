import { describe, expect, it } from "vitest";
import { ceilToRow, ROW_UNITS, rowStarts, snapToRow, unitOf } from "./grid";

describe("grid", () => {
  it("단위는 5분 블록의 배수다", () => {
    expect(ROW_UNITS.map((u) => u.blocks)).toEqual([1, 3, 6, 12]);
    expect(unitOf(30).blocks).toBe(6);
    expect(unitOf(7).minutes).toBe(15); // 모르는 값은 기본 15분
  });

  it("보이는 범위를 줄로 나눈다 (07:00–23:30)", () => {
    const rows15 = rowStarts(84, 281, 3);
    expect(rows15[0]).toBe(84);
    expect(rows15[rows15.length - 1]).toBe(279); // 23:15 줄
    expect(rows15.length).toBe(66);
    const rows60 = rowStarts(84, 281, 12);
    expect(rows60[rows60.length - 1]).toBe(276); // 23:00 줄(24:00까지)
    expect(rows60.length).toBe(17);
  });

  it("블록을 줄 경계로 내리고 올린다", () => {
    expect(snapToRow(111, 84, 12)).toBe(108); // 09:15 → 09:00 줄
    expect(snapToRow(108, 84, 12)).toBe(108);
    expect(ceilToRow(111, 84, 3)).toBe(111);
    expect(ceilToRow(112, 84, 3)).toBe(114);
    expect(ceilToRow(111, 84, 12)).toBe(120);
  });
});
