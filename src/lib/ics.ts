// ICS(iCalendar) 읽기 — 다른 캘린더 앱의 파일을 이 앱의 일정 칸으로 바꾼다.
// 벽시계 시각은 "UTC 인 척하는 ms"(wall)로 다룬다. 반복은 일정의 시간대에서 펼친 뒤 이곳 시각으로 바꾼다.

import { BLOCK_MINUTES } from "./time";

const MIN = 60_000;
const DAY = 86_400_000;

export interface IcsItem {
  date: string; // YYYY-MM-DD (이곳 시각)
  start_block: number;
  span: number;
  label: string;
}

export interface IcsResult {
  items: IcsItem[];
  /** 칸에 넣을 수 없어 뺀 것: 하루 종일 일정, 24시간이 넘는 일정 */
  allDay: number;
  long: number;
}

type Zone = string | null; // null = 시간대 없는 현지 시각

interface Stamp {
  wall: number;
  zone: Zone;
  dateOnly: boolean;
}

interface IcsEvent {
  uid: string;
  label: string;
  start: Stamp;
  /** 길이(ms) */
  length: number;
  rule: Record<string, string> | null;
  extra: Stamp[]; // RDATE
  except: Stamp[]; // EXDATE
  replaces: Stamp | null; // RECURRENCE-ID
  cancelled: boolean;
}

export interface IcsFile {
  events: IcsEvent[];
  /** 반복 규칙을 다 알지 못해 첫 번만 넣는 일정 이름 */
  unknownRules: string[];
  /** 알 수 없어 적힌 시각 그대로 읽은 시간대 */
  unknownZones: string[];
}

// ── 시간대 ──────────────────────────────────────────────

const LOCAL = Intl.DateTimeFormat().resolvedOptions().timeZone;
const formats = new Map<string, Intl.DateTimeFormat>();

function wallAt(zone: string, instant: number): number {
  let f = formats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(zone, f);
  }
  const p: Record<string, number> = {};
  for (const { type, value } of f.formatToParts(instant)) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

function instantOf(wall: number, zone: string): number {
  if (zone === "UTC") return wall;
  // 서머타임 경계를 위해 두 번 맞춘다.
  let t = wall - (wallAt(zone, wall) - wall);
  t = wall - (wallAt(zone, t) - t);
  return t;
}

function toLocal(wall: number, zone: Zone, local: string): number {
  return zone === null || zone === local ? wall : wallAt(local, instantOf(wall, zone));
}

/** 아웃룩이 쓰는 이름 중 흔한 것 */
const WINDOWS_ZONES: Record<string, string> = {
  "Korea Standard Time": "Asia/Seoul",
  "Tokyo Standard Time": "Asia/Tokyo",
  "China Standard Time": "Asia/Shanghai",
  "Singapore Standard Time": "Asia/Singapore",
  "India Standard Time": "Asia/Kolkata",
  "GMT Standard Time": "Europe/London",
  "W. Europe Standard Time": "Europe/Berlin",
  "Romance Standard Time": "Europe/Paris",
  "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
  "AUS Eastern Standard Time": "Australia/Sydney",
};

function knownZone(id: string): string | null {
  // "/mozilla.org/20050126_1/Asia/Seoul" 처럼 앞에 붙는 경우가 있다.
  for (const z of [WINDOWS_ZONES[id], id, id.split("/").slice(-2).join("/")]) {
    if (!z) continue;
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: z });
      return z;
    } catch {
      /* 다음 이름 */
    }
  }
  return null;
}

// ── 파일 읽기 ───────────────────────────────────────────

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function parseLine(line: string): Prop | null {
  // 따옴표 안의 : 와 ; 는 구분자가 아니다.
  const parts: string[] = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === ";" || c === ":")) {
      parts.push(line.slice(from, i));
      from = i + 1;
      if (c === ":") {
        const params: Record<string, string> = {};
        for (const p of parts.slice(1)) {
          const eq = p.indexOf("=");
          if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
        }
        return { name: parts[0].toUpperCase(), params, value: line.slice(from) };
      }
    }
  }
  return null;
}

