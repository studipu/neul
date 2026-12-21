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
    Regex::new(r"\d|오전|오후|새벽|아침|점심|낮|저녁|밤|정오|지금|끝나|이후|후에|\s후|다음에|(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시").unwrap()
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
            if let Some(end) = end {
                out.push_str(&format!("{}에 ", block_to_hhmm(end)));
                ctx.last = Some((end * BLOCK_MINUTES) as u32);
                pos += c[0].len();
                continue;
            }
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
        assert_eq!(run("내일 점심 약속"), "2026-12-24(목) 점심 약속");
    }

    #[test]
    fn needs_some_time() {
        assert!(!has_time("고마워") && !has_time("오늘 날씨 어때?") && !has_time("다시 해줘"));
        assert!(has_time("내일 오전에 보고서") && has_time("회의 끝나고 산책") && has_time("세 시 회의"));
    }
}
