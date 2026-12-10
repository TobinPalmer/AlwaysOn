//! `GET /system/eventlog`: recent errors / warnings from the OS log (Windows Event Log, systemd
//! journal on Linux) for the assistant's "Recent errors" attachment.
use ao_core::{ApiResult, ModRouter};
use axum::extract::Query;
use axum::routing::get;
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::platform;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Critical,
    Error,
    Warning,
    Information,
}

impl Level {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "critical" => Some(Self::Critical),
            "error" => Some(Self::Error),
            "warning" | "warn" => Some(Self::Warning),
            "information" | "info" => Some(Self::Information),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Critical => "critical",
            Self::Error => "error",
            Self::Warning => "warning",
            Self::Information => "information",
        }
    }

    /// Windows event levels (1 critical, 2 error, 3 warning, 4/0 information).
    #[allow(dead_code)]
    pub fn windows_levels(self) -> &'static [u8] {
        match self {
            Self::Critical => &[1],
            Self::Error => &[2],
            Self::Warning => &[3],
            Self::Information => &[4, 0],
        }
    }

    #[allow(dead_code)] // used by one platform only
    fn from_windows(n: i64) -> Self {
        match n {
            1 => Self::Critical,
            2 => Self::Error,
            3 => Self::Warning,
            _ => Self::Information,
        }
    }

    /// syslog priority (0 emerg … 7 debug).
    #[allow(dead_code)] // used by one platform only
    fn from_syslog(p: u8) -> Self {
        match p {
            0..=2 => Self::Critical,
            3 => Self::Error,
            4 => Self::Warning,
            _ => Self::Information,
        }
    }
}

/// Smallest syslog priority range covering `levels` (debug is never included).
#[allow(dead_code)]
pub fn syslog_range(levels: &[Level]) -> (u8, u8) {
    let r = |l: &Level| match l {
        Level::Critical => (0, 2),
        Level::Error => (3, 3),
        Level::Warning => (4, 4),
        Level::Information => (5, 6),
    };
    let lo = levels.iter().map(|l| r(l).0).min().unwrap_or(0);
    let hi = levels.iter().map(|l| r(l).1).max().unwrap_or(4);
    (lo, hi)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct EventEntry {
    pub ts: i64,
    pub level: &'static str,
    pub log: String,
    pub source: String,
    pub event_id: Option<i64>,
    pub message: String,
}

const MAX_MSG: usize = 600;

fn clip(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= MAX_MSG {
        return s.to_string();
    }
    let mut t: String = s.chars().take(MAX_MSG).collect();
    t.push('…');
    t
}

/// "Microsoft-Windows-Kernel-Power" → "Kernel-Power", as Event Viewer shows it.
#[allow(dead_code)] // used by one platform only
fn short_source(s: &str) -> String {
    s.strip_prefix("Microsoft-Windows-").unwrap_or(s).to_string()
}

/// `Get-WinEvent | ConvertTo-Json -Compress` output (one object or an array).
#[allow(dead_code)] // used by one platform only
pub fn parse_winevent(text: &str) -> Vec<EventEntry> {
    let t = text.trim().trim_start_matches('\u{feff}');
    if t.is_empty() {
        return Vec::new();
    }
    let v: Value = match serde_json::from_str(t) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let items = match v {
        Value::Array(a) => a,
        o @ Value::Object(_) => vec![o],
        _ => return Vec::new(),
    };
    let mut out: Vec<EventEntry> = items
        .iter()
        .filter_map(|e| {
            Some(EventEntry {
                ts: e["ts"].as_i64()?,
                level: Level::from_windows(e["level"].as_i64().unwrap_or(4)).as_str(),
                log: e["log"].as_str().unwrap_or("").to_string(),
                source: short_source(e["source"].as_str().unwrap_or("")),
                event_id: e["id"].as_i64(),
                message: clip(e["msg"].as_str().unwrap_or("")),
            })
        })
        .collect();
    out.sort_by_key(|e| std::cmp::Reverse(e.ts));
    out
}

/// `journalctl -o json` output (one JSON object per line).
#[allow(dead_code)] // used by one platform only
pub fn parse_journal(text: &str) -> Vec<EventEntry> {
    let mut out: Vec<EventEntry> = text
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l.trim()).ok())
        .filter_map(|e| {
            let us: i64 = e["__REALTIME_TIMESTAMP"].as_str()?.parse().ok()?;
            let prio: u8 = e["PRIORITY"].as_str().and_then(|p| p.parse().ok()).unwrap_or(6);
            // MESSAGE is an array of bytes when it isn't valid UTF-8.
            let msg = match &e["MESSAGE"] {
                Value::String(s) => s.clone(),
                Value::Array(b) => String::from_utf8_lossy(&b.iter().filter_map(|x| x.as_u64().map(|n| n as u8)).collect::<Vec<_>>()).to_string(),
                _ => String::new(),
            };
            let source = e["SYSLOG_IDENTIFIER"].as_str().or(e["_COMM"].as_str()).unwrap_or("").to_string();
            let log = if e["_TRANSPORT"].as_str() == Some("kernel") { "kernel" } else { "journal" };
            Some(EventEntry {
                ts: us / 1000,
                level: Level::from_syslog(prio).as_str(),
                log: log.to_string(),
                source,
                event_id: None,
                message: clip(&msg),
            })
        })
        .collect();
    out.sort_by_key(|e| std::cmp::Reverse(e.ts));
    out
}

