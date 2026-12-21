//! 문장 속 날짜·시각 말을 숫자로 바꾼다 — 모델에게 넘기기 전 단계.
//!
//! 소형 모델은 "다음 주 화요일", "저녁 8시" 같은 계산을 자주 틀린다. 규칙으로 정확히
//! 풀리는 것은 여기서 풀고, 모델에게는 문장을 일정으로 나누는 일만 맡긴다.
//! 알아보지 못한 말은 그대로 두어 모델이 판단하게 한다.

use crate::llm::Existing;
use crate::time::{block_to_hhmm, BLOCK_MINUTES};
use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, Timelike};
use regex::{Captures, Regex};
use std::sync::LazyLock;

const DAYS: &str = "월화수목금토일";

static WHEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?:(?P<week>이번|다음|다다음)\s*주\s*)?(?P<wd>[월화수목금토일])요일",
        r"|(?P<mon>\d{1,2})\s*월\s*(?P<mday>\d{1,2})\s*일",
        r"|(?P<after>\d{1,2})\s*일\s*(?:뒤|후)에?",
        r"|(?P<day>\d{1,2})일",
        r"|(?P<rel>오늘|내일\s*모레|내일|모레|글피)",
        r"|(?:(?P<part>오전|오후|새벽|아침|낮|저녁|밤)\s*)?(?:(?P<h>\d{1,2})|(?P<hk>열한|열두|다섯|여섯|일곱|여덟|아홉|한|두|세|네|열))\s*시(?:\s*(?P<m>\d{1,2})\s*분|\s*(?P<half>반))?",
        r"|(?:(?P<part2>오전|오후|새벽|아침|낮|저녁|밤)\s*)?(?P<h2>\d{1,2}):(?P<m2>\d{2})",
        r"|(?P<noon>정오)",
    ))
    .unwrap()
});
static RANGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(\d{2}):(\d{2})\s*(?:부터|에서|~|–|-)\s*(\d{2}):(\d{2})(?:\s*까지)?").unwrap()
});
/// "2시간 반", "한 시간 20분"
static LENGTH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:(\d{1,2})|(한|두|세|네|다섯|여섯|일곱|여덟))\s*시간(?:\s*(\d{1,2})\s*분|\s*(반))?").unwrap()
});
static HAS_TIME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\d|오전|오후|새벽|아침|점심|낮|저녁|밤|정오|지금|끝나|이후|후에|\s후|\s직?전에|다음에|(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시").unwrap()
});

/// 언제인지 짐작할 말이 하나라도 있는가. 없으면 모델이 시각을 지어낸다("고마워" → 지금).
pub fn has_time(text: &str) -> bool {
    HAS_TIME.is_match(text)
}

fn hour_word(w: &str) -> u32 {
    ["한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉", "열", "열한", "열두"]
        .iter()
        .position(|x| *x == w)
        .map_or(0, |i| i as u32 + 1)
}

/// 하루 안의 분. `None` 이면 확실하지 않으니 바꾸지 않는다.
fn minutes(part: Option<&str>, h: u32, m: u32, ctx: &Ctx) -> Option<u32> {
    if h > 23 || m > 59 {
        return None;
    }
    let h24 = match part {
        _ if h > 12 => h,
        Some("오전" | "아침" | "새벽") => h % 12,
        Some("밤") if h == 12 => return None, // 어느 날의 자정인지 알 수 없다
        Some("밤") if h < 5 => h,
        Some("낮") if (10..12).contains(&h) => h,
        Some(_) => h % 12 + 12,
        None if h == 0 || h == 12 => h,
        // 오전·오후를 안 쓴 1~6시는 오후로 본다. 7~11시는 앞뒤 사정을 본다.
        None if h < 7 => h + 12,
        None => {
            let am = h * 60 + m;
            let floor = ctx.last.or((ctx.date == ctx.now.date()).then(|| ctx.now.hour() * 60 + ctx.now.minute()));
            if floor.is_some_and(|f| am < f) { h + 12 } else { h }
        }
    };
    Some(h24 * 60 + m)
}

