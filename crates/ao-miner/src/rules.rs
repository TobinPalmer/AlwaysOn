//! Mining rules: schedule windows, idle, AC power, "pause while gaming".
use chrono::{Datelike, NaiveDateTime, Timelike, Weekday};
use serde::Serialize;

use crate::config::{RulesConfig, ScheduleWindow};

pub fn parse_hhmm(s: &str) -> Option<u32> {
    let (h, m) = s.trim().split_once(':')?;
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    (h <= 24 && m < 60 && h * 60 + m <= 24 * 60).then_some(h * 60 + m)
}

pub fn parse_day(s: &str) -> Option<Weekday> {
    match s.trim().to_ascii_lowercase().get(..3)? {
        "mon" => Some(Weekday::Mon),
        "tue" => Some(Weekday::Tue),
        "wed" => Some(Weekday::Wed),
        "thu" => Some(Weekday::Thu),
        "fri" => Some(Weekday::Fri),
        "sat" => Some(Weekday::Sat),
        "sun" => Some(Weekday::Sun),
        _ => None,
    }
}

fn day_ok(w: &ScheduleWindow, d: Weekday) -> bool {
    w.days.is_empty() || w.days.iter().any(|x| parse_day(x) == Some(d))
}

/// Is local time `t` inside any window? Empty list = always. Overnight windows (start > end)
/// belong to the day they start on.
pub fn in_schedule(windows: &[ScheduleWindow], t: NaiveDateTime) -> bool {
    if windows.is_empty() {
        return true;
    }
    let mins = t.hour() * 60 + t.minute();
    let d = t.weekday();
    windows.iter().any(|w| {
        let (Some(s), Some(e)) = (parse_hhmm(&w.start), parse_hhmm(&w.end)) else { return false };
        if s == e {
            day_ok(w, d)
        } else if s < e {
            day_ok(w, d) && mins >= s && mins < e
        } else {
            (day_ok(w, d) && mins >= s) || (day_ok(w, d.pred()) && mins < e)
        }
    })
}

#[derive(Debug, Clone, Default)]
pub struct Inputs {
    pub now: Option<NaiveDateTime>,
    pub idle_s: Option<u64>,
    pub on_ac: Option<bool>,
    /// Lower-cased running process names.
    pub game: Option<String>,
    /// GPU utilisation while none of our GPU miners is running.
    pub gpu_busy_pct: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct RulesView {
    pub enabled: bool,
    pub allowed: bool,
    pub hold_reason: Option<String>,
    pub idle_s: Option<u64>,
    pub on_ac: Option<bool>,
    pub schedule_active: bool,
    /// "Mine Anyway" override end time (null when not overridden or app-based).
    pub override_until_ms: Option<i64>,
    /// "Mine Anyway" until this game exits.
    pub override_until_app: Option<String>,
}

/// Returns the reason mining must not run right now (`None` = allowed). Unknown inputs never block.
pub fn evaluate(cfg: &RulesConfig, i: &Inputs) -> Option<String> {
    if !cfg.enabled {
        return None;
    }
    if let Some(now) = i.now {
        if !in_schedule(&cfg.windows, now) {
            return Some("outside mining schedule".into());
        }
    }
    if cfg.require_ac_power && i.on_ac == Some(false) {
        return Some("on battery".into());
    }
    if cfg.require_idle {
        if let Some(idle) = i.idle_s {
            if idle < cfg.idle_minutes * 60 {
                return Some("computer in use".into());
            }
        }
    }
    if let Some(g) = &i.game {
        return Some(format!("{g}{} is running", if cfg!(windows) { ".exe" } else { "" }));
    }
    if cfg.gpu_busy_pct > 0.0 {
        if let Some(u) = i.gpu_busy_pct {
            if u >= cfg.gpu_busy_pct {
                return Some(format!("GPU busy ({u:.0}%)"));
            }
        }
    }
    None
}

/// Find the first configured process that is running (`names` lower-cased).
pub fn match_process<'a>(patterns: &[String], names: impl Iterator<Item = &'a str>) -> Option<String> {
    let pats: Vec<String> =
        patterns.iter().map(|p| p.trim().to_ascii_lowercase().trim_end_matches(".exe").to_string()).filter(|p| !p.is_empty()).collect();
    if pats.is_empty() {
        return None;
    }
    for n in names {
        let base = n.trim_end_matches(".exe");
        if let Some(p) = pats.iter().find(|p| **p == base) {
            return Some(p.clone());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn at(y: i32, m: u32, d: u32, h: u32, mi: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, mi, 0).unwrap()
    }

    #[test]
    fn overnight_window_wraps() {
        // 2026-12-07 is a Monday.
        let w = vec![ScheduleWindow { days: vec!["mon".into()], start: "22:00".into(), end: "07:00".into() }];
        assert!(in_schedule(&w, at(2026, 12, 7, 23, 0)));
        assert!(in_schedule(&w, at(2026, 12, 8, 6, 59))); // Tuesday morning belongs to Monday night
        assert!(!in_schedule(&w, at(2026, 12, 8, 7, 0)));
        assert!(!in_schedule(&w, at(2026, 12, 7, 6, 0))); // Monday morning = Sunday night
        assert!(!in_schedule(&w, at(2026, 12, 8, 23, 0)));
        let day = vec![ScheduleWindow { days: vec![], start: "09:00".into(), end: "17:30".into() }];
        assert!(in_schedule(&day, at(2026, 12, 9, 17, 29)));
        assert!(!in_schedule(&day, at(2026, 12, 9, 17, 30)));
        assert!(in_schedule(&[], at(2026, 12, 9, 3, 0)));
        assert_eq!(parse_hhmm("24:00"), Some(1440));
        assert_eq!(parse_hhmm("7:5x"), None);
    }

    #[test]
    fn evaluate_rules() {
        let mut c = RulesConfig { enabled: true, require_idle: true, require_ac_power: true, ..Default::default() };
        let mut i = Inputs { idle_s: Some(30), on_ac: Some(true), ..Default::default() };
        assert_eq!(evaluate(&c, &i).as_deref(), Some("computer in use"));
        i.idle_s = Some(3600);
        assert_eq!(evaluate(&c, &i), None);
        i.on_ac = Some(false);
        assert_eq!(evaluate(&c, &i).as_deref(), Some("on battery"));
        i.on_ac = None; // unknown never blocks
        i.idle_s = None;
        assert_eq!(evaluate(&c, &i), None);
        c.gpu_busy_pct = 50.0;
        i.gpu_busy_pct = Some(80.0);
        assert!(evaluate(&c, &i).unwrap().contains("GPU busy"));
        c.enabled = false;
        assert_eq!(evaluate(&c, &i), None);
        let names = ["explorer.exe", "eldenring.exe"];
        assert_eq!(match_process(&["EldenRing.exe".into()], names.iter().copied()).as_deref(), Some("eldenring"));
        assert_eq!(match_process(&["cs2".into()], names.iter().copied()), None);
    }
}