const unescape = (s: string) =>
  s.replace(/\\([nN,;\\])/g, (_, c: string) => (c === "n" || c === "N" ? " " : c)).replace(/\s+/g, " ").trim();

function parseLength(s: string): number | null {
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s.trim());
  if (!m) return null;
  const [w, d, h, mi, sec] = m.slice(1).map((x) => Number(x ?? 0));
  return (w * 7 + d) * DAY + (h * 60 + mi) * MIN + sec * 1000;
}

/** 파일 전체를 읽는다. 캘린더 파일이 아니면 오류를 던진다. */
export function parseIcs(text: string): IcsFile {
  if (!/BEGIN:VCALENDAR/i.test(text)) {
    throw new Error("캘린더(ICS) 파일이 아닙니다. 압축 파일(zip)이면 먼저 풀어 주세요");
  }
  const zones = new Set<string>();
  const stamps = (p: Prop): Stamp[] =>
    p.value.split(",").flatMap((v) => {
      const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/.exec(v.trim());
      if (!m) return [];
      const [y, mo, d, h, mi] = m.slice(1, 6).map((x) => Number(x ?? 0));
      const dateOnly = m[4] === undefined;
      let zone: Zone = null;
      if (m[7]) zone = "UTC";
      else if (!dateOnly && p.params.TZID) {
        zone = knownZone(p.params.TZID);
        if (!zone) zones.add(p.params.TZID);
      }
      return [{ wall: Date.UTC(y, mo - 1, d, h, mi), zone, dateOnly }];
    });

  const events: IcsEvent[] = [];
  const unknownRules: string[] = [];
  const stack: string[] = [];
  let props: Prop[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n")) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === "BEGIN") {
      stack.push(p.value.trim().toUpperCase());
      if (stack[stack.length - 1] === "VEVENT") props = [];
      continue;
    }
    if (p.name !== "END") {
      // 알림(VALARM) 같은 안쪽 항목의 값은 섞지 않는다.
      if (stack[stack.length - 1] === "VEVENT") props.push(p);
      continue;
    }
    if (stack.pop() !== "VEVENT") continue;

    const get = (n: string) => props.find((x) => x.name === n);
    const all = (n: string) => props.filter((x) => x.name === n).flatMap(stamps);
    const start = all("DTSTART")[0];
    if (!start) continue;
    const end = all("DTEND")[0];
    const len = get("DURATION");
    const at = (s: Stamp) => (s.zone ? instantOf(s.wall, s.zone) : s.wall);
    const length = end
      ? start.zone === end.zone
        ? end.wall - start.wall
        : at(end) - at(start)
      : (len && parseLength(len.value)) ?? (start.dateOnly ? DAY : 0);
    const label = unescape(get("SUMMARY")?.value ?? "") || "(제목 없음)";
    let rule: IcsEvent["rule"] = null;
    const rr = get("RRULE");
    if (rr) {
      rule = Object.fromEntries(
        rr.value.toUpperCase().split(";").map((x) => x.trim().split("=") as [string, string])
      );
      if (!supported(rule)) {
        rule = null;
        unknownRules.push(label);
      }
    }
    events.push({
      uid: get("UID")?.value ?? "",
      label,
      start,
      length: Math.max(0, length),
      rule,
      extra: all("RDATE"),
      except: all("EXDATE"),
      replaces: all("RECURRENCE-ID")[0] ?? null,
      cancelled: get("STATUS")?.value.trim().toUpperCase() === "CANCELLED",
    });
  }
  return { events, unknownRules, unknownZones: [...zones] };
}

// ── 반복 ────────────────────────────────────────────────

const WD = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const KNOWN = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "WKST", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS"]);

function supported(r: Record<string, string>): boolean {
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(r.FREQ)) return false;
  if (Object.keys(r).some((k) => k && !KNOWN.has(k))) return false;
  if (r.FREQ === "YEARLY" && r.BYDAY && !r.BYMONTH) return false;
  return !r.BYDAY || r.BYDAY.split(",").every((d) => /^[+-]?\d*(SU|MO|TU|WE|TH|FR|SA)$/.test(d));
}