struct Ctx {
    now: NaiveDateTime,
    /// 지금까지 읽은 말이 가리키는 날
    date: NaiveDate,
    /// 같은 날 바로 앞에 나온 시각 — "저녁 7시부터 9시"의 9시를 21시로 읽는다.
    last: Option<u32>,
}

fn date_of(c: &Captures, today: NaiveDate) -> Option<NaiveDate> {
    let num = |k: &str| c.name(k).and_then(|m| m.as_str().parse::<u32>().ok());
    if let Some(wd) = c.name("wd") {
        let target = DAYS.chars().position(|x| wd.as_str().starts_with(x))? as i64;
        let cur = today.weekday().num_days_from_monday() as i64;
        let ahead = match c.name("week").map(|m| m.as_str()) {
            Some("이번") => target - cur,
            Some("다음") => target - cur + 7,
            Some(_) => target - cur + 14,
            None => (target - cur).rem_euclid(7),
        };
        return Some(today + Duration::days(ahead));
    }
    if let (Some(m), Some(d)) = (num("mon"), num("mday")) {
        let this = NaiveDate::from_ymd_opt(today.year(), m, d)?;
        // 한 달 넘게 지난 날짜는 내년으로 본다(12월에 말한 "1월 5일").
        return if this < today - Duration::days(30) {
            NaiveDate::from_ymd_opt(today.year() + 1, m, d)
        } else {
            Some(this)
        };
    }
    if let Some(n) = num("after") {
        return Some(today + Duration::days(n.into()));
    }
    if let Some(d) = num("day") {
        let this = today.with_day(d);
        return if this.is_some_and(|x| x >= today) {
            this
        } else {
            let first = today.with_day(1)? + Duration::days(32);
            first.with_day(d)
        };
    }
    let rel = c.name("rel")?.as_str();
    let n = match rel {
        "오늘" => 0,
        "내일" => 1,
        "글피" => 3,
        _ => 2,
    };
    Some(today + Duration::days(n))
}

