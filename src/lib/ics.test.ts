import { describe, expect, it } from "vitest";
import { icsItems, icsSpan, parseIcs } from "./ics";
import { blockToTime } from "./time";

const cal = (...events: string[]) =>
  parseIcs(
    ["BEGIN:VCALENDAR", ...events.flatMap((e) => ["BEGIN:VEVENT", ...e.trim().split(/\n\s*/), "END:VEVENT"]), "END:VCALENDAR"].join("\r\n")
  );
const run = (f: ReturnType<typeof cal>, from = "2026-12-01", to = "2027-03-31") => icsItems(f, from, to, "Asia/Seoul");
const show = (f: ReturnType<typeof cal>, from?: string, to?: string) =>
  run(f, from, to).items.map((i) => `${i.date} ${blockToTime(i.start_block)} ${i.span * 5} ${i.label}`);
const dates = (rule: string, start = "20261201T100000", to = "2027-03-31") =>
  run(cal(`DTSTART:${start}\nDURATION:PT1H\nSUMMARY:x\nRRULE:${rule}`), "2026-12-01", to).items.map((i) => i.date.slice(2));

describe("ics 읽기", () => {
  it("시간대를 이곳 시각으로 바꾼다", () => {
    const f = cal(
      "DTSTART:20261222T010000Z\nDTEND:20261222T023000Z\nSUMMARY:utc",
      "DTSTART;TZID=America/New_York:20261222T200000\nDTEND;TZID=America/New_York:20261222T210000\nSUMMARY:뉴욕",
      "DTSTART;TZID=Korea Standard Time:20261222T090000\nDTEND;TZID=Korea Standard Time:20261222T100000\nSUMMARY:아웃룩",
      "DTSTART;TZID=\"/x.org/1/Asia/Tokyo\":20261222T090000\nDURATION:PT45M\nSUMMARY:도쿄",
      "DTSTART:20261222T090000\nDTEND:20261222T100000\nSUMMARY:그대로"
    );
    expect(show(f)).toEqual([
      "2026-12-22 10:00 90 utc",
      "2026-12-23 10:00 60 뉴욕",
      "2026-12-22 09:00 60 아웃룩",
      "2026-12-22 09:00 45 도쿄",
      "2026-12-22 09:00 60 그대로",
    ]);
    expect(f.unknownZones).toEqual([]);
    expect(cal("DTSTART;TZID=Nowhere:20261222T090000\nSUMMARY:a").unknownZones).toEqual(["Nowhere"]);
  });

  it("이어진 줄·특수 글자·알림을 바르게 읽는다", () => {
    const f = parseIcs(
      "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261222T090000\r\nDTEND:20261222T100000\r\nSUMMARY;LANGUAGE=ko:주간\\, 회의\\n정\r\n 리\r\nBEGIN:VALARM\r\nSUMMARY:알림\r\nDURATION:PT5M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR"
    );
    expect(show(f)).toEqual(["2026-12-22 09:00 60 주간, 회의 정리"]);
    expect(() => parseIcs("PK\u0003\u0004")).toThrow(/캘린더/);
  });

  it("5분에 맞추고, 자정을 넘으면 나누고, 하루 종일과 여러 날은 센다", () => {
    const f = cal(
      "DTSTART:20261222T090200\nDTEND:20261222T092800\nSUMMARY:a",
      "DTSTART:20261222T230000\nDTEND:20261223T070000\nSUMMARY:잠",
      "DTSTART:20261222T090000\nSUMMARY:길이 없음",
      "DTSTART;VALUE=DATE:20261225\nDTEND;VALUE=DATE:20261226\nSUMMARY:성탄절",
      "DTSTART:20261222T090000\nDTEND:20261224T090000\nSUMMARY:출장",
      "DTSTART:20261222T110000\nDTEND:20261222T120000\nSTATUS:CANCELLED\nSUMMARY:취소됨"
    );
    expect(show(f)).toEqual([
      "2026-12-22 09:00 30 a",
      "2026-12-22 23:00 60 잠",
      "2026-12-23 00:00 420 잠",
      "2026-12-22 09:00 5 길이 없음",
    ]);
    expect(run(f)).toMatchObject({ allDay: 1, long: 1 });
  });
});

