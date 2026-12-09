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
    Warning,
    Error,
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

    /// Newest first.
    pub fn recent(&self, limit: usize) -> Vec<TimelineEntry> {
        self.ring.lock().iter().rev().take(limit).cloned().collect()
    }
}