/// 날짜는 `2026-12-28(월)`, 시각은 `15:00`, 길이는 `90분`, 구간은 `15:00에 90분` 꼴로 바꾼다.
/// "팀 회의 끝나고"처럼 그날의 기존 일정에 기대는 말은 끝나는 시각으로 바꾼다.
pub fn rewrite(text: &str, now: NaiveDateTime, existing: &[Existing]) -> String {
    let mut labels: Vec<&str> = existing.iter().map(|e| e.label.trim()).filter(|l| !l.is_empty()).collect();
    labels.push("점심");
    labels.sort_by_key(|l| std::cmp::Reverse(l.len()));
    labels.dedup();
    let alt = labels.iter().map(|l| regex::escape(l)).collect::<Vec<_>>().join("|");
    let after = Regex::new(&format!(
        r"^(?P<label>{alt})(?:\s*식사)?(?:이|가)?\s*(?:끝나고|끝난\s*(?:뒤|후)에?|먹고(?:\s*나서)?|(?:직후|이후|후|뒤)에?)(?:\s|,|$)"
    ))
    .ok();
    // "팀 회의 전에", "팀 회의 30분 전에" — 이름만 그 일정의 시작 시각으로 바꾼다.
    let before = Regex::new(&format!(
        r"^(?P<label>{alt})(?:\s*식사)?\s*(?P<tail>(?:바로\s*)?(?:\d{{1,2}}\s*(?:분|시간(?:\s*반)?)\s*)?직?전(?:에|까지)\s)"
    ))
    .ok();

    let mut ctx = Ctx { now, date: now.date(), last: None };
    let mut out = String::new();
    let mut pos = 0;
    while pos < text.len() {
        let rest = &text[pos..];
        let at_word = pos == 0 || text[..pos].ends_with(|c: char| !c.is_alphanumeric());
        if let Some(c) = after.as_ref().filter(|_| at_word).and_then(|r| r.captures(rest)) {
            let label = &c["label"];
            let day = ctx.date.format("%Y-%m-%d").to_string();
            let end = existing
                .iter()
                .filter(|e| e.date == day && e.label.trim() == label)
                .map(|e| e.start_block + e.span)
                .max()
                .or((label == "점심").then_some(13 * 60 / BLOCK_MINUTES));
            // "12시에 점심 먹고 3시에 영화"의 점심은 기준이 아니라 그 자체로 일정이다.
            let next_is_time = starts_with_time(rest[c[0].len()..].trim_start(), &ctx);
            if let Some(end) = end.filter(|_| !next_is_time) {
                out.push_str(&format!("{}에 ", block_to_hhmm(end)));
                ctx.last = Some((end * BLOCK_MINUTES) as u32);
                pos += c[0].len();
                continue;
            }
        }
        // "2시 팀 회의 전에"처럼 시각을 직접 말했으면 그 시각을 쓴다.
        let timed = CLOCK_END.is_match(&out);
        if let Some(c) = before.as_ref().filter(|_| at_word && !timed).and_then(|r| r.captures(rest)) {
            let label = &c["label"];
            let day = ctx.date.format("%Y-%m-%d").to_string();
            let start = existing
                .iter()
                .filter(|e| e.date == day && e.label.trim() == label)
                .map(|e| e.start_block)
                .min()
                .or((label == "점심").then_some(12 * 60 / BLOCK_MINUTES));
            if let Some(start) = start {
                out.push_str(&format!("{} ", block_to_hhmm(start)));
                pos += c.name("tail").map_or(0, |m| m.start());
                continue;
            }
        }
        if let Some(t) = at_word.then(|| part_of_day(rest, &ctx, existing)).flatten() {
            out.push_str(&format!("{:02}:00에", t / 60));
            ctx.last = Some(t);
            pos += "오전에".len();
            continue;
        }
        let ch = rest.chars().next().map_or(1, char::len_utf8);
        // 이 자리에서 시작하는 말만 본다. 앞이 숫자나 한글이면 낱말 중간이다("다시", "12일"의 "2일").
        let hit = WHEN.captures(rest).filter(|c| c.get(0).is_some_and(|m| m.start() == 0) && at_word);
        let Some(c) = hit else {
            out.push_str(&rest[..ch]);
            pos += ch;
            continue;
        };
        let whole = &c[0];
        let next = &rest[whole.len()..];
        let new = if let Some(t) = time_of(&c, next, &ctx) {
            ctx.last = Some(t);
            Some(format!("{:02}:{:02}", t / 60, t % 60))
        } else if c.name("day").is_some() && next.trim_start().starts_with(['동', '간', '째', '차', '전']) {
            None // "3일 동안", "2일차"
        } else {
            date_of(&c, now.date()).map(|d| {
                ctx.date = d;
                ctx.last = None;
                let wd = DAYS.chars().nth(d.weekday().num_days_from_monday() as usize).unwrap_or(' ');
                format!("{}({wd})", d.format("%Y-%m-%d"))
            })
        };
        out.push_str(new.as_deref().unwrap_or(whole));
        pos += whole.len();
    }
    let out = LENGTH.replace_all(&out, |c: &Captures| {
        let h = c.get(1).map_or_else(|| hour_word(&c[2]), |m| m.as_str().parse().unwrap_or(0));
        let m = c.get(3).map_or(if c.get(4).is_some() { 30 } else { 0 }, |m| m.as_str().parse().unwrap_or(0));
        format!("{}분", h * 60 + m)
    });
    RANGE
        .replace_all(&out, |c: &Captures| {
            let n = |i: usize| c[i].parse::<i64>().unwrap_or(0);
            let (a, b) = (n(1) * 60 + n(2), n(3) * 60 + n(4));
            if b > a {
                format!("{}:{}에 {}분", &c[1], &c[2], b - a)
            } else {
                c[0].to_string()
            }
        })
        .into_owned()
}

