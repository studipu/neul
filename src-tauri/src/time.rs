//! 시간 모델 — 5분 저장 블록 (설계문서 §4).
//!
//! 저장은 5분 블록이고, 화면의 칸 단위(5/15/30/60분)는 프론트가 정한다(src/lib/grid.ts).
//!
//! 하루를 `BLOCKS_PER_DAY`개의 칸으로 나눈다. 블록 인덱스 0 = 00:00.
//! 블록 길이를 바꿀 일이 생기면 이 파일의 `BLOCK_MINUTES`만 고친다
//! (기존 데이터는 db.rs 의 마이그레이션으로 변환).

/// 한 블록의 길이(분).
pub const BLOCK_MINUTES: i64 = 5;
/// 하루 블록 수 (0..BLOCKS_PER_DAY-1).
pub const BLOCKS_PER_DAY: i64 = 24 * 60 / BLOCK_MINUTES;

/// 시작 블록과 길이가 하루 안에 들어가는지 (자정을 넘기지 않음).
pub fn valid_range(start_block: i64, span: i64) -> bool {
    start_block >= 0 && span >= 1 && start_block + span <= BLOCKS_PER_DAY
}

/// "HH:MM" -> 블록 인덱스. 형식이 틀리거나 블록 경계(5분)가 아니면 오류 문구.
pub fn hhmm_to_block(s: &str) -> Result<i64, String> {
    let s = s.trim();
    let (h, m) = s
        .split_once(':')
        .ok_or_else(|| format!("시각 형식이 HH:MM 이 아닙니다: \"{s}\""))?;
    let h: i64 = h
        .parse()
        .map_err(|_| format!("시각 형식이 HH:MM 이 아닙니다: \"{s}\""))?;
    let m: i64 = m
        .parse()
        .map_err(|_| format!("시각 형식이 HH:MM 이 아닙니다: \"{s}\""))?;
    if !(0..24).contains(&h) || !(0..60).contains(&m) {
        return Err(format!("존재하지 않는 시각입니다: \"{s}\""));
    }
    if m % BLOCK_MINUTES != 0 {
        return Err(format!("{BLOCK_MINUTES}분 경계가 아닙니다: \"{s}\""));
    }
    Ok((h * 60 + m) / BLOCK_MINUTES)
}

/// 블록 인덱스 -> "HH:MM" (BLOCKS_PER_DAY 는 "24:00").
pub fn block_to_hhmm(block: i64) -> String {
    let mins = block * BLOCK_MINUTES;
    format!("{:02}:{:02}", mins / 60, mins % 60)
}

/// 분 단위 길이 -> 블록 수. 블록 길이의 배수가 아니면 오류 문구.
pub fn minutes_to_span(minutes: i64) -> Result<i64, String> {
    if minutes <= 0 {
        return Err(format!("길이가 0분 이하입니다: {minutes}분"));
    }
    if minutes % BLOCK_MINUTES != 0 {
        return Err(format!("길이가 {BLOCK_MINUTES}분 단위가 아닙니다: {minutes}분"));
    }
    Ok(minutes / BLOCK_MINUTES)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn day_has_288_five_minute_blocks() {
        assert_eq!(BLOCK_MINUTES, 5);
        assert_eq!(BLOCKS_PER_DAY, 288);
    }

    #[test]
    fn hhmm_round_trips_on_five_minutes() {
        assert_eq!(hhmm_to_block("00:00"), Ok(0));
        assert_eq!(hhmm_to_block("09:00"), Ok(108));
        assert_eq!(hhmm_to_block("09:15"), Ok(111));
        assert_eq!(hhmm_to_block("9:10"), Ok(110));
        assert_eq!(hhmm_to_block("23:55"), Ok(287));
        assert_eq!(block_to_hhmm(111), "09:15");
        assert_eq!(block_to_hhmm(288), "24:00");
        for b in 0..BLOCKS_PER_DAY {
            assert_eq!(hhmm_to_block(&block_to_hhmm(b)), Ok(b));
        }
    }

    #[test]
    fn rejects_off_boundary_and_bad_times() {
        assert!(hhmm_to_block("09:12").unwrap_err().contains("5분 경계"));
        assert!(hhmm_to_block("24:00").is_err());
        assert!(hhmm_to_block("12:60").is_err());
        assert!(hhmm_to_block("noon").is_err());
        assert!(hhmm_to_block("1230").is_err());
    }

    #[test]
    fn minutes_convert_to_spans() {
        assert_eq!(minutes_to_span(5), Ok(1));
        assert_eq!(minutes_to_span(15), Ok(3));
        assert_eq!(minutes_to_span(40), Ok(8));
        assert_eq!(minutes_to_span(90), Ok(18));
        assert!(minutes_to_span(22).is_err());
        assert!(minutes_to_span(0).is_err());
        assert!(minutes_to_span(-15).is_err());
    }

    #[test]
    fn ranges_stay_within_one_day() {
        assert!(valid_range(0, 1));
        assert!(valid_range(287, 1));
        assert!(valid_range(270, 18));
        assert!(!valid_range(287, 2), "자정을 넘기면 안 됨");
        assert!(!valid_range(-1, 1));
        assert!(!valid_range(10, 0));
    }
}