#[derive(Deserialize)]
struct Q {
    level: Option<String>,
    hours: Option<u32>,
    limit: Option<usize>,
}

async fn get_eventlog(Query(q): Query<Q>) -> ApiResult<Json<Value>> {
    let mut levels: Vec<Level> = q.level.as_deref().unwrap_or("critical,error,warning").split(',').filter_map(Level::parse).collect();
    if levels.is_empty() {
        levels = vec![Level::Critical, Level::Error, Level::Warning];
    }
    let hours = q.hours.unwrap_or(24).clamp(1, 24 * 30);
    let limit = q.limit.unwrap_or(40).clamp(1, 500);
    let mut entries = platform::event_log(&levels, hours, limit).await?;
    entries.truncate(limit);
    Ok(Json(json!({ "entries": entries })))
}

pub fn router() -> ModRouter {
    axum::Router::new().route("/system/eventlog", get(get_eventlog))
}

pub fn start(ctx: &ao_core::Ctx) {
    ctx.set_cap("eventlog", cfg!(any(windows, target_os = "linux")));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winevent() {
        let one = r#"{"ts":1765350000000,"level":2,"log":"System","source":"Service Control Manager","id":7031,"msg":"The Windows Search service terminated unexpectedly."}"#;
        let v = parse_winevent(one);
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].level, "error");
        assert_eq!(v[0].event_id, Some(7031));
        let many = r#"[{"ts":1,"level":3,"log":"System","source":"Microsoft-Windows-Kernel-Power","id":172,"msg":"x"},{"ts":2,"level":1,"log":"System","source":"Microsoft-Windows-Kernel-Power","id":41,"msg":null}]"#;
        let v = parse_winevent(many);
        assert_eq!(v[0].ts, 2);
        assert_eq!(v[0].level, "critical");
        assert_eq!(v[0].source, "Kernel-Power");
        assert_eq!(v[0].message, "");
        assert_eq!(v[1].level, "warning");
        assert!(parse_winevent("").is_empty());
    }

    #[test]
    fn journal() {
        let t = concat!(
            r#"{"__REALTIME_TIMESTAMP":"1765350000123456","PRIORITY":"3","SYSLOG_IDENTIFIER":"systemd","MESSAGE":"Failed to start foo.service."}"#,
            "\n",
            r#"{"__REALTIME_TIMESTAMP":"1765350001000000","PRIORITY":"4","_TRANSPORT":"kernel","_COMM":"kernel","MESSAGE":[104,105]}"#,
            "\n"
        );
        let v = parse_journal(t);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].message, "hi");
        assert_eq!(v[0].log, "kernel");
        assert_eq!(v[1].ts, 1765350000123);
        assert_eq!(v[1].level, "error");
        assert_eq!(syslog_range(&[Level::Critical, Level::Error, Level::Warning]), (0, 4));
    }
}