/** 반복되는 시작 시각들(일정 시간대의 wall). `until`(wall) 을 넘으면 멈춘다. */
function* repeat(ev: IcsEvent, until: number): Generator<number> {
  const r = ev.rule!;
  const nums = (k: string) => (r[k] ? r[k].split(",").map(Number) : null);
  const start = ev.start.wall;
  const time = ((start % DAY) + DAY) % DAY;
  const day0 = start - time;
  const d0 = new Date(day0);
  const step = Math.max(1, Number(r.INTERVAL) || 1);
  const max = r.COUNT ? Number(r.COUNT) : Infinity;
  const byDay = r.BYDAY?.split(",").map((s) => ({ n: parseInt(s, 10) || 0, wd: WD.indexOf(s.slice(-2)) }));
  const byMonthDay = nums("BYMONTHDAY");
  const byMonth = nums("BYMONTH");
  const setPos = nums("BYSETPOS");

  let last = until;
  const u = r.UNTIL && /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/.exec(r.UNTIL);
  if (u) {
    const [y, m, d, h, mi, s] = u.slice(1, 7).map((x) => Number(x ?? 0));
    let end = Date.UTC(y, m - 1, d, h, mi, s);
    if (u[4] === undefined) end += DAY - 1;
    else if (u[7] && ev.start.zone && ev.start.zone !== "UTC") end = wallAt(ev.start.zone, end);
    last = Math.min(last, end);
  }

  const monthDays = (y: number, m: number): number[] => {
    const first = Date.UTC(y, m, 1);
    const count = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    let days = Array.from({ length: count }, (_, i) => i + 1);
    if (byMonthDay) days = days.filter((d) => byMonthDay.includes(d) || byMonthDay.includes(d - count - 1));
    if (byDay) {
      days = days.filter((d) => {
        const wd = new Date(first + (d - 1) * DAY).getUTCDay();
        const nth = Math.ceil(d / 7);
        const fromEnd = -Math.ceil((count - d + 1) / 7);
        return byDay.some((b) => b.wd === wd && (!b.n || b.n === nth || b.n === fromEnd));
      });
    }
    if (!byMonthDay && !byDay) days = days.filter((d) => d === d0.getUTCDate());
    return days.map((d) => first + (d - 1) * DAY);
  };
  const period = (k: number): number[] => {
    switch (r.FREQ) {
      case "DAILY": {
        const t = day0 + k * step * DAY;
        const d = new Date(t);
        const size = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
        const ok =
          (!byDay || byDay.some((b) => b.wd === d.getUTCDay())) &&
          (!byMonthDay ||
            byMonthDay.includes(d.getUTCDate()) ||
            byMonthDay.includes(d.getUTCDate() - size - 1));
        return ok ? [t] : [];
      }
      case "WEEKLY": {
        const wkst = Math.max(0, WD.indexOf(r.WKST ?? "MO"));
        const monday = day0 - ((d0.getUTCDay() - wkst + 7) % 7) * DAY + k * step * 7 * DAY;
        const wds = byDay ? byDay.map((b) => b.wd) : [d0.getUTCDay()];
        return Array.from({ length: 7 }, (_, i) => monday + i * DAY).filter((t) =>
          wds.includes(new Date(t).getUTCDay())
        );
      }
      case "MONTHLY":
        return monthDays(d0.getUTCFullYear(), d0.getUTCMonth() + k * step);
      default: {
        const months = byMonth ? [...byMonth].sort((a, b) => a - b).map((m) => m - 1) : [d0.getUTCMonth()];
        return months.flatMap((m) => monthDays(d0.getUTCFullYear() + k * step, m));
      }
    }
  };

  let n = 0;
  for (let k = 0; k < 40_000 && n < max; k++) {
    let days = period(k);
    if (byMonth) days = days.filter((t) => byMonth.includes(new Date(t).getUTCMonth() + 1));
    if (setPos) days = days.filter((_, i) => setPos.includes(i + 1) || setPos.includes(i - days.length));
    for (const t of days) {
      const at = t + time;
      if (at < start) continue;
      if (at > last || n >= max) return;
      n++;
      yield at;
    }
    // 해당하는 날이 없는 달이 이어져도 범위를 넘으면 끝낸다.
    const unit = { DAILY: 1, WEEKLY: 7, MONTHLY: 28, YEARLY: 365 }[r.FREQ] ?? 1;
    if (day0 + (k * step - 1) * unit * DAY > last) return;
  }
}

