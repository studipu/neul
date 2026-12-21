import { expect, it } from "vitest";
import { checkDrafts, clock, parseClock, toDraft, withEnd, withStart, type Draft } from "./cands";

const d = (start: string, end: string, o: Partial<Draft> = {}): Draft => ({
  date: "2026-12-23", start: parseClock(start), startText: start, end: parseClock(end), endText: end,
  span: (parseClock(end) ?? 0) - (parseClock(start) ?? 0), label: "운동", on: true, ...o,
});

it("여러 가지로 적은 시각을 읽고 5분에 맞춘다", () => {
  const read = (s: string) => {
    const b = parseClock(s);
    return b === null ? null : clock(b);
  };
  for (const [s, want] of [
    ["13:30", "13:30"], ["9:05", "09:05"], ["1330", "13:30"], ["930", "09:30"], ["13", "13:00"],
    ["13시", "13:00"], ["1시 반", "01:30"], ["오후 1시 반", "13:30"], ["오후 1:15", "13:15"],
    ["오전 12시", "00:00"], ["오후 12시 10분", "12:10"], ["13:07", "13:05"], ["13:58", "14:00"], ["24:00", "24:00"],
    ["25:00", null], ["24:05", null], ["12:75", null], ["오후 13시", null], ["", null], ["점심", null],
  ] as const)
    expect([s, read(s)]).toEqual([s, want]);
});

it("시작을 옮기면 길이를 지키고, 끝을 바꾸면 길이가 바뀐다", () => {
  expect(withStart(d("12:00", "12:30"), "13").endText).toBe("13:30");
  expect(withStart(d("12:00", "12:30"), "점심")).toMatchObject({ start: null, startText: "점심", endText: "12:30" });
  expect(withStart(withStart(d("12:00", "12:30"), "점심"), "14:00").endText).toBe("14:30");
  expect(withEnd(d("12:00", "12:30"), "1400")).toMatchObject({ startText: "12:00", endText: "14:00" });
});

it("읽지 못한 후보도 길이를 살려 고칠 수 있게 한다", () => {
  const c = toDraft({
    date: "2026-12-23", weekday: null, start: "25:00", duration_minutes: 30, label: "산책",
    start_block: null, span: null, end: null, error: "x",
  });
  expect(c).toMatchObject({ start: null, startText: "25:00", endText: "" });
  expect(checkDrafts([c], [])[0]).toMatch(/시작 시각/);
  expect(withStart(c, "15:00")).toMatchObject({ startText: "15:00", endText: "15:30" });
});

it("기존 일정, 고른 앞 후보와 겹치면 막고 옮기면 풀린다", () => {
  const lunch = [{ date: "2026-12-23", start_block: 144, span: 12, label: "점심" }];
  expect(checkDrafts([d("12:00", "12:30")], lunch)[0]).toBe("이미 있는 일정과 겹칩니다: 12:00–13:00 점심");
  expect(checkDrafts([withStart(d("12:00", "12:30"), "13:00")], lunch)).toEqual([null]);
  expect(checkDrafts([d("09:00", "10:00"), d("09:30", "10:30")], [])[1]).toMatch(/위 후보와/);
  expect(checkDrafts([d("09:00", "10:00", { on: false }), d("09:30", "10:30")], [])).toEqual([null, null]);
  expect(checkDrafts([d("10:00", "10:00"), d("10:00", "11:00", { label: " " })], [])).toEqual([
    "끝 시각이 시작보다 늦어야 합니다", "이름을 적으세요",
  ]);
});