fn starts_with_time(rest: &str, ctx: &Ctx) -> bool {
    WHEN.captures(rest)
        .filter(|c| c.get(0).is_some_and(|m| m.start() == 0))
        .is_some_and(|c| time_of(&c, &rest[c[0].len()..], ctx).is_some())
}

/// 시각 없이 "오전에"·"오후에"만 말하면 9시·14시로 본다. 오늘이거나, 그 시간에 이미 일정이
/// 있거나, 같은 구절에 시각이 따로 나오면("오후에 회의 2개: 2시 …") 모델에게 맡긴다.
fn part_of_day(rest: &str, ctx: &Ctx, existing: &[Existing]) -> Option<u32> {
    let t = match rest {
        r if r.starts_with("오전에 ") => 9 * 60,
        r if r.starts_with("오후에 ") => 14 * 60,
        _ => return None,
    };
    let phrase = rest.split([',', '\n']).next().unwrap_or(rest);
    let has_clock = WHEN
        .captures_iter(phrase)
        .any(|c| time_of(&c, &phrase[c.get(0).map_or(0, |m| m.end())..], ctx).is_some());
    let day = ctx.date.format("%Y-%m-%d").to_string();
    let block = t as i64 / BLOCK_MINUTES;
    let hour = 60 / BLOCK_MINUTES;
    let busy = existing
        .iter()
        .any(|e| e.date == day && e.start_block < block + hour && block < e.start_block + e.span);
    (ctx.date != ctx.now.date() && !has_clock && !busy && ctx.last.is_none_or(|l| l < t)).then_some(t)
}

fn time_of(c: &Captures, next: &str, ctx: &Ctx) -> Option<u32> {
    if c.name("noon").is_some() {
        return Some(12 * 60);
    }
    let num = |k: &str| c.name(k).and_then(|m| m.as_str().parse::<u32>().ok());
    let text = |k: &str| c.name(k).map(|m| m.as_str());
    if let (Some(h), Some(m)) = (num("h2"), num("m2")) {
        // 24시간 표기로 쓴 것은 그대로 믿는다.
        return match text("part2") {
            None => (h < 24 && m < 60).then_some(h * 60 + m),
            p => minutes(p, h, m, ctx),
        };
    }
    let h = num("h").or_else(|| text("hk").map(hour_word))?;
    if next.starts_with('간') {
        return None; // "2시간"
    }
    minutes(text("part"), h, num("m").unwrap_or(if c.name("half").is_some() { 30 } else { 0 }), ctx)
}

/// 모델에게 한 번에 넘길 조각. `rewrite` 를 거친 글에서 만든다.
#[derive(Debug, PartialEq)]
pub struct Clause {
    pub text: String,
    /// 이 조각의 날짜(`2026-12-24`). 비어 있으면 말하지 않은 것이다.
    pub dates: Vec<String>,
    /// 날짜마다 첫 일정이 시작하는 시각. 확실할 때만 있다.
    pub start: Option<String>,
    /// "2시 회의 전에"처럼 이 시각에 끝나야 하는 조각(하루 안의 분)
    pub end: Option<i64>,
}

