use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;

use crate::hub::Hub;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Info,
    Success,
    /// Serialized as `"warning"` (canonical). `"warn"` is accepted on input for older clients.
    #[serde(alias = "warn")]
    Warning,
    Error,
}

impl Level {
    /// Lenient parse (`warn`/`warning`, case-insensitive). Unknown → `None`.
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "info" => Some(Self::Info),
            "success" | "ok" => Some(Self::Success),
            "warning" | "warn" => Some(Self::Warning),
            "error" | "err" => Some(Self::Error),
            _ => None,
        }
    }
}

/// Filters for [`Timeline::query`]. Empty fields don't filter.
#[derive(Debug, Clone, Default)]
pub struct TimelineQuery {
    /// Only entries with `ts > since` (ms).
    pub since: Option<i64>,
    /// Only entries with `ts < before` (ms) – for paging backwards.
    pub before: Option<i64>,
    /// Allowed sources (exact match).
    pub sources: Vec<String>,
    /// Allowed levels.
    pub levels: Vec<Level>,
    /// Case-insensitive substring of title/detail/source.
    pub q: Option<String>,
    pub limit: usize,
}

impl TimelineQuery {
    pub fn matches(&self, e: &TimelineEntry) -> bool {
        if self.since.is_some_and(|s| e.ts <= s) || self.before.is_some_and(|b| e.ts >= b) {
            return false;
        }
        if !self.sources.is_empty() && !self.sources.iter().any(|s| s == &e.source) {
            return false;
        }
        if !self.levels.is_empty() && !self.levels.contains(&e.level) {
            return false;
        }
        if let Some(q) = self.q.as_deref().map(str::to_lowercase).filter(|q| !q.is_empty()) {
            let hit = e.title.to_lowercase().contains(&q)
                || e.source.to_lowercase().contains(&q)
                || e.detail.as_deref().is_some_and(|d| d.to_lowercase().contains(&q));
            if !hit {
                return false;
            }
        }
        true
    }
}

/// One entry in the activity timeline shown in the app.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelineEntry {
    pub id: String,
    pub ts: i64,
    /// Module that produced it: `miner`, `packages`, `camera`, `ai`, `power`, `auth`…
    pub source: String,
    pub level: Level,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Bounded in-memory ring + JSONL persistence. Every push is also emitted on hub topic
/// `timeline` (not cached) so the UI can animate new entries in.
#[derive(Clone)]
pub struct Timeline {
    ring: Arc<Mutex<VecDeque<TimelineEntry>>>,
    file: PathBuf,
    hub: Hub,
}

const CAP: usize = 500;

impl Timeline {
    pub fn load(file: PathBuf, hub: Hub) -> Self {
        let mut ring = VecDeque::with_capacity(CAP);
        if let Ok(text) = std::fs::read_to_string(&file) {
            for line in text.lines().rev().take(CAP).collect::<Vec<_>>().into_iter().rev() {
                if let Ok(e) = serde_json::from_str::<TimelineEntry>(line) {
                    ring.push_back(e);
                }
            }
            // compact the file occasionally
            if text.lines().count() > CAP * 4 {
                let body: String = ring.iter().filter_map(|e| serde_json::to_string(e).ok()).map(|s| s + "\n").collect();
                let _ = std::fs::write(&file, body);
            }
        }
        Self { ring: Arc::new(Mutex::new(ring)), file, hub }
    }

    pub fn push(&self, source: &str, level: Level, title: impl Into<String>, detail: Option<String>) {
        let e = TimelineEntry {
            id: uuid::Uuid::new_v4().to_string(),
            ts: crate::now_ms(),
            source: source.into(),
            level,
            title: title.into(),
            detail,
        };
        {
            let mut r = self.ring.lock();
            if r.len() >= CAP {
                r.pop_front();
            }
            r.push_back(e.clone());
        }
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&self.file) {
            if let Ok(s) = serde_json::to_string(&e) {
                let _ = writeln!(f, "{s}");
            }
        }
        self.hub.emit("timeline", &e);
    }

    pub fn info(&self, source: &str, title: impl Into<String>) {
        self.push(source, Level::Info, title, None)
    }
    pub fn success(&self, source: &str, title: impl Into<String>) {
        self.push(source, Level::Success, title, None)
    }
    pub fn warn(&self, source: &str, title: impl Into<String>) {
        self.push(source, Level::Warning, title, None)
    }
    pub fn error(&self, source: &str, title: impl Into<String>) {
        self.push(source, Level::Error, title, None)
    }

    /// Newest first, filtered.
    pub fn query(&self, q: &TimelineQuery) -> Vec<TimelineEntry> {
        self.ring.lock().iter().rev().filter(|e| q.matches(e)).take(q.limit).cloned().collect()
    }

    /// Newest first.
    pub fn recent(&self, limit: usize) -> Vec<TimelineEntry> {
        self.ring.lock().iter().rev().take(limit).cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(ts: i64, source: &str, level: Level, title: &str) -> TimelineEntry {
        TimelineEntry { id: ts.to_string(), ts, source: source.into(), level, title: title.into(), detail: Some("more".into()) }
    }

    #[test]
    fn level_warn_alias() {
        let l: Level = serde_json::from_str("\"warn\"").unwrap();
        assert_eq!(l, Level::Warning);
        assert_eq!(serde_json::to_string(&Level::Warning).unwrap(), "\"warning\"");
        assert_eq!(Level::parse("WARN"), Some(Level::Warning));
        assert_eq!(Level::parse("nope"), None);
    }

    #[test]
    fn query_filters() {
        let e = entry(100, "miner", Level::Warning, "GPU hot");
        let mut q = TimelineQuery { limit: 10, ..Default::default() };
        assert!(q.matches(&e));
        q.since = Some(100);
        assert!(!q.matches(&e));
        q.since = Some(99);
        q.sources = vec!["miner".into()];
        q.levels = vec![Level::Warning, Level::Error];
        q.q = Some("gpu".into());
        assert!(q.matches(&e));
        q.q = Some("MORE".into());
        assert!(q.matches(&e));
        q.before = Some(100);
        assert!(!q.matches(&e));
    }
}