// ── 칸으로 바꾸기 ───────────────────────────────────────

const isoOf = (wall: number) => new Date(wall).toISOString().slice(0, 10);
const wallOf = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** `from`~`to`(이곳 날짜, 양 끝 포함)에 시작하는 일정을 칸으로 바꾼다. */
export function icsItems(file: IcsFile, from: string, to: string, local = LOCAL): IcsResult {
  const lo = wallOf(from);
  const hi = wallOf(to) + DAY;
  const key = (s: Stamp) => (s.dateOnly ? isoOf(s.wall) : String(toLocal(s.wall, s.zone, local)));
  // 반복 중 한 번만 옮기거나 고친 일정은 원래 자리를 비운다.
  const moved = new Map<string, Set<string>>();
  for (const e of file.events) {
    if (!e.replaces) continue;
    if (!moved.has(e.uid)) moved.set(e.uid, new Set());
    moved.get(e.uid)!.add(key(e.replaces));
  }

  const out: IcsResult = { items: [], allDay: 0, long: 0 };
  for (const e of file.events) {
    if (e.cancelled) continue;
    const skip = new Set(e.except.map(key));
    if (!e.replaces) moved.get(e.uid)?.forEach((k) => skip.add(k));
    const seen = new Set<number>();
    const put = (wall: number, zone: Zone) => {
      const start = toLocal(wall, zone, local);
      if (start < lo || start >= hi || seen.has(start)) return;
      if (skip.has(String(start)) || skip.has(isoOf(e.start.dateOnly ? start : wall))) return;
      seen.add(start);
      if (e.start.dateOnly) out.allDay++;
      else if (e.length > DAY) out.long++;
      else out.items.push(...pieces(start, e.length, e.label));
    };
    if (e.rule) for (const w of repeat(e, hi + DAY)) put(w, e.start.zone);
    else put(e.start.wall, e.start.zone);
    for (const x of e.extra) put(x.wall, x.zone);
  }
  return out;
}

/** 5분 칸에 맞추고, 자정을 넘으면 두 날로 나눈다. */
function pieces(start: number, length: number, label: string): IcsItem[] {
  const unit = BLOCK_MINUTES * MIN;
  const a = Math.round(start / unit) * unit;
  const b = Math.max(a + unit, Math.round((start + length) / unit) * unit);
  const day = Math.floor(a / DAY) * DAY;
  const cut = Math.min(b, day + DAY);
  const piece = (d: number, s: number, t: number) => ({
    date: isoOf(d),
    start_block: (s - d) / unit,
    span: (t - s) / unit,
    label,
  });
  const out = [piece(day, a, cut)];
  if (b > cut) out.push(piece(cut, cut, b));
  return out;
}

/** 파일에 든 일정의 첫 날과 마지막 날. 끝없이 반복하는 일정이 있으면 `last` 는 null. */
export function icsSpan(file: IcsFile, local = LOCAL): { first: string; last: string | null } | null {
  const live = file.events.filter((e) => !e.cancelled);
  if (!live.length) return null;
  const walls = live.map((e) => toLocal(e.start.wall, e.start.zone, local));
  const min = walls.reduce((a, b) => Math.min(a, b));
  const max = walls.reduce((a, b) => Math.max(a, b));
  return { first: isoOf(min), last: live.some((e) => e.rule) ? null : isoOf(max) };
}