static CLOCK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b\d{2}:\d{2}").unwrap());
static CLOCK_END: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d{2}:\d{2}(?:에)?\s*$").unwrap());
static DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(\d{4}-\d{2}-\d{2})\([월화수목금토일]\)").unwrap());
/// 시각 바로 앞에 붙은 날짜들: "2026-12-26(토)이랑 2026-12-27(일) "
static LEAD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:\d{4}-\d{2}-\d{2}\([월화수목금토일]\)(?:에는|에|은|는|이랑|랑|하고|과|와|및|,|\s)*)+$").unwrap()
});
/// 시작 시각이 아니거나 둘 중 하나를 고르는 말
static NOT_START: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*(?:까지|이?전|이후|또는|아니면|혹은|이?나\s|~|–|-)").unwrap());
static BEFORE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s전에").unwrap());
/// 시각 뒤의 "회의 전에", "회의 30분 전에", "전까지". 기준이 되는 말은 세 낱말까지만 본다.
static UNTIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:에\s)?\s*(?P<what>(?:[^\s\d,]+\s+){0,3}?)(?:[^\s\d,]*(?:회의|미팅|수업|식사))?\s*(?:(?P<gap>\d{1,3})분\s*)?[직이]?전(?:에|까지)\s+").unwrap()
});
static JOINER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*(?:그리고|그\s*다음에?|그\s*후에?|이어서)?\s*$").unwrap());

/// "10:00 교회 갔다가 13:00에 방문"을 시각마다 나눈다. 한꺼번에 주면 소형 모델이 하나를
/// 빠뜨리거나 다음 일정까지 시간을 늘린다. 시각이 앞에 오는 문장만 나누고, 애매하면 통째로 둔다.
pub fn clauses(text: &str) -> Vec<Clause> {
    split(text).unwrap_or_else(|| vec![whole(text)])
}

pub fn whole(text: &str) -> Clause {
    Clause { text: text.trim().into(), dates: vec![], start: None, end: None }
}

