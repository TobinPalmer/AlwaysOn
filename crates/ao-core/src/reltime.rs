//! Parse human "resets in …" strings (CLI quota output) into an epoch-ms instant.

use chrono::{DateTime, Local, NaiveDateTime, TimeZone};

/// Best-effort conversion of a reset description to epoch milliseconds.
///
/// Accepts epoch seconds/ms (`1796875008`), RFC 3339 (`2026-12-10T05:00:00Z`), local
/// `YYYY-MM-DD HH:MM[:SS]`, and relative durations such as `in 3h 12m`, `4d`,
/// `Resets in 2 hours, 5 minutes`, `1w`. Returns `None` when nothing parseable is found.
pub fn parse_reset_ms(text: &str, now_ms: i64) -> Option<i64> {
    let t = text.trim();
    if t.is_empty() {
        return None;
    }
    if let Ok(n) = t.parse::<f64>() {
        if n > 1e12 {
            return Some(n as i64);
        }
        if n > 1e9 {
            return Some((n * 1000.0) as i64);
        }
    }
    if let Ok(d) = DateTime::parse_from_rfc3339(t) {
        return Some(d.timestamp_millis());
    }
    for f in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S"] {
        if let Ok(n) = NaiveDateTime::parse_from_str(t, f) {
            return Local.from_local_datetime(&n).single().map(|d| d.timestamp_millis());
        }
    }
    relative_ms(t).map(|d| now_ms + d)
}

fn unit_ms(u: &str) -> Option<i64> {
    Some(match u {
        "w" | "wk" | "wks" | "week" | "weeks" => 7 * 86_400_000,
        "d" | "day" | "days" => 86_400_000,
        "h" | "hr" | "hrs" | "hour" | "hours" => 3_600_000,
        "m" | "min" | "mins" | "minute" | "minutes" => 60_000,
        "s" | "sec" | "secs" | "second" | "seconds" => 1_000,
        _ => return None,
    })
}

/// Sum of `<number><unit>` pairs; `None` if there are none.
fn relative_ms(t: &str) -> Option<i64> {
    let s = t.to_lowercase();
    let b = s.as_bytes();
    let mut i = 0;
    let mut total = 0f64;
    let mut found = false;
    while i < b.len() {
        if !b[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        while i < b.len() && (b[i].is_ascii_digit() || b[i] == b'.') {
            i += 1;
        }
        let n: f64 = s[start..i].parse().ok()?;
        while i < b.len() && b[i] == b' ' {
            i += 1;
        }
        let us = i;
        while i < b.len() && b[i].is_ascii_alphabetic() {
            i += 1;
        }
        if let Some(ms) = unit_ms(&s[us..i]) {
            total += n * ms as f64;
            found = true;
        }
    }
    found.then_some(total.round() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses() {
        let now = 1_000_000_000_000;
        assert_eq!(parse_reset_ms("in 3h 12m", now), Some(now + 3 * 3_600_000 + 12 * 60_000));
        assert_eq!(parse_reset_ms("4d", now), Some(now + 4 * 86_400_000));
        assert_eq!(parse_reset_ms("Resets in 2 hours, 5 minutes", now), Some(now + 2 * 3_600_000 + 5 * 60_000));
        assert_eq!(parse_reset_ms("1h30m", now), Some(now + 5_400_000));
        assert_eq!(parse_reset_ms("1796875008", now), Some(1_796_875_008_000));
        assert_eq!(parse_reset_ms("1796875008123", now), Some(1_796_875_008_123));
        assert_eq!(parse_reset_ms("2026-12-10T05:00:00Z", now), Some(1_796_878_800_000));
        assert_eq!(parse_reset_ms("", now), None);
        assert_eq!(parse_reset_ms("soon", now), None);
        assert_eq!(parse_reset_ms("unknown 5", now), None);
    }
}