describe("반복", () => {
  it("매일·매주·격주", () => {
    expect(dates("FREQ=DAILY;INTERVAL=2;COUNT=3")).toEqual(["26-12-01", "26-12-03", "26-12-05"]);
    expect(dates("FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20261210T235959Z")).toEqual(["26-12-01", "26-12-03", "26-12-08", "26-12-10"]);
    expect(dates("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=4")).toEqual(["26-12-04", "26-12-14", "26-12-18", "26-12-28"]);
    expect(dates("FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;COUNT=5")).toEqual(["26-12-01", "26-12-02", "26-12-03", "26-12-04", "26-12-07"]);
  });

  it("매달·매년", () => {
    expect(dates("FREQ=MONTHLY", "20261231T100000")).toEqual(["26-12-31", "27-01-31", "27-03-31"]);
    expect(dates("FREQ=MONTHLY;BYDAY=2TU")).toEqual(["26-12-08", "27-01-12", "27-02-09", "27-03-09"]);
    expect(dates("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1")).toEqual(["26-12-31", "27-01-29", "27-02-26", "27-03-31"]);
    expect(dates("FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=2")).toEqual(["26-12-31", "27-01-31"]);
    expect(dates("FREQ=YEARLY", "20201225T100000")).toEqual(["26-12-25"]);
  });

  it("범위 앞에서 시작한 횟수도 세고, 오래된 반복도 이어진다", () => {
    expect(dates("FREQ=WEEKLY;COUNT=3", "20261124T100000")).toEqual(["26-12-01", "26-12-08"]);
    expect(dates("FREQ=DAILY", "20100101T100000", "2026-12-02")).toEqual(["26-12-01", "26-12-02"]);
  });

  it("뺀 날과 한 번만 옮긴 일정", () => {
    const f = cal(
      "UID:u\nDTSTART;TZID=Asia/Seoul:20261201T100000\nDURATION:PT1H\nSUMMARY:회의\nRRULE:FREQ=WEEKLY;COUNT=4\nEXDATE;TZID=Asia/Seoul:20261208T100000",
      "UID:u\nRECURRENCE-ID:20261215T010000Z\nDTSTART;TZID=Asia/Seoul:20261216T140000\nDURATION:PT1H\nSUMMARY:회의(옮김)"
    );
    expect(show(f)).toEqual([
      "2026-12-01 10:00 60 회의",
      "2026-12-22 10:00 60 회의",
      "2026-12-16 14:00 60 회의(옮김)",
    ]);
  });

  it("서머타임이 있는 곳의 반복은 그곳 시각을 지킨다", () => {
    const f = cal("DTSTART;TZID=America/New_York:20270311T090000\nDURATION:PT1H\nSUMMARY:x\nRRULE:FREQ=DAILY;COUNT=5");
    expect(show(f).map((s) => s.slice(5, 16))).toEqual(["03-11 23:00", "03-12 23:00", "03-13 23:00", "03-14 22:00", "03-15 22:00"]);
  });

  it("모르는 규칙은 첫 번만 넣고 알린다", () => {
    const f = cal("DTSTART:20261201T100000\nSUMMARY:특이\nRRULE:FREQ=YEARLY;BYWEEKNO=20");
    expect(f.unknownRules).toEqual(["특이"]);
    expect(run(f).items).toHaveLength(1);
  });

  it("파일의 기간", () => {
    expect(icsSpan(cal("DTSTART:20250101T100000", "DTSTART:20260301T100000"))).toEqual({ first: "2025-01-01", last: "2026-03-01" });
    expect(icsSpan(cal("DTSTART:20250101T100000\nRRULE:FREQ=DAILY"))!.last).toBeNull();
    expect(icsSpan(cal())).toBeNull();
  });
});