fn split(text: &str) -> Option<Vec<Clause>> {
    let times: Vec<_> = CLOCK.find_iter(text).collect();
    let mut out: Vec<Clause> = vec![];
    let mut lead = "";
    for (i, t) in times.iter().enumerate() {
        let from = if i == 0 { 0 } else { times[i - 1].end() };
        let own = LEAD.find(&text[from..t.start()]);
        let head = own.map_or(t.start(), |m| from + m.start());
        if i == 0 && !text[..head].trim().is_empty() {
            return None; // "회의 15:00"처럼 이름이 앞에 온다
        }
        if let Some(m) = own {
            lead = m.as_str();
        }
        let end = times.get(i + 1).map_or(text.len(), |n| {
            let gap = &text[t.end()..n.start()];
            t.end() + LEAD.find(gap).map_or(gap.len(), |m| m.start())
        });
        let mut body = &text[t.end()..end];
        let mut start = (!BEFORE.is_match(body)).then(|| t.as_str().to_string());
        let mut until = None;
        // "3시 운동하고 저녁 전에 …"의 '전에'는 이 시각의 것이 아니다.
        let hit = UNTIL.captures(body).filter(|c| !c["what"].split_whitespace().any(|w| w.ends_with('고')));
        let cut = hit.is_some();
        if let Some(c) = hit {
            let (h, m) = t.as_str().split_once(':')?;
            let at = h.parse::<i64>().ok()? * 60 + m.parse::<i64>().ok()?;
            match c.name("gap").and_then(|g| g.as_str().parse::<i64>().ok()) {
                Some(gap) if gap <= at => start = Some(format!("{:02}:{:02}", (at - gap) / 60, (at - gap) % 60)),
                Some(_) => return None,
                None => {
                    start = None;
                    until = Some(at);
                }
            }
            body = &body[c[0].len()..];
        }
        let shown = start.as_deref().unwrap_or(t.as_str());
        // 기준이 되는 말을 떼어 내면 시각과 활동 이름이 붙으므로 띄어 준다.
        let space = if cut { " " } else { "" };
        if NOT_START.is_match(body)
            || DATE.is_match(body)
            || body.chars().filter(|c| c.is_alphabetic()).count() < 2
        {
            return None;
        }
        // 쉼표 뒤에 남은 말은 다음 시각의 이름일 수 있다: "10:00 교회, 병원 13:00"
        if i + 1 < times.len() && body.rfind([',', '\n']).is_some_and(|c| !JOINER.is_match(&body[c + 1..])) {
            return None;
        }
        out.push(Clause {
            text: format!("{lead}{shown}{space}{}", body.trim_end_matches([',', ' ', '\n'])),
            dates: DATE.captures_iter(lead).map(|c| c[1].to_string()).collect(),
            start,
            end: until,
        });
    }
    (!out.is_empty()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(text: &str) -> String {
        // 2026-12-23(수) 14:10
        let now = NaiveDate::from_ymd_opt(2026, 12, 23).unwrap().and_hms_opt(14, 10, 0).unwrap();
        let existing = [Existing { date: "2026-12-24".into(), start_block: 120, span: 12, label: "팀 회의".into() }];
        rewrite(text, now, &existing)
    }

    #[test]
    fn dates() {
        for (a, b) in [
            ("오늘, 내일, 모레, 글피", "2026-12-23(수), 2026-12-24(목), 2026-12-25(금), 2026-12-26(토)"),
            ("내일모레 회의", "2026-12-25(금) 회의"),
            ("일요일에", "2026-12-27(일)에"),
            ("수요일", "2026-12-23(수)"),
            ("다음 주 화요일", "2026-12-29(화)"),
            ("다음주 월요일", "2026-12-28(월)"),
            ("이번 주 월요일", "2026-12-21(월)"),
            ("1월 5일", "2027-01-05(화)"),
            ("28일", "2026-12-28(월)"),
            ("3일", "2027-01-03(일)"),
            ("3일 뒤에", "2026-12-26(토)"),
            ("3일 동안 여행", "3일 동안 여행"),
        ] {
            assert_eq!(run(a), b, "{a}");
        }
    }

    #[test]
    fn times() {
        for (a, b) in [
            ("오후 3시", "15:00"),
            ("저녁 8시 반", "20:30"),
            ("아침 7시 10분", "07:10"),
            ("밤 11시", "23:00"),
            ("밤 1시", "01:00"),
            ("낮 12시", "12:00"),
            ("오전 12시", "00:00"),
            ("정오에", "12:00에"),
            ("세 시", "15:00"),
            ("내일 3시", "2026-12-24(목) 15:00"),
            ("내일 9시", "2026-12-24(목) 09:00"),
            ("오늘 7시 반", "2026-12-23(수) 19:30"), // 이미 지난 아침이 아니다
            ("저녁 7시부터 9시까지", "19:00에 120분"),
            ("14:20~15:05", "14:20에 45분"),
            ("2시간", "120분"),
            ("두 시간 반", "150분"),
            ("저녁 1시간 20분", "저녁 80분"),
            ("다시 연락", "다시 연락"),
            ("밤 12시", "밤 12시"),
        ] {
            assert_eq!(run(a), b, "{a}");
        }
        assert_eq!(
            run("오늘 저녁 7시 영화, 내일 9시 회의"),
            "2026-12-23(수) 19:00 영화, 2026-12-24(목) 09:00 회의"
        );
    }

    #[test]
    fn after_existing_events() {
        assert_eq!(run("내일 팀 회의 끝나고 리뷰"), "2026-12-24(목) 11:00에 리뷰");
        assert_eq!(run("내일 점심 먹고 산책"), "2026-12-24(목) 13:00에 산책");
        assert_eq!(run("오늘 팀 회의 끝나고 리뷰"), "2026-12-23(수) 팀 회의 끝나고 리뷰"); // 오늘은 없는 일정
        assert_eq!(run("내일 12시에 점심 먹고 3시에 영화"), "2026-12-24(목) 12:00에 점심 먹고 15:00에 영화");
        assert_eq!(run("내일 점심 약속"), "2026-12-24(목) 점심 약속");
    }

    #[test]
    fn part_of_day_alone() {
        for (a, b) in [
            ("내일 오전에 정리, 오후에 회의", "2026-12-24(목) 09:00에 정리, 14:00에 회의"),
            ("오늘 오후에 산책", "2026-12-23(수) 오후에 산책"),
            ("내일 오후에 회의 2개: 2시 기획", "2026-12-24(목) 오후에 회의 2개: 14:00 기획"),
        ] {
            assert_eq!(run(a), b, "{a}");
        }
    }

    #[test]
    fn splits_by_time() {
        let parts = |t: &str| clauses(&run(t)).into_iter().map(|c| (c.text, c.start)).collect::<Vec<_>>();
        let two = |a: &str, x: &str, b: &str, y: &str| {
            vec![(a.to_string(), Some(x.to_string())), (b.to_string(), Some(y.to_string()))]
        };
        assert_eq!(
            parts("일요일 아침 10시 교회 갔다가 1시에 할머니 댁 방문 3시간"),
            two("2026-12-27(일) 10:00 교회 갔다가", "10:00", "2026-12-27(일) 13:00에 할머니 댁 방문 180분", "13:00")
        );
        assert_eq!(
            parts("오늘 저녁 7시 영화, 내일 9시 회의"),
            two("2026-12-23(수) 19:00 영화", "19:00", "2026-12-24(목) 09:00 회의", "09:00")
        );
        let both = clauses(&run("토요일이랑 일요일 오전 10시에 등산"));
        assert_eq!(both.len(), 1);
        assert_eq!(both[0].dates, ["2026-12-26", "2026-12-27"]);
        // 애매하면 나누지도, 시각을 못박지도 않는다
        for t in [
            "내일 회의 3시, 치과 5시",
            "내일 10시 교회, 병원 1시",
            "내일 3시나 4시에 회의",
            "내일 3시까지 보고서",
            "내일 9시부터 일하다가 12시까지 정리",
            "오늘 오전에 보고서 1시간, 3시 치과",
            "오늘 5시 회의, 내일 보고서 3시",
        ] {
            assert_eq!(clauses(&run(t)), [whole(&run(t))], "{t}");
        }
    }

    #[test]
    fn before_a_time() {
        let day = "2026-12-24(목)";
        for (t, text, start, end) in [
            ("내일 2시 회의 전에 자료 출력 10분", "14:00 자료 출력 10분", None, Some(840)),
            ("내일 3시 전까지 보고서", "15:00 보고서", None, Some(900)),
            ("내일 팀 회의 전에 자료 준비", "10:00 자료 준비", None, Some(600)),
            ("내일 2시 팀 회의 전에 자료 준비", "14:00 자료 준비", None, Some(840)),
            ("내일 점심 먹기 전에 산책", "점심 먹기 전에 산책", None, None),
            ("내일 점심 전에 산책", "12:00 산책", None, Some(720)),
            ("내일 팀 회의 30분 전에 출발", "09:30 출발", Some("09:30"), None),
            ("내일 3시 병원 1시간 전에 출발", "14:00 출발", Some("14:00"), None),
        ] {
            let c = clauses(&run(t));
            assert_eq!(c.len(), 1, "{t}");
            assert_eq!(
                (c[0].text.as_str(), c[0].start.as_deref(), c[0].end),
                (format!("{day} {text}").as_str(), start, end),
                "{t}"
            );
        }
        // 다른 일의 "전에"는 건드리지 않는다
        let c = clauses(&run("내일 3시 운동하고 저녁 전에 청소"));
        assert_eq!((c[0].start.as_deref(), c[0].end), (None, None));
        assert!(has_time("팀 회의 전에 자료 준비"));
    }

    #[test]
    fn needs_some_time() {
        assert!(!has_time("고마워") && !has_time("오늘 날씨 어때?") && !has_time("다시 해줘"));
        assert!(has_time("내일 오전에 보고서") && has_time("회의 끝나고 산책") && has_time("세 시 회의"));
    }
}
